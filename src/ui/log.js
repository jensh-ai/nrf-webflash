// Append-only action log shown at the bottom of the page.

import { el } from './dom.js';

export class Log {
	constructor(list) {
		this.list = list;
		this.entries = [];
	}

	#add(level, text) {
		const time = new Date();
		this.entries.push({ time: time.toISOString(), level, text });
		const stamp = time.toTimeString().slice(0, 8);
		this.list.append(el('li', { class: level }, `${stamp}  ${text}`));
		this.list.scrollTop = this.list.scrollHeight;
	}

	info(text) {
		this.#add('info', text);
	}

	ok(text) {
		this.#add('ok', text);
	}

	warn(text) {
		this.#add('warn', text);
	}

	error(text) {
		this.#add('error', text);
	}
}
