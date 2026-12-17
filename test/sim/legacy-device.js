// Simulated legacy DFU bootloaders: HCI serial and BLE.

import { SlipDecoder } from '../../src/framing/slip.js';
import { parseHciFrame, buildHciAck } from '../../src/framing/hci.js';
import { parseLegacyInitPacket } from '../../src/package/initpacket.js';
import { crc16 } from '../../src/util/crc.js';
import { readU32 } from '../../src/util/bytes.js';
import { FakeCharacteristic } from './fakes.js';
import { LEGACY_DFU_SERVICE, LEGACY_DFU_CONTROL, LEGACY_DFU_PACKET, LEGACY_DFU_VERSION } from '../../src/protocol/uuids.js';

export class LegacySerialDevice {
	constructor({ expectedSeq = 1, dropFirst = 0 } = {}) {
		this.expected = expectedSeq;
		this.dropFirst = dropFirst; // ignore this many packets (tests retries)
		this.decoder = new SlipDecoder();
		this.packets = [];
		this.data = [];
		this.start = null;
		this.init = null;
		this.firmware = null;
		this.crcOk = null;
	}

	attach(send) {
		this.send = send;
	}

	receive(bytes) {
		this.decoder.push(bytes, (frame) => this.#frame(frame));
	}

	#frame(frame) {
		const h = parseHciFrame(frame);
		if (!h.valid) {
			return;
		}
		if (this.dropFirst > 0) {
			this.dropFirst--;
			return;
		}
		if (h.seq === this.expected) {
			this.expected = (this.expected + 1) % 8;
			this.#process(h.payload);
		}
		this.send(buildHciAck(this.expected));
	}

	#process(p) {
		if (p.length < 4) {
			this.packets.push('empty');
			return;
		}
		const type = readU32(p, 0);
		this.packets.push(type);
		if (type === 3) {
			this.start = { mode: readU32(p, 4), sd: readU32(p, 8), bl: readU32(p, 12), app: readU32(p, 16) };
		} else if (type === 1) {
			this.init = parseLegacyInitPacket(p.slice(4, p.length - 2));
		} else if (type === 4) {
			this.data.push(...p.subarray(4));
		} else if (type === 5) {
			this.firmware = new Uint8Array(this.data);
			this.crcOk = this.init?.crc16 === crc16(this.firmware);
		}
	}
}

export function legacyBleDevice({ version = 8 } = {}) {
	const state = { mode: null, sizes: null, init: [], data: [], prn: 0, packets: 0, validated: false, activated: false, phase: null };
	const control = new FakeCharacteristic(LEGACY_DFU_CONTROL);
	const packet = new FakeCharacteristic(LEGACY_DFU_PACKET);
	const versionChar = new FakeCharacteristic(LEGACY_DFU_VERSION, { value: new Uint8Array([version, 0]) });
	const respond = (op, status = 1) => control.notify([0x10, op, status]);
	control.onWrite = (req) => {
		switch (req[0]) {
			case 0x01:
				state.mode = req[1];
				state.phase = 'sizes';
				break;
			case 0x02:
				if (req[1] === 0) {
					state.phase = 'init';
					state.init = [];
				} else {
					respond(0x02);
				}
				break;
			case 0x08:
				state.prn = req[1] | (req[2] << 8);
				break;
			case 0x03:
				state.phase = 'fw';
				state.data = [];
				state.packets = 0;
				break;
			case 0x04: {
				const init = parseLegacyInitPacket(new Uint8Array(state.init));
				const ok = init.crc16 === crc16(new Uint8Array(state.data));
				state.validated = ok;
				respond(0x04, ok ? 1 : 5);
				break;
			}
			case 0x05:
				state.activated = true;
				break;
			default:
				respond(req[0], 3);
		}
	};
	packet.onWriteNoResponse = (bytes) => {
		if (state.phase === 'sizes') {
			state.sizes = [readU32(bytes, 0), readU32(bytes, 4), readU32(bytes, 8)];
			state.phase = null;
			respond(0x01);
		} else if (state.phase === 'init') {
			state.init.push(...bytes);
		} else if (state.phase === 'fw') {
			state.data.push(...bytes);
			state.packets++;
			const expected = state.sizes[0] + state.sizes[1] + state.sizes[2];
			if (state.prn && state.packets % state.prn === 0) {
				const n = state.data.length;
				control.notify([0x11, n & 0xFF, (n >> 8) & 0xFF, (n >> 16) & 0xFF, n >>> 24]);
			}
			if (state.data.length >= expected) {
				state.phase = null;
				respond(0x03);
			}
		}
	};
	return {
		state,
		services: { [LEGACY_DFU_SERVICE]: { [LEGACY_DFU_CONTROL]: control, [LEGACY_DFU_PACKET]: packet, [LEGACY_DFU_VERSION]: versionChar } },
	};
}
