// Queue for asynchronously arriving items (BLE notifications) with bounded waits.

export class AsyncQueue {
	#items = [];
	#waiter = null;

	push(item) {
		if (this.#waiter) {
			const w = this.#waiter;
			this.#waiter = null;
			w(item);
		} else {
			this.#items.push(item);
		}
	}

	clear() {
		this.#items = [];
	}

	get size() {
		return this.#items.length;
	}

	// Resolves with the next item, or null after timeoutMs.
	next(timeoutMs) {
		if (this.#items.length) {
			return Promise.resolve(this.#items.shift());
		}
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.#waiter = null;
				resolve(null);
			}, timeoutMs);
			this.#waiter = (item) => {
				clearTimeout(timer);
				resolve(item);
			};
		});
	}
}
