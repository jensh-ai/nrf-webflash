// Guided flashing: one click on "Flash" runs every step that is still
// missing (select port, enter bootloader, reconnect, transfer). Steps that
// need a fresh user gesture (browser device choosers) or a physical action
// stop the run and become buttons; clicking one continues the run.
//
// The flow talks to the app through an `env` object so that it can be tested
// without a browser (see test/guided.test.js).

export const STATUS = {
	pending: 'pending',
	active: 'active',
	done: 'done',
	skipped: 'skipped',
	action: 'action', // waiting for the user: see step.actions
	failed: 'failed',
};

// Browsers grant device-chooser dialogs only shortly after a click
// (transient user activation, about 5 s in Chromium). Stay below that.
const GESTURE_WINDOW_MS = 4000;

// USB vendor IDs of bootloaders that appear after a 1200 bps touch.
export const LEGACY_BOOTLOADER_FILTERS = [{ usbVendorId: 0x239A }, { usbVendorId: 0x2886 }];
export const NORDIC_FILTERS = [{ usbVendorId: 0x1915 }];

const TRANSFER_STEPS = {
	dfu: [
		{ id: 'init', label: 'Init packet transferred' },
		{ id: 'firmware', label: 'Firmware transferred' },
		{ id: 'restart', label: 'Device restarted into the new firmware' },
	],
	smp: [
		{ id: 'firmware', label: 'Image uploaded' },
		{ id: 'restart', label: 'Device reset' },
	],
};

export function planSteps(pathId) {
	const serial = pathId.endsWith('serial');
	const steps = [serial
		? { id: 'link', label: 'Serial port selected' }
		: { id: 'link', label: 'Bluetooth device connected' }];
	switch (pathId) {
		case 'legacy-serial':
			steps.push({ id: 'bootloader', label: 'Bootloader running (1200 bps touch if needed)' });
			steps.push({ id: 'reconnect', label: 'Bootloader port selected' });
			break;
		case 'secure-serial':
			steps.push({ id: 'bootloader', label: 'Bootloader answers (Secure DFU PING)' });
			break;
		case 'smp-serial':
			steps.push({ id: 'bootloader', label: 'SMP server answers (MCUboot serial recovery)' });
			break;
		case 'secure-ble':
			steps.push({ id: 'bootloader', label: 'Bootloader running (buttonless entry if needed)' });
			steps.push({ id: 'reconnect', label: 'Connected to the bootloader' });
			break;
		case 'legacy-ble':
			steps.push({ id: 'bootloader', label: 'Bootloader running (legacy entry if needed)' });
			steps.push({ id: 'reconnect', label: 'Connected to the bootloader' });
			break;
		case 'smp-ble':
			steps.push({ id: 'bootloader', label: 'SMP service present' });
			break;
		default:
			throw new Error(`Unknown flash path ${pathId}`);
	}
	steps.push(...TRANSFER_STEPS[pathId.startsWith('smp') ? 'smp' : 'dfu']);
	return steps.map((s) => ({ ...s, status: STATUS.pending, detail: '', actions: [] }));
}

// Show the plan with the steps that are already satisfied ticked.
export function previewSteps(pathId, env) {
	const steps = planSteps(pathId);
	const link = steps[0];
	if (pathId.endsWith('serial') ? env.hasStream() : env.hasBle()) {
		link.status = STATUS.done;
		link.detail = env.linkLabel();
	}
	const bootloader = steps.find((s) => s.id === 'bootloader');
	if (link.status === STATUS.done && bootloaderReady(pathId, env)) {
		bootloader.status = STATUS.done;
		const reconnect = steps.find((s) => s.id === 'reconnect');
		if (reconnect) {
			reconnect.status = STATUS.skipped;
		}
	}
	return steps;
}

function bootloaderReady(pathId, env) {
	const found = env.bleFound();
	switch (pathId) {
		case 'legacy-serial':
		case 'secure-serial':
		case 'smp-serial':
			return env.deviceMode() === 'bootloader';
		case 'secure-ble':
			return Boolean(found.secure);
		case 'legacy-ble':
			return Boolean(found.legacy) && found.legacyVersion !== 1;
		case 'smp-ble':
			return Boolean(found.smp);
		default:
			return false;
	}
}

export class GuidedFlash extends EventTarget {
	constructor(pathId, env) {
		super();
		this.pathId = pathId;
		this.env = env;
		this.steps = planSteps(pathId);
		this.clickTime = 0;
		this.state = 'idle'; // idle | running | waiting | done | failed
		this.error = null;
	}

	step(id) {
		return this.steps.find((s) => s.id === id);
	}

	#set(id, status, detail = '', actions = []) {
		const s = this.step(id);
		if (!s) {
			return;
		}
		s.status = status;
		s.detail = detail;
		s.actions = actions;
		this.dispatchEvent(new Event('change'));
	}

	#gesture() {
		return performance.now() - this.clickTime < GESTURE_WINDOW_MS;
	}

	// Called from a click on "Flash".
	async start({ signal } = {}) {
		this.clickTime = performance.now();
		this.signal = signal;
		return this.#run();
	}

	// Called from a click on a step's action button.
	async act(stepId, actionId) {
		this.clickTime = performance.now();
		const s = this.step(stepId);
		const action = s?.actions.find((a) => a.id === actionId);
		if (!action) {
			throw new Error(`No action ${actionId} on step ${stepId}`);
		}
		this.#set(stepId, STATUS.active, action.label);
		try {
			const result = await action.run();
			if (result?.status === STATUS.action) {
				this.state = 'waiting';
				this.#set(stepId, STATUS.action, result.detail, result.actions);
				return 'waiting';
			}
			this.#set(stepId, result?.status ?? STATUS.done, result?.detail ?? '');
		} catch (error) {
			this.#fail(stepId, error);
			throw error;
		}
		return this.#run();
	}

	#fail(stepId, error) {
		this.state = 'failed';
		this.error = error;
		const isCancel = error?.name === 'NotFoundError' || error?.name === 'AbortError';
		this.#set(stepId, isCancel ? STATUS.action : STATUS.failed, isCancel ? 'Cancelled' : error.message, isCancel ? this.#retryActions(stepId) : []);
	}

	#retryActions(stepId) {
		const handler = this.#handlers()[stepId];
		return [{ id: 'retry', label: 'Retry', run: () => handler(true) }];
	}

	async #run() {
		this.state = 'running';
		this.dispatchEvent(new Event('change'));
		const handlers = this.#handlers();
		for (const s of this.steps) {
			if (s.status === STATUS.done || s.status === STATUS.skipped) {
				continue;
			}
			if (this.signal?.aborted) {
				throw new DOMException('Aborted by user', 'AbortError');
			}
			this.#set(s.id, STATUS.active, s.detail);
			let result;
			try {
				result = await handlers[s.id]();
			} catch (error) {
				this.#fail(s.id, error);
				throw error;
			}
			if (result?.status === STATUS.action) {
				this.state = 'waiting';
				this.#set(s.id, STATUS.action, result.detail, result.actions);
				return 'waiting';
			}
			if (result?.status === 'transfer-done') {
				break;
			}
			this.#set(s.id, result?.status ?? STATUS.done, result?.detail ?? '');
		}
		this.state = 'done';
		this.dispatchEvent(new Event('change'));
		return 'done';
	}

	// --- step handlers -----------------------------------------------------------

	#handlers() {
		const env = this.env;
		const serial = this.pathId.endsWith('serial');
		const waitFor = (detail, actions) => ({ status: STATUS.action, detail, actions });

		const selectPort = async (filters, label) => {
			await env.requestSerialPort(filters);
			return { status: STATUS.done, detail: env.linkLabel() ?? label };
		};

		const link = async () => {
			if (serial ? env.hasStream() : env.hasBle()) {
				return { detail: env.linkLabel() };
			}
			const run = serial ? () => selectPort([], 'port selected') : async () => {
				await env.connectBle();
				return { status: STATUS.done, detail: env.linkLabel() };
			};
			if (this.#gesture()) {
				return run();
			}
			return waitFor('', [{ id: 'select', label: serial ? 'Select serial port' : 'Connect Bluetooth', run }]);
		};

		const reconnectSerial = (filters) => {
			const filtered = { id: 'filtered', label: 'Select bootloader port', run: () => selectPort(filters) };
			const all = { id: 'all', label: 'Show all ports', run: () => selectPort([]) };
			if (this.#gesture()) {
				return selectPort(filters);
			}
			return waitFor('The bootloader appeared as a new USB device; the browser needs your permission for it.', [filtered, all]);
		};

		const reconnectBle = () => {
			const run = async () => {
				await env.connectBle({ bootloader: this.pathId });
				if (!bootloaderReady(this.pathId, env)) {
					throw new Error('The selected device does not offer the bootloader service');
				}
				return { status: STATUS.done, detail: env.linkLabel() };
			};
			if (this.#gesture()) {
				return run();
			}
			return waitFor('The device restarted into its bootloader. Select it again (Secure DFU bootloaders often advertise as "DfuTarg").', [{ id: 'connect', label: 'Connect to bootloader', run }]);
		};

		const bootloader = async (retry = false) => {
			if (bootloaderReady(this.pathId, env) && !retry) {
				this.#set('reconnect', STATUS.skipped, 'already in bootloader');
				return { detail: 'already running' };
			}
			switch (this.pathId) {
				case 'legacy-serial': {
					if (!env.isWebSerial()) {
						this.#set('reconnect', STATUS.skipped);
						return { status: STATUS.skipped, detail: 'not possible over WebUSB: double-tap reset to enter the bootloader' };
					}
					const r = await env.touch();
					if (r.reappeared) {
						this.#set('reconnect', STATUS.done, `switched automatically to ${env.linkLabel()}`);
						return { detail: '1200 bps touch, device re-enumerated' };
					}
					if (r.disappeared) {
						return { detail: '1200 bps touch, device re-enumerated' };
					}
					this.#set('reconnect', STATUS.skipped, 'port unchanged');
					return { detail: 'no reaction to the touch; assuming the bootloader is already running' };
				}
				case 'secure-serial':
				case 'smp-serial': {
					const kind = this.pathId === 'secure-serial' ? 'secure' : 'smp';
					if (await env.probe(kind)) {
						return { detail: 'answers' };
					}
					const hint = kind === 'secure'
						? 'No answer. Press the RESET button (nRF52840 Dongle: the red LED starts pulsing), then select the bootloader port.'
						: 'No answer. Put the device into MCUboot serial recovery (e.g. hold its recovery button while resetting), then retry.';
					const actions = kind === 'secure'
						? [
							{ id: 'select', label: 'Select bootloader port', run: async () => {
								await env.requestSerialPort(NORDIC_FILTERS);
								return bootloader(true);
							} },
							{ id: 'retry', label: 'Retry on this port', run: () => bootloader(true) },
						]
						: [{ id: 'retry', label: 'Retry', run: () => bootloader(true) }];
					if (retry) {
						throw new Error(hint);
					}
					return waitFor(hint, actions);
				}
				case 'secure-ble': {
					const found = env.bleFound();
					if (found.buttonless) {
						await env.enterButtonless();
						return { detail: 'buttonless entry, device restarts' };
					}
					throw new Error('The device offers neither the Secure DFU bootloader nor buttonless DFU');
				}
				case 'legacy-ble': {
					const found = env.bleFound();
					if (found.legacy && found.legacyVersion === 1) {
						await env.enterLegacyBle();
						return { detail: 'legacy entry, device restarts' };
					}
					throw new Error('The device offers no legacy DFU service');
				}
				case 'smp-ble':
					throw new Error('The device offers no SMP service');
				default:
					throw new Error(`Unknown path ${this.pathId}`);
			}
		};

		const reconnect = async () => (serial ? reconnectSerial(LEGACY_BOOTLOADER_FILTERS) : reconnectBle());

		// The transfer covers init, firmware and restart; progress phases tick the steps.
		const transfer = async () => {
			const dfu = !this.pathId.startsWith('smp');
			await env.flash({
				signal: this.signal,
				onProgress: (p) => {
					env.onProgress?.(p);
					if (dfu && p.phase === 'init packet') {
						this.#set('init', STATUS.active);
					} else if (p.phase === 'transfer') {
						if (dfu && this.step('init').status !== STATUS.done) {
							this.#set('init', STATUS.done);
						}
						const s = this.step('firmware');
						s.status = STATUS.active;
						s.detail = p.total ? `${Math.round((p.done / p.total) * 100)} %` : '';
						this.dispatchEvent(new Event('change'));
					} else if (p.phase === 'activate' || p.phase === 'validate' || p.phase === 'reset') {
						this.#set('firmware', STATUS.done);
						this.#set('restart', STATUS.active);
					}
				},
			});
			for (const id of ['init', 'firmware', 'restart']) {
				if (this.step(id)) {
					this.#set(id, STATUS.done);
				}
			}
			return { status: 'transfer-done' };
		};

		return {
			link,
			bootloader,
			reconnect,
			init: transfer,
			firmware: transfer,
			restart: transfer,
		};
	}
}
