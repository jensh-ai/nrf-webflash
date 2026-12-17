// GATT UUIDs of the supported DFU services (lower case, as Web Bluetooth reports them).

export const SECURE_DFU_SERVICE = '0000fe59-0000-1000-8000-00805f9b34fb';
export const SECURE_DFU_CONTROL = '8ec90001-f315-4f60-9fb8-838830daea50';
export const SECURE_DFU_PACKET = '8ec90002-f315-4f60-9fb8-838830daea50';
export const BUTTONLESS_UNBONDED = '8ec90003-f315-4f60-9fb8-838830daea50';
export const BUTTONLESS_BONDED = '8ec90004-f315-4f60-9fb8-838830daea50';

export const LEGACY_DFU_SERVICE = '00001530-1212-efde-1523-785feabcd123';
export const LEGACY_DFU_CONTROL = '00001531-1212-efde-1523-785feabcd123';
export const LEGACY_DFU_PACKET = '00001532-1212-efde-1523-785feabcd123';
export const LEGACY_DFU_VERSION = '00001534-1212-efde-1523-785feabcd123';

export const SMP_SERVICE = '8d53dc1d-1db7-4cd3-868b-8a527460aa84';
export const SMP_CHARACTERISTIC = 'da2e7828-fbce-4e01-ae9e-261174997c48';

export const DEVICE_INFO_SERVICE = '0000180a-0000-1000-8000-00805f9b34fb';

export const KNOWN_SERVICES = {
	[SECURE_DFU_SERVICE]: 'Nordic Secure DFU (0xFE59)',
	[LEGACY_DFU_SERVICE]: 'Legacy Nordic DFU',
	[SMP_SERVICE]: 'SMP (mcumgr)',
	[DEVICE_INFO_SERVICE]: 'Device Information',
};

export const KNOWN_CHARACTERISTICS = {
	[SECURE_DFU_CONTROL]: 'Secure DFU control point',
	[SECURE_DFU_PACKET]: 'Secure DFU packet',
	[BUTTONLESS_UNBONDED]: 'Buttonless DFU (unbonded)',
	[BUTTONLESS_BONDED]: 'Buttonless DFU (bonded)',
	[LEGACY_DFU_CONTROL]: 'Legacy DFU control point',
	[LEGACY_DFU_PACKET]: 'Legacy DFU packet',
	[LEGACY_DFU_VERSION]: 'Legacy DFU version',
	[SMP_CHARACTERISTIC]: 'SMP',
};
