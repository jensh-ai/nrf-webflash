// MCUboot image header and TLV parsing (images produced by imgtool / west sign).
//
// Header (32 bytes, little-endian):
//   0  u32 magic 0x96F3B83D
//   4  u32 load address
//   8  u16 header size
//   10 u16 protected TLV size
//   12 u32 image size (without header and TLVs)
//   16 u32 flags
//   20 u8 major, u8 minor, u16 revision, u32 build number
// TLV area after header + image: u16 magic (0x6907 unprotected, 0x6908
// protected), u16 total length, then entries: u8 type, u8 pad, u16 length, data.

import { readU16, readU32 } from '../util/bytes.js';

export const MCUBOOT_MAGIC = 0x96F3B83D;
export const TLV_INFO_MAGIC = 0x6907;
export const TLV_PROT_INFO_MAGIC = 0x6908;

export const TLV_TYPES = {
	0x01: 'KEYHASH',
	0x02: 'PUBKEY',
	0x10: 'SHA256',
	0x11: 'SHA384',
	0x12: 'SHA512',
	0x20: 'RSA2048_PSS',
	0x22: 'ECDSA_SIG',
	0x23: 'RSA3072_PSS',
	0x24: 'ED25519',
	0x30: 'ENC_RSA2048',
	0x31: 'ENC_KW',
	0x32: 'ENC_EC256',
	0x40: 'DEPENDENCY',
	0x50: 'SEC_CNT',
};

export function isMcubootImage(bytes) {
	return bytes.length >= 32 && readU32(bytes, 0) === MCUBOOT_MAGIC;
}

export function parseMcubootImage(bytes) {
	if (!isMcubootImage(bytes)) {
		throw new Error('Not an MCUboot image (magic mismatch)');
	}
	const header = {
		loadAddress: readU32(bytes, 4),
		headerSize: readU16(bytes, 8),
		protectedTlvSize: readU16(bytes, 10),
		imageSize: readU32(bytes, 12),
		flags: readU32(bytes, 16),
		version: `${bytes[20]}.${bytes[21]}.${readU16(bytes, 22)}+${readU32(bytes, 24)}`,
	};
	const tlvs = [];
	const warnings = [];
	let o = header.headerSize + header.imageSize;
	while (o + 4 <= bytes.length) {
		const magic = readU16(bytes, o);
		if (magic !== TLV_INFO_MAGIC && magic !== TLV_PROT_INFO_MAGIC) {
			break;
		}
		const end = o + readU16(bytes, o + 2);
		if (end > bytes.length) {
			warnings.push('TLV area exceeds file');
			break;
		}
		o += 4;
		while (o + 4 <= end) {
			const type = bytes[o];
			const length = readU16(bytes, o + 2);
			tlvs.push({ type, name: TLV_TYPES[type] ?? `0x${type.toString(16)}`, protected: magic === TLV_PROT_INFO_MAGIC, data: bytes.slice(o + 4, o + 4 + length) });
			o += 4 + length;
		}
		o = end;
	}
	if (header.headerSize + header.imageSize > bytes.length) {
		warnings.push('Image size exceeds file');
	}
	const hashTlv = tlvs.find((t) => t.type === 0x10 || t.type === 0x11 || t.type === 0x12);
	return { header, tlvs, hash: hashTlv?.data ?? null, hashType: hashTlv?.name ?? null, warnings, size: bytes.length };
}
