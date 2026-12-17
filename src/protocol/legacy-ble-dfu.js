// Legacy Nordic BLE DFU (nRF5 SDK 7-11, Adafruit bootloader OTA "AdaDFU").
//
// Control point (write + notify) opcodes:
//   0x01 START_DFU <image type>     sizes (3 x u32) follow on the packet characteristic
//   0x02 INIT_DFU_PARAMS 0x00|0x01  start / complete, init packet on the packet characteristic
//   0x03 RECEIVE_FIRMWARE_IMAGE
//   0x04 VALIDATE_FIRMWARE
//   0x05 ACTIVATE_IMAGE_AND_RESET
//   0x06 RESET_SYSTEM
//   0x08 PACKET_RECEIPT_NOTIFICATION_REQUEST <u16>
// Notifications:
//   0x10 <request opcode> <status>   response
//   0x11 <u32 bytes received>        packet receipt notification

import { readU16, readU32, hex } from '../util/bytes.js';
import { AsyncQueue } from '../util/queue.js';
import { ProtocolError, TimeoutError, checkAbort, u32le, u16le, progress, silentLog } from './common.js';
import { LEGACY_DFU_SERVICE, LEGACY_DFU_CONTROL, LEGACY_DFU_PACKET, LEGACY_DFU_VERSION } from './uuids.js';
import { LEGACY_MODE } from './legacy-dfu.js';

export const LEGACY_BLE_OP = {
	START_DFU: 0x01,
	INIT_DFU_PARAMS: 0x02,
	RECEIVE_FIRMWARE_IMAGE: 0x03,
	VALIDATE_FIRMWARE: 0x04,
	ACTIVATE_IMAGE_AND_RESET: 0x05,
	RESET_SYSTEM: 0x06,
	PRN_REQUEST: 0x08,
	RESPONSE: 0x10,
	PRN: 0x11,
};

export const LEGACY_BLE_STATUS = {
	1: 'success',
	2: 'invalid state',
	3: 'not supported',
	4: 'data size exceeds limit',
	5: 'CRC error',
	6: 'operation failed',
};

const PACKET_SIZE = 20;

export class LegacyBleDfu {
	#queue = new AsyncQueue();
	#unsubscribe = null;

	constructor(control, packet, version, { log = silentLog, timeoutMs = 5000 } = {}) {
		this.control = control;
		this.packet = packet;
		this.versionChar = version;
		this.log = log;
		this.timeoutMs = timeoutMs;
	}

	static async open(connection, options) {
		let version = null;
		try {
			version = await connection.characteristic(LEGACY_DFU_SERVICE, LEGACY_DFU_VERSION);
		} catch {
			// Older bootloaders have no version characteristic.
		}
		const dfu = new LegacyBleDfu(
			await connection.characteristic(LEGACY_DFU_SERVICE, LEGACY_DFU_CONTROL),
			await connection.characteristic(LEGACY_DFU_SERVICE, LEGACY_DFU_PACKET),
			version,
			options,
		);
		await dfu.start();
		return dfu;
	}

	async start() {
		this.#unsubscribe = await this.control.subscribe((v) => this.#queue.push(v));
	}

	async stop() {
		await this.#unsubscribe?.();
	}

	// DFU version characteristic: per the nRF5 SDK, 0x0001 means the
	// application (buttonless entry), 0x0005..0x0008 the bootloader.
	// **unverified** for the Adafruit bootloader.
	async version() {
		if (!this.versionChar) {
			return null;
		}
		const v = await this.versionChar.read();
		const value = v.length >= 2 ? readU16(v, 0) : v[0];
		return { value, inBootloader: value !== 1 };
	}

	async #awaitResponse(opcode, timeoutMs = this.timeoutMs) {
		const deadline = performance.now() + timeoutMs;
		for (;;) {
			const left = deadline - performance.now();
			const r = left > 0 ? await this.#queue.next(left) : null;
			if (!r) {
				throw new TimeoutError(`No response to opcode ${hex(opcode)} within ${timeoutMs} ms`);
			}
			if (r[0] === LEGACY_BLE_OP.PRN) {
				continue;
			}
			if (r[0] !== LEGACY_BLE_OP.RESPONSE || r[1] !== opcode) {
				this.log.warn(`Unexpected notification ${Array.from(r, (b) => b.toString(16).padStart(2, '0')).join(' ')}`);
				continue;
			}
			if (r[2] !== 1) {
				throw new ProtocolError(`Opcode ${hex(opcode)} failed: ${LEGACY_BLE_STATUS[r[2]] ?? hex(r[2])}`);
			}
			return r;
		}
	}

	async #writePackets(data, { signal, onBytes, prn }) {
		let sent = 0;
		let packets = 0;
		let receiveDone = false;
		for (let i = 0; i < data.length; i += PACKET_SIZE) {
			checkAbort(signal);
			const chunk = data.subarray(i, i + PACKET_SIZE);
			await this.packet.writeNoResponse(chunk);
			sent += chunk.length;
			onBytes?.(sent);
			if (prn && ++packets % prn === 0) {
				const n = await this.#queue.next(this.timeoutMs);
				if (!n) {
					throw new TimeoutError('No packet receipt notification');
				}
				if (n[0] === LEGACY_BLE_OP.PRN && readU32(n, 1) !== sent) {
					throw new ProtocolError(`Receipt mismatch: device has ${readU32(n, 1)} bytes, sent ${sent}`);
				}
				if (n[0] === LEGACY_BLE_OP.RESPONSE) {
					if (n[1] === LEGACY_BLE_OP.RECEIVE_FIRMWARE_IMAGE && n[2] === 1 && sent === data.length) {
						receiveDone = true;
					} else {
						throw new ProtocolError(`Transfer aborted by device: ${LEGACY_BLE_STATUS[n[2]] ?? hex(n[2])}`);
					}
				}
			}
		}
		return { receiveDone };
	}

	// Jump from an application with the legacy DFU service into the bootloader.
	async enterBootloader() {
		await this.control.write(new Uint8Array([LEGACY_BLE_OP.START_DFU, LEGACY_MODE.application]));
	}

	async flash({ mode = 'application', initPacket, firmware, sdSize = 0, blSize = 0, prn = 10, signal, onProgress }) {
		const type = LEGACY_MODE[mode];
		const total = firmware.length;
		const sizes = [
			mode === 'softdevice' ? firmware.length : mode === 'softdevice_bootloader' ? sdSize : 0,
			mode === 'bootloader' ? firmware.length : mode === 'softdevice_bootloader' ? blSize : 0,
			mode === 'application' ? firmware.length : 0,
		];
		this.#queue.clear();

		progress(onProgress, 'start', 0, total);
		await this.control.write(new Uint8Array([LEGACY_BLE_OP.START_DFU, type]));
		await this.packet.writeNoResponse(new Uint8Array(sizes.flatMap(u32le)));
		await this.#awaitResponse(LEGACY_BLE_OP.START_DFU, 30000);
		this.log.ok('Start accepted (flash erased)');

		progress(onProgress, 'init packet', 0, total);
		await this.control.write(new Uint8Array([LEGACY_BLE_OP.INIT_DFU_PARAMS, 0x00]));
		await this.#writePackets(initPacket, { signal });
		await this.control.write(new Uint8Array([LEGACY_BLE_OP.INIT_DFU_PARAMS, 0x01]));
		await this.#awaitResponse(LEGACY_BLE_OP.INIT_DFU_PARAMS);
		this.log.ok('Init packet accepted');

		if (prn) {
			await this.control.write(new Uint8Array([LEGACY_BLE_OP.PRN_REQUEST, ...u16le(prn)]));
		}
		await this.control.write(new Uint8Array([LEGACY_BLE_OP.RECEIVE_FIRMWARE_IMAGE]));
		const { receiveDone } = await this.#writePackets(firmware, { signal, prn, onBytes: (n) => progress(onProgress, 'transfer', n, total) });
		if (!receiveDone) {
			await this.#awaitResponse(LEGACY_BLE_OP.RECEIVE_FIRMWARE_IMAGE, 30000);
		}

		progress(onProgress, 'validate', total, total);
		await this.control.write(new Uint8Array([LEGACY_BLE_OP.VALIDATE_FIRMWARE]));
		await this.#awaitResponse(LEGACY_BLE_OP.VALIDATE_FIRMWARE);
		this.log.ok('Firmware validated');

		try {
			await this.control.write(new Uint8Array([LEGACY_BLE_OP.ACTIVATE_IMAGE_AND_RESET]));
		} catch {
			// The device may disconnect before acknowledging the write.
		}
		progress(onProgress, 'done', total, total);
		this.log.ok('Activate and reset sent');
	}
}
