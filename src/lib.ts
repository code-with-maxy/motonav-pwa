// FS Mini Nav — shared logic: geo math, place search (Photon+Nominatim race,
// cache, fuzzy), OSRM routing. Ported from the single-file build.

export type Place = {
  lon: number; lat: number; title: string; sub: string; kind: string; label: string;
};
export type PlacePoint = { lon: number; lat: number; label: string; title: string; lockToGps?: boolean };
export type Step = {
  icon: string; text: string; type: string; mod: string; key: string; rot: number;
  name: string; distance: number; duration: number; cum: number; loc: [number, number] | null;
};
export type RouteData = {
  coords: [number, number][];
  pointCum: number[];
  totalGeom: number;
  distance: number;
  duration: number;
  steps: Step[];
};

/* ---------------- math / formatting ---------------- */
export function fmtDist(m: number | null | undefined): string {
  if (m == null) return '';
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km`;
}
export function fmtDur(s: number): string {
  const min = Math.round(s / 60);
  if (min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), r = min % 60;
  return `${h} h${r ? ` ${r} min` : ''}`;
}
export function arrivalTime(sec: number): string {
  const d = new Date(Date.now() + sec * 1000);
  let h = d.getHours();
  const m = ('0' + d.getMinutes()).slice(-2);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  return `${h}:${m} ${ap}`;
}
export function hav(alon: number, alat: number, blon: number, blat: number): number {
  const R = 6371000;
  const p1 = (alat * Math.PI) / 180, p2 = (blat * Math.PI) / 180;
  const dp = ((blat - alat) * Math.PI) / 180, dl = ((blon - alon) * Math.PI) / 180;
  const x = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
export function bearingDeg(alon: number, alat: number, blon: number, blat: number): number {
  const x = (blon - alon) * Math.cos(((alat + blat) / 2) * (Math.PI / 180));
  const y = blat - alat;
  const b = (Math.atan2(x, y) * 180) / Math.PI;
  return ((b % 360) + 360) % 360;
}
export function shortestLerp(a: number, b: number, t: number): number {
  const d = (((b - a + 540) % 360) - 180);
  return (((a + d * t) % 360) + 360) % 360;
}
export function normQ(s: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
export function lev(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev: number[] = [], cur: number[] = [];
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}
export function fuzzyFilter(q: string, list: Place[]): Place[] {
  const nq = normQ(q);
  if (!nq) return [];
  return list.filter((p) => {
    const cand = normQ(`${p.title} ${p.sub}`);
    if (cand.includes(nq)) return true;
    for (const w of cand.split(' ')) {
      if (w.length >= 4 && (lev(nq, w) <= 2 || w.startsWith(nq))) return true;
    }
    return lev(nq, normQ(p.title)) <= 2;
  });
}

/* ---------------- fetch with timeout ---------------- */
function fetchTimeout(url: string, opts: RequestInit, ms: number, outer?: AbortSignal): Promise<Response> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer: any = null;
  if (ctrl) {
    timer = setTimeout(() => { try { ctrl.abort(); } catch { /* noop */ } }, ms);
    if (outer) {
      if (outer.aborted) { try { ctrl.abort(); } catch { /* noop */ } }
      else if (outer.addEventListener) outer.addEventListener('abort', () => { try { ctrl.abort(); } catch { /* noop */ } }, { once: true });
    }
    opts = { ...opts, signal: ctrl.signal };
  }
  return fetch(url, opts).then(
    (r) => { if (timer) clearTimeout(timer); return r; },
    (err) => { if (timer) clearTimeout(timer); throw err; },
  );
}

/* ---------------- place search ---------------- */
function kindLabel(m: any): string {
  const c = m?.class || '', t = m?.type || '';
  if (c === 'boundary') return 'Region centre (area)';
  if (c === 'place') {
    if (t === 'city') return 'City';
    if (t === 'town') return 'Town';
    if (t === 'village') return 'Village';
    if (t === 'suburb' || t === 'neighbourhood') return 'Area';
    return 'Place';
  }
  return 'Place';
}
function photonNormalise(f: any): Place {
  const p = f.properties || {}, c = f.geometry.coordinates;
  const parts: string[] = [];
  if (p.name) parts.push(p.name);
  if (p.city && p.city !== p.name) parts.push(p.city);
  if (p.state && p.state !== p.city && p.state !== p.name) parts.push(p.state);
  const title = p.name || parts.join(', ');
  let sub = parts.join(', ');
  if (p.country && !sub.includes(p.country)) sub += sub ? `, ${p.country}` : p.country;
  if (p.postcode && !sub.includes(p.postcode)) sub += sub ? `, ${p.postcode}` : String(p.postcode);
  const kindMap: Record<string, string> = {
    city: 'City', town: 'Town', village: 'Village', suburb: 'Area',
    neighbourhood: 'Area', house: 'Address', street: 'Street', administrative: 'Region',
  };
  return { lon: c[0], lat: c[1], title, sub: sub || title, kind: kindMap[p.osm_value] || 'Place', label: sub || title };
}
function nominatimSearchP(q: string, bias: { lat: number; lon: number } | null, signal?: AbortSignal): Promise<Place[]> {
  let url = `https://nominatim.openstreetmap.org/search?format=json&limit=10&addressdetails=1&q=${encodeURIComponent(q)}`;
  if (bias) {
    const dLa = 0.6, dLo = 0.6 / Math.max(0.35, Math.cos((bias.lat * Math.PI) / 180));
    url += `&viewbox=${bias.lon - dLo},${bias.lat + dLa},${bias.lon + dLo},${bias.lat - dLa}`;
  }
  return fetchTimeout(url, { headers: { Accept: 'application/json' } }, 3000, signal)
    .then((r) => r.json())
    .then((list: any[]) => {
      list = list || [];
      const places = list.filter((m) => m?.class !== 'boundary');
      if (places.length) list = places;
      return list.map((m) => {
        const parts = String(m.display_name || '').split(',');
        return {
          lon: parseFloat(m.lon), lat: parseFloat(m.lat), label: m.display_name,
          title: parts.slice(0, 2).join(','), kind: kindLabel(m), sub: m.display_name,
        } as Place;
      });
    });
}
function dedupePlaces(a: Place[], b: Place[]): Place[] {
  const byKey = new Map<string, Place>();
  const out: Place[] = [];
  for (const p of [...(a || []), ...(b || [])]) {
    const key = `${Math.round(p.lat * 10000)},${Math.round(p.lon * 10000)}`;
    const ex = byKey.get(key);
    if (!ex) { byKey.set(key, p); out.push(p); }
    else if ((p.sub || '').length > (ex.sub || '').length) Object.assign(ex, p);
  }
  return out;
}
function matchScore(p: Place, nq: string): number {
  if (!nq) return 0;
  const t = normQ(p.title || ''), s = normQ(p.sub || '');
  if (t === nq) return 100;
  if (t.startsWith(nq)) return 88;
  if (t.split(' ').some((w) => w.startsWith(nq))) return 74;
  if (t.includes(nq)) return 60;
  if (s.includes(nq)) return 46;
  const words = nq.split(' ').filter((w) => w.length > 1);
  if (words.length && words.every((w) => t.includes(w) || s.includes(w))) return 38;
  return 0;
}
function rankPlaces(list: Place[], q: string, bias: { lat: number; lon: number } | null): Place[] {
  // Relevance first (how well the name matches the typed query), distance as a
  // gentle bias only. Nearest-first sorting buried exact-name hits further away.
  const nq = normQ(q);
  const rows = list.map((p, i) => ({
    p, i,
    score: matchScore(p, nq),
    dist: bias ? hav(bias.lon, bias.lat, p.lon, p.lat) / 1000 : 0,
  }));
  rows.sort((a, b) => {
    const adj = (r: { score: number; dist: number }) => r.score - Math.min(12, r.dist * 0.25);
    const d = adj(b) - adj(a);
    return d !== 0 ? d : a.i - b.i;
  });
  return rows.map((r) => r.p);
}

const searchCache = new Map<string, { t: number; v: Place[] }>();
let searchAbort: AbortController | null = null;

export function searchPlacesP(
  qRaw: string,
  bias: { lat: number; lon: number } | null,
  savedHome: PlacePoint | null,
  onEnriched?: (merged: Place[]) => void,
): Promise<Place[]> {
  const q = (qRaw || '').trim();
  if (q.length < 2) return Promise.resolve([]);
  if (q.toLowerCase() === 'home' && savedHome) {
    return Promise.resolve([{ lon: savedHome.lon, lat: savedHome.lat, title: 'Home', sub: savedHome.label, kind: 'Saved', label: savedHome.label }]);
  }
  const biasKey = bias ? `${Math.round(bias.lat * 50) / 50},${Math.round(bias.lon * 50) / 50}` : '';
  const cacheKey = `${q.toLowerCase()}|${biasKey}`;
  const hit = searchCache.get(cacheKey);
  if (hit && Date.now() - hit.t < 300000) return Promise.resolve(hit.v);

  if (searchAbort) { try { searchAbort.abort(); } catch { /* noop */ } }
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  searchAbort = ctrl;
  const signal = ctrl?.signal;

  const photonFetch = (suffix: string) =>
    fetchTimeout(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=10&lang=en${suffix}`, {}, 2500, signal)
      .then((r) => { if (!r.ok) throw new Error(`photon ${r.status}`); return r.json(); })
      .then((j) => (j.features || []).map(photonNormalise));

  const biasStr = bias ? `&lat=${bias.lat}&lon=${bias.lon}` : '';
  let photonFailed = false;
  const photonP: Promise<Place[] | null> = Promise.race([
    photonFetch(biasStr),
    ...(biasStr ? [photonFetch('')] : []),
  ].map((p) => p.catch(() => null))).then((first) => {
    if (first && first.length) return first;
    photonFailed = true;
    return first;
  });

  const nomP = nominatimSearchP(q, bias, signal).catch(() => null);
  const mergedP = Promise.all([photonP, nomP]).then(([ph, nom]) =>
    rankPlaces(dedupePlaces(ph || [], nom || []), q, bias).slice(0, 10));

  const fastP = new Promise<Place[] | null>((resolve) => {
    let done = false;
    const finish = (v: Place[] | null) => { if (!done && v && v.length) { done = true; resolve(rankPlaces(v, q, bias).slice(0, 10)); } };
    photonP.then((ph) => {
      if (ph && ph.length >= 2) {
        finish(ph);
        nomP.then((nom) => {
          if (!nom?.length) return;
          const merged = rankPlaces(dedupePlaces(ph, nom), q, bias).slice(0, 10);
          searchCache.set(cacheKey, { t: Date.now(), v: merged });
          onEnriched?.(merged);
        }).catch(() => undefined);
      } else if (ph && ph.length === 1) {
        finish(ph);
      }
    });
    nomP.then((nom) => { if (nom?.length) finish(nom); });
    setTimeout(() => { if (!done) { done = true; resolve(null); } }, 4000);
  });

  return Promise.race([fastP, mergedP]).then((v) => {
    if (v && v.length) { searchCache.set(cacheKey, { t: Date.now(), v }); return v; }
    return mergedP.then((m) => {
      if (m?.length) { searchCache.set(cacheKey, { t: Date.now(), v: m }); return m; }
      if (photonFailed) return [];
      const collapsed = q.toLowerCase().replace(/(.)\1+/g, '$1');
      if (collapsed === q.toLowerCase()) return [];
      return fetchTimeout(`https://photon.komoot.io/api/?q=${encodeURIComponent(collapsed)}&limit=10&lang=en${biasStr}`, {}, 2500, signal)
        .then((r) => { if (!r.ok) throw new Error(`photon ${r.status}`); return r.json(); })
        .then((j) => {
          const vv = rankPlaces((j.features || []).map(photonNormalise), q, bias).slice(0, 10);
          if (vv.length) searchCache.set(cacheKey, { t: Date.now(), v: vv });
          return vv;
        })
        .catch(() => []);
    });
  });
}

export function reverseLabel(lon: number, lat: number): Promise<string> {
  return fetchTimeout(
    `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${lat}&lon=${lon}`,
    { headers: { Accept: 'application/json' } }, 6000,
  )
    .then((r) => r.json())
    .then((j) => (j && j.display_name ? j.display_name : 'Dropped pin'))
    .catch(() => 'Dropped pin');
}

/* ---------------- nearby POIs ---------------- */
export type Poi = { lon: number; lat: number; name: string; kind: string; icon: string; cat: string };
export const POI_DEFS: Record<string, { icon: string; label: string; queries: Record<string, string>[] }> = {
  fuel: { icon: 'fuel', label: 'Fuel', queries: [{ amenity: 'fuel' }] },
  food: { icon: 'food', label: 'Food', queries: [{ amenity: 'restaurant' }] },
  parking: { icon: 'parking', label: 'Parking', queries: [{ amenity: 'parking' }] },
  cafe: { icon: 'cafe', label: 'Coffee', queries: [{ q: 'cafe' }] },
  hotel: { icon: 'hotel', label: 'Hotel', queries: [{ q: 'hotel' }] },
  medical: { icon: 'medical', label: 'Medical', queries: [{ amenity: 'pharmacy' }, { amenity: 'hospital' }] },
  ev: { icon: 'bolt', label: 'EV charge', queries: [{ amenity: 'charging_station' }] },
  atm: { icon: 'atm', label: 'ATM', queries: [{ amenity: 'atm' }] },
};

export async function poiSearch(cat: string, viewbox: string): Promise<Poi[]> {
  const def = POI_DEFS[cat];
  if (!def) return [];
  const out: Poi[] = [];
  const seen = new Set<string>();
  for (const params of def.queries) {
    const p = new URLSearchParams({ format: 'json', limit: '25', addressdetails: '1', viewbox, bounded: '1', ...params });
    try {
      const r = await fetchTimeout(`https://nominatim.openstreetmap.org/search?${p.toString()}`, { headers: { Accept: 'application/json' } }, 6000);
      const list = await r.json();
      for (const m of list || []) {
        const lon = parseFloat(m.lon), lat = parseFloat(m.lat);
        const key = `${Math.round(lat * 10000)},${Math.round(lon * 10000)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          lon, lat,
          name: m.name || String(m.display_name || def.label).split(',')[0] || def.label,
          kind: `${def.label}`, icon: def.icon, cat,
        });
      }
    } catch { /* next query */ }
    await new Promise((res) => setTimeout(res, 350));
  }
  return out;
}

/* ---------------- routing (OSRM) ---------------- */
const OSRM: Record<string, string> = {
  car: 'https://router.project-osrm.org/route/v1/driving/',
  // "bike" here is a motorcycle: it uses the same roads as a car.
  // (The bicycle profile avoids highways and gives absurd detours/times.)
  bike: 'https://router.project-osrm.org/route/v1/driving/',
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/',
};

export async function fetchRoutes(mode: string, a: PlacePoint, b: PlacePoint): Promise<any[]> {
  const url = `${OSRM[mode] || OSRM.car}${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&steps=true&alternatives=3`;
  const r = await fetchTimeout(url, {}, 20000);
  if (!r.ok) throw new Error(`routing ${r.status}`);
  const j = await r.json();
  if (!j.routes?.length) throw new Error('no route');
  // OSRM times assume driving at the speed limit. Calibrate toward real-world
  // average speeds (no live traffic with free routing): car x1.25, motorcycle x1.33.
  const factor = mode === 'bike' ? 1.33 : mode === 'foot' ? 1 : 1.25;
  if (factor !== 1) j.routes.forEach((rt: any) => { rt.duration = (rt.duration || 0) * factor; });
  return j.routes;
}

function maneuverText(step: any): { text: string; key: string; rot: number } {
  const mv = step.maneuver || {};
  const type = mv.type || 'continue';
  const mod = mv.modifier || '';
  const name = step.name || '';
  const road = name ? ` onto ${name}` : '';
  let key = 'up', rot = 0, txt = '';
  switch (type) {
    case 'depart': key = 'flag'; txt = `Start${name ? ` on ${name}` : ''}`; break;
    case 'arrive': key = 'check'; txt = `You arrived${name ? ` — ${name}` : ''}`; break;
    case 'turn':
      if (mod === 'left') { rot = -90; txt = `Turn left${road}`; }
      else if (mod === 'right') { rot = 90; txt = `Turn right${road}`; }
      else if (mod === 'uturn') { rot = 180; txt = 'Make a U-turn'; }
      else if (mod === 'slight left') { rot = -45; txt = `Keep left${road}`; }
      else if (mod === 'slight right') { rot = 45; txt = `Keep right${road}`; }
      else { rot = 90; txt = `Turn${road}`; }
      break;
    case 'fork':
      if (mod === 'left') { rot = -45; txt = `Keep left at the fork${road}`; }
      else if (mod === 'right') { rot = 45; txt = `Keep right at the fork${road}`; }
      else txt = `At the fork${road}`;
      break;
    case 'merge': rot = 45; txt = `Merge${road}`; break;
    case 'roundabout': case 'rotary':
      key = 'round'; txt = `At the roundabout${mv.exit ? ` — take exit ${mv.exit}` : ''}${road}`; break;
    case 'end of road':
      if (mod === 'left') { rot = -90; txt = `At the end of the road, turn left${road}`; }
      else if (mod === 'right') { rot = 90; txt = `At the end of the road, turn right${road}`; }
      else txt = `At the end of the road${road}`;
      break;
    default:
      if (mod === 'left') { rot = -90; txt = `Turn left${road}`; }
      else if (mod === 'right') { rot = 90; txt = `Turn right${road}`; }
      else txt = `Continue${name ? ` on ${name}` : ''}`;
  }
  return { text: txt, key, rot };
}

export function buildRouteData(route: any): RouteData {
  const coords = route.geometry.coordinates as [number, number][];
  const pointCum: number[] = [0];
  for (let i = 1; i < coords.length; i++) {
    pointCum.push(pointCum[i - 1] + hav(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]));
  }
  const steps: Step[] = [];
  for (const leg of route.legs || []) {
    for (const s of leg.steps || []) {
      const t = maneuverText(s);
      const loc = s.maneuver?.location ? ([s.maneuver.location[0], s.maneuver.location[1]] as [number, number]) : null;
      let cum = 0;
      if (loc) {
        let best = Infinity, bi = 0;
        coords.forEach((c, k) => {
          const d = hav(loc[0], loc[1], c[0], c[1]);
          if (d < best) { best = d; bi = k; }
        });
        cum = pointCum[bi] || 0;
      }
      steps.push({
        icon: '', text: t.text, type: s.maneuver?.type || 'continue', mod: s.maneuver?.modifier || '',
        key: t.key, rot: t.rot, name: s.name || '', distance: s.distance || 0,
        duration: s.duration || 0, cum, loc,
      });
    }
  }
  return {
    coords, pointCum,
    totalGeom: pointCum[pointCum.length - 1] || route.distance,
    distance: route.distance, duration: route.duration, steps,
  };
}

/* SVG string for imperative markers */
export function svgUseStr(key: string, rot = 0): string {
  const style = rot ? ` style="transform:rotate(${rot}deg)"` : '';
  return `<svg class="icSvg" viewBox="0 0 24 24"${style}><use href="#i-${key}"/></svg>`;
}
