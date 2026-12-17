import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GuidedFlash, previewSteps, STATUS } from '../src/guided.js';
import { LegacySerialDfu, ApplicationRunningError } from '../src/protocol/legacy-dfu.js';
import { LoopbackStream, ChattyDevice } from './sim/fakes.js';
import { legacyInitPacket, sampleImage } from './helpers.js';

// Fake app environment recording what the flow asked for.
function fakeEnv(overrides = {}) {
	const calls = [];
	const env = {
		calls,
		stream: false,
		ble: false,
		mode: undefined,
		found: {},
		touchResult: { reappeared: true, disappeared: true },
		probeResult: true,
		hasStream: () => env.stream,
		hasBle: () => env.ble,
		isWebSerial: () => true,
		linkLabel: () => (env.stream ? 'port' : null),
		deviceMode: () => env.mode,
		bleFound: () => env.found,
		async requestSerialPort(filters) {
			calls.push(['requestSerialPort', filters.length]);
			env.stream = true;
		},
		async touch() {
			calls.push(['touch']);
			env.mode = 'bootloader';
			return env.touchResult;
		},
		async probe(kind) {
			calls.push(['probe', kind]);
			return env.probeResult;
		},
		async connectBle(options) {
			calls.push(['connectBle', options?.bootloader ?? null]);
			env.ble = true;
			if (options?.bootloader) {
				env.found = { secure: true };
			}
		},
		async enterButtonless() {
			calls.push(['enterButtonless']);
			env.found = {};
		},
		async enterLegacyBle() {
			calls.push(['enterLegacyBle']);
		},
		async flash({ onProgress }) {
			calls.push(['flash']);
			onProgress({ phase: 'init packet', done: 0, total: 10 });
			onProgress({ phase: 'transfer', done: 10, total: 10 });
			onProgress({ phase: 'done', done: 10, total: 10 });
		},
		...overrides,
	};
	return env;
}

const statuses = (g) => Object.fromEntries(g.steps.map((s) => [s.id, s.status]));

test('legacy serial: one click selects the port, touches, follows the new port and flashes', async () => {
	const env = fakeEnv();
	const g = new GuidedFlash('legacy-serial', env);
	assert.equal(await g.start(), 'done');
	assert.deepEqual(env.calls.map((c) => c[0]), ['requestSerialPort', 'touch', 'flash']);
	assert.deepEqual(statuses(g), { link: 'done', bootloader: 'done', reconnect: 'done', init: 'done', firmware: 'done', restart: 'done' });
});

test('legacy serial: a new bootloader identity waits for a click, then continues', async () => {
	const env = fakeEnv({ stream: true, touchResult: { reappeared: false, disappeared: true } });
	const g = new GuidedFlash('legacy-serial', env);
	g.clickTime = -1e9;
	// Simulate the gesture window having expired after the touch.
	const realNow = performance.now.bind(performance);
	env.touch = async () => {
		env.calls.push(['touch']);
		g.clickTime = realNow() - 10000;
		return { reappeared: false, disappeared: true };
	};
	assert.equal(await g.start(), 'waiting');
	const reconnect = g.step('reconnect');
	assert.equal(reconnect.status, STATUS.action);
	assert.deepEqual(reconnect.actions.map((a) => a.id), ['filtered', 'all']);
	assert.equal(await g.act('reconnect', 'filtered'), 'done');
	assert.deepEqual(env.calls.map((c) => c[0]), ['touch', 'requestSerialPort', 'flash']);
	assert.equal(env.calls[1][1], 2); // filtered to bootloader vendor IDs
});

test('already in bootloader: no touch, reconnect skipped', async () => {
	const env = fakeEnv({ stream: true, mode: 'bootloader' });
	const g = new GuidedFlash('legacy-serial', env);
	assert.equal(await g.start(), 'done');
	assert.deepEqual(env.calls.map((c) => c[0]), ['flash']);
	assert.equal(g.step('reconnect').status, STATUS.skipped);
});

test('secure serial: no PING answer waits with RESET instructions', async () => {
	const env = fakeEnv({ stream: true, probeResult: false });
	const g = new GuidedFlash('secure-serial', env);
	assert.equal(await g.start(), 'waiting');
	assert.match(g.step('bootloader').detail, /RESET/);
	env.probeResult = true;
	assert.equal(await g.act('bootloader', 'retry'), 'done');
	assert.deepEqual(env.calls.map((c) => c[0]), ['probe', 'probe', 'flash']);
});

test('secure BLE: buttonless entry, reconnect to the bootloader, flash', async () => {
	const env = fakeEnv({ ble: true, found: { buttonless: true } });
	const g = new GuidedFlash('secure-ble', env);
	assert.equal(await g.start(), 'done');
	assert.deepEqual(env.calls.map((c) => c.join(':')), ['enterButtonless', 'connectBle:secure-ble', 'flash']);
});

test('failures mark the step and propagate', async () => {
	const env = fakeEnv({ stream: true, mode: 'bootloader', async flash() {
		throw new Error('boom');
	} });
	const g = new GuidedFlash('legacy-serial', env);
	await assert.rejects(g.start(), /boom/);
	assert.equal(g.step('init').status, STATUS.failed);
	assert.equal(g.state, 'failed');
});

test('preview ticks satisfied steps', () => {
	const env = fakeEnv({ stream: true, mode: 'bootloader' });
	const steps = previewSteps('legacy-serial', env);
	assert.deepEqual(steps.map((s) => s.status), ['done', 'done', 'skipped', 'pending', 'pending', 'pending']);
	const none = previewSteps('legacy-serial', fakeEnv());
	assert.ok(none.every((s) => s.status === 'pending'));
});

test('legacy DFU reports a running application instead of timing out', async () => {
	const dfu = new LegacySerialDfu(new LoopbackStream(new ChattyDevice()), { ackTimeoutMs: 200, sleep: async () => {} });
	const firmware = sampleImage(100);
	await assert.rejects(dfu.flash({ initPacket: legacyInitPacket(firmware), firmware }), (error) => error instanceof ApplicationRunningError && /running its application/.test(error.message));
});
