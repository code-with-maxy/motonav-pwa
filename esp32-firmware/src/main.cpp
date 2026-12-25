// FS Mini Nav — ESP32 round-TFT live map display
// ---------------------------------------------------------------
// The phone (FS Mini Nav app) renders the navigation map and POSTs a
// cropped 240x240 JPEG frame every ~1s to http://esp32-nav.local/frame
// (or http://<esp32-ip>/frame). This firmware decodes and shows it.
//
// First boot (no Wi-Fi saved): starts AP "FS-Mini-Nav-Setup".
// Join it from the phone, open http://192.168.4.1 and enter your
// iPhone Personal Hotspot name + password once. The ESP32 then joins
// the hotspot every boot (phone keeps cellular internet via hotspot).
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

TFT_eSPI tft = TFT_eSPI();
AsyncWebServer server(80);
Preferences prefs;

static std::vector<uint8_t> frameBuf;
static uint32_t lastFrameMs = 0;
static uint32_t frameCount = 0;
static bool showingWaiting = true;
static bool g_setupMode = false;
static DNSServer dnsServer;
static String savedSsid, savedPass;

static int drawJpgCallback(JPEGDRAW* pDraw) {
  tft.pushImage(pDraw->x, pDraw->y, pDraw->iWidth, pDraw->iHeight, pDraw->pPixels);
  return 1;
}

static void drawWaiting(const String& line1, const String& line2) {
  tft.fillScreen(TFT_BLACK);
  tft.setTextColor(TFT_WHITE, TFT_BLACK);
  tft.setTextDatum(MC_DATUM);
  tft.setTextFont(4);
  tft.drawString("FS Mini Nav", 120, 92);
  tft.setTextFont(2);
  tft.setTextColor(TFT_CYAN, TFT_BLACK);
  tft.drawString(line1, 120, 132);
  tft.setTextColor(TFT_WHITE, TFT_BLACK);
  tft.drawString(line2, 120, 156);
  showingWaiting = true;
}

static void drawFrame(const uint8_t* data, size_t len) {
  JPEGDEC jpeg;
  if (jpeg.openRAM((uint8_t*)data, (uint32_t)len, drawJpgCallback)) {
    jpeg.decode(0, 0, 0);
    jpeg.close();
    lastFrameMs = millis();
    frameCount++;
    showingWaiting = false;
  } else {
    Serial.printf("[frame] JPEG open failed (%u bytes)\n", (unsigned)len);
  }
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
  server.on("/", HTTP_GET, [setupMode](AsyncWebServerRequest* req) {
    Serial.printf("[portal] GET %s from %s\n", req->url().c_str(), req->client()->remoteIP().toString().c_str());
    if (setupMode) {
      AsyncWebServerResponse* resp = req->beginResponse(200, "text/html", SETUP_HTML);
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
  const char* captivePaths[] = {"/hotspot-detect.html", "/generate_204", "/connecttest.txt", "/success.txt", "/ncsi.txt", "/setup"};
  for (auto cp : captivePaths) {
    server.on(cp, HTTP_GET, [](AsyncWebServerRequest* req) {
      Serial.printf("[portal] captive probe %s -> redirect\n", req->url().c_str());
      req->redirect("http://192.168.4.1/");
    });
  }
  server.on("/ping", HTTP_GET, [](AsyncWebServerRequest* req) {
    req->send(200, "application/json", "{\"ok\":true}");
  });
  server.on("/save", HTTP_POST, [](AsyncWebServerRequest* req) {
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
    [](AsyncWebServerRequest* req) { req->send(200, "application/json", "{\"ok\":true}"); },
    nullptr,
    [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
      (void)req;
      if (index == 0) { frameBuf.clear(); if (total > 0 && total < 400000) frameBuf.reserve(total); }
      if (len > 0 && frameBuf.size() + len <= 400000) frameBuf.insert(frameBuf.end(), data, data + len);
      if (index + len >= total && frameBuf.size() > 1000) {
        drawFrame(frameBuf.data(), frameBuf.size());
      }
    });
  server.begin();
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\nFS Mini Nav display starting…");

  tft.init();
  tft.setRotation(0);
  tft.fillScreen(TFT_BLACK);

  prefs.begin("fsnav", false);
  savedSsid = prefs.getString("ssid", "");
  savedPass = prefs.getString("pass", "");
  prefs.end();

  bool connected = false;
  if (!savedSsid.isEmpty()) {
    drawWaiting("Connecting Wi-Fi…", savedSsid);
    WiFi.mode(WIFI_STA);
    WiFi.begin(savedSsid.c_str(), savedPass.c_str());
    uint32_t t0 = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) {
      delay(250);
      Serial.print(".");
    }
    Serial.println();
    connected = (WiFi.status() == WL_CONNECTED);
  }

  if (connected) {
    MDNS.begin("esp32-nav");
    Serial.printf("WiFi connected, IP %s — http://esp32-nav.local/frame\n", WiFi.localIP().toString().c_str());
    drawWaiting("Waiting for phone…", WiFi.localIP().toString());
    setupRoutes(false);
  } else {
    Serial.println("No Wi-Fi saved/failed — starting setup AP");
    WiFi.mode(WIFI_AP);
    WiFi.softAP("FS-Mini-Nav-Setup", "");
    g_setupMode = true;
    dnsServer.start(53, "*", WiFi.softAPIP());
    drawWaiting("Join FS-Mini-Nav-Setup", "Open 192.168.4.1");
    Serial.printf("Setup AP at http://%s\n", WiFi.softAPIP().toString().c_str());
    setupRoutes(true);
  }
}

void loop() {
  if (g_setupMode) dnsServer.processNextRequest();
  if (!showingWaiting && millis() - lastFrameMs > 10000) {
    String what = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : WiFi.softAPIP().toString();
    drawWaiting("Waiting for phone…", what);
  }
  delay(200);
}
