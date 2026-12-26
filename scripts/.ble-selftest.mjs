// src/ble/geo.ts
var EARTH_RADIUS = 6371e3;
var toRadians = (degrees) => degrees * Math.PI / 180;
var BREAK_POINT = -32768;
var clampInt16 = (value) => Math.max(-32767, Math.min(32767, Math.round(value)));
function haversine(a, b) {
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat ** 2 + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * sinLon ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}
function toLocal(anchor, point) {
  return {
    x: toRadians(point.lon - anchor.lon) * EARTH_RADIUS * Math.cos(toRadians(anchor.lat)),
    y: toRadians(point.lat - anchor.lat) * EARTH_RADIUS
  };
}
function segmentDistance(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop();
    let maxDistance = 0;
    let maxIndex = -1;
    for (let i = start + 1; i < end; i += 1) {
      const distance = segmentDistance(points[i], points[start], points[end]);
      if (distance > maxDistance) {
        maxDistance = distance;
        maxIndex = i;
      }
    }
    if (maxIndex !== -1 && maxDistance > tolerance) {
      keep[maxIndex] = 1;
      stack.push([start, maxIndex], [maxIndex, end]);
    }
  }
  return points.filter((_, index) => keep[index]);
}
function projectOnRoute(coords, cumulative, position) {
  if (!coords.length) return { distance: Infinity, index: 0, progress: 0 };
  if (coords.length === 1) {
    return {
      distance: haversine(position, { lon: coords[0][0], lat: coords[0][1] }),
      index: 0,
      progress: 0
    };
  }
  const scaleX = 111320 * Math.cos(position.lat * Math.PI / 180);
  const scaleY = 111320;
  let best = { distance: Infinity, index: 0, progress: 0 };
  let ax = (coords[0][0] - position.lon) * scaleX;
  let ay = (coords[0][1] - position.lat) * scaleY;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const bx = (coords[i + 1][0] - position.lon) * scaleX;
    const by = (coords[i + 1][1] - position.lat) * scaleY;
    const sx = bx - ax;
    const sy = by - ay;
    const lengthSquared = sx * sx + sy * sy;
    const t = lengthSquared ? Math.max(0, Math.min(1, -(ax * sx + ay * sy) / lengthSquared)) : 0;
    const distance = Math.hypot(ax + t * sx, ay + t * sy);
    if (distance < best.distance) {
      const c0 = cumulative[i] ?? 0;
      const c1 = cumulative[i + 1] ?? c0;
      best = { distance, index: i, progress: c0 + t * (c1 - c0) };
    }
    ax = bx;
    ay = by;
  }
  return best;
}

// src/ble/protocol.ts
var UUID = {
  service: "4fafc201-1fb5-459e-8fcc-c5c9c331914b",
  pose: "beb5483e-36e1-4688-b7f5-ea07361b26a8",
  route: "1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e",
  roads: "9a8ca9ef-e43f-4157-9fee-c37a3d7dc12d",
  nav: "e3223119-9445-4e96-a4a1-85358c4046a2"
};
var NO_ROUTE = 255;
function alloc(length) {
  const bytes = new Uint8Array(length);
  return { bytes, view: new DataView(bytes.buffer) };
}
function asciiBytes(value) {
  const text = String(value ?? "").replace(/[^\x20-\x7e]/g, "");
  const bytes = [];
  for (let i = 0; i < text.length; i += 1) bytes.push(text.charCodeAt(i) & 255);
  return bytes;
}
function finiteNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
function encodePose({
  lat,
  lon,
  heading = 0,
  speedKmh,
  accuracyMeters = 0
}) {
  const { bytes, view } = alloc(14);
  const normalizedHeading = (finiteNumber(heading) % 360 + 360) % 360 * 10;
  view.setInt32(0, Math.round(finiteNumber(lat) * 1e6), true);
  view.setInt32(4, Math.round(finiteNumber(lon) * 1e6), true);
  view.setUint16(8, Math.min(3599, Math.round(normalizedHeading)) >>> 0, true);
  view.setUint16(10, Math.min(65535, Math.max(0, Math.round(finiteNumber(speedKmh) * 10))) >>> 0, true);
  const accuracyDecimeters = Number.isFinite(accuracyMeters) && accuracyMeters > 0 ? Math.min(65535, Math.round(accuracyMeters * 10)) : 0;
  view.setUint16(12, accuracyDecimeters, true);
  return bytes;
}
function encodeNavigation({
  icon,
  nextDistance,
  remaining,
  etaMinutes,
  destination,
  street = "",
  nextStop = "",
  nextStopDistance = 0,
  routeProgress = 0,
  averageSpeedKmh = 0,
  speedLimitKmh = 0
}, payloadSize) {
  const nameBytes = asciiBytes(street);
  const stopBytes = asciiBytes(nextStop);
  const hasExtension = payloadSize >= 26;
  const textBudget = Math.max(0, payloadSize - 26);
  const maxNameLength = Math.max(0, Math.min(24, hasExtension ? Math.ceil(textBudget / 2) : payloadSize - 18));
  const nameLength = Math.min(maxNameLength, nameBytes.length);
  const stopNameLength = hasExtension ? Math.min(24, stopBytes.length, Math.max(0, textBudget - nameLength)) : 0;
  const extensionLength = hasExtension ? 8 + stopNameLength : 0;
  const { bytes, view } = alloc(18 + nameLength + extensionLength);
  view.setUint8(0, clamp(Math.round(finiteNumber(icon)), 0, 255));
  view.setUint16(1, clamp(Math.round(finiteNumber(nextDistance)), 0, 65535), true);
  view.setUint32(3, Math.max(0, Math.round(finiteNumber(remaining))), true);
  view.setUint16(7, clamp(Math.round(finiteNumber(etaMinutes)), 0, 65535), true);
  view.setInt32(9, Math.round(finiteNumber(destination?.lat) * 1e6), true);
  view.setInt32(13, Math.round(finiteNumber(destination?.lon) * 1e6), true);
  view.setUint8(17, nameLength);
  for (let i = 0; i < nameLength; i += 1) bytes[18 + i] = nameBytes[i];
  if (hasExtension) {
    const extensionOffset = 18 + nameLength;
    view.setUint8(extensionOffset, 161);
    view.setUint8(extensionOffset + 1, stopNameLength);
    for (let i = 0; i < stopNameLength; i += 1) {
      bytes[extensionOffset + 2 + i] = stopBytes[i];
    }
    const metricsOffset = extensionOffset + 2 + stopNameLength;
    view.setUint16(metricsOffset, clamp(Math.round(finiteNumber(nextStopDistance)), 0, 65535), true);
    view.setUint8(metricsOffset + 2, clamp(Math.round(finiteNumber(routeProgress)), 0, 100));
    view.setUint16(metricsOffset + 3, clamp(Math.round(finiteNumber(averageSpeedKmh) * 10), 0, 65535), true);
    view.setUint8(metricsOffset + 5, clamp(Math.round(finiteNumber(speedLimitKmh)), 0, 255));
  }
  return bytes;
}
function chunkPolyline(anchor, points, payloadSize) {
  const chunks = [];
  let pointIndex = 0;
  let sequence = 0;
  while (pointIndex < points.length || sequence === 0) {
    const firstChunk = sequence === 0;
    const headerLength = firstChunk ? 11 : 1;
    const pointsPerChunk = Math.max(1, Math.floor((payloadSize - headerLength) / 4));
    const count = Math.min(pointsPerChunk, points.length - pointIndex);
    const { bytes, view } = alloc(headerLength + count * 4);
    view.setUint8(0, sequence & 255);
    if (firstChunk) {
      view.setInt32(1, Math.round(finiteNumber(anchor.lat) * 1e6), true);
      view.setInt32(5, Math.round(finiteNumber(anchor.lon) * 1e6), true);
      view.setUint16(9, clamp(points.length, 0, 65535), true);
    }
    for (let i = 0; i < count; i += 1) {
      const point = points[pointIndex + i];
      const offset = headerLength + i * 4;
      view.setInt16(offset, point.x === BREAK_POINT ? BREAK_POINT : clampInt16(point.x), true);
      view.setInt16(offset + 2, point.y === BREAK_POINT ? BREAK_POINT : clampInt16(point.y), true);
    }
    chunks.push(bytes);
    pointIndex += count;
    sequence += 1;
    if (sequence > 255 && pointIndex < points.length) {
      throw new Error("Polyline exceeds BLE transfer sequence capacity.");
    }
  }
  return chunks;
}

// src/ble/link.ts
var MIN_PAYLOAD = 20;
var MAX_PAYLOAD = 244;
function payloadForMtu(mtu) {
  if (!Number.isFinite(mtu) || mtu <= 0) return MIN_PAYLOAD;
  return Math.max(MIN_PAYLOAD, Math.min(MAX_PAYLOAD, Math.floor(mtu) - 3));
}
var HudBleLink = class {
  device = null;
  payloadSize = MIN_PAYLOAD;
  onWriteError = null;
  writer = null;
  queue = [];
  draining = false;
  generation = 0;
  anonSeq = 0;
  get connected() {
    return Boolean(this.device && this.writer);
  }
  attach(device, payloadSize, writer) {
    this.generation += 1;
    this.device = device;
    this.payloadSize = Math.max(MIN_PAYLOAD, Math.min(MAX_PAYLOAD, Math.floor(payloadSize)));
    this.writer = writer;
    this.queue = [];
  }
  detach() {
    this.generation += 1;
    this.device = null;
    this.writer = null;
    this.queue = [];
  }
  write(characteristic, data, options = {}) {
    if (!this.connected) return false;
    const chunks = Array.isArray(data) ? data.slice() : [data];
    if (!chunks.length) return false;
    const job = {
      key: options.key || `anon:${this.anonSeq += 1}`,
      characteristic,
      chunks,
      next: 0,
      withoutResponse: Boolean(options.withoutResponse)
    };
    const existing = this.queue.findIndex((queued) => queued.key === job.key && options.key);
    if (options.key && existing !== -1) this.queue[existing] = job;
    else this.queue.push(job);
    void this.drain();
    return true;
  }
  async drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const job = this.queue[0];
        const generation = this.generation;
        let failure = null;
        while (job.next < job.chunks.length) {
          if (this.generation !== generation || this.queue[0] !== job) break;
          const chunk = job.chunks[job.next];
          job.next += 1;
          try {
            await this.writer?.(job.characteristic, chunk, job.withoutResponse);
          } catch (error) {
            failure = error ?? new Error("Bluetooth write failed");
            break;
          }
        }
        if (this.generation !== generation) break;
        if (failure) {
          this.queue = [];
          try {
            this.onWriteError?.(failure);
          } catch {
          }
          break;
        }
        if (this.queue[0] === job) this.queue.shift();
      }
    } finally {
      this.draining = false;
    }
    if (this.queue.length && this.connected) void this.drain();
  }
};

// src/ble/hudEngine.ts
var ROAD_RADIUS = 800;
var ROAD_REFRESH = 300;
var ROUTE_AHEAD = 5e3;
var ROUTE_REFRESH = 400;
var ARRIVE = 25;
var MAX_ROUTE_POINTS = 300;
var MAX_ROAD_POINTS = 680;
var ROAD_MAJOR_MARKER = { x: -32767, y: -32767 };
var ROAD_MINOR_MARKER = { x: -32767, y: -32766 };
function simplifyRuns(runs, maxPoints, tolerance) {
  let result;
  do {
    result = [];
    for (const run of runs) {
      const reduced = simplify(run, tolerance);
      if (reduced.length < 2) continue;
      for (const point of reduced) {
        result.push({ x: clampInt16(point.x), y: clampInt16(point.y) });
      }
      result.push({ x: BREAK_POINT, y: BREAK_POINT });
    }
    tolerance *= 1.5;
  } while (result.length > maxPoints && tolerance < 300);
  if (result.length > maxPoints) result.length = maxPoints;
  return result;
}
function simplifyRoadRuns(runs, maxPoints, tolerance) {
  let result;
  do {
    result = [];
    let prevMajor = false;
    for (const run of runs) {
      const reduced = simplify(run.pts, tolerance);
      if (reduced.length < 2) continue;
      if (run.major !== prevMajor) {
        result.push(run.major ? ROAD_MAJOR_MARKER : ROAD_MINOR_MARKER);
        prevMajor = run.major;
      }
      for (const point of reduced) {
        result.push({ x: clampInt16(point.x), y: clampInt16(point.y) });
      }
      result.push({ x: BREAK_POINT, y: BREAK_POINT });
    }
    tolerance *= 1.5;
  } while (result.length > maxPoints && tolerance < 300);
  if (result.length > maxPoints) result.length = maxPoints;
  return result;
}
function splitRoadsAtRadius(localPoints, radius) {
  const runs = [];
  let current = [];
  for (const point of localPoints) {
    if (Math.hypot(point.x, point.y) <= radius) current.push(point);
    else {
      if (current.length > 1) runs.push(current);
      current = [];
    }
  }
  if (current.length > 1) runs.push(current);
  return runs;
}
function turnIcon(type, modifier = "") {
  const t = String(type || "").toLowerCase().trim();
  const m = String(modifier || "").toLowerCase().trim();
  if (t === "arrive" || t.includes("arrive")) return 8;
  if (t.includes("roundabout") || t.includes("rotary")) return 9;
  switch (m) {
    case "uturn":
    case "u-turn":
      return 7;
    case "sharp left":
      return 5;
    case "sharp right":
      return 6;
    case "slight left":
      return 3;
    case "slight right":
      return 4;
    case "left":
      return 1;
    case "right":
      return 2;
    default:
      break;
  }
  switch (t) {
    case "left":
      return 1;
    case "right":
      return 2;
    case "slight left":
      return 3;
    case "slight right":
      return 4;
    case "sharp left":
      return 5;
    case "sharp right":
      return 6;
    case "uturn":
    case "u-turn":
      return 7;
    default:
      return 0;
  }
}
async function fetchNearbyRoads(center, radius = ROAD_RADIUS) {
  const major = /* @__PURE__ */ new Set([
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "motorway_link",
    "trunk_link",
    "primary_link",
    "secondary_link",
    "tertiary_link"
  ]);
  const classes = [...major, "unclassified", "residential", "service", "living_street", "road"].join("|");
  const query = `[out:json][timeout:10];way["highway"~"^(${classes})$"](around:${radius},${center.lat},${center.lon});out geom;`;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 12e3) : null;
  try {
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "BikeNavHUD/1.0 (personal navigation display)"
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller?.signal
    });
    if (!response.ok) throw new Error(`Road data service returned HTTP ${response.status}.`);
    const data = await response.json();
    if (!Array.isArray(data?.elements)) throw new Error("Road data service returned an invalid response.");
    return data.elements.filter((element) => Array.isArray(element?.geometry)).map((element) => {
      const points = element.geometry.map((point) => ({ lat: Number(point.lat), lon: Number(point.lon) })).filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lon));
      return Object.assign(points, { major: major.has(String(element?.tags?.highway || "")) });
    }).filter((way) => way.length >= 2);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
var HudEngine = class {
  link;
  onInfo = null;
  fetchRoads;
  now;
  info = {};
  position = null;
  lastFix = null;
  heading = 0;
  speedKmh = 0;
  destination = null;
  route = null;
  routeAnchor = null;
  roadsAnchor = null;
  roadsRetryAt = 0;
  loadingRoads = false;
  navigationSignature = "";
  speedSamples = [];
  averageSpeedKmh = 0;
  clearPending = false;
  constructor(link, options = {}) {
    this.link = link;
    this.fetchRoads = options.fetchRoads || fetchNearbyRoads;
    this.now = options.now || (() => Date.now());
  }
  emit(patch) {
    this.info = { ...this.info, ...patch };
    this.onInfo?.(this.info);
  }
  /** Resets transfer anchors and immediately resends state after (re)connecting. */
  resync() {
    this.routeAnchor = null;
    this.roadsAnchor = null;
    this.roadsRetryAt = 0;
    this.navigationSignature = "";
    if (this.lastFix) this.onFix(this.lastFix);
    if (!this.route && this.clearPending) this.sendClear();
  }
  onFix(coords) {
    const position = { lat: coords.latitude, lon: coords.longitude };
    const speed = Number.isFinite(coords.speed) && coords.speed > 0 ? coords.speed : 0;
    const speedKmh = speed * 3.6;
    const now = this.now();
    this.speedSamples.push({ at: now, speedKmh });
    this.speedSamples = this.speedSamples.filter((sample) => now - sample.at <= 5 * 60 * 1e3);
    this.averageSpeedKmh = this.speedSamples.length ? this.speedSamples.reduce((total, sample) => total + sample.speedKmh, 0) / this.speedSamples.length : 0;
    if (Number.isFinite(coords.heading) && coords.heading >= 0 && speed > 1) {
      this.heading = coords.heading;
    }
    this.position = position;
    this.lastFix = coords;
    this.speedKmh = speedKmh;
    this.link.write(
      UUID.pose,
      encodePose({
        ...position,
        heading: this.heading,
        speedKmh,
        accuracyMeters: coords.accuracy ?? 0
      }),
      { key: "pose", withoutResponse: true }
    );
    void this.refreshRoads(position);
    if (this.route) this.refreshRoute(position, speedKmh);
    else this.emit({ speedKmh, averageSpeedKmh: this.averageSpeedKmh });
  }
  setRoute(route, destination) {
    if (!route) {
      this.clearRoute();
      return;
    }
    const last = route.coords?.[route.coords.length - 1];
    const dest = destination && Number.isFinite(destination.lat) && Number.isFinite(destination.lon) ? {
      lat: Number(destination.lat),
      lon: Number(destination.lon),
      name: destination.name || "Destination"
    } : {
      lat: last?.[1] ?? 0,
      lon: last?.[0] ?? 0,
      name: "Destination"
    };
    this.route = route;
    this.destination = dest;
    this.routeAnchor = null;
    this.navigationSignature = "";
    this.clearPending = false;
    this.emit({
      arrived: false,
      destinationName: dest.name || "Destination",
      routeCoordinates: route.coords,
      routeCount: 1,
      routeChoices: [{ index: 0, distance: route.distance, duration: route.duration }],
      selectedRoute: 0,
      routeWarning: "",
      mapError: ""
    });
    if (this.position) this.refreshRoute(this.position, this.speedKmh);
  }
  clearRoute() {
    this.route = null;
    this.destination = null;
    this.routeAnchor = null;
    this.navigationSignature = "";
    this.sendClear();
    this.emit({
      arrived: false,
      icon: null,
      nextDistance: null,
      remaining: null,
      etaMinutes: null,
      street: "",
      destinationName: "",
      nextStop: "",
      nextStopDistance: null,
      routeProgress: 0,
      averageSpeedKmh: this.averageSpeedKmh,
      routeCoordinates: [],
      routeCount: 0,
      routeChoices: [],
      selectedRoute: 0,
      stops: []
    });
  }
  sendClear() {
    const origin = { lat: 0, lon: 0 };
    const navOk = this.link.write(
      UUID.nav,
      encodeNavigation({
        icon: NO_ROUTE,
        nextDistance: 0,
        remaining: 0,
        etaMinutes: 0,
        destination: origin,
        street: "",
        nextStop: "",
        nextStopDistance: 0,
        routeProgress: 0,
        averageSpeedKmh: 0
      }, this.link.payloadSize),
      { key: "nav" }
    );
    const routeOk = this.link.write(
      UUID.route,
      chunkPolyline(origin, [], this.link.payloadSize),
      { key: "route" }
    );
    this.clearPending = !(navOk && routeOk);
  }
  cumulativeFor(route) {
    if (Array.isArray(route.pointCum) && route.pointCum.length === route.coords.length) {
      return route.pointCum;
    }
    const cumulative = [0];
    for (let i = 1; i < route.coords.length; i += 1) {
      cumulative.push(cumulative[i - 1] + haversine(
        { lat: route.coords[i - 1][1], lon: route.coords[i - 1][0] },
        { lat: route.coords[i][1], lon: route.coords[i][0] }
      ));
    }
    return cumulative;
  }
  refreshRoute(position, speedKmh) {
    const route = this.route;
    if (!route) return;
    const cumulative = this.cumulativeFor(route);
    const total = Number.isFinite(route.totalGeom) && route.totalGeom > 0 ? route.totalGeom : cumulative[cumulative.length - 1] ?? route.distance ?? 0;
    const projection = projectOnRoute(route.coords, cumulative, position);
    const remaining = Math.max(0, total - projection.progress);
    if (remaining < ARRIVE) {
      this.clearRoute();
      this.emit({ arrived: true, speedKmh });
      return;
    }
    const steps = Array.isArray(route.steps) ? route.steps : [];
    let stepIndex = steps.length - 1;
    for (let index = 1; index < steps.length; index += 1) {
      if ((steps[index].cum ?? 0) > projection.progress + 0.5) {
        stepIndex = index;
        break;
      }
    }
    const step = steps[stepIndex];
    const nextDistance = step ? Math.max(0, (step.cum ?? 0) - projection.progress) : remaining;
    const plannedSpeedKmh = route.duration > 0 ? total / route.duration * 3.6 : 0;
    const etaSpeedKmh = this.speedSamples.length ? Math.max(5, this.averageSpeedKmh) : plannedSpeedKmh;
    const etaMinutes = etaSpeedKmh > 0 ? Math.ceil(remaining * 0.06 / etaSpeedKmh) : 0;
    const icon = step ? turnIcon(step.type, step.mod) : 0;
    const nextStopName = this.destination?.name || "Destination";
    const nextStopDistance = remaining;
    const routeProgress = total > 0 ? Math.max(0, Math.min(100, Math.round(projection.progress / total * 100))) : 0;
    const signature = [
      icon,
      Math.round(nextDistance / 5),
      Math.round(remaining / 10),
      etaMinutes,
      nextStopName,
      Math.round(nextStopDistance / 10),
      routeProgress,
      Math.round(this.averageSpeedKmh)
    ].join("|");
    if (signature !== this.navigationSignature) {
      this.navigationSignature = signature;
      this.link.write(
        UUID.nav,
        encodeNavigation({
          icon,
          nextDistance,
          remaining,
          etaMinutes,
          destination: {
            lat: this.destination?.lat ?? position.lat,
            lon: this.destination?.lon ?? position.lon
          },
          street: step?.name || "",
          nextStop: nextStopName,
          nextStopDistance,
          routeProgress,
          averageSpeedKmh: this.averageSpeedKmh
        }, this.link.payloadSize),
        { key: "nav" }
      );
    }
    if (!this.routeAnchor || haversine(this.routeAnchor, position) > ROUTE_REFRESH) {
      this.sendRoute(position, projection.index);
    }
    this.emit({
      arrived: false,
      speedKmh,
      icon,
      nextDistance,
      remaining,
      etaMinutes,
      estimatedArrival: this.now() + etaMinutes * 60 * 1e3,
      averageSpeedKmh: this.averageSpeedKmh,
      street: step?.name || "",
      destinationName: this.destination?.name || "Destination",
      nextStop: nextStopName,
      nextStopDistance,
      routeProgress,
      routeCoordinates: route.coords,
      routeCount: 1
    });
  }
  sendRoute(position, startIndex) {
    const route = this.route;
    if (!route) return;
    const coords = route.coords;
    const anchor = { ...position };
    const points = [position];
    let distance = 0;
    let previous = position;
    for (let i = startIndex + 1; i < coords.length && distance < ROUTE_AHEAD; i += 1) {
      const next = { lat: coords[i][1], lon: coords[i][0] };
      distance += haversine(previous, next);
      points.push(next);
      previous = next;
    }
    const localPoints = simplifyRuns(
      [points.map((point) => toLocal(anchor, point))],
      MAX_ROUTE_POINTS,
      2
    );
    if (this.link.write(
      UUID.route,
      chunkPolyline(anchor, localPoints, this.link.payloadSize),
      { key: "route" }
    )) this.routeAnchor = anchor;
  }
  async refreshRoads(position) {
    if (!this.link.device) return;
    if (this.loadingRoads || this.now() < this.roadsRetryAt) return;
    if (this.roadsAnchor && haversine(this.roadsAnchor, position) < ROAD_REFRESH) return;
    this.loadingRoads = true;
    try {
      const anchor = { ...position };
      const ways = await this.fetchRoads(anchor, ROAD_RADIUS);
      const runs = [];
      for (const way of ways) {
        const major = way.major === true;
        for (const pts of splitRoadsAtRadius(
          way.map((point) => toLocal(anchor, point)),
          ROAD_RADIUS * 1.5
        )) runs.push({ pts, major });
      }
      const points = simplifyRoadRuns(runs, MAX_ROAD_POINTS, 2);
      if (this.link.write(
        UUID.roads,
        chunkPolyline(anchor, points, this.link.payloadSize),
        { key: "roads" }
      )) this.roadsAnchor = anchor;
    } catch (error) {
      this.roadsRetryAt = this.now() + 15e3;
      this.emit({ mapError: `Nearby roads unavailable: ${error?.message || error}` });
    } finally {
      this.loadingRoads = false;
    }
  }
};

// scripts/ble-selftest.ts
var passed = 0;
var failures = [];
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
    return;
  }
  failures.push(name);
  console.log(`  FAIL ${name}${detail === void 0 ? "" : ` -> ${JSON.stringify(detail)}`}`);
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}
var tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
var dv = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
var ascii = (bytes, start, length) => String.fromCharCode(...Array.from(bytes.slice(start, start + length)));
console.log("\n[1] protocol");
{
  eq("UUIDs match the old BikeNav-HUD firmware", UUID, {
    service: "4fafc201-1fb5-459e-8fcc-c5c9c331914b",
    pose: "beb5483e-36e1-4688-b7f5-ea07361b26a8",
    route: "1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e",
    roads: "9a8ca9ef-e43f-4157-9fee-c37a3d7dc12d",
    nav: "e3223119-9445-4e96-a4a1-85358c4046a2"
  });
  const pose = encodePose({ lat: 12.971599, lon: 77.594566, heading: 92.34, speedKmh: 36.04, accuracyMeters: 4.2 });
  eq("pose is 14 bytes", pose.length, 14);
  {
    const v = dv(pose);
    check("pose lat int32 LE", v.getInt32(0, true) === 12971599, v.getInt32(0, true));
    check("pose lon int32 LE", v.getInt32(4, true) === 77594566, v.getInt32(4, true));
    check("pose heading *10", v.getUint16(8, true) === 923, v.getUint16(8, true));
    check("pose speed *10", v.getUint16(10, true) === 360, v.getUint16(10, true));
    check("pose accuracy *10", v.getUint16(12, true) === 42, v.getUint16(12, true));
  }
  const south = encodePose({ lat: -33.8688, lon: -151.2093, heading: -10, speedKmh: 0, accuracyMeters: 0 });
  {
    const v = dv(south);
    check(
      "negative lat/lon encode",
      v.getInt32(0, true) === -33868800 && v.getInt32(4, true) === -151209300,
      [v.getInt32(0, true), v.getInt32(4, true)]
    );
    check("negative heading wraps to 350.0", v.getUint16(8, true) === 3500, v.getUint16(8, true));
    check("zero accuracy stays 0", v.getUint16(12, true) === 0);
  }
  eq("heading 359.99 clamps to 3599", dv(encodePose({ lat: 0, lon: 0, heading: 359.99, speedKmh: 9999 })).getUint16(8, true), 3599);
  eq("speed clamps to uint16", dv(encodePose({ lat: 0, lon: 0, speedKmh: 9999 })).getUint16(10, true), 65535);
  const navBase = {
    icon: 1,
    nextDistance: 1234.4,
    remaining: 9876.5,
    etaMinutes: 12,
    destination: { lat: 12.971599, lon: 77.594566 },
    street: "MG Road 100%"
  };
  const shortNav = encodeNavigation(navBase, 20);
  eq("nav on 20-byte payload fits one write", shortNav.length, 20);
  {
    const v = dv(shortNav);
    check("nav icon", v.getUint8(0) === 1);
    check("nav nextDistance uint16", v.getUint16(1, true) === 1234, v.getUint16(1, true));
    check("nav remaining uint32", v.getUint32(3, true) === 9877, v.getUint32(3, true));
    check("nav etaMinutes", v.getUint16(7, true) === 12);
    check("nav destination lat", v.getInt32(9, true) === 12971599);
    check("nav destination lon", v.getInt32(13, true) === 77594566);
    check("nav name length limited to 2", v.getUint8(17) === 2 && ascii(shortNav, 18, 2) === "MG", ascii(shortNav, 18, 2));
  }
  const longNav = encodeNavigation({
    ...navBase,
    street: "Outer Ring Road",
    nextStop: "Office",
    nextStopDistance: 4321,
    routeProgress: 64,
    averageSpeedKmh: 31.47,
    speedLimitKmh: 50
  }, 64);
  check("extended nav fits payload", longNav.length <= 64, longNav.length);
  {
    const nameLen = longNav[17];
    const ext = 18 + nameLen;
    const v = dv(longNav);
    check("extended nav street ascii", ascii(longNav, 18, nameLen) === "Outer Ring Road", ascii(longNav, 18, nameLen));
    check("extended nav marker 0xa1", longNav[ext] === 161, longNav[ext]);
    const stopLen = longNav[ext + 1];
    check("extended nav stop name", ascii(longNav, ext + 2, stopLen) === "Office", ascii(longNav, ext + 2, stopLen));
    const metrics = ext + 2 + stopLen;
    check("extended nav nextStopDistance", v.getUint16(metrics, true) === 4321);
    check("extended nav routeProgress", longNav[metrics + 2] === 64);
    check("extended nav avgSpeed *10", v.getUint16(metrics + 3, true) === 315, v.getUint16(metrics + 3, true));
    check("extended nav speedLimit", longNav[metrics + 5] === 50);
    eq("extended nav ends exactly at payload end", longNav.length, metrics + 6);
  }
  const hugeNav = encodeNavigation({ ...navBase, street: "A".repeat(80), nextStop: "B".repeat(80) }, 26);
  check("nav text budgets never overflow a 26-byte payload", hugeNav.length <= 26, hugeNav.length);
  const noRoute = encodeNavigation({ icon: NO_ROUTE, nextDistance: 0, remaining: 0, etaMinutes: 0, destination: { lat: 0, lon: 0 } }, 20);
  eq("NO_ROUTE marker is 255", noRoute[0], 255);
  const pts = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ x: i * 10, y: -i * 5 }));
  pts[3] = { x: BREAK_POINT, y: BREAK_POINT };
  const chunks = chunkPolyline({ lat: 12.97, lon: 77.59 }, pts, 20);
  eq("chunk count on 20-byte payload for 9 points", chunks.length, 3);
  check("every chunk fits the payload", chunks.every((c) => c.length <= 20), chunks.map((c) => c.length));
  {
    const v0 = dv(chunks[0]);
    check("first chunk header seq 0", v0.getUint8(0) === 0);
    check("first chunk anchor lat", v0.getInt32(1, true) === 1297e4);
    check("first chunk anchor lon", v0.getInt32(5, true) === 7759e4);
    check("first chunk total point count is 9", v0.getUint16(9, true) === 9, v0.getUint16(9, true));
    eq("chunk sizes follow payload geometry", chunks.map((c) => c.length), [19, 17, 13]);
    eq("later chunk seq bytes", chunks.slice(1).map((c) => c[0]), [1, 2]);
    const decoded = [];
    chunks.forEach((c, ci) => {
      const view = dv(c);
      const start = ci === 0 ? 11 : 1;
      for (let off = start; off < c.length; off += 4) decoded.push({ x: view.getInt16(off, true), y: view.getInt16(off + 2, true) });
    });
    eq("points round-trip including BREAK_POINT", decoded, pts);
  }
  const empty = chunkPolyline({ lat: 1, lon: 2 }, [], 20);
  check("empty polyline is one 11-byte chunk with count 0", empty.length === 1 && empty[0].length === 11 && dv(empty[0]).getUint16(9, true) === 0);
  const clamped = chunkPolyline({ lat: 0, lon: 0 }, [{ x: 99999, y: -99999 }], 20);
  check("large coordinates clamp instead of wrapping", dv(clamped[0]).getInt16(11, true) === 32767 && dv(clamped[0]).getInt16(13, true) === -32767);
  eq("clampInt16", [clampInt16(4e4), clampInt16(-4e4), clampInt16(12.6)], [32767, -32767, 13]);
  eq("turnIcon straight/default", turnIcon("turn", "straight"), 0);
  eq("turnIcon left/right/slight/sharp/uturn", [
    turnIcon("turn", "left"),
    turnIcon("turn", "right"),
    turnIcon("fork", "slight left"),
    turnIcon("end of road", "sharp right"),
    turnIcon("turn", "uturn")
  ], [1, 2, 3, 6, 7]);
  eq("turnIcon roundabout/arrive/depart", [turnIcon("roundabout", "right"), turnIcon("rotary"), turnIcon("arrive"), turnIcon("depart")], [9, 9, 8, 0]);
  eq("turnIcon legacy Valhalla style types", [turnIcon("left"), turnIcon("slight right"), turnIcon("sharp left")], [1, 4, 5]);
  const a = { lat: 12.97, lon: 77.59 };
  const north = { lat: 12.97 + 0.01, lon: 77.59 };
  const dN = haversine(a, north);
  check("haversine 0.01 deg latitude ~1112 m", Math.abs(dN - 1111.95) < 2, dN);
  const loc = toLocal(a, north);
  check("toLocal north is +y and x ~0", Math.abs(loc.y - 1111.95) < 2 && Math.abs(loc.x) < 0.01, loc);
  const east = toLocal(a, { lat: 12.97, lon: 77.6 });
  check("toLocal east is +x scaled by cos(lat)", Math.abs(east.x - 1084.6) < 3 && Math.abs(east.y) < 0.01, east);
  const line = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0.05 }, { x: 3, y: 0 }, { x: 4, y: 3 }];
  eq("simplify drops near-collinear points, keeps corners", simplify(line, 0.5), [line[0], line[3], line[4]]);
  eq("simplify keeps bends above the tolerance", simplify(line, 0.01), line);
  const proj = projectOnRoute([[77.59, 12.97], [77.59, 12.98], [77.6, 12.98]], [0, 1112, 2200], { lat: 12.975, lon: 77.5901 });
  check("projectOnRoute returns nearest segment + cumulative progress", proj.index === 0 && Math.abs(proj.progress - 556) < 3 && proj.distance < 15, proj);
}
function recordingWriter(calls, opts = {}) {
  let release = null;
  const state = {
    block: Boolean(opts.block),
    fail: Boolean(opts.fail),
    waiters: []
  };
  const writer = (ch, data, withoutResponse) => {
    calls.push({ ch, data: Array.from(data), withoutResponse });
    if (state.fail) {
      state.fail = false;
      return Promise.reject(new Error("GATT write failed"));
    }
    if (state.block) return new Promise((resolve) => state.waiters.push(resolve));
    return Promise.resolve();
  };
  return { writer, state, release: () => {
    release?.();
  } };
}
async function linkTests() {
  console.log("\n[2] link queue");
  eq("payloadForMtu(23)", payloadForMtu(23), 20);
  eq("payloadForMtu(512) clamps to 244", payloadForMtu(512), 244);
  eq("payloadForMtu(100)", payloadForMtu(100), 97);
  eq("payloadForMtu(0) falls back to 20", payloadForMtu(0), 20);
  const link = new HudBleLink();
  const a = encodePose({ lat: 1, lon: 2, heading: 0, speedKmh: 1 });
  const b = encodePose({ lat: 3, lon: 4, heading: 0, speedKmh: 1 });
  check("writes are refused while detached", link.write(UUID.pose, a, { key: "pose" }) === false);
  const calls = [];
  const rec = recordingWriter(calls, { block: true });
  link.attach("dev-1", 20, rec.writer);
  eq("link exposes attached device id and payload", [link.device, link.payloadSize, link.connected], ["dev-1", 20, true]);
  check("pose accepted", link.write(UUID.pose, a, { key: "pose", withoutResponse: true }) === true);
  await tick(5);
  const nav1 = encodeNavigation({ icon: 1, nextDistance: 100, remaining: 500, etaMinutes: 2, destination: { lat: 0, lon: 0 }, street: "A" }, 20);
  const nav2 = encodeNavigation({ icon: 2, nextDistance: 200, remaining: 400, etaMinutes: 1, destination: { lat: 0, lon: 0 }, street: "B" }, 20);
  const routeChunks = [new Uint8Array([1, 1, 1]), new Uint8Array([2, 2]), new Uint8Array([3])];
  link.write(UUID.nav, nav1, { key: "nav" });
  link.write(UUID.nav, nav2, { key: "nav" });
  link.write(UUID.route, routeChunks, { key: "route" });
  link.write(UUID.pose, b, { key: "pose", withoutResponse: true });
  rec.state.block = false;
  rec.state.waiters.splice(0).forEach((wake) => wake());
  await tick(15);
  eq(
    "only one write is in flight at a time, stale jobs are dropped",
    calls.map((c) => [c.ch, c.withoutResponse, c.data.length]),
    [
      [UUID.pose, true, 14],
      [UUID.pose, true, 14],
      [UUID.nav, false, 19],
      [UUID.route, false, 3],
      [UUID.route, false, 2],
      [UUID.route, false, 1]
    ]
  );
  eq("latest pose payload wins", dv(new Uint8Array(calls[1].data)).getInt32(0, true), 3e6);
  eq("latest nav payload wins (icon 2)", calls[2].data[0], 2);
  eq("route chunks keep order", calls.slice(3).map((c) => c.data[0]), [1, 2, 3]);
  let errors = 0;
  link.onWriteError = () => {
    errors += 1;
  };
  const failCalls = [];
  const failing = recordingWriter(failCalls, { fail: true });
  link.attach("dev-2", 20, failing.writer);
  link.write(UUID.nav, nav1, { key: "nav" });
  link.write(UUID.route, routeChunks, { key: "route" });
  await tick(10);
  check("write error is reported once", errors === 1, errors);
  eq("backlog is cleared after a write error", failCalls.length, 1);
  link.write(UUID.pose, a, { key: "pose", withoutResponse: true });
  await tick(10);
  eq("link still writes after a recovered error", failCalls.length, 2);
  link.onWriteError = () => {
    errors += 1;
  };
  const detachCalls = [];
  const blocked = recordingWriter(detachCalls, { block: true });
  link.attach("dev-3", 20, blocked.writer);
  link.write(UUID.route, routeChunks, { key: "route" });
  await tick(5);
  link.detach();
  blocked.state.block = false;
  blocked.state.waiters.splice(0).forEach((wake) => wake());
  await tick(10);
  eq("detach stops the remaining chunks", detachCalls.length, 1);
  eq("detach does not report a write error", errors, 1);
  check("detached link reports device null", link.device === null && !link.connected);
}
var LAT0 = 12.97;
var LON0 = 77.59;
var M_PER_DEG_LAT = 111194.93;
var latAt = (metres) => LAT0 + metres / M_PER_DEG_LAT;
function straightRoute() {
  const dists = [0, 250, 500, 750, 1e3];
  return {
    coords: dists.map((d) => [LON0, latAt(d)]),
    pointCum: dists.slice(),
    totalGeom: 1e3,
    distance: 1e3,
    duration: 100,
    steps: [
      { icon: "", text: "Start", type: "depart", mod: "", key: "flag", rot: 0, name: "Start Rd", distance: 400, duration: 40, cum: 0, loc: null },
      { icon: "", text: "Turn right onto Main St", type: "turn", mod: "right", key: "up", rot: 90, name: "Main St", distance: 600, duration: 60, cum: 400, loc: null },
      { icon: "", text: "You arrived", type: "arrive", mod: "", key: "check", rot: 0, name: "Main St", distance: 0, duration: 0, cum: 1e3, loc: null }
    ]
  };
}
function decodeNav(bytes) {
  const v = dv(bytes);
  const nameLen = v.getUint8(17);
  const out = {
    icon: bytes[0],
    nextDistance: v.getUint16(1, true),
    remaining: v.getUint32(3, true),
    etaMinutes: v.getUint16(7, true),
    destLat: v.getInt32(9, true) / 1e6,
    destLon: v.getInt32(13, true) / 1e6,
    street: ascii(bytes, 18, nameLen)
  };
  const ext = 18 + nameLen;
  if (ext < bytes.length && bytes[ext] === 161) {
    const stopLen = bytes[ext + 1];
    out.nextStop = ascii(bytes, ext + 2, stopLen);
    const m = ext + 2 + stopLen;
    out.nextStopDistance = v.getUint16(m, true);
    out.routeProgress = bytes[m + 2];
    out.averageSpeedKmh = v.getUint16(m + 3, true) / 10;
  }
  return out;
}
async function engineTests() {
  console.log("\n[3] engine + real link queue");
  let now = 1e6;
  let roadFetches = 0;
  let roadFailure = false;
  const engineLinkCalls = [];
  const current = {};
  const link = {
    device: null,
    payloadSize: 20,
    write(characteristic, data, options) {
      if (!this.device) return false;
      const chunks = Array.isArray(data) ? data : [data];
      current[options?.key || characteristic] = chunks;
      engineLinkCalls.push({ ch: characteristic, data: chunks });
      return true;
    }
  };
  const engine = new HudEngine(link, {
    now: () => now,
    fetchRoads: async () => {
      roadFetches += 1;
      if (roadFailure) throw new Error("Overpass busy");
      return [[{ lat: LAT0, lon: LON0 - 1e-3 }, { lat: latAt(300), lon: LON0 + 1e-3 }]];
    }
  });
  const infos = [];
  engine.onInfo = (info) => infos.push({ ...info });
  const route = straightRoute();
  const dest = { lat: latAt(1e3), lon: LON0, name: "Office" };
  const fixAt = (metres, speed = 10, heading = 0) => engine.onFix({
    latitude: latAt(metres),
    longitude: LON0,
    heading,
    speed,
    accuracy: 3.5
  });
  engine.setRoute(route, dest);
  check("setRoute emits route metadata immediately", infos[0]?.routeCount === 1 && infos[0]?.destinationName === "Office", infos[0]);
  eq("nothing is written to the display before the link is up", engineLinkCalls.length, 0);
  const allCalls = [];
  const realLink = new HudBleLink();
  const adapter = {
    get device() {
      return realLink.device;
    },
    get payloadSize() {
      return realLink.payloadSize;
    },
    write: (ch, data, opts) => realLink.write(ch, data, opts)
  };
  realLink.attach("dev", 20, async (ch, data, wnr) => {
    allCalls.push({ ch, data, wnr });
  });
  const liveEngine = new HudEngine(adapter, {
    now: () => now,
    fetchRoads: async () => [[{ lat: LAT0, lon: LON0 - 1e-3 }, { lat: latAt(300), lon: LON0 + 1e-3 }]]
  });
  liveEngine.setRoute(route, dest);
  liveEngine.onFix({ latitude: LAT0, longitude: LON0, heading: 80, speed: 12.5, accuracy: 3.5 });
  await tick(10);
  const byChar = {};
  for (const call of allCalls) (byChar[call.ch] ||= []).push(call.data);
  check(
    "live engine writes pose, nav, route and roads over the real link",
    Object.keys(byChar).sort().join(",") === [UUID.nav, UUID.pose, UUID.roads, UUID.route].sort().join(","),
    Object.keys(byChar)
  );
  check("live writes never exceed the negotiated payload", allCalls.every((c) => c.data.length <= 20), allCalls.map((c) => c.data.length));
  eq(
    "pose goes out without response; everything else with response",
    allCalls.map((c) => c.wnr),
    allCalls.map((c) => c.ch === UUID.pose)
  );
  {
    const poseBytes = byChar[UUID.pose][0];
    const pv = dv(poseBytes);
    check(
      "live pose bytes carry position, heading and speed",
      poseBytes.length === 14 && pv.getInt32(0, true) === Math.round(LAT0 * 1e6) && pv.getInt32(4, true) === Math.round(LON0 * 1e6) && pv.getUint16(8, true) === 800 && pv.getUint16(10, true) === 450 && pv.getUint16(12, true) === 35,
      { lat: pv.getInt32(0, true), lon: pv.getInt32(4, true), h: pv.getUint16(8, true), sp: pv.getUint16(10, true), acc: pv.getUint16(12, true) }
    );
    const nav = decodeNav(byChar[UUID.nav][0]);
    check("live nav bytes: first turn right in 400 m, 1000 m remaining", nav.icon === 2 && nav.nextDistance === 400 && nav.remaining === 1e3, nav);
    check("live nav bytes: eta, destination, street (name cut to the 20-byte payload)", nav.etaMinutes === 2 && nav.destLat === Math.round(latAt(1e3) * 1e6) / 1e6 && nav.street === "Ma", nav);
    const firstRoute = byChar[UUID.route][0];
    const rv = dv(firstRoute);
    check("live route starts with anchor + total point count", firstRoute[0] === 0 && rv.getInt32(1, true) === Math.round(LAT0 * 1e6) && rv.getInt32(5, true) === Math.round(LON0 * 1e6) && rv.getUint16(9, true) === 3, { seq: firstRoute[0], count: rv.getUint16(9, true) });
    const road = byChar[UUID.roads][0];
    check("roads payload is a polyline chunk anchored at the rider", road[0] === 0 && dv(road).getInt32(1, true) === Math.round(LAT0 * 1e6) && dv(road).getUint16(9, true) === 3, { seq: road[0], count: dv(road).getUint16(9, true) });
  }
  realLink.detach();
  link.payloadSize = 48;
  link.device = "mock";
  fixAt(0);
  check("first fix sends pose (14 bytes)", current.pose?.[0].length === 14);
  {
    const nav = decodeNav(current.nav[0]);
    check("upcoming maneuver is the right turn 400 m ahead", nav.icon === 2 && nav.nextDistance === 400 && nav.remaining === 1e3, nav);
    check("nav includes destination, street and extended fields", nav.street === "Main St" && nav.nextStop === "Office" && nav.nextStopDistance === 1e3 && nav.averageSpeedKmh === 36, nav);
    check(
      "straight route simplifies to start, end and a break marker in one chunk",
      current.route.length === 1 && dv(current.route[0]).getUint16(9, true) === 3 && current.route[0].length === 23,
      current.route.map((c) => [c[0], c.length])
    );
    const pts = [];
    current.route.forEach((c, ci) => {
      const v = dv(c);
      for (let off = ci === 0 ? 11 : 1; off < c.length; off += 4) pts.push([v.getInt16(off, true), v.getInt16(off + 2, true)]);
    });
    check("route points decode to start, end (1000 m north) and BREAK_POINT", pts.length === 3 && pts[0][0] === 0 && pts[0][1] === 0 && Math.abs(pts[1][1] - 1e3) <= 2 && Math.abs(pts[1][0]) <= 1 && pts[2][0] === BREAK_POINT && pts[2][1] === BREAK_POINT, pts);
  }
  await tick(5);
  eq("roads fetched once after the first fix", roadFetches, 1);
  check("roads chunk has break terminator point", dv(current.roads[0]).getUint16(9, true) === 3);
  engineLinkCalls.length = 0;
  now += 1e3;
  fixAt(2);
  eq("steady riding re-sends pose but not unchanged nav", engineLinkCalls.map((c) => c.ch), [UUID.pose]);
  check("no route refresh within 400 m of the anchor", !engineLinkCalls.some((c) => c.ch === UUID.route));
  engineLinkCalls.length = 0;
  now += 1e3;
  fixAt(420, 10, 90);
  {
    const nav = decodeNav(current.nav[0]);
    check("after the turn the next step is arrival 580 m away", nav.icon === 8 && nav.nextDistance === 580 && nav.remaining === 580, nav);
    check("route is re-sent from the new anchor", engineLinkCalls.some((c) => c.ch === UUID.route));
    const anchor = dv(current.route[0]);
    check("new anchor is the current position", anchor.getInt32(1, true) === Math.round(latAt(420) * 1e6), anchor.getInt32(1, true));
    check("new route skips geometry behind the rider", dv(current.route[0]).getUint16(9, true) < 5);
  }
  await tick(5);
  eq("roads refresh after 300 m from the last anchor", roadFetches, 2);
  now += 1e3;
  fixAt(440, 10, 90);
  await tick(5);
  eq("roads are not re-fetched within 300 m", roadFetches, 2);
  roadFailure = true;
  now += 1e3;
  fixAt(905, 10, 90);
  await tick(5);
  eq("failed roads attempt counted", roadFetches, 3);
  check("road fetch failure is reported on info.mapError", String(infos[infos.length - 1]?.mapError).includes("Overpass busy"), infos[infos.length - 1]);
  roadFailure = false;
  now += 1e3;
  fixAt(910, 10, 90);
  await tick(5);
  eq("failed road fetch waits before retrying", roadFetches, 3);
  now += 15e3;
  fixAt(915, 10, 90);
  await tick(5);
  eq("roads retry succeeds after the wait", roadFetches, 4);
  now += 1e3;
  fixAt(990, 10, 90);
  await tick(5);
  check("arrival sends NO_ROUTE on the nav characteristic", current.nav?.[0][0] === NO_ROUTE, current.nav?.[0][0]);
  check("arrival sends an empty polyline (count 0)", current.route?.length === 1 && dv(current.route[0]).getUint16(9, true) === 0, current.route?.length);
  check("arrival is emitted to the app", infos[infos.length - 1]?.arrived === true);
  engineLinkCalls.length = 0;
  now += 1e3;
  fixAt(995, 0, 90);
  eq("after arrival only the pose keeps flowing", engineLinkCalls.map((c) => c.ch), [UUID.pose]);
  link.device = null;
  now += 1e3;
  fixAt(100, 10, 0);
  engineLinkCalls.length = 0;
  engine.setRoute(route, dest);
  engine.clearRoute();
  eq("nothing is written while offline", engineLinkCalls.length, 0);
  link.device = "mock";
  engine.resync();
  check(
    "resync after reconnect re-sends pose and clears the HUD",
    engineLinkCalls.some((c) => c.ch === UUID.pose) && current.nav?.[0][0] === NO_ROUTE && dv(current.route[0]).getUint16(9, true) === 0,
    { calls: engineLinkCalls.map((c) => c.ch), icon: current.nav?.[0][0] }
  );
  engineLinkCalls.length = 0;
  engine.setRoute(route, dest);
  check(
    "a new route at 100 m starts guidance from the rider",
    engineLinkCalls.some((c) => c.ch === UUID.route) && current.nav?.[0][0] !== NO_ROUTE && decodeNav(current.nav[0]).nextDistance === 300,
    { calls: engineLinkCalls.map((c) => c.ch), nav: decodeNav(current.nav[0]) }
  );
  const altSteps = straightRoute().steps.map((s, i) => i === 1 ? { ...s, mod: "left", text: "Turn left onto Side St", name: "Side St", cum: 600 } : s);
  const alt = { ...straightRoute(), duration: 90, steps: altSteps };
  engineLinkCalls.length = 0;
  engine.setRoute(alt, { lat: latAt(1e3), lon: LON0, name: "Office" });
  {
    const nav = decodeNav(current.nav[0]);
    check("switching routes pushes the new first maneuver", nav.icon === 1 && nav.nextDistance === 500 && nav.street === "Side St", nav);
    check("switching routes re-sends the polyline", engineLinkCalls.some((c) => c.ch === UUID.route));
  }
  engine.clearRoute();
  check("clearRoute emits empty route info", infos[infos.length - 1]?.routeCount === 0 && infos[infos.length - 1]?.icon === null);
}
(async () => {
  await linkTests();
  await engineTests();
  console.log(`
${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log("Failed checks:\n - " + failures.join("\n - "));
    process.exit(1);
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
