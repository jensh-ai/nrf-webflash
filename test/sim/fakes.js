// Loopback byte stream and fake BLE objects connecting protocol code to
// simulated devices.

import { ByteStream } from '../../src/transport/stream.js';

const later = (fn) => setTimeout(fn, 0);

// Device interface: device.receive(bytes) is called for host writes;
// device.attach(send) gives the device a function to send bytes to the host.
export class LoopbackStream extends ByteStream {
	constructor(device) {
		super();
		this.device = device;
		this.written = [];
		device?.attach((bytes) => later(() => this._receive(bytes)));
	}

	async open() {}

	async close() {}

	async write(bytes) {
		this.written.push(bytes);
		const copy = bytes.slice();
		later(() => this.device?.receive(copy));
	}
}

export class FakeCharacteristic {
	constructor(uuid, { onWrite = null, onWriteNoResponse = null, value = new Uint8Array(0) } = {}) {
		this.uuid = uuid;
		this.onWrite = onWrite;
		this.onWriteNoResponse = onWriteNoResponse;
		this.value = value;
		this.handlers = [];
		this.writes = [];
	}

	async write(bytes) {
		this.writes.push(bytes.slice());
		await new Promise((r) => later(r));
		this.onWrite?.(bytes.slice());
	}

	async writeNoResponse(bytes) {
		this.writes.push(bytes.slice());
		this.onWriteNoResponse?.(bytes.slice());
	}

	async read() {
		return this.value;
	}

	async subscribe(handler) {
		this.handlers.push(handler);
		return async () => {
			this.handlers = this.handlers.filter((h) => h !== handler);
		};
	}

	notify(bytes) {
		const copy = new Uint8Array(bytes);
		later(() => this.handlers.forEach((h) => h(copy)));
	}
}

export class FakeBleConnection {
	// services: { serviceUuid: { charUuid: FakeCharacteristic } }
	constructor(services) {
		this.services = services;
	}

	async characteristic(service, characteristic) {
		const c = this.services[service]?.[characteristic];
		if (!c) {
			const error = new Error(`No characteristic ${characteristic}`);
			error.name = 'NotFoundError';
			throw error;
		}
		return c;
	}

	async discover() {
		return Object.entries(this.services).map(([uuid, chars]) => ({
			uuid,
			name: uuid,
			characteristics: Object.keys(chars).map((c) => ({ uuid: c, properties: {} })),
		}));
	}
}

// A device that never answers.
export class SilentDevice {
	attach() {}

	receive() {}
}

// An application console: prints a line for every chunk it receives.
export class ChattyDevice {
	attach(send) {
		this.send = send;
	}

	receive() {
		this.send(new TextEncoder().encode('app> unknown command\r\n'));
	}
}
