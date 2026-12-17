// Test image builders.

import { webcrypto } from 'node:crypto';
import { sampleImage } from '../helpers.js';

globalThis.crypto ??= webcrypto;

export async function mcubootImage(size = 3000) {
	const body = sampleImage(size);
	const header = new Uint8Array(32);
	const dv = new DataView(header.buffer);
	dv.setUint32(0, 0x96F3B83D, true);
	dv.setUint32(4, 0, true);
	dv.setUint16(8, 32, true);
	dv.setUint16(10, 0, true);
	dv.setUint32(12, size, true);
	dv.setUint32(16, 0, true);
	header[20] = 1;
	header[21] = 2;
	dv.setUint16(22, 3, true);
	dv.setUint32(24, 4, true);
	const hashed = new Uint8Array(32 + size);
	hashed.set(header);
	hashed.set(body, 32);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', hashed));
	const tlv = new Uint8Array(4 + 4 + 32);
	const tv = new DataView(tlv.buffer);
	tv.setUint16(0, 0x6907, true);
	tv.setUint16(2, tlv.length, true);
	tlv[4] = 0x10;
	tv.setUint16(6, 32, true);
	tlv.set(digest, 8);
	const image = new Uint8Array(hashed.length + tlv.length);
	image.set(hashed);
	image.set(tlv, hashed.length);
	return { image, hash: digest };
}
