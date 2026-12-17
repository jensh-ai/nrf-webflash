import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

import { analyzeFirmware } from '../src/package/analyze.js';
import { buildUf2 } from '../src/package/uf2.js';
import { DeviceProfile } from '../src/probe/profile.js';
import { inferConclusions, checkCompatibility, appStartForSoftdevice } from '../src/probe/infer.js';
import { parseInfoUf2, collectUf2InfoFacts, collectUsbIdFacts } from '../src/probe/passive.js';
import { buildZip, secureInitPacket, legacyInitPacket, sampleImage } from './helpers.js';

globalThis.crypto ??= webcrypto;
const enc = new TextEncoder();

async function legacyPackage(bin) {
	const manifest = { manifest: { application: { bin_file: 'app.bin', dat_file: 'app.dat' }, dfu_version: 0.5 } };
	return buildZip([
		{ name: 'manifest.json', data: enc.encode(JSON.stringify(manifest)) },
		{ name: 'app.bin', data: bin, deflate: true },
		{ name: 'app.dat', data: legacyInitPacket(bin) },
	]);
}

async function securePackage(bin, { tamper = false } = {}) {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bin)).reverse();
	if (tamper) {
		digest[0] ^= 1;
	}
	const manifest = { manifest: { application: { bin_file: 'app.bin', dat_file: 'app.dat' } } };
	return buildZip([
		{ name: 'manifest.json', data: enc.encode(JSON.stringify(manifest)) },
		{ name: 'app.bin', data: bin, deflate: true },
		{ name: 'app.dat', data: secureInitPacket({ appSize: bin.length, hash: digest }) },
	]);
}

test('legacy DFU package is classified and verified', async () => {
	const bin = sampleImage(3000);
	const a = await analyzeFirmware('fw.zip', await legacyPackage(bin));
	assert.equal(a.kind, 'dfu-legacy');
	assert.deepEqual(a.errors, []);
	assert.equal(a.images.length, 1);
	assert.ok(a.images[0].checks.length > 0);
	assert.ok(a.images[0].checks.every((c) => c.ok));
});

test('secure DFU package is classified and verified', async () => {
	const bin = sampleImage(3000);
	const a = await analyzeFirmware('fw.zip', await securePackage(bin));
	assert.equal(a.kind, 'dfu-secure');
	assert.deepEqual(a.errors, []);
	assert.ok(a.images[0].checks.every((c) => c.ok));
});

test('hash mismatch is reported, not thrown', async () => {
	const bin = sampleImage(3000);
	const a = await analyzeFirmware('fw.zip', await securePackage(bin, { tamper: true }));
	assert.equal(a.kind, 'dfu-secure');
	assert.ok(a.images[0].checks.some((c) => !c.ok));
});

test('garbage input yields a result with errors instead of throwing', async () => {
	const zipLike = new Uint8Array([0x50, 0x4B, 0x03, 0x04, 1, 2, 3]);
	const a = await analyzeFirmware('broken.zip', zipLike);
	assert.ok(a.errors.length > 0);
	const b = await analyzeFirmware('random.bin', sampleImage(77));
	assert.equal(b.kind, 'bin');
	assert.equal(b.segments[0].address, null);
});

test('uf2 and hex files are recognised', async () => {
	const uf2 = buildUf2([{ address: 0x27000, data: sampleImage(300) }], 0xADA52840);
	const a = await analyzeFirmware('x.uf2', uf2);
	assert.equal(a.kind, 'uf2');
	assert.equal(a.uf2.families[0].name, 'nRF52840');
	const h = await analyzeFirmware('x.hex', enc.encode(':0400000001020304F2\n:00000001FF\n'));
	assert.equal(h.kind, 'hex');
	assert.equal(h.segments[0].data.length, 4);
});

test('INFO_UF2.TXT parsing and inference', () => {
	const text = 'UF2 Bootloader 0.6.0 lib/nrfx (v2.0.0) s140 6.1.1\r\nModel: Test Board\r\nBoard-ID: nRF52840-Test\r\nSoftDevice: S140 version 6.1.1\r\nDate: Jun 19 2021\r\n';
	const info = parseInfoUf2(text);
	assert.equal(info.model, 'Test Board');
	assert.equal(info['board-id'], 'nRF52840-Test');
	const profile = new DeviceProfile();
	collectUf2InfoFacts(profile, text);
	const result = inferConclusions(profile);
	assert.equal(result.family, 'adafruit');
	assert.equal(result.familyConfidence, 'certain');
	assert.equal(profile.get('bootloader.appStart'), '0x26000');
});

test('application start follows SoftDevice major version', () => {
	assert.equal(appStartForSoftdevice('S140 version 6.1.1'), 0x26000);
	assert.equal(appStartForSoftdevice('S140 7.3.0'), 0x27000);
	assert.equal(appStartForSoftdevice('unknown'), null);
});

test('Nordic dongle bootloader is recognised and legacy packages are flagged', async () => {
	const profile = new DeviceProfile();
	collectUsbIdFacts(profile, 0x1915, 0x521F, 'test');
	const result = inferConclusions(profile);
	assert.equal(result.family, 'nordic-open');
	assert.equal(result.mode, 'bootloader');
	const a = await analyzeFirmware('fw.zip', await legacyPackage(sampleImage(100)));
	const notes = checkCompatibility(a, profile);
	assert.ok(notes.some((n) => n.level === 'error'));
});

test('unknown device yields an explicit unknown conclusion', () => {
	const profile = new DeviceProfile();
	collectUsbIdFacts(profile, 0x1234, 0x5678, 'test');
	inferConclusions(profile);
	assert.equal(profile.get('bootloader.family'), 'unknown');
	assert.match(profile.get('bootloader.reason'), /No rule matched/);
});
