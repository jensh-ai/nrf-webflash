# Device identification

nrf-webflash identifies a device in two phases: **passive** (nothing is sent
to the device) and **active** (harmless requests in the device's protocols). All findings go into the device profile with a source and a
confidence level.

## Passive sources

### Web Serial

`SerialPort.getInfo()` returns `usbVendorId` and `usbProductId` for USB
ports, and `bluetoothServiceClassId` for Bluetooth RFCOMM ports. It returns
no strings; product names require WebUSB.

### WebUSB

`navigator.usb.requestDevice({ filters: [] })` lets the user pick any USB
device. Without opening it, the `USBDevice` object exposes:

- `vendorId`, `productId`, `deviceVersionMajor/Minor/Subminor` (bcdDevice)
- `manufacturerName`, `productName`, `serialNumber`
- `configurations[].interfaces[].alternates[]` with class, subclass, protocol
  and interface name

This works even while the operating system's CDC driver owns the serial
interface. Useful interface classes:

| Class | Subclass | Meaning |
|---|---|---|
| `0x02` / `0x0A` | – | CDC serial (control / data) |
| `0x08` | – | Mass storage → UF2 drive |
| `0xFE` | `0x01` | USB DFU class (e.g. MCUboot USB DFU) |
| `0xFF` | – | Vendor specific (e.g. Nordic DFU trigger interface) |

### Unsolicited output ("Listen")

The port is opened at a chosen baud rate and read for two seconds.
Bootloaders are silent; applications often print a banner or log lines.
Opening a CDC port asserts DTR, which some applications use as a trigger to
start printing.

### 1200 bps touch

Arduino convention: opening the CDC port at 1200 baud and closing it again
makes the application reset into the bootloader. Supported by the Adafruit
nRF52 Arduino core and many others; not by the Nordic Open bootloader, which
is entered with the RESET button or a DFU trigger.

The board re-enumerates, usually with a different product ID. A browser
permission is tied to the USB identity, so the new port often has to be
selected again; nrf-webflash watches `navigator.serial` `connect` /
`disconnect` events for six seconds and records what happened:

| Observation | Recorded conclusion |
|---|---|
| Port disappeared, a permitted port appeared | Re-enumerated; app switches to the new port |
| Port disappeared, nothing came back | Re-enumerated with a new identity; user selects again |
| No change | No touch support, or already in the bootloader |

### UF2 drive

See [uf2.md](uf2.md#info_uf2txt). `INFO_UF2.TXT` is the strongest passive
evidence available.

## USB ID table

Entries marked **unverified** come from community sources and are treated as
`guess` until checked against real hardware.

| VID | PID | Device | Mode | Status |
|---|---|---|---|---|
| `0x1915` | `0x521F` | nRF52840 Dongle, Open USB bootloader | bootloader | verified |
| `0x1915` | `0xC00A` | Nordic connectivity firmware | application | unverified |
| `0x239A` | `0x0029` | Adafruit Feather nRF52840 Express | bootloader | unverified |
| `0x239A` | `0x8029` | Adafruit Feather nRF52840 Express (Arduino) | application | unverified |
| `0x2341` | `0x005A` | Arduino Nano 33 BLE | bootloader | unverified |
| `0x2341` | `0x805A` | Arduino Nano 33 BLE (sketch) | application | unverified |

Vendor-level heuristics:

| VID | Vendor | Heuristic |
|---|---|---|
| `0x239A` | Adafruit | Adafruit bootloader; PID bit 15 set → application, clear → bootloader |
| `0x2886` | Seeed Studio | Adafruit-derived bootloader |
| `0x1915` | Nordic | Nordic Open bootloader family |
| `0x2FE3` | Zephyr default | Zephyr application or MCUboot |

Clones frequently reuse foreign IDs; a USB ID alone never yields more than
`likely`.

## Active probes

"Probe bootloader" opens the serial link and runs these probes in order.
Each has its own timeout; no answer is a valid result and is recorded. If
the passive facts suggest an application is running, the app warns first,
because the probe bytes reach the application's console.

| Order | Probe | Positive answer means |
|---|---|---|
| 1 | Secure DFU `PING` (`09 <id>`, SLIP-framed) → expect `60 09 01 <id>` | Nordic Secure DFU bootloader; follow up with protocol, hardware and firmware version requests |
| 2 | `\n`, then SMP echo, then image list (serial base64 framing) | MCUboot serial recovery or an application with an SMP server |
| 3 | Optional: empty reliable HCI packet → expect an HCI ack (**unverified**) | Legacy serial DFU bootloader |

Foreign frames are dropped by the other bootloaders because their checksums
or framing do not match.

## Bluetooth LE

After connecting, the list of primary services identifies the DFU path
directly; the characteristics under `0xFE59` tell bootloader (control point)
from application (buttonless), and the legacy DFU version characteristic
tells legacy bootloader from application. The Device Information service is
read if present. Web Bluetooth only reveals services listed in `optionalServices` at
`requestDevice()`, so all candidates are requested up front:

| Service | Meaning |
|---|---|
| `0xFE59` | Nordic Secure DFU (bootloader) or buttonless DFU (application) |
| `00001530-1212-EFDE-1523-785FEABCD123` | Legacy Nordic DFU |
| `8D53DC1D-1DB7-4CD3-868B-8A527460AA84` | SMP (MCUboot / mcumgr) |
