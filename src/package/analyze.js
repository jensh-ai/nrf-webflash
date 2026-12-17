// Classify an uploaded firmware file and collect everything we can learn from it.
// Never throws for bad input: problems end up in `errors` / `warnings`.

import { hex, toHexString } from '../util/bytes.js';
import { crc16 } from '../util/crc.js';
import { isZip, readZip } from './zip.js';
import { looksLikeIntelHex, parseIntelHex } from './intelhex.js';
import { isUf2, parseUf2, UF2_FAMILIES } from './uf2.js';
import { parseInitPacket } from './initpacket.js';
import { isMcubootImage, parseMcubootImage } from './mcuboot.js';

const IMAGE_KEYS = ['softdevice_bootloader', 'softdevice', 'bootloader', 'application'];

async function sha256(bytes) {
	if (!globalThis.crypto?.subtle) {
		return null;
	}
	return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

function equalBytes(a, b) {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function checkImage(image, result) {
	const ip = image.initPacket;
	if (!ip || !image.bin) {
		return;
	}
	const checks = image.checks;
	if (ip.format === 'legacy') {
		if (ip.crc16 !== null) {
			const actual = crc16(image.bin);
			checks.push({ ok: actual === ip.crc16, text: `CRC16 ${hex(ip.crc16, 4)} (computed ${hex(actual, 4)})` });
		}
		if (ip.firmwareLength !== null) {
			checks.push({ ok: ip.firmwareLength === image.bin.length, text: `Firmware length ${ip.firmwareLength} (image ${image.bin.length})` });
		}
		if (ip.sha256) {
			const digest = await sha256(image.bin);
			if (digest) {
				const ok = equalBytes(digest, ip.sha256) || equalBytes(digest.slice().reverse(), ip.sha256);
				checks.push({ ok, text: 'SHA-256 of image' });
			}
		}
		if (ip.trailing) {
			result.warnings.push(`${image.role}: ${ip.trailing} unexplained trailing bytes in init packet`);
		}
		return;
	}
	const init = ip.init;
	const declared = { application: init.appSize, softdevice: init.sdSize, bootloader: init.blSize };
	if (image.role === 'softdevice_bootloader') {
		const sum = (init.sdSize ?? 0) + (init.blSize ?? 0);
		checks.push({ ok: sum === image.bin.length, text: `SD + BL size ${sum} (image ${image.bin.length})` });
	} else if (declared[image.role] !== undefined && declared[image.role] !== null) {
		checks.push({ ok: declared[image.role] === image.bin.length, text: `Declared size ${declared[image.role]} (image ${image.bin.length})` });
	}
	if (init.hashType === 'sha256' && init.hash) {
		const digest = await sha256(image.bin);
		if (digest) {
			// nrfutil stores the digest byte-reversed (little-endian), accept both.
			const ok = equalBytes(digest.slice().reverse(), init.hash) || equalBytes(digest, init.hash);
			checks.push({ ok, text: 'SHA-256 of image' });
		}
	}
	if (init.unknownFields.length) {
		result.warnings.push(`${image.role}: unknown init packet fields ${init.unknownFields.join(', ')}`);
	}
}

async function analyzeZip(bytes, result) {
	const zip = readZip(bytes);
	result.files = zip.entries.map((e) => ({ name: e.name, size: e.size }));
	if (!zip.entries.some((e) => e.name === 'manifest.json')) {
		result.errors.push('ZIP has no manifest.json, not an nrfutil DFU package');
		result.kind = 'zip-unknown';
		return;
	}
	let manifest;
	try {
		manifest = JSON.parse(new TextDecoder().decode(await zip.read('manifest.json')));
	} catch (error) {
		result.errors.push(`manifest.json unreadable: ${error.message}`);
		result.kind = 'zip-unknown';
		return;
	}
	result.manifest = manifest;
	const m = manifest.manifest ?? {};
	result.dfuVersion = m.dfu_version ?? null;
	for (const key of IMAGE_KEYS) {
		if (!m[key]) {
			continue;
		}
		const image = { role: key, binFile: m[key].bin_file, datFile: m[key].dat_file, bin: null, dat: null, initPacket: null, checks: [] };
		try {
			image.bin = await zip.read(image.binFile);
		} catch (error) {
			result.errors.push(`${key}: ${error.message}`);
		}
		if (image.datFile) {
			try {
				image.dat = await zip.read(image.datFile);
				image.initPacket = parseInitPacket(image.dat);
			} catch (error) {
				result.errors.push(`${key}: ${error.message}`);
			}
		}
		await checkImage(image, result);
		result.images.push(image);
	}
	for (const key of Object.keys(m)) {
		if (!IMAGE_KEYS.includes(key) && key !== 'dfu_version') {
			result.warnings.push(`Unknown manifest entry "${key}"`);
		}
	}
	const formats = new Set(result.images.map((i) => i.initPacket?.format).filter(Boolean));
	if (formats.size === 1) {
		result.kind = formats.has('legacy') ? 'dfu-legacy' : 'dfu-secure';
	} else if (formats.size > 1) {
		result.kind = 'dfu-mixed';
		result.errors.push('Package mixes legacy and secure init packets');
	} else {
		result.kind = 'zip-unknown';
		result.errors.push('No image with a readable init packet');
	}
	if (result.kind === 'dfu-legacy' && result.dfuVersion === null) {
		result.warnings.push('Legacy init packet but no dfu_version in manifest');
	}
}

async function analyzeMcuboot(bytes, result) {
	result.kind = 'mcuboot';
	result.mcuboot = parseMcubootImage(bytes);
	result.mcubootImage = bytes;
	result.warnings.push(...result.mcuboot.warnings);
	const m = result.mcuboot;
	if (m.hashType === 'SHA256') {
		const digest = await sha256(bytes.subarray(0, m.header.headerSize + m.header.imageSize + m.header.protectedTlvSize));
		if (digest) {
			result.mcubootChecks = [{ ok: equalBytes(digest, m.hash), text: 'SHA-256 TLV matches header + image' }];
		}
	}
}

export async function analyzeFirmware(name, bytes) {
	const result = {
		name,
		size: bytes.length,
		kind: 'unknown',
		images: [],
		segments: [],
		uf2: null,
		warnings: [],
		errors: [],
	};
	try {
		if (isZip(bytes)) {
			await analyzeZip(bytes, result);
		} else if (isUf2(bytes)) {
			result.kind = 'uf2';
			const uf2 = parseUf2(bytes);
			result.uf2 = {
				blockCount: uf2.blockCount,
				skipped: uf2.skipped,
				families: [...uf2.families].map(([id, count]) => ({ id, name: UF2_FAMILIES[id] ?? 'unknown', count })),
			};
			result.segments = uf2.segments;
			result.warnings.push(...uf2.warnings);
		} else if (looksLikeIntelHex(bytes)) {
			result.kind = 'hex';
			const parsed = parseIntelHex(new TextDecoder().decode(bytes));
			result.segments = parsed.segments;
			result.startAddress = parsed.startAddress;
			if (!parsed.sawEof) {
				result.warnings.push('No end-of-file record');
			}
			if (parsed.segments.length === 1 && isMcubootImage(parsed.segments[0].data)) {
				await analyzeMcuboot(parsed.segments[0].data, result);
			}
		} else if (isMcubootImage(bytes)) {
			result.segments = [{ address: null, data: bytes }];
			await analyzeMcuboot(bytes, result);
		} else if (/\.dat$/i.test(name)) {
			result.kind = 'init-packet';
			result.images.push({ role: 'init packet only', initPacket: parseInitPacket(bytes), checks: [] });
		} else {
			result.kind = 'bin';
			result.segments = [{ address: null, data: bytes }];
			result.warnings.push('Raw binary: load address is unknown and must be supplied');
		}
	} catch (error) {
		result.errors.push(error.message);
	}
	return result;
}

// Plain-object summary for reports (no large byte arrays).
export function summarizeAnalysis(a) {
	return {
		name: a.name,
		size: a.size,
		kind: a.kind,
		dfuVersion: a.dfuVersion,
		images: a.images.map((i) => ({
			role: i.role,
			binSize: i.bin?.length ?? null,
			initPacket: i.initPacket ? JSON.parse(JSON.stringify(i.initPacket, (k, v) => (v instanceof Uint8Array ? toHexString(v) : v))) : null,
			checks: i.checks,
		})),
		segments: a.segments.map((s) => ({ address: s.address, size: s.data.length })),
		mcuboot: a.mcuboot ? { header: a.mcuboot.header, hashType: a.mcuboot.hashType, hash: a.mcuboot.hash ? toHexString(a.mcuboot.hash) : null, tlvs: a.mcuboot.tlvs.map((t) => t.name) } : undefined,
		uf2: a.uf2,
		warnings: a.warnings,
		errors: a.errors,
	};
}
