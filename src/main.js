// Application wiring: user actions add facts to the profile, the profile and
// the firmware analysis are re-rendered after every step.

import { $, el } from './ui/dom.js';
import { Log } from './ui/log.js';
import { renderProfile, renderAnalysis } from './ui/render.js';
import { renderTree } from './ui/tree.js';
import { DeviceProfile, CONFIDENCE } from './probe/profile.js';
import { collectBrowserFacts, collectSerialPortFacts, collectWebUsbFacts, collectUf2InfoFacts } from './probe/passive.js';
import { probeStream, identifyBle } from './probe/active.js';
import { inferConclusions, checkCompatibility } from './probe/infer.js';
import { SerialTransport } from './transport/serial.js';
import { WebUsbDevice } from './transport/webusb.js';
import { BleConnection } from './transport/ble.js';
import { Buttonless } from './protocol/buttonless.js';
import { LegacyBleDfu } from './protocol/legacy-ble-dfu.js';
import { analyzeFirmware, summarizeAnalysis } from './package/analyze.js';
import { buildUf2, UF2_FAMILY_LIST } from './package/uf2.js';
import { availablePaths, flashableImages, runFlash } from './flash.js';
import { describeBytes, hex, formatSize } from './util/bytes.js';
import { sleep } from './util/timeout.js';

const log = new Log($('log'));
const profile = new DeviceProfile();
const state = {
	serial: null, // SerialTransport (Web Serial)
	usb: null, // WebUsbDevice (descriptors)
	stream: null, // the byte stream used for probing / flashing (serial or WebUSB CDC)
	streamLabel: null,
	ble: null, // BleConnection
	bleFound: {},
	analysis: null,
	busy: false,
	abort: null,
	flash: { pathId: null, imageRole: null, prn: '', bleWriteSize: 244, smpChunk: 256 },
	view: loadSetting('view', 'table'),
	treeOpen: new Set(),
	treeClosed: new Set(),
};

// Per-browser UI preference; storage may be unavailable (private mode, sandbox).
function loadSetting(key, fallback) {
	try {
		return localStorage.getItem(`nrf-webflash.${key}`) ?? fallback;
	} catch {
		return fallback;
	}
}

function saveSetting(key, value) {
	try {
		localStorage.setItem(`nrf-webflash.${key}`, value);
	} catch {
		// Not persisted; the choice still applies to this page.
	}
}

// --- rendering --------------------------------------------------------------

let renderQueued = false;
function scheduleRender() {
	if (renderQueued) {
		return;
	}
	renderQueued = true;
	requestAnimationFrame(() => {
		renderQueued = false;
		renderWhatWeKnow();
		renderFirmware();
		renderConnection();
	});
}
profile.addEventListener('change', scheduleRender);

function update() {
	inferConclusions(profile);
	scheduleRender();
}

function treeContext() {
	return {
		open: state.treeOpen,
		closed: state.treeClosed,
		onToggle(id, open) {
			(open ? state.treeOpen : state.treeClosed).add(id);
			(open ? state.treeClosed : state.treeOpen).delete(id);
		},
		// Tree buttons delegate to the regular action buttons.
		run(buttonId) {
			$(buttonId).click();
		},
		baud: $('baud').value,
		setBaud(value) {
			$('baud').value = value;
		},
		legacyProbe: $('probe-legacy').checked,
		setLegacyProbe(value) {
			$('probe-legacy').checked = value;
		},
		status: {
			stream: state.stream ? `${state.stream.name}${state.streamLabel ? ` (${state.streamLabel})` : ''}` : null,
			webSerialStream: state.stream instanceof SerialTransport,
			usb: state.usb?.label ?? null,
			usbCdc: Boolean(state.usb?.hasCdc()),
			ble: state.ble ? `${state.ble.name}${state.ble.connected ? '' : ' (disconnected)'}` : null,
			bleFound: state.bleFound,
			webSerial: SerialTransport.isSupported(),
			webUsb: WebUsbDevice.isSupported(),
			webBluetooth: BleConnection.isSupported(),
			fileSystemAccess: 'showDirectoryPicker' in window,
		},
	};
}

function renderWhatWeKnow() {
	document.body.classList.toggle('view-tree', state.view === 'tree');
	$('view-table').classList.toggle('active', state.view !== 'tree');
	$('view-tree').classList.toggle('active', state.view === 'tree');
	if (state.view === 'tree') {
		renderTree($('profile-body'), profile, treeContext());
	} else {
		renderProfile($('profile-body'), profile);
	}
}

for (const view of ['table', 'tree']) {
	$(`view-${view}`).addEventListener('click', () => {
		state.view = view;
		saveSetting('view', view);
		scheduleRender();
	});
}

function renderConnection() {
	const parts = [];
	if (state.stream) {
		parts.push(`Serial link: ${state.stream.name}${state.streamLabel ? ` (${state.streamLabel})` : ''}`);
	}
	if (state.usb) {
		parts.push(`USB device: ${state.usb.label}`);
	}
	if (state.ble) {
		parts.push(`Bluetooth: ${state.ble.name}${state.ble.connected ? '' : ' (disconnected)'}`);
	}
	$('connection-status').textContent = parts.length ? parts.join(' · ') : 'No device selected.';
	$('serial-actions').hidden = !state.stream;
	$('serial-title').textContent = state.stream ? `Serial link (${state.stream.name})` : 'Serial link';
	$('btn-touch').hidden = !(state.stream instanceof SerialTransport);
	$('usb-actions').hidden = !(state.usb && state.usb.hasCdc());
	$('ble-actions').hidden = !state.ble;
	$('ble-title').textContent = state.ble ? `Bluetooth: ${state.ble.name}` : 'Bluetooth';
	$('btn-buttonless').hidden = !state.bleFound.buttonless;
	$('btn-legacy-enter').hidden = state.bleFound.legacyVersion !== 1;
	$('btn-ble').disabled = !BleConnection.isSupported();
	$('btn-ble').title = BleConnection.isSupported() ? '' : 'Web Bluetooth is not available in this browser';
}

function isCancel(error) {
	return error?.name === 'NotFoundError' || error?.name === 'AbortError';
}

// Run one user action at a time; errors are logged, never fatal.
async function action(name, fn) {
	if (state.busy) {
		log.warn(`Busy, "${name}" ignored`);
		return;
	}
	state.busy = true;
	document.body.classList.add('busy');
	try {
		await fn();
	} catch (error) {
		if (isCancel(error)) {
			log.info(`${name}: cancelled`);
		} else {
			log.error(`${name}: ${error.message ?? error}`);
		}
	} finally {
		state.busy = false;
		document.body.classList.remove('busy');
		update();
	}
}

// Facts about a different physical device must not mix with the current ones.
function adoptDevice(vid, pid) {
	const knownVid = profile.get('usb.vid');
	const knownPid = profile.get('usb.pid');
	if (knownVid !== undefined && (knownVid !== vid || knownPid !== pid)) {
		log.info('Different USB ID than before, previous device facts cleared');
		for (const prefix of ['usb.', 'serial.', 'uf2.', 'probe.', 'dfu.', 'smp.']) {
			profile.clear(prefix);
		}
	}
}

function describePort(transport) {
	const info = transport.info();
	if (info.usbVendorId === undefined) {
		return 'serial port (no USB IDs)';
	}
	return `serial port ${hex(info.usbVendorId, 4)}:${hex(info.usbProductId, 4)}`;
}

function useSerial(transport) {
	state.serial = transport;
	state.stream = transport;
	const info = transport.info();
	state.streamLabel = info.usbVendorId === undefined ? null : `${hex(info.usbVendorId, 4)}:${hex(info.usbProductId, 4)}`;
	adoptDevice(info.usbVendorId, info.usbProductId);
	collectSerialPortFacts(profile, info);
	log.ok(`Selected ${describePort(transport)}`);
}

async function withOpenStream(fn) {
	const stream = state.stream;
	await stream.open(Number($('baud').value));
	try {
		return await fn(stream);
	} finally {
		await stream.close();
	}
}

// --- device actions ---------------------------------------------------------

$('btn-serial').addEventListener('click', () => action('Select serial port', async () => {
	if (!SerialTransport.isSupported()) {
		throw new Error('Web Serial is not available in this browser');
	}
	if (state.stream?.isOpen) {
		await state.stream.close();
	}
	useSerial(await SerialTransport.request());
}));

$('btn-usb').addEventListener('click', () => action('Select USB device', async () => {
	if (!WebUsbDevice.isSupported()) {
		throw new Error('WebUSB is not available in this browser');
	}
	const usb = await WebUsbDevice.request();
	state.usb = usb;
	adoptDevice(usb.device.vendorId, usb.device.productId);
	collectWebUsbFacts(profile, usb.device);
	log.ok(`Read USB descriptors of ${usb.label}`);
}));

$('btn-usb-stream').addEventListener('click', () => action('Use WebUSB as serial link', async () => {
	if (state.stream?.isOpen) {
		await state.stream.close();
	}
	const stream = state.usb.stream();
	// Opening claims the interface; fail early with a clear message.
	await stream.open(Number($('baud').value));
	await stream.close();
	state.stream = stream;
	state.streamLabel = state.usb.label;
	log.ok('WebUSB CDC link ready');
}));

$('btn-listen').addEventListener('click', () => action('Listen', async () => {
	const baud = Number($('baud').value);
	log.info(`Opening at ${baud} baud and listening for 2 s`);
	const bytes = await withOpenStream((s) => s.readFor(2000));
	if (bytes.length) {
		profile.set('serial.listen', `${bytes.length} bytes at ${baud} baud:\n${describeBytes(bytes)}`, { source: 'Listen' });
		log.ok(`Received ${bytes.length} bytes`);
	} else {
		profile.set('serial.listen', `Silent for 2 s at ${baud} baud (normal for bootloaders)`, { source: 'Listen', confidence: CONFIDENCE.certain });
		log.info('No unsolicited output');
	}
}));

$('btn-touch').addEventListener('click', () => action('1200 bps touch', async () => {
	const t = state.serial;
	let disappeared = false;
	let reappeared = null;
	const onDisconnect = (e) => {
		if (e.target === t.port) {
			disappeared = true;
		}
	};
	const onConnect = (e) => {
		reappeared = e.target;
	};
	navigator.serial.addEventListener('disconnect', onDisconnect);
	navigator.serial.addEventListener('connect', onConnect);
	try {
		log.info('Opening at 1200 baud and closing again');
		await t.touch1200();
		const deadline = performance.now() + 6000;
		while (performance.now() < deadline && !reappeared) {
			await sleep(100);
		}
	} finally {
		navigator.serial.removeEventListener('disconnect', onDisconnect);
		navigator.serial.removeEventListener('connect', onConnect);
	}
	if (reappeared) {
		const next = new SerialTransport(reappeared);
		profile.set('serial.touch', `Port disappeared and ${describePort(next)} appeared`, { source: '1200 bps touch' });
		log.ok('Device re-enumerated, switching to the new port');
		useSerial(next);
	} else if (disappeared) {
		profile.set('serial.touch', 'Port disappeared; no already-permitted port came back. Select the bootloader port again (it may have a new USB ID).', { source: '1200 bps touch' });
		state.serial = null;
		state.stream = null;
		log.warn('Port is gone, please select the bootloader port');
	} else {
		profile.set('serial.touch', 'No reaction within 6 s (no bootloader entry by 1200 bps touch, or already in bootloader)', { source: '1200 bps touch' });
		log.info('No re-enumeration observed');
	}
}));

$('btn-probe').addEventListener('click', () => action('Probe bootloader', async () => {
	if (profile.get('device.mode') === 'application') {
		log.warn('The device looks like it runs an application; probe bytes will reach its serial console');
	}
	const includeLegacy = $('probe-legacy').checked;
	log.info(`Probing: Secure DFU PING, SMP echo${includeLegacy ? ', legacy HCI' : ''}`);
	const result = await withOpenStream((s) => probeStream(s, profile, { log, includeLegacy }));
	if (result) {
		log.ok(`Probe: ${profile.get('probe.result')}`);
	} else {
		log.warn(`Probe: ${profile.get('probe.result')}`);
	}
}));

async function scanBle() {
	state.bleFound = await identifyBle(state.ble, profile, { log });
	const f = state.bleFound;
	const found = [f.secure && 'Secure DFU bootloader', f.buttonless && 'buttonless DFU', f.legacy && 'legacy DFU', f.smp && 'SMP'].filter(Boolean);
	log.ok(`GATT services: ${found.join(', ') || 'no DFU service visible'}`);
}

$('btn-ble').addEventListener('click', () => action('Connect Bluetooth', async () => {
	if (!BleConnection.isSupported()) {
		throw new Error('Web Bluetooth is not available in this browser');
	}
	state.ble?.disconnect();
	const ble = await BleConnection.request();
	log.info(`Connecting to ${ble.name}`);
	await ble.connect();
	ble.addEventListener('disconnected', () => {
		profile.set('ble.events', `Disconnected at ${new Date().toLocaleTimeString()}`, { source: 'Web Bluetooth' });
		log.info(`Bluetooth device ${ble.name} disconnected`);
		state.bleFound = {};
		update();
	});
	state.ble = ble;
	await scanBle();
}));

$('btn-ble-scan').addEventListener('click', () => action('Rescan services', async () => {
	if (!state.ble.connected) {
		await state.ble.connect();
	}
	await scanBle();
}));

$('btn-ble-disconnect').addEventListener('click', () => {
	state.ble?.disconnect();
	state.ble = null;
	state.bleFound = {};
	profile.clear('ble.');
	update();
});

$('btn-buttonless').addEventListener('click', () => action('Enter bootloader (buttonless)', async () => {
	const b = await Buttonless.open(state.ble, { log });
	await b.enterBootloader({ name: 'DfuTarg' });
	profile.set('ble.events', 'Rebooted into the bootloader via buttonless DFU; connect to "DfuTarg"', { source: 'Buttonless DFU' });
	state.ble.disconnect();
	state.bleFound = {};
}));

$('btn-legacy-enter').addEventListener('click', () => action('Enter bootloader (legacy)', async () => {
	const dfu = await LegacyBleDfu.open(state.ble, { log });
	try {
		await dfu.enterBootloader();
	} catch {
		// The application usually resets before acknowledging.
	}
	profile.set('ble.events', 'Asked the application to start the legacy bootloader; connect again', { source: 'Legacy DFU' });
	log.ok('Application should now reset into the bootloader');
	state.ble.disconnect();
	state.bleFound = {};
}));

$('btn-drive').addEventListener('click', () => action('Inspect UF2 drive', async () => {
	if (!('showDirectoryPicker' in window)) {
		throw new Error('File System Access API is not available in this browser');
	}
	const dir = await window.showDirectoryPicker({ mode: 'read' });
	const names = [];
	for await (const [name] of dir.entries()) {
		names.push(name);
	}
	log.info(`Drive "${dir.name}" contains: ${names.join(', ') || '(empty)'}`);
	const infoName = names.find((n) => n.toUpperCase() === 'INFO_UF2.TXT');
	if (!infoName) {
		profile.set('uf2.infoFile', `No INFO_UF2.TXT in "${dir.name}" (not a UF2 bootloader drive?)`, { source: 'Drive listing' });
		log.warn('INFO_UF2.TXT not found');
		return;
	}
	const text = await (await (await dir.getFileHandle(infoName)).getFile()).text();
	const info = collectUf2InfoFacts(profile, text);
	log.ok(`Read INFO_UF2.TXT: ${info.bootloader ?? 'no bootloader line'}`);
}));

$('btn-reset').addEventListener('click', () => {
	for (const prefix of ['usb.', 'serial.', 'uf2.', 'ble.', 'probe.', 'dfu.', 'smp.']) {
		profile.clear(prefix);
	}
	log.info('Device facts cleared');
	update();
});

$('btn-report').addEventListener('click', () => action('Copy report', async () => {
	const report = {
		tool: 'nrf-webflash',
		generated: new Date().toISOString(),
		userAgent: navigator.userAgent,
		profile: profile.toJSON(),
		firmware: state.analysis ? summarizeAnalysis(state.analysis) : null,
		log: log.entries,
	};
	const text = JSON.stringify(report, null, '\t');
	try {
		await navigator.clipboard.writeText(text);
		log.ok('Report copied to clipboard');
	} catch {
		download('nrf-webflash-report.json', new Blob([text], { type: 'application/json' }));
		log.ok('Clipboard unavailable, report downloaded instead');
	}
}));

if ('serial' in navigator) {
	navigator.serial.addEventListener('disconnect', (e) => {
		if (state.serial && e.target === state.serial.port) {
			profile.set('serial.events', `Port disconnected at ${new Date().toLocaleTimeString()}`, { source: 'Web Serial events' });
		}
	});
}

// --- firmware ---------------------------------------------------------------

function download(name, blob) {
	const url = URL.createObjectURL(blob);
	const a = el('a', { href: url, download: name });
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function saveFile(name, bytes) {
	if ('showSaveFilePicker' in window) {
		try {
			const handle = await window.showSaveFilePicker({
				suggestedName: name,
				types: [{ description: 'UF2 image', accept: { 'application/octet-stream': ['.uf2'] } }],
			});
			const writable = await handle.createWritable();
			await writable.write(bytes);
			await writable.close();
			return `saved as ${handle.name}`;
		} catch (error) {
			if (isCancel(error)) {
				throw error;
			}
			log.warn(`Save dialog failed (${error.message}), downloading instead`);
		}
	}
	download(name, new Blob([bytes]));
	return 'downloaded';
}

// Segments to put into a UF2: from hex/bin directly, or the application image of a DFU package.
function uf2Source(analysis) {
	if (analysis.kind === 'hex' || analysis.kind === 'bin') {
		return analysis.segments;
	}
	const app = analysis.images.find((i) => i.role === 'application' && i.bin);
	if (app && (analysis.kind === 'dfu-legacy' || analysis.kind === 'dfu-secure')) {
		return [{ address: null, data: app.bin }];
	}
	return null;
}

function uf2Actions(analysis) {
	const segments = uf2Source(analysis);
	if (!segments) {
		return null;
	}
	const box = el('div', {});
	const needsAddress = segments.some((s) => s.address === null);
	const defaultStart = profile.get('bootloader.appStart') ?? '0x26000';
	const address = el('input', { type: 'text', value: defaultStart, size: 10, 'aria-label': 'Load address' });
	const family = el('select', { 'aria-label': 'UF2 family' },
		UF2_FAMILY_LIST.map((f) => el('option', { value: f.id }, `${f.name} (${hex(f.id, 8)})`)));
	const button = el('button', {
		type: 'button',
		class: 'secondary',
		onclick: () => action('Create UF2', async () => {
			let segs = segments;
			if (needsAddress) {
				const base = parseInt(address.value, 16);
				if (Number.isNaN(base)) {
					throw new Error(`Invalid load address "${address.value}"`);
				}
				segs = segments.map((s) => ({ address: s.address ?? base, data: s.data }));
			}
			const uf2 = buildUf2(segs, Number(family.value));
			const name = analysis.name.replace(/\.[^.]+$/, '') + '.uf2';
			const how = await saveFile(name, uf2);
			log.ok(`UF2 with ${uf2.length / 512} blocks ${how}. Copy it onto the bootloader drive to flash.`);
		}),
	}, 'Create UF2');
	box.append(el('h3', {}, 'Convert to UF2'));
	const row = el('div', { class: 'buttons' }, family);
	if (needsAddress) {
		row.append(el('label', {}, 'Load address ', address));
	}
	row.append(button);
	box.append(row);
	if (needsAddress) {
		box.append(el('p', { class: 'hint' }, 'Adafruit bootloaders place the application at 0x26000 (S140 6.x) or 0x27000 (S140 7.x). Inspecting the UF2 drive fills in the right value.'));
	}
	return box;
}

function bleUsable() {
	return state.ble?.connected ? state.ble : null;
}

// Prefer an available path that matches the identified bootloader and the
// transport the user connected.
function preferredPath(paths) {
	const family = profile.get('bootloader.family') ?? '';
	const transportPref = bleUsable() && !state.stream ? 'ble' : 'serial';
	const matchesFamily = (id) => (family.startsWith('Nordic') && id.startsWith('secure'))
		|| (family.startsWith('Adafruit') && id.startsWith('legacy'))
		|| (family.startsWith('MCUboot') && id.startsWith('smp'));
	const rank = (p) => (p.available ? 0 : 10) + (p.id.endsWith(transportPref) ? 0 : 1) + (matchesFamily(p.id) ? 0 : 2);
	return [...paths].sort((a, b) => rank(a) - rank(b))[0];
}

function numberInput(value, attrs, onValue) {
	return el('input', {
		type: 'number',
		value,
		...attrs,
		oninput: (e) => onValue(e.target.value),
	});
}

function flashActions(analysis) {
	const images = flashableImages(analysis);
	if (!images.length) {
		return null;
	}
	const paths = availablePaths(analysis, { stream: state.stream, ble: bleUsable(), bleServices: state.bleFound });
	if (!paths.some((p) => p.id === state.flash.pathId && p.available)) {
		state.flash.pathId = preferredPath(paths)?.id ?? null;
	}
	if (!images.some((i) => i.role === state.flash.imageRole)) {
		state.flash.imageRole = images.find((i) => i.role === 'application')?.role ?? images[0].role;
	}
	const pathId = state.flash.pathId;
	const current = paths.find((p) => p.id === pathId);
	const isBle = pathId?.endsWith('ble');
	const box = el('div', {});
	box.append(el('h3', {}, 'Flash via bootloader'));

	const grid = el('div', { class: 'form-grid' },
		el('label', {}, 'Path'),
		el('select', {
			onchange: (e) => {
				state.flash.pathId = e.target.value;
				scheduleRender();
			},
		}, paths.map((p) => el('option', { value: p.id, selected: p.id === pathId }, p.available ? p.label : `${p.label} (${p.reason})`))),
	);
	if (images.length > 1) {
		grid.append(el('label', {}, 'Image'), el('select', {
			onchange: (e) => {
				state.flash.imageRole = e.target.value;
			},
		}, images.map((i) => el('option', { value: i.role, selected: i.role === state.flash.imageRole }, `${i.role} (${formatSize(i.data.length)})`))));
	}
	if (pathId?.startsWith('secure') || pathId === 'legacy-ble') {
		const placeholder = pathId === 'secure-serial' ? '0' : pathId === 'legacy-ble' ? '10' : '12';
		grid.append(el('label', {}, 'Receipt notifications (PRN)'), numberInput(state.flash.prn, { min: 0, max: 100, placeholder }, (v) => {
			state.flash.prn = v;
		}));
	}
	if (isBle && pathId !== 'legacy-ble') {
		grid.append(el('label', {}, 'BLE write size'), numberInput(state.flash.bleWriteSize, { min: 20, max: 512 }, (v) => {
			state.flash.bleWriteSize = Number(v) || 244;
		}));
	}
	if (pathId?.startsWith('smp')) {
		grid.append(el('label', {}, 'Data chunk (bytes)'), numberInput(state.flash.smpChunk, { min: 32, max: 2048 }, (v) => {
			state.flash.smpChunk = Number(v) || 256;
		}));
	}
	box.append(grid);
	if (isBle && pathId !== 'legacy-ble') {
		box.append(el('p', { class: 'hint' }, 'The browser does not report the negotiated BLE MTU. 244 needs an MTU of 247; lower to 20 if writes fail.'));
	}
	if (images.length > 1) {
		box.append(el('p', { class: 'hint' }, 'Images are flashed one at a time. After a SoftDevice or bootloader update the device restarts; reconnect before flashing the application.'));
	}
	box.append(el('div', { class: 'buttons' },
		el('button', { type: 'button', disabled: !current?.available, onclick: startFlash }, 'Flash'),
		current && !current.available ? el('span', { class: 'hint' }, current.reason) : null,
	));
	return box;
}

function setProgress(p) {
	$('flash-status').hidden = false;
	$('flash-progress').max = p.total || 1;
	$('flash-progress').value = p.done;
	const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
	$('flash-text').textContent = `${p.phase}: ${formatSize(p.done)} / ${formatSize(p.total)} (${pct} %)`;
}

function startFlash() {
	action('Flash', async () => {
		const pathId = state.flash.pathId;
		const controller = new AbortController();
		state.abort = controller;
		$('btn-abort').hidden = false;
		setProgress({ phase: 'starting', done: 0, total: 1 });
		const started = performance.now();
		try {
			const prn = state.flash.prn === '' ? undefined : Number(state.flash.prn);
			log.info(`Flashing ${state.analysis.name} (${state.flash.imageRole}) via ${pathId}`);
			await runFlash({
				pathId,
				analysis: state.analysis,
				imageRole: state.flash.imageRole,
				stream: state.stream,
				ble: bleUsable(),
				options: { baudRate: Number($('baud').value), prn, bleWriteSize: state.flash.bleWriteSize, smpChunk: state.flash.smpChunk },
				log,
				signal: controller.signal,
				onProgress: setProgress,
			});
			log.ok(`Flashing finished in ${((performance.now() - started) / 1000).toFixed(1)} s`);
			$('flash-text').textContent = 'Done. The device restarts into the new firmware.';
		} catch (error) {
			$('flash-text').textContent = `Failed: ${error.message}`;
			throw error;
		} finally {
			state.abort = null;
			$('btn-abort').hidden = true;
		}
	});
}

$('btn-abort').addEventListener('click', () => {
	state.abort?.abort();
	log.warn('Abort requested');
});

function renderFirmware() {
	const notes = state.analysis ? checkCompatibility(state.analysis, profile) : [];
	const actions = state.analysis ? el('div', {}, flashActions(state.analysis), uf2Actions(state.analysis)) : null;
	renderAnalysis($('firmware-body'), state.analysis, notes, actions);
}

async function loadFirmware(file) {
	await action('Analyse firmware', async () => {
		const bytes = new Uint8Array(await file.arrayBuffer());
		state.analysis = await analyzeFirmware(file.name, bytes);
		const a = state.analysis;
		log.ok(`Analysed ${file.name}: ${a.kind}, ${a.errors.length} errors, ${a.warnings.length} warnings`);
	});
}

$('file').addEventListener('change', (e) => {
	const file = e.target.files?.[0];
	if (file) {
		loadFirmware(file);
	}
	e.target.value = '';
});

const dropzone = $('dropzone');
dropzone.addEventListener('dragover', (e) => {
	e.preventDefault();
	dropzone.classList.add('drag');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
dropzone.addEventListener('drop', (e) => {
	e.preventDefault();
	dropzone.classList.remove('drag');
	const file = e.dataTransfer.files?.[0];
	if (file) {
		loadFirmware(file);
	}
});

// --- start ------------------------------------------------------------------

collectBrowserFacts(profile);
if (!window.isSecureContext) {
	log.warn('Not a secure context: device APIs are disabled. Use https:// or http://localhost.');
}
for (const t of await SerialTransport.knownPorts()) {
	log.info(`Previously permitted ${describePort(t)} is available`);
}
update();
log.info('Ready');
