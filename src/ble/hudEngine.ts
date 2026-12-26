import type { RouteData } from '../lib';
import {
  BREAK_POINT,
  clampInt16,
  haversine,
  projectOnRoute,
  simplify,
  toLocal,
} from './geo';
import type { LatLon, LocalPoint } from './geo';
import {
  NO_ROUTE,
  UUID,
  chunkPolyline,
  encodeNavigation,
  encodePose,
} from './protocol';

const ROAD_RADIUS = 800;
const ROAD_REFRESH = 300;
const ROUTE_AHEAD = 5000;
const ROUTE_REFRESH = 400;
const ARRIVE = 25;
const MAX_ROUTE_POINTS = 300;
const MAX_ROAD_POINTS = 680;

export type HudFix = {
  latitude: number;
  longitude: number;
  heading?: number | null;
  speed?: number | null;
  accuracy?: number | null;
};

export type HudDestination = {
  lat: number;
  lon: number;
  name?: string;
};

export interface HudLink {
  readonly device: unknown | null;
  readonly payloadSize: number;
  write(
    characteristic: string,
    data: Uint8Array | Uint8Array[],
    options?: { key?: string; withoutResponse?: boolean },
  ): boolean;
}

export type HudInfo = {
  arrived?: boolean;
  speedKmh?: number;
  averageSpeedKmh?: number;
  icon?: number | null;
  nextDistance?: number | null;
  remaining?: number | null;
  etaMinutes?: number | null;
  estimatedArrival?: number;
  street?: string;
  destinationName?: string;
  nextStop?: string;
  nextStopDistance?: number | null;
  routeProgress?: number;
  routeCoordinates?: Array<[number, number]>;
  routeCount?: number;
  routeChoices?: Array<{ index: number; distance: number; duration: number }>;
  selectedRoute?: number;
  stops?: HudDestination[];
  mapError?: string;
  routeWarning?: string;
  routeNotice?: string;
};

export type HudEngineOptions = {
  fetchRoads?: (center: LatLon, radius: number) => Promise<RoadWay[]>;
  now?: () => number;
};

/** A road way; `major` marks arterials (drawn thicker) vs local streets. */
export type RoadWay = LatLon[] & { major?: boolean };

/** Road-class markers inside the roads polyline. They are far off-screen so
 *  older firmware simply clips them away, while new firmware switches line
 *  weight: (-32767,-32767) = major, (-32767,-32766) = minor. */
export const ROAD_MAJOR_MARKER: LocalPoint = { x: -32767, y: -32767 };
export const ROAD_MINOR_MARKER: LocalPoint = { x: -32767, y: -32766 };

function simplifyRuns(
  runs: LocalPoint[][],
  maxPoints: number,
  tolerance: number,
): LocalPoint[] {
  let result: LocalPoint[];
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

function simplifyRoadRuns(
  runs: Array<{ pts: LocalPoint[]; major: boolean }>,
  maxPoints: number,
  tolerance: number,
): LocalPoint[] {
  let result: LocalPoint[];
  do {
    result = [];
    let prevMajor = false;  // minor is the default, so only class changes cost a marker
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

function splitRoadsAtRadius(localPoints: LocalPoint[], radius: number): LocalPoint[][] {
  const runs: LocalPoint[][] = [];
  let current: LocalPoint[] = [];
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

/** Maps road-book manoeuvres (OSRM `type` + `modifier`, or legacy type-only values) to the BikeNav HUD icon byte. */
export function turnIcon(type: string, modifier = ''): number {
  const t = String(type || '').toLowerCase().trim();
  const m = String(modifier || '').toLowerCase().trim();
  if (t === 'arrive' || t.includes('arrive')) return 8;
  if (t.includes('roundabout') || t.includes('rotary')) return 9;
  switch (m) {
    case 'uturn': case 'u-turn': return 7;
    case 'sharp left': return 5;
    case 'sharp right': return 6;
    case 'slight left': return 3;
    case 'slight right': return 4;
    case 'left': return 1;
    case 'right': return 2;
    default: break;
  }
  switch (t) {
    case 'left': return 1;
    case 'right': return 2;
    case 'slight left': return 3;
    case 'slight right': return 4;
    case 'sharp left': return 5;
    case 'sharp right': return 6;
    case 'uturn': case 'u-turn': return 7;
    default: return 0;
  }
}

export async function fetchNearbyRoads(center: LatLon, radius = ROAD_RADIUS): Promise<RoadWay[]> {
  const major = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary',
    'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
  const classes = [...major, 'unclassified', 'residential', 'service', 'living_street', 'road'].join('|');
  const query = `[out:json][timeout:10];way["highway"~"^(${classes})$"]` +
    `(around:${radius},${center.lat},${center.lon});out geom;`;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
  try {
    const response = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'BikeNavHUD/1.0 (personal navigation display)',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller?.signal,
    });
    if (!response.ok) throw new Error(`Road data service returned HTTP ${response.status}.`);
    const data = await response.json();
    if (!Array.isArray(data?.elements)) throw new Error('Road data service returned an invalid response.');
    return data.elements
      .filter((element: any) => Array.isArray(element?.geometry))
      .map((element: any) => {
        const points: LatLon[] = element.geometry
          .map((point: any) => ({ lat: Number(point.lat), lon: Number(point.lon) }))
          .filter((point: LatLon) => Number.isFinite(point.lat) && Number.isFinite(point.lon));
        return Object.assign(points, { major: major.has(String(element?.tags?.highway || '')) });
      })
      .filter((way: LatLon[]) => way.length >= 2);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class HudEngine {
  readonly link: HudLink;
  onInfo: ((info: HudInfo) => void) | null = null;

  private readonly fetchRoads: (center: LatLon, radius: number) => Promise<RoadWay[]>;
  private readonly now: () => number;

  private info: HudInfo = {};
  private position: LatLon | null = null;
  private lastFix: HudFix | null = null;
  private heading = 0;
  private speedKmh = 0;
  private destination: HudDestination | null = null;
  private route: RouteData | null = null;
  private routeAnchor: LatLon | null = null;
  private roadsAnchor: LatLon | null = null;
  private roadsRetryAt = 0;
  private loadingRoads = false;
  private navigationSignature = '';
  private speedSamples: Array<{ at: number; speedKmh: number }> = [];
  private averageSpeedKmh = 0;
  private clearPending = false;

  constructor(link: HudLink, options: HudEngineOptions = {}) {
    this.link = link;
    this.fetchRoads = options.fetchRoads || fetchNearbyRoads;
    this.now = options.now || (() => Date.now());
  }

  private emit(patch: HudInfo): void {
    this.info = { ...this.info, ...patch };
    this.onInfo?.(this.info);
  }

  /** Resets transfer anchors and immediately resends state after (re)connecting. */
  resync(): void {
    this.routeAnchor = null;
    this.roadsAnchor = null;
    this.roadsRetryAt = 0;
    this.navigationSignature = '';
    if (this.lastFix) this.onFix(this.lastFix);
    if (!this.route && this.clearPending) this.sendClear();
  }

  onFix(coords: HudFix): void {
    const position: LatLon = { lat: coords.latitude, lon: coords.longitude };
    const speed = Number.isFinite(coords.speed) && (coords.speed as number) > 0
      ? (coords.speed as number)
      : 0;
    const speedKmh = speed * 3.6;
    const now = this.now();
    this.speedSamples.push({ at: now, speedKmh });
    this.speedSamples = this.speedSamples.filter((sample) => now - sample.at <= 5 * 60 * 1000);
    this.averageSpeedKmh = this.speedSamples.length
      ? this.speedSamples.reduce((total, sample) => total + sample.speedKmh, 0) /
        this.speedSamples.length
      : 0;
    if (Number.isFinite(coords.heading) && (coords.heading as number) >= 0 && speed > 1) {
      this.heading = coords.heading as number;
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
        accuracyMeters: coords.accuracy ?? 0,
      }),
      { key: 'pose', withoutResponse: true },
    );
    void this.refreshRoads(position);
    if (this.route) this.refreshRoute(position, speedKmh);
    else this.emit({ speedKmh, averageSpeedKmh: this.averageSpeedKmh });
  }

  setRoute(route: RouteData | null, destination?: HudDestination | null): void {
    if (!route) {
      this.clearRoute();
      return;
    }
    const last = route.coords?.[route.coords.length - 1];
    const dest: HudDestination = destination &&
      Number.isFinite(destination.lat) && Number.isFinite(destination.lon)
      ? {
          lat: Number(destination.lat),
          lon: Number(destination.lon),
          name: destination.name || 'Destination',
        }
      : {
          lat: last?.[1] ?? 0,
          lon: last?.[0] ?? 0,
          name: 'Destination',
        };
    this.route = route;
    this.destination = dest;
    this.routeAnchor = null;
    this.navigationSignature = '';
    this.clearPending = false;
    this.emit({
      arrived: false,
      destinationName: dest.name || 'Destination',
      routeCoordinates: route.coords,
      routeCount: 1,
      routeChoices: [{ index: 0, distance: route.distance, duration: route.duration }],
      selectedRoute: 0,
      routeWarning: '',
      mapError: '',
    });
    if (this.position) this.refreshRoute(this.position, this.speedKmh);
  }

  clearRoute(): void {
    this.route = null;
    this.destination = null;
    this.routeAnchor = null;
    this.navigationSignature = '';
    this.sendClear();
    this.emit({
      arrived: false,
      icon: null,
      nextDistance: null,
      remaining: null,
      etaMinutes: null,
      street: '',
      destinationName: '',
      nextStop: '',
      nextStopDistance: null,
      routeProgress: 0,
      averageSpeedKmh: this.averageSpeedKmh,
      routeCoordinates: [],
      routeCount: 0,
      routeChoices: [],
      selectedRoute: 0,
      stops: [],
    });
  }

  private sendClear(): void {
    const origin = { lat: 0, lon: 0 };
    const navOk = this.link.write(
      UUID.nav,
      encodeNavigation({
        icon: NO_ROUTE,
        nextDistance: 0,
        remaining: 0,
        etaMinutes: 0,
        destination: origin,
        street: '',
        nextStop: '',
        nextStopDistance: 0,
        routeProgress: 0,
        averageSpeedKmh: 0,
      }, this.link.payloadSize),
      { key: 'nav' },
    );
    const routeOk = this.link.write(
      UUID.route,
      chunkPolyline(origin, [], this.link.payloadSize),
      { key: 'route' },
    );
    this.clearPending = !(navOk && routeOk);
  }

  private cumulativeFor(route: RouteData): number[] {
    if (Array.isArray(route.pointCum) && route.pointCum.length === route.coords.length) {
      return route.pointCum;
    }
    const cumulative = [0];
    for (let i = 1; i < route.coords.length; i += 1) {
      cumulative.push(cumulative[i - 1] + haversine(
        { lat: route.coords[i - 1][1], lon: route.coords[i - 1][0] },
        { lat: route.coords[i][1], lon: route.coords[i][0] },
      ));
    }
    return cumulative;
  }

  private refreshRoute(position: LatLon, speedKmh: number): void {
    const route = this.route;
    if (!route) return;
    const cumulative = this.cumulativeFor(route);
    const total = Number.isFinite(route.totalGeom) && route.totalGeom > 0
      ? route.totalGeom
      : (cumulative[cumulative.length - 1] ?? route.distance ?? 0);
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
    const plannedSpeedKmh = route.duration > 0 ? (total / route.duration) * 3.6 : 0;
    const etaSpeedKmh = this.speedSamples.length
      ? Math.max(5, this.averageSpeedKmh)
      : plannedSpeedKmh;
    const etaMinutes = etaSpeedKmh > 0
      ? Math.ceil((remaining * 0.06) / etaSpeedKmh)
      : 0;
    const icon = step ? turnIcon(step.type, step.mod) : 0;
    const nextStopName = this.destination?.name || 'Destination';
    const nextStopDistance = remaining;
    const routeProgress = total > 0
      ? Math.max(0, Math.min(100, Math.round((projection.progress / total) * 100)))
      : 0;
    const signature = [
      icon,
      Math.round(nextDistance / 5),
      Math.round(remaining / 10),
      etaMinutes,
      nextStopName,
      Math.round(nextStopDistance / 10),
      routeProgress,
      Math.round(this.averageSpeedKmh),
    ].join('|');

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
            lon: this.destination?.lon ?? position.lon,
          },
          street: step?.name || '',
          nextStop: nextStopName,
          nextStopDistance,
          routeProgress,
          averageSpeedKmh: this.averageSpeedKmh,
        }, this.link.payloadSize),
        { key: 'nav' },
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
      estimatedArrival: this.now() + etaMinutes * 60 * 1000,
      averageSpeedKmh: this.averageSpeedKmh,
      street: step?.name || '',
      destinationName: this.destination?.name || 'Destination',
      nextStop: nextStopName,
      nextStopDistance,
      routeProgress,
      routeCoordinates: route.coords,
      routeCount: 1,
    });
  }

  private sendRoute(position: LatLon, startIndex: number): void {
    const route = this.route;
    if (!route) return;
    const coords = route.coords;
    const anchor = { ...position };
    const points: LatLon[] = [position];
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
      2,
    );
    if (this.link.write(
      UUID.route,
      chunkPolyline(anchor, localPoints, this.link.payloadSize),
      { key: 'route' },
    )) this.routeAnchor = anchor;
  }

  private async refreshRoads(position: LatLon): Promise<void> {
    if (!this.link.device) return;
    if (this.loadingRoads || this.now() < this.roadsRetryAt) return;
    if (this.roadsAnchor && haversine(this.roadsAnchor, position) < ROAD_REFRESH) return;
    this.loadingRoads = true;
    try {
      const anchor = { ...position };
      const ways = await this.fetchRoads(anchor, ROAD_RADIUS);
      const runs: Array<{ pts: LocalPoint[]; major: boolean }> = [];
      for (const way of ways) {
        const major = way.major === true;
        for (const pts of splitRoadsAtRadius(
          way.map((point) => toLocal(anchor, point)),
          ROAD_RADIUS * 1.5,
        )) runs.push({ pts, major });
      }
      const points = simplifyRoadRuns(runs, MAX_ROAD_POINTS, 2.0);
      if (this.link.write(
        UUID.roads,
        chunkPolyline(anchor, points, this.link.payloadSize),
        { key: 'roads' },
      )) this.roadsAnchor = anchor;
    } catch (error: any) {
      this.roadsRetryAt = this.now() + 15000;
      this.emit({ mapError: `Nearby roads unavailable: ${error?.message || error}` });
    } finally {
      this.loadingRoads = false;
    }
  }
}
