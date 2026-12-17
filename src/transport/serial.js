// Web Serial transport with a background reader and bounded reads.

import { ByteStream } from './stream.js';
import { sleep } from '../util/timeout.js';

export class SerialTransport extends ByteStream {
	static isSupported() {
		return 'serial' in navigator;
	}

	static async request(filters = []) {
		const port = await navigator.serial.requestPort({ filters });
		return new SerialTransport(port);
	}

	static async knownPorts() {
		if (!SerialTransport.isSupported()) {
			return [];
		}
		return (await navigator.serial.getPorts()).map((p) => new SerialTransport(p));
	}

	#reader = null;
	#loop = null;
	#closing = false;

	constructor(port) {
		super();
		this.port = port;
		this.baudRate = null;
	}

	get name() {
		return 'Web Serial';
	}

	get isOpen() {
		return this.baudRate !== null;
	}

	info() {
		return this.port.getInfo();
	}

	async open(baudRate = 115200) {
		if (this.isOpen) {
			await this.close();
		}
		await this.port.open({ baudRate, bufferSize: 8192 });
		this.baudRate = baudRate;
		this.#closing = false;
		this.discardInput();
		this.#loop = this.#readLoop();
	}

	async close() {
		if (!this.isOpen) {
			return;
		}
		this.#closing = true;
		try {
			await this.#reader?.cancel();
		} catch {
			// The device may already be gone.
		}
		await this.#loop;
		try {
			await this.port.close();
		} catch {
			// Closing a vanished port throws; nothing left to release.
		}
		this.baudRate = null;
	}

	async #readLoop() {
		while (this.port.readable && !this.#closing) {
			this.#reader = this.port.readable.getReader();
			try {
				for (;;) {
					const { value, done } = await this.#reader.read();
					if (done) {
						break;
					}
					this._receive(value);
				}
			} catch (error) {
				if (!this.#closing) {
					this.dispatchEvent(new CustomEvent('error', { detail: error }));
				}
				break;
			} finally {
				this.#reader.releaseLock();
				this.#reader = null;
			}
		}
	}

	async write(bytes) {
		if (!this.port.writable) {
			throw new Error('Serial port is not open or no longer available');
		}
		const writer = this.port.writable.getWriter();
		try {
			await writer.write(bytes);
		} finally {
			writer.releaseLock();
		}
	}

	// Arduino convention: opening at 1200 baud and closing again resets the
	// board into its bootloader (Adafruit nRF52 core, many others).
	async touch1200() {
		await this.close();
		await this.port.open({ baudRate: 1200 });
		try {
			await this.port.setSignals({ dataTerminalReady: false });
		} catch {
			// Not all platforms support setting signals.
		}
		await sleep(50);
		try {
			await this.port.close();
		} catch {
			// The board may already have reset.
		}
	}
}
