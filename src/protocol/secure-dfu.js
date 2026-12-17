// Nordic Secure DFU (nRF5 SDK >= 12 bootloaders, e.g. the nRF52840 Dongle's
// Open USB bootloader). The request/response layer is shared between the
// serial transport (SLIP frames) and BLE (control point + packet characteristic).

import { readU16, readU32, hex } from '../util/bytes.js';
import { crc32 } from '../util/crc.js';
import { slipEncode, readSlipFrame } from '../framing/slip.js';
import { AsyncQueue } from '../util/queue.js';
import { ProtocolError, TimeoutError, checkAbort, u32le, u16le, progress, silentLog } from './common.js';
import { SECURE_DFU_SERVICE, SECURE_DFU_CONTROL, SECURE_DFU_PACKET } from './uuids.js';

export const OP = {
	PROTOCOL_VERSION: 0x00,
	OBJECT_CREATE: 0x01,
	RECEIPT_NOTIF_SET: 0x02,
	CRC_GET: 0x03,
	OBJECT_EXECUTE: 0x04,
	OBJECT_SELECT: 0x06,
	MTU_GET: 0x07,
	OBJECT_WRITE: 0x08,
	PING: 0x09,
	HARDWARE_VERSION: 0x0A,
	FIRMWARE_VERSION: 0x0B,
	ABORT: 0x0C,
	RESPONSE: 0x60,
};

export const OP_NAMES = Object.fromEntries(Object.entries(OP).map(([k, v]) => [v, k]));

export const RESULT = {
	INVALID: 0x00,
	SUCCESS: 0x01,
	OP_CODE_NOT_SUPPORTED: 0x02,
	INVALID_PARAMETER: 0x03,
	INSUFFICIENT_RESOURCES: 0x04,
	INVALID_OBJECT: 0x05,
	UNSUPPORTED_TYPE: 0x07,
	OPERATION_NOT_PERMITTED: 0x08,
	OPERATION_FAILED: 0x0A,
	EXT_ERROR: 0x0B,
};

export const RESULT_NAMES = Object.fromEntries(Object.entries(RESULT).map(([k, v]) => [v, k]));

export const EXT_ERRORS = {
	0x00: 'no error',
	0x01: 'invalid error code',
	0x02: 'wrong command format',
	0x03: 'unknown command',
	0x04: 'init command invalid',
	0x05: 'firmware version failure',
	0x06: 'hardware version failure',
	0x07: 'SoftDevice version failure',
	0x08: 'signature missing',
	0x09: 'wrong hash type',
	0x0A: 'hash failed',
	0x0B: 'wrong signature type',
	0x0C: 'verification failed',
	0x0D: 'insufficient space',
};

export const OBJ_COMMAND = 0x01;
export const OBJ_DATA = 0x02;

export const FW_IMAGE_TYPES = { 0x00: 'SoftDevice', 0x01: 'application', 0x02: 'bootloader', 0xFF: 'unknown' };

export class SecureDfuError extends ProtocolError {}

// --- links ---------------------------------------------------------------

// Serial: every request and response is one SLIP frame.
export class SecureDfuSerialLink {
	constructor(stream) {
		this.stream = stream;
		this.kind = 'serial';
	}

	async send(bytes) {
		await this.stream.write(slipEncode(bytes));
	}

	async sendData(bytes) {
		const frame = new Uint8Array(bytes.length + 1);
		frame[0] = OP.OBJECT_WRITE;
		frame.set(bytes, 1);
		await this.stream.write(slipEncode(frame));
	}

	// Returns the next frame, or null on timeout (with `lastNoise` set).
	async receive(timeoutMs) {
		for (;;) {
			const { frame, partial } = await readSlipFrame(this.stream, timeoutMs);
			if (frame === null) {
				this.lastNoise = partial;
				return null;
			}
			if (frame.length) {
				return frame;
			}
		}
	}

	discard() {
		this.stream.discardInput();
	}
}

// BLE: requests go to the control point (write with response), responses
// arrive as notifications, firmware data goes to the packet characteristic.
export class SecureDfuBleLink {
	#queue = new AsyncQueue();
	#unsubscribe = null;

	constructor(control, packet) {
		this.control = control;
		this.packet = packet;
		this.kind = 'ble';
	}

	static async open(connection) {
		const link = new SecureDfuBleLink(
			await connection.characteristic(SECURE_DFU_SERVICE, SECURE_DFU_CONTROL),
			await connection.characteristic(SECURE_DFU_SERVICE, SECURE_DFU_PACKET),
		);
		await link.start();
		return link;
	}

	async start() {
		this.#unsubscribe = await this.control.subscribe((value) => this.#queue.push(value));
	}

	async stop() {
		await this.#unsubscribe?.();
	}

	async send(bytes) {
		await this.control.write(new Uint8Array(bytes));
	}

	async sendData(bytes) {
		await this.packet.writeNoResponse(bytes);
	}

	receive(timeoutMs) {
		return this.#queue.next(timeoutMs);
	}

	discard() {
		this.#queue.clear();
	}
}

// --- client ----------------------------------------------------------------

export class SecureDfuClient {
	constructor(link, { log = silentLog, timeoutMs = 3000 } = {}) {
		this.link = link;
		this.log = log;
		this.timeoutMs = timeoutMs;
		this.prn = 0;
		this.dataChunk = link.kind === 'ble' ? 20 : 64;
	}

	async request(opcode, params = [], { timeoutMs = this.timeoutMs } = {}) {
		await this.link.send(new Uint8Array([opcode, ...params]));
		return this.#awaitResponse(opcode, timeoutMs);
	}

	async #awaitResponse(opcode, timeoutMs) {
		const deadline = performance.now() + timeoutMs;
		for (;;) {
			const left = deadline - performance.now();
			const r = left > 0 ? await this.link.receive(left) : null;
			if (!r) {
				throw new TimeoutError(`No response to ${OP_NAMES[opcode] ?? hex(opcode)} within ${timeoutMs} ms`, { opcode });
			}
			if (r[0] !== OP.RESPONSE || r.length < 3) {
				this.log.warn(`Ignoring unexpected frame ${Array.from(r.subarray(0, 8), (b) => b.toString(16).padStart(2, '0')).join(' ')}`);
				continue;
			}
			if (r[1] !== opcode) {
				// A receipt notification (CRC) can interleave; ignore it here.
				continue;
			}
			const result = r[2];
			if (result !== RESULT.SUCCESS) {
				let text = RESULT_NAMES[result] ?? hex(result);
				let ext = null;
				if (result === RESULT.EXT_ERROR && r.length > 3) {
					ext = r[3];
					text += `: ${EXT_ERRORS[ext] ?? hex(ext)}`;
				}
				throw new SecureDfuError(`${OP_NAMES[opcode]} failed (${text})`, { opcode, result, ext });
			}
			return r.subarray(3);
		}
	}

	async ping(id = 0x5A, timeoutMs) {
		const r = await this.request(OP.PING, [id], { timeoutMs });
		return r[0] === id;
	}

	async protocolVersion() {
		return (await this.request(OP.PROTOCOL_VERSION))[0];
	}

	async hardwareVersion() {
		const r = await this.request(OP.HARDWARE_VERSION);
		return {
			part: readU32(r, 0),
			variant: readU32(r, 4),
			romSize: readU32(r, 8),
			ramSize: readU32(r, 12),
			romPageSize: readU32(r, 16),
		};
	}

	async firmwareVersion(imageId) {
		const r = await this.request(OP.FIRMWARE_VERSION, [imageId]);
		return {
			type: FW_IMAGE_TYPES[r[0]] ?? hex(r[0]),
			version: readU32(r, 1),
			address: readU32(r, 5),
			length: readU32(r, 9),
		};
	}

	async mtu() {
		return readU16(await this.request(OP.MTU_GET), 0);
	}

	async setPrn(prn) {
		await this.request(OP.RECEIPT_NOTIF_SET, u16le(prn));
		this.prn = prn;
	}

	async select(type) {
		const r = await this.request(OP.OBJECT_SELECT, [type]);
		return { maxSize: readU32(r, 0), offset: readU32(r, 4), crc: readU32(r, 8) };
	}

	async create(type, size, timeoutMs) {
		await this.request(OP.OBJECT_CREATE, [type, ...u32le(size)], { timeoutMs });
	}

	async crc() {
		const r = await this.request(OP.CRC_GET);
		return { offset: readU32(r, 0), crc: readU32(r, 4) };
	}

	async execute(timeoutMs) {
		await this.request(OP.OBJECT_EXECUTE, [], { timeoutMs });
	}

	async abort() {
		try {
			await this.link.send(new Uint8Array([OP.ABORT]));
		} catch {
			// Best effort.
		}
	}

	// Configure chunk sizes for the link.
	async prepare({ prn, bleWriteSize = 20 }) {
		if (this.link.kind === 'serial') {
			let mtu = null;
			try {
				mtu = await this.mtu();
			} catch (error) {
				this.log.warn(`MTU_GET failed (${error.message}), using 64-byte chunks`);
			}
			// Worst case SLIP doubles every byte; one byte for the opcode (as nrfutil).
			this.dataChunk = mtu ? Math.max(16, Math.floor((mtu - 1) / 2) - 1) : 64;
			this.mtuValue = mtu;
		} else {
			this.dataChunk = bleWriteSize;
		}
		await this.setPrn(prn);
	}

	// Stream one object's data; verify receipt notifications if PRN is set.
	async #stream(data, baseOffset, baseCrc, { signal, onChunk }) {
		let crc = baseCrc;
		let sinceReceipt = 0;
		for (let i = 0; i < data.length; i += this.dataChunk) {
			checkAbort(signal);
			const chunk = data.subarray(i, i + this.dataChunk);
			await this.link.sendData(chunk);
			crc = crc32(chunk, crc);
			onChunk?.(chunk.length);
			if (this.prn && ++sinceReceipt === this.prn) {
				sinceReceipt = 0;
				const expectedOffset = baseOffset + i + chunk.length;
				const r = await this.#awaitResponse(OP.CRC_GET, this.timeoutMs);
				const got = { offset: readU32(r, 0), crc: readU32(r, 4) };
				if (got.offset !== expectedOffset || got.crc !== crc) {
					throw new SecureDfuError(`Receipt mismatch at ${expectedOffset}: device reports offset ${got.offset}, CRC ${hex(got.crc, 8)}, expected ${hex(crc, 8)}`);
				}
			}
		}
		return crc;
	}

	async #sendObject(type, data, baseOffset, baseCrc, { signal, onChunk, executeTimeoutMs, last = false, createTimeoutMs }) {
		for (let attempt = 1; ; attempt++) {
			await this.create(type, data.length, createTimeoutMs);
			const crc = await this.#stream(data, baseOffset, baseCrc, { signal, onChunk });
			const got = await this.crc();
			const expectedOffset = baseOffset + data.length;
			if (got.offset === expectedOffset && got.crc === crc) {
				try {
					await this.execute(executeTimeoutMs);
				} catch (error) {
					if (last && error instanceof TimeoutError) {
						this.log.warn('No response to the final EXECUTE; the device probably reset into the new firmware');
						return crc;
					}
					throw error;
				}
				return crc;
			}
			const message = `CRC check failed (device: offset ${got.offset}, CRC ${hex(got.crc, 8)}; expected offset ${expectedOffset}, CRC ${hex(crc, 8)})`;
			if (attempt >= 2) {
				throw new SecureDfuError(message);
			}
			this.log.warn(`${message}, retrying object`);
			onChunk?.(-data.length);
		}
	}

	// Transfer one image: init packet (command object), then firmware in data objects.
	async flash({ initPacket, firmware, prn = this.link.kind === 'ble' ? 12 : 0, bleWriteSize, signal, onProgress }) {
		const total = initPacket.length + firmware.length;
		let done = 0;
		const onChunk = (n) => {
			done += n;
			progress(onProgress, 'transfer', done, total);
		};
		this.link.discard();
		await this.prepare({ prn, bleWriteSize });
		this.log.info(`Chunk size ${this.dataChunk} bytes, PRN ${prn}`);

		const cmd = await this.select(OBJ_COMMAND);
		if (initPacket.length > cmd.maxSize) {
			throw new SecureDfuError(`Init packet (${initPacket.length} bytes) exceeds the bootloader's limit of ${cmd.maxSize}`);
		}
		progress(onProgress, 'init packet', done, total);
		await this.#sendObject(OBJ_COMMAND, initPacket, 0, 0, { signal, onChunk, executeTimeoutMs: 10000 });
		this.log.ok('Init packet accepted');

		const data = await this.select(OBJ_DATA);
		this.log.info(`Data object size ${data.maxSize} bytes`);
		let crc = 0;
		for (let offset = 0; offset < firmware.length; offset += data.maxSize) {
			checkAbort(signal);
			const object = firmware.subarray(offset, offset + data.maxSize);
			const last = offset + object.length >= firmware.length;
			// Creating a data object erases flash pages: allow generous time.
			crc = await this.#sendObject(OBJ_DATA, object, offset, crc, {
				signal,
				onChunk,
				last,
				createTimeoutMs: 10000,
				executeTimeoutMs: last ? 15000 : 10000,
			});
		}
		progress(onProgress, 'done', total, total);
		this.log.ok('Firmware transferred and executed');
	}
}

// Collect identification details from a Secure DFU bootloader. Every query
// is optional; failures are reported in `errors`.
export async function querySecureDfuInfo(client) {
	const info = { errors: [] };
	const tryQuery = async (key, fn) => {
		try {
			info[key] = await fn();
		} catch (error) {
			info.errors.push(`${key}: ${error.message}`);
		}
	};
	await tryQuery('protocolVersion', () => client.protocolVersion());
	await tryQuery('hardware', () => client.hardwareVersion());
	if (client.link.kind === 'serial') {
		await tryQuery('mtu', () => client.mtu());
	}
	info.images = [];
	for (let id = 0; id < 4; id++) {
		try {
			info.images.push({ id, ...(await client.firmwareVersion(id)) });
		} catch (error) {
			if (id === 0) {
				info.errors.push(`firmwareVersion: ${error.message}`);
			}
			break;
		}
	}
	return info;
}
