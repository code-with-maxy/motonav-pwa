// MotoNav — ESP32 round-TFT display firmware
// ---------------------------------------------------------------
// Two ways to show navigation on the 240x240 round display:
//
//  1. BikeNav-HUD (Bluetooth LE, no Wi-Fi needed)
//     The MotoNav app connects to "BikeNav-HUD" and streams pose, route
//     geometry, nearby roads and turn-by-turn navigation using the
//     BikeNav GATT profile. This firmware renders the map/HUD itself.
//
//  2. Wi-Fi frames (original path)
//     The phone POSTs a 240x240 JPEG to http://esp32-nav.local/frame
//     (or http://<esp32-ip>/frame). This firmware decodes and shows it.
//
// First boot (no Wi-Fi saved): starts AP "FS-Mini-Nav-Setup".
// Join it from the phone, open http://192.168.4.1 and enter your
// hotspot name + password once. BLE works regardless of Wi-Fi state.
//
// Display wiring (GC9A01 1.28" 240x240 module) — see platformio.ini:
//   VCC->3V3 GND->GND CS->GPIO5 DC->GPIO2 RST->GPIO4
//   SDA(MOSI)->GPIO23 SCL(SCK)->GPIO18 BLK->GPIO21

#include <Arduino.h>
#include <WiFi.h>
#include <ESPAsyncWebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <DNSServer.h>
#include <TFT_eSPI.h>
#include <JPEGDEC.h>
#include <BLE.h>
#include <math.h>
#include "hudArrow.h"
#include "rubik21.h"
#include "rubik13.h"
#include "rubik15.h"
#include "rubik10.h"

TFT_eSPI tft = TFT_eSPI();
TFT_eSprite hudSprite = TFT_eSprite(&tft);
AsyncWebServer server(80);
Preferences prefs;

static std::vector<uint8_t> frameBuf;        // filled by the HTTP task
static std::vector<uint8_t> frameReadyBuf;   // handed to loop() for decoding
static volatile bool framePending = false;
static portMUX_TYPE frameMux = portMUX_INITIALIZER_UNLOCKED;
static uint32_t lastFrameShownMs = 0;
static uint32_t frameCount = 0;
static bool g_setupMode = false;
static DNSServer dnsServer;
static String savedSsid, savedPass;

/* =========================================================================
 *  BikeNav-HUD BLE profile (same UUIDs / byte layout as the BikeNav app)
 * ========================================================================= */

static const char *HUD_DEVICE_NAME = "BikeNav-HUD";
static const char *HUD_UUID_SERVICE = "4fafc201-1fb5-459e-8fcc-c5c9c331914b";
static const char *HUD_UUID_POSE    = "beb5483e-36e1-4688-b7f5-ea07361b26a8";
static const char *HUD_UUID_ROUTE   = "1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e";
static const char *HUD_UUID_ROADS   = "9a8ca9ef-e43f-4157-9fee-c37a3d7dc12d";
static const char *HUD_UUID_NAV     = "e3223119-9445-4e96-a4a1-85358c4046a2";

static const int16_t BREAK_POINT = -32768;
static const uint8_t NO_ROUTE_ICON = 255;
static const uint16_t MAX_POLY_POINTS = 704;

struct HudPose {
  bool valid = false;
  int32_t lat = 0;          // degrees * 1e6
  int32_t lon = 0;          // degrees * 1e6
  uint16_t heading10 = 0;   // degrees * 10
  uint16_t speed10 = 0;     // km/h * 10
  uint16_t accuracy10 = 0;  // metres * 10
};

struct HudNav {
  bool valid = false;
  uint8_t icon = NO_ROUTE_ICON;
  uint16_t nextDistance = 0;   // metres
  uint32_t remaining = 0;      // metres
  uint16_t etaMinutes = 0;
  int32_t destLat = 0;
  int32_t destLon = 0;
  char street[48];
  bool hasExtension = false;
  char nextStop[32];
  uint16_t nextStopDistance = 0;
  uint8_t routeProgress = 0;
  uint16_t averageSpeed10 = 0;
  uint8_t speedLimit = 0;
};

// A polyline in int16 local metres relative to (anchorLat, anchorLon),
// with (BREAK_POINT, BREAK_POINT) separating independent runs.
struct HudPoly {
  bool valid = false;
  bool active = false;       // staging state only
  uint16_t expected = 0;     // staging state only
  uint16_t seqNext = 0;      // staging state only
  int32_t anchorLat = 0;
  int32_t anchorLon = 0;
  uint16_t count = 0;
  int16_t xs[MAX_POLY_POINTS];
  int16_t ys[MAX_POLY_POINTS];
};

struct HudView {
  HudPose pose;
  HudNav nav;
  HudPoly route;
  HudPoly roads;
};

static HudPose sPose;
static HudNav sNav;
static HudPoly sRoute, sRoads;             // committed data (guarded by sHudLock)
static HudPoly sRouteStage, sRoadsStage;   // only touched by the BLE host task
static HudView gView;                      // loop-task snapshot
static SemaphoreHandle_t sHudLock = nullptr;
static volatile bool sHudDirty = false;
static volatile bool sBleConnected = false;
static volatile bool sBleReady = false;
static volatile uint32_t sBleEvents = 0;

static BLECharacteristic chrPose, chrNav, chrRoute, chrRoads;

static inline uint16_t hrdU16(const uint8_t *p) {
  return (uint16_t)p[0] | ((uint16_t)p[1] << 8);
}
static inline int16_t hrdI16(const uint8_t *p) {
  return (int16_t)hrdU16(p);
}
static inline uint32_t hrdU32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline int32_t hrdI32(const uint8_t *p) {
  return (int32_t)hrdU32(p);
}

/* ---------- BLE write callbacks (run on the BLE host task) ---------- */

static void onPoseWrite(BLECharacteristic c, const BLEConnInfo &conn) {
  (void)conn;
  size_t len = 0;
  const uint8_t *p = c.getValue(&len);
  if (!p || len < 14) return;
  const int32_t nLat = hrdI32(p), nLon = hrdI32(p + 4);
  const uint16_t nHead = hrdU16(p + 8), nSpeed = hrdU16(p + 10);

  xSemaphoreTake(sHudLock, portMAX_DELAY);
  bool changed = !sPose.valid || nHead != sPose.heading10 || nSpeed != sPose.speed10 ||
                 sPose.lat != nLat || sPose.lon != nLon;
  if (changed && sPose.valid && nHead == sPose.heading10) {
    // Heading-up map: a small move barely shifts the screen. Skip the redraw
    // unless the rider moved ~2px or more, so hover/stationary fixes don't flash.
    double dLat = (double)(nLat - sPose.lat) * 1e-6;
    double dLon = (double)(nLon - sPose.lon) * 1e-6;
    double dm = hypot(dLat * 111194.93, dLon * 111194.93 * cos(sPose.lat * 1e-6 * 0.017453292519943295));
    if (dm * 0.30 < 3.0) changed = false;  // 0.30 = MAP_SCALE px/m; skip sub-3px nudges
  }
  sPose.valid = true;
  sPose.lat = nLat;
  sPose.lon = nLon;
  sPose.heading10 = nHead;
  sPose.speed10 = nSpeed;
  sPose.accuracy10 = hrdU16(p + 12);
  xSemaphoreGive(sHudLock);
  if (changed) sHudDirty = true;
}

static void onNavWrite(BLECharacteristic c, const BLEConnInfo &conn) {
  (void)conn;
  size_t len = 0;
  const uint8_t *p = c.getValue(&len);
  if (!p || len < 18) return;

  static HudNav n;  // only touched by the BLE host task
  memset(&n, 0, sizeof(n));
  n.valid = true;
  n.icon = p[0];
  n.nextDistance = hrdU16(p + 1);
  n.remaining = hrdU32(p + 3);
  n.etaMinutes = hrdU16(p + 7);
  n.destLat = hrdI32(p + 9);
  n.destLon = hrdI32(p + 13);
  uint8_t nameLen = p[17];
  if ((size_t)nameLen > len - 18) nameLen = (uint8_t)(len - 18);
  if (nameLen > sizeof(n.street) - 1) nameLen = sizeof(n.street) - 1;
  memcpy(n.street, p + 18, nameLen);
  n.street[nameLen] = 0;

  size_t ext = 18 + (size_t)p[17];
  if (ext + 2 <= len && p[ext] == 0xa1) {
    uint8_t rawStopLen = p[ext + 1];
    size_t metrics = ext + 2 + (size_t)rawStopLen;
    if (metrics + 6 <= len) {
      n.hasExtension = true;
      uint8_t stopLen = rawStopLen;
      if (stopLen > sizeof(n.nextStop) - 1) stopLen = sizeof(n.nextStop) - 1;
      memcpy(n.nextStop, p + ext + 2, stopLen);
      n.nextStop[stopLen] = 0;
      n.nextStopDistance = hrdU16(p + metrics);
      n.routeProgress = p[metrics + 2];
      n.averageSpeed10 = hrdU16(p + metrics + 3);
      n.speedLimit = p[metrics + 5];
    }
  }

  xSemaphoreTake(sHudLock, portMAX_DELAY);
  const bool changed = !sNav.valid || memcmp(&sNav, &n, sizeof(HudNav)) != 0;
  sNav = n;
  xSemaphoreGive(sHudLock);
  if (changed) sHudDirty = true;
}

static void commitPoly(HudPoly &dst, HudPoly &stage) {
  xSemaphoreTake(sHudLock, portMAX_DELAY);
  bool changed = dst.valid != stage.valid || dst.count != stage.count ||
                 dst.anchorLat != stage.anchorLat || dst.anchorLon != stage.anchorLon;
  if (!changed && stage.valid && stage.count > 0) {
    changed = memcmp(dst.xs, stage.xs, sizeof(int16_t) * stage.count) != 0 ||
              memcmp(dst.ys, stage.ys, sizeof(int16_t) * stage.count) != 0;
  }
  memcpy(&dst, &stage, sizeof(HudPoly));
  xSemaphoreGive(sHudLock);
  if (changed) sHudDirty = true;
}

/**
 * Parses one polyline chunk. Sequence 0 carries the anchor and total point
 * count; later chunks only carry points. Returns true when a complete
 * polyline is ready to be committed. A new sequence 0 always restarts the
 * staging buffer, so a superseded transfer cannot corrupt the next one.
 */
static bool parsePolyChunk(HudPoly &stage, const uint8_t *p, size_t len) {
  if (!p || len < 1) return false;
  uint8_t seq = p[0];

  if (seq == 0) {
    if (len < 11) return false;
    stage.valid = false;
    stage.active = false;
    stage.anchorLat = hrdI32(p + 1);
    stage.anchorLon = hrdI32(p + 5);
    stage.expected = hrdU16(p + 9);
    stage.count = 0;
    stage.seqNext = 1;
    size_t body = len - 11;
    if (body % 4 != 0) return false;
  } else {
    if (!stage.active || seq != stage.seqNext) {
      stage.active = false;  // lost a chunk: drop this transfer, keep old data
      return false;
    }
    if ((len - 1) % 4 != 0) {
      stage.active = false;
      return false;
    }
  }

  size_t start = (seq == 0) ? 11 : 1;
  for (size_t off = start; off + 4 <= len; off += 4) {
    if (stage.count < MAX_POLY_POINTS) {
      stage.xs[stage.count] = hrdI16(p + off);
      stage.ys[stage.count] = hrdI16(p + off + 2);
      stage.count++;
    }
  }

  if (stage.count >= stage.expected) {
    stage.valid = true;
    stage.active = false;
    return true;
  }
  stage.seqNext = (uint16_t)(seq + 1);
  stage.active = true;
  return false;
}

static void onRouteWrite(BLECharacteristic c, const BLEConnInfo &conn) {
  (void)conn;
  size_t len = 0;
  const uint8_t *p = c.getValue(&len);
  if (parsePolyChunk(sRouteStage, p, len)) {
    commitPoly(sRoute, sRouteStage);
    Serial.printf("[ble] route: anchor %.5f,%.5f  %u/%u points\n",
                  sRoute.anchorLat / 1e6, sRoute.anchorLon / 1e6,
                  (unsigned)sRoute.count, (unsigned)sRoute.expected);
  }
}

static void onRoadsWrite(BLECharacteristic c, const BLEConnInfo &conn) {
  (void)conn;
  size_t len = 0;
  const uint8_t *p = c.getValue(&len);
  if (parsePolyChunk(sRoadsStage, p, len)) {
    commitPoly(sRoads, sRoadsStage);
    Serial.printf("[ble] roads: anchor %.5f,%.5f  %u/%u points\n",
                  sRoads.anchorLat / 1e6, sRoads.anchorLon / 1e6,
                  (unsigned)sRoads.count, (unsigned)sRoads.expected);
  }
}

static void setupBle() {
  sHudLock = xSemaphoreCreateMutex();
  if (!sHudLock) {
    Serial.println("[ble] mutex allocation failed");
    return;
  }

  BTStatus st = BLE.begin(HUD_DEVICE_NAME);
  if (!st) {
    Serial.printf("[ble] init failed: %s\n", st.toString());
    return;
  }
  BLE.setMTU(517);  // preferred ATT MTU; clients still negotiate their own

  BLEServer srv = BLE.createServer();
  if (!srv) {
    Serial.println("[ble] server creation failed");
    return;
  }

  srv.onConnect([](BLEServer s, const BLEConnInfo &conn) {
    (void)s;
    sBleConnected = true;
    sBleEvents = sBleEvents + 1;
    Serial.printf("[ble] connected: %s (MTU %u)\n",
                  conn.getAddress().toString().c_str(), (unsigned)conn.getMTU());
  });
  srv.onDisconnect([](BLEServer s, const BLEConnInfo &conn, uint8_t reason) {
    (void)conn;
    sBleConnected = false;
    sBleEvents = sBleEvents + 1;
    Serial.printf("[ble] disconnected (reason 0x%02x) — advertising again\n", reason);
    s.startAdvertising();
  });

  BLEUUID serviceUuid(HUD_UUID_SERVICE);
  BLEService svc = srv.createService(serviceUuid);
  if (!svc) {
    Serial.println("[ble] service creation failed");
    return;
  }

  BLEProperty props = BLEProperty::Write | BLEProperty::WriteNR;
  BLEPermission perm = BLEPermission::WriteOpen;
  chrPose  = svc.createCharacteristic(BLEUUID(HUD_UUID_POSE), props, perm);
  chrNav   = svc.createCharacteristic(BLEUUID(HUD_UUID_NAV), props, perm);
  chrRoute = svc.createCharacteristic(BLEUUID(HUD_UUID_ROUTE), props, perm);
  chrRoads = svc.createCharacteristic(BLEUUID(HUD_UUID_ROADS), props, perm);
  if (!chrPose || !chrNav || !chrRoute || !chrRoads) {
    Serial.println("[ble] characteristic creation failed");
    return;
  }

  chrPose.onWrite(onPoseWrite);
  chrNav.onWrite(onNavWrite);
  chrRoute.onWrite(onRouteWrite);
  chrRoads.onWrite(onRoadsWrite);

  BTStatus sst = srv.start();
  if (!sst) {
    Serial.printf("[ble] server start failed: %s\n", sst.toString());
    return;
  }

  BLEAdvertising adv = BLE.getAdvertising();
  BLEUUID advUuid(HUD_UUID_SERVICE);
  adv.addServiceUUID(advUuid);
  adv.setName(HUD_DEVICE_NAME);
  adv.setScanResponse(true);
  BTStatus ast = adv.start();
  if (!ast) {
    Serial.printf("[ble] advertising start failed: %s\n", ast.toString());
    return;
  }
  sBleReady = true;
  Serial.printf("[ble] advertising as %s (free heap %u)\n", HUD_DEVICE_NAME, (unsigned)ESP.getFreeHeap());
}

/* =========================================================================
 *  HUD rendering (240x240 round display)
 * ========================================================================= */

static const uint16_t C_BG = 0x08C5;         // deep navy map (#0E1B2D)
static const uint16_t C_CARD = 0x1968;       // raised badge / surface (#1B2C42)
static const uint16_t C_PILL = 0x1127;       // subtle speed pill (#15263A)
static const uint16_t C_ROAD = 0x8D17;       // major road, light blue-grey (#8FA3B8)
static const uint16_t C_ROAD_MINOR = 0x4B72; // minor street mesh (#4A6E92)
static const uint16_t C_ROUTE = 0xFE22;      // bold yellow route (#FFC61A)
static const uint16_t C_ROUTE_DONE = 0x6BF2; // travelled part behind the rider (#6B7C92 grey)
static const uint16_t C_TEXT = 0xFFFF;
static const uint16_t C_MUTED = 0x9D99;      // muted blue-grey (#9FB3C8)

// Alpha-blend a foreground colour over the map background for anti-aliased
// bitmaps (rider arrow). Values are RGB565.
static inline uint16_t blend565(uint16_t fg, uint16_t bg, uint8_t a) {
  if (a == 0) return bg;
  if (a >= 250) return fg;
  uint32_t r = ((((fg >> 11) & 31) * a) + (((bg >> 11) & 31) * (255 - a))) / 255;
  uint32_t g = ((((fg >> 5) & 63) * a) + (((bg >> 5) & 63) * (255 - a))) / 255;
  uint32_t b = (((fg & 31) * a) + ((bg & 31) * (255 - a))) / 255;
  return (uint16_t)((r << 11) | (g << 5) | b);
}

template <typename G>
static void drawArrowMask(G &g, int ox, int oy, uint16_t color) {
  for (int j = 0; j < HUD_ARROW_H; j++) {
    for (int i = 0; i < HUD_ARROW_W; i++) {
      uint8_t a = HUD_ARROW_ALPHA[j * HUD_ARROW_W + i];
      if (!a) continue;
      g.drawPixel(ox + i, oy + j, blend565(color, C_BG, a));
    }
  }
}

static const float MAP_SCALE = 0.30f;    // pixels per metre
static const int RIDER_X = 114;
static const int RIDER_Y = 156;
static const double HUD_DEG_RAD = 0.017453292519943295;
static const double HUD_EARTH_R = 6371000.0;

static float sProjX[MAX_POLY_POINTS];
static float sProjY[MAX_POLY_POINTS];

struct MapFrame {
  double rx;        // rider position in the polyline anchor's local metres
  double ry;
  float cosH;
  float sinH;
};

static MapFrame frameFor(const HudPoly &poly, int32_t posLatE6, int32_t posLonE6, float cosH, float sinH) {
  MapFrame f;
  double aLat = (double)poly.anchorLat * 1e-6 * HUD_DEG_RAD;
  f.rx = ((double)posLonE6 - (double)poly.anchorLon) * 1e-6 * HUD_DEG_RAD * HUD_EARTH_R * cos(aLat);
  f.ry = ((double)posLatE6 - (double)poly.anchorLat) * 1e-6 * HUD_DEG_RAD * HUD_EARTH_R;
  f.cosH = cosH;
  f.sinH = sinH;
  return f;
}

static void toScreen(const HudPoly &poly, uint16_t i, const MapFrame &f, float &sx, float &sy) {
  double east = (double)poly.xs[i] - f.rx;
  double north = (double)poly.ys[i] - f.ry;
  double right = east * f.cosH - north * f.sinH;
  double fwd = east * f.sinH + north * f.cosH;
  sx = RIDER_X + (float)(right * MAP_SCALE);
  sy = RIDER_Y - (float)(fwd * MAP_SCALE);
}

static void projectAbs(int32_t latE6, int32_t lonE6, int32_t posLatE6, int32_t posLonE6,
                       float cosH, float sinH, float &sx, float &sy) {
  double east = ((double)lonE6 - (double)posLonE6) * 1e-6 * HUD_DEG_RAD * HUD_EARTH_R * cos((double)posLatE6 * 1e-6 * HUD_DEG_RAD);
  double north = ((double)latE6 - (double)posLatE6) * 1e-6 * HUD_DEG_RAD * HUD_EARTH_R;
  double right = east * cosH - north * sinH;
  double fwd = east * sinH + north * cosH;
  sx = RIDER_X + (float)(right * MAP_SCALE);
  sy = RIDER_Y - (float)(fwd * MAP_SCALE);
}

// Liang–Barsky segment clip to a slightly padded screen box.
static bool clipSegment(float &x0, float &y0, float &x1, float &y1,
                        float xmin, float ymin, float xmax, float ymax) {
  float dx = x1 - x0, dy = y1 - y0;
  float t0 = 0.0f, t1 = 1.0f;
  const float p[4] = {-dx, dx, -dy, dy};
  const float q[4] = {x0 - xmin, xmax - x0, y0 - ymin, ymax - y0};
  for (int i = 0; i < 4; i++) {
    if (fabsf(p[i]) < 1e-6f) {
      if (q[i] < 0.0f) return false;
    } else {
      float r = q[i] / p[i];
      if (p[i] < 0.0f) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  float nx0 = x0 + t0 * dx, ny0 = y0 + t0 * dy;
  float nx1 = x0 + t1 * dx, ny1 = y0 + t1 * dy;
  x0 = nx0; y0 = ny0; x1 = nx1; y1 = ny1;
  return true;
}

template <typename G>
static void strokePoly(G &g, const HudPoly &poly, const MapFrame &f, float width, uint16_t color, bool aa = true) {
  if (!poly.valid || poly.count == 0) return;
  for (uint16_t i = 0; i < poly.count; i++) toScreen(poly, i, f, sProjX[i], sProjY[i]);
  bool pen = false;
  float px = 0.0f, py = 0.0f;
  for (uint16_t i = 0; i < poly.count; i++) {
    if (poly.xs[i] == BREAK_POINT && poly.ys[i] == BREAK_POINT) {
      pen = false;  // end of a run (separate road / gap)
      continue;
    }
    float bx = sProjX[i], by = sProjY[i];
    if (pen) {
      float ax = px, ay = py;
      if (clipSegment(ax, ay, bx, by, -10.0f, -10.0f, 250.0f, 250.0f)) {
        if (aa) {
          g.drawWideLine(ax, ay, bx, by, width, color, color);
        } else {
          // Plain rasterised line, optionally thick: draw parallel 1px lines
          // offset along the segment normal (cheap, crisp, no AA cost).
          int n = (int)lroundf(width);
          if (n < 1) n = 1;
          float dx = bx - ax, dy = by - ay;
          float len = sqrtf(dx * dx + dy * dy);
          if (n == 1 || len < 0.5f) {
            g.drawLine((int)lroundf(ax), (int)lroundf(ay), (int)lroundf(bx), (int)lroundf(by), color);
          } else {
            float nox = -dy / len, noy = dx / len;
            for (int k = 0; k < n; k++) {
              float off = (float)k - (float)(n - 1) * 0.5f;
              g.drawLine((int)lroundf(ax + nox * off), (int)lroundf(ay + noy * off),
                         (int)lroundf(bx + nox * off), (int)lroundf(by + noy * off), color);
            }
          }
        }
      }
    }
    px = bx; py = by; pen = true;
  }
}

template <typename G>
static void strokeRoutePart(G &g, const HudPoly &poly, const MapFrame &f, int i0, int i1,
                            float casingW, uint16_t casingCol, float lineW, uint16_t lineCol) {
  if (i0 > i1) return;
  for (int pass = 0; pass < 2; pass++) {
    const float w = pass == 0 ? casingW : lineW;
    const uint16_t col = pass == 0 ? casingCol : lineCol;
    float px = 0.0f, py = 0.0f;
    bool pen = false;
    for (int i = i0; i <= i1 && i < (int)poly.count; i++) {
      if (poly.xs[i] == BREAK_POINT && poly.ys[i] == BREAK_POINT) { pen = false; continue; }
      if (poly.xs[i] == -32767) continue;
      float sx = 0.0f, sy = 0.0f;
      toScreen(poly, (uint16_t)i, f, sx, sy);
      if (pen) {
        float ax = px, ay = py, bx = sx, by = sy;
        if (clipSegment(ax, ay, bx, by, -10.0f, -10.0f, 250.0f, 250.0f)) {
          g.drawWideLine(ax, ay, bx, by, w, col, col);
        }
      }
      px = sx; py = sy; pen = true;
    }
  }
}

static inline void clearTarget(TFT_eSPI &g, uint16_t color) {
  g.fillScreen(color);
}
static inline void clearTarget(TFT_eSprite &g, uint16_t color) {
  g.fillSprite(color);
}

template <typename G>
static void drawCentered(G &g, const char *s, int x, int y, uint8_t font, uint16_t fg, uint16_t bg) {
  g.setTextDatum(MC_DATUM);
  g.setTextFont(font);
  g.setTextColor(fg, bg);
  g.drawString(s, x, y);
}

template <typename G>
static String fitText(G &g, const String &text, uint8_t font, int maxWidth) {
  g.setTextFont(font);
  if (g.textWidth(text) <= maxWidth) return text;
  String t = text;
  while (t.length() > 1 && g.textWidth(t + "...") > maxWidth) t.remove(t.length() - 1);
  return t + "...";
}

/* ---------- vector manoeuvre icons (decoded from the nav icon byte) ---------- */

template <typename G>
static void drawPlainSeg(G &g, float ax, float ay, float bx, float by, int thickness, uint16_t color) {
  if (thickness < 1) thickness = 1;
  float dx = bx - ax, dy = by - ay;
  float len = sqrtf(dx * dx + dy * dy);
  if (thickness == 1 || len < 0.5f) {
    g.drawLine((int)lroundf(ax), (int)lroundf(ay), (int)lroundf(bx), (int)lroundf(by), color);
    return;
  }
  float nox = -dy / len, noy = dx / len;
  for (int k = 0; k < thickness; k++) {
    float off = (float)k - (float)(thickness - 1) * 0.5f;
    g.drawLine((int)lroundf(ax + nox * off), (int)lroundf(ay + noy * off),
               (int)lroundf(bx + nox * off), (int)lroundf(by + noy * off), color);
  }
}

/**
 * Road mesh with two weights: minor streets are a dim 1px slate mesh, major
 * roads a brighter 2px line (like the reference look). Class changes arrive as
 * off-screen marker points (-32767,-32767) major / (-32767,-32766) minor.
 */
template <typename G>
static void strokeRoads(G &g, const HudPoly &poly, const MapFrame &f) {
  if (!poly.valid || poly.count == 0) return;
  for (uint16_t i = 0; i < poly.count; i++) toScreen(poly, i, f, sProjX[i], sProjY[i]);
  bool pen = false, major = false;
  float px = 0.0f, py = 0.0f;
  for (uint16_t i = 0; i < poly.count; i++) {
    const int16_t xi = poly.xs[i], yi = poly.ys[i];
    if (xi == -32767 && (yi == -32767 || yi == -32766)) {
      major = (yi == -32767);
      pen = false;
      continue;
    }
    if (xi == BREAK_POINT && yi == BREAK_POINT) { pen = false; continue; }
    float bx = sProjX[i], by = sProjY[i];
    if (pen) {
      float ax = px, ay = py;
      if (clipSegment(ax, ay, bx, by, -10.0f, -10.0f, 250.0f, 250.0f)) {
        if (major) drawPlainSeg(g, ax, ay, bx, by, 2, C_ROAD);
        else        drawPlainSeg(g, ax, ay, bx, by, 1, C_ROAD_MINOR);
      }
    }
    px = bx; py = by; pen = true;
  }
}

/* ---------- curvy manoeuvre icons (rounded strokes + filled arrowheads) ---------- */

struct IconPath {
  float x[180];
  float y[180];
  int n;
};

static void iconBegin(IconPath &p, float x, float y) { p.n = 1; p.x[0] = x; p.y[0] = y; }

static void iconLine(IconPath &p, float x0, float y0, float x1, float y1) {
  const float dx = x1 - x0, dy = y1 - y0;
  const float len = sqrtf(dx * dx + dy * dy);
  int steps = (int)ceilf(len / 0.050f);
  if (steps < 1) steps = 1;
  for (int i = 1; i <= steps && p.n < 180; i++) {
    float t = (float)i / (float)steps;
    p.x[p.n] = x0 + dx * t;
    p.y[p.n] = y0 + dy * t;
    p.n++;
  }
}

// Angles in degrees: 0 = right, 90 = up, 180 = left, 270 = down (screen y grows downward).
static void iconArc(IconPath &p, float cx, float cy, float r, float a0, float a1) {
  const float span = (a1 - a0) * 0.017453292f;
  int steps = (int)ceilf(fabsf(span) * r / 0.050f);
  if (steps < 1) steps = 1;
  for (int i = 1; i <= steps && p.n < 180; i++) {
    float a = (a0 + (a1 - a0) * (float)i / (float)steps) * 0.017453292f;
    p.x[p.n] = cx + r * cosf(a);
    p.y[p.n] = cy - r * sinf(a);
    p.n++;
  }
}

// Draws the stroke as overlapping anti-aliased dots: a smooth rounded line with round caps.
template <typename G>
static void iconStroke(G &g, const IconPath &p, int cx, int cy, float s, uint16_t col) {
  for (int i = 0; i < p.n; i++) {
    int x = (int)lroundf(cx + p.x[i] * s);
    int y = (int)lroundf(cy + p.y[i] * s);
    g.fillSmoothCircle(x, y, 1, col, col);
  }
}

template <typename G>
static void iconHead(G &g, float tx, float ty, float dx, float dy, float s, uint16_t col) {
  const float len = sqrtf(dx * dx + dy * dy);
  if (len < 1e-5f) return;
  dx /= len; dy /= len;
  const float hl = 0.50f * s, hw = 0.40f * s;
  const float bx = tx - dx * hl, by = ty - dy * hl;
  const float nx = -dy, ny = dx;
  g.fillTriangle((int)lroundf(tx), (int)lroundf(ty),
                 (int)lroundf(bx + nx * hw), (int)lroundf(by + ny * hw),
                 (int)lroundf(bx - nx * hw), (int)lroundf(by - ny * hw), col);
}

/**
 * Turn icons like modern map apps: one continuous rounded stroke with a filled
 * triangular head. Codes match the HUD protocol:
 * 0 straight, 1 left, 2 right, 3 slight left, 4 slight right, 5 sharp left,
 * 6 sharp right, 7 u-turn, 8 arrive (flag), 9 roundabout.
 */
template <typename G>
static void drawManeuver(G &g, int cx, int cy, float s, int icon, uint16_t col, uint16_t bg) {
  (void)bg;
  IconPath p; p.n = 0;

  if (icon == 8) {  // arrival: chequered flag (small pictogram)
    auto px = [&](float x) { return cx + x * s; };
    auto py = [&](float y) { return cy + y * s; };
    g.drawLine((int)lroundf(px(-0.32f)), (int)lroundf(py(0.86f)), (int)lroundf(px(-0.32f)), (int)lroundf(py(-0.86f)), col);
    g.drawLine((int)lroundf(px(-0.28f)), (int)lroundf(py(0.86f)), (int)lroundf(px(-0.28f)), (int)lroundf(py(-0.86f)), col);
    const float x0 = -0.24f, y0 = -0.86f, cw = 0.36f, ch = 0.36f;
    for (int r = 0; r < 2; r++) {
      for (int c = 0; c < 3; c++) {
        if (((r + c) & 1) == 0) {
          int rx = (int)lroundf(px(x0 + c * cw)), ry = (int)lroundf(py(y0 + r * ch));
          int rw = (int)lroundf(px(x0 + (c + 1) * cw)) - rx;
          int rh = (int)lroundf(py(y0 + (r + 1) * ch)) - ry;
          g.fillRect(rx, ry, rw, rh, col);
        }
      }
    }
    return;
  }

  switch (icon) {
    case 1:  // left turn
      iconBegin(p, 0.36f, 0.86f);
      iconLine(p, 0.36f, 0.86f, 0.36f, 0.02f);
      iconArc(p, -0.02f, 0.02f, 0.38f, 0.0f, 90.0f);
      iconLine(p, -0.02f, -0.36f, -0.46f, -0.36f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx - 0.68f * s, cy - 0.36f * s, -1, 0, s, col);
      break;
    case 2:  // right turn
      iconBegin(p, -0.36f, 0.86f);
      iconLine(p, -0.36f, 0.86f, -0.36f, 0.02f);
      iconArc(p, 0.02f, 0.02f, 0.38f, 180.0f, 90.0f);
      iconLine(p, 0.02f, -0.36f, 0.46f, -0.36f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx + 0.68f * s, cy - 0.36f * s, 1, 0, s, col);
      break;
    case 3: {  // slight left (gentle bend, 45-degree exit)
      iconBegin(p, 0.30f, 0.86f);
      iconLine(p, 0.30f, 0.86f, 0.30f, 0.30f);
      iconArc(p, -0.05f, 0.30f, 0.35f, 0.0f, 45.0f);
      const float ex = -0.05f + 0.35f * 0.7071f, ey = 0.30f - 0.35f * 0.7071f;
      iconLine(p, ex, ey, ex - 0.46f, ey - 0.46f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx + (ex - 0.69f) * s, cy + (ey - 0.69f) * s, -0.7071f, -0.7071f, s, col);
      break;
    }
    case 4: {  // slight right
      iconBegin(p, -0.30f, 0.86f);
      iconLine(p, -0.30f, 0.86f, -0.30f, 0.30f);
      iconArc(p, 0.05f, 0.30f, 0.35f, 180.0f, 135.0f);
      const float ex = 0.05f - 0.35f * 0.7071f, ey = 0.30f - 0.35f * 0.7071f;
      iconLine(p, ex, ey, ex + 0.46f, ey - 0.46f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx + (ex + 0.69f) * s, cy + (ey - 0.69f) * s, 0.7071f, -0.7071f, s, col);
      break;
    }
    case 5:  // sharp left (hook curving down-left)
      iconBegin(p, 0.36f, 0.82f);
      iconLine(p, 0.36f, 0.82f, 0.36f, 0.02f);
      iconArc(p, 0.0f, 0.02f, 0.36f, 0.0f, 140.0f);
      iconLine(p, -0.276f, -0.211f, -0.404f, -0.057f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx - 0.56f * s, cy + 0.13f * s, -0.64f, 0.77f, s, col);
      break;
    case 6:  // sharp right (hook curving down-right)
      iconBegin(p, -0.36f, 0.82f);
      iconLine(p, -0.36f, 0.82f, -0.36f, 0.02f);
      iconArc(p, 0.0f, 0.02f, 0.36f, 180.0f, 40.0f);
      iconLine(p, 0.276f, -0.211f, 0.404f, -0.057f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx + 0.56f * s, cy + 0.13f * s, 0.64f, 0.77f, s, col);
      break;
    case 7:  // u-turn
      iconBegin(p, 0.36f, 0.86f);
      iconLine(p, 0.36f, 0.86f, 0.36f, 0.02f);
      iconArc(p, 0.0f, 0.02f, 0.36f, 0.0f, 180.0f);
      iconLine(p, -0.36f, 0.02f, -0.36f, 0.36f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx - 0.36f * s, cy + 0.62f * s, 0, 1, s, col);
      break;
    case 9:  // roundabout: ring with an exit arrow
      iconBegin(p, 0.0f, 0.86f);
      iconLine(p, 0.0f, 0.86f, 0.0f, 0.40f);
      iconArc(p, 0.0f, -0.02f, 0.42f, 270.0f, 510.0f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx - 0.42f * s, cy - 0.22f * s, -0.5f, 0.86f, s, col);
      break;
    default:  // 0: straight ahead / depart
      iconBegin(p, 0.0f, 0.86f);
      iconLine(p, 0.0f, 0.86f, 0.0f, -0.40f);
      iconStroke(g, p, cx, cy, s, col);
      iconHead(g, cx, cy - 0.68f * s, 0, -1, s, col);
      break;
  }
}

// Rotated arrowhead around the rider anchor: inverse-rotates each pixel and
// bilinearly samples the 36x36 alpha mask. `angle` is clockwise from straight up.
template <typename G>
static void drawRotatedArrow(G &g, int cx, int cy, float angle, uint16_t color) {
  const float ca = cosf(angle), sa = sinf(angle);
  const float half = (HUD_ARROW_W - 1) * 0.5f;
  const int R = 23;
  for (int v = -R; v <= R; v++) {
    for (int u = -R; u <= R; u++) {
      float su = u * ca + v * sa + half;
      float sv = -u * sa + v * ca + half;
      if (su < 0.0f || sv < 0.0f || su > HUD_ARROW_W - 1.0f || sv > HUD_ARROW_H - 1.0f) continue;
      int x0 = (int)su, y0 = (int)sv;
      float fx = su - x0, fy = sv - y0;
      int x1 = x0 + 1 < HUD_ARROW_W ? x0 + 1 : x0;
      int y1 = y0 + 1 < HUD_ARROW_H ? y0 + 1 : y0;
      float a00 = HUD_ARROW_ALPHA[y0 * HUD_ARROW_W + x0];
      float a10 = HUD_ARROW_ALPHA[y0 * HUD_ARROW_W + x1];
      float a01 = HUD_ARROW_ALPHA[y1 * HUD_ARROW_W + x0];
      float a11 = HUD_ARROW_ALPHA[y1 * HUD_ARROW_W + x1];
      float a = (a00 * (1.0f - fx) + a10 * fx) * (1.0f - fy) + (a01 * (1.0f - fx) + a11 * fx) * fy;
      if (a < 8.0f) continue;
      uint8_t ai = (uint8_t)(a > 255.0f ? 255.0f : a);
      g.drawPixel(cx + u, cy + v, blend565(color, C_BG, ai));
    }
  }
}

template <typename G>
static void drawRider(G &g, float angle = 0.0f) {
  // Navigation arrowhead like the app / reference, rotated to follow the route.
  // A 1px dark outline keeps it readable over roads and the yellow route line.
  drawRotatedArrow(g, RIDER_X - 1, RIDER_Y, angle, C_BG);
  drawRotatedArrow(g, RIDER_X + 1, RIDER_Y, angle, C_BG);
  drawRotatedArrow(g, RIDER_X, RIDER_Y - 1, angle, C_BG);
  drawRotatedArrow(g, RIDER_X, RIDER_Y + 1, angle, C_BG);
  drawRotatedArrow(g, RIDER_X, RIDER_Y, angle, C_TEXT);
}

/** Clockwise arrow angle (rad, 0 = up) so the arrow follows the route under the rider.
 *  bestIdxOut receives the index of the route segment nearest the rider (or -1). */
static float routeTangentIndex(const HudPoly &route, const MapFrame &f, int &bestIdxOut) {
  bestIdxOut = -1;
  if (!route.valid || route.count < 2) return 0.0f;
  float bestD = 1e12f;
  int bestI = -1;
  for (uint16_t i = 0; i + 1 < route.count; i++) {
    const int16_t x0 = route.xs[i], y0 = route.ys[i], x1 = route.xs[i + 1], y1 = route.ys[i + 1];
    if ((x0 == BREAK_POINT && y0 == BREAK_POINT) || (x1 == BREAK_POINT && y1 == BREAK_POINT)) continue;
    if (x0 == -32767 || x1 == -32767) continue;
    const float dx = (float)x1 - x0, dy = (float)y1 - y0;
    const float L2 = dx * dx + dy * dy;
    if (L2 < 0.5f) continue;
    float t = ((float)(f.rx - x0) * dx + (float)(f.ry - y0) * dy) / L2;
    if (t < 0.0f) t = 0.0f;
    if (t > 1.0f) t = 1.0f;
    const float ex = (float)x0 + dx * t - (float)f.rx;
    const float ey = (float)y0 + dy * t - (float)f.ry;
    const float d = ex * ex + ey * ey;
    if (d < bestD) { bestD = d; bestI = i; }
  }
  if (bestI < 0 || bestD > 120.0f * 120.0f) return 0.0f;  // rider far off the line: keep heading up
  bestIdxOut = bestI;
  const float dx = (float)route.xs[bestI + 1] - route.xs[bestI];
  const float dy = (float)route.ys[bestI + 1] - route.ys[bestI];
  const float right = dx * f.cosH - dy * f.sinH;
  const float fwd = dx * f.sinH + dy * f.cosH;
  return atan2f(right, fwd);
}

// North indicator placed on the rim in the heading-up map, like the round
// navigation displays in the reference screenshots. Skipped where it would
// collide with the turn card or the speed pill.
template <typename G>
static void drawCompassN(G &g, float cosH, float sinH) {
  (void)cosH; (void)sinH;
  // Compass badge pinned near the top of the dial, like the reference HUD.
  g.fillSmoothCircle(120, 62, 11, C_CARD, C_CARD);
  g.setTextDatum(MC_DATUM);
  g.setTextFont(2);
  g.setTextColor(C_TEXT, C_CARD);
  g.drawString("N", 120, 62);
}

/* ---------- text formatting for the HUD ---------- */

static void formatNextDistance(uint16_t metres, char *out, size_t n) {
  if (metres < 1000) {
    int m = (metres < 100) ? (((int)metres + 4) / 5) * 5 : (((int)metres + 9) / 10) * 10;
    if (m == 0 && metres > 0) m = 5;
    snprintf(out, n, "%d m", m);
  } else if (metres < 10000) {
    snprintf(out, n, "%.1f km", metres / 1000.0);
  } else {
    snprintf(out, n, "%.0f km", metres / 1000.0);
  }
}

static void formatRemainingRow(uint32_t metres, uint16_t eta, char *out, size_t n) {
  char rem[16], etaStr[16];
  if (metres < 1000) {
    snprintf(rem, sizeof(rem), "%u m", (unsigned)((metres + 5) / 10 * 10));
  } else if (metres < 10000) {
    snprintf(rem, sizeof(rem), "%.1f km", metres / 1000.0);
  } else {
    snprintf(rem, sizeof(rem), "%.0f km", metres / 1000.0);
  }
  if (eta >= 60) {
    snprintf(etaStr, sizeof(etaStr), "%uh %02um", (unsigned)(eta / 60), (unsigned)(eta % 60));
  } else {
    snprintf(etaStr, sizeof(etaStr), "%u min", (unsigned)eta);
  }
  snprintf(out, n, "%s | %s", rem, etaStr);
}

static String fitSmooth(const String &text, int maxWidth);

static inline bool routeActive(const HudView &v) {
  return v.nav.valid && v.nav.icon != NO_ROUTE_ICON;
}

template <typename G>
static void drawHudFrame(G &g, const HudView &v) {
  clearTarget(g, C_BG);
  g.setTextWrap(false);

  const bool havePose = v.pose.valid;
  const float headingDeg = havePose ? (v.pose.heading10 / 10.0f) : 0.0f;
  const float rad = headingDeg * (float)HUD_DEG_RAD;
  const float cosH = cosf(rad), sinH = sinf(rad);
  const bool active = routeActive(v);

  /* ---- map layer: street mesh, yellow route, destination, rider ---- */
  if (havePose) {
    if (v.roads.valid && v.roads.count > 0) {
      MapFrame f = frameFor(v.roads, v.pose.lat, v.pose.lon, cosH, sinH);
      strokeRoads(g, v.roads, f);
    }
    float arrowAngle = 0.0f;
    if (active && v.route.valid && v.route.count > 0) {
      MapFrame f = frameFor(v.route, v.pose.lat, v.pose.lon, cosH, sinH);
      int ri = -1;
      arrowAngle = routeTangentIndex(v.route, f, ri);
      const int last = (int)v.route.count - 1;
      if (ri > 0) {
        // travelled part behind the rider: muted grey so progress reads at a glance
        strokeRoutePart(g, v.route, f, 0, ri, 8.0f, C_BG, 5.5f, C_ROUTE_DONE);
        strokeRoutePart(g, v.route, f, ri, last, 9.0f, C_BG, 6.0f, C_ROUTE);
      } else {
        strokeRoutePart(g, v.route, f, 0, last, 9.0f, C_BG, 6.0f, C_ROUTE);
      }
    }
    if (active && (v.nav.destLat != 0 || v.nav.destLon != 0)) {
      float dx = 0.0f, dy = 0.0f;
      projectAbs(v.nav.destLat, v.nav.destLon, v.pose.lat, v.pose.lon, cosH, sinH, dx, dy);
      if (dx > 8.0f && dx < 232.0f && dy > 8.0f && dy < 232.0f) {
        int ix = (int)lroundf(dx), iy = (int)lroundf(dy);
        g.fillSmoothCircle(ix, iy, 6, C_BG, C_BG);
        g.fillSmoothCircle(ix, iy, 4, C_TEXT, C_TEXT);
        g.fillSmoothCircle(ix, iy, 2, C_ROUTE, C_TEXT);
      }
    }
    drawRider(g, arrowAngle);
  }

  /* ---- floating text: Rubik smooth, subtle shadow, mock layout ---- */
  // Left-middle: turn icon + distance. Bottom-centre: remaining | ETA.
  // Right-middle: speed stack. Rim: N compass orbiting toward true north.
  bool streetBig = false;

  if (active) {
    drawManeuver(g, 15, 120, 9.0f, (int)v.nav.icon, C_TEXT, C_BG);
  }

  // street label in the big font only when the whole name fits (no ellipsis)
  if (active && v.nav.street[0]) {
    tft.loadFont(RUBIK21);
    String st = String(v.nav.street);
    if (tft.textWidth(st) <= 96) {
      streetBig = true;
      tft.setTextDatum(MC_DATUM);
      tft.setTextColor(C_BG, C_BG);
      tft.drawString(st.c_str(), 157, 148);
      tft.setTextColor(C_TEXT, C_BG);
      tft.drawString(st.c_str(), 156, 147);
    }
    tft.unloadFont();
  }

  // medium font: distance (left) + speed number (right)
  tft.loadFont(RUBIK15);
  if (active) {
    char dist[16];
    formatNextDistance(v.nav.nextDistance, dist, sizeof(dist));
    String ds = fitSmooth(String(dist), 88);
    tft.setTextDatum(ML_DATUM);
    tft.setTextColor(C_BG, C_BG);
    tft.drawString(ds.c_str(), 32, 121);
    tft.setTextColor(C_TEXT, C_BG);
    tft.drawString(ds.c_str(), 31, 120);
  }
  if (havePose) {
    char sp[8];
    snprintf(sp, sizeof(sp), "%d", (int)((v.pose.speed10 + 5) / 10));
    tft.setTextDatum(MC_DATUM);
    tft.setTextColor(C_BG, C_BG);
    tft.drawString(sp, 216, 121);
    tft.setTextColor(C_TEXT, C_BG);
    tft.drawString(sp, 215, 120);
  }
  tft.unloadFont();

  // small font: ETA row, long street names, N compass, idle texts
  tft.loadFont(RUBIK13);
  if (active) {
    char row[48];
    formatRemainingRow(v.nav.remaining, v.nav.etaMinutes, row, sizeof(row));
    String rf = fitSmooth(String(row), 150);
    tft.setTextDatum(MC_DATUM);
    tft.setTextColor(C_BG, C_BG);
    tft.drawString(rf.c_str(), 121, 214);
    tft.setTextColor(C_TEXT, C_BG);
    tft.drawString(rf.c_str(), 120, 213);

    if (v.nav.street[0] && !streetBig) {
      String st = String(v.nav.street);  // full name, no ellipsis
      tft.setTextDatum(MC_DATUM);
      tft.setTextColor(C_BG, C_BG);
      tft.drawString(st.c_str(), 157, 148);
      tft.setTextColor(C_TEXT, C_BG);
      tft.drawString(st.c_str(), 156, 147);
    }
  } else if (havePose) {
    tft.setTextDatum(MC_DATUM);
    tft.setTextColor(C_MUTED, C_BG);
    tft.drawString("No route planned", 120, 96);
  }
  if (!havePose) {
    tft.setTextDatum(MC_DATUM);
    tft.setTextColor(C_MUTED, C_BG);
    tft.drawString("Waiting for GPS...", 120, 138);
  }
  if (havePose) {
    // compass badge: orbits near the rim to point at true north
    const float ncx = -sinH, ncy = -cosH;
    const int nbx = (int)lroundf(120.0f + ncx * 106.0f);
    const int nby = (int)lroundf(120.0f + ncy * 106.0f);
    tft.fillSmoothCircle(nbx, nby, 10, C_CARD, C_CARD);
    tft.setTextDatum(MC_DATUM);
    tft.setTextColor(C_TEXT, C_CARD);
    tft.drawString("N", nbx, nby);
  }
  tft.unloadFont();

  // tiny font: km/h unit under the speed number (right edge)
  if (havePose) {
    tft.loadFont(RUBIK10);
    tft.setTextDatum(MC_DATUM);
    tft.setTextColor(C_BG, C_BG);
    tft.drawString("km/h", 217, 136);
    tft.setTextColor(C_MUTED, C_BG);
    tft.drawString("km/h", 216, 135);
    tft.unloadFont();
  }
}

/* =========================================================================
 *  Screens: waiting / frame / HUD state
 * ========================================================================= */

enum ScreenMode { SCREEN_WAIT, SCREEN_HUD, SCREEN_FRAME };
static ScreenMode screenMode = SCREEN_WAIT;
static String gIdleKey;
static uint32_t lastBleMs = 0;
static uint32_t lastHudDrawMs = 0;
static bool hudNeedsDraw = false;
static bool hadBleData = false;
static bool hudSpriteReady = false;
static bool hudSprite8bit = false;

/* ---------- brand splash (pure black & white, like a minimal ride app) ---------- */

static const uint16_t C_BW_BG = 0x0000;     // pure black
static const uint16_t C_BW_TEXT = 0xFFFF;   // pure white
static const uint16_t C_BW_MUTED = 0x8C71;  // neutral grey for the quiet status line
static const uint16_t C_BW_PILL = 0x10C3;   // #15181D chip background
static const uint16_t C_BW_FAINT = 0x5ACB;  // dim grey footer hint

// Alpha mask bitmap (white ink over `bg`), with an optional opacity 0..255 so
// the splash can fade the mark in without needing a framebuffer.
template <typename G>
static void drawMaskAlpha(G &g, const uint8_t *mask, int w, int h, int ox, int oy,
                          uint16_t color, uint16_t bg, uint8_t opacity) {
  for (int j = 0; j < h; j++) {
    for (int i = 0; i < w; i++) {
      uint8_t a = mask[j * w + i];
      if (!a) continue;
      if (opacity < 255) a = (uint8_t)(((uint16_t)a * opacity) >> 8);
      if (!a) continue;
      g.drawPixel(ox + i, oy + j, blend565(color, bg, a));
    }
  }
}

// Truncates text with an ellipsis for the currently loaded smooth font.
static String fitSmooth(const String &text, int maxWidth) {
  if (tft.textWidth(text) <= maxWidth) return text;
  String t = text;
  while (t.length() > 1 && tft.textWidth(t + "...") > maxWidth) t.remove(t.length() - 1);
  return t + "...";
}

// Power-on animation: the navigation arrowhead rises and fades in, the MotoNav
// wordmark fades up under it, then a thin underline extends. Monochrome and
// quiet, roughly 1.6 s.
static void playBootSplash() {
  tft.setTextWrap(false);
  tft.fillScreen(C_BW_BG);

  const int ax = 120 - HUD_LOGO_W / 2;   // 78
  const int ay = 108 - HUD_LOGO_H / 2;   // 66

  // 1. arrowhead: fade in while rising ~10 px
  for (int f = 0; f <= 16; f++) {
    uint8_t op = (uint8_t)(f * 255 / 16);
    int dy = (10 * (16 - f)) / 16;
    tft.fillRect(ax - 2, ay - 12, HUD_LOGO_W + 4, HUD_LOGO_H + 18, C_BW_BG);
    drawMaskAlpha(tft, HUD_LOGO_ALPHA, HUD_LOGO_W, HUD_LOGO_H, ax, ay + dy, C_BW_TEXT, C_BW_BG, op);
    delay(18);
  }

  // 2. wordmark: stepped fade from black to white (Rubik, anti-aliased)
  const int wy = 176;
  tft.loadFont(RUBIK21);
  tft.setTextDatum(MC_DATUM);
  for (int f = 1; f <= 8; f++) {
    uint8_t op = (uint8_t)(f * 255 / 8);
    tft.fillRect(28, wy - 20, 184, 40, C_BW_BG);
    tft.setTextColor(blend565(C_BW_TEXT, C_BW_BG, op), C_BW_BG);
    tft.drawString("MotoNav", 120, wy);
    delay(28);
  }
  tft.unloadFont();

  // 3. thin underline: grows from the centre
  for (int w = 0; w <= 64; w += 8) {
    tft.fillRect(120 - w / 2, 203, w, 3, C_BW_TEXT);
    delay(16);
  }

  delay(650);
}

// Idle / waiting screen when no HUD is being drawn: small monochrome brand
// lock-up and one subtle status chip near the bottom (never a full page of
// raw text).
static void drawIdleScreen(const String &status, const String &hint) {
  String key = status + "|" + hint;
  if (gIdleKey == key) return;
  gIdleKey = key;

  tft.setTextWrap(false);
  tft.fillScreen(C_BW_BG);

  drawMaskAlpha(tft, HUD_ARROW_ALPHA, HUD_ARROW_W, HUD_ARROW_H,
                120 - HUD_ARROW_W / 2, 64, C_BW_TEXT, C_BW_BG, 255);

  tft.loadFont(RUBIK21);
  tft.setTextDatum(MC_DATUM);
  tft.setTextColor(C_BW_TEXT, C_BW_BG);
  tft.drawString("MotoNav", 120, 134);
  tft.unloadFont();

  // quiet status chip: dot + short text, muted grey on a dark pill
  tft.loadFont(RUBIK13);
  String txt = fitSmooth(status, 176);
  int tw = tft.textWidth(txt);
  int pw = tw + 34;
  if (pw > 212) pw = 212;
  const int px = 120 - pw / 2, py = 172;
  tft.fillRoundRect(px, py, pw, 26, 13, C_BW_PILL);
  tft.fillSmoothCircle(px + 14, py + 13, 3, C_BW_MUTED, C_BW_PILL);
  tft.setTextDatum(ML_DATUM);
  tft.setTextColor(C_BW_MUTED, C_BW_PILL);
  tft.drawString(txt.c_str(), px + 24, py + 13);

  if (hint.length()) {
    String h = fitSmooth(hint, 196);
    tft.setTextDatum(MC_DATUM);
    tft.setTextColor(C_BW_FAINT, C_BW_BG);
    tft.drawString(h.c_str(), 120, 214);
  }
  tft.unloadFont();
}

/* ---------- Wi-Fi frame (JPEG) path ---------- */

static int drawJpgCallback(JPEGDRAW *pDraw) {
  tft.pushImage(pDraw->x, pDraw->y, pDraw->iWidth, pDraw->iHeight, pDraw->pPixels);
  return 1;
}

// Decodes a complete JPEG frame. Runs in loop() only, so the TFT is never
// driven from two tasks at once.
static bool decodeFrame(const uint8_t *data, size_t len) {
  JPEGDEC jpeg;
  if (jpeg.openRAM((uint8_t *)data, (uint32_t)len, drawJpgCallback)) {
    jpeg.decode(0, 0, 0);
    jpeg.close();
    return true;
  }
  Serial.printf("[frame] JPEG open failed (%u bytes)\n", (unsigned)len);
  return false;
}

static void drawHudToScreen() {
  uint32_t t0 = millis();
  xSemaphoreTake(sHudLock, portMAX_DELAY);
  gView.pose = sPose;
  gView.nav = sNav;
  gView.route = sRoute;
  gView.roads = sRoads;
  xSemaphoreGive(sHudLock);

  if (hudSpriteReady) {
    drawHudFrame(hudSprite, gView);
    hudSprite.pushSprite(0, 0);
  } else {
    drawHudFrame(tft, gView);
  }
  gIdleKey = "";

  static uint32_t hudDrawCount = 0;
  static uint32_t hudWorstMs = 0;
  uint32_t dt = millis() - t0;
  if (dt > hudWorstMs) hudWorstMs = dt;
  hudDrawCount++;
  if (hudDrawCount == 1 || hudDrawCount % 25 == 0) {
    Serial.printf("[hud] frame #%u drawn in %u ms (worst %u, sprite %d, heap %u, pose %d nav %d icon %u route %u/%u roads %u/%u)\n",
                  (unsigned)hudDrawCount, (unsigned)dt, (unsigned)hudWorstMs, hudSpriteReady ? 1 : 0,
                  (unsigned)ESP.getFreeHeap(), gView.pose.valid ? 1 : 0, gView.nav.valid ? 1 : 0,
                  (unsigned)gView.nav.icon, (unsigned)gView.route.count, (unsigned)gView.route.expected,
                  (unsigned)gView.roads.count, (unsigned)gView.roads.expected);
  }
}

/* ---------- Wi-Fi portal + non-blocking connection state machine ---------- */

enum WifiState { WSTATE_IDLE, WSTATE_CONNECTING, WSTATE_STA, WSTATE_AP };
static WifiState wifiState = WSTATE_IDLE;
static uint32_t wifiT0 = 0;

static String wifiLine() {
  if (wifiState == WSTATE_AP) return "Join FS-Mini-Nav-Setup";
  if (WiFi.status() == WL_CONNECTED) return "Wi-Fi " + WiFi.localIP().toString();
  if (wifiState == WSTATE_CONNECTING) return "Wi-Fi connecting...";
  return "Wi-Fi setup portal";
}

static const char SETUP_HTML[] =
  "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
  "<title>MotoNav setup</title>"
  "<style>body{font-family:system-ui;margin:24px;color:#111}input{width:100%;padding:12px;margin:8px 0 16px;border:1px solid #bbb;border-radius:8px;font-size:16px}button{background:#14181d;color:#fff;border:0;padding:13px 20px;border-radius:10px;font-size:16px;width:100%}</style>"
  "<h2>MotoNav — Wi-Fi setup</h2>"
  "<p>Enter your <b>iPhone Personal Hotspot</b> name and password. "
  "The display will connect to it on every boot.</p>"
  "<form method='POST' action='/save'>"
  "<label>Hotspot name (SSID)</label><input name='ssid' required>"
  "<label>Hotspot password</label><input name='pass' type='password' required>"
  "<button type='submit'>Save &amp; restart</button></form>";

static void setupRoutes(bool setupMode) {
  server.on("/", HTTP_GET, [setupMode](AsyncWebServerRequest *req) {
    Serial.printf("[portal] GET %s from %s\n", req->url().c_str(), req->client()->remoteIP().toString().c_str());
    if (setupMode) {
      AsyncWebServerResponse *resp = req->beginResponse(200, "text/html", SETUP_HTML);
      resp->addHeader("Cache-Control", "no-store");
      req->send(resp);
    } else {
      String ip = WiFi.localIP().toString();
      String html = "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
                    "<title>MotoNav display</title><body style='font-family:system-ui;margin:24px'>"
                    "<h2>MotoNav display</h2><p>IP: " + ip + "</p><p>Frames received: " +
                    String(frameCount) + "</p><p>Send frames from the app to http://" + ip + "/frame</p></body>";
      req->send(200, "text/html", html);
    }
  });
  const char *captivePaths[] = {"/hotspot-detect.html", "/generate_204", "/connecttest.txt", "/success.txt", "/ncsi.txt", "/setup"};
  for (auto cp : captivePaths) {
    server.on(cp, HTTP_GET, [](AsyncWebServerRequest *req) {
      Serial.printf("[portal] captive probe %s -> redirect\n", req->url().c_str());
      req->redirect("http://192.168.4.1/");
    });
  }
  server.on("/ping", HTTP_GET, [](AsyncWebServerRequest *req) {
    req->send(200, "application/json", "{\"ok\":true}");
  });
  server.on("/status", HTTP_GET, [](AsyncWebServerRequest *req) {
    char buf[224];
    xSemaphoreTake(sHudLock, portMAX_DELAY);
    bool pose = sPose.valid, nav = sNav.valid, route = sRoute.valid, roads = sRoads.valid;
    uint8_t icon = sNav.icon;
    unsigned routePts = sRoute.count, roadPts = sRoads.count;
    xSemaphoreGive(sHudLock);
    snprintf(buf, sizeof(buf),
             "{\"ok\":true,\"ble\":%s,\"connected\":%s,\"pose\":%s,\"nav\":%s,\"icon\":%u,"
             "\"route\":%u,\"roads\":%u,\"frames\":%u}",
             sBleReady ? "true" : "false", sBleConnected ? "true" : "false",
             pose ? "true" : "false", nav ? "true" : "false", (unsigned)icon,
             route ? routePts : 0u, roads ? roadPts : 0u, (unsigned)frameCount);
    req->send(200, "application/json", buf);
  });
  server.on("/save", HTTP_POST, [](AsyncWebServerRequest *req) {
    String ssid = req->getParam("ssid", true)->value();
    String pass = req->getParam("pass", true)->value();
    prefs.begin("fsnav", false);
    prefs.putString("ssid", ssid);
    prefs.putString("pass", pass);
    prefs.end();
    req->send(200, "text/html", "<meta name=viewport content='width=device-width,initial-scale=1'><body style='font-family:system-ui;margin:24px'><h2>Saved.</h2><p>Restarting and joining your hotspot…</p></body>");
    delay(600);
    ESP.restart();
  });
  server.on("/frame", HTTP_POST,
    [](AsyncWebServerRequest *req) { req->send(200, "application/json", "{\"ok\":true}"); },
    nullptr,
    [](AsyncWebServerRequest *req, uint8_t *data, size_t len, size_t index, size_t total) {
      (void)req;
      // Runs on the AsyncTCP task: only collect bytes here, decode in loop().
      if (index == 0) {
        frameBuf.clear();
        if (total > 0 && total < 400000) frameBuf.reserve(total);
      }
      if (len > 0 && frameBuf.size() + len <= 400000) frameBuf.insert(frameBuf.end(), data, data + len);
      if (index + len >= total && frameBuf.size() > 1000) {
        portENTER_CRITICAL(&frameMux);
        if (!framePending) {
          frameReadyBuf.swap(frameBuf);
          framePending = true;
        }
        portEXIT_CRITICAL(&frameMux);
        frameBuf.clear();
      }
    });
  server.begin();
}

static void startSetupAp() {
  WiFi.disconnect(true);
  WiFi.mode(WIFI_AP);
  WiFi.softAP("FS-Mini-Nav-Setup", "");
  g_setupMode = true;
  dnsServer.start(53, "*", WiFi.softAPIP());
  wifiState = WSTATE_AP;
  Serial.printf("[wifi] setup AP \"FS-Mini-Nav-Setup\" at http://%s\n", WiFi.softAPIP().toString().c_str());
  setupRoutes(true);
}

static void startWifi() {
  if (savedSsid.isEmpty()) {
    Serial.println("[wifi] no saved network — starting setup AP");
    startSetupAp();
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.begin(savedSsid.c_str(), savedPass.c_str());
  wifiState = WSTATE_CONNECTING;
  wifiT0 = millis();
  Serial.printf("[wifi] connecting to \"%s\"...\n", savedSsid.c_str());
}

static void serviceWifi() {
  if (wifiState == WSTATE_CONNECTING) {
    if (WiFi.status() == WL_CONNECTED) {
      wifiState = WSTATE_STA;
      MDNS.begin("esp32-nav");
      Serial.printf("[wifi] connected, IP %s — http://esp32-nav.local/frame\n", WiFi.localIP().toString().c_str());
      setupRoutes(false);
    } else if (millis() - wifiT0 > 15000) {
      Serial.println("[wifi] saved network unavailable — starting setup AP");
      startSetupAp();
    }
  }
  if (wifiState == WSTATE_AP) dnsServer.processNextRequest();
}

/* =========================================================================
 *  setup / loop
 * ========================================================================= */

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\nMotoNav display starting...");

  tft.init();
  tft.setRotation(0);
  tft.fillScreen(C_BW_BG);

  // Power-on brand animation (monochrome), then radios come up while the
  // final frame is held; loop() switches to the idle screen once ready.
  playBootSplash();
  gIdleKey = "";

  prefs.begin("fsnav", false);
  savedSsid = prefs.getString("ssid", "");
  savedPass = prefs.getString("pass", "");
  prefs.end();

  Serial.printf("[boot] free heap before radios: %u\n", (unsigned)ESP.getFreeHeap());
  setupBle();
  startWifi();
  Serial.printf("[boot] free heap after radios: %u\n", (unsigned)ESP.getFreeHeap());

  // Full-screen 16-bit sprite for flicker-free HUD frames; if RAM is too
  // tight fall back to an 8-bit sprite and finally to drawing directly.
  hudSprite.setColorDepth(16);
  if (hudSprite.createSprite(240, 240) != nullptr) {
    hudSpriteReady = true;
    hudSprite8bit = false;
    Serial.println("[hud] 16-bit sprite ready");
  } else {
    hudSprite.setColorDepth(8);
    if (hudSprite.createSprite(240, 240) != nullptr) {
      hudSpriteReady = true;
      hudSprite8bit = true;
      Serial.println("[hud] 8-bit sprite ready (RAM fallback)");
    } else {
      hudSpriteReady = false;
      Serial.println("[hud] sprite allocation failed — drawing directly");
    }
  }
  Serial.printf("[boot] free heap after display buffer: %u\n", (unsigned)ESP.getFreeHeap());
}

void loop() {
  serviceWifi();
  uint32_t now = millis();

  /* 1. Decode a Wi-Fi frame in this task (never in the HTTP task). */
  if (framePending) {
    bool ok = decodeFrame(frameReadyBuf.data(), frameReadyBuf.size());
    portENTER_CRITICAL(&frameMux);
    frameReadyBuf.clear();
    framePending = false;
    portEXIT_CRITICAL(&frameMux);
    if (ok) {
      frameCount++;
      lastFrameShownMs = millis();
      screenMode = SCREEN_FRAME;
      gIdleKey = "";
      Serial.printf("[frame] shown #%u\n", (unsigned)frameCount);
    }
  }

  /* 2. New data from the BLE HUD profile always (re)activates the HUD. */
  if (sHudDirty) {
    sHudDirty = false;
    hudNeedsDraw = true;
    lastBleMs = now;
    hadBleData = true;
    if (screenMode != SCREEN_HUD) {
      screenMode = SCREEN_HUD;
      gIdleKey = "";
    }
  }

  /* 3. Drive the active screen. */
  switch (screenMode) {
    case SCREEN_FRAME:
      // Fall back to the waiting screen when frames stop and BLE is quiet.
      if (now - lastFrameShownMs > 10000 && !(hadBleData && sBleConnected && now - lastBleMs < 10000)) {
        screenMode = SCREEN_WAIT;
        gIdleKey = "";
      }
      break;

    case SCREEN_HUD:
      if (!sBleConnected && (lastBleMs == 0 || now - lastBleMs > 3000)) {
        screenMode = SCREEN_WAIT;
        gIdleKey = "";
      } else if (hudNeedsDraw && now - lastHudDrawMs >= 150) {
        drawHudToScreen();
        lastHudDrawMs = now;
        hudNeedsDraw = false;
      }
      break;

    case SCREEN_WAIT:
    default: {
      String status, hint;
      if (sBleConnected) {
        status = hadBleData ? "Waiting for GPS..." : "Open MotoNav to start";
      } else if (sBleReady) {
        status = "Bluetooth not connected";
        if (wifiState == WSTATE_AP) hint = "Wi-Fi setup: FS-Mini-Nav-Setup";
      } else {
        status = "Bluetooth unavailable";
      }
      drawIdleScreen(status, hint);
      break;
    }
  }

  delay(5);
}
