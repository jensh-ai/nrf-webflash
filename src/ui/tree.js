// Tree view of the device profile: every node shows what is known about one
// aspect of the device and offers the actions that reveal more about it or
// its children. Actions are delegated to the existing buttons via ctx.run().

import { el } from './dom.js';
import { FACT_LABELS } from '../probe/profile.js';
import { factValue } from './render.js';

function factsFor(profile, keys) {
	const all = profile.entries();
	return all.filter((f) => keys.some((k) => (k.endsWith('.') ? f.key.startsWith(k) : f.key === k)));
}

function factList(facts) {
	return el('dl', { class: 'tree-facts' }, facts.flatMap((f) => [
		el('dt', {}, FACT_LABELS[f.key] ?? f.key),
		el('dd', { title: `Source: ${f.source ?? 'unknown'}` },
			el('span', { class: 'value' }, factValue(f)),
			el('span', { class: `badge ${f.confidence}` }, f.confidence),
		),
	]));
}

function button(ctx, spec) {
	if (spec.hidden) {
		return null;
	}
	return el('button', {
		type: 'button',
		class: spec.secondary ? 'secondary small' : 'small',
		disabled: spec.disabled,
		title: spec.title ?? null,
		onclick: () => ctx.run(spec.target),
	}, spec.label);
}

function renderNode(ctx, node, depth = 0) {
	if (node.hidden) {
		return null;
	}
	const facts = node.facts ?? [];
	const children = (node.children ?? []).map((c) => renderNode(ctx, c, depth + 1)).filter(Boolean);
	let status = node.status;
	if (!status) {
		status = facts.length ? `${facts.length} fact${facts.length === 1 ? '' : 's'}` : 'not yet explored';
	}
	const open = ctx.open.has(node.id) || (!ctx.closed.has(node.id) && (node.defaultOpen ?? (facts.length > 0 || depth <= 1)));
	const details = el('details', { class: `tree-node depth-${depth}`, open },
		el('summary', {},
			el('span', { class: 'tree-title' }, node.title),
			el('span', { class: `tree-status ${(node.statusKnown ?? facts.length > 0) ? 'known' : 'unknown'}` }, status),
		),
		el('div', { class: 'tree-body' },
			facts.length ? factList(facts) : (node.hint ? el('p', { class: 'hint' }, node.hint) : null),
			node.controls ?? null,
			node.buttons?.length ? el('div', { class: 'buttons' }, node.buttons.map((b) => button(ctx, b))) : null,
			children,
		),
	);
	details.addEventListener('toggle', () => ctx.onToggle(node.id, details.open));
	return details;
}

export function buildTree(profile, ctx) {
	const s = ctx.status;
	const identityFromSerial = /Web Serial/.test(profile.entries().find((f) => f.key === 'usb.vid')?.source ?? '');
	const identityKeys = ['usb.vid', 'usb.pid', 'usb.vendor', 'usb.knownDevice'];
	const answered = (key) => /^Answers/.test(profile.get(key) ?? '');

	const baud = el('label', { class: 'inline' }, 'Baud rate ',
		el('select', { onchange: (e) => ctx.setBaud(e.target.value) },
			['9600', '115200', '1000000'].map((b) => el('option', { selected: b === ctx.baud }, b))));
	const legacyToggle = el('label', { class: 'inline', title: 'Sends an empty HCI packet; unverified on real legacy bootloaders' },
		el('input', { type: 'checkbox', checked: ctx.legacyProbe, onchange: (e) => ctx.setLegacyProbe(e.target.checked) }),
		' include legacy HCI probe');

	return {
		id: 'root',
		title: 'Bootloader',
		facts: factsFor(profile, ['bootloader.family', 'device.mode', 'bootloader.protocols', 'bootloader.appStart', 'bootloader.reason']),
		defaultOpen: true,
		statusKnown: Boolean(profile.get('bootloader.family')) && profile.get('bootloader.family') !== 'unknown',
		status: profile.get('bootloader.family') && profile.get('bootloader.family') !== 'unknown' ? profile.get('bootloader.family') : 'not identified yet',
		children: [
			{
				id: 'flash',
				title: ctx.firmwareName ? `Flash ${ctx.firmwareName}` : 'Flash',
				status: ctx.firmwareName ? ctx.flashStatus : 'load a firmware file in the Firmware card',
				statusKnown: false,
				hidden: !ctx.firmwareName,
				controls: ctx.flashPanel?.() ?? null,
				facts: [],
				defaultOpen: true,
			},
			{
				id: 'serial',
				title: s.stream ? `Serial link: ${s.stream}` : 'Serial link',
				facts: factsFor(profile, ['serial.', ...(identityFromSerial ? identityKeys : [])]),
				hint: s.webSerial ? 'Select the device\'s serial port. Web Serial reports its USB vendor and product ID.' : 'Web Serial is not available in this browser.',
				controls: s.stream ? el('div', { class: 'buttons' }, baud) : null,
				buttons: [
					{ label: s.stream ? 'Select another port' : 'Select serial port', target: 'btn-serial', disabled: !s.webSerial, secondary: Boolean(s.stream) },
					{ label: 'Listen 2 s', target: 'btn-listen', hidden: !s.stream, title: 'Read unsolicited output: applications often print, bootloaders stay silent' },
					{ label: 'Enter bootloader (1200 bps touch)', target: 'btn-touch', hidden: !s.webSerialStream },
				],
				children: [
					{
						id: 'probe',
						title: 'Bootloader protocol (active probe)',
						facts: factsFor(profile, ['probe.']),
						hint: s.stream
							? 'Sends harmless requests: Secure DFU PING, then SMP echo, optionally a legacy HCI packet.'
							: 'Needs a serial link.',
						controls: s.stream ? el('div', { class: 'buttons' }, legacyToggle) : null,
						buttons: [{ label: 'Probe bootloader', target: 'btn-probe', disabled: !s.stream, title: s.stream ? null : 'Select a serial port first' }],
						children: [
							{
								id: 'dfu',
								title: 'Nordic Secure DFU bootloader',
								facts: factsFor(profile, ['dfu.']),
								hidden: !answered('probe.secureDfu') && !profile.has('dfu.hardware'),
							},
							{
								id: 'smp',
								title: 'SMP server (MCUboot / mcumgr)',
								facts: factsFor(profile, ['smp.']),
								hidden: !answered('probe.smp') && !profile.has('smp.images'),
							},
						],
					},
				],
			},
			{
				id: 'usb',
				title: s.usb ? `USB device: ${s.usb}` : 'USB descriptors (WebUSB)',
				facts: factsFor(profile, ['usb.manufacturer', 'usb.product', 'usb.serial', 'usb.deviceVersion', 'usb.usbVersion', 'usb.interfaces', ...(identityFromSerial ? [] : identityKeys)]),
				hint: s.webUsb ? 'Reads product strings and interface classes (serial, mass storage, DFU) without opening the device.' : 'WebUSB is not available in this browser.',
				buttons: [
					{ label: s.usb ? 'Select another USB device' : 'Select USB device', target: 'btn-usb', disabled: !s.webUsb, secondary: Boolean(s.usb) },
					{ label: 'Use as serial link (WebUSB CDC)', target: 'btn-usb-stream', hidden: !s.usbCdc, secondary: true },
				],
			},
			{
				id: 'ble',
				title: s.ble ? `Bluetooth: ${s.ble}` : 'Bluetooth',
				facts: factsFor(profile, ['ble.name', 'ble.services', 'ble.deviceInfo', 'ble.events']),
				hint: s.webBluetooth ? 'Connect to read the GATT services; they reveal bootloader or application and the DFU flavour.' : 'Web Bluetooth is not available in this browser.',
				buttons: [
					{ label: s.ble ? 'Connect another device' : 'Connect Bluetooth', target: 'btn-ble', disabled: !s.webBluetooth, secondary: Boolean(s.ble) },
					{ label: 'Rescan services', target: 'btn-ble-scan', hidden: !s.ble, secondary: true },
					{ label: 'Disconnect', target: 'btn-ble-disconnect', hidden: !s.ble, secondary: true },
				],
				children: [
					{
						id: 'ble-secure',
						title: 'Secure DFU service (0xFE59)',
						facts: factsFor(profile, ['ble.secureDfu']),
						hidden: !profile.has('ble.secureDfu'),
						buttons: [{ label: 'Enter bootloader (buttonless)', target: 'btn-buttonless', hidden: !s.bleFound.buttonless }],
					},
					{
						id: 'ble-legacy',
						title: 'Legacy DFU service',
						facts: factsFor(profile, ['ble.legacyDfu']),
						hidden: !profile.has('ble.legacyDfu'),
						buttons: [{ label: 'Enter bootloader (legacy)', target: 'btn-legacy-enter', hidden: s.bleFound.legacyVersion !== 1 }],
					},
					{
						id: 'ble-smp',
						title: 'SMP service',
						facts: factsFor(profile, ['ble.smp']),
						hidden: !profile.has('ble.smp'),
					},
				],
			},
			{
				id: 'uf2',
				title: 'UF2 bootloader drive',
				facts: factsFor(profile, ['uf2.']),
				hint: s.fileSystemAccess ? 'If the board shows up as a drive, select it to read INFO_UF2.TXT (bootloader version, board, SoftDevice).' : 'File System Access is not available in this browser.',
				buttons: [{ label: 'Inspect UF2 drive', target: 'btn-drive', disabled: !s.fileSystemAccess }],
			},
			{
				id: 'browser',
				title: 'Browser capabilities',
				facts: factsFor(profile, ['browser.']),
				defaultOpen: false,
			},
		],
	};
}

export function renderTree(container, profile, ctx) {
	container.replaceChildren(renderNode(ctx, buildTree(profile, ctx)));
}
