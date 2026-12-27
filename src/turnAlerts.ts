// MotoNav turn alerts for notification-mirroring watches (Fastrack FS1 etc).
// Plain ASCII only (incl. <- / -> direction arrows): budget watches
// render emoji/unicode arrows as boxes (verified
// on Shiva's Fastrack FS1, 2026-12-27). Max 2 alerts per maneuver.

export type TurnAlertInput = {
  stepIndex: number;        // index into route.steps
  type: string;             // OSRM maneuver type: turn/roundabout/arrive/...
  mod: string;              // OSRM modifier: left/right/slight left/uturn/...
  text: string;             // full instruction, e.g. "Turn left onto Hoodi Rd"
  distanceToTurnM: number;  // metres to this maneuver
  speedKmh: number;
  prevStepGapM?: number;    // distance from previous maneuver to this one
};

export type TurnAlert = { title: string; body: string; kind: 'far' | 'near' };

function shortLabel(type: string, mod: string, text: string): string {
  if (type === 'arrive') return 'ARRIVED';
  if (mod === 'uturn') return '<- U-TURN';
  if (mod === 'left') return '<- LEFT';
  if (mod === 'right') return 'RIGHT ->';
  if (mod === 'slight left') return '<- KEEP LEFT';
  if (mod === 'slight right') return 'KEEP RIGHT ->';
  if (mod === 'sharp left') return '<< SHARP LEFT';
  if (mod === 'sharp right') return 'SHARP RIGHT >>';
  if (type === 'roundabout' || type === 'rotary') return 'ROUNDABOUT';
  if (type === 'merge') return 'MERGE';
  if (type === 'fork') return 'FORK';
  // Fallback: first 24 chars of instruction, ASCII only.
  return text.replace(/[^\x20-\x7E]/g, '').slice(0, 24).toUpperCase() || 'CONTINUE';
}

export class TurnAlertEngine {
  private fired = new Set<string>();

  reset() { this.fired.clear(); }

  /** Call on every GPS/progress update while navigating. Returns an alert
   *  to post as a local notification, or null. */
  update(input: TurnAlertInput): TurnAlert | null {
    const { stepIndex, type, mod, text, distanceToTurnM, speedKmh, prevStepGapM } = input;
    if (type === 'depart') return null;

    const farAt = speedKmh > 60 ? 500 : 300;
    const nearAt = 50;
    const label = shortLabel(type, mod, text);
    const detail = text.replace(/[^\x20-\x7E]/g, '').slice(0, 60);

    // Near alert wins if we somehow jump straight inside 50m.
    if (distanceToTurnM <= nearAt) {
      const key = `${stepIndex}:near`;
      if (this.fired.has(key)) return null;
      this.fired.add(key);
      this.fired.add(`${stepIndex}:far`); // never fire far after near
      return type === 'arrive'
        ? { title: 'ARRIVED', body: detail, kind: 'near' }
        : { title: `${label} NOW`, body: detail, kind: 'near' };
    }

    if (distanceToTurnM <= farAt) {
      // Dense city turns: if previous maneuver was <150m before this one,
      // the far alert is spam. Keep only the near alert.
      if (prevStepGapM != null && prevStepGapM < 150) return null;
      const key = `${stepIndex}:far`;
      if (this.fired.has(key)) return null;
      this.fired.add(key);
      const rounded = Math.round(distanceToTurnM / 50) * 50;
      return { title: `${label} in ${rounded}m`, body: detail, kind: 'far' };
    }

    return null;
  }
}
