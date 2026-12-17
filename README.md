# nrf-webflash

A browser-based tool to identify the bootloader of nRF52 devices and to flash
firmware through it — no Python, no nrfutil, no driver install. Everything runs
locally in the page; nothing is uploaded anywhere.

The app is interactive: every action (selecting a port, reading USB
descriptors, listening on the serial line, touching at 1200 bps, inspecting a
UF2 drive, loading a firmware file) adds facts to a **device profile**. Each
fact shows its source and a confidence level (`certain`, `likely`, `guess`).
When data is unknown or a device does not answer, the app reports what it has
instead of waiting.

## Status

| Stage | Scope | State |
|---|---|---|
| 1 | Scaffold, device profile, passive identification (Web Serial, WebUSB, UF2 drive), firmware package analysis, UF2 conversion | done |
| 2 | Active probing and flashing over serial: Nordic Secure DFU, legacy (Adafruit) DFU | planned |
| 3 | Bluetooth LE: Secure DFU, buttonless DFU, legacy BLE DFU | planned |
| 4 | MCUboot / SMP over serial and BLE | planned |

## What works today

- **Identify** a device by USB vendor/product ID (Web Serial), USB descriptor
  strings and interface classes (WebUSB), unsolicited serial output, the
  reaction to a 1200 bps touch, and `INFO_UF2.TXT` on a UF2 bootloader drive.
- **Analyse firmware**: nrfutil / adafruit-nrfutil DFU packages (`.zip`),
  Intel HEX, raw binaries, UF2 files and bare init packets (`.dat`). Init
  packets of both formats are decoded; CRC16, SHA-256 and sizes are verified.
- **Check compatibility** between the package and the identified bootloader.
- **Convert** HEX, BIN or the application image of a DFU package into UF2 and
  save it — directly onto the bootloader drive if the browser supports the
  File System Access API.
- **Copy a report** (JSON) of everything collected, including the log.

## Browser support

Web Serial, WebUSB and Web Bluetooth are only available in Chromium-based
browsers (Chrome, Edge, Opera, Chromium) and only in a secure context
(`https://` or `http://localhost`). Firmware analysis and UF2 conversion work
in any modern browser.

### Linux notes

- Serial ports need group access: add yourself to `dialout` (Debian/Ubuntu)
  or `uucp` (Arch).
- ModemManager may grab freshly enumerated CDC ports and send AT commands to
  them. Disable it or add a udev rule with `ENV{ID_MM_DEVICE_IGNORE}="1"`.
- WebUSB reads descriptors without opening the device. Opening it (stage 2)
  needs write access to `/dev/bus/usb/...`, typically via a udev rule.

## Development

No build step, no dependencies. The page is plain ES modules.

```sh
npm test          # node --test, requires Node >= 20
npm run serve     # python3 -m http.server 8000, then open http://localhost:8000
```

Conventions: English identifiers and comments, tab indentation.

GitHub Pages deployment runs from `.github/workflows/pages.yml` on every push
to `main` after the tests pass.

## Layout

```
index.html, styles.css    Page
src/main.js               Wiring of user actions
src/ui/                   Rendering, log
src/probe/                Device profile, passive identification, inference, USB ID table
src/transport/            Web Serial, WebUSB (later: Web Bluetooth)
src/package/              ZIP, Intel HEX, UF2, protobuf, init packets, analysis
src/util/                 Bytes, CRC, timeouts
test/                     node:test suites
docs/                     Architecture and protocol documentation
```

## Documentation

- [Architecture](docs/architecture.md)
- [Protocol overview](docs/protocols/README.md)
  - [DFU package formats and init packets](docs/protocols/package-formats.md)
  - [UF2](docs/protocols/uf2.md)
  - [Device identification](docs/protocols/identification.md)
