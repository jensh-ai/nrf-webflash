import { test } from 'node:test';
import assert from 'node:assert/strict';

import { probeStream, identifyBle } from '../src/probe/active.js';
import { DeviceProfile } from '../src/probe/profile.js';
import { inferConclusions } from '../src/probe/infer.js';
import { availablePaths, runFlash } from '../src/flash.js';
import { analyzeFirmware } from '../src/package/analyze.js';
import { SECURE_DFU_SERVICE, BUTTONLESS_UNBONDED } from '../src/protocol/uuids.js';
import { LoopbackStream, FakeBleConnection, FakeCharacteristic, SilentDevice, ChattyDevice } from './sim/fakes.js';
import { SecureDfuSerialDevice, secureDfuBleDevice } from './sim/secure-dfu-device.js';
import { LegacySerialDevice, legacyBleDevice } from './sim/legacy-device.js';
import { SmpSerialDevice, smpBleDevice } from './sim/smp-device.js';
import { mcubootImage } from './sim/images.js';

test('probe identifies a Secure DFU bootloader', async () => {
	const profile = new DeviceProfile();
	const result = await probeStream(new LoopbackStream(new SecureDfuSerialDevice()), profile);
	assert.equal(result, 'secure');
	assert.match(profile.get('dfu.hardware'), /part 52840/);
	assert.match(profile.get('dfu.images'), /bootloader/);
	const c = inferConclusions(profile);
	assert.equal(c.family, 'nordic-open');
	assert.equal(c.familyConfidence, 'certain');
	assert.equal(c.mode, 'bootloader');
});

test('probe identifies an SMP server', async () => {
	const profile = new DeviceProfile();
	const result = await probeStream(new LoopbackStream(new SmpSerialDevice()), profile, { timeoutMs: 200 });
	assert.equal(result, 'smp');
	assert.match(profile.get('smp.images'), /slot 0: v0.9.0 active/);
	assert.equal(inferConclusions(profile).family, 'mcuboot');
});

test('probe identifies a legacy bootloader only when enabled', async () => {
	const profile = new DeviceProfile();
	assert.equal(await probeStream(new LoopbackStream(new LegacySerialDevice()), profile, { timeoutMs: 150 }), null);
	assert.match(profile.get('probe.result'), /legacy probe not enabled/);
	const result = await probeStream(new LoopbackStream(new LegacySerialDevice()), profile, { timeoutMs: 150, includeLegacy: true });
	assert.equal(result, 'legacy');
	assert.equal(inferConclusions(profile).family, 'adafruit');
});

test('probe of a silent device reports and does not hang', async () => {
	const profile = new DeviceProfile();
	const started = Date.now();
	const result = await probeStream(new LoopbackStream(new SilentDevice()), profile, { timeoutMs: 100, includeLegacy: true });
	assert.equal(result, null);
	assert.ok(Date.now() - started < 3000);
	assert.equal(profile.get('probe.result'), 'No bootloader protocol answered');
});

test('BLE identification by GATT services', async () => {
	const profile = new DeviceProfile();
	const secure = secureDfuBleDevice();
	const conn = Object.assign(new FakeBleConnection(secure.services), { name: 'DfuTarg' });
	const found = await identifyBle(conn, profile);
	assert.equal(found.secure, true);
	assert.equal(inferConclusions(profile).family, 'nordic-open');

	const buttonless = new FakeCharacteristic(BUTTONLESS_UNBONDED);
	const app = Object.assign(new FakeBleConnection({ [SECURE_DFU_SERVICE]: { [BUTTONLESS_UNBONDED]: buttonless } }), { name: 'MyApp' });
	const f2 = await identifyBle(app, profile);
	assert.equal(f2.buttonless, true);
	assert.equal(inferConclusions(profile).mode, 'application');

	const legacy = legacyBleDevice({ version: 1 });
	const f3 = await identifyBle(Object.assign(new FakeBleConnection(legacy.services), { name: 'AdaDFU' }), profile);
	assert.equal(f3.legacyVersion, 1);
	assert.equal(inferConclusions(profile).mode, 'application');
});

test('flash paths depend on file type and connections', async () => {
	const { image } = await mcubootImage(500);
	const a = await analyzeFirmware('app.bin', image);
	const none = availablePaths(a);
	assert.deepEqual(none.map((p) => p.id), ['smp-serial', 'smp-ble']);
	assert.ok(none.every((p) => !p.available));
	const withBle = availablePaths(a, { ble: {}, bleServices: { smp: true } });
	assert.equal(withBle.find((p) => p.id === 'smp-ble').available, true);
});

test('runFlash over BLE SMP end to end', async () => {
	const { image } = await mcubootImage(1500);
	const a = await analyzeFirmware('app.bin', image);
	const dev = smpBleDevice({ recovery: true });
	await runFlash({ pathId: 'smp-ble', analysis: a, ble: new FakeBleConnection(dev.services), options: { bleWriteSize: 200 } });
	assert.deepEqual(dev.core.uploaded, image);
	const ble = smpBleDevice();
	assert.ok(ble.core);
});

test('probe of an application console records its output instead of failing', async () => {
	const profile = new DeviceProfile();
	const result = await probeStream(new LoopbackStream(new ChattyDevice()), profile, { timeoutMs: 150, includeLegacy: true });
	assert.equal(result, null);
	assert.match(profile.get('probe.noise'), /app> unknown command/);
});
