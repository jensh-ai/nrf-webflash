// Intel HEX parser producing contiguous memory segments.

export function looksLikeIntelHex(bytes) {
	let i = 0;
	while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x0A || bytes[i] === 0x0D || bytes[i] === 0x09)) {
		i++;
	}
	return bytes[i] === 0x3A; // ':'
}

export function parseIntelHex(text) {
	const chunks = [];
	let base = 0;
	let startAddress = null;
	let sawEof = false;
	const lines = text.split(/\r?\n/);
	for (let lineNo = 0; lineNo < lines.length; lineNo++) {
		const line = lines[lineNo].trim();
		if (line === '') {
			continue;
		}
		if (line[0] !== ':' || line.length < 11 || line.length % 2 === 0) {
			throw new Error(`Invalid Intel HEX record on line ${lineNo + 1}`);
		}
		const rec = new Uint8Array((line.length - 1) / 2);
		for (let i = 0; i < rec.length; i++) {
			const v = parseInt(line.substr(1 + i * 2, 2), 16);
			if (Number.isNaN(v)) {
				throw new Error(`Invalid hex digit on line ${lineNo + 1}`);
			}
			rec[i] = v;
		}
		const length = rec[0];
		if (rec.length !== length + 5) {
			throw new Error(`Record length mismatch on line ${lineNo + 1}`);
		}
		let sum = 0;
		for (const b of rec) {
			sum = (sum + b) & 0xFF;
		}
		if (sum !== 0) {
			throw new Error(`Checksum error on line ${lineNo + 1}`);
		}
		const address = (rec[1] << 8) | rec[2];
		const type = rec[3];
		const data = rec.subarray(4, 4 + length);
		switch (type) {
			case 0x00:
				chunks.push({ address: base + address, data: data.slice() });
				break;
			case 0x01:
				sawEof = true;
				break;
			case 0x02:
				base = ((data[0] << 8) | data[1]) * 16;
				break;
			case 0x03:
				startAddress = (((data[0] << 8) | data[1]) * 16 + ((data[2] << 8) | data[3])) >>> 0;
				break;
			case 0x04:
				base = ((data[0] << 8) | data[1]) * 0x10000;
				break;
			case 0x05:
				startAddress = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
				break;
			default:
				throw new Error(`Unknown record type ${type} on line ${lineNo + 1}`);
		}
		if (sawEof) {
			break;
		}
	}
	return { segments: mergeSegments(chunks), startAddress, sawEof };
}

// Merge address-tagged chunks into contiguous segments. Overlaps are errors.
export function mergeSegments(chunks) {
	const sorted = [...chunks].sort((a, b) => a.address - b.address);
	const segments = [];
	let current = null;
	for (const chunk of sorted) {
		if (current && chunk.address < current.end) {
			throw new Error(`Overlapping data at 0x${chunk.address.toString(16)}`);
		}
		if (current && chunk.address === current.end) {
			current.parts.push(chunk.data);
			current.end += chunk.data.length;
		} else {
			current = { address: chunk.address, end: chunk.address + chunk.data.length, parts: [chunk.data] };
			segments.push(current);
		}
	}
	return segments.map((s) => {
		const data = new Uint8Array(s.end - s.address);
		let offset = 0;
		for (const part of s.parts) {
			data.set(part, offset);
			offset += part.length;
		}
		return { address: s.address, data };
	});
}
