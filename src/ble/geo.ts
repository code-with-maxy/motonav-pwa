const EARTH_RADIUS = 6371000;
const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

export const BREAK_POINT = -32768;
export const clampInt16 = (value: number) => Math.max(-32767, Math.min(32767, Math.round(value)));

export type LatLon = { lat: number; lon: number };
export type LocalPoint = { x: number; y: number };

export function haversine(a: LatLon, b: LatLon): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLon = toRadians(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * sinLon ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function toLocal(anchor: LatLon, point: LatLon): LocalPoint {
  return {
    x: toRadians(point.lon - anchor.lon) * EARTH_RADIUS * Math.cos(toRadians(anchor.lat)),
    y: toRadians(point.lat - anchor.lat) * EARTH_RADIUS,
  };
}

function segmentDistance(point: LocalPoint, start: LocalPoint, end: LocalPoint): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared
    ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared))
    : 0;
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

export function simplify(points: LocalPoint[], tolerance: number): LocalPoint[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop() as [number, number];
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

export type Projection = { distance: number; index: number; progress: number };

/**
 * Projects a GPS position onto a route geometry, returning the nearest
 * segment index, the distance to the route in metres and the cumulative
 * distance travelled along the route.
 */
export function projectOnRoute(
  coords: Array<[number, number]>,
  cumulative: number[],
  position: LatLon,
): Projection {
  if (!coords.length) return { distance: Infinity, index: 0, progress: 0 };
  if (coords.length === 1) {
    return {
      distance: haversine(position, { lon: coords[0][0], lat: coords[0][1] }),
      index: 0,
      progress: 0,
    };
  }
  const scaleX = 111320 * Math.cos((position.lat * Math.PI) / 180);
  const scaleY = 111320;
  let best: Projection = { distance: Infinity, index: 0, progress: 0 };
  let ax = (coords[0][0] - position.lon) * scaleX;
  let ay = (coords[0][1] - position.lat) * scaleY;

  for (let i = 0; i < coords.length - 1; i += 1) {
    const bx = (coords[i + 1][0] - position.lon) * scaleX;
    const by = (coords[i + 1][1] - position.lat) * scaleY;
    const sx = bx - ax;
    const sy = by - ay;
    const lengthSquared = sx * sx + sy * sy;
    const t = lengthSquared
      ? Math.max(0, Math.min(1, -(ax * sx + ay * sy) / lengthSquared))
      : 0;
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
