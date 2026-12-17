# Legacy BLE DFU

Over-the-air DFU of nRF5 SDK 7–11, as offered by the Adafruit nRF52
bootloader (advertising as `AdaDFU`) and older Nordic bootloaders.
Unrelated to the legacy serial protocol except for the init packet format.

Implementation: `src/protocol/legacy-ble-dfu.js`.

## GATT

Service `00001530-1212-efde-1523-785feabcd123`:

| Characteristic | UUID suffix | Properties | Use |
|---|---|---|---|
| Control point | `00001531-…` | write, notify | Commands and responses |
| Packet | `00001532-…` | write without response | Sizes, init packet, firmware (20-byte writes) |
| DFU version | `00001534-…` | read | Distinguishes application and bootloader |

## Control point

| Opcode | Name | Parameters |
|---|---|---|
| `0x01` | START_DFU | u8 image type (1 SD, 2 BL, 3 SD+BL, 4 application) |
| `0x02` | INIT_DFU_PARAMS | `0x00` start, `0x01` complete |
| `0x03` | RECEIVE_FIRMWARE_IMAGE | – |
| `0x04` | VALIDATE_FIRMWARE | – |
| `0x05` | ACTIVATE_IMAGE_AND_RESET | – |
| `0x06` | RESET_SYSTEM | – |
| `0x08` | PACKET_RECEIPT_NOTIFICATION_REQUEST | u16 n |

Notifications:

| Format | Meaning |
|---|---|
| `10 <opcode> <status>` | Response; status 1 success, 2 invalid state, 3 not supported, 4 data size exceeds limit, 5 CRC error, 6 operation failed |
| `11 <u32 bytes received>` | Packet receipt notification |

## Procedure

1. Enable notifications on the control point.
2. `01 <type>` on the control point, then the three u32 sizes (SoftDevice,
   bootloader, application) on the packet characteristic. Wait for
   `10 01 01` — the bootloader erases flash first, so this can take seconds.
3. `02 00`, the init packet in 20-byte writes, `02 01`. Wait for `10 02 01`.
4. `08 <n>` to request a receipt notification every n packets (default 10).
5. `03`, then the firmware in 20-byte writes. Each receipt notification is
   checked against the number of bytes sent. Wait for `10 03 01`.
6. `04`; wait for `10 04 01` (CRC16 from the init packet verified).
7. `05`; the device activates the image and disconnects.

Packets are fixed at 20 bytes because these bootloaders date from SDKs with
a 23-byte ATT MTU.

## DFU version and bootloader entry

The version characteristic reads `0x0001` when an application with the
legacy DFU service is running, and a higher value (`0x0005`–`0x0008`
depending on the SDK) in the bootloader. Writing `01 04` to the control
point of the application makes it reset into the bootloader; nrf-webflash
offers this as "Enter bootloader (legacy)". Both behaviours follow the nRF5
SDK documentation and are **unverified** for the Adafruit bootloader.
