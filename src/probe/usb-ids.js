// Known USB IDs for nRF52 boards and their bootloaders.
// `verified: false` marks entries taken from community sources that have not
// yet been checked against real hardware; inference treats them as guesses.

export const USB_VENDORS = {
	0x1915: 'Nordic Semiconductor',
	0x239A: 'Adafruit',
	0x2886: 'Seeed Studio',
	0x2341: 'Arduino',
	0x2FE3: 'Zephyr Project (default VID)',
	0x1209: 'pid.codes (open source)',
};

export const USB_DEVICES = [
	{ vid: 0x1915, pid: 0x521F, name: 'nRF52840 Dongle, Open USB bootloader', mode: 'bootloader', family: 'nordic-open', verified: true },
	{ vid: 0x1915, pid: 0xC00A, name: 'Nordic connectivity firmware (nRF Connect)', mode: 'application', family: 'nordic-open', verified: false },
	{ vid: 0x239A, pid: 0x0029, name: 'Adafruit Feather nRF52840 Express, bootloader', mode: 'bootloader', family: 'adafruit', verified: false },
	{ vid: 0x239A, pid: 0x8029, name: 'Adafruit Feather nRF52840 Express, Arduino', mode: 'application', family: 'adafruit', verified: false },
	{ vid: 0x2341, pid: 0x005A, name: 'Arduino Nano 33 BLE, bootloader', mode: 'bootloader', family: 'arduino-bossa', verified: false },
	{ vid: 0x2341, pid: 0x805A, name: 'Arduino Nano 33 BLE, sketch', mode: 'application', family: 'arduino-bossa', verified: false },
];

export function lookupUsbDevice(vid, pid) {
	return USB_DEVICES.find((d) => d.vid === vid && d.pid === pid) ?? null;
}

// USB interface class codes that matter for identification.
export const USB_CLASSES = {
	0x02: 'CDC control',
	0x03: 'HID',
	0x08: 'Mass storage',
	0x0A: 'CDC data',
	0xFE: 'Application specific',
	0xFF: 'Vendor specific',
};

export function describeInterface(alt) {
	let name = USB_CLASSES[alt.interfaceClass] ?? `class 0x${alt.interfaceClass.toString(16)}`;
	if (alt.interfaceClass === 0xFE && alt.interfaceSubclass === 0x01) {
		name = 'USB DFU';
	}
	if (alt.interfaceName) {
		name += ` "${alt.interfaceName}"`;
	}
	return name;
}
