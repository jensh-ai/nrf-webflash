// Minimal CBOR (RFC 8949) codec for SMP: maps, arrays, integers, byte and
// text strings, booleans, null, floats (decode only). Decoding supports
// indefinite-length items, which zcbor-based firmware emits.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function head(out, major, value) {
	if (value < 24) {
		out.push((major << 5) | value);
	} else if (value < 0x100) {
		out.push((major << 5) | 24, value);
	} else if (value < 0x10000) {
		out.push((major << 5) | 25, value >> 8, value & 0xFF);
	} else if (value < 0x100000000) {
		out.push((major << 5) | 26, (value >>> 24) & 0xFF, (value >>> 16) & 0xFF, (value >>> 8) & 0xFF, value & 0xFF);
	} else {
		const hi = Math.floor(value / 0x100000000);
		const lo = value >>> 0;
		out.push((major << 5) | 27,
			(hi >>> 24) & 0xFF, (hi >>> 16) & 0xFF, (hi >>> 8) & 0xFF, hi & 0xFF,
			(lo >>> 24) & 0xFF, (lo >>> 16) & 0xFF, (lo >>> 8) & 0xFF, lo & 0xFF);
	}
}

function encodeItem(out, value) {
	if (value === null || value === undefined) {
		out.push(0xF6);
	} else if (value === false) {
		out.push(0xF4);
	} else if (value === true) {
		out.push(0xF5);
	} else if (typeof value === 'number') {
		if (!Number.isInteger(value)) {
			throw new Error('CBOR encoder: floats are not supported');
		}
		if (value >= 0) {
			head(out, 0, value);
		} else {
			head(out, 1, -1 - value);
		}
	} else if (typeof value === 'string') {
		const bytes = textEncoder.encode(value);
		head(out, 3, bytes.length);
		out.push(...bytes);
	} else if (value instanceof Uint8Array) {
		head(out, 2, value.length);
		for (const b of value) {
			out.push(b);
		}
	} else if (Array.isArray(value)) {
		head(out, 4, value.length);
		value.forEach((v) => encodeItem(out, v));
	} else if (typeof value === 'object') {
		const entries = Object.entries(value).filter(([, v]) => v !== undefined);
		head(out, 5, entries.length);
		for (const [k, v] of entries) {
			encodeItem(out, k);
			encodeItem(out, v);
		}
	} else {
		throw new Error(`CBOR encoder: unsupported type ${typeof value}`);
	}
}

export function cborEncode(value) {
	const out = [];
	encodeItem(out, value);
	return new Uint8Array(out);
}

const BREAK = Symbol('break');

function float16(bits) {
	const exp = (bits >> 10) & 0x1F;
	const frac = bits & 0x3FF;
	const sign = bits & 0x8000 ? -1 : 1;
	if (exp === 0) {
		return sign * frac * 2 ** -24;
	}
	if (exp === 31) {
		return frac ? NaN : sign * Infinity;
	}
	return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

class Reader {
	constructor(bytes) {
		this.bytes = bytes;
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.pos = 0;
	}

	need(n) {
		if (this.pos + n > this.bytes.length) {
			throw new Error('CBOR: unexpected end of data');
		}
	}

	u8() {
		this.need(1);
		return this.bytes[this.pos++];
	}

	argument(info) {
		if (info < 24) {
			return info;
		}
		if (info === 24) {
			return this.u8();
		}
		if (info === 25) {
			this.need(2);
			const v = this.view.getUint16(this.pos);
			this.pos += 2;
			return v;
		}
		if (info === 26) {
			this.need(4);
			const v = this.view.getUint32(this.pos);
			this.pos += 4;
			return v;
		}
		if (info === 27) {
			this.need(8);
			const v = this.view.getUint32(this.pos) * 0x100000000 + this.view.getUint32(this.pos + 4);
			this.pos += 8;
			return v;
		}
		if (info === 31) {
			return -1; // indefinite
		}
		throw new Error(`CBOR: reserved additional info ${info}`);
	}

	item() {
		const initial = this.u8();
		const major = initial >> 5;
		const info = initial & 0x1F;
		if (major === 7) {
			switch (info) {
				case 20: return false;
				case 21: return true;
				case 22: return null;
				case 23: return undefined;
				case 25: {
					this.need(2);
					const v = float16(this.view.getUint16(this.pos));
					this.pos += 2;
					return v;
				}
				case 26: {
					this.need(4);
					const v = this.view.getFloat32(this.pos);
					this.pos += 4;
					return v;
				}
				case 27: {
					this.need(8);
					const v = this.view.getFloat64(this.pos);
					this.pos += 8;
					return v;
				}
				case 31: return BREAK;
				default:
					if (info < 24) {
						return { simple: info };
					}
					return { simple: this.u8() };
			}
		}
		const arg = this.argument(info);
		switch (major) {
			case 0: return arg;
			case 1: return -1 - arg;
			case 2:
			case 3: {
				let bytes;
				if (arg === -1) {
					const parts = [];
					for (;;) {
						const part = this.item();
						if (part === BREAK) {
							break;
						}
						parts.push(typeof part === 'string' ? textEncoder.encode(part) : part);
					}
					bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
					let o = 0;
					for (const p of parts) {
						bytes.set(p, o);
						o += p.length;
					}
				} else {
					this.need(arg);
					bytes = this.bytes.slice(this.pos, this.pos + arg);
					this.pos += arg;
				}
				return major === 2 ? bytes : textDecoder.decode(bytes);
			}
			case 4: {
				const arr = [];
				if (arg === -1) {
					for (;;) {
						const v = this.item();
						if (v === BREAK) {
							break;
						}
						arr.push(v);
					}
				} else {
					for (let i = 0; i < arg; i++) {
						arr.push(this.item());
					}
				}
				return arr;
			}
			case 5: {
				const map = {};
				for (let i = 0; arg === -1 || i < arg; i++) {
					const k = this.item();
					if (k === BREAK) {
						break;
					}
					map[String(k)] = this.item();
				}
				return map;
			}
			case 6:
				return this.item(); // tag: ignore, return the tagged value
			default:
				throw new Error(`CBOR: unsupported major type ${major}`);
		}
	}
}

export function cborDecode(bytes) {
	const reader = new Reader(bytes);
	const value = reader.item();
	if (value === BREAK) {
		throw new Error('CBOR: unexpected break');
	}
	return value;
}
