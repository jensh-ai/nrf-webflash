// Application wiring: user actions add facts to the profile, the profile and
// the firmware analysis are re-rendered after every step.

import { $, el } from './ui/dom.js';
import { Log } from './ui/log.js';
import { renderProfile, renderAnalysis } from './ui/render.js';
import { DeviceProfile, CONFIDENCE } from './probe/profile.js';
import { collectBrowserFacts, collectSerialPortFacts, collectWebUsbFacts, collectUf2InfoFacts } from './probe/passive.js';
import { inferConclusions, checkCompatibility } from './probe/infer.js';
import { SerialTransport } from './transport/serial.js';
import { WebUsbDevice } from './transport/webusb.js';
import { analyzeFirmware, summarizeAnalysis } from './package/analyze.js';
import { buildUf2, UF2_FAMILY_LIST } from './package/uf2.js';
import { describeBytes, hex } from './util/bytes.js';
import { sleep } from './util/timeout.js';

const log = new Log($('log'));
const profile = new DeviceProfile();
const state = {
	serial: null,
	usb: null,
	analysis: null,
	busy: false,
};

// --- rendering --------------------------------------------------------------

let renderQueued = false;
function scheduleRender() {
	if (renderQueued) {
		return;
	}
	renderQueued = true;
	requestAnimationFrame(() => {
		renderQueued = false;
		renderProfile($('profile-body'), profile);
		renderFirmware();
	});
}
profile.addEventListener('change', scheduleRender);

function update() {
	inferConclusions(profile);
	scheduleRender();
}

function setStatus(text) {
	$('connection-status').textContent = text;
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
		for (const prefix of ['usb.', 'serial.', 'uf2.']) {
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
	const info = transport.info();
	adoptDevice(info.usbVendorId, info.usbProductId);
	collectSerialPortFacts(profile, info);
	$('serial-actions').hidden = false;
	setStatus(`Selected ${describePort(transport)}.`);
	log.ok(`Selected ${describePort(transport)}`);
}

// --- device actions ---------------------------------------------------------

$('btn-serial').addEventListener('click', () => action('Select serial port', async () => {
	if (!SerialTransport.isSupported()) {
		throw new Error('Web Serial is not available in this browser');
	}
	if (state.serial?.isOpen) {
		await state.serial.close();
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
	setStatus(`Selected USB device ${usb.label}.`);
	log.ok(`Read USB descriptors of ${usb.label}`);
}));

$('btn-listen').addEventListener('click', () => action('Listen', async () => {
	const baud = Number($('baud').value);
	const t = state.serial;
	log.info(`Opening port at ${baud} baud and listening for 2 s`);
	await t.open(baud);
	let bytes;
	try {
		bytes = await t.readFor(2000);
	} finally {
		await t.close();
	}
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
		$('serial-actions').hidden = true;
		setStatus('Device re-enumerated. Select its new port.');
		log.warn('Port is gone, please select the bootloader port');
	} else {
		profile.set('serial.touch', 'No reaction within 6 s (no bootloader entry by 1200 bps touch, or already in bootloader)', { source: '1200 bps touch' });
		log.info('No re-enumeration observed');
	}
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
	for (const prefix of ['usb.', 'serial.', 'uf2.', 'ble.']) {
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

function firmwareActions(analysis) {
	const box = el('div', {});
	const segments = uf2Source(analysis);
	if (segments) {
		const needsAddress = segments.some((s) => s.address === null);
		const defaultStart = profile.get('bootloader.appStart') ?? '0x26000';
		const address = el('input', { type: 'text', value: defaultStart, size: 10, 'aria-label': 'Load address' });
		const family = el('select', { 'aria-label': 'UF2 family' },
			UF2_FAMILY_LIST.map((f) => el('option', { value: f.id }, `${f.name} (${hex(f.id, 8)})`)));
		const button = el('button', {
			type: 'button',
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
			box.append(el('p', { class: 'muted' }, 'Adafruit bootloaders place the application at 0x26000 (S140 6.x) or 0x27000 (S140 7.x). Inspecting the UF2 drive fills in the right value.'));
		}
	}
	if (analysis.kind === 'dfu-legacy' || analysis.kind === 'dfu-secure') {
		box.append(el('h3', {}, 'Flash via bootloader'));
		box.append(el('div', { class: 'buttons' },
			el('button', { type: 'button', disabled: true, title: 'Planned for stage 2' }, 'Flash over serial (planned)')));
	}
	return box;
}

function renderFirmware() {
	const notes = state.analysis ? checkCompatibility(state.analysis, profile) : [];
	renderAnalysis($('firmware-body'), state.analysis, notes, state.analysis ? firmwareActions(state.analysis) : null);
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
