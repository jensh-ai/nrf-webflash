// Passive identification: everything we can learn without sending bytes.

import { CONFIDENCE } from './profile.js';
import { USB_VENDORS, lookupUsbDevice, describeInterface } from './usb-ids.js';
import { hex } from '../util/bytes.js';

export function collectBrowserFacts(profile) {
	const src = { source: 'browser' };
	const yesNo = (v) => (v ? 'available' : 'not available');
	profile.set('browser.secureContext', yesNo(globalThis.isSecureContext), src);
	profile.set('browser.webSerial', yesNo('serial' in navigator), src);
	profile.set('browser.webUsb', yesNo('usb' in navigator), src);
	profile.set('browser.webBluetooth', yesNo('bluetooth' in navigator), src);
	profile.set('browser.fileSystemAccess', yesNo('showDirectoryPicker' in globalThis), src);
	profile.set('browser.decompression', yesNo('DecompressionStream' in globalThis), src);
}

export function collectUsbIdFacts(profile, vid, pid, source) {
	if (vid === undefined || vid === null) {
		return;
	}
	profile.set('usb.vid', vid, { source, label: hex(vid, 4) });
	profile.set('usb.vendor', USB_VENDORS[vid] ?? 'unknown vendor', { source: 'USB ID table', confidence: USB_VENDORS[vid] ? CONFIDENCE.likely : CONFIDENCE.guess });
	if (pid === undefined || pid === null) {
		return;
	}
	profile.set('usb.pid', pid, { source, label: hex(pid, 4) });
	const known = lookupUsbDevice(vid, pid);
	if (known) {
		profile.set('usb.knownDevice', known.name + (known.verified ? '' : ' (unverified)'), {
			source: 'USB ID table',
			confidence: known.verified ? CONFIDENCE.likely : CONFIDENCE.guess,
		});
	}
}

export function collectSerialPortFacts(profile, info) {
	collectUsbIdFacts(profile, info.usbVendorId, info.usbProductId, 'Web Serial getInfo()');
	if (info.bluetoothServiceClassId) {
		profile.set('serial.port', `Bluetooth RFCOMM (${info.bluetoothServiceClassId})`, { source: 'Web Serial getInfo()' });
	} else if (info.usbVendorId === undefined) {
		profile.set('serial.port', 'Not a USB device (no USB IDs reported)', { source: 'Web Serial getInfo()' });
	} else {
		profile.set('serial.port', 'USB CDC serial port', { source: 'Web Serial getInfo()' });
	}
}

export function collectWebUsbFacts(profile, device) {
	const source = 'WebUSB descriptors';
	collectUsbIdFacts(profile, device.vendorId, device.productId, source);
	profile.set('usb.manufacturer', device.manufacturerName, { source });
	profile.set('usb.product', device.productName, { source });
	profile.set('usb.serial', device.serialNumber, { source });
	profile.set('usb.deviceVersion', `${device.deviceVersionMajor}.${device.deviceVersionMinor}.${device.deviceVersionSubminor}`, { source });
	profile.set('usb.usbVersion', `${device.usbVersionMajor}.${device.usbVersionMinor}`, { source });
	const interfaces = [];
	for (const config of device.configurations ?? []) {
		for (const iface of config.interfaces) {
			const alt = iface.alternate ?? iface.alternates[0];
			if (alt) {
				interfaces.push(`#${iface.interfaceNumber} ${describeInterface(alt)}`);
			}
		}
	}
	if (interfaces.length) {
		profile.set('usb.interfaces', interfaces.join(', '), { source });
	}
}

// INFO_UF2.TXT as written by the Adafruit / UF2 bootloaders, e.g.
//   UF2 Bootloader 0.6.0 lib/nrfx (v2.0.0) lib/tinyusb (0.10.1-...) s140 6.1.1
//   Model: Adafruit Feather nRF52840 Express
//   Board-ID: nRF52840-Feather-revD
//   SoftDevice: S140 version 6.1.1
//   Date: Jun 19 2021
export function parseInfoUf2(text) {
	const info = { raw: text };
	for (const line of text.split(/\r?\n/)) {
		const l = line.trim();
		if (/^UF2 Bootloader/i.test(l)) {
			info.bootloader = l;
		} else {
			const m = /^([\w-]+)\s*:\s*(.*)$/.exec(l);
			if (m) {
				info[m[1].toLowerCase()] = m[2];
			}
		}
	}
	return info;
}

export function collectUf2InfoFacts(profile, text) {
	const info = parseInfoUf2(text);
	const source = 'INFO_UF2.TXT';
	profile.set('uf2.infoFile', text.trim(), { source });
	profile.set('uf2.bootloader', info.bootloader, { source });
	profile.set('uf2.model', info.model, { source });
	profile.set('uf2.boardId', info['board-id'], { source });
	profile.set('uf2.softdevice', info.softdevice, { source });
	profile.set('uf2.date', info.date, { source });
	return info;
}
