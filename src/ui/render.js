// Rendering of the device profile and the firmware analysis.

import { el } from './dom.js';
import { FACT_GROUPS, FACT_LABELS } from '../probe/profile.js';
import { formatSize, hex, toHexString } from '../util/bytes.js';

function factValue(fact) {
	if (fact.label) {
		return fact.label;
	}
	return String(fact.value);
}

export function renderProfile(container, profile) {
	container.replaceChildren();
	const facts = profile.entries();
	const used = new Set();
	const groups = new Map();
	for (const group of FACT_GROUPS) {
		const members = facts.filter((f) => f.key.startsWith(group.prefix));
		if (!members.length) {
			continue;
		}
		members.forEach((f) => used.add(f.key));
		groups.set(group.title, [...(groups.get(group.title) ?? []), ...members]);
	}
	const rest = facts.filter((f) => !used.has(f.key));
	if (rest.length) {
		groups.set('Other', rest);
	}
	for (const [title, members] of groups) {
		container.append(el('h3', {}, title));
		container.append(el('table', { class: 'facts' },
			el('colgroup', {}, el('col', { class: 'c-label' }), el('col', {}), el('col', { class: 'c-conf' }), el('col', { class: 'c-source' })),
			members.map((f) => el('tr', {},
				el('th', {}, FACT_LABELS[f.key] ?? f.key),
				el('td', { class: 'value' }, factValue(f)),
				el('td', {}, el('span', { class: `badge ${f.confidence}` }, f.confidence)),
				el('td', { class: 'src' }, f.source ?? ''),
			))));
	}
}

export { factValue };

function initPacketRows(ip) {
	const rows = [];
	const add = (k, v) => rows.push(el('tr', {}, el('th', {}, k), el('td', { class: 'value' }, v)));
	if (ip.format === 'legacy') {
		add('Format', 'legacy (fixed struct)');
		add('Device type', hex(ip.deviceType, 4));
		add('Device revision', hex(ip.deviceRevision, 4));
		add('Application version', hex(ip.appVersion, 8));
		add('SoftDevice requirement', ip.softdeviceReq.map((v) => hex(v, 4)).join(', ') || 'none');
		if (ip.crc16 !== null) {
			add('Firmware CRC16', hex(ip.crc16, 4));
		}
		if (ip.extPacketId !== null) {
			add('Extended packet ID', ip.extPacketId);
			add('Firmware length', ip.firmwareLength);
		}
		if (ip.sha256) {
			add('SHA-256', toHexString(ip.sha256));
		}
		if (ip.signature) {
			add('Signature', 'ECDSA P-256 (64 bytes)');
		}
		return rows;
	}
	const init = ip.init;
	add('Format', `secure (protobuf)${ip.signed ? `, signed: ${ip.signatureType}` : ', unsigned'}`);
	add('Firmware type', init.type ?? '—');
	add('hw_version', init.hwVersion ?? '—');
	add('fw_version', init.fwVersion ?? '—');
	add('SoftDevice requirement', init.sdReq.map((v) => hex(v, 4)).join(', ') || 'none');
	if (init.appSize !== null) {
		add('app_size', init.appSize);
	}
	if (init.sdSize !== null) {
		add('sd_size', init.sdSize);
	}
	if (init.blSize !== null) {
		add('bl_size', init.blSize);
	}
	add('Hash', init.hashType ? `${init.hashType}${init.hash ? ': ' + toHexString(init.hash) : ''}` : '—');
	if (init.bootValidation.length) {
		add('Boot validation', init.bootValidation.map((b) => b.type).join(', '));
	}
	if (init.isDebug) {
		add('Debug', 'yes (version checks disabled)');
	}
	return rows;
}

const KIND_LABELS = {
	'dfu-legacy': 'DFU package, legacy init packet (adafruit-nrfutil / nRF5 SDK ≤ 11)',
	'dfu-secure': 'DFU package, secure init packet (nrfutil / nRF5 SDK ≥ 12)',
	'dfu-mixed': 'DFU package with mixed init packets',
	'zip-unknown': 'ZIP archive, not recognised as DFU package',
	uf2: 'UF2 image',
	hex: 'Intel HEX image',
	bin: 'Raw binary',
	'init-packet': 'Init packet only',
	mcuboot: 'MCUboot image (for SMP / MCUboot)',
	unknown: 'Unknown',
};

export function renderAnalysis(container, analysis, notes, actions) {
	container.replaceChildren();
	if (!analysis) {
		return;
	}
	container.append(el('table', {},
		el('tr', {}, el('th', {}, 'File'), el('td', { class: 'value' }, `${analysis.name} (${formatSize(analysis.size)})`)),
		el('tr', {}, el('th', {}, 'Type'), el('td', {}, KIND_LABELS[analysis.kind] ?? analysis.kind)),
		analysis.dfuVersion !== undefined && analysis.dfuVersion !== null
			? el('tr', {}, el('th', {}, 'dfu_version'), el('td', { class: 'value' }, analysis.dfuVersion))
			: null,
	));

	for (const image of analysis.images) {
		container.append(el('h3', {}, `Image: ${image.role}${image.bin ? ` (${formatSize(image.bin.length)})` : ''}`));
		if (image.initPacket) {
			container.append(el('table', {}, initPacketRows(image.initPacket)));
		}
		if (image.checks.length) {
			container.append(el('ul', { class: 'notes' }, image.checks.map((c) => el('li', { class: c.ok ? 'ok' : 'error' }, `${c.ok ? '✓' : '✗'} ${c.text}`))));
		}
	}

	if (analysis.mcuboot) {
		const m = analysis.mcuboot;
		container.append(el('h3', {}, 'MCUboot image'));
		container.append(el('table', {},
			el('tr', {}, el('th', {}, 'Version'), el('td', { class: 'value' }, m.header.version)),
			el('tr', {}, el('th', {}, 'Header / image size'), el('td', { class: 'value' }, `${m.header.headerSize} / ${m.header.imageSize}`)),
			el('tr', {}, el('th', {}, 'Load address'), el('td', { class: 'value' }, hex(m.header.loadAddress, 8))),
			el('tr', {}, el('th', {}, 'Flags'), el('td', { class: 'value' }, hex(m.header.flags, 8))),
			el('tr', {}, el('th', {}, 'TLVs'), el('td', { class: 'value' }, m.tlvs.map((t) => t.name).join(', ') || 'none')),
			m.hash ? el('tr', {}, el('th', {}, m.hashType), el('td', { class: 'value' }, toHexString(m.hash))) : null,
		));
		if (analysis.mcubootChecks?.length) {
			container.append(el('ul', { class: 'notes' }, analysis.mcubootChecks.map((c) => el('li', { class: c.ok ? 'ok' : 'error' }, `${c.ok ? '✓' : '✗'} ${c.text}`))));
		}
	}

	if (analysis.segments.length && analysis.kind !== 'mcuboot') {
		container.append(el('h3', {}, 'Memory segments'));
		container.append(el('table', {}, analysis.segments.map((s) => el('tr', {},
			el('th', { class: 'value' }, s.address === null ? 'unknown address' : `${hex(s.address, 8)} – ${hex(s.address + s.data.length - 1, 8)}`),
			el('td', {}, formatSize(s.data.length)),
		))));
	}

	if (analysis.uf2) {
		container.append(el('p', { class: 'muted' },
			`${analysis.uf2.blockCount} blocks; families: ${analysis.uf2.families.map((f) => `${f.name} (${hex(f.id, 8)})`).join(', ') || 'none declared'}`));
	}

	const messages = [
		...analysis.errors.map((t) => ({ level: 'error', text: t })),
		...analysis.warnings.map((t) => ({ level: 'warn', text: t })),
		...notes,
	];
	if (messages.length) {
		container.append(el('h3', {}, 'Assessment'));
		container.append(el('ul', { class: 'notes' }, messages.map((m) => el('li', { class: m.level }, m.text))));
	}

	if (actions) {
		container.append(actions);
	}
}
