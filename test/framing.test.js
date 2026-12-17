import { test } from 'node:test';
import assert from 'node:assert/strict';

import { slipEncode, slipDecode, slipFrameLength, SlipDecoder } from '../src/framing/slip.js';
import { buildHciPacket, parseHciFrame, buildHciAck } from '../src/framing/hci.js';
import { encodeSmpSerial, SmpSerialDecoder } from '../src/framing/smp-serial.js';
import { cborEncode, cborDecode } from '../src/util/cbor.js';
import { crc16Xmodem } from '../src/util/crc.js';
import { sampleImage } from './helpers.js';

test('SLIP escapes END and ESC and round-trips', () => {
	const data = new Uint8Array([1, 0xC0, 2, 0xDB, 3]);
	const encoded = slipEncode(data);
	assert.deepEqual([...encoded], [1, 0xDB, 0xDC, 2, 0xDB, 0xDD, 3, 0xC0]);
	assert.deepEqual(slipDecode(encoded), data);
	assert.equal(slipFrameLength(new Uint8Array([0xC0, 0xC0, 5, 0xC0, 7])), 4);
	assert.equal(slipFrameLength(new Uint8Array([0xC0, 5])), 0);
	const frames = [];
	new SlipDecoder().push(new Uint8Array([0xC0, ...encoded, ...slipEncode([9])]), (f) => frames.push([...f]));
	assert.deepEqual(frames, [[...data], [9]]);
});

test('HCI packet matches adafruit-nrfutil layout', () => {
	const pkt = buildHciPacket(1, [0x03, 0, 0, 0]);
	assert.equal(pkt[0], 0xC0);
	assert.equal(pkt[pkt.length - 1], 0xC0);
	const frame = slipDecode(pkt);
	// seq 1, ack 2, integrity, reliable
	assert.equal(frame[0], 0x01 | (2 << 3) | 0x40 | 0x80);
	// type 14, length 4
	assert.equal(frame[1], 14 | (4 << 4));
	const h = parseHciFrame(frame);
	assert.ok(h.valid);
	assert.equal(h.seq, 1);
	assert.deepEqual([...h.payload], [3, 0, 0, 0]);
	const ack = parseHciFrame(slipDecode(buildHciAck(5)));
	assert.ok(ack.valid);
	assert.equal(ack.ack, 5);
	frame[5] ^= 1;
	assert.equal(parseHciFrame(frame).valid, false);
});

test('SMP serial framing splits long packets into 127-byte lines', () => {
	const packet = sampleImage(400);
	const encoded = encodeSmpSerial(packet);
	const lines = [];
	let current = [];
	for (const b of encoded) {
		if (b === 0x0A) {
			lines.push(current);
			current = [];
		} else {
			current.push(b);
		}
	}
	assert.ok(lines.length > 1);
	assert.deepEqual(lines[0].slice(0, 2), [0x06, 0x09]);
	assert.deepEqual(lines[1].slice(0, 2), [0x04, 0x14]);
	assert.ok(lines.every((l) => l.length + 1 <= 127));
	const decoder = new SmpSerialDecoder();
	let result = null;
	for (const l of lines) {
		result = decoder.pushLine(new Uint8Array(l)) ?? result;
	}
	assert.deepEqual(result, packet);
});

test('CRC-16/XMODEM check value', () => {
	assert.equal(crc16Xmodem(new TextEncoder().encode('123456789')), 0x31C3);
});

test('CBOR round trip and indefinite-length decoding', () => {
	const value = { off: 70000, data: new Uint8Array([1, 2, 3]), len: 5, ok: true, neg: -300, list: ['a', 1], nested: { x: null } };
	assert.deepEqual(cborDecode(cborEncode(value)), value);
	// {_ "rc": 0, "off": 512 } with indefinite map
	const indefinite = new Uint8Array([0xBF, 0x62, 0x72, 0x63, 0x00, 0x63, 0x6F, 0x66, 0x66, 0x19, 0x02, 0x00, 0xFF]);
	assert.deepEqual(cborDecode(indefinite), { rc: 0, off: 512 });
	assert.equal(cborDecode(new Uint8Array([0xF9, 0x3C, 0x00])), 1);
});
