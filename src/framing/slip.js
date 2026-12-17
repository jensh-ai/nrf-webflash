// SLIP framing (RFC 1055) as used by Nordic serial DFU, both secure and legacy.

export const SLIP_END = 0xC0;
export const SLIP_ESC = 0xDB;
export const SLIP_ESC_END = 0xDC;
export const SLIP_ESC_ESC = 0xDD;

// Escape and terminate one frame. `leadingEnd` adds an END byte in front,
// as the legacy HCI transport does.
export function slipEncode(bytes, { leadingEnd = false } = {}) {
	const out = [];
	if (leadingEnd) {
		out.push(SLIP_END);
	}
	for (const b of bytes) {
		if (b === SLIP_END) {
			out.push(SLIP_ESC, SLIP_ESC_END);
		} else if (b === SLIP_ESC) {
			out.push(SLIP_ESC, SLIP_ESC_ESC);
		} else {
			out.push(b);
		}
	}
	out.push(SLIP_END);
	return new Uint8Array(out);
}

// Remove END bytes and undo escaping. Throws on an invalid escape sequence.
export function slipDecode(bytes) {
	const out = [];
	for (let i = 0; i < bytes.length; i++) {
		const b = bytes[i];
		if (b === SLIP_END) {
			continue;
		}
		if (b === SLIP_ESC) {
			const next = bytes[++i];
			if (next === SLIP_ESC_END) {
				out.push(SLIP_END);
			} else if (next === SLIP_ESC_ESC) {
				out.push(SLIP_ESC);
			} else {
				throw new Error('Invalid SLIP escape sequence');
			}
		} else {
			out.push(b);
		}
	}
	return new Uint8Array(out);
}

// For ByteStream.readUntil(): length of the first complete non-empty frame
// (including leading END bytes and the terminating END), or 0.
export function slipFrameLength(buffer) {
	let start = 0;
	while (start < buffer.length && buffer[start] === SLIP_END) {
		start++;
	}
	const end = buffer.indexOf(SLIP_END, start);
	return end < 0 ? 0 : end + 1;
}

// Read one frame. Returns { frame } or { frame: null, partial } on timeout.
export async function readSlipFrame(stream, timeoutMs) {
	const result = await stream.readUntil(slipFrameLength, timeoutMs);
	if (result.timedOut) {
		return { frame: null, partial: result.partial };
	}
	try {
		return { frame: slipDecode(result.bytes) };
	} catch (error) {
		return { frame: null, partial: result.bytes, error };
	}
}

// Incremental decoder for the device side of simulators and for parsing
// captured traffic.
export class SlipDecoder {
	#current = [];
	#escape = false;

	push(bytes, onFrame) {
		for (const b of bytes) {
			if (this.#escape) {
				this.#current.push(b === SLIP_ESC_END ? SLIP_END : b === SLIP_ESC_ESC ? SLIP_ESC : b);
				this.#escape = false;
			} else if (b === SLIP_ESC) {
				this.#escape = true;
			} else if (b === SLIP_END) {
				if (this.#current.length) {
					onFrame(new Uint8Array(this.#current));
				}
				this.#current = [];
			} else {
				this.#current.push(b);
			}
		}
	}
}
