// Derive conclusions (bootloader family, available flash paths) from the
// collected facts. Re-run after every new fact; conclusions are rebuilt from
// scratch so they never contradict the evidence.

import { CONFIDENCE } from './profile.js';
import { lookupUsbDevice } from './usb-ids.js';

export const BOOTLOADER_FAMILIES = {
	'nordic-open': {
		name: 'Nordic Open USB bootloader (nRF5 SDK Secure DFU)',
		protocols: ['Secure DFU over serial', 'Secure DFU over BLE (if enabled)'],
	},
	adafruit: {
		name: 'Adafruit / legacy Nordic bootloader (legacy DFU, UF2 if Adafruit)',
		protocols: ['UF2 drive', 'Legacy DFU over serial', 'Legacy DFU over BLE (OTA)'],
	},
	mcuboot: {
		name: 'MCUboot',
		protocols: ['SMP over serial', 'SMP over BLE'],
	},
	'arduino-bossa': {
		name: 'Arduino Mbed bootloader (bossac)',
		protocols: ['Not supported by this tool'],
	},
};

// Map the SoftDevice reported by a UF2 bootloader to the application start.
export function appStartForSoftdevice(text) {
	const m = /S1[34]0\D*(\d+)\./i.exec(text ?? '');
	if (!m) {
		return null;
	}
	const major = Number(m[1]);
	if (major === 6) {
		return 0x26000;
	}
	if (major === 7) {
		return 0x27000;
	}
	return null;
}

export function inferConclusions(profile) {
	const reasons = [];
	let family = null;
	let familyConfidence = CONFIDENCE.guess;
	let mode = null;
	let modeConfidence = CONFIDENCE.guess;

	const vid = profile.get('usb.vid');
	const pid = profile.get('usb.pid');
	const product = `${profile.get('usb.product') ?? ''} ${profile.get('usb.manufacturer') ?? ''}`;
	const interfaces = profile.get('usb.interfaces') ?? '';

	function propose(f, c, why) {
		const rank = { guess: 0, likely: 1, certain: 2 };
		if (!family || rank[c] > rank[familyConfidence]) {
			family = f;
			familyConfidence = c;
		}
		reasons.push(why);
	}

	function proposeMode(m, c, why) {
		const rank = { guess: 0, likely: 1, certain: 2 };
		if (!mode || rank[c] > rank[modeConfidence]) {
			mode = m;
			modeConfidence = c;
		}
		reasons.push(why);
	}

	if (vid !== undefined && pid !== undefined) {
		const known = lookupUsbDevice(vid, pid);
		if (known) {
			const c = known.verified ? CONFIDENCE.likely : CONFIDENCE.guess;
			propose(known.family, c, `USB ID matches "${known.name}"${known.verified ? '' : ' (unverified table entry)'}`);
			proposeMode(known.mode, c, `USB ID is listed as ${known.mode}`);
		} else if (vid === 0x239A) {
			propose('adafruit', CONFIDENCE.guess, 'Adafruit vendor ID');
			if (pid & 0x8000) {
				proposeMode('application', CONFIDENCE.guess, 'Adafruit PID with bit 15 set is usually an Arduino/CircuitPython application');
			} else {
				proposeMode('bootloader', CONFIDENCE.guess, 'Adafruit PID with bit 15 clear is usually the bootloader');
			}
		} else if (vid === 0x2886) {
			propose('adafruit', CONFIDENCE.guess, 'Seeed boards usually ship an Adafruit-derived bootloader');
		} else if (vid === 0x1915) {
			propose('nordic-open', CONFIDENCE.guess, 'Nordic vendor ID with an unknown PID');
		} else if (vid === 0x2FE3) {
			propose('mcuboot', CONFIDENCE.guess, 'Zephyr default vendor ID: Zephyr application or MCUboot');
		}
	}

	if (/dfu|bootloader/i.test(product)) {
		proposeMode('bootloader', CONFIDENCE.likely, 'USB strings mention DFU/bootloader');
	}
	if (/Mass storage/.test(interfaces)) {
		reasons.push('Mass storage interface present: UF2 drive likely');
		if (!family) {
			propose('adafruit', CONFIDENCE.guess, 'UF2-style drive without other evidence');
		}
		proposeMode('bootloader', CONFIDENCE.guess, 'UF2 drives are normally only exposed by the bootloader');
	}
	if (/USB DFU/.test(interfaces)) {
		reasons.push('USB DFU class interface present (e.g. MCUboot USB DFU or a DFU trigger)');
	}

	const uf2Bootloader = profile.get('uf2.bootloader');
	if (uf2Bootloader) {
		propose('adafruit', CONFIDENCE.certain, `INFO_UF2.TXT reports "${uf2Bootloader}"`);
		proposeMode('bootloader', CONFIDENCE.certain, 'UF2 drive is mounted');
	}

	// Active probes and BLE services are direct protocol evidence.
	const secureProbe = profile.get('probe.secureDfu');
	if (secureProbe && /^Answers/.test(secureProbe)) {
		propose('nordic-open', CONFIDENCE.certain, `Serial probe: ${secureProbe}`);
		proposeMode('bootloader', CONFIDENCE.certain, 'Only the bootloader speaks Secure DFU over serial');
	}
	const smpProbe = profile.get('probe.smp');
	if (smpProbe && /^Answers/.test(smpProbe)) {
		propose('mcuboot', CONFIDENCE.likely, `Serial probe: ${smpProbe}`);
	}
	const legacyProbe = profile.get('probe.legacy');
	if (legacyProbe && /^Acknowledges/.test(legacyProbe)) {
		propose('adafruit', CONFIDENCE.likely, `Serial probe: ${legacyProbe}`);
		proposeMode('bootloader', CONFIDENCE.likely, 'Legacy HCI acknowledgements come from the bootloader');
	}
	const bleSecure = profile.get('ble.secureDfu');
	if (bleSecure) {
		propose('nordic-open', CONFIDENCE.likely, `BLE: ${bleSecure}`);
		if (/bootloader/.test(bleSecure)) {
			proposeMode('bootloader', CONFIDENCE.certain, 'Secure DFU control point is only exposed by the bootloader');
		} else {
			proposeMode('application', CONFIDENCE.certain, 'Buttonless characteristic is exposed by the application');
		}
	}
	const bleLegacy = profile.get('ble.legacyDfu');
	if (bleLegacy) {
		propose('adafruit', CONFIDENCE.likely, `BLE: ${bleLegacy}`);
		if (/application/.test(bleLegacy)) {
			proposeMode('application', CONFIDENCE.likely, 'Legacy DFU version 0x0001 means the application');
		} else if (/bootloader/.test(bleLegacy)) {
			proposeMode('bootloader', CONFIDENCE.likely, 'Legacy DFU version indicates the bootloader');
		}
	}
	if (profile.get('ble.smp')) {
		propose('mcuboot', CONFIDENCE.guess, 'BLE: SMP service (Zephyr application with mcumgr, MCUboot behind it)');
	}

	const touch = profile.get('serial.touch');
	if (touch && /disappeared/.test(touch)) {
		reasons.push('Port re-enumerated after 1200 bps touch: Arduino-style bootloader entry works');
		if (!family) {
			propose('adafruit', CONFIDENCE.guess, '1200 bps touch is typical for Adafruit/Arduino cores');
		}
	}

	profile.clear('bootloader.');
	profile.clear('device.');
	if (family) {
		const info = BOOTLOADER_FAMILIES[family];
		profile.set('bootloader.family', info?.name ?? family, { source: 'inference', confidence: familyConfidence });
		profile.set('bootloader.protocols', (info?.protocols ?? []).join(', '), { source: 'inference', confidence: familyConfidence });
	} else {
		profile.set('bootloader.family', 'unknown', { source: 'inference', confidence: CONFIDENCE.guess });
	}
	if (mode) {
		profile.set('device.mode', mode, { source: 'inference', confidence: modeConfidence });
	}
	const appStart = appStartForSoftdevice(profile.get('uf2.softdevice'));
	if (appStart !== null) {
		profile.set('bootloader.appStart', `0x${appStart.toString(16).toUpperCase()}`, { source: 'inference', confidence: CONFIDENCE.likely });
	}
	let reason = reasons.map((r) => `• ${r}`).join('\n');
	if (!reason) {
		const anyDeviceFact = profile.entries().some((f) => /^(usb|serial|uf2|ble)\./.test(f.key));
		reason = anyDeviceFact ? 'No rule matched; the facts listed are all that is known' : 'No device information yet';
	}
	profile.set('bootloader.reason', reason, { source: 'inference', confidence: CONFIDENCE.certain });
	return { family, familyConfidence, mode, modeConfidence, reasons };
}

// Advise whether an analysed package fits the inferred bootloader.
export function checkCompatibility(analysis, profile) {
	const notes = [];
	const family = profile.get('bootloader.family') ?? 'unknown';
	const kind = analysis?.kind;
	if (!kind) {
		return notes;
	}
	const isAdafruit = family.startsWith('Adafruit');
	const isNordic = family.startsWith('Nordic');
	if (kind === 'dfu-legacy') {
		notes.push(isNordic
			? { level: 'error', text: 'Legacy DFU package, but the device looks like a Nordic Secure DFU bootloader.' }
			: { level: isAdafruit ? 'ok' : 'info', text: 'Legacy DFU package: for Adafruit-style bootloaders (serial or BLE OTA).' });
	} else if (kind === 'dfu-secure') {
		notes.push(isAdafruit
			? { level: 'error', text: 'Secure DFU package, but the device looks like an Adafruit legacy bootloader.' }
			: { level: isNordic ? 'ok' : 'info', text: 'Secure DFU package: for the Nordic Open/Secure bootloader.' });
		const hw = analysis.images.find((i) => i.initPacket?.init)?.initPacket.init.hwVersion;
		if (hw !== null && hw !== undefined && hw !== 52) {
			notes.push({ level: 'warn', text: `Init packet hw_version is ${hw}, nRF52 devices expect 52.` });
		}
	} else if (kind === 'mcuboot') {
		const isMcuboot = family.startsWith('MCUboot');
		notes.push({ level: isMcuboot ? 'ok' : (isAdafruit || isNordic) ? 'warn' : 'info', text: 'MCUboot image: upload over SMP (MCUboot serial recovery or an application with mcumgr).' });
	} else if (kind === 'uf2' || kind === 'hex' || kind === 'bin') {
		notes.push({ level: isAdafruit ? 'ok' : 'info', text: 'Image can be written as UF2 to a UF2 bootloader drive.' });
		const appStart = profile.get('bootloader.appStart');
		const first = analysis.segments[0]?.address;
		if (appStart && first !== null && first !== undefined && first !== parseInt(appStart, 16)) {
			notes.push({ level: 'warn', text: `Image starts at 0x${first.toString(16).toUpperCase()}, the bootloader expects the application at ${appStart}.` });
		}
	}
	if (family === 'unknown') {
		notes.push({ level: 'info', text: 'Bootloader not identified yet: connect the device to check compatibility.' });
	}
	return notes;
}
