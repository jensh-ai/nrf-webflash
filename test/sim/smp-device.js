// Simulated SMP server (MCUboot serial recovery / Zephyr mcumgr).

import { encodeSmpSerial, SmpSerialDecoder } from '../../src/framing/smp-serial.js';
import { encodeSmpPacket, decodeSmpPacket, SMP_GROUP, SMP_ID } from '../../src/protocol/smp.js';
import { parseMcubootImage } from '../../src/package/mcuboot.js';
import { FakeCharacteristic } from './fakes.js';
import { SMP_SERVICE, SMP_CHARACTERISTIC } from '../../src/protocol/uuids.js';

export class SmpCore {
	constructor({ recovery = false } = {}) {
		this.recovery = recovery; // serial recovery writes slot 0 directly
		this.upload = null;
		this.images = [{ slot: 0, version: '0.9.0', hash: new Uint8Array(32).fill(1), bootable: true, pending: false, confirmed: true, active: true, permanent: false }];
		this.resets = 0;
		this.stateWrites = [];
	}

	handle(packet) {
		const req = decodeSmpPacket(packet);
		const reply = (body) => encodeSmpPacket({ op: req.op + 1, group: req.group, id: req.id, seq: req.seq, body });
		const b = req.body;
		if (req.group === SMP_GROUP.OS && req.id === SMP_ID.OS_ECHO) {
			return reply({ r: b.d });
		}
		if (req.group === SMP_GROUP.OS && req.id === SMP_ID.OS_RESET) {
			this.resets++;
			return reply({});
		}
		if (req.group === SMP_GROUP.IMAGE && req.id === SMP_ID.IMAGE_STATE) {
			if (req.op === 2) {
				const img = this.images.find((i) => i.hash.every((v, k) => v === b.hash[k]));
				if (!img) {
					return reply({ rc: 3 });
				}
				img.pending = true;
				this.stateWrites.push({ slot: img.slot, confirm: b.confirm });
			}
			return reply({ images: this.images });
		}
		if (req.group === SMP_GROUP.IMAGE && req.id === SMP_ID.IMAGE_UPLOAD) {
			if (b.off === 0) {
				this.upload = { len: b.len, data: [] };
			}
			if (!this.upload || b.off !== this.upload.data.length) {
				return reply({ rc: 0, off: this.upload?.data.length ?? 0 });
			}
			this.upload.data.push(...b.data);
			if (this.upload.data.length === this.upload.len) {
				const bytes = new Uint8Array(this.upload.data);
				this.uploaded = bytes;
				const parsed = parseMcubootImage(bytes);
				const entry = { slot: this.recovery ? 0 : 1, version: parsed.header.version, hash: parsed.hash, bootable: true, pending: false, confirmed: false, active: this.recovery, permanent: false };
				this.images = this.recovery ? [entry] : [this.images[0], entry];
			}
			return reply({ rc: 0, off: this.upload.data.length });
		}
		return reply({ rc: 8 });
	}
}

export class SmpSerialDevice {
	constructor(options) {
		this.core = new SmpCore(options);
		this.decoder = new SmpSerialDecoder();
		this.pending = [];
	}

	attach(send) {
		this.send = send;
	}

	receive(bytes) {
		for (const b of bytes) {
			if (b === 0x0A) {
				const packet = this.decoder.pushLine(new Uint8Array(this.pending));
				this.pending = [];
				if (packet) {
					this.send(encodeSmpSerial(this.core.handle(packet)));
				}
			} else {
				this.pending.push(b);
			}
		}
	}
}

// BLE: responses are split into 20-byte notifications to exercise reassembly.
export function smpBleDevice(options) {
	const core = new SmpCore(options);
	const c = new FakeCharacteristic(SMP_CHARACTERISTIC);
	c.onWriteNoResponse = (packet) => {
		const response = core.handle(packet);
		for (let i = 0; i < response.length; i += 20) {
			c.notify(response.subarray(i, i + 20));
		}
	};
	return { core, services: { [SMP_SERVICE]: { [SMP_CHARACTERISTIC]: c } } };
}
