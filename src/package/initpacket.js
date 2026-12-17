// Decoders for the two Nordic init packet (.dat) formats:
//  - legacy: fixed little-endian struct (nRF5 SDK <= 11, adafruit-nrfutil)
//  - secure: protobuf "Packet" from dfu-cc.proto (nRF5 SDK >= 12, nrfutil)

import { readU16, readU32 } from '../util/bytes.js';
import { decodeProtobuf, decodePackedVarints, WIRE_LENGTH, WIRE_VARINT } from './protobuf.js';

export const FW_TYPES = ['application', 'softdevice', 'bootloader', 'softdevice_bootloader', 'external_application'];
export const HASH_TYPES = ['none', 'crc', 'sha128', 'sha256', 'sha512'];
export const SIGNATURE_TYPES = ['ecdsa_p256_sha256', 'ed25519'];
export const VALIDATION_TYPES = ['none', 'generated_crc', 'sha256', 'ecdsa_p256_sha256'];

export function parseLegacyInitPacket(bytes) {
	if (bytes.length < 10) {
		throw new Error(`Legacy init packet too short (${bytes.length} bytes)`);
	}
	const sdCount = readU16(bytes, 8);
	const fixed = 10 + sdCount * 2;
	if (fixed > bytes.length) {
		throw new Error('Legacy init packet: SoftDevice list exceeds packet');
	}
	const result = {
		format: 'legacy',
		deviceType: readU16(bytes, 0),
		deviceRevision: readU16(bytes, 2),
		appVersion: readU32(bytes, 4),
		softdeviceReq: [],
		crc16: null,
		extPacketId: null,
		firmwareLength: null,
		sha256: null,
		signature: null,
		trailing: 0,
	};
	for (let i = 0; i < sdCount; i++) {
		result.softdeviceReq.push(readU16(bytes, 10 + i * 2));
	}
	let o = fixed;
	const rest = bytes.length - o;
	if (rest === 2) {
		result.crc16 = readU16(bytes, o);
		o += 2;
	} else if (rest >= 8) {
		// Extended packet (dfu_version >= 0.7): id, length, then CRC16 or hash (+ signature).
		result.extPacketId = readU32(bytes, o);
		result.firmwareLength = readU32(bytes, o + 4);
		o += 8;
		if (result.extPacketId === 0 && bytes.length - o >= 2) {
			result.crc16 = readU16(bytes, o);
			o += 2;
		} else if (bytes.length - o >= 32) {
			result.sha256 = bytes.slice(o, o + 32);
			o += 32;
			if (result.extPacketId === 2 && bytes.length - o >= 64) {
				result.signature = bytes.slice(o, o + 64);
				o += 64;
			}
		}
	}
	result.trailing = bytes.length - o;
	return result;
}

function first(fields, number) {
	return fields.find((f) => f.field === number);
}

function parseInitCommand(bytes) {
	const fields = decodeProtobuf(bytes);
	const init = {
		fwVersion: null,
		hwVersion: null,
		sdReq: [],
		type: null,
		sdSize: null,
		blSize: null,
		appSize: null,
		hashType: null,
		hash: null,
		isDebug: false,
		bootValidation: [],
		unknownFields: [],
	};
	for (const f of fields) {
		switch (f.field) {
			case 1: init.fwVersion = f.value; break;
			case 2: init.hwVersion = f.value; break;
			case 3: init.sdReq.push(...decodePackedVarints(f)); break;
			case 4: init.type = FW_TYPES[f.value] ?? `unknown(${f.value})`; break;
			case 5: init.sdSize = f.value; break;
			case 6: init.blSize = f.value; break;
			case 7: init.appSize = f.value; break;
			case 8: {
				const h = decodeProtobuf(f.value);
				const t = first(h, 1)?.value;
				init.hashType = HASH_TYPES[t] ?? `unknown(${t})`;
				init.hash = first(h, 2)?.value?.slice() ?? null;
				break;
			}
			case 9: init.isDebug = f.value !== 0; break;
			case 10: {
				const v = decodeProtobuf(f.value);
				const t = first(v, 1)?.value;
				init.bootValidation.push({
					type: VALIDATION_TYPES[t] ?? `unknown(${t})`,
					bytes: first(v, 2)?.value?.slice() ?? new Uint8Array(0),
				});
				break;
			}
			default:
				init.unknownFields.push(f.field);
		}
	}
	return init;
}

export function parseSecureInitPacket(bytes) {
	const top = decodeProtobuf(bytes);
	const result = {
		format: 'secure',
		signed: false,
		signatureType: null,
		signature: null,
		opCode: null,
		init: null,
	};
	let commandBytes = first(top, 1)?.value;
	const signed = first(top, 2);
	if (signed && signed.wireType === WIRE_LENGTH) {
		const s = decodeProtobuf(signed.value);
		result.signed = true;
		commandBytes = first(s, 1)?.value;
		const t = first(s, 2)?.value;
		result.signatureType = SIGNATURE_TYPES[t] ?? `unknown(${t})`;
		result.signature = first(s, 3)?.value?.slice() ?? null;
	}
	if (!(commandBytes instanceof Uint8Array)) {
		throw new Error('Protobuf packet contains no command');
	}
	const command = decodeProtobuf(commandBytes);
	const op = first(command, 1);
	result.opCode = op && op.wireType === WIRE_VARINT ? op.value : null;
	const init = first(command, 2);
	if (init && init.wireType === WIRE_LENGTH) {
		result.init = parseInitCommand(init.value);
	}
	if (result.opCode !== 1 || !result.init) {
		throw new Error('Protobuf packet is not an INIT command');
	}
	return result;
}

// Try the secure format first (it is self-validating), then legacy.
export function parseInitPacket(bytes) {
	try {
		return parseSecureInitPacket(bytes);
	} catch (secureError) {
		try {
			return parseLegacyInitPacket(bytes);
		} catch (legacyError) {
			throw new Error(`Unrecognised init packet (secure: ${secureError.message}; legacy: ${legacyError.message})`);
		}
	}
}
