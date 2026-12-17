// Schema-less protobuf wire format decoder. Values stay raw; callers map
// field numbers to meaning. Throws on malformed input.

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH = 2;
const WIRE_FIXED32 = 5;

function readVarint(bytes, state) {
	let result = 0;
	let factor = 1;
	for (let i = 0; i < 10; i++) {
		if (state.pos >= bytes.length) {
			throw new Error('Truncated varint');
		}
		const b = bytes[state.pos++];
		result += (b & 0x7F) * factor;
		if ((b & 0x80) === 0) {
			return result;
		}
		factor *= 128;
	}
	throw new Error('Varint too long');
}

export function decodeProtobuf(bytes) {
	const fields = [];
	const state = { pos: 0 };
	while (state.pos < bytes.length) {
		const key = readVarint(bytes, state);
		const field = Math.floor(key / 8);
		const wireType = key % 8;
		if (field === 0) {
			throw new Error('Invalid field number 0');
		}
		let value;
		switch (wireType) {
			case WIRE_VARINT:
				value = readVarint(bytes, state);
				break;
			case WIRE_FIXED64:
				if (state.pos + 8 > bytes.length) {
					throw new Error('Truncated fixed64');
				}
				value = bytes.slice(state.pos, state.pos + 8);
				state.pos += 8;
				break;
			case WIRE_LENGTH: {
				const length = readVarint(bytes, state);
				if (state.pos + length > bytes.length) {
					throw new Error('Truncated length-delimited field');
				}
				value = bytes.subarray(state.pos, state.pos + length);
				state.pos += length;
				break;
			}
			case WIRE_FIXED32:
				if (state.pos + 4 > bytes.length) {
					throw new Error('Truncated fixed32');
				}
				value = (bytes[state.pos] | (bytes[state.pos + 1] << 8) | (bytes[state.pos + 2] << 16) | (bytes[state.pos + 3] << 24)) >>> 0;
				state.pos += 4;
				break;
			default:
				throw new Error(`Unsupported wire type ${wireType}`);
		}
		fields.push({ field, wireType, value });
	}
	return fields;
}

// Decode a packed repeated varint field (or accept a single varint).
export function decodePackedVarints(entry) {
	if (entry.wireType === WIRE_VARINT) {
		return [entry.value];
	}
	const values = [];
	const state = { pos: 0 };
	while (state.pos < entry.value.length) {
		values.push(readVarint(entry.value, state));
	}
	return values;
}

export { WIRE_VARINT, WIRE_LENGTH };
