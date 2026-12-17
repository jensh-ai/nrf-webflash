// Small helpers for working with Uint8Array data.

export function hex(value, digits = 2) {
	if (typeof value === 'bigint') {
		return '0x' + value.toString(16).toUpperCase().padStart(digits, '0');
	}
	return '0x' + (value >>> 0).toString(16).toUpperCase().padStart(digits, '0');
}

export function hexBytes(bytes, max = Infinity) {
	if (!(bytes instanceof Uint8Array)) {
		bytes = Uint8Array.from(bytes ?? []);
	}
	const shown = bytes.subarray(0, Math.min(bytes.length, max));
	let text = Array.from(shown, (b) => b.toString(16).padStart(2, '0')).join(' ');
	if (bytes.length > max) {
		text += ` … (+${bytes.length - max} bytes)`;
	}
	return text;
}

export function concatBytes(chunks) {
	let total = 0;
	for (const chunk of chunks) {
		total += chunk.length;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.length;
	}
	return out;
}

export function readU16(bytes, offset) {
	return bytes[offset] | (bytes[offset + 1] << 8);
}

export function readU32(bytes, offset) {
	return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

export function writeU32(bytes, offset, value) {
	bytes[offset] = value & 0xFF;
	bytes[offset + 1] = (value >>> 8) & 0xFF;
	bytes[offset + 2] = (value >>> 16) & 0xFF;
	bytes[offset + 3] = (value >>> 24) & 0xFF;
}

export function formatSize(n) {
	if (n < 1024) {
		return `${n} B`;
	}
	if (n < 1024 * 1024) {
		return `${(n / 1024).toFixed(1)} KiB`;
	}
	return `${(n / 1024 / 1024).toFixed(2)} MiB`;
}

// Render received bytes for humans: text if it looks printable, hex otherwise.
export function describeBytes(bytes, max = 256) {
	if (!(bytes instanceof Uint8Array)) {
		bytes = Uint8Array.from(bytes ?? []);
	}
	if (bytes.length === 0) {
		return '(no data)';
	}
	let printable = 0;
	for (const b of bytes) {
		if ((b >= 0x20 && b < 0x7F) || b === 0x0A || b === 0x0D || b === 0x09) {
			printable++;
		}
	}
	if (printable / bytes.length > 0.9) {
		const text = new TextDecoder().decode(bytes.subarray(0, max));
		return bytes.length > max ? text + ' …' : text;
	}
	return hexBytes(bytes, Math.min(max, 64));
}

export function toHexString(bytes) {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
