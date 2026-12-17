// Base class for byte-stream transports (Web Serial, WebUSB CDC, test
// loopbacks). Subclasses call _receive() with incoming data and implement
// open(), close() and write().

import { concatBytes } from '../util/bytes.js';
import { sleep } from '../util/timeout.js';

export class ByteStream extends EventTarget {
	#rx = new Uint8Array(0);
	#notify = null;

	_receive(bytes) {
		if (!bytes?.length) {
			return;
		}
		this.#rx = concatBytes([this.#rx, bytes]);
		this.dispatchEvent(new CustomEvent('data', { detail: bytes }));
		this.#notify?.();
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
		return this.discardInput();
	}

	// Drop and return buffered input.
	discardInput() {
		const bytes = this.#rx;
		this.#rx = new Uint8Array(0);
		return bytes;
	}

	async write() {
		throw new Error('write() not implemented');
	}
}
