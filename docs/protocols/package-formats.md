# DFU package formats and init packets

Both Nordic DFU flavours ship firmware as a ZIP archive containing a
`manifest.json`, one or more raw images (`.bin`) and one init packet (`.dat`)
per image. The init packet is sent to the bootloader before the image; it
tells the bootloader what is coming and how to validate it.

There are two incompatible init packet formats:

| | Legacy | Secure |
|---|---|---|
| Producer | `adafruit-nrfutil`, `nrfutil` ≤ 0.5.x, nRF5 SDK ≤ 11 | `nrfutil` ≥ 1.x (`nrfutil nrf5sdk-tools pkg generate`), nRF5 SDK ≥ 12 |
| Encoding | Fixed little-endian struct | Protocol Buffers (`dfu-cc.proto`) |
| Integrity | CRC16, optionally SHA-256 | Hash (usually SHA-256), CRC32 during transfer |
| Signature | Optional ECDSA P-256 in extended packet | Optional `SignedCommand` (ECDSA P-256 or Ed25519) |
| Bootloaders | Adafruit nRF52 bootloader and derivatives | Nordic Open/Secure bootloader (e.g. nRF52840 Dongle) |

The analyser decides by content: it first tries to decode a secure packet
(which must contain an `INIT` command), then falls back to the legacy struct.

## ZIP container

Standard ZIP, entries stored or deflated. nrf-webflash reads it with
`DecompressionStream('deflate-raw')` and verifies each entry's CRC-32.

## manifest.json

Legacy (adafruit-nrfutil) example:

```json
{
	"manifest": {
		"application": {
			"bin_file": "sketch.ino.bin",
			"dat_file": "sketch.ino.dat",
			"init_packet_data": {
				"application_version": 4294967295,
				"device_revision": 65535,
				"device_type": 82,
				"firmware_crc16": 21077,
				"softdevice_req": [65534]
			}
		},
		"dfu_version": 0.5
	}
}
```

Secure (nrfutil) packages use the same structure without `dfu_version` and
`init_packet_data`; they may carry additional metadata entries, which are
ignored.

Image keys, in the order a bootloader expects them:

| Key | Content |
|---|---|
| `softdevice_bootloader` | SoftDevice and bootloader combined in one image |
| `softdevice` | SoftDevice only |
| `bootloader` | Bootloader only |
| `application` | Application |

A package may contain several images; they are transferred one after the
other, each with its own init packet.

## Legacy init packet

Little-endian, no padding. Fields as emitted by adafruit-nrfutil:

| Offset | Size | Field |
|---|---|---|
| 0 | 2 | `device_type` (adafruit-nrfutil default `0x0052`) |
| 2 | 2 | `device_revision` (`0xFFFF` = any) |
| 4 | 4 | `application_version` (`0xFFFFFFFF` = any) |
| 8 | 2 | `n` = number of SoftDevice requirements |
| 10 | 2·n | SoftDevice firmware IDs (`0xFFFE` = any) |
| 10+2n | … | Tail, depends on `dfu_version` |

Tail variants:

| Tail length | `dfu_version` | Content |
|---|---|---|
| 2 | 0.5 | CRC16 of the image |
| 4 + 4 + 2 | ≥ 0.7, ext. packet ID 0 | ext. packet ID, firmware length, CRC16 |
| 4 + 4 + 32 | ≥ 0.7, ext. packet ID 1 | ext. packet ID, firmware length, SHA-256 |
| 4 + 4 + 32 + 64 | ≥ 0.8, ext. packet ID 2 | as above plus ECDSA P-256 signature |

Example (`dfu_version` 0.5, any SoftDevice, CRC16 `0x5255`):

```
52 00  ff ff  ff ff ff ff  01 00  fe ff  55 52
type   rev    app version  n=1    SD     CRC16
```

The CRC16 is CRC-16/CCITT-FALSE (poly `0x1021`, init `0xFFFF`, no reflection,
no final XOR), identical to `crc16_compute()` in the nRF5 SDK. Check value
for `"123456789"`: `0x29B1`.

## Secure init packet

Protobuf, proto2 syntax, from `dfu-cc.proto` (package `dfu`):

```
Packet          { 1: Command command; 2: SignedCommand signed_command }
SignedCommand   { 1: Command command; 2: SignatureType signature_type; 3: bytes signature }
Command         { 1: OpCode op_code; 2: InitCommand init; 3: ResetCommand reset }
InitCommand     { 1: uint32 fw_version; 2: uint32 hw_version;
                  3: repeated uint32 sd_req (packed); 4: FwType type;
                  5: uint32 sd_size; 6: uint32 bl_size; 7: uint32 app_size;
                  8: Hash hash; 9: bool is_debug;
                  10: repeated BootValidation boot_validation }
Hash            { 1: HashType hash_type; 2: bytes hash }
BootValidation  { 1: ValidationType type; 2: bytes bytes }
```

Enums:

| Enum | Values |
|---|---|
| `OpCode` | 0 RESET, 1 INIT |
| `FwType` | 0 APPLICATION, 1 SOFTDEVICE, 2 BOOTLOADER, 3 SOFTDEVICE_BOOTLOADER, 4 EXTERNAL_APPLICATION |
| `HashType` | 0 NO_HASH, 1 CRC, 2 SHA128, 3 SHA256, 4 SHA512 |
| `ValidationType` | 0 NO_VALIDATION, 1 VALIDATE_GENERATED_CRC, 2 VALIDATE_SHA256, 3 VALIDATE_ECDSA_P256_SHA256 |
| `SignatureType` | 0 ECDSA_P256_SHA256, 1 ED25519 |

Annotated structure of an unsigned application packet:

```
0a LL                  Packet.command (field 1, length-delimited)
   08 01               Command.op_code = INIT
   12 LL               Command.init
      08 xx            fw_version
      10 34            hw_version = 52
      1a 01 00         sd_req = [0x00] (packed)
      20 00            type = APPLICATION
      38 xx xx         app_size (varint)
      42 22            hash (34 bytes)
         08 03         hash_type = SHA256
         12 20 …       hash (32 bytes)
```

Notes:

- `hw_version` is 52 for all nRF52 devices.
- `sd_req = 0x00` means "no SoftDevice required" (typical for the nRF52840
  Dongle with nRF Connect SDK / Zephyr applications).
- nrfutil writes the SHA-256 digest in reversed byte order (little-endian);
  the analyser accepts either order. **unverified** against a bootloader
  rejecting the other order.
- Unsigned packets are accepted only by bootloaders built without signature
  checking, such as the Open bootloader on the nRF52840 Dongle.

## Checks performed by the analyser

| Format | Check |
|---|---|
| Legacy | CRC16 of image equals init packet CRC16; firmware length and SHA-256 if present |
| Secure | `app_size` / `sd_size` / `bl_size` equal the image size; SHA-256 if hash type is SHA256 |
| Both | Unknown manifest entries, unknown protobuf fields and unexplained trailing bytes are reported as warnings |

## SoftDevice firmware IDs

Seen in `sd_req` / `softdevice_req`. **unverified** — collected from
community sources; to be checked against Nordic's release notes.

| ID | Meaning |
|---|---|
| `0x0000` | No SoftDevice (secure format) |
| `0xFFFE` | Any SoftDevice (legacy format) |
| `0x00B6` | S140 6.1.1 |
| `0x0123` | S140 7.3.0 |
