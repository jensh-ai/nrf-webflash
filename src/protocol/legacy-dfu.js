// Legacy Nordic serial DFU (nRF5 SDK <= 11 HCI transport), as spoken by the
// Adafruit nRF52 bootloader. Sequence and timing follow adafruit-nrfutil:
//
//   START  (type 3): mode, SoftDevice size, bootloader size, application size
//          -> wait for flash erase
//   INIT   (type 1): init packet + 2 zero bytes
//   DATA   (type 4): 512-byte chunks, pause after every 4 KiB page
//   STOP   (type 5): device validates, activates and resets
//
// Every packet is acknowledged by the bootloader with an HCI ack frame.

import { buildHciPacket, parseHciFrame } from '../framing/hci.js';
import { readSlipFrame } from '../framing/slip.js';
import { ProtocolError, TimeoutError, checkAbort, u32le, progress, silentLog } from './common.js';
import { sleep as realSleep } from '../util/timeout.js';
import { describeBytes } from '../util/bytes.js';

export const LEGACY_PACKET = {
	INIT: 1,
	START: 3,
	DATA: 4,
	STOP: 5,
};

export const LEGACY_MODE = {
	softdevice: 1,
	bootloader: 2,
	softdevice_bootloader: 3,
	application: 4,
};

export const DATA_PACKET_SIZE = 512;
const FLASH_PAGE_SIZE = 4096;
const FLASH_PAGE_ERASE_MS = 89.7;
const FLASH_PAGE_WRITE_MS = (FLASH_PAGE_SIZE / 4) * 0.1;

export function eraseWaitMs(totalSize) {
	return Math.max(500, (Math.floor(totalSize / FLASH_PAGE_SIZE) + 1) * FLASH_PAGE_ERASE_MS);
}

export class LegacyDfuError extends ProtocolError {}

export class ApplicationRunningError extends LegacyDfuError {}

// True if the bytes are mostly printable text (with at least a few bytes).
export function looksLikeText(bytes) {
	if (!bytes || bytes.length < 4) {
		return false;
	}
	let printable = 0;
	for (const b of bytes) {
		if ((b >= 0x20 && b < 0x7F) || b === 0x0A || b === 0x0D || b === 0x09) {
			printable++;
		}
	}
	return printable / bytes.length > 0.9;
}

export class LegacySerialDfu {
	#seq = 0;

	constructor(stream, { log = silentLog, ackTimeoutMs = 1000, retries = 3, sleep = realSleep } = {}) {
		this.stream = stream;
		this.log = log;
		this.ackTimeoutMs = ackTimeoutMs;
		this.retries = retries;
		this.sleep = sleep;
	}

	// Send one reliable packet and wait for its acknowledgement. If the
	// bootloader acknowledges a different sequence number, adopt it and resend
	// (resynchronisation after an earlier aborted session).
	async send(payload, { timeoutMs = this.ackTimeoutMs } = {}) {
		for (let attempt = 1; attempt <= this.retries; attempt++) {
			const seq = (this.#seq + 1) % 8;
			await this.stream.write(buildHciPacket(seq, payload));
			const { frame, partial } = await readSlipFrame(this.stream, timeoutMs);
			if (!frame && looksLikeText(partial)) {
				// A running application answers with console output, not HCI acks.
				throw new ApplicationRunningError(`The device answers with text instead of DFU acknowledgements ("${describeBytes(partial, 60).trim()}"): it is running its application. Enter the bootloader first (1200 bps touch or double reset).`, { output: partial });
			}
			if (!frame) {
				if (attempt === this.retries) {
					throw new TimeoutError(`No acknowledgement within ${timeoutMs} ms${partial?.length ? ` (received ${partial.length} unexpected bytes)` : ''}`);
				}
				this.log.warn(`No acknowledgement, retry ${attempt}`);
				continue;
			}
			const h = parseHciFrame(frame);
			if (!h.valid) {
				this.log.warn(`Invalid acknowledgement frame (${h.reason})`);
				continue;
			}
			if (h.ack === (seq + 1) % 8) {
				this.#seq = seq;
				return h;
			}
			// The device expects h.ack as next sequence number.
			this.log.warn(`Sequence mismatch (sent ${seq}, device expects ${h.ack}), resynchronising`);
			this.#seq = (h.ack + 7) % 8;
		}
		throw new LegacyDfuError('Packet not acknowledged after retries');
	}

	// Detect a legacy bootloader: send an empty reliable packet and look for an
	// acknowledgement. **unverified** that every legacy bootloader ignores the
	// empty DFU payload.
	async probe(timeoutMs = 600) {
		this.stream.discardInput();
		const seq = (this.#seq + 1) % 8;
		await this.stream.write(buildHciPacket(seq, []));
		const { frame, partial } = await readSlipFrame(this.stream, timeoutMs);
		if (!frame) {
			return { found: false, partial };
		}
		const h = parseHciFrame(frame);
		if (h.valid) {
			this.#seq = (h.ack + 7) % 8;
		}
		return { found: h.valid, header: h };
	}

	async flash({ mode = 'application', initPacket, firmware, sdSize = 0, blSize = 0, signal, onProgress }) {
		const modeValue = LEGACY_MODE[mode];
		if (!modeValue) {
			throw new LegacyDfuError(`Unsupported image type "${mode}"`);
		}
		const sizes = {
			sd: mode === 'softdevice' ? firmware.length : mode === 'softdevice_bootloader' ? sdSize : 0,
			bl: mode === 'bootloader' ? firmware.length : mode === 'softdevice_bootloader' ? blSize : 0,
			app: mode === 'application' ? firmware.length : 0,
		};
		if (mode === 'softdevice_bootloader' && sizes.sd + sizes.bl !== firmware.length) {
			throw new LegacyDfuError('SoftDevice + bootloader sizes missing or inconsistent in the manifest');
		}
		const total = firmware.length;
		this.stream.discardInput();

		progress(onProgress, 'start', 0, total);
		await this.send([...u32le(LEGACY_PACKET.START), ...u32le(modeValue), ...u32le(sizes.sd), ...u32le(sizes.bl), ...u32le(sizes.app)]);
		const wait = eraseWaitMs(firmware.length);
		this.log.info(`Start accepted, waiting ${Math.round(wait)} ms for flash erase`);
		await this.sleep(wait);

		checkAbort(signal);
		progress(onProgress, 'init packet', 0, total);
		await this.send([...u32le(LEGACY_PACKET.INIT), ...initPacket, 0x00, 0x00]);
		this.log.ok('Init packet acknowledged');

		let count = 0;
		for (let offset = 0; offset < firmware.length; offset += DATA_PACKET_SIZE) {
			checkAbort(signal);
			const chunk = firmware.subarray(offset, offset + DATA_PACKET_SIZE);
			await this.send([...u32le(LEGACY_PACKET.DATA), ...chunk]);
			progress(onProgress, 'transfer', offset + chunk.length, total);
			// Give the bootloader time to write each flash page (as adafruit-nrfutil).
			if (count % 8 === 0) {
				await this.sleep(FLASH_PAGE_WRITE_MS);
			}
			count++;
		}
		await this.sleep(FLASH_PAGE_WRITE_MS);

		progress(onProgress, 'activate', total, total);
		try {
			await this.send(u32le(LEGACY_PACKET.STOP), { timeoutMs: 5000 });
		} catch (error) {
			if (error instanceof TimeoutError) {
				this.log.warn('No acknowledgement for STOP; the device probably reset already');
			} else {
				throw error;
			}
		}
		progress(onProgress, 'done', total, total);
		this.log.ok('Firmware transferred, device activates the new image');
	}
}
