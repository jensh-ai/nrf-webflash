// WebUSB access. In stage 1 this is used for identification only: the
// descriptors (strings, interface classes) are readable without opening the
// device, which also works while the OS serial driver owns the CDC interface.

export class WebUsbDevice {
	static isSupported() {
		return 'usb' in navigator;
	}

	static async request() {
		// An empty filter list lets the user pick any device.
		const device = await navigator.usb.requestDevice({ filters: [] });
		return new WebUsbDevice(device);
	}

	constructor(device) {
		this.device = device;
	}

	get name() {
		return 'WebUSB';
	}

	get label() {
		const d = this.device;
		return d.productName || `${d.vendorId.toString(16).padStart(4, '0')}:${d.productId.toString(16).padStart(4, '0')}`;
	}
}
