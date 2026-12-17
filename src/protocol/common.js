// Shared helpers for protocol implementations.

export class ProtocolError extends Error {
	constructor(message, details = {}) {
		super(message);
		this.name = 'ProtocolError';
		Object.assign(this, details);
	}
}

export class TimeoutError extends ProtocolError {
	constructor(message, details = {}) {
		super(message, details);
		this.name = 'TimeoutError';
	}
}

export function checkAbort(signal) {
	if (signal?.aborted) {
		throw new DOMException('Aborted by user', 'AbortError');
	}
}

export function u32le(value) {
	return [value & 0xFF, (value >>> 8) & 0xFF, (value >>> 16) & 0xFF, (value >>> 24) & 0xFF];
}

export function u16le(value) {
	return [value & 0xFF, (value >> 8) & 0xFF];
}

// Progress reporter: onProgress({ phase, done, total }).
export function progress(onProgress, phase, done, total) {
	onProgress?.({ phase, done, total });
}

// Default no-op logger shape used by protocol classes.
export const silentLog = { info() {}, ok() {}, warn() {}, error() {} };
