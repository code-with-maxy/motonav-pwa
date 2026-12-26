// FS Mini Nav — ESP32 round-TFT display firmware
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
static const uint16_t MAX_POLY_POINTS = 512;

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

static const uint16_t C_BG = 0x0000;     // black map background
static const uint16_t C_CARD = 0x10A3;   // deep slate card (slightly lighter)
static const uint16_t C_ROAD = 0x6B6D;   // light grey road lines
static const uint16_t C_ROUTE = 0xFFC0;  // bright amber route
static const uint16_t C_TEXT = 0xFFFF;
static const uint16_t C_MUTED = 0xBDF7;

static const float MAP_SCALE = 0.30f;    // pixels per metre
static const int RIDER_X = 120;
static const int RIDER_Y = 152;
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
          g.drawLine((int)lroundf(ax), (int)lroundf(ay), (int)lroundf(bx), (int)lroundf(by), color);
        }
      }
    }
    px = bx; py = by; pen = true;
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
static void drawManeuver(G &g, int cx, int cy, float s, int icon, uint16_t col, uint16_t bg) {
  const float w = s * 0.34f;
  (void)w;  // plain 1px lines: kept only to preserve call signatures
  (void)bg;
  auto px = [&](float x) { return cx + x * s; };
  auto py = [&](float y) { return cy + y * s; };
  auto leg = [&](float x0, float y0, float x1, float y1, float) {
    if (fabsf(x0 - x1) < 0.001f && fabsf(y0 - y1) < 0.001f) return;
    g.drawWideLine(px(x0), py(y0), px(x1), py(y1), 2.0f, col, bg);
  };
  auto head = [&](float tx, float ty, float dx, float dy) {
    float len = sqrtf(dx * dx + dy * dy);
    if (len < 1e-6f) return;
    dx /= len; dy /= len;
    float hl = 0.62f, hw = 0.52f;
    float bx = tx - dx * hl, by = ty - dy * hl;
    float nx = -dy, ny = dx;
    g.fillTriangle(px(tx), py(ty), px(bx + nx * hw), py(by + ny * hw), px(bx - nx * hw), py(by - ny * hw), col);
  };

  switch (icon) {
    case 1:  // left
      leg(0.42f, 0.86f, 0.42f, -0.30f, w);
      leg(0.42f, -0.30f, -0.25f, -0.30f, w);
      head(-0.95f, -0.30f, -1, 0);
      break;
    case 2:  // right
      leg(-0.42f, 0.86f, -0.42f, -0.30f, w);
      leg(-0.42f, -0.30f, 0.25f, -0.30f, w);
      head(0.95f, -0.30f, 1, 0);
      break;
    case 3:  // slight left
      leg(0.42f, 0.86f, 0.42f, 0.10f, w);
      leg(0.42f, 0.10f, 0.0f, -0.44f, w);
      head(-0.30f, -0.86f, -0.6f, -0.8f);
      break;
    case 4:  // slight right
      leg(-0.42f, 0.86f, -0.42f, 0.10f, w);
      leg(-0.42f, 0.10f, 0.0f, -0.44f, w);
      head(0.30f, -0.86f, 0.6f, -0.8f);
      break;
    case 5:  // sharp left
      leg(0.38f, 0.86f, 0.38f, -0.26f, w);
      leg(0.38f, -0.26f, -0.245f, 0.245f, w);
      head(-0.64f, 0.64f, -0.707f, 0.707f);
      break;
    case 6:  // sharp right
      leg(-0.38f, 0.86f, -0.38f, -0.26f, w);
      leg(-0.38f, -0.26f, 0.245f, 0.245f, w);
      head(0.64f, 0.64f, 0.707f, 0.707f);
      break;
    case 7: {  // u-turn
      leg(0.40f, 0.86f, 0.40f, -0.10f, w);
      float prevx = 0.40f, prevy = -0.10f;
      for (int i = 1; i <= 10; i++) {
        float a = 3.14159265f * (float)i / 10.0f;
        float x = 0.40f * cosf(a), y = -0.10f - 0.40f * sinf(a);
        leg(prevx, prevy, x, y, w);
        prevx = x; prevy = y;
      }
      leg(-0.40f, -0.10f, -0.40f, 0.34f, w);
      head(-0.40f, 0.92f, 0, 1);
      break;
    }
    case 8: {  // arrival: chequered flag
      leg(-0.32f, 0.86f, -0.32f, -0.86f, w * 0.8f);
      const float x0 = -0.22f, y0 = -0.86f, cw = 0.36f, ch = 0.36f;
      for (int r = 0; r < 2; r++) {
        for (int c = 0; c < 3; c++) {
          uint16_t cc = ((r + c) & 1) ? bg : col;
          int rx = (int)lroundf(px(x0 + c * cw)), ry = (int)lroundf(py(y0 + r * ch));
          int rw = (int)lroundf(px(x0 + (c + 1) * cw)) - rx + 1;
          int rh = (int)lroundf(py(y0 + (r + 1) * ch)) - ry;
          g.fillRect(rx, ry, rw, rh, cc);
        }
      }
      break;
    }
    case 9: {  // roundabout
      const float r = 0.46f;
      float prevx = 0.0f, prevy = -r;
      for (int i = 1; i <= 20; i++) {
        float a = -1.5707963f + 6.2831853f * (float)i / 20.0f;
        float x = r * cosf(a), y = r * sinf(a);
        leg(prevx, prevy, x, y, w * 0.72f);
        prevx = x; prevy = y;
      }
      leg(0.20f, -0.42f, 0.40f, -0.64f, w * 0.72f);
      head(0.74f, -0.98f, 0.6f, -0.6f);
      break;
    }
    default:  // 0: straight ahead / depart
      leg(0.0f, 0.86f, 0.0f, -0.36f, w);
      head(0.0f, -0.94f, 0, -1);
      break;
  }
}

template <typename G>
static void drawRider(G &g) {
  const int x = RIDER_X, y = RIDER_Y;
  // Classic navigation marker: solid upward arrow with a short tail shaft.
  g.fillTriangle(x, y - 17, x - 14, y + 11, x + 14, y + 11, C_TEXT);
  g.fillRect(x - 4, y + 11, 8, 8, C_TEXT);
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

  /* ---- map layer: roads, then route (cased), then destination + rider ---- */
  if (havePose) {
    if (v.roads.valid && v.roads.count > 0) {
      MapFrame f = frameFor(v.roads, v.pose.lat, v.pose.lon, cosH, sinH);
      strokePoly(g, v.roads, f, 1.6f, C_ROAD, false);
    }
    if (active && v.route.valid && v.route.count > 0) {
      MapFrame f = frameFor(v.route, v.pose.lat, v.pose.lon, cosH, sinH);
      strokePoly(g, v.route, f, 7.0f, C_BG, true);
      strokePoly(g, v.route, f, 4.2f, C_ROUTE, true);
    }
    if (active && (v.nav.destLat != 0 || v.nav.destLon != 0)) {
      float dx = 0.0f, dy = 0.0f;
      projectAbs(v.nav.destLat, v.nav.destLon, v.pose.lat, v.pose.lon, cosH, sinH, dx, dy);
      if (dx > 8.0f && dx < 232.0f && dy > 8.0f && dy < 232.0f) {
        int ix = (int)lroundf(dx), iy = (int)lroundf(dy);
        g.fillSmoothCircle(ix, iy, 7, C_BG, C_BG);
        g.fillSmoothCircle(ix, iy, 5, C_TEXT, C_TEXT);
        g.fillSmoothCircle(ix, iy, 2, C_ROUTE, C_TEXT);
      }
    }
    drawRider(g);
  }

  /* ---- next-turn card ---- */
  if (active) {
    const int cardX = 54, cardY = 26, cardW = 132, cardH = 80;
    g.fillRoundRect(cardX, cardY, cardW, cardH, 18, C_CARD);
    drawManeuver(g, 88, 56, 19.0f, (int)v.nav.icon, C_TEXT, C_CARD);

    char dist[16];
    formatNextDistance(v.nav.nextDistance, dist, sizeof(dist));
    g.setTextFont(4);
    if (g.textWidth(dist) > 72) {
      // Drop the space first, then fall back to the small font for odd values.
      char compact[16];
      size_t w = 0;
      for (size_t i = 0; dist[i] && w + 1 < sizeof(compact); i++) {
        if (dist[i] != ' ') compact[w++] = dist[i];
      }
      compact[w] = 0;
      if (g.textWidth(compact) <= 72) {
        drawCentered(g, compact, 148, 54, 4, C_TEXT, C_CARD);
      } else {
        drawCentered(g, dist, 148, 54, 2, C_TEXT, C_CARD);
      }
    } else {
      drawCentered(g, dist, 148, 54, 4, C_TEXT, C_CARD);
    }

    char row[48];
    formatRemainingRow(v.nav.remaining, v.nav.etaMinutes, row, sizeof(row));
    String rowFit = fitText(g, String(row), 2, 122);
    drawCentered(g, rowFit.c_str(), 120, 89, 2, C_MUTED, C_CARD);

    if (v.nav.street[0]) {
      String s = fitText(g, String(v.nav.street), 2, 156);
      g.setTextFont(2);
      int tw = g.textWidth(s);
      int pw = tw + 26;
      if (pw > 184) pw = 184;
      g.fillRoundRect(120 - pw / 2, 112, pw, 22, 11, C_CARD);
      drawCentered(g, s.c_str(), 120, 123, 2, C_TEXT, C_CARD);
    }
  } else if (havePose) {
    g.fillRoundRect(51, 36, 138, 28, 14, C_CARD);
    drawCentered(g, "No route planned", 120, 50, 2, C_TEXT, C_CARD);
  }

  if (!havePose) {
    drawCentered(g, "Waiting for GPS...", 120, 138, 2, C_MUTED, C_BG);
  }

  /* ---- speed pill ---- */
  if (havePose) {
    g.fillRoundRect(68, 174, 104, 48, 14, C_CARD);
    char sp[8];
    snprintf(sp, sizeof(sp), "%d", (int)((v.pose.speed10 + 5) / 10));
    drawCentered(g, sp, 102, 198, 4, C_TEXT, C_CARD);
    drawCentered(g, "km/h", 149, 199, 2, C_MUTED, C_CARD);
  }
}

/* =========================================================================
 *  Screens: waiting / frame / HUD state
 * ========================================================================= */

enum ScreenMode { SCREEN_WAIT, SCREEN_HUD, SCREEN_FRAME };
static ScreenMode screenMode = SCREEN_WAIT;
static String gWaitL1, gWaitL2;
static bool gWaitingShown = false;
static uint32_t lastBleMs = 0;
static uint32_t lastHudDrawMs = 0;
static bool hudNeedsDraw = false;
static bool hadBleData = false;
static bool hudSpriteReady = false;
static bool hudSprite8bit = false;

static void showWait(const String &line1, const String &line2, bool force) {
  if (!force && gWaitingShown && line1 == gWaitL1 && line2 == gWaitL2) return;
  gWaitL1 = line1;
  gWaitL2 = line2;
  gWaitingShown = true;
  tft.fillScreen(TFT_BLACK);
  tft.setTextWrap(false);
  tft.setTextDatum(MC_DATUM);
  tft.setTextFont(4);
  tft.setTextColor(TFT_WHITE, TFT_BLACK);
  tft.drawString("FS Mini Nav", 120, 84);
  tft.setTextFont(2);
  tft.setTextColor(C_ROUTE, TFT_BLACK);
  tft.drawString(line1, 120, 126);
  tft.setTextColor(TFT_WHITE, TFT_BLACK);
  tft.drawString(line2, 120, 150);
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
  gWaitingShown = false;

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
  "<title>FS Mini Nav setup</title>"
  "<style>body{font-family:system-ui;margin:24px;color:#111}input{width:100%;padding:12px;margin:8px 0 16px;border:1px solid #bbb;border-radius:8px;font-size:16px}button{background:#14181d;color:#fff;border:0;padding:13px 20px;border-radius:10px;font-size:16px;width:100%}</style>"
  "<h2>FS Mini Nav — Wi-Fi setup</h2>"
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
                    "<title>FS Mini Nav display</title><body style='font-family:system-ui;margin:24px'>"
                    "<h2>FS Mini Nav display</h2><p>IP: " + ip + "</p><p>Frames received: " +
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
  Serial.println("\nFS Mini Nav display starting...");

  tft.init();
  tft.setRotation(0);
  tft.fillScreen(TFT_BLACK);

  // Boot-time display self-test: solid fills so a wiring/power fault is easy
  // to spot. If the panel stays grey/blank through all five, the wiring to
  // the module (or its power/backlight) is wrong, not the HUD code.
  Serial.println("[tft] self-test: RED");
  tft.fillScreen(TFT_RED);
  delay(450);
  Serial.println("[tft] self-test: GREEN");
  tft.fillScreen(TFT_GREEN);
  delay(450);
  Serial.println("[tft] self-test: BLUE");
  tft.fillScreen(TFT_BLUE);
  delay(450);
  Serial.println("[tft] self-test: WHITE");
  tft.fillScreen(TFT_WHITE);
  delay(450);
  tft.fillScreen(C_ROUTE);  // amber
  delay(450);
  Serial.println("[tft] self-test done");
  tft.fillScreen(TFT_BLACK);

  showWait("Starting...", "", true);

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
      gWaitingShown = false;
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
      gWaitingShown = false;
    }
  }

  /* 3. Drive the active screen. */
  switch (screenMode) {
    case SCREEN_FRAME:
      // Fall back to the waiting screen when frames stop and BLE is quiet.
      if (now - lastFrameShownMs > 10000 && !(hadBleData && sBleConnected && now - lastBleMs < 10000)) {
        screenMode = SCREEN_WAIT;
        gWaitingShown = false;
      }
      break;

    case SCREEN_HUD:
      if (!sBleConnected && (lastBleMs == 0 || now - lastBleMs > 3000)) {
        screenMode = SCREEN_WAIT;
        gWaitingShown = false;
      } else if (hudNeedsDraw && now - lastHudDrawMs >= 150) {
        drawHudToScreen();
        lastHudDrawMs = now;
        hudNeedsDraw = false;
      }
      break;

    case SCREEN_WAIT:
    default: {
      String l1, l2;
      if (sBleConnected) {
        l1 = "Bluetooth connected";
        l2 = hadBleData ? "Waiting for GPS..." : "Open MotoNav to start";
      } else if (sBleReady) {
        l1 = HUD_DEVICE_NAME;
        l2 = wifiLine();
      } else {
        l1 = "Bluetooth unavailable";
        l2 = wifiLine();
      }
      if (l1.length() > 24) l1 = l1.substring(0, 24);
      if (l2.length() > 24) l2 = l2.substring(0, 24);
      showWait(l1, l2, false);
      break;
    }
  }

  delay(5);
}
