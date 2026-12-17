// Builders for test fixtures: ZIP archives, protobuf messages, init packets.

import { crc32, crc16 } from '../src/util/crc.js';
import { concatBytes } from '../src/util/bytes.js';

async function deflateRaw(data) {
	const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

function u16(v) {
	return [v & 0xFF, (v >> 8) & 0xFF];
}

function u32(v) {
	return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
}

// files: [{ name, data, deflate }]
export async function buildZip(files) {
	const enc = new TextEncoder();
	const locals = [];
	const centrals = [];
	let offset = 0;
	for (const file of files) {
		const name = enc.encode(file.name);
		const stored = file.deflate ? await deflateRaw(file.data) : file.data;
		const method = file.deflate ? 8 : 0;
		const crc = crc32(file.data);
		const local = new Uint8Array([
			...u32(0x04034B50), ...u16(20), ...u16(0), ...u16(method), ...u16(0), ...u16(0),
			...u32(crc), ...u32(stored.length), ...u32(file.data.length), ...u16(name.length), ...u16(0),
		]);
		locals.push(local, name, stored);
		centrals.push(new Uint8Array([
			...u32(0x02014B50), ...u16(20), ...u16(20), ...u16(0), ...u16(method), ...u16(0), ...u16(0),
			...u32(crc), ...u32(stored.length), ...u32(file.data.length), ...u16(name.length), ...u16(0), ...u16(0),
			...u16(0), ...u16(0), ...u32(0), ...u32(offset),
		]), name);
		offset += local.length + name.length + stored.length;
	}
	const central = concatBytes(centrals);
	const eocd = new Uint8Array([
		...u32(0x06054B50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length),
		...u32(central.length), ...u32(offset), ...u16(0),
	]);
	return concatBytes([...locals, central, eocd]);
}

export function varint(v) {
	const out = [];
	while (v >= 0x80) {
		out.push((v % 128) | 0x80);
		v = Math.floor(v / 128);
	}
	out.push(v);
	return out;
}

export function pbVarint(field, v) {
	return [...varint(field * 8), ...varint(v)];
}

export function pbBytes(field, bytes) {
	return [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];
}

export function secureInitPacket({ appSize, hash, hwVersion = 52, sdReq = [0x00], fwVersion = 1 }) {
	const hashMsg = [...pbVarint(1, 3), ...pbBytes(2, hash)];
	const sdPacked = sdReq.flatMap((v) => varint(v));
	const init = [
		...pbVarint(1, fwVersion),
		...pbVarint(2, hwVersion),
		...pbBytes(3, sdPacked),
		...pbVarint(4, 0),
		...pbVarint(7, appSize),
		...pbBytes(8, hashMsg),
	];
	const command = [...pbVarint(1, 1), ...pbBytes(2, init)];
	return new Uint8Array(pbBytes(1, command));
}

export function legacyInitPacket(bin, { deviceType = 0x0052, deviceRevision = 0xFFFF, appVersion = 0xFFFFFFFF, sdReq = [0xFFFE] } = {}) {
	return new Uint8Array([
		...u16(deviceType), ...u16(deviceRevision), ...u32(appVersion),
		...u16(sdReq.length), ...sdReq.flatMap(u16), ...u16(crc16(bin)),
	]);
}

export function sampleImage(size = 1000) {
	const data = new Uint8Array(size);
	for (let i = 0; i < size; i++) {
		data[i] = (i * 7 + 3) & 0xFF;
	}
	return data;
}
