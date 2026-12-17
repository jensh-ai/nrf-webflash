// CRC routines used by the Nordic DFU protocols and the ZIP container.

// CRC-16 as implemented by crc16_compute() in the nRF5 SDK
// (equivalent to CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF).
export function crc16(data, init = 0xFFFF) {
	let crc = init;
	for (const byte of data) {
		crc = ((crc >> 8) & 0xFF) | ((crc << 8) & 0xFFFF);
		crc ^= byte;
		crc ^= (crc & 0xFF) >> 4;
		crc ^= (crc << 12) & 0xFFFF;
		crc ^= ((crc & 0xFF) << 5) & 0xFFFF;
	}
	return crc & 0xFFFF;
}

let crc32Table = null;

function buildCrc32Table() {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
}

// Standard CRC-32 (IEEE 802.3), as used by ZIP and by Nordic Secure DFU.
// Pass a previous result as `init` to continue a running CRC.
export function crc32(data, init = 0) {
	crc32Table ??= buildCrc32Table();
	let crc = (init ^ 0xFFFFFFFF) >>> 0;
	for (const byte of data) {
		crc = crc32Table[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
	}
	return (crc ^ 0xFFFFFFFF) >>> 0;
}

// CRC-16/XMODEM (poly 0x1021, init 0x0000), used by the SMP serial transport.
export function crc16Xmodem(data, init = 0) {
	let crc = init;
	for (const byte of data) {
		crc ^= byte << 8;
		for (let i = 0; i < 8; i++) {
			crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
		}
	}
	return crc;
}
