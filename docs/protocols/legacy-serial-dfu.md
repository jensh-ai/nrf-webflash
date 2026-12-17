# Legacy serial DFU (HCI)

The serial DFU of nRF5 SDK 11 and earlier, still used by the Adafruit nRF52
bootloader and its derivatives (and by `adafruit-nrfutil`). Packets travel in
a reliable three-wire UART (HCI-style) envelope, SLIP-encoded.

Implementation: `src/framing/hci.js`, `src/protocol/legacy-dfu.js`.

## HCI packet

```
C0 | header (4) | payload | CRC16 (2, little-endian) | C0      (SLIP-escaped between the END bytes)
```

Header:

| Byte | Bits | Field |
|---|---|---|
| 0 | 0–2 | Sequence number |
| 0 | 3–5 | Acknowledgement number (= next sequence expected from the peer) |
| 0 | 6 | Data integrity check present (CRC16 follows) |
| 0 | 7 | Reliable packet |
| 1 | 0–3 | Packet type (14 = vendor specific, used for DFU; 0 = ack) |
| 1 | 4–7 | Payload length, bits 0–3 |
| 2 | 0–7 | Payload length, bits 4–11 |
| 3 | – | Header checksum: `(~(b0 + b1 + b2) + 1) & 0xFF` |

The CRC16 (CRC-16/CCITT-FALSE) covers header and payload.

The host sends reliable packets with integrity check. adafruit-nrfutil
starts with sequence number 1 and puts `(seq + 1) % 8` into the ack field.

The bootloader answers every packet with a 4-byte unreliable ack packet
(type 0, length 0, no CRC) whose ack field holds the next sequence number
it expects:

Example: START for a 10000-byte application (sequence 1), and the ack:

```
host:   c0 d1 4e 01 e0  03 00 00 00  04 00 00 00  00 00 00 00  00 00 00 00  10 27 00 00  9a b7 c0
           header       START        mode=app     SD size      BL size      app size     CRC16
device: c0 10 00 00 f0 c0                                                   ack = 2
```

## DFU packets

The payload starts with a u32 packet type:

| Type | Name | Payload after the type |
|---|---|---|
| 3 | START | u32 mode, u32 SoftDevice size, u32 bootloader size, u32 application size |
| 1 | INIT | init packet (see [package-formats.md](package-formats.md)) + `00 00` |
| 4 | DATA | up to 512 bytes of firmware |
| 5 | STOP | – |

Modes: 1 SoftDevice, 2 bootloader, 3 SoftDevice + bootloader, 4 application.

## Sequence and timing

The bootloader has no flow control for flash operations, so the host waits
after operations that erase or write flash. nrf-webflash uses the values of
adafruit-nrfutil:

1. START → wait `max(500 ms, (⌊size / 4096⌋ + 1) × 89.7 ms)` for the erase.
2. INIT.
3. DATA in 512-byte chunks; after packets 0, 8, 16, … wait 102.4 ms (time to
   write one 4 KiB page).
4. Wait 102.4 ms, then STOP. The bootloader validates the CRC16 from the
   init packet, activates the image and resets; the ack for STOP may not
   arrive.

Each packet waits up to 1 s for its ack and is retried up to three times.

## Running application instead of bootloader

If the device answers a DFU packet with printable text instead of an HCI
ack, it is running its application (a serial console). nrf-webflash stops
immediately with an explanatory error instead of retrying, and the guided
flow performs the 1200 bps touch beforehand unless the device is already
known to be in the bootloader.

## Resynchronisation

If the ack number is not `(seq + 1) % 8`, the packet was not accepted (for
example because an earlier session left the bootloader expecting another
sequence number). nrf-webflash then adopts the device's expected number and
resends. adafruit-nrfutil does not do this. **unverified** on hardware.

## Probing

There is no side-effect-free DFU request. nrf-webflash optionally sends a
reliable HCI packet with an empty payload and treats a valid ack as
evidence of a legacy bootloader. The DFU layer should ignore a payload too
short to contain a packet type; **unverified**, so the probe is opt-in.

## Entering the bootloader

Boards running the Adafruit Arduino core reset into the bootloader after a
1200 bps touch on their CDC port (see
[identification.md](identification.md#1200-bps-touch)); otherwise
double-tap reset.
