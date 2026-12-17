// Simulated Nordic Secure DFU bootloader (serial and BLE front ends).

import { crc32 } from '../../src/util/crc.js';
import { slipEncode, SlipDecoder } from '../../src/framing/slip.js';
import { parseSecureInitPacket } from '../../src/package/initpacket.js';
import { OP, RESULT } from '../../src/protocol/secure-dfu.js';
import { FakeCharacteristic } from './fakes.js';
import { SECURE_DFU_SERVICE, SECURE_DFU_CONTROL, SECURE_DFU_PACKET } from '../../src/protocol/uuids.js';

function u32(v) {
	return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
}

export class SecureDfuCore {
	constructor({ mtu = 131, commandMax = 256, dataMax = 4096, requiredHw = 52, corruptAt = null } = {}) {
		this.mtu = mtu;
		this.commandMax = commandMax;
		this.dataMax = dataMax;
		this.requiredHw = requiredHw;
		this.corruptAt = corruptAt; // flip one byte at this data offset once (tests retry)
		this.prn = 0;
		this.sinceReceipt = 0;
		this.cmd = [];
		this.cmdSize = 0;
		this.current = null; // 'cmd' | 'data'
		this.data = [];
		this.dataCrcExecuted = 0;
		this.executedOffset = 0;
		this.objEnd = 0;
		this.init = null;
		this.firmware = null;
		this.requests = [];
	}

	#ok(op, payload = []) {
		return new Uint8Array([OP.RESPONSE, op, RESULT.SUCCESS, ...payload]);
	}

	#err(op, result, ext = null) {
		return new Uint8Array([OP.RESPONSE, op, result, ...(ext === null ? [] : [ext])]);
	}

	#dataCrc() {
		return crc32(new Uint8Array(this.data));
	}

	handle(req) {
		const op = req[0];
		this.requests.push(op);
		switch (op) {
			case OP.PING:
				return [this.#ok(op, [req[1]])];
			case OP.PROTOCOL_VERSION:
				return [this.#ok(op, [1])];
			case OP.MTU_GET:
				return [this.#ok(op, [this.mtu & 0xFF, this.mtu >> 8])];
			case OP.HARDWARE_VERSION:
				return [this.#ok(op, [...u32(0x52840), ...u32(0x41414430), ...u32(0x100000), ...u32(0x40000), ...u32(4096)])];
			case OP.FIRMWARE_VERSION:
				if (req[1] > 1) {
					return [this.#err(op, RESULT.INVALID_PARAMETER)];
				}
				return [this.#ok(op, req[1] === 0 ? [0x02, ...u32(1), ...u32(0xE0000), ...u32(0x18000)] : [0x01, ...u32(3), ...u32(0x1000), ...u32(0x8000)])];
			case OP.RECEIPT_NOTIF_SET:
				this.prn = req[1] | (req[2] << 8);
				this.sinceReceipt = 0;
				return [this.#ok(op)];
			case OP.OBJECT_SELECT:
				if (req[1] === 1) {
					return [this.#ok(op, [...u32(this.commandMax), ...u32(this.cmd.length), ...u32(crc32(new Uint8Array(this.cmd)))])];
				}
				return [this.#ok(op, [...u32(this.dataMax), ...u32(this.data.length), ...u32(this.#dataCrc())])];
			case OP.OBJECT_CREATE: {
				// The receipt counter restarts with each object (nrfutil counts per object).
				this.sinceReceipt = 0;
				const size = req[2] | (req[3] << 8) | (req[4] << 16) | (req[5] << 24);
				if (req[1] === 1) {
					if (size > this.commandMax) {
						return [this.#err(op, RESULT.INSUFFICIENT_RESOURCES)];
					}
					this.cmd = [];
					this.cmdSize = size;
					this.current = 'cmd';
					return [this.#ok(op)];
				}
				if (!this.init) {
					return [this.#err(op, RESULT.OPERATION_NOT_PERMITTED)];
				}
				if (size > this.dataMax) {
					return [this.#err(op, RESULT.INSUFFICIENT_RESOURCES)];
				}
				this.data.length = this.executedOffset;
				this.objEnd = this.executedOffset + size;
				this.current = 'data';
				return [this.#ok(op)];
			}
			case OP.CRC_GET:
				if (this.current === 'cmd') {
					return [this.#ok(op, [...u32(this.cmd.length), ...u32(crc32(new Uint8Array(this.cmd)))])];
				}
				return [this.#ok(op, [...u32(this.data.length), ...u32(this.#dataCrc())])];
			case OP.OBJECT_EXECUTE:
				if (this.current === 'cmd') {
					if (this.cmd.length !== this.cmdSize) {
						return [this.#err(op, RESULT.OPERATION_NOT_PERMITTED)];
					}
					let parsed;
					try {
						parsed = parseSecureInitPacket(new Uint8Array(this.cmd));
					} catch {
						return [this.#err(op, RESULT.EXT_ERROR, 0x02)];
					}
					if (parsed.init.hwVersion !== this.requiredHw) {
						return [this.#err(op, RESULT.EXT_ERROR, 0x06)];
					}
					this.init = parsed.init;
					this.data = [];
					this.executedOffset = 0;
					return [this.#ok(op)];
				}
				if (this.data.length !== this.objEnd) {
					return [this.#err(op, RESULT.OPERATION_NOT_PERMITTED)];
				}
				this.executedOffset = this.data.length;
				if (this.data.length === this.init.appSize) {
					this.firmware = new Uint8Array(this.data);
				}
				return [this.#ok(op)];
			case OP.ABORT:
				this.current = null;
				return [];
			default:
				return [this.#err(op, RESULT.OP_CODE_NOT_SUPPORTED)];
		}
	}

	// Returns receipt notifications (if any).
	write(bytes) {
		const target = this.current === 'cmd' ? this.cmd : this.data;
		for (const b of bytes) {
			if (this.current === 'data' && this.corruptAt !== null && target.length === this.corruptAt) {
				target.push(b ^ 0xFF);
				this.corruptAt = null;
			} else {
				target.push(b);
			}
		}
		if (this.prn && ++this.sinceReceipt >= this.prn) {
			this.sinceReceipt = 0;
			const offset = target.length;
			const crc = crc32(new Uint8Array(target));
			return [new Uint8Array([OP.RESPONSE, OP.CRC_GET, RESULT.SUCCESS, ...u32(offset), ...u32(crc)])];
		}
		return [];
	}
}

export class SecureDfuSerialDevice {
	constructor(options) {
		this.core = new SecureDfuCore(options);
		this.decoder = new SlipDecoder();
	}

	attach(send) {
		this.send = send;
	}

	receive(bytes) {
		this.decoder.push(bytes, (frame) => {
			const responses = frame[0] === OP.OBJECT_WRITE ? this.core.write(frame.subarray(1)) : this.core.handle(frame);
			for (const r of responses) {
				this.send(slipEncode(r));
			}
		});
	}
}

export function secureDfuBleDevice(options) {
	const core = new SecureDfuCore(options);
	const control = new FakeCharacteristic(SECURE_DFU_CONTROL);
	const packet = new FakeCharacteristic(SECURE_DFU_PACKET);
	control.onWrite = (req) => core.handle(req).forEach((r) => control.notify(r));
	packet.onWriteNoResponse = (data) => core.write(data).forEach((r) => control.notify(r));
	return { core, services: { [SECURE_DFU_SERVICE]: { [SECURE_DFU_CONTROL]: control, [SECURE_DFU_PACKET]: packet } } };
}
