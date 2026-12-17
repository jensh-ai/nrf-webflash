# Transports

A transport moves bytes or GATT writes; it knows nothing about DFU protocols.

| Module | API | Stage | Notes |
|---|---|---|---|
| `serial.js` | Web Serial | 1 (identification, listen, 1200 bps touch), 2 (DFU) | Background reader, `readUntil()` always returns on timeout with the partial data |
| `webusb.js` | WebUSB | 1 (descriptors), 2 (bulk transfers) | On Linux the kernel `cdc_acm` driver owns CDC interfaces; data transfer over WebUSB needs the interface to be released |
| `ble.js` | Web Bluetooth | 3 | All service UUIDs must be listed in `optionalServices` at `requestDevice()` |

Framing (SLIP, HCI, SMP serial encoding) lives above this layer, protocol logic above that.
