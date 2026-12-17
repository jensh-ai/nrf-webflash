// The device profile collects facts from every action (passive identification,
// probes, user-supplied drive info). Each fact records where it came from and
// how sure we are, so partial knowledge can always be reported.

export const CONFIDENCE = {
	certain: 'certain', // read directly from the device or the browser
	likely: 'likely', // strong heuristic (known IDs, protocol response)
	guess: 'guess', // weak heuristic
};

export class DeviceProfile extends EventTarget {
	#facts = new Map();

	set(key, value, { source, confidence = CONFIDENCE.certain, label = null } = {}) {
		if (value === undefined || value === null || value === '') {
			return;
		}
		this.#facts.set(key, { key, value, source, confidence, label, time: new Date() });
		this.dispatchEvent(new Event('change'));
	}

	get(key) {
		return this.#facts.get(key)?.value;
	}

	has(key) {
		return this.#facts.has(key);
	}

	clear(prefix = '') {
		for (const key of [...this.#facts.keys()]) {
			if (key.startsWith(prefix)) {
				this.#facts.delete(key);
			}
		}
		this.dispatchEvent(new Event('change'));
	}

	entries() {
		return [...this.#facts.values()];
	}

	toJSON() {
		return Object.fromEntries(this.entries().map((f) => [f.key, {
			value: f.value,
			source: f.source,
			confidence: f.confidence,
			time: f.time.toISOString(),
		}]));
	}
}

// Display labels and grouping. Unknown keys still render with their raw key.
export const FACT_LABELS = {
	'browser.secureContext': 'Secure context',
	'browser.webSerial': 'Web Serial',
	'browser.webUsb': 'WebUSB',
	'browser.webBluetooth': 'Web Bluetooth',
	'browser.fileSystemAccess': 'File System Access',
	'browser.decompression': 'DecompressionStream',
	'usb.vid': 'USB vendor ID',
	'usb.pid': 'USB product ID',
	'usb.vendor': 'Vendor',
	'usb.manufacturer': 'Manufacturer string',
	'usb.product': 'Product string',
	'usb.serial': 'Serial number',
	'usb.deviceVersion': 'Device version (bcdDevice)',
	'usb.usbVersion': 'USB version',
	'usb.interfaces': 'Interfaces',
	'usb.knownDevice': 'Known USB ID',
	'serial.port': 'Serial port',
	'serial.listen': 'Unsolicited output',
	'serial.touch': '1200 bps touch',
	'serial.events': 'Port events',
	'uf2.infoFile': 'INFO_UF2.TXT',
	'uf2.bootloader': 'UF2 bootloader',
	'uf2.model': 'Model',
	'uf2.boardId': 'Board ID',
	'uf2.softdevice': 'SoftDevice',
	'uf2.date': 'Build date',
	'device.mode': 'Running',
	'probe.result': 'Probe result',
	'probe.secureDfu': 'Secure DFU',
	'probe.smp': 'SMP',
	'probe.legacy': 'Legacy HCI',
	'probe.noise': 'Unexpected data',
	'dfu.protocolVersion': 'Protocol version',
	'dfu.hardware': 'Hardware',
	'dfu.mtu': 'Serial MTU',
	'dfu.images': 'Firmware images',
	'dfu.queryErrors': 'Query errors',
	'smp.images': 'Image slots',
	'ble.name': 'Device name',
	'ble.services': 'Services',
	'ble.secureDfu': 'Secure DFU',
	'ble.legacyDfu': 'Legacy DFU',
	'ble.smp': 'SMP',
	'ble.deviceInfo': 'Device information',
	'ble.events': 'Connection events',
	'bootloader.family': 'Bootloader',
	'bootloader.protocols': 'Flash paths',
	'bootloader.appStart': 'Application start',
	'bootloader.reason': 'Reasoning',
};

export const FACT_GROUPS = [
	{ prefix: 'bootloader.', title: 'Conclusions' },
	{ prefix: 'device.', title: 'Conclusions' },
	{ prefix: 'probe.', title: 'Active probe' },
	{ prefix: 'dfu.', title: 'Secure DFU bootloader' },
	{ prefix: 'smp.', title: 'SMP' },
	{ prefix: 'usb.', title: 'USB' },
	{ prefix: 'serial.', title: 'Serial' },
	{ prefix: 'uf2.', title: 'UF2 drive' },
	{ prefix: 'ble.', title: 'Bluetooth' },
	{ prefix: 'browser.', title: 'Browser' },
];
