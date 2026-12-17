// Buttonless Secure DFU: an application exposing service 0xFE59 with one of
// the buttonless characteristics can be told to reboot into the bootloader.
//
//   Write 0x01                -> enter bootloader
//   Write 0x02 <len> <name>   -> set the bootloader's advertising name (unbonded variant)
//   Indication 0x20 <op> <result>, result 0x01 = success

import { hex } from '../util/bytes.js';
import { AsyncQueue } from '../util/queue.js';
import { ProtocolError, TimeoutError, silentLog } from './common.js';
import { SECURE_DFU_SERVICE, BUTTONLESS_UNBONDED, BUTTONLESS_BONDED } from './uuids.js';

export const BUTTONLESS_OP = {
	ENTER_BOOTLOADER: 0x01,
	SET_ADV_NAME: 0x02,
	RESPONSE: 0x20,
};

export const BUTTONLESS_RESULT = {
	0x01: 'success',
	0x02: 'op code not supported',
	0x04: 'operation failed',
	0x05: 'invalid advertisement name',
	0x06: 'busy',
	0x07: 'not bonded',
};

export class Buttonless {
	#queue = new AsyncQueue();
	#unsubscribe = null;

	constructor(characteristic, { log = silentLog, bonded = false } = {}) {
		this.c = characteristic;
		this.log = log;
		this.bonded = bonded;
	}

	static async open(connection, options = {}) {
		let c;
		let bonded = false;
		try {
			c = await connection.characteristic(SECURE_DFU_SERVICE, BUTTONLESS_UNBONDED);
		} catch {
			c = await connection.characteristic(SECURE_DFU_SERVICE, BUTTONLESS_BONDED);
			bonded = true;
		}
		const b = new Buttonless(c, { ...options, bonded });
		b.#unsubscribe = await c.subscribe((v) => b.#queue.push(v));
		return b;
	}

	async #command(bytes, timeoutMs = 5000) {
		await this.c.write(new Uint8Array(bytes));
		const r = await this.#queue.next(timeoutMs);
		if (!r) {
			throw new TimeoutError(`No indication after buttonless command ${hex(bytes[0])}`);
		}
		if (r[0] !== BUTTONLESS_OP.RESPONSE || r[1] !== bytes[0]) {
			throw new ProtocolError(`Unexpected buttonless response ${Array.from(r, (b) => b.toString(16).padStart(2, '0')).join(' ')}`);
		}
		if (r[2] !== 0x01) {
			throw new ProtocolError(`Buttonless command failed: ${BUTTONLESS_RESULT[r[2]] ?? hex(r[2])}`);
		}
	}

	async setName(name) {
		const bytes = new TextEncoder().encode(name);
		await this.#command([BUTTONLESS_OP.SET_ADV_NAME, bytes.length, ...bytes]);
	}

	// The device answers and then disconnects to reboot into the bootloader.
	async enterBootloader({ name = null } = {}) {
		if (name && !this.bonded) {
			await this.setName(name);
			this.log.info(`Bootloader will advertise as "${name}"`);
		}
		await this.#command([BUTTONLESS_OP.ENTER_BOOTLOADER]);
		try {
			await this.#unsubscribe?.();
		} catch {
			// Already disconnecting.
		}
		this.log.ok('Device is rebooting into the bootloader; select it again (it may use a different address)');
	}
}
