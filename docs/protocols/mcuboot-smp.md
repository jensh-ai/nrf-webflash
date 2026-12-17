# MCUboot and SMP

SMP (Simple Management Protocol, the protocol behind `mcumgr`) is spoken by
Zephyr applications with an SMP server and by MCUboot in serial recovery
mode. nrf-webflash uses it to upload MCUboot images (`zephyr.signed.bin`,
`zephyr.signed.hex`).

Implementation: `src/protocol/smp.js`, `src/framing/smp-serial.js`,
`src/util/cbor.js`, `src/package/mcuboot.js`.

## Packet

```
op | flags | length (u16 BE) | group (u16 BE) | sequence | command id | CBOR payload
```

| Field | Values |
|---|---|
| op (bits 0–2) | 0 read, 1 read response, 2 write, 3 write response |
| op (bits 3–4) | SMP version; nrf-webflash sends version 0 for compatibility with older MCUboot |
| length | Length of the CBOR payload |
| sequence | Echoed in the response; used to match responses |

The payload is a CBOR map. Errors come back as `{"rc": n}` (version 0) or
`{"err": {"group": g, "rc": n}}` (version 1); both are recognised.
Zephyr encodes responses with zcbor, which may use indefinite-length maps;
the decoder supports them.

## Commands used

| Group / id | Op | Request | Response |
|---|---|---|---|
| 0 / 0 echo | write | `{"d": text}` | `{"r": text}` |
| 0 / 5 reset | write | `{}` | `{}` |
| 1 / 0 image state | read | `{}` | `{"images": [{slot, version, hash, bootable, pending, confirmed, active, permanent}]}` |
| 1 / 0 image state | write | `{"hash": bytes, "confirm": bool}` | image list |
| 1 / 1 upload | write | `{"off": n, "data": bytes, "len": total}` (`len` only at offset 0) | `{"rc": 0, "off": next}` |

The upload continues at the offset the device returns, so an interrupted
upload resumes where the device left off. The first request may trigger an
erase of the whole slot; nrf-webflash waits up to 30 s for that response.

## Serial framing

```
body  = u16 BE length (packet + 2) | packet | CRC-16/XMODEM (u16 BE)
text  = base64(body)
lines = 06 09 <base64…> 0a        first line
        04 14 <base64…> 0a        continuation lines
```

Each line is at most 127 bytes including the two marker bytes and the
newline, so one line carries 124 base64 characters. CRC-16/XMODEM: poly
`0x1021`, init `0x0000`, check value `0x31C3`.

Before an upload or probe nrf-webflash sends a lone `\n`: if earlier bytes
(for example a Secure DFU probe frame) are still in the device's line
buffer, they would otherwise corrupt the first SMP line.

## BLE

Service `8d53dc1d-1db7-4cd3-868b-8a527460aa84`, characteristic
`da2e7828-fbce-4e01-ae9e-261174997c48` (write without response, notify).
Each request is sent in one write, so it must fit into ATT MTU − 3 bytes;
the upload chunk is reduced automatically to fit the "BLE write size"
setting. Responses may span several notifications and are reassembled using
the length field.

## Upload flow

1. Upload the image in chunks (default 256 data bytes per request).
2. Read the image list. If the uploaded image (matched by the SHA-256 from
   its TLV area) sits in a non-active slot, mark it for test with
   `{"hash": …, "confirm": false}` — the application must confirm itself
   after booting, otherwise MCUboot reverts.
3. If it is not listed (MCUboot serial recovery writes the primary slot
   directly), nothing to mark.
4. Reset.

## MCUboot image format

Header (32 bytes, little-endian): magic `0x96F3B83D`, load address, header
size, protected TLV size, image size, flags, version (u8 major, u8 minor,
u16 revision, u32 build). After header and image follows the TLV area:
`u16 magic` (`0x6907` unprotected, `0x6908` protected), `u16 total length`,
then entries `u8 type, u8 pad, u16 length, data`. The SHA-256 TLV (type
`0x10`) covers header, image and protected TLVs; the analyser verifies it.

## Entering MCUboot serial recovery

Depends on the MCUboot configuration: a GPIO held at reset
(`CONFIG_BOOT_SERIAL_DETECT_PIN`), a wait window after reset
(`CONFIG_BOOT_SERIAL_WAIT_FOR_DFU`), or a boot mode set by the application.
nrf-webflash cannot trigger these; probe after the device is in recovery.
