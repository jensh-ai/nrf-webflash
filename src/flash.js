// Flash orchestration: which paths fit a firmware file and the current
// connections, and running the chosen one.

import { SecureDfuClient, SecureDfuSerialLink, SecureDfuBleLink } from './protocol/secure-dfu.js';
import { LegacySerialDfu } from './protocol/legacy-dfu.js';
import { LegacyBleDfu } from './protocol/legacy-ble-dfu.js';
import { SmpClient, SmpSerialLink, SmpBleLink } from './protocol/smp.js';
import { silentLog } from './protocol/common.js';

export const FLASH_PATHS = {
	'secure-serial': { label: 'Secure DFU over serial', kind: 'dfu-secure', link: 'stream' },
	'secure-ble': { label: 'Secure DFU over Bluetooth', kind: 'dfu-secure', link: 'ble' },
	'legacy-serial': { label: 'Legacy DFU over serial', kind: 'dfu-legacy', link: 'stream' },
	'legacy-ble': { label: 'Legacy DFU over Bluetooth (OTA)', kind: 'dfu-legacy', link: 'ble' },
	'smp-serial': { label: 'SMP / MCUboot over serial', kind: 'mcuboot', link: 'stream' },
	'smp-ble': { label: 'SMP / MCUboot over Bluetooth', kind: 'mcuboot', link: 'ble' },
};

export function flashableImages(analysis) {
	if (!analysis) {
		return [];
	}
	if (analysis.kind === 'mcuboot') {
		return [{ role: 'mcuboot image', data: analysis.mcubootImage }];
	}
	if (analysis.kind === 'dfu-secure' || analysis.kind === 'dfu-legacy') {
		return analysis.images.filter((i) => i.bin && i.dat).map((i) => ({ role: i.role, data: i.bin, dat: i.dat }));
	}
	return [];
}

// Paths for this file, each with availability and a reason if unavailable.
export function availablePaths(analysis, { stream = null, ble = null, bleServices = {} } = {}) {
	const paths = [];
	for (const [id, p] of Object.entries(FLASH_PATHS)) {
		if (p.kind !== analysis?.kind) {
			continue;
		}
		let reason = null;
		if (p.link === 'stream' && !stream) {
			reason = 'select a serial port or a WebUSB device first';
		}
		if (p.link === 'ble') {
			if (!ble) {
				reason = 'connect via Bluetooth first';
			} else if (id === 'secure-ble' && !bleServices.secure) {
				reason = bleServices.buttonless ? 'enter the bootloader first (buttonless)' : 'device has no Secure DFU bootloader service';
			} else if (id === 'legacy-ble' && !bleServices.legacy) {
				reason = 'device has no legacy DFU service';
			} else if (id === 'smp-ble' && !bleServices.smp) {
				reason = 'device has no SMP service';
			}
		}
		paths.push({ id, label: p.label, available: reason === null, reason });
	}
	return paths;
}

function legacyMode(role) {
	return role === 'softdevice_bootloader' || role === 'softdevice' || role === 'bootloader' ? role : 'application';
}

function sdBlSizes(analysis, role) {
	const entry = analysis.manifest?.manifest?.[role];
	return { sdSize: entry?.sd_size ?? 0, blSize: entry?.bl_size ?? 0 };
}

export async function runFlash({ pathId, analysis, imageRole, stream, ble, options = {}, log = silentLog, signal, onProgress }) {
	const path = FLASH_PATHS[pathId];
	if (!path) {
		throw new Error(`Unknown flash path ${pathId}`);
	}
	const image = flashableImages(analysis).find((i) => i.role === imageRole) ?? flashableImages(analysis)[0];
	if (!image) {
		throw new Error('The firmware file contains no flashable image');
	}
	const { baudRate = 115200, prn, bleWriteSize = 244, smpChunk = 256 } = options;

	if (path.link === 'stream') {
		await stream.open(baudRate);
		try {
			if (pathId === 'secure-serial') {
				const client = new SecureDfuClient(new SecureDfuSerialLink(stream), { log });
				await client.flash({ initPacket: image.dat, firmware: image.data, prn: prn ?? 0, signal, onProgress });
			} else if (pathId === 'legacy-serial') {
				const dfu = new LegacySerialDfu(stream, { log });
				await dfu.flash({ mode: legacyMode(image.role), initPacket: image.dat, firmware: image.data, ...sdBlSizes(analysis, image.role), signal, onProgress });
			} else {
				const client = new SmpClient(new SmpSerialLink(stream), { log });
				await client.flash({ image: image.data, hash: analysis.mcuboot?.hash, chunk: smpChunk, signal, onProgress });
			}
		} finally {
			await stream.close();
		}
		return;
	}

	if (pathId === 'secure-ble') {
		const link = await SecureDfuBleLink.open(ble);
		try {
			const client = new SecureDfuClient(link, { log });
			await client.flash({ initPacket: image.dat, firmware: image.data, prn: prn ?? 12, bleWriteSize: Math.min(bleWriteSize, 244), signal, onProgress });
		} finally {
			await link.stop().catch(() => {});
		}
	} else if (pathId === 'legacy-ble') {
		const dfu = await LegacyBleDfu.open(ble, { log });
		try {
			const version = await dfu.version();
			if (version && !version.inBootloader) {
				throw new Error('The device runs its application. Use "Enter bootloader" first, then connect to the bootloader.');
			}
			await dfu.flash({ mode: legacyMode(image.role), initPacket: image.dat, firmware: image.data, ...sdBlSizes(analysis, image.role), prn: prn ?? 10, signal, onProgress });
		} finally {
			await dfu.stop().catch(() => {});
		}
	} else {
		const link = await SmpBleLink.open(ble, { writeSize: bleWriteSize });
		try {
			const client = new SmpClient(link, { log });
			await client.flash({ image: image.data, hash: analysis.mcuboot?.hash, chunk: smpChunk, signal, onProgress });
		} finally {
			await link.stop().catch(() => {});
		}
	}
}
