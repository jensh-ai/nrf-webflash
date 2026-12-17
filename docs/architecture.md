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
│ Protocol (src/protocol)                                       │
│   Secure DFU · legacy DFU (serial, BLE) · buttonless · SMP    │
├───────────────────────────────────────────────────────────────┤
│ Framing (src/framing)                                         │
│   SLIP · legacy HCI · SMP serial (base64) · BLE (no framing)  │
├───────────────────────────────────────────────────────────────┤
│ Transport (src/transport)                                     │
│   Web Serial · WebUSB CDC · Web Bluetooth (ByteStream / GATT) │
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

## Probing strategy

Active probes send only requests that do not change device state, in this
order, each with a short timeout:

1. Secure DFU `PING` (SLIP-framed). A legacy bootloader drops the frame on
   the header checksum.
2. A lone newline (flushes the PING bytes out of an SMP server's line
   buffer), then SMP echo and image list.
3. Optional legacy HCI probe: an empty reliable packet; its leading SLIP END
   flushes earlier bytes out of a legacy bootloader's decoder.

See `src/probe/active.js`. BLE devices are identified by their GATT services
instead (`identifyBle()`).

## Transports and links

`ByteStream` (`src/transport/stream.js`) is the common base of Web Serial,
WebUSB CDC and the test loopback: a receive buffer with
`readUntil(consume, timeoutMs)`. Protocols do not talk to transports
directly but to small *link* objects:

| Link | Over | Purpose |
|---|---|---|
| `SecureDfuSerialLink` / `SecureDfuBleLink` | ByteStream / GATT | `send`, `sendData`, `receive(timeout)` |
| `SmpSerialLink` / `SmpBleLink` | ByteStream / GATT | `send(packet)`, `receive(timeout)` |
| `LegacySerialDfu`, `LegacyBleDfu`, `Buttonless` | ByteStream / GATT | single-transport protocols |

BLE code uses only `write`, `writeNoResponse`, `read` and `subscribe` on a
characteristic, which the tests replace with fakes.

## Flash paths

`src/flash.js` maps a firmware kind to the possible paths and checks which
are usable with the current connections:

| Firmware | Paths |
|---|---|
| Secure DFU package | Secure DFU over serial, Secure DFU over BLE |
| Legacy DFU package | Legacy DFU over serial, legacy DFU over BLE |
| MCUboot image | SMP over serial, SMP over BLE |
| HEX / BIN / UF2 | UF2 conversion (copy to the bootloader drive) |

The UI preselects the path matching the identified bootloader and the
connected transport; unavailable paths are listed with the reason.

## Guided flashing

`src/guided.js` turns a flash path into a list of steps (`link`,
`bootloader`, optional `reconnect`, then the transfer steps) and runs every
step that is not yet satisfied. It talks to the app only through an `env`
object (select port, touch, probe, connect BLE, enter bootloader, flash), so
it is tested without a browser in `test/guided.test.js`.

Browsers open device choosers (`requestPort`, `requestDevice`) only shortly
after a click (transient user activation, about 5 s in Chromium). The flow
therefore uses the click on **Flash** for the first chooser and, if a later
chooser is needed after the window has passed (typically after the 1200 bps
touch, when the bootloader appears with a new USB identity), stops and shows
that step as a button. Clicking it continues the flow. Steps that need a
physical action (RESET button, MCUboot recovery) work the same way with a
retry button.

| Path | Bootloader step |
|---|---|
| Legacy serial | Skip if the profile says bootloader; otherwise 1200 bps touch, follow the re-enumerated port automatically if it is already permitted |
| Secure serial | Secure DFU PING; if silent, ask for RESET and the bootloader port |
| SMP serial | SMP echo; if silent, ask for MCUboot serial recovery |
| Secure BLE | Bootloader service present, else buttonless entry and reconnect (chooser filtered to `0xFE59` / `Dfu…`) |
| Legacy BLE | Legacy service in bootloader mode, else legacy entry and reconnect |
| SMP BLE | SMP service present |

## Testing

`test/sim/` contains simulated bootloaders (Secure DFU serial and BLE,
legacy HCI serial, legacy BLE, SMP serial and BLE) that implement the
device side of each protocol, including receipt notifications, CRC
corruption, sequence-number mismatches and fragmented BLE notifications.
The tests run every flash path end to end against them.

Probes are only sent when the passive facts suggest the device is in
bootloader mode, because an application's console would receive the bytes.

## Error handling rules

- User actions run one at a time (`action()` in `main.js`); errors are logged,
  never fatal.
- Cancelling a browser picker is logged as "cancelled", not as an error.
- Serial reads use `readUntil(consume, timeoutMs)`. On timeout it returns the
  partial data, which the caller records as a fact.
