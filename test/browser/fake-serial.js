// Injected before page scripts: a fake Web Serial port backed by a simulator.
(() => {
	const params = new URLSearchParams(location.search);
	const kind = params.get('sim') || 'secure';
	let devicePromise = null;
	function device() {
		devicePromise ??= (async () => {
			if (kind === 'secure') {
				const m = await import('/test/sim/secure-dfu-device.js');
				return Object.assign(new m.SecureDfuSerialDevice(), { info: { usbVendorId: 0x1915, usbProductId: 0x521F } });
			}
			if (kind === 'smp') {
				const m = await import('/test/sim/smp-device.js');
				return Object.assign(new m.SmpSerialDevice(), { info: { usbVendorId: 0x2FE3, usbProductId: 0x0100 } });
			}
			const m = await import('/test/sim/legacy-device.js');
			return Object.assign(new m.LegacySerialDevice(), { info: { usbVendorId: 0x239A, usbProductId: 0x0029 } });
		})();
		return devicePromise;
	}
	let controller = null;
	let dev = null;
	const port = {
		readable: null,
		writable: null,
		getInfo: () => dev?.info ?? { usbVendorId: 0x1915, usbProductId: 0x521F },
		async open() {
			dev = await device();
			dev.attach((bytes) => setTimeout(() => { try { controller?.enqueue(bytes); } catch {} }, 0));
			this.readable = new ReadableStream({ start(c) { controller = c; } });
			this.writable = new WritableStream({ write(chunk) { const c = chunk.slice(); setTimeout(() => dev.receive(c), 0); } });
		},
		async close() { try { controller?.close(); } catch {} this.readable = null; this.writable = null; },
		async setSignals() {},
	};
	Object.defineProperty(navigator, 'serial', { value: {
		async requestPort() { dev = await device(); return port; },
		async getPorts() { return []; },
		addEventListener() {},
		removeEventListener() {},
	} });
})();
