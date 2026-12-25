# MotoNav

A-to-B navigation for your phone and a round ESP32 display. Dark, taxi-yellow,
map-first PWA built with **React 18 + TypeScript + Vite + MapLibre GL**,
with a native iOS wrapper option for watch notifications and LAN display.

- **A → B routing (OSRM, free):** Bike / Car / Walk — pick a mode, then
  Directions, Start ride, or Share the path
- **3D heading-up navigation:** tilted pitch camera, turn pins, compass,
  speed + next-turn pills, auto re-route off-route / wrong-way
- **Nearby places** (fuel, food, parking, coffee, hotel, medical, EV, ATM)
  near you or along your route
- **Fuzzy search** (Photon + Nominatim race) with caching and timeouts
- **Drop pin / Save Home / Saved pins**, satellite view, dark + light themes
- **ESP32 round TFT live map:** phone renders 240×240 frames → the display
  (see `esp32-firmware/`)

## Develop

```bash
npm install
npm run dev      # local dev server
npm run build    # type-check + production build into dist/
npm run preview  # preview the production build
```

## Deploy (iPhone)

1. `npm run build`
2. Drag the **`dist/` folder** to <https://app.netlify.com/drop>
3. On iPhone, open the link in Safari (HTTPS required for GPS)
   → Share → **Add to Home Screen**

## ESP32 display

Firmware lives in `esp32-firmware/` (PlatformIO, GC9A01 240×240). See its
`platformio.ini` for wiring and `src/main.cpp` for the AP setup portal.
Note: Apple mixed-content rules mean the HTTPS-hosted app can't call the
ESP32's plain `http://` endpoint — the native (Capacitor) build handles that.

## Structure

- `src/App.tsx` — components, map wiring, navigation state machine
- `src/lib.ts` — geo math, search, OSRM routing, POIs
- `src/index.css` — design system (taxi-yellow on dark)
- `esp32-firmware/` — ESP32 round-TFT firmware