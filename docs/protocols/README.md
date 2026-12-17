# Protocols

Documentation of the formats and protocols nrf-webflash handles. Each page
describes the wire format as implemented here, with byte layouts and the
pitfalls found along the way. Pages are added together with the stage that
implements the protocol.

| Document | Covers | Stage |
|---|---|---|
| [package-formats.md](package-formats.md) | nrfutil DFU ZIP, manifest, legacy and secure init packets | 1 |
| [uf2.md](uf2.md) | UF2 block format, nRF52 family IDs, `INFO_UF2.TXT` | 1 |
| [identification.md](identification.md) | USB IDs, descriptors, 1200 bps touch, passive and active identification | 1 (active part: 2) |
| `secure-dfu.md` | Nordic Secure DFU: SLIP framing, object transfer, BLE variant | 2 / 3 |
| `legacy-serial-dfu.md` | Legacy HCI serial DFU as used by the Adafruit bootloader | 2 |
| `legacy-ble-dfu.md` | Legacy BLE DFU (service `0x1530`) | 3 |
| `buttonless-dfu.md` | Entering Secure DFU from a running application over BLE | 3 |
| `mcuboot-smp.md` | SMP over serial and BLE for MCUboot | 4 |

## Conventions

- Multi-byte integers are little-endian unless stated otherwise.
- Hex dumps are space-separated bytes in transmission order.
- Statements that have not yet been verified against real hardware are marked
  **unverified**.
