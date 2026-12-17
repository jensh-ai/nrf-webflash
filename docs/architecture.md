# Architecture

## Goals

1. Work with whatever the device and the browser offer, and say clearly what
   is known and what is not.
2. Never hang: every device interaction is bounded in time, a timeout is a
   result.
3. Keep protocol logic independent of how bytes travel, so the same DFU
   implementation serves USB serial, WebUSB and Bluetooth LE.

## Layers

```
┌───────────────────────────────────────────────────────────────┐
│ UI (src/ui, src/main.js)                                      │
│   actions → facts → profile view, firmware view, log          │
├───────────────────────────────────────────────────────────────┤
│ Probe (src/probe)                                             │
│   DeviceProfile · passive identification · inference          │
├───────────────────────────────────────────────────────────────┤
│ Protocol (stage 2+)                                           │
│   Secure DFU · legacy DFU · SMP                               │
├───────────────────────────────────────────────────────────────┤
│ Framing (stage 2+)                                            │
│   SLIP · legacy HCI · SMP serial (base64) · BLE (no framing)  │
├───────────────────────────────────────────────────────────────┤
│ Transport (src/transport)                                     │
│   Web Serial · WebUSB · Web Bluetooth                         │
└───────────────────────────────────────────────────────────────┘

Package (src/package): ZIP · HEX · UF2 · init packets · analysis
```

How the protocols combine with transports:

| Protocol | Serial / USB CDC | Bluetooth LE |
|---|---|---|
| Nordic Secure DFU | SLIP-framed requests | Control Point + Packet characteristics (service `0xFE59`) |
| Buttonless DFU | – | Entry into Secure DFU from the application |
| Legacy DFU | HCI packets, SLIP-encoded | Separate opcode set (service `0x1530`) |
| MCUboot SMP | Base64 serial framing | SMP characteristic |
| UF2 | Mass storage drive | – |

Secure DFU and SMP share their message layer between serial and BLE; only the
framing differs. Legacy DFU over BLE is effectively a different protocol from
legacy DFU over serial.

## Device profile

`DeviceProfile` (`src/probe/profile.js`) is a key/value store of facts.
Every fact carries:

| Field | Meaning |
|---|---|
| `value` | The observation (number, string) |
| `label` | Optional display form, e.g. `0x239A` for a VID |
| `source` | Where it came from: `Web Serial getInfo()`, `WebUSB descriptors`, `INFO_UF2.TXT`, `Listen`, `inference`, ... |
| `confidence` | `certain` (read directly), `likely` (strong heuristic, verified table entry, protocol answer), `guess` (weak heuristic) |

Key prefixes group the facts: `usb.`, `serial.`, `uf2.`, `ble.`, `browser.`,
and the derived `bootloader.` / `device.` conclusions.

When a newly selected device has a different USB ID than the stored one, the
device facts are cleared, so observations from two boards never mix.

## Inference

`inferConclusions()` (`src/probe/infer.js`) rebuilds the conclusions from all
facts after every action:

- `bootloader.family` with the strongest available evidence
- `device.mode` (`bootloader` or `application`)
- `bootloader.protocols` — flash paths that family supports
- `bootloader.appStart` — application start address derived from the SoftDevice version
- `bootloader.reason` — every rule that fired, so the user can follow the reasoning

Rules only ever add evidence; the highest confidence wins. If no rule fires,
the conclusion is an explicit `unknown` together with the remaining facts.

`checkCompatibility()` compares an analysed firmware file with the
conclusions and produces `ok` / `info` / `warn` / `error` notes.

## Firmware analysis

`analyzeFirmware()` (`src/package/analyze.js`) detects the file type by
content (ZIP magic, UF2 magic, Intel HEX colon) and falls back to the file
extension only for bare `.dat` init packets. It never throws: errors and
warnings are part of the result. See
[package-formats.md](protocols/package-formats.md) for the formats.

## Probing strategy (stage 2)

Active probes send only requests that do not change device state, in this
order, each with a short timeout:

1. Secure DFU `PING` (SLIP-framed). A legacy bootloader drops the frame on
   the header checksum.
2. SMP echo / image list. Bootloaders that do not speak SMP ignore the
   base64 frame.
3. Legacy DFU has no harmless request; it is identified by exclusion plus USB
   identity.

Probes are only sent when the passive facts suggest the device is in
bootloader mode, because an application's console would receive the bytes.

## Error handling rules

- User actions run one at a time (`action()` in `main.js`); errors are logged,
  never fatal.
- Cancelling a browser picker is logged as "cancelled", not as an error.
- Serial reads use `readUntil(consume, timeoutMs)`. On timeout it returns the
  partial data, which the caller records as a fact.
