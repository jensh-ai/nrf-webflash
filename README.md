# nrf-webflash

**Open the app: [jensh-ai.github.io/nrf-webflash](https://jensh-ai.github.io/nrf-webflash/)**

A browser-based tool to identify the bootloader of nRF52 devices and to flash
firmware through it — no Python, no nrfutil, no driver install. Everything runs
locally in the page; nothing is uploaded anywhere.

The app is interactive: every action (selecting a port, reading USB
descriptors, listening on the serial line, touching at 1200 bps, probing the
bootloader, scanning GATT services, inspecting a UF2 drive, loading a
firmware file) adds facts to a **device profile**. Each fact shows its source
and a confidence level (`certain`, `likely`, `guess`). When data is unknown
or a device does not answer, the app reports what it has instead of
waiting.

## Features

**Identify**

- USB vendor/product ID (Web Serial), descriptor strings and interface
  classes (WebUSB), unsolicited serial output, reaction to a 1200 bps touch,
  `INFO_UF2.TXT` on a UF2 bootloader drive
- Active serial probe: Secure DFU PING with hardware/firmware queries, SMP
  echo with image list, optional legacy HCI probe
- Bluetooth: DFU services and characteristics (Secure DFU bootloader,
  buttonless application, legacy DFU with version, SMP), Device Information

**Analyse firmware**

- nrfutil / adafruit-nrfutil DFU packages (`.zip`) with legacy or secure init
  packets, MCUboot images (`.bin`, `.hex`), Intel HEX, raw binaries, UF2,
  bare init packets
- CRC16, SHA-256 and size checks; compatibility with the identified
  bootloader

**Flash**

| Firmware | Over serial (Web Serial or WebUSB CDC) | Over Bluetooth |
|---|---|---|
| Secure DFU package | Nordic Secure DFU (e.g. nRF52840 Dongle) | Secure DFU; buttonless entry from the application |
| Legacy DFU package | Legacy HCI DFU (Adafruit bootloader) | Legacy BLE DFU (Adafruit "AdaDFU" OTA); legacy entry from the application |
| MCUboot image | SMP (MCUboot serial recovery, Zephyr mcumgr) | SMP |
| HEX / BIN / DFU application | Convert to UF2 and save to the bootloader drive | – |

**Guided flashing**: load a firmware file and press **Flash** — nothing
needs to be connected beforehand. The app runs every missing step and ticks
it off in a checklist next to the button: select the port or BLE device,
enter the bootloader (1200 bps touch, buttonless or legacy BLE entry) only if
the device is not in it already, follow the re-enumerated bootloader, then
transfer. Steps that need a new browser permission or a physical action
(RESET button, MCUboot recovery) turn into buttons and the flow continues
from there. Once the browser knows both the application and the bootloader
port, a single click does everything.

Progress, abort, receipt notifications and chunk sizes are configurable.

**Views**: the device profile can be shown as a table (all facts with
source and confidence) or as a tree. The tree is a guided mode: each node
shows what is known about one aspect (serial link, probe result, USB
descriptors, Bluetooth services, UF2 drive) and carries the buttons for the
next step on that node.

**Report**: "Copy report" exports all facts, the firmware analysis and the
log as JSON.

## Status

All protocols are implemented and tested end to end against simulated
bootloaders (`test/sim/`) and, for the serial paths, in Chrome with a
simulated Web Serial port. They have **not yet been verified on real
hardware**; the documentation marks the affected assumptions as
**unverified**.

## Browser support

Web Serial, WebUSB and Web Bluetooth are only available in Chromium-based
browsers (Chrome, Edge, Opera, Chromium) and only in a secure context
(`https://` or `http://localhost`). Firmware analysis and UF2 conversion work
in any modern browser. On Linux, Web Bluetooth may need to be enabled via
`chrome://flags/#enable-experimental-web-platform-features`.

### Linux notes

- Serial ports need group access: add yourself to `dialout` (Debian/Ubuntu)
  or `uucp` (Arch).
- ModemManager may grab freshly enumerated CDC ports and send AT commands to
  them. Disable it or add a udev rule with `ENV{ID_MM_DEVICE_IGNORE}="1"`.
- WebUSB reads descriptors without opening the device. Using WebUSB as the
  serial link needs write access to `/dev/bus/usb/...` and the CDC interface
  must not be bound to `cdc_acm`; normally Web Serial is the better choice.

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
src/flash.js              Flash paths and orchestration
src/ui/                   Rendering, log
src/probe/                Device profile, passive and active identification, inference, USB ID table
src/transport/            ByteStream base, Web Serial, WebUSB, Web Bluetooth
src/framing/              SLIP, legacy HCI, SMP serial
src/protocol/             Secure DFU, legacy serial/BLE DFU, buttonless DFU, SMP
src/package/              ZIP, Intel HEX, UF2, protobuf, init packets, MCUboot images, analysis
src/util/                 Bytes, CRC, CBOR, queues, timeouts
test/                     node:test suites
test/sim/                 Simulated bootloaders and fake transports
docs/                     Architecture and protocol documentation
```

## Documentation

- [Architecture](docs/architecture.md)
- [Protocol overview](docs/protocols/README.md)
  - [DFU package formats and init packets](docs/protocols/package-formats.md)
  - [UF2](docs/protocols/uf2.md)
  - [Device identification](docs/protocols/identification.md)
  - [Nordic Secure DFU](docs/protocols/secure-dfu.md)
  - [Legacy serial DFU](docs/protocols/legacy-serial-dfu.md)
  - [Legacy BLE DFU](docs/protocols/legacy-ble-dfu.md)
  - [Buttonless DFU](docs/protocols/buttonless-dfu.md)
  - [MCUboot and SMP](docs/protocols/mcuboot-smp.md)
