# Buttonless DFU

An application built with the nRF5 SDK buttonless DFU service can be told
over BLE to reboot into the Secure DFU bootloader, so no button press is
needed.

Implementation: `src/protocol/buttonless.js`.

## GATT

The application exposes service `0xFE59` (the same UUID as the bootloader's
DFU service) with one of these characteristics instead of the control point
and packet characteristics:

| Characteristic | UUID | Variant |
|---|---|---|
| Buttonless, unbonded | `8ec90003-f315-4f60-9fb8-838830daea50` | Bootloader advertises with a new address and an optional custom name |
| Buttonless, bonded | `8ec90004-f315-4f60-9fb8-838830daea50` | Bond information is shared with the bootloader; same address |

The presence of these characteristics is how nrf-webflash tells an
application (buttonless) from the bootloader (control point) under the same
service UUID.

## Commands

Written to the characteristic after enabling indications:

| Command | Meaning |
|---|---|
| `01` | Enter bootloader |
| `02 <len> <name>` | Set the bootloader's advertising name (unbonded variant only) |

Response indication: `20 <command> <result>`.

| Result | Meaning |
|---|---|
| `01` | Success |
| `02` | Opcode not supported |
| `04` | Operation failed |
| `05` | Invalid advertisement name |
| `06` | Busy |
| `07` | Not bonded |

## Flow in nrf-webflash

1. Connect; GATT discovery finds a buttonless characteristic.
2. "Enter bootloader (buttonless)" sets the name `DfuTarg` (unbonded
   variant), sends `01`, waits for the success indication.
3. The device disconnects and restarts in the bootloader. Because the
   unbonded variant changes the address, Web Bluetooth sees a new device:
   connect again and select `DfuTarg`.
4. Flash with "Secure DFU over Bluetooth".
