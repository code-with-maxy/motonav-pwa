import { BREAK_POINT, clampInt16 } from './geo';

/**
 * BLE HUD protocol shared with the BikeNav-HUD ESP32 display.
 * UUIDs and byte layouts are kept byte-for-byte compatible with the old
 * BikeNav app so either firmware generation can talk to this app.
 */
export const UUID = {
  service: '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
  pose: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
  route: '1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e',
  roads: '9a8ca9ef-e43f-4157-9fee-c37a3d7dc12d',
  nav: 'e3223119-9445-4e96-a4a1-85358c4046a2',
} as const;

export const NO_ROUTE = 255;

export type PoseInput = {
  lat: number;
  lon: number;
  heading?: number;
  speedKmh: number;
  accuracyMeters?: number;
};

export type NavigationInput = {
  icon: number;
  nextDistance: number;
  remaining: number;
  etaMinutes: number;
  destination: { lat: number; lon: number };
  street?: string;
  nextStop?: string;
  nextStopDistance?: number;
  routeProgress?: number;
  averageSpeedKmh?: number;
  speedLimitKmh?: number;
};

type View = {
  bytes: Uint8Array;
  view: DataView;
};

function alloc(length: number): View {
  const bytes = new Uint8Array(length);
  return { bytes, view: new DataView(bytes.buffer) };
}

function asciiBytes(value: unknown): number[] {
  const text = String(value ?? '').replace(/[^\x20-\x7e]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) bytes.push(text.charCodeAt(i) & 0xff);
  return bytes;
}

function finiteNumber(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function encodePose({
  lat,
  lon,
  heading = 0,
  speedKmh,
  accuracyMeters = 0,
}: PoseInput): Uint8Array {
  const { bytes, view } = alloc(14);
  const normalizedHeading = (((finiteNumber(heading) % 360) + 360) % 360) * 10;
  view.setInt32(0, Math.round(finiteNumber(lat) * 1e6), true);
  view.setInt32(4, Math.round(finiteNumber(lon) * 1e6), true);
  view.setUint16(8, Math.min(3599, Math.round(normalizedHeading)) >>> 0, true);
  view.setUint16(10, Math.min(65535, Math.max(0, Math.round(finiteNumber(speedKmh) * 10))) >>> 0, true);
  const accuracyDecimeters = Number.isFinite(accuracyMeters) && accuracyMeters > 0
    ? Math.min(65535, Math.round(accuracyMeters * 10))
    : 0;
  view.setUint16(12, accuracyDecimeters, true);
  return bytes;
}

export function encodeNavigation({
  icon,
  nextDistance,
  remaining,
  etaMinutes,
  destination,
  street = '',
  nextStop = '',
  nextStopDistance = 0,
  routeProgress = 0,
  averageSpeedKmh = 0,
  speedLimitKmh = 0,
}: NavigationInput, payloadSize: number): Uint8Array {
  const nameBytes = asciiBytes(street);
  const stopBytes = asciiBytes(nextStop);
  const hasExtension = payloadSize >= 26;
  const textBudget = Math.max(0, payloadSize - 26);
  const maxNameLength = Math.max(0, Math.min(24, hasExtension ? Math.ceil(textBudget / 2) : payloadSize - 18));
  const nameLength = Math.min(maxNameLength, nameBytes.length);
  const stopNameLength = hasExtension
    ? Math.min(24, stopBytes.length, Math.max(0, textBudget - nameLength))
    : 0;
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
    view.setUint8(extensionOffset, 0xa1);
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

export function chunkPolyline(
  anchor: { lat: number; lon: number },
  points: Array<{ x: number; y: number }>,
  payloadSize: number,
): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  let pointIndex = 0;
  let sequence = 0;
  while (pointIndex < points.length || sequence === 0) {
    const firstChunk = sequence === 0;
    const headerLength = firstChunk ? 11 : 1;
    const pointsPerChunk = Math.max(1, Math.floor((payloadSize - headerLength) / 4));
    const count = Math.min(pointsPerChunk, points.length - pointIndex);
    const { bytes, view } = alloc(headerLength + count * 4);
    view.setUint8(0, sequence & 0xff);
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
      throw new Error('Polyline exceeds BLE transfer sequence capacity.');
    }
  }
  return chunks;
}
