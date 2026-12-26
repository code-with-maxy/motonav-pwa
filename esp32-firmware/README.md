# FS Mini Nav — ESP32 round display firmware (BLE HUD + Wi-Fi frames)

Drives the 1.28" round 240x240 GC9A01 TFT from the MotoNav app in two ways:

1. **BikeNav-HUD over Bluetooth LE** (primary, no Wi-Fi needed)
   The MotoNav app (or the included Python test tool) connects to
   `BikeNav-HUD` and streams pose, route geometry, nearby roads and
   turn-by-turn navigation using the BikeNav GATT profile. This firmware
   renders the map/HUD itself on the round display.
2. **Wi-Fi JPEG frames** (original path)
   A client POSTs a 240x240 JPEG to `http://esp32-nav.local/frame`
   (or `http://<esp32-ip>/frame`). The firmware decodes and shows it.
   *Note: the `/frame` upload currently hangs the ESP32 (no panic log);
   root cause not yet isolated — BLE HUD is the working path.*

First boot with no saved Wi-Fi starts a setup AP `FS-Mini-Nav-Setup` at
`http://192.168.4.1` — join it from a phone and save hotspot credentials
once. BLE works regardless of Wi-Fi state.

## Wiring (GC9A01 module → ESP32 devkit)

```
VCC -> 3V3      GND -> GND
CS  -> GPIO5    DC  -> GPIO2
RST -> GPIO4    SDA/MOSI -> GPIO23
SCL/SCK -> GPIO18   BLK/backlight -> GPIO21
```

If your panel is an ST7789 240x240 instead, use the alternate env
(`pio run -e esp32dev-st7789 -t upload`).

> Display currently reports **blank/grey**: the GC9A01 controller is
> confirmed on the module, but the steady grey screen suggests the link to
> the panel (wiring, power, backlight) is not actually working — verify the
> boot self-test below with the physical panel.

## Build & flash

```bash
# PlatformIO (CLI) or the PlatformIO extension in VS Code:
pio run                              # build
pio run -t upload                    # flash to COM5 / your port
pio device monitor                   # serial at 115200
```

Firmware layout notes:

- `board_build.partitions = huge_app.csv` — BLE + Wi-Fi + TFT + JPEGDEC
  don't fit the default 1.25 MB app partition.
- Free RAM after radios is ~25–57 KB, so the 240x240 HUD cannot use a
  framebuffer sprite; it draws directly to the panel (~40 ms/frame).
- Redraw pacing: writes only schedule a redraw when the payload actually
  changed (pose delta, nav diff, polyline diff), and frames are gated to
  ≤ ~6 fps — a static screen stays perfectly still.
- `[platformio] default_envs = esp32dev` — plain `pio run -t upload`
  only flashes the GC9A01 build. Use `-e esp32dev-st7789` explicitly to
  flash the ST7789 variant (never leave that as the final flash on a
  GC9A01 panel!).

## Boot self-test (use it to check the panel)

Every boot flashes five solid fills — RED, GREEN, BLUE, WHITE, AMBER —
450 ms each, then proceeds to the wait screen. If the panel shows these
colors, the module + wiring + backlight are OK; a persistent grey/blank
screen means the panel link (pins/power/backlight) is broken regardless
of firmware.

## BikeNav-HUD GATT profile

Service `4fafc201-1fb5-459e-8fcc-c5c9c331914b`, all characteristics
writable (Write / WriteNR, WriteOpen):

| Characteristic | UUID | Payload |
|---|---|---|
| Pose | `beb5483e-36e1-4688-b7f5-ea07361b26a8` | 14 B: i32 lat E6, i32 lon E6, u16 heading·10, u16 speed·10 (km/h), u16 accuracy·10 |
| Navigation | `e3223119-9445-4e96-a4a1-85358c4046a2` | 18 B base + street + optional 0xA1 extension (see `src/ble/protocol.ts`) |
| Route polyline | `1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e` | chunked, seq-0 header = anchor + count |
| Nearby roads | `9a8ca9ef-e43f-4157-9fee-c37a3d7dc12d` | same chunk format as route |

Polyline chunk format: `seq u8` (0 = header: i32 anchorLat E6, i32
anchorLon E6, u16 count), then int16 x,y metres relative to the anchor.
`-32768,-32768` separates independent runs. Writing a new seq-0 restarts
the transfer; nothing else (nav/pose) is affected.

Nav icon codes: 0 straight, 1–6 left/right/slight/sharp, 7 u-turn,
8 arrive, 9 roundabout, 255 no-route (clear).

## Testing the BLE HUD from a PC

```bash
pip install bleak
cd tools
python ble_hud_test.py --scan-only      # find device
python ble_hud_test.py                  # full synthetic ride (all use cases)
python ble_hud_test.py --address <addr> # skip scan
python ble_hud_test.py --quick          # pose + nav + route only
```

You should see, on serial: `[ble] connected ...`, route/roads anchors and
counts, `[hud] frame #N drawn in ... ms`, and disconnect → re-advertising.

The PWA side is covered by `npm run build` + `npm run test:ble`
(109 protocol/geo/engine/link checks, in `scripts/ble-selftest.ts`).

## App side (MotoNav)

- `src/ble/` — TypeScript port of the BikeNav BLE HUD: link queue,
  transport (web `requestDevice` chooser / native scan), protocol, geo,
  HUD engine.
- Capacitor shell added (`appId ai.fsminivnav.app`, `appName FS Mini Nav`):
  - `android/` generated and synced; BLE permissions already in the
    manifest (BLUETOOTH_SCAN/CONNECT, legacy BLUETOOTH(_ADMIN) ≤ API 30,
    ACCESS_FINE_LOCATION ≤ API 30).
  - `ios/` generated; needs macOS/Xcode + CocoaPods to build.
  - Building the Android APK requires the Android SDK (not installed on
    this machine): open `android/` in Android Studio and run
    `gradlew assembleDebug`, or install the SDK + cmdline-tools.
  - BLE requires the native shell — the web PWA can only connect over
    Web Bluetooth from a desktop Chrome at a secure origin (localhost).