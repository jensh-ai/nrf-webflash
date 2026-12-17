# Transports

A transport moves bytes or GATT writes; it knows nothing about DFU protocols.

| Module | API | Notes |
|---|---|---|
| `stream.js` | – | Base class: receive buffer, `readUntil()` returns partial data on timeout |
| `serial.js` | Web Serial | Background reader, 1200 bps touch |
| `webusb.js` | WebUSB | Descriptors without opening; CDC ACM stream over bulk endpoints. On Linux the kernel `cdc_acm` driver owns CDC interfaces, so claiming fails unless it is unbound |
| `ble.js` | Web Bluetooth | All DFU service UUIDs are listed in `optionalServices` at `requestDevice()`; characteristic wrapper with `write`, `writeNoResponse`, `read`, `subscribe` |

Framing (SLIP, HCI, SMP serial encoding) lives above this layer, protocol logic above that.
