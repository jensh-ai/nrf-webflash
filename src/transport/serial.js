// Web Serial transport with a background reader and bounded reads.

import { concatBytes } from '../util/bytes.js';
import { sleep } from '../util/timeout.js';

export class SerialTransport extends EventTarget {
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

	#rx = new Uint8Array(0);
	#notify = null;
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
		this.#rx = new Uint8Array(0);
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
					if (value?.length) {
						this.#rx = concatBytes([this.#rx, value]);
						this.dispatchEvent(new CustomEvent('data', { detail: value }));
						this.#notify?.();
					}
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
		const writer = this.port.writable.getWriter();
		try {
			await writer.write(bytes);
		} finally {
			writer.releaseLock();
		}
	}

	// Wait until `consume(buffer)` returns a byte count > 0 or the timeout hits.
	// On timeout, whatever arrived is returned as `partial` and left unconsumed.
	async readUntil(consume, timeoutMs) {
		const deadline = performance.now() + timeoutMs;
		for (;;) {
			const n = consume(this.#rx);
			if (n > 0) {
				const bytes = this.#rx.slice(0, n);
				this.#rx = this.#rx.slice(n);
				return { bytes, timedOut: false };
			}
			const left = deadline - performance.now();
			if (left <= 0) {
				return { bytes: null, partial: this.#rx.slice(), timedOut: true };
			}
			await new Promise((resolve) => {
				const timer = setTimeout(resolve, left);
				this.#notify = () => {
					clearTimeout(timer);
					resolve();
				};
			});
			this.#notify = null;
		}
	}

	// Collect everything that arrives within `ms`.
	async readFor(ms) {
		await sleep(ms);
		const bytes = this.#rx;
		this.#rx = new Uint8Array(0);
		return bytes;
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
