// SMP (Simple Management Protocol, mcumgr) client for MCUboot serial
// recovery and Zephyr applications with an SMP server.
//
// Header (8 bytes, big-endian fields):
//   0 op (bits 0-2: 0 read, 1 read rsp, 2 write, 3 write rsp; bits 3-4: version)
//   1 flags
//   2 u16 payload length
//   4 u16 group
//   6 u8 sequence
//   7 u8 command id
// Payload: CBOR map.

import { cborEncode, cborDecode } from '../util/cbor.js';
import { encodeSmpSerial, readSmpSerialPacket } from '../framing/smp-serial.js';
import { AsyncQueue } from '../util/queue.js';
import { ProtocolError, TimeoutError, checkAbort, progress, silentLog } from './common.js';
import { SMP_SERVICE, SMP_CHARACTERISTIC } from './uuids.js';
import { toHexString } from '../util/bytes.js';

export const SMP_OP = { READ: 0, READ_RSP: 1, WRITE: 2, WRITE_RSP: 3 };
export const SMP_GROUP = { OS: 0, IMAGE: 1 };
export const SMP_ID = { OS_ECHO: 0, OS_RESET: 5, IMAGE_STATE: 0, IMAGE_UPLOAD: 1 };

export const SMP_RC = {
	0: 'ok',
	1: 'unknown error',
	2: 'out of memory',
	3: 'invalid value',
	4: 'timeout',
	5: 'no entry',
	6: 'bad state',
	7: 'response too large',
	8: 'not supported',
	9: 'corrupt',
	10: 'busy',
};

export function encodeSmpPacket({ op, group, id, seq, body = {} }) {
	const payload = cborEncode(body);
	const packet = new Uint8Array(8 + payload.length);
	packet[0] = op;
	packet[1] = 0;
	packet[2] = payload.length >> 8;
	packet[3] = payload.length & 0xFF;
	packet[4] = group >> 8;
	packet[5] = group & 0xFF;
	packet[6] = seq & 0xFF;
	packet[7] = id;
	packet.set(payload, 8);
	return packet;
}

export function decodeSmpPacket(packet) {
	if (packet.length < 8) {
		throw new ProtocolError(`SMP packet too short (${packet.length} bytes)`);
	}
	const length = (packet[2] << 8) | packet[3];
	if (packet.length < 8 + length) {
		throw new ProtocolError('SMP packet truncated');
	}
	return {
		op: packet[0] & 7,
		version: (packet[0] >> 3) & 3,
		flags: packet[1],
		length,
		group: (packet[4] << 8) | packet[5],
		seq: packet[6],
		id: packet[7],
		body: length ? cborDecode(packet.subarray(8, 8 + length)) : {},
	};
}

// --- links -------------------------------------------------------------------

export class SmpSerialLink {
	constructor(stream) {
		this.stream = stream;
		this.kind = 'serial';
		this.maxPacket = 1024;
	}

	async send(packet) {
		await this.stream.write(encodeSmpSerial(packet));
	}

	// Terminate any partial line left in the device's receive buffer (e.g. a
	// SLIP frame from an earlier probe), otherwise the next frame is rejected.
	async flushLine() {
		await this.stream.write(new Uint8Array([0x0A]));
	}

	async receive(timeoutMs) {
		const { packet, noise } = await readSmpSerialPacket(this.stream, timeoutMs);
		this.lastNoise = noise;
		return packet;
	}

	discard() {
		this.stream.discardInput();
	}
}

// BLE: one request per write; responses can span several notifications and
// are reassembled using the length field of the header.
export class SmpBleLink {
	#queue = new AsyncQueue();
	#buffer = [];
	#unsubscribe = null;

	constructor(characteristic, { writeSize = 244 } = {}) {
		this.c = characteristic;
		this.kind = 'ble';
		this.maxPacket = writeSize;
	}

	static async open(connection, options) {
		const link = new SmpBleLink(await connection.characteristic(SMP_SERVICE, SMP_CHARACTERISTIC), options);
		link.#unsubscribe = await link.c.subscribe((v) => link.#onNotify(v));
		return link;
	}

	#onNotify(value) {
		this.#buffer.push(...value);
		while (this.#buffer.length >= 8) {
			const total = 8 + ((this.#buffer[2] << 8) | this.#buffer[3]);
			if (this.#buffer.length < total) {
				break;
			}
			this.#queue.push(new Uint8Array(this.#buffer.splice(0, total)));
		}
	}

	async send(packet) {
		if (packet.length > this.maxPacket) {
			throw new ProtocolError(`SMP request of ${packet.length} bytes exceeds the BLE write size ${this.maxPacket}`);
		}
		await this.c.writeNoResponse(packet);
	}

	receive(timeoutMs) {
		return this.#queue.next(timeoutMs);
	}

	discard() {
		this.#queue.clear();
		this.#buffer = [];
	}

	async stop() {
		await this.#unsubscribe?.();
	}
}

// --- client --------------------------------------------------------------------

export class SmpError extends ProtocolError {}

export class SmpClient {
	#seq = 0;

	constructor(link, { log = silentLog, timeoutMs = 3000 } = {}) {
		this.link = link;
		this.log = log;
		this.timeoutMs = timeoutMs;
	}

	async request(op, group, id, body = {}, { timeoutMs = this.timeoutMs } = {}) {
		const seq = this.#seq;
		this.#seq = (this.#seq + 1) & 0xFF;
		await this.link.send(encodeSmpPacket({ op, group, id, seq, body }));
		const deadline = performance.now() + timeoutMs;
		for (;;) {
			const left = deadline - performance.now();
			const packet = left > 0 ? await this.link.receive(left) : null;
			if (!packet) {
				throw new TimeoutError(`No SMP response (group ${group}, id ${id}) within ${timeoutMs} ms`);
			}
			const r = decodeSmpPacket(packet);
			if (r.seq !== seq || r.group !== group || r.id !== id || r.op !== op + 1) {
				this.log.warn(`Ignoring SMP packet seq ${r.seq} group ${r.group} id ${r.id}`);
				continue;
			}
			const rc = r.body.rc ?? r.body.err?.rc ?? 0;
			if (rc !== 0) {
				throw new SmpError(`SMP error ${rc} (${SMP_RC[rc] ?? 'unknown'})`, { rc, body: r.body });
			}
			return r.body;
		}
	}

	async echo(text, timeoutMs) {
		const r = await this.request(SMP_OP.WRITE, SMP_GROUP.OS, SMP_ID.OS_ECHO, { d: text }, { timeoutMs });
		return r.r;
	}

	async imageList() {
		const r = await this.request(SMP_OP.READ, SMP_GROUP.IMAGE, SMP_ID.IMAGE_STATE);
		return (r.images ?? []).map((i) => ({ ...i, hashHex: i.hash instanceof Uint8Array ? toHexString(i.hash) : null }));
	}

	// Mark an image for test (confirm = false) or permanent (confirm = true).
	async setImageState(hash, confirm = false) {
		const r = await this.request(SMP_OP.WRITE, SMP_GROUP.IMAGE, SMP_ID.IMAGE_STATE, { hash, confirm });
		return r.images ?? [];
	}

	async reset() {
		try {
			await this.request(SMP_OP.WRITE, SMP_GROUP.OS, SMP_ID.OS_RESET, {}, { timeoutMs: 2000 });
		} catch (error) {
			if (!(error instanceof TimeoutError)) {
				throw error;
			}
			this.log.warn('No response to reset; the device probably restarted already');
		}
	}

	// Largest data chunk whose request still fits into one link packet.
	#chunkSize(image, offset, maxChunk) {
		const probe = (n) => encodeSmpPacket({
			op: SMP_OP.WRITE, group: SMP_GROUP.IMAGE, id: SMP_ID.IMAGE_UPLOAD, seq: 0,
			body: { data: new Uint8Array(n), off: offset, ...(offset === 0 ? { len: image.length } : {}) },
		}).length;
		let n = Math.min(maxChunk, image.length - offset);
		while (n > 1 && probe(n) > this.link.maxPacket) {
			n -= Math.max(1, probe(n) - this.link.maxPacket);
		}
		return n;
	}

	async upload(image, { chunk = 256, signal, onProgress } = {}) {
		const total = image.length;
		let offset = 0;
		await this.link.flushLine?.();
		this.link.discard();
		while (offset < total) {
			checkAbort(signal);
			const n = this.#chunkSize(image, offset, chunk);
			const body = { off: offset, data: image.subarray(offset, offset + n) };
			if (offset === 0) {
				body.len = total;
			}
			// The first request may trigger a slot erase: allow extra time.
			const r = await this.request(SMP_OP.WRITE, SMP_GROUP.IMAGE, SMP_ID.IMAGE_UPLOAD, body, { timeoutMs: offset === 0 ? 30000 : this.timeoutMs });
			if (typeof r.off !== 'number') {
				throw new SmpError('Upload response without offset');
			}
			if (r.off <= offset && r.off !== offset + n) {
				this.log.warn(`Device continues at offset ${r.off}`);
			}
			offset = r.off;
			progress(onProgress, 'transfer', offset, total);
		}
		this.log.ok(`Uploaded ${total} bytes`);
	}

	// Upload, then test-boot the image if it landed in a secondary slot, then reset.
	async flash({ image, hash, chunk, signal, onProgress }) {
		await this.upload(image, { chunk, signal, onProgress });
		if (hash) {
			try {
				const images = await this.imageList();
				const hex = toHexString(hash);
				const target = images.find((i) => i.hashHex === hex);
				if (target && !target.active) {
					await this.setImageState(hash, false);
					this.log.ok(`Image in slot ${target.slot} marked for test boot`);
				} else if (target) {
					this.log.info('Image is already active');
				} else {
					this.log.info('Uploaded image not listed (MCUboot serial recovery writes the primary slot directly)');
				}
			} catch (error) {
				this.log.warn(`Could not query image state: ${error.message}`);
			}
		}
		progress(onProgress, 'reset', image.length, image.length);
		await this.reset();
		progress(onProgress, 'done', image.length, image.length);
	}
}
