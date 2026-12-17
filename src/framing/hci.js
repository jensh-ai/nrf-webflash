// Three-wire UART / HCI style packets used by the legacy Nordic serial DFU
// (nRF5 SDK <= 11, Adafruit nRF52 bootloader). Layout follows adafruit-nrfutil.
//
// Header (4 bytes):
//   byte 0: seq (bits 0-2) | ack (bits 3-5) | data integrity (bit 6) | reliable (bit 7)
//   byte 1: packet type (bits 0-3) | length bits 0-3 (bits 4-7)
//   byte 2: length bits 4-11
//   byte 3: two's complement checksum of bytes 0-2
// Payload, then CRC16 (little-endian) over header + payload if data integrity is set.

import { crc16 } from '../util/crc.js';
import { slipEncode } from './slip.js';

export const HCI_PACKET_TYPE_VENDOR = 14;
export const HCI_PACKET_TYPE_ACK = 0;

export function hciHeader(seq, ack, dataIntegrity, reliable, type, length) {
	const h = [
		(seq & 7) | ((ack & 7) << 3) | (dataIntegrity ? 0x40 : 0) | (reliable ? 0x80 : 0),
		(type & 0x0F) | ((length & 0x0F) << 4),
		(length & 0x0FF0) >> 4,
	];
	h.push((~(h[0] + h[1] + h[2]) + 1) & 0xFF);
	return h;
}

// Build a reliable vendor packet with CRC, SLIP-wrapped with END on both sides.
export function buildHciPacket(seq, payload) {
	const body = [...hciHeader(seq, (seq + 1) % 8, true, true, HCI_PACKET_TYPE_VENDOR, payload.length), ...payload];
	const crc = crc16(body);
	body.push(crc & 0xFF, (crc >> 8) & 0xFF);
	return slipEncode(body, { leadingEnd: true });
}

// Parse a decoded (un-SLIPped) frame.
export function parseHciFrame(frame) {
	if (frame.length < 4) {
		return { valid: false, reason: `frame too short (${frame.length} bytes)` };
	}
	const sum = (frame[0] + frame[1] + frame[2] + frame[3]) & 0xFF;
	const header = {
		seq: frame[0] & 7,
		ack: (frame[0] >> 3) & 7,
		dataIntegrity: (frame[0] & 0x40) !== 0,
		reliable: (frame[0] & 0x80) !== 0,
		type: frame[1] & 0x0F,
		length: ((frame[1] >> 4) & 0x0F) | (frame[2] << 4),
	};
	if (sum !== 0) {
		return { valid: false, reason: 'header checksum mismatch', ...header };
	}
	const expected = 4 + header.length + (header.dataIntegrity ? 2 : 0);
	if (frame.length !== expected) {
		return { valid: false, reason: `length ${frame.length}, expected ${expected}`, ...header };
	}
	const payload = frame.slice(4, 4 + header.length);
	if (header.dataIntegrity) {
		const crc = frame[4 + header.length] | (frame[5 + header.length] << 8);
		if (crc !== crc16(frame.subarray(0, 4 + header.length))) {
			return { valid: false, reason: 'CRC mismatch', ...header };
		}
	}
	return { valid: true, ...header, payload };
}

// An unreliable acknowledgement as sent by the bootloader.
export function buildHciAck(ack) {
	return slipEncode(hciHeader(0, ack, false, false, HCI_PACKET_TYPE_ACK, 0), { leadingEnd: true });
}
