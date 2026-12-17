# Nordic Secure DFU

The DFU protocol of nRF5 SDK 12 and later, implemented by the Nordic Open
and Secure bootloaders (the nRF52840 Dongle ships with the Open USB
variant). The same request/response layer runs over serial (USB CDC or UART)
and Bluetooth LE; only the framing differs.

Implementation: `src/protocol/secure-dfu.js`.

## Requests and responses

A request is an opcode followed by parameters. Every response has the form:

```
60 <request opcode> <result> [payload]
```

| Opcode | Name | Parameters | Response payload |
|---|---|---|---|
| `0x00` | PROTOCOL_VERSION | – | u8 version |
| `0x01` | OBJECT_CREATE | u8 type, u32 size | – |
| `0x02` | RECEIPT_NOTIF_SET | u16 PRN | – |
| `0x03` | CRC_GET | – | u32 offset, u32 CRC-32 |
| `0x04` | OBJECT_EXECUTE | – | – |
| `0x06` | OBJECT_SELECT | u8 type | u32 max size, u32 offset, u32 CRC-32 |
| `0x07` | MTU_GET | – | u16 MTU (serial only) |
| `0x08` | OBJECT_WRITE | data | – (see below) |
| `0x09` | PING | u8 id | u8 id |
| `0x0A` | HARDWARE_VERSION | – | u32 part, u32 variant, u32 flash size, u32 RAM size, u32 page size |
| `0x0B` | FIRMWARE_VERSION | u8 image index | u8 type, u32 version, u32 address, u32 length |
| `0x0C` | ABORT | – | – |

Object types: `0x01` command (init packet), `0x02` data (firmware).
Firmware image types in FIRMWARE_VERSION: `0x00` SoftDevice, `0x01`
application, `0x02` bootloader, `0xFF` unknown.

Result codes:

| Code | Meaning |
|---|---|
| `0x01` | Success |
| `0x02` | Opcode not supported |
| `0x03` | Invalid parameter |
| `0x04` | Insufficient resources |
| `0x05` | Invalid object |
| `0x07` | Unsupported type |
| `0x08` | Operation not permitted |
| `0x0A` | Operation failed |
| `0x0B` | Extended error, one more byte follows |

Extended errors: `0x02` wrong command format, `0x03` unknown command, `0x04`
init command invalid, `0x05` firmware version failure, `0x06` hardware
version failure, `0x07` SoftDevice version failure, `0x08` signature
missing, `0x09` wrong hash type, `0x0A` hash failed, `0x0B` wrong signature
type, `0x0C` verification failed, `0x0D` insufficient space.

## Transfer procedure

As implemented (and as nrfutil does it):

1. `RECEIPT_NOTIF_SET` with the chosen PRN (0 = none).
2. Serial only: `MTU_GET`. Data chunk = ⌊(MTU − 1) / 2⌋ − 1 bytes, so a
   SLIP-encoded write fits the MTU even if every byte needs escaping.
3. **Init packet**: `OBJECT_SELECT 0x01` (gives the maximum size),
   `OBJECT_CREATE 0x01 <len>`, write the init packet, `CRC_GET` and compare
   offset and CRC-32, `OBJECT_EXECUTE`. The bootloader validates the init
   packet here (hardware version, SoftDevice requirement, signature).
4. **Firmware**: `OBJECT_SELECT 0x02` gives the data object size (typically
   4096 bytes = one flash page). For each object: `OBJECT_CREATE 0x02
   <size>` (erases flash), write the data, `CRC_GET` — offset and CRC-32 are
   **cumulative over the whole image** — then `OBJECT_EXECUTE`.
5. After the last EXECUTE the bootloader validates the image and resets.
   The response may not arrive; nrf-webflash treats a timeout there as a
   warning, not a failure.

On a CRC mismatch nrf-webflash re-creates the object once and resends it.

### Receipt notifications (PRN)

With PRN = n, the bootloader sends an unsolicited response in CRC_GET format
(`60 03 01 <offset> <crc>`) after every n data writes. nrf-webflash counts
writes per object, as nrfutil does, and verifies offset and CRC each time.
The bootloader restarting its counter with every object is derived from
nrfutil's behaviour; **unverified** on hardware.

Defaults: serial 0 (USB CDC has its own flow control), BLE 12.

## Serial framing

Every request and response is one SLIP frame (END `0xC0`, ESC `0xDB`,
ESC_END `0xDC`, ESC_ESC `0xDD`), terminated by END; no leading END.
OBJECT_WRITE is `08 <data>` in its own frame. Over serial the bootloader does
not answer OBJECT_WRITE unless a receipt notification is due
(**unverified**; nrf-webflash ignores unexpected responses either way).

Example PING with id `0x5A`:

```
host:   09 5a c0
device: 60 09 01 5a c0
```

## BLE

Service `0xFE59` (`0000fe59-0000-1000-8000-00805f9b34fb`):

| Characteristic | UUID | Use |
|---|---|---|
| Control point | `8ec90001-f315-4f60-9fb8-838830daea50` | Requests (write with response), responses as notifications |
| Packet | `8ec90002-f315-4f60-9fb8-838830daea50` | Init packet and firmware data (write without response), no opcode prefix |

Over BLE there is no MTU_GET; data writes are sized by the "BLE write size"
setting (ATT MTU − 3). Web Bluetooth does not expose the negotiated MTU, so
the default of 244 bytes assumes an MTU of 247 — the Nordic bootloaders
support that, but some host stacks negotiate less. Use 20 if writes fail.

After the application enters the bootloader via buttonless DFU, the
bootloader advertises as `DfuTarg` (or the name set by the application),
often with the device address incremented by one. See
[buttonless-dfu.md](buttonless-dfu.md).

## Identification

`PING` is side-effect free and answered only by a Secure DFU bootloader. The
follow-up queries (protocol version, hardware version, firmware versions per
image index, MTU) fill the device profile; each is optional and a failure
is recorded instead of aborting.
