/**
 * Self-test for the BikeNav BLE HUD stack (protocol, link queue, engine).
 * Bundled with esbuild and run on Node:  npm run test:ble
 */
import { BREAK_POINT, clampInt16, haversine, projectOnRoute, simplify, toLocal } from '../src/ble/geo';
import {
  NO_ROUTE, UUID, chunkPolyline, encodeNavigation, encodePose, type NavigationInput,
} from '../src/ble/protocol';
import { HudBleLink, payloadForMtu } from '../src/ble/link';
import { HudEngine, turnIcon, type HudInfo, type HudLink } from '../src/ble/hudEngine';
import type { RouteData } from '../src/lib';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: any, detail?: unknown): void {
  if (condition) { passed += 1; console.log(`  ok   ${name}`); return; }
  failures.push(name);
  console.log(`  FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
}
function eq(name: string, actual: unknown, expected: unknown): void {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}
const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const dv = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...Array.from(bytes.slice(start, start + length)));

/* ------------------------------------------------------------------ */
console.log('\n[1] protocol');
{
  eq('UUIDs match the old BikeNav-HUD firmware', UUID, {
    service: '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
    pose: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
    route: '1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e',
    roads: '9a8ca9ef-e43f-4157-9fee-c37a3d7dc12d',
    nav: 'e3223119-9445-4e96-a4a1-85358c4046a2',
  });

  const pose = encodePose({ lat: 12.971599, lon: 77.594566, heading: 92.34, speedKmh: 36.04, accuracyMeters: 4.2 });
  eq('pose is 14 bytes', pose.length, 14);
  {
    const v = dv(pose);
    check('pose lat int32 LE', v.getInt32(0, true) === 12971599, v.getInt32(0, true));
    check('pose lon int32 LE', v.getInt32(4, true) === 77594566, v.getInt32(4, true));
    check('pose heading *10', v.getUint16(8, true) === 923, v.getUint16(8, true));
    check('pose speed *10', v.getUint16(10, true) === 360, v.getUint16(10, true));
    check('pose accuracy *10', v.getUint16(12, true) === 42, v.getUint16(12, true));
  }
  const south = encodePose({ lat: -33.8688, lon: -151.2093, heading: -10, speedKmh: 0, accuracyMeters: 0 });
  {
    const v = dv(south);
    check('negative lat/lon encode', v.getInt32(0, true) === -33868800 && v.getInt32(4, true) === -151209300,
      [v.getInt32(0, true), v.getInt32(4, true)]);
    check('negative heading wraps to 350.0', v.getUint16(8, true) === 3500, v.getUint16(8, true));
    check('zero accuracy stays 0', v.getUint16(12, true) === 0);
  }
  eq('heading 359.99 clamps to 3599', dv(encodePose({ lat: 0, lon: 0, heading: 359.99, speedKmh: 9999 })).getUint16(8, true), 3599);
  eq('speed clamps to uint16', dv(encodePose({ lat: 0, lon: 0, speedKmh: 9999 })).getUint16(10, true), 65535);

  const navBase: NavigationInput = {
    icon: 1, nextDistance: 1234.4, remaining: 9876.5, etaMinutes: 12,
    destination: { lat: 12.971599, lon: 77.594566 }, street: 'MG Road 100%',
  };
  const shortNav = encodeNavigation(navBase, 20);
  eq('nav on 20-byte payload fits one write', shortNav.length, 20);
  {
    const v = dv(shortNav);
    check('nav icon', v.getUint8(0) === 1);
    check('nav nextDistance uint16', v.getUint16(1, true) === 1234, v.getUint16(1, true));
    check('nav remaining uint32', v.getUint32(3, true) === 9877, v.getUint32(3, true));
    check('nav etaMinutes', v.getUint16(7, true) === 12);
    check('nav destination lat', v.getInt32(9, true) === 12971599);
    check('nav destination lon', v.getInt32(13, true) === 77594566);
    check('nav name length limited to 2', v.getUint8(17) === 2 && ascii(shortNav, 18, 2) === 'MG', ascii(shortNav, 18, 2));
  }

  const longNav = encodeNavigation({
    ...navBase, street: 'Outer Ring Road', nextStop: 'Office', nextStopDistance: 4321,
    routeProgress: 64, averageSpeedKmh: 31.47, speedLimitKmh: 50,
  }, 64);
  check('extended nav fits payload', longNav.length <= 64, longNav.length);
  {
    const nameLen = longNav[17];
    const ext = 18 + nameLen;
    const v = dv(longNav);
    check('extended nav street ascii', ascii(longNav, 18, nameLen) === 'Outer Ring Road', ascii(longNav, 18, nameLen));
    check('extended nav marker 0xa1', longNav[ext] === 0xa1, longNav[ext]);
    const stopLen = longNav[ext + 1];
    check('extended nav stop name', ascii(longNav, ext + 2, stopLen) === 'Office', ascii(longNav, ext + 2, stopLen));
    const metrics = ext + 2 + stopLen;
    check('extended nav nextStopDistance', v.getUint16(metrics, true) === 4321);
    check('extended nav routeProgress', longNav[metrics + 2] === 64);
    check('extended nav avgSpeed *10', v.getUint16(metrics + 3, true) === 315, v.getUint16(metrics + 3, true));
    check('extended nav speedLimit', longNav[metrics + 5] === 50);
    eq('extended nav ends exactly at payload end', longNav.length, metrics + 6);
  }
  const hugeNav = encodeNavigation({ ...navBase, street: 'A'.repeat(80), nextStop: 'B'.repeat(80) }, 26);
  check('nav text budgets never overflow a 26-byte payload', hugeNav.length <= 26, hugeNav.length);
  const noRoute = encodeNavigation({ icon: NO_ROUTE, nextDistance: 0, remaining: 0, etaMinutes: 0, destination: { lat: 0, lon: 0 } }, 20);
  eq('NO_ROUTE marker is 255', noRoute[0], 255);

  const pts = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ x: i * 10, y: -i * 5 }));
  pts[3] = { x: BREAK_POINT, y: BREAK_POINT };
  const chunks = chunkPolyline({ lat: 12.97, lon: 77.59 }, pts, 20);
  eq('chunk count on 20-byte payload for 9 points', chunks.length, 3);
  check('every chunk fits the payload', chunks.every((c) => c.length <= 20), chunks.map((c) => c.length));
  {
    const v0 = dv(chunks[0]);
    check('first chunk header seq 0', v0.getUint8(0) === 0);
    check('first chunk anchor lat', v0.getInt32(1, true) === 12970000);
    check('first chunk anchor lon', v0.getInt32(5, true) === 77590000);
    check('first chunk total point count is 9', v0.getUint16(9, true) === 9, v0.getUint16(9, true));
    eq('chunk sizes follow payload geometry', chunks.map((c) => c.length), [19, 17, 13]);
    eq('later chunk seq bytes', chunks.slice(1).map((c) => c[0]), [1, 2]);
    const decoded: Array<{ x: number; y: number }> = [];
    chunks.forEach((c, ci) => {
      const view = dv(c);
      const start = ci === 0 ? 11 : 1;
      for (let off = start; off < c.length; off += 4) decoded.push({ x: view.getInt16(off, true), y: view.getInt16(off + 2, true) });
    });
    eq('points round-trip including BREAK_POINT', decoded, pts);
  }
  const empty = chunkPolyline({ lat: 1, lon: 2 }, [], 20);
  check('empty polyline is one 11-byte chunk with count 0', empty.length === 1 && empty[0].length === 11 && dv(empty[0]).getUint16(9, true) === 0);
  const clamped = chunkPolyline({ lat: 0, lon: 0 }, [{ x: 99999, y: -99999 }], 20);
  check('large coordinates clamp instead of wrapping', dv(clamped[0]).getInt16(11, true) === 32767 && dv(clamped[0]).getInt16(13, true) === -32767);
  eq('clampInt16', [clampInt16(40000), clampInt16(-40000), clampInt16(12.6)], [32767, -32767, 13]);

  eq('turnIcon straight/default', turnIcon('turn', 'straight'), 0);
  eq('turnIcon left/right/slight/sharp/uturn', [
    turnIcon('turn', 'left'), turnIcon('turn', 'right'), turnIcon('fork', 'slight left'),
    turnIcon('end of road', 'sharp right'), turnIcon('turn', 'uturn'),
  ], [1, 2, 3, 6, 7]);
  eq('turnIcon roundabout/arrive/depart', [turnIcon('roundabout', 'right'), turnIcon('rotary'), turnIcon('arrive'), turnIcon('depart')], [9, 9, 8, 0]);
  eq('turnIcon legacy Valhalla style types', [turnIcon('left'), turnIcon('slight right'), turnIcon('sharp left')], [1, 4, 5]);

  // geo helpers
  const a = { lat: 12.97, lon: 77.59 };
  const north = { lat: 12.97 + 0.01, lon: 77.59 };
  const dN = haversine(a, north);
  check('haversine 0.01 deg latitude ~1112 m', Math.abs(dN - 1111.95) < 2, dN);
  const loc = toLocal(a, north);
  check('toLocal north is +y and x ~0', Math.abs(loc.y - 1111.95) < 2 && Math.abs(loc.x) < 0.01, loc);
  const east = toLocal(a, { lat: 12.97, lon: 77.6 });
  check('toLocal east is +x scaled by cos(lat)', Math.abs(east.x - 1084.6) < 3 && Math.abs(east.y) < 0.01, east);
  const line = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0.05 }, { x: 3, y: 0 }, { x: 4, y: 3 }];
  eq('simplify drops near-collinear points, keeps corners', simplify(line, 0.5), [line[0], line[3], line[4]]);
  eq('simplify keeps bends above the tolerance', simplify(line, 0.01), line);
  const proj = projectOnRoute([[77.59, 12.97], [77.59, 12.98], [77.60, 12.98]], [0, 1112, 2200], { lat: 12.975, lon: 77.5901 });
  check('projectOnRoute returns nearest segment + cumulative progress', proj.index === 0 && Math.abs(proj.progress - 556) < 3 && proj.distance < 15, proj);
}

/* ------------------------------------------------------------------ */
type Call = { ch: string; data: number[]; withoutResponse: boolean };
function recordingWriter(calls: Call[], opts: { block?: boolean; fail?: boolean } = {}) {
  let release: (() => void) | null = null;
  const state = {
    block: Boolean(opts.block), fail: Boolean(opts.fail),
    waiters: [] as Array<() => void>,
  };
  const writer = (ch: string, data: Uint8Array, withoutResponse: boolean) => {
    calls.push({ ch, data: Array.from(data), withoutResponse });
    if (state.fail) { state.fail = false; return Promise.reject(new Error('GATT write failed')); }
    if (state.block) return new Promise<void>((resolve) => state.waiters.push(resolve));
    return Promise.resolve();
  };
  return { writer, state, release: () => { release?.(); } };
}

async function linkTests(): Promise<void> {
  console.log('\n[2] link queue');
  eq('payloadForMtu(23)', payloadForMtu(23), 20);
  eq('payloadForMtu(512) clamps to 244', payloadForMtu(512), 244);
  eq('payloadForMtu(100)', payloadForMtu(100), 97);
  eq('payloadForMtu(0) falls back to 20', payloadForMtu(0), 20);

  const link = new HudBleLink();
  const a = encodePose({ lat: 1, lon: 2, heading: 0, speedKmh: 1 });
  const b = encodePose({ lat: 3, lon: 4, heading: 0, speedKmh: 1 });
  check('writes are refused while detached', link.write(UUID.pose, a, { key: 'pose' }) === false);

  // ordering + keyed replacement while first write is in flight
  const calls: Call[] = [];
  const rec = recordingWriter(calls, { block: true });
  link.attach('dev-1', 20, rec.writer);
  eq('link exposes attached device id and payload', [link.device, link.payloadSize, link.connected], ['dev-1', 20, true]);
  check('pose accepted', link.write(UUID.pose, a, { key: 'pose', withoutResponse: true }) === true);
  await tick(5); // drain is now parked inside the first write
  const nav1 = encodeNavigation({ icon: 1, nextDistance: 100, remaining: 500, etaMinutes: 2, destination: { lat: 0, lon: 0 }, street: 'A' }, 20);
  const nav2 = encodeNavigation({ icon: 2, nextDistance: 200, remaining: 400, etaMinutes: 1, destination: { lat: 0, lon: 0 }, street: 'B' }, 20);
  const routeChunks = [new Uint8Array([1, 1, 1]), new Uint8Array([2, 2]), new Uint8Array([3])];
  link.write(UUID.nav, nav1, { key: 'nav' });
  link.write(UUID.nav, nav2, { key: 'nav' });
  link.write(UUID.route, routeChunks, { key: 'route' });
  link.write(UUID.pose, b, { key: 'pose', withoutResponse: true });
  rec.state.block = false;
  rec.state.waiters.splice(0).forEach((wake) => wake());
  await tick(15);
  eq('only one write is in flight at a time, stale jobs are dropped',
    calls.map((c) => [c.ch, c.withoutResponse, c.data.length]),
    [
      [UUID.pose, true, 14],
      [UUID.pose, true, 14],
      [UUID.nav, false, 19],
      [UUID.route, false, 3],
      [UUID.route, false, 2],
      [UUID.route, false, 1],
    ]);
  eq('latest pose payload wins', dv(new Uint8Array(calls[1].data)).getInt32(0, true), 3000000);
  eq('latest nav payload wins (icon 2)', calls[2].data[0], 2);
  eq('route chunks keep order', calls.slice(3).map((c) => c.data[0]), [1, 2, 3]);

  // write failure surfaces once and clears the backlog, link stays usable
  let errors = 0;
  link.onWriteError = () => { errors += 1; };
  const failCalls: Call[] = [];
  const failing = recordingWriter(failCalls, { fail: true });
  link.attach('dev-2', 20, failing.writer);
  link.write(UUID.nav, nav1, { key: 'nav' });
  link.write(UUID.route, routeChunks, { key: 'route' });
  await tick(10);
  check('write error is reported once', errors === 1, errors);
  eq('backlog is cleared after a write error', failCalls.length, 1);
  link.write(UUID.pose, a, { key: 'pose', withoutResponse: true });
  await tick(10);
  eq('link still writes after a recovered error', failCalls.length, 2);

  // detach mid-transfer
  link.onWriteError = () => { errors += 1; };
  const detachCalls: Call[] = [];
  const blocked = recordingWriter(detachCalls, { block: true });
  link.attach('dev-3', 20, blocked.writer);
  link.write(UUID.route, routeChunks, { key: 'route' });
  await tick(5);
  link.detach();
  blocked.state.block = false;
  blocked.state.waiters.splice(0).forEach((wake) => wake());
  await tick(10);
  eq('detach stops the remaining chunks', detachCalls.length, 1);
  eq('detach does not report a write error', errors, 1);
  check('detached link reports device null', link.device === null && !link.connected);
}

/* ------------------------------------------------------------------ */
const LAT0 = 12.97, LON0 = 77.59;
const M_PER_DEG_LAT = 111194.93;
const latAt = (metres: number) => LAT0 + metres / M_PER_DEG_LAT;
function straightRoute(): RouteData {
  const dists = [0, 250, 500, 750, 1000];
  return {
    coords: dists.map((d) => [LON0, latAt(d)] as [number, number]),
    pointCum: dists.slice(),
    totalGeom: 1000,
    distance: 1000,
    duration: 100,
    steps: [
      { icon: '', text: 'Start', type: 'depart', mod: '', key: 'flag', rot: 0, name: 'Start Rd', distance: 400, duration: 40, cum: 0, loc: null },
      { icon: '', text: 'Turn right onto Main St', type: 'turn', mod: 'right', key: 'up', rot: 90, name: 'Main St', distance: 600, duration: 60, cum: 400, loc: null },
      { icon: '', text: 'You arrived', type: 'arrive', mod: '', key: 'check', rot: 0, name: 'Main St', distance: 0, duration: 0, cum: 1000, loc: null },
    ],
  };
}

function decodeNav(bytes: Uint8Array) {
  const v = dv(bytes);
  const nameLen = v.getUint8(17);
  const out: any = {
    icon: bytes[0], nextDistance: v.getUint16(1, true), remaining: v.getUint32(3, true), etaMinutes: v.getUint16(7, true),
    destLat: v.getInt32(9, true) / 1e6, destLon: v.getInt32(13, true) / 1e6, street: ascii(bytes, 18, nameLen),
  };
  const ext = 18 + nameLen;
  if (ext < bytes.length && bytes[ext] === 0xa1) {
    const stopLen = bytes[ext + 1];
    out.nextStop = ascii(bytes, ext + 2, stopLen);
    const m = ext + 2 + stopLen;
    out.nextStopDistance = v.getUint16(m, true);
    out.routeProgress = bytes[m + 2];
    out.averageSpeedKmh = v.getUint16(m + 3, true) / 10;
  }
  return out;
}

async function engineTests(): Promise<void> {
  console.log('\n[3] engine + real link queue');
  let now = 1_000_000;
  let roadFetches = 0;
  let roadFailure = false;
  const engineLinkCalls: Array<{ ch: string; data: Uint8Array[] }> = [];
  const current: Record<string, Uint8Array[]> = {};
  const link: HudLink & { device: string | null; payloadSize: number } = {
    device: null,
    payloadSize: 20,
    write(characteristic, data, options) {
      if (!this.device) return false;
      const chunks = Array.isArray(data) ? data : [data];
      current[options?.key || characteristic] = chunks;
      engineLinkCalls.push({ ch: characteristic, data: chunks });
      return true;
    },
  };
  const engine = new HudEngine(link, {
    now: () => now,
    fetchRoads: async () => {
      roadFetches += 1;
      if (roadFailure) throw new Error('Overpass busy');
      return [[{ lat: LAT0, lon: LON0 - 0.001 }, { lat: latAt(300), lon: LON0 + 0.001 }]];
    },
  });
  const infos: HudInfo[] = [];
  engine.onInfo = (info) => infos.push({ ...info });
  const route = straightRoute();
  const dest = { lat: latAt(1000), lon: LON0, name: 'Office' };
  const fixAt = (metres: number, speed = 10, heading = 0) => engine.onFix({
    latitude: latAt(metres), longitude: LON0, heading, speed, accuracy: 3.5,
  });

  engine.setRoute(route, dest);
  check('setRoute emits route metadata immediately', infos[0]?.routeCount === 1 && infos[0]?.destinationName === 'Office', infos[0]);
  eq('nothing is written to the display before the link is up', engineLinkCalls.length, 0);

  // Attach a real link (payload 20) to prove chunking end to end.
  const allCalls: Array<{ ch: string; data: Uint8Array; wnr: boolean }> = [];
  const realLink = new HudBleLink();
  const adapter: HudLink = {
    get device() { return realLink.device; },
    get payloadSize() { return realLink.payloadSize; },
    write: (ch, data, opts) => realLink.write(ch, data, opts),
  };
  realLink.attach('dev', 20, async (ch, data, wnr) => { allCalls.push({ ch, data, wnr }); });
  const liveEngine = new HudEngine(adapter, {
    now: () => now,
    fetchRoads: async () => [[{ lat: LAT0, lon: LON0 - 0.001 }, { lat: latAt(300), lon: LON0 + 0.001 }]],
  });
  liveEngine.setRoute(route, dest);
  liveEngine.onFix({ latitude: LAT0, longitude: LON0, heading: 80, speed: 12.5, accuracy: 3.5 });
  await tick(10);
  const byChar: Record<string, Uint8Array[]> = {};
  for (const call of allCalls) (byChar[call.ch] ||= []).push(call.data);
  check('live engine writes pose, nav, route and roads over the real link',
    Object.keys(byChar).sort().join(',') === [UUID.nav, UUID.pose, UUID.roads, UUID.route].sort().join(','), Object.keys(byChar));
  check('live writes never exceed the negotiated payload', allCalls.every((c) => c.data.length <= 20), allCalls.map((c) => c.data.length));
  eq('pose goes out without response; everything else with response', allCalls.map((c) => c.wnr),
    allCalls.map((c) => c.ch === UUID.pose));
  {
    const poseBytes = byChar[UUID.pose][0];
    const pv = dv(poseBytes);
    check('live pose bytes carry position, heading and speed', poseBytes.length === 14 &&
      pv.getInt32(0, true) === Math.round(LAT0 * 1e6) && pv.getInt32(4, true) === Math.round(LON0 * 1e6) &&
      pv.getUint16(8, true) === 800 && pv.getUint16(10, true) === 450 && pv.getUint16(12, true) === 35,
      { lat: pv.getInt32(0, true), lon: pv.getInt32(4, true), h: pv.getUint16(8, true), sp: pv.getUint16(10, true), acc: pv.getUint16(12, true) });
    const nav = decodeNav(byChar[UUID.nav][0]);
    check('live nav bytes: first turn right in 400 m, 1000 m remaining', nav.icon === 2 && nav.nextDistance === 400 && nav.remaining === 1000, nav);
    check('live nav bytes: eta, destination, street (name cut to the 20-byte payload)', nav.etaMinutes === 2 && nav.destLat === Math.round(latAt(1000) * 1e6) / 1e6 && nav.street === 'Ma', nav);
    const firstRoute = byChar[UUID.route][0];
    const rv = dv(firstRoute);
    check('live route starts with anchor + total point count', firstRoute[0] === 0 && rv.getInt32(1, true) === Math.round(LAT0 * 1e6) &&
      rv.getInt32(5, true) === Math.round(LON0 * 1e6) && rv.getUint16(9, true) === 3, { seq: firstRoute[0], count: rv.getUint16(9, true) });
    const road = byChar[UUID.roads][0];
    check('roads payload is a polyline chunk anchored at the rider', road[0] === 0 && dv(road).getInt32(1, true) === Math.round(LAT0 * 1e6) &&
      dv(road).getUint16(9, true) === 3, { seq: road[0], count: dv(road).getUint16(9, true) });
  }
  realLink.detach();

  // route -> pose -> nav -> route chunks on the mock link (48-byte payload = typical phone MTU)
  link.payloadSize = 48;
  link.device = 'mock';
  fixAt(0);
  check('first fix sends pose (14 bytes)', current.pose?.[0].length === 14);
  {
    const nav = decodeNav(current.nav[0]);
    check('upcoming maneuver is the right turn 400 m ahead', nav.icon === 2 && nav.nextDistance === 400 && nav.remaining === 1000, nav);
    check('nav includes destination, street and extended fields', nav.street === 'Main St' && nav.nextStop === 'Office' &&
      nav.nextStopDistance === 1000 && nav.averageSpeedKmh === 36, nav);
    check('straight route simplifies to start, end and a break marker in one chunk', current.route.length === 1 &&
      dv(current.route[0]).getUint16(9, true) === 3 && current.route[0].length === 23,
      current.route.map((c) => [c[0], c.length]));
    const pts: Array<[number, number]> = [];
    current.route.forEach((c, ci) => {
      const v = dv(c);
      for (let off = ci === 0 ? 11 : 1; off < c.length; off += 4) pts.push([v.getInt16(off, true), v.getInt16(off + 2, true)]);
    });
    check('route points decode to start, end (1000 m north) and BREAK_POINT', pts.length === 3 && pts[0][0] === 0 && pts[0][1] === 0 &&
      Math.abs(pts[1][1] - 1000) <= 2 && Math.abs(pts[1][0]) <= 1 && pts[2][0] === BREAK_POINT && pts[2][1] === BREAK_POINT, pts);
  }
  await tick(5);
  eq('roads fetched once after the first fix', roadFetches, 1);
  check('roads chunk has break terminator point', dv(current.roads[0]).getUint16(9, true) === 3);

  // No duplicate nav while nothing changed materially
  engineLinkCalls.length = 0;
  now += 1000;
  fixAt(2); // 2 m ahead, same step, same rounded signature
  eq('steady riding re-sends pose but not unchanged nav', engineLinkCalls.map((c) => c.ch), [UUID.pose]);
  check('no route refresh within 400 m of the anchor', !engineLinkCalls.some((c) => c.ch === UUID.route));

  // Past the turn: next is arrival, route re-anchors after 400 m
  engineLinkCalls.length = 0;
  now += 1000;
  fixAt(420, 10, 90);
  {
    const nav = decodeNav(current.nav[0]);
    check('after the turn the next step is arrival 580 m away', nav.icon === 8 && nav.nextDistance === 580 && nav.remaining === 580, nav);
    check('route is re-sent from the new anchor', engineLinkCalls.some((c) => c.ch === UUID.route));
    const anchor = dv(current.route[0]);
    check('new anchor is the current position', anchor.getInt32(1, true) === Math.round(latAt(420) * 1e6), anchor.getInt32(1, true));
    check('new route skips geometry behind the rider', dv(current.route[0]).getUint16(9, true) < 5);
  }
  await tick(5);
  eq('roads refresh after 300 m from the last anchor', roadFetches, 2);
  now += 1000;
  fixAt(440, 10, 90);
  await tick(5);
  eq('roads are not re-fetched within 300 m', roadFetches, 2);

  // Overpass failure -> error reported, retry throttled
  roadFailure = true;
  now += 1000;
  fixAt(905, 10, 90); // 485 m from the last roads anchor -> tries again and fails
  await tick(5);
  eq('failed roads attempt counted', roadFetches, 3);
  check('road fetch failure is reported on info.mapError', String(infos[infos.length - 1]?.mapError).includes('Overpass busy'), infos[infos.length - 1]);
  roadFailure = false;
  now += 1000; // 1 s later, still inside the 15 s retry window
  fixAt(910, 10, 90);
  await tick(5);
  eq('failed road fetch waits before retrying', roadFetches, 3);
  now += 15000;
  fixAt(915, 10, 90);
  await tick(5);
  eq('roads retry succeeds after the wait', roadFetches, 4);

  // Arrival clears the HUD (NO_ROUTE + empty polyline) and stops nav updates
  now += 1000;
  fixAt(990, 10, 90);
  await tick(5);
  check('arrival sends NO_ROUTE on the nav characteristic', current.nav?.[0][0] === NO_ROUTE, current.nav?.[0][0]);
  check('arrival sends an empty polyline (count 0)', current.route?.length === 1 && dv(current.route[0]).getUint16(9, true) === 0, current.route?.length);
  check('arrival is emitted to the app', infos[infos.length - 1]?.arrived === true);
  engineLinkCalls.length = 0;
  now += 1000;
  fixAt(995, 0, 90);
  eq('after arrival only the pose keeps flowing', engineLinkCalls.map((c) => c.ch), [UUID.pose]);

  // Clear while disconnected -> resync on reconnect sends pose + clear
  link.device = null;
  now += 1000;
  fixAt(100, 10, 0); // offline again, no route active
  engineLinkCalls.length = 0;
  engine.setRoute(route, dest);
  engine.clearRoute();
  eq('nothing is written while offline', engineLinkCalls.length, 0);
  link.device = 'mock';
  engine.resync();
  check('resync after reconnect re-sends pose and clears the HUD', engineLinkCalls.some((c) => c.ch === UUID.pose) &&
    current.nav?.[0][0] === NO_ROUTE && dv(current.route[0]).getUint16(9, true) === 0,
    { calls: engineLinkCalls.map((c) => c.ch), icon: current.nav?.[0][0] });
  engineLinkCalls.length = 0;
  engine.setRoute(route, dest);
  check('a new route at 100 m starts guidance from the rider', engineLinkCalls.some((c) => c.ch === UUID.route) &&
    current.nav?.[0][0] !== NO_ROUTE && decodeNav(current.nav[0]).nextDistance === 300,
    { calls: engineLinkCalls.map((c) => c.ch), nav: decodeNav(current.nav[0]) });

  // Route switch (alternative route) while connected
  const altSteps = straightRoute().steps.map((s, i) => (i === 1
    ? { ...s, mod: 'left', text: 'Turn left onto Side St', name: 'Side St', cum: 600 }
    : s));
  const alt: RouteData = { ...straightRoute(), duration: 90, steps: altSteps };
  engineLinkCalls.length = 0;
  engine.setRoute(alt, { lat: latAt(1000), lon: LON0, name: 'Office' });
  {
    const nav = decodeNav(current.nav[0]);
    check('switching routes pushes the new first maneuver', nav.icon === 1 && nav.nextDistance === 500 && nav.street === 'Side St', nav);
    check('switching routes re-sends the polyline', engineLinkCalls.some((c) => c.ch === UUID.route));
  }
  engine.clearRoute();
  check('clearRoute emits empty route info', infos[infos.length - 1]?.routeCount === 0 && infos[infos.length - 1]?.icon === null);
}

(async () => {
  await linkTests();
  await engineTests();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failed checks:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
})().catch((error) => { console.error(error); process.exit(1); });
