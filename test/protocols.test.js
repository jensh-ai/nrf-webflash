import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

import { SecureDfuClient, SecureDfuSerialLink, SecureDfuBleLink, querySecureDfuInfo } from '../src/protocol/secure-dfu.js';
import { LegacySerialDfu } from '../src/protocol/legacy-dfu.js';
import { LegacyBleDfu } from '../src/protocol/legacy-ble-dfu.js';
import { Buttonless } from '../src/protocol/buttonless.js';
import { SmpClient, SmpSerialLink, SmpBleLink } from '../src/protocol/smp.js';
import { parseMcubootImage } from '../src/package/mcuboot.js';
import { analyzeFirmware } from '../src/package/analyze.js';
import { SECURE_DFU_SERVICE, BUTTONLESS_UNBONDED } from '../src/protocol/uuids.js';
import { LoopbackStream, FakeBleConnection, FakeCharacteristic, SilentDevice } from './sim/fakes.js';
import { SecureDfuSerialDevice, secureDfuBleDevice } from './sim/secure-dfu-device.js';
import { LegacySerialDevice, legacyBleDevice } from './sim/legacy-device.js';
import { SmpSerialDevice, smpBleDevice } from './sim/smp-device.js';
import { mcubootImage } from './sim/images.js';
import { secureInitPacket, legacyInitPacket, sampleImage } from './helpers.js';

globalThis.crypto ??= webcrypto;
const noSleep = async () => {};

async function securePackage(size) {
	const firmware = sampleImage(size);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', firmware)).reverse();
	return { firmware, initPacket: secureInitPacket({ appSize: size, hash: digest }) };
}

test('Secure DFU over serial transfers a multi-object image', async () => {
	const device = new SecureDfuSerialDevice();
	const client = new SecureDfuClient(new SecureDfuSerialLink(new LoopbackStream(device)));
	const { firmware, initPacket } = await securePackage(10000);
	const steps = [];
	await client.flash({ initPacket, firmware, onProgress: (p) => steps.push(p) });
	assert.deepEqual(device.core.firmware, firmware);
	assert.equal(client.dataChunk, 64); // (131 - 1) / 2 - 1
	assert.equal(steps.at(-1).phase, 'done');
});

test('Secure DFU over serial with receipt notifications', async () => {
	const device = new SecureDfuSerialDevice({ mtu: 65 });
	const client = new SecureDfuClient(new SecureDfuSerialLink(new LoopbackStream(device)));
	const { firmware, initPacket } = await securePackage(5000);
	await client.flash({ initPacket, firmware, prn: 4 });
	assert.deepEqual(device.core.firmware, firmware);
});

test('Secure DFU retries an object after a CRC mismatch', async () => {
	const device = new SecureDfuSerialDevice({ corruptAt: 5000 });
	const client = new SecureDfuClient(new SecureDfuSerialLink(new LoopbackStream(device)));
	const { firmware, initPacket } = await securePackage(9000);
	await client.flash({ initPacket, firmware });
	assert.deepEqual(device.core.firmware, firmware);
});

test('Secure DFU reports extended errors', async () => {
	const device = new SecureDfuSerialDevice({ requiredHw: 53 });
	const client = new SecureDfuClient(new SecureDfuSerialLink(new LoopbackStream(device)));
	const { firmware, initPacket } = await securePackage(100);
	await assert.rejects(client.flash({ initPacket, firmware }), /hardware version failure/);
});

test('Secure DFU info queries', async () => {
	const client = new SecureDfuClient(new SecureDfuSerialLink(new LoopbackStream(new SecureDfuSerialDevice())));
	assert.equal(await client.ping(7), true);
	const info = await querySecureDfuInfo(client);
	assert.equal(info.protocolVersion, 1);
	assert.equal(info.hardware.part, 0x52840);
	assert.equal(info.mtu, 131);
	assert.equal(info.images.length, 2);
	assert.equal(info.images[0].type, 'bootloader');
});

test('Secure DFU over a silent link times out instead of hanging', async () => {
	const client = new SecureDfuClient(new SecureDfuSerialLink(new LoopbackStream(new SilentDevice())), { timeoutMs: 100 });
	await assert.rejects(client.ping(1), /No response to PING/);
});

test('Secure DFU over BLE', async () => {
	const { core, services } = secureDfuBleDevice();
	const link = await SecureDfuBleLink.open(new FakeBleConnection(services));
	const client = new SecureDfuClient(link);
	const { firmware, initPacket } = await securePackage(6000);
	await client.flash({ initPacket, firmware, prn: 12, bleWriteSize: 100 });
	assert.deepEqual(core.firmware, firmware);
});

test('Legacy serial DFU follows the adafruit-nrfutil sequence', async () => {
	const device = new LegacySerialDevice();
	const dfu = new LegacySerialDfu(new LoopbackStream(device), { sleep: noSleep });
	const firmware = sampleImage(3000);
	await dfu.flash({ initPacket: legacyInitPacket(firmware), firmware });
	assert.deepEqual(device.packets, [3, 1, 4, 4, 4, 4, 4, 4, 5]);
	assert.deepEqual(device.start, { mode: 4, sd: 0, bl: 0, app: 3000 });
	assert.deepEqual(device.firmware, firmware);
	assert.equal(device.crcOk, true);
});

test('Legacy serial DFU resynchronises sequence numbers and retries', async () => {
	const device = new LegacySerialDevice({ expectedSeq: 5, dropFirst: 1 });
	const dfu = new LegacySerialDfu(new LoopbackStream(device), { sleep: noSleep, ackTimeoutMs: 100 });
	const firmware = sampleImage(1200);
	await dfu.flash({ initPacket: legacyInitPacket(firmware), firmware });
	assert.deepEqual(device.firmware, firmware);
	assert.equal(device.crcOk, true);
});

test('Legacy HCI probe', async () => {
	const found = await new LegacySerialDfu(new LoopbackStream(new LegacySerialDevice())).probe(200);
	assert.equal(found.found, true);
	const silent = await new LegacySerialDfu(new LoopbackStream(new SilentDevice())).probe(100);
	assert.equal(silent.found, false);
});

test('Legacy BLE DFU', async () => {
	const { state, services } = legacyBleDevice();
	const dfu = await LegacyBleDfu.open(new FakeBleConnection(services));
	assert.deepEqual(await dfu.version(), { value: 8, inBootloader: true });
	const firmware = sampleImage(2000);
	await dfu.flash({ initPacket: legacyInitPacket(firmware), firmware, prn: 10 });
	assert.equal(state.validated, true);
	assert.equal(state.activated, true);
	assert.deepEqual(new Uint8Array(state.data), firmware);
	assert.deepEqual(state.sizes, [0, 0, 2000]);
});

test('Buttonless DFU enter bootloader', async () => {
	const c = new FakeCharacteristic(BUTTONLESS_UNBONDED);
	c.onWrite = (req) => c.notify([0x20, req[0], 0x01]);
	const b = await Buttonless.open(new FakeBleConnection({ [SECURE_DFU_SERVICE]: { [BUTTONLESS_UNBONDED]: c } }));
	await b.enterBootloader({ name: 'DfuTest' });
	assert.deepEqual([...c.writes[0]], [0x02, 7, ...new TextEncoder().encode('DfuTest')]);
	assert.deepEqual([...c.writes[1]], [0x01]);
});

test('MCUboot image parsing and analysis', async () => {
	const { image, hash } = await mcubootImage(1000);
	const parsed = parseMcubootImage(image);
	assert.equal(parsed.header.version, '1.2.3+4');
	assert.equal(parsed.hashType, 'SHA256');
	assert.deepEqual(parsed.hash, hash);
	const a = await analyzeFirmware('zephyr.signed.bin', image);
	assert.equal(a.kind, 'mcuboot');
	assert.ok(a.mcubootChecks[0].ok);
});

test('SMP over serial: echo, upload, test, reset', async () => {
	const device = new SmpSerialDevice();
	const client = new SmpClient(new SmpSerialLink(new LoopbackStream(device)));
	assert.equal(await client.echo('hi'), 'hi');
	const { image, hash } = await mcubootImage(3000);
	await client.flash({ image, hash, chunk: 256 });
	assert.deepEqual(device.core.uploaded, image);
	assert.deepEqual(device.core.stateWrites, [{ slot: 1, confirm: false }]);
	assert.equal(device.core.resets, 1);
});

test('SMP over BLE with fragmented notifications', async () => {
	const { core, services } = smpBleDevice({ recovery: true });
	const link = await SmpBleLink.open(new FakeBleConnection(services), { writeSize: 120 });
	const client = new SmpClient(link);
	const { image, hash } = await mcubootImage(2500);
	await client.flash({ image, hash, chunk: 512 });
	assert.deepEqual(core.uploaded, image);
	assert.deepEqual(core.stateWrites, []);
	assert.equal(core.resets, 1);
	assert.ok(services[Object.keys(services)[0]][Object.keys(services[Object.keys(services)[0]])[0]].writes.every((w) => w.length <= 120));
});
