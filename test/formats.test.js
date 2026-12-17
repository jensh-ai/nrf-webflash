import { test } from 'node:test';
import assert from 'node:assert/strict';

import { crc16, crc32 } from '../src/util/crc.js';
import { readZip } from '../src/package/zip.js';
import { parseIntelHex } from '../src/package/intelhex.js';
import { buildUf2, parseUf2, isUf2 } from '../src/package/uf2.js';
import { parseLegacyInitPacket, parseSecureInitPacket, parseInitPacket } from '../src/package/initpacket.js';
import { buildZip, secureInitPacket, legacyInitPacket, sampleImage } from './helpers.js';

const enc = new TextEncoder();

test('crc16 matches CRC-16/CCITT-FALSE check value', () => {
	assert.equal(crc16(enc.encode('123456789')), 0x29B1);
});

test('crc32 matches the standard check value', () => {
	assert.equal(crc32(enc.encode('123456789')), 0xCBF43926);
	const a = enc.encode('12345');
	const b = enc.encode('6789');
	assert.equal(crc32(b, crc32(a)), 0xCBF43926);
});

test('zip reader handles stored and deflated entries', async () => {
	const big = sampleImage(5000);
	const zip = await buildZip([
		{ name: 'a.txt', data: enc.encode('hello') },
		{ name: 'b.bin', data: big, deflate: true },
	]);
	const archive = readZip(zip);
	assert.deepEqual(archive.entries.map((e) => e.name), ['a.txt', 'b.bin']);
	assert.equal(new TextDecoder().decode(await archive.read('a.txt')), 'hello');
	assert.deepEqual(await archive.read('b.bin'), big);
	await assert.rejects(archive.read('missing'));
});

test('zip reader detects corrupted data', async () => {
	const zip = await buildZip([{ name: 'a.txt', data: enc.encode('hello world') }]);
	zip[30 + 5 + 2] ^= 0xFF; // flip a byte inside the stored data
	await assert.rejects(readZip(zip).read('a.txt'), /CRC mismatch/);
});

test('intel hex parser handles extended linear addresses and merges records', () => {
	const hex = [
		':020000040002F8',
		':046000000102030492',
		':04600400050607087E',
		':00000001FF',
	].join('\n');
	const parsed = parseIntelHex(hex);
	assert.equal(parsed.sawEof, true);
	assert.equal(parsed.segments.length, 1);
	assert.equal(parsed.segments[0].address, 0x26000);
	assert.deepEqual([...parsed.segments[0].data], [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('intel hex parser rejects bad checksums', () => {
	assert.throws(() => parseIntelHex(':0400000001020304F0\n'), /Checksum/);
});

test('uf2 round trip keeps data and pads partial pages', () => {
	const data = sampleImage(600);
	const uf2 = buildUf2([{ address: 0x26010, data }], 0xADA52840);
	assert.ok(isUf2(uf2));
	assert.equal(uf2.length, 3 * 512);
	const parsed = parseUf2(uf2);
	assert.deepEqual(parsed.warnings, []);
	assert.equal(parsed.families.get(0xADA52840), 3);
	assert.equal(parsed.segments.length, 1);
	const seg = parsed.segments[0];
	assert.equal(seg.address, 0x26000);
	assert.equal(seg.data.length, 768);
	assert.deepEqual(seg.data.subarray(0x10, 0x10 + 600), data);
	assert.equal(seg.data[0], 0xFF);
});

test('legacy init packet decodes adafruit-nrfutil layout', () => {
	const bin = sampleImage(100);
	const ip = parseLegacyInitPacket(legacyInitPacket(bin, { sdReq: [0xB6, 0xFFFE] }));
	assert.equal(ip.deviceType, 0x0052);
	assert.equal(ip.deviceRevision, 0xFFFF);
	assert.deepEqual(ip.softdeviceReq, [0xB6, 0xFFFE]);
	assert.equal(ip.crc16, crc16(bin));
	assert.equal(ip.trailing, 0);
});

test('secure init packet decodes protobuf command', () => {
	const hash = new Uint8Array(32).fill(0xAB);
	const ip = parseSecureInitPacket(secureInitPacket({ appSize: 1234, hash, sdReq: [0x00, 0x100] }));
	assert.equal(ip.signed, false);
	assert.equal(ip.init.hwVersion, 52);
	assert.equal(ip.init.appSize, 1234);
	assert.equal(ip.init.type, 'application');
	assert.deepEqual(ip.init.sdReq, [0x00, 0x100]);
	assert.equal(ip.init.hashType, 'sha256');
	assert.deepEqual(ip.init.hash, hash);
});

test('parseInitPacket tells the formats apart', () => {
	const bin = sampleImage(64);
	assert.equal(parseInitPacket(legacyInitPacket(bin)).format, 'legacy');
	assert.equal(parseInitPacket(secureInitPacket({ appSize: 64, hash: new Uint8Array(32) })).format, 'secure');
});
