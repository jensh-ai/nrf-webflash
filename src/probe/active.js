// Active identification: harmless requests in each bootloader protocol,
// each bounded by a timeout. Results are written to the profile.

import { CONFIDENCE } from './profile.js';
import { SecureDfuClient, SecureDfuSerialLink, SecureDfuError, RESULT, querySecureDfuInfo } from '../protocol/secure-dfu.js';
import { SmpClient, SmpSerialLink } from '../protocol/smp.js';
import { LegacySerialDfu } from '../protocol/legacy-dfu.js';
import { TimeoutError, silentLog } from '../protocol/common.js';
import { describeBytes, hex } from '../util/bytes.js';
import {
	SECURE_DFU_SERVICE, SECURE_DFU_CONTROL, BUTTONLESS_UNBONDED, BUTTONLESS_BONDED,
	LEGACY_DFU_SERVICE, LEGACY_DFU_VERSION, SMP_SERVICE, KNOWN_CHARACTERISTICS,
} from '../protocol/uuids.js';
import { readU16 } from '../util/bytes.js';

function describeHardware(hw) {
	return `part ${hw.part.toString(16).toUpperCase()}, variant ${hex(hw.variant, 8)}, flash ${hw.romSize / 1024} KiB, RAM ${hw.ramSize / 1024} KiB, page ${hw.romPageSize} B`;
}

function noise(profile, bytes, step) {
	if (bytes && !(bytes instanceof Uint8Array)) {
		bytes = Uint8Array.from(bytes);
	}
	if (bytes?.length) {
		profile.set(`probe.noise`, `${step}: ${describeBytes(bytes, 120)}`, { source: 'Active probe', confidence: CONFIDENCE.certain });
	}
}

async function probeSecure(stream, profile, log, timeoutMs) {
	const link = new SecureDfuSerialLink(stream);
	const client = new SecureDfuClient(link, { log, timeoutMs });
	const source = 'Secure DFU PING';
	try {
		await client.ping(0x5A, timeoutMs);
		profile.set('probe.secureDfu', 'Answers Secure DFU PING', { source, confidence: CONFIDENCE.certain });
	} catch (error) {
		if (error instanceof SecureDfuError && error.result === RESULT.OP_CODE_NOT_SUPPORTED) {
			profile.set('probe.secureDfu', 'Answers in Secure DFU format (PING not supported, older SDK)', { source, confidence: CONFIDENCE.likely });
		} else {
			noise(profile, link.lastNoise, 'after Secure DFU PING');
			profile.set('probe.secureDfu', error instanceof TimeoutError ? 'No answer' : `No (${error.message})`, { source, confidence: CONFIDENCE.certain });
			return false;
		}
	}
	const info = await querySecureDfuInfo(client);
	const src = { source: 'Secure DFU queries' };
	if (info.protocolVersion !== undefined) {
		profile.set('dfu.protocolVersion', info.protocolVersion, src);
	}
	if (info.hardware) {
		profile.set('dfu.hardware', describeHardware(info.hardware), src);
	}
	if (info.mtu !== undefined) {
		profile.set('dfu.mtu', info.mtu, src);
	}
	if (info.images.length) {
		profile.set('dfu.images', info.images.map((i) => `#${i.id} ${i.type} v${i.version} @ ${hex(i.address, 8)} (${i.length} B)`).join('\n'), src);
	}
	if (info.errors.length) {
		profile.set('dfu.queryErrors', info.errors.join('\n'), { ...src, confidence: CONFIDENCE.certain });
	}
	return true;
}

async function probeSmp(stream, profile, log, timeoutMs) {
	const link = new SmpSerialLink(stream);
	const client = new SmpClient(link, { log, timeoutMs });
	const source = 'SMP echo';
	await link.flushLine();
	try {
		const answer = await client.echo('nrf-webflash', timeoutMs);
		profile.set('probe.smp', `Answers SMP echo ("${answer}")`, { source, confidence: CONFIDENCE.certain });
	} catch (error) {
		if (error instanceof TimeoutError) {
			// Noise is a list of non-SMP lines; rejoin them with newlines.
			const lines = link.lastNoise ?? [];
			noise(profile, lines.flatMap((l) => [...l, 0x0A]), 'after SMP echo');
			profile.set('probe.smp', 'No answer', { source, confidence: CONFIDENCE.certain });
			return false;
		}
		// An SMP error response still proves an SMP server (echo may be disabled).
		profile.set('probe.smp', `Answers SMP (${error.message})`, { source, confidence: CONFIDENCE.likely });
	}
	try {
		const images = await client.imageList();
		profile.set('smp.images', images.map((i) => `slot ${i.slot}: v${i.version}${i.active ? ' active' : ''}${i.confirmed ? ' confirmed' : ''}${i.pending ? ' pending' : ''}`).join('\n') || 'none', { source: 'SMP image list' });
	} catch (error) {
		profile.set('smp.images', `Image list failed: ${error.message}`, { source: 'SMP image list' });
	}
	return true;
}

// Probe a byte stream that is already open. Order matters: Secure DFU first
// (SLIP frames are dropped by the others), SMP second, legacy last (its
// leading SLIP END flushes earlier junk from a legacy bootloader's decoder).
export async function probeStream(stream, profile, { log = silentLog, includeLegacy = false, timeoutMs = 600 } = {}) {
	for (const key of ['probe.secureDfu', 'probe.smp', 'probe.legacy', 'probe.noise', 'probe.result', 'dfu.', 'smp.']) {
		profile.clear(key);
	}
	stream.discardInput();
	if (await probeSecure(stream, profile, log, timeoutMs)) {
		profile.set('probe.result', 'Nordic Secure DFU bootloader', { source: 'Active probe' });
		return 'secure';
	}
	stream.discardInput();
	if (await probeSmp(stream, profile, log, Math.max(timeoutMs, 1000))) {
		profile.set('probe.result', 'SMP server (MCUboot serial recovery or Zephyr application)', { source: 'Active probe' });
		return 'smp';
	}
	if (includeLegacy) {
		const legacy = new LegacySerialDfu(stream, { log });
		const r = await legacy.probe(timeoutMs);
		if (r.found) {
			profile.set('probe.legacy', 'Acknowledges HCI packets (legacy serial DFU)', { source: 'Legacy HCI probe', confidence: CONFIDENCE.likely });
			profile.set('probe.result', 'Legacy serial DFU bootloader', { source: 'Active probe' });
			return 'legacy';
		}
		noise(profile, r.partial, 'after legacy HCI probe');
		profile.set('probe.legacy', 'No acknowledgement', { source: 'Legacy HCI probe', confidence: CONFIDENCE.certain });
	}
	profile.set('probe.result', includeLegacy
		? 'No bootloader protocol answered'
		: 'Neither Secure DFU nor SMP answered (legacy probe not enabled)', { source: 'Active probe' });
	return null;
}

// Identify a connected BLE device by its GATT services.
export async function identifyBle(connection, profile, { log = silentLog } = {}) {
	profile.clear('ble.');
	const source = 'GATT discovery';
	profile.set('ble.name', connection.name, { source: 'Web Bluetooth' });
	const services = await connection.discover();
	profile.set('ble.services', services.map((s) => s.name).join(', ') || 'none of the DFU services', { source });
	const found = { secure: false, buttonless: false, legacy: false, smp: false };
	for (const s of services) {
		const chars = s.characteristics.map((c) => c.uuid);
		if (s.uuid === SECURE_DFU_SERVICE) {
			if (chars.includes(SECURE_DFU_CONTROL)) {
				found.secure = true;
				profile.set('ble.secureDfu', 'Secure DFU bootloader (control point present)', { source });
			} else if (chars.includes(BUTTONLESS_UNBONDED) || chars.includes(BUTTONLESS_BONDED)) {
				found.buttonless = true;
				profile.set('ble.secureDfu', `Application with ${KNOWN_CHARACTERISTICS[chars.includes(BUTTONLESS_UNBONDED) ? BUTTONLESS_UNBONDED : BUTTONLESS_BONDED]}`, { source });
			}
		}
		if (s.uuid === LEGACY_DFU_SERVICE) {
			found.legacy = true;
			let text = 'Legacy DFU service present';
			if (chars.includes(LEGACY_DFU_VERSION)) {
				try {
					const v = await (await connection.characteristic(LEGACY_DFU_SERVICE, LEGACY_DFU_VERSION)).read();
					const value = v.length >= 2 ? readU16(v, 0) : v[0];
					found.legacyVersion = value;
					text += `, version ${hex(value, 4)} (${value === 1 ? 'application, buttonless entry' : 'bootloader'})`;
				} catch (error) {
					log.warn(`Reading the DFU version failed: ${error.message}`);
				}
			}
			profile.set('ble.legacyDfu', text, { source, confidence: found.legacyVersion !== undefined ? CONFIDENCE.likely : CONFIDENCE.certain });
		}
		if (s.uuid === SMP_SERVICE) {
			found.smp = true;
			profile.set('ble.smp', 'SMP service present', { source });
		}
	}
	if (connection.readDeviceInfo) {
		const info = await connection.readDeviceInfo();
		if (Object.keys(info).length) {
			profile.set('ble.deviceInfo', Object.entries(info).map(([k, v]) => `${k}: ${v}`).join('\n'), { source: 'Device Information service' });
		}
	}
	return found;
}
