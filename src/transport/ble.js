// Web Bluetooth transport. Protocols only use the small characteristic
// interface below (write, writeNoResponse, read, subscribe), so tests can
// substitute fakes.

import { KNOWN_SERVICES, SECURE_DFU_SERVICE, LEGACY_DFU_SERVICE, SMP_SERVICE, DEVICE_INFO_SERVICE } from '../protocol/uuids.js';
import { withTimeout } from '../util/timeout.js';

const GATT_TIMEOUT_MS = 10000;

function toBytes(dataView) {
	return new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength).slice();
}

export class BleCharacteristic {
	constructor(characteristic) {
		this.c = characteristic;
		this.uuid = characteristic.uuid;
	}

	get properties() {
		return this.c.properties;
	}

	async write(bytes) {
		await this.c.writeValueWithResponse(bytes);
	}

	async writeNoResponse(bytes) {
		await this.c.writeValueWithoutResponse(bytes);
	}

	async read() {
		return toBytes(await this.c.readValue());
	}

	// Starts notifications/indications; returns an unsubscribe function.
	async subscribe(handler) {
		const listener = (event) => handler(toBytes(event.target.value));
		this.c.addEventListener('characteristicvaluechanged', listener);
		await this.c.startNotifications();
		return async () => {
			this.c.removeEventListener('characteristicvaluechanged', listener);
			try {
				await this.c.stopNotifications();
			} catch {
				// Device may be gone.
			}
		};
	}
}

export class BleConnection extends EventTarget {
	static isSupported() {
		return 'bluetooth' in navigator;
	}

	// All services we may want to use must be declared here, Web Bluetooth
	// hides everything else.
	static async request({ namePrefix = null } = {}) {
		const optionalServices = [SECURE_DFU_SERVICE, LEGACY_DFU_SERVICE, SMP_SERVICE, DEVICE_INFO_SERVICE];
		const options = namePrefix
			? { filters: [{ namePrefix }], optionalServices }
			: { acceptAllDevices: true, optionalServices };
		const device = await navigator.bluetooth.requestDevice(options);
		return new BleConnection(device);
	}

	constructor(device) {
		super();
		this.device = device;
		this.server = null;
		this.device.addEventListener('gattserverdisconnected', () => {
			this.dispatchEvent(new Event('disconnected'));
		});
	}

	get name() {
		return this.device.name || '(unnamed)';
	}

	get connected() {
		return Boolean(this.device.gatt?.connected);
	}

	async connect() {
		const result = await withTimeout(this.device.gatt.connect(), GATT_TIMEOUT_MS);
		if (!result.ok) {
			throw result.error ?? new Error('GATT connection timed out');
		}
		this.server = result.value;
	}

	disconnect() {
		if (this.connected) {
			this.device.gatt.disconnect();
		}
	}

	// List the visible services and their characteristics.
	async discover() {
		const services = [];
		let primary = [];
		try {
			primary = await this.server.getPrimaryServices();
		} catch (error) {
			if (error.name !== 'NotFoundError') {
				throw error;
			}
		}
		for (const s of primary) {
			let chars = [];
			try {
				chars = await s.getCharacteristics();
			} catch {
				// Service without characteristics.
			}
			services.push({
				uuid: s.uuid,
				name: KNOWN_SERVICES[s.uuid] ?? s.uuid,
				characteristics: chars.map((c) => ({ uuid: c.uuid, properties: c.properties })),
			});
		}
		return services;
	}

	async characteristic(serviceUuid, characteristicUuid) {
		const service = await this.server.getPrimaryService(serviceUuid);
		return new BleCharacteristic(await service.getCharacteristic(characteristicUuid));
	}

	async readDeviceInfo() {
		const fields = {
			'00002a29-0000-1000-8000-00805f9b34fb': 'manufacturer',
			'00002a24-0000-1000-8000-00805f9b34fb': 'model',
			'00002a26-0000-1000-8000-00805f9b34fb': 'firmwareRevision',
			'00002a28-0000-1000-8000-00805f9b34fb': 'softwareRevision',
			'00002a27-0000-1000-8000-00805f9b34fb': 'hardwareRevision',
		};
		const info = {};
		let service;
		try {
			service = await this.server.getPrimaryService(DEVICE_INFO_SERVICE);
		} catch {
			return info;
		}
		for (const [uuid, key] of Object.entries(fields)) {
			try {
				const c = await service.getCharacteristic(uuid);
				info[key] = new TextDecoder().decode(await c.readValue());
			} catch {
				// Characteristic not present.
			}
		}
		return info;
	}
}
