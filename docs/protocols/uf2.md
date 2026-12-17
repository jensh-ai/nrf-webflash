# UF2

UF2 is a flashing format designed for USB mass storage bootloaders: the
bootloader presents a small FAT drive, the user copies a `.uf2` file onto it,
and the bootloader writes each block to flash as it arrives. The format
specification is maintained in the `microsoft/uf2` repository.

On nRF52 boards UF2 is provided by the Adafruit nRF52 bootloader and its
derivatives (nice!nano, Seeed XIAO nRF52840, many "Supermini" clones). The
Nordic Open bootloader on the nRF52840 Dongle does **not** support UF2.

## Block layout

A UF2 file is a sequence of independent 512-byte blocks:

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | Magic `0x0A324655` ("UF2\n") |
| 4 | 4 | Magic `0x9E5D5157` |
| 8 | 4 | Flags |
| 12 | 4 | Target flash address |
| 16 | 4 | Payload size (nrf-webflash writes 256) |
| 20 | 4 | Block number (0-based) |
| 24 | 4 | Total number of blocks |
| 28 | 4 | Family ID (if flag `0x2000`), otherwise file size or 0 |
| 32 | 476 | Payload, padded with zeros |
| 508 | 4 | Final magic `0x0AB16F30` |

Flags:

| Bit | Meaning |
|---|---|
| `0x00000001` | Not main flash — skip when writing |
| `0x00001000` | File container |
| `0x00002000` | Family ID present |
| `0x00004000` | MD5 checksum present |
| `0x00008000` | Extension tags present |

## Family IDs

| ID | Chip |
|---|---|
| `0xADA52840` | nRF52840 |
| `0x621E937A` | nRF52833 |
| `0x1B57745F` | nRF52 (nRF52832) |

The bootloader ignores blocks with a foreign family ID, so a wrong family
results in a "successful" copy that changes nothing.

## Building UF2 in nrf-webflash

`buildUf2(segments, familyId)` splits memory segments into 256-byte pages
aligned to 256-byte addresses. Bytes of a partially used page that are not
covered by the image are filled with `0xFF` (erased flash). Pages are emitted
in ascending address order.

Raw binaries and the application image of a DFU package carry no address.
The load address must be the application start of the bootloader:

| SoftDevice on the board | Application start |
|---|---|
| S140 6.x | `0x26000` |
| S140 7.x | `0x27000` |
| No SoftDevice (bare MBR) | `0x1000` — **unverified** for Adafruit-derived bootloaders |

nrf-webflash derives the address from `INFO_UF2.TXT` when the drive has been
inspected, otherwise it defaults to `0x26000`.

## INFO_UF2.TXT

The bootloader drive exposes a text file describing itself. Example from an
Adafruit bootloader:

```
UF2 Bootloader 0.6.0 lib/nrfx (v2.0.0) lib/tinyusb (0.10.1-293-gaf8e5a90) lib/uf2 (remotes/origin/configupdate-9-gadbb8c7)
Model: Adafruit Feather nRF52840 Express
Board-ID: nRF52840-Feather-revD
SoftDevice: S140 version 6.1.1
Date: Jun 19 2021
```

| Line | Use in nrf-webflash |
|---|---|
| `UF2 Bootloader …` | Bootloader version; proves an Adafruit-family bootloader (`certain`) |
| `Model` | Board name |
| `Board-ID` | Board identifier |
| `SoftDevice` | Determines the application start address |
| `Date` | Bootloader build date |

The drive is read with the File System Access API
(`showDirectoryPicker()`); the user selects the mounted drive.
