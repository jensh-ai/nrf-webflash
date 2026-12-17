// UF2 container: build from memory segments, parse existing files.
// Format reference: https://github.com/microsoft/uf2

import { readU32, writeU32 } from '../util/bytes.js';
import { mergeSegments } from './intelhex.js';

export const UF2_MAGIC_START0 = 0x0A324655;
export const UF2_MAGIC_START1 = 0x9E5D5157;
export const UF2_MAGIC_END = 0x0AB16F30;

export const UF2_FLAG_NOT_MAIN_FLASH = 0x00000001;
export const UF2_FLAG_FILE_CONTAINER = 0x00001000;
export const UF2_FLAG_FAMILY_ID = 0x00002000;
export const UF2_FLAG_MD5 = 0x00004000;
export const UF2_FLAG_EXTENSION_TAGS = 0x00008000;

export const UF2_BLOCK_SIZE = 512;
export const UF2_DATA_SIZE = 476;

// Family IDs relevant for this tool (from uf2families.json), preferred first.
export const UF2_FAMILY_LIST = [
	{ id: 0xADA52840, name: 'nRF52840' },
	{ id: 0x621E937A, name: 'nRF52833' },
	{ id: 0x1B57745F, name: 'nRF52 (nRF52832)' },
];

export const UF2_FAMILIES = Object.fromEntries(UF2_FAMILY_LIST.map((f) => [f.id, f.name]));

export function isUf2(bytes) {
	return bytes.length >= UF2_BLOCK_SIZE
		&& readU32(bytes, 0) === UF2_MAGIC_START0
		&& readU32(bytes, 4) === UF2_MAGIC_START1;
}

export function buildUf2(segments, familyId, payloadSize = 256) {
	const pages = new Map();
	for (const segment of segments) {
		for (let i = 0; i < segment.data.length; i++) {
			const address = segment.address + i;
			const pageAddress = address - (address % payloadSize);
			let page = pages.get(pageAddress);
			if (!page) {
				page = new Uint8Array(payloadSize).fill(0xFF);
				pages.set(pageAddress, page);
			}
			page[address - pageAddress] = segment.data[i];
		}
	}
	const addresses = [...pages.keys()].sort((a, b) => a - b);
	const out = new Uint8Array(addresses.length * UF2_BLOCK_SIZE);
	addresses.forEach((address, blockNo) => {
		const o = blockNo * UF2_BLOCK_SIZE;
		writeU32(out, o, UF2_MAGIC_START0);
		writeU32(out, o + 4, UF2_MAGIC_START1);
		writeU32(out, o + 8, UF2_FLAG_FAMILY_ID);
		writeU32(out, o + 12, address);
		writeU32(out, o + 16, payloadSize);
		writeU32(out, o + 20, blockNo);
		writeU32(out, o + 24, addresses.length);
		writeU32(out, o + 28, familyId);
		out.set(pages.get(address), o + 32);
		writeU32(out, o + 508, UF2_MAGIC_END);
	});
	return out;
}

export function parseUf2(bytes) {
	const warnings = [];
	if (bytes.length % UF2_BLOCK_SIZE !== 0) {
		warnings.push(`File size ${bytes.length} is not a multiple of ${UF2_BLOCK_SIZE}`);
	}
	const blockCount = Math.floor(bytes.length / UF2_BLOCK_SIZE);
	const families = new Map();
	const chunks = [];
	let skipped = 0;
	let declaredTotal = null;
	for (let n = 0; n < blockCount; n++) {
		const o = n * UF2_BLOCK_SIZE;
		if (readU32(bytes, o) !== UF2_MAGIC_START0 || readU32(bytes, o + 4) !== UF2_MAGIC_START1
			|| readU32(bytes, o + 508) !== UF2_MAGIC_END) {
			warnings.push(`Block ${n}: bad magic, ignored`);
			skipped++;
			continue;
		}
		const flags = readU32(bytes, o + 8);
		const address = readU32(bytes, o + 12);
		const size = readU32(bytes, o + 16);
		const total = readU32(bytes, o + 24);
		declaredTotal ??= total;
		if (flags & UF2_FLAG_NOT_MAIN_FLASH) {
			skipped++;
			continue;
		}
		if (size > UF2_DATA_SIZE) {
			warnings.push(`Block ${n}: payload size ${size} too large, ignored`);
			skipped++;
			continue;
		}
		if (flags & UF2_FLAG_FAMILY_ID) {
			const family = readU32(bytes, o + 28);
			families.set(family, (families.get(family) ?? 0) + 1);
		}
		chunks.push({ address, data: bytes.slice(o + 32, o + 32 + size) });
	}
	if (declaredTotal !== null && declaredTotal !== blockCount) {
		warnings.push(`Header declares ${declaredTotal} blocks, file contains ${blockCount}`);
	}
	let segments = [];
	try {
		segments = mergeSegments(chunks);
	} catch (error) {
		warnings.push(error.message);
	}
	return { blockCount, skipped, families, segments, warnings };
}
