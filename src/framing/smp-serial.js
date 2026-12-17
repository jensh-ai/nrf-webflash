// SMP serial transport encoding (as used by mcumgr, Zephyr and MCUboot serial
// recovery):
//
//   body  = u16 big-endian length (packet + 2) | packet | CRC-16/XMODEM (big-endian)
//   text  = base64(body)
//   lines = first chunk prefixed 0x06 0x09, further chunks prefixed 0x04 0x14,
//           each line terminated by '\n' and at most 127 bytes long.

import { crc16Xmodem } from '../util/crc.js';

export const SMP_FRAME_START = [0x06, 0x09];
export const SMP_FRAME_CONTINUE = [0x04, 0x14];
export const SMP_MAX_LINE = 127;

function toBase64(bytes) {
	let binary = '';
	for (const b of bytes) {
		binary += String.fromCharCode(b);
	}
	return btoa(binary);
}

function fromBase64(text) {
	const binary = atob(text);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		out[i] = binary.charCodeAt(i);
	}
	return out;
}

export function encodeSmpSerial(packet) {
	const length = packet.length + 2;
	const body = new Uint8Array(2 + packet.length + 2);
	body[0] = length >> 8;
	body[1] = length & 0xFF;
	body.set(packet, 2);
	const crc = crc16Xmodem(packet);
	body[2 + packet.length] = crc >> 8;
	body[3 + packet.length] = crc & 0xFF;
	const text = toBase64(body);
	// Payload per line: 127 - 2 (prefix) - 1 (newline), rounded down to a multiple of 4.
	const perLine = Math.floor((SMP_MAX_LINE - 3) / 4) * 4;
	const out = [];
	for (let i = 0; i < text.length; i += perLine) {
		out.push(...(i === 0 ? SMP_FRAME_START : SMP_FRAME_CONTINUE));
		for (const ch of text.slice(i, i + perLine)) {
			out.push(ch.charCodeAt(0));
		}
		out.push(0x0A);
	}
	return new Uint8Array(out);
}

function lineLength(buffer) {
	const nl = buffer.indexOf(0x0A);
	return nl < 0 ? 0 : nl + 1;
}

// Incremental decoder working on complete lines.
export class SmpSerialDecoder {
	#text = null;
	noise = [];

	// Feed one line (without the newline). Returns a packet when complete.
	pushLine(line) {
		const start = line[0] === SMP_FRAME_START[0] && line[1] === SMP_FRAME_START[1];
		const cont = line[0] === SMP_FRAME_CONTINUE[0] && line[1] === SMP_FRAME_CONTINUE[1];
		const text = new TextDecoder().decode(line.subarray(2)).trim();
		if (start) {
			this.#text = text;
		} else if (cont && this.#text !== null) {
			this.#text += text;
		} else {
			this.noise.push(line);
			return null;
		}
		let body;
		try {
			body = fromBase64(this.#text);
		} catch {
			return null; // incomplete base64 group, wait for more
		}
		if (body.length < 2) {
			return null;
		}
		const length = (body[0] << 8) | body[1];
		if (body.length - 2 < length) {
			return null;
		}
		this.#text = null;
		const packet = body.slice(2, length);
		const crc = (body[length] << 8) | body[length + 1];
		if (crc !== crc16Xmodem(packet)) {
			throw new Error('SMP serial: CRC mismatch');
		}
		return packet;
	}
}

// Read one SMP packet from a ByteStream. Returns { packet } or
// { packet: null, noise } on timeout.
export async function readSmpSerialPacket(stream, timeoutMs) {
	const decoder = new SmpSerialDecoder();
	const deadline = performance.now() + timeoutMs;
	for (;;) {
		const left = deadline - performance.now();
		const result = await stream.readUntil(lineLength, Math.max(0, left));
		if (result.timedOut) {
			return { packet: null, noise: decoder.noise, partial: result.partial };
		}
		const line = result.bytes.subarray(0, result.bytes.length - 1);
		const packet = decoder.pushLine(line[line.length - 1] === 0x0D ? line.subarray(0, line.length - 1) : line);
		if (packet) {
			return { packet, noise: decoder.noise };
		}
	}
}
