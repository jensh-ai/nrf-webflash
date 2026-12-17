// Minimal ZIP reader (store and deflate), enough for nrfutil DFU packages.
// Uses the browser's DecompressionStream, so no third-party dependency.

import { crc32 } from '../util/crc.js';

const SIG_EOCD = 0x06054B50;
const SIG_CENTRAL = 0x02014B50;
const SIG_LOCAL = 0x04034B50;

export function isZip(bytes) {
	return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
}

async function inflateRaw(data) {
	const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function readZip(bytes) {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let eocd = -1;
	const lowest = Math.max(0, bytes.length - 22 - 0xFFFF);
	for (let i = bytes.length - 22; i >= lowest; i--) {
		if (view.getUint32(i, true) === SIG_EOCD) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) {
		throw new Error('Not a ZIP archive (end of central directory not found)');
	}
	const count = view.getUint16(eocd + 10, true);
	let offset = view.getUint32(eocd + 16, true);
	const decoder = new TextDecoder();
	const entries = [];
	for (let n = 0; n < count; n++) {
		if (offset + 46 > bytes.length || view.getUint32(offset, true) !== SIG_CENTRAL) {
			throw new Error('Corrupt ZIP central directory');
		}
		const nameLength = view.getUint16(offset + 28, true);
		const extraLength = view.getUint16(offset + 30, true);
		const commentLength = view.getUint16(offset + 32, true);
		entries.push({
			name: decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength)),
			method: view.getUint16(offset + 10, true),
			crc: view.getUint32(offset + 16, true),
			compressedSize: view.getUint32(offset + 20, true),
			size: view.getUint32(offset + 24, true),
			localOffset: view.getUint32(offset + 42, true),
		});
		offset += 46 + nameLength + extraLength + commentLength;
	}

	async function read(name) {
		const entry = entries.find((e) => e.name === name);
		if (!entry) {
			throw new Error(`File "${name}" not found in archive`);
		}
		const local = entry.localOffset;
		if (view.getUint32(local, true) !== SIG_LOCAL) {
			throw new Error(`Corrupt local header for "${name}"`);
		}
		const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
		const raw = bytes.subarray(start, start + entry.compressedSize);
		let data;
		if (entry.method === 0) {
			data = raw.slice();
		} else if (entry.method === 8) {
			data = await inflateRaw(raw);
		} else {
			throw new Error(`Unsupported compression method ${entry.method} for "${name}"`);
		}
		if (crc32(data) !== entry.crc) {
			throw new Error(`CRC mismatch for "${name}"`);
		}
		return data;
	}

	return { entries, read };
}
