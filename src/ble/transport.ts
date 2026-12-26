import { Capacitor } from '@capacitor/core';
import { BleClient, type BleDevice, type ScanResult } from '@capacitor-community/bluetooth-le';
import type { RouteData } from '../lib';
import type { HudDestination, HudFix, HudInfo } from './hudEngine';
import { HudEngine, fetchNearbyRoads } from './hudEngine';
import { HudBleLink, MIN_PAYLOAD, payloadForMtu } from './link';
import { UUID } from './protocol';

export type HudBlePhase = 'off' | 'scanning' | 'connecting' | 'connected' | 'disconnected' | 'error';

export type HudBleStatus = {
  phase: HudBlePhase;
  message: string;
  deviceName?: string;
};

const DEVICE_NAME = 'BikeNav-HUD';
const SCAN_TIMEOUT_MS = 12000;
const CONNECT_TIMEOUT_MS = 12000;
const WRITE_TIMEOUT_MS = 6000;

function platform(): 'web' | 'android' | 'ios' {
  try {
    const p = Capacitor.getPlatform();
    return p === 'android' || p === 'ios' ? p : 'web';
  } catch {
    return 'web';
  }
}

/** True when this runtime has any chance of talking to a BLE display. */
export function bleAvailable(): boolean {
  if (platform() !== 'web') return true;
  try {
    return typeof navigator !== 'undefined' && Boolean((navigator as any).bluetooth);
  } catch {
    return false;
  }
}

/** Turns plugin / Web Bluetooth errors into instructions a rider can act on. */
export function friendlyBleError(error: unknown): string {
  const raw = String((error as any)?.message || error || '');
  const msg = raw.toLowerCase();
  if (/user cancelled|canceled|cancelled|chooser|no device selected/.test(msg)) {
    return 'No display was chosen. Tap Bluetooth HUD and pick BikeNav-HUD when it appears.';
  }
  if (/permission|denied|not authorized|unauthorized|location/.test(msg)) {
    return 'Bluetooth permission was refused. Allow Bluetooth (and Nearby devices / Location) for MotoNav in system settings, then try again.';
  }
  if (/not available|not supported|not implemented|web bluetooth|radio|unavailable/.test(msg)) {
    return platform() === 'web'
      ? 'Bluetooth needs the MotoNav app, or Chrome over HTTPS. This page cannot reach Bluetooth from here.'
      : 'This device cannot use Bluetooth Low Energy.';
  }
  if (/disabled|turned off|bluetooth off/.test(msg)) {
    return 'Bluetooth is off. Turn Bluetooth on, then tap Bluetooth HUD again.';
  }
  if (/timeout|timed out/.test(msg)) {
    return `The display did not answer in time. Keep it within a few metres, make sure it is powered on, then try again.`;
  }
  return 'Could not connect to the display. Keep it within a few metres and try again.';
}

export class HudBleController {
  readonly link = new HudBleLink();
  readonly engine: HudEngine;
  readonly canAutoConnect: boolean;
  status: HudBleStatus = { phase: 'off', message: '' };
  onStatus: ((status: HudBleStatus) => void) | null = null;
  onInfo: ((info: HudInfo) => void) | null = null;

  private ready: Promise<void> | null = null;
  private seq = 0;
  private deviceId: string | null = null;
  private cancelScan: (() => void) | null = null;

  constructor(options: { fetchRoads?: typeof fetchNearbyRoads } = {}) {
    this.canAutoConnect = platform() !== 'web';
    this.engine = new HudEngine(this.link, { fetchRoads: options.fetchRoads || fetchNearbyRoads });
    this.engine.onInfo = (info) => this.onInfo?.(info);
    this.link.onWriteError = () => this.handleWriteFailure();
  }

  onFix(fix: HudFix): void {
    this.engine.onFix(fix);
  }

  setRoute(route: RouteData | null, destination?: HudDestination | null): void {
    this.engine.setRoute(route, destination);
  }

  clearRoute(): void {
    this.engine.clearRoute();
  }

  /** Re-sends pose/route/navigation after the app regains focus or reconnects. */
  resync(): void {
    this.engine.resync();
  }

  async connect(): Promise<void> {
    if (this.status.phase === 'scanning' || this.status.phase === 'connecting' || this.status.phase === 'connected') return;
    if (platform() === 'web' && !bleAvailable()) {
      this.setStatus({
        phase: 'error',
        message: 'Bluetooth needs the MotoNav app, or Chrome over HTTPS. This page cannot reach Bluetooth from here.',
      });
      return;
    }
    const attempt = ++this.seq;
    this.setStatus({ phase: 'scanning', message: `Looking for ${DEVICE_NAME}…` });
    try {
      if (!this.ready) this.ready = BleClient.initialize();
      try {
        await this.ready;
      } catch (error) {
        this.ready = null; // allow the next tap to retry (permission prompt, radio waking up)
        throw error;
      }
      if (attempt !== this.seq) return;

      let enabled = await BleClient.isEnabled().catch(() => true);
      if (!enabled) {
        if (platform() === 'android') {
          try { await BleClient.requestEnable(); } catch { /* user dismissed the turn-on prompt */ }
          enabled = await BleClient.isEnabled().catch(() => false);
        }
        if (!enabled) {
          this.setStatus({ phase: 'error', message: 'Bluetooth is off. Turn Bluetooth on, then tap Bluetooth HUD again.' });
          return;
        }
      }

      let device: BleDevice;
      if (platform() === 'web') {
        // Web Bluetooth must be opened straight from the tap; Chrome shows its own device chooser.
        device = await BleClient.requestDevice({
          services: [UUID.service],
          optionalServices: [UUID.service],
        });
      } else {
        this.setStatus({ phase: 'scanning', message: `Looking for ${DEVICE_NAME}…` });
        const found = await this.scanForHud(attempt);
        if (!found) {
          if (attempt !== this.seq) return;
          this.setStatus({
            phase: 'error',
            message: `${DEVICE_NAME} was not found. Make sure the display is powered on and within a few metres, then try again.`,
          });
          return;
        }
        device = found.device;
      }
      if (attempt !== this.seq) return;

      const name = device.name || this.status.deviceName || DEVICE_NAME;
      this.setStatus({ phase: 'connecting', message: `Connecting to ${name}…`, deviceName: name });
      await BleClient.connect(device.deviceId, (id) => this.handleDisconnect(id), { timeout: CONNECT_TIMEOUT_MS });
      if (attempt !== this.seq) {
        void BleClient.disconnect(device.deviceId).catch(() => undefined);
        return;
      }

      let mtu = 0;
      if (platform() !== 'web') {
        try { mtu = await BleClient.getMtu(device.deviceId); } catch { mtu = 0; }
      }
      // Web Bluetooth hides the negotiated MTU; the 20-byte default is always safe.
      const payloadSize = platform() === 'web' ? MIN_PAYLOAD : payloadForMtu(mtu);
      this.deviceId = device.deviceId;
      this.link.attach(device.deviceId, payloadSize, (characteristic, chunk, withoutResponse) => (
        this.writeChunk(characteristic, chunk, withoutResponse)
      ));
      this.setStatus({
        phase: 'connected',
        message: `Connected to ${name}. Live speed, turns and route are going to the HUD.`,
        deviceName: name,
      });
      this.engine.resync();
    } catch (error) {
      if (attempt !== this.seq) return;
      this.link.detach();
      this.deviceId = null;
      this.setStatus({ phase: 'error', message: friendlyBleError(error) });
    }
  }

  async disconnect(): Promise<void> {
    const deviceId = this.deviceId;
    this.seq += 1;
    this.deviceId = null;
    const cancel = this.cancelScan;
    this.cancelScan = null;
    cancel?.();
    this.link.detach();
    if (deviceId) {
      try { await BleClient.stopLEScan(); } catch { /* not scanning */ }
      try { await BleClient.disconnect(deviceId); } catch { /* already gone */ }
    } else {
      try { await BleClient.stopLEScan(); } catch { /* not scanning */ }
    }
    this.setStatus({ phase: 'off', message: '' });
  }

  private scanForHud(attempt: number): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (result: ScanResult | null, error?: unknown) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this.cancelScan = null;
        void BleClient.stopLEScan().catch(() => undefined).then(() => {
          if (result) resolve(result);
          else if (error) reject(error);
          else reject(new Error('No BikeNav-HUD display found'));
        });
      };
      timer = setTimeout(() => finish(null), SCAN_TIMEOUT_MS);
      this.cancelScan = () => finish(null, new Error('scan cancelled'));
      void BleClient.requestLEScan({ services: [UUID.service], allowDuplicates: false }, (result) => {
        if (settled || attempt !== this.seq) return;
        const name = result.localName || result.device?.name || '';
        // The service UUID is unique to BikeNav displays, so a matching advertisement is enough
        // even if the name arrived in a scan response that some phones do not surface.
        if (name && !/^bikenav/i.test(name)) return;
        finish(result);
      }).catch((error) => finish(null, error));
    });
  }

  private async writeChunk(characteristic: string, chunk: Uint8Array, withoutResponse: boolean): Promise<void> {
    const deviceId = this.deviceId;
    if (!deviceId) throw new Error('Bluetooth display is not connected');
    const value = new DataView(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength);
    if (withoutResponse) {
      await BleClient.writeWithoutResponse(deviceId, UUID.service, characteristic, value, { timeout: WRITE_TIMEOUT_MS });
    } else {
      await BleClient.write(deviceId, UUID.service, characteristic, value, { timeout: WRITE_TIMEOUT_MS });
    }
  }

  private handleWriteFailure(): void {
    const deviceId = this.deviceId;
    if (!deviceId) return;
    this.seq += 1;
    this.deviceId = null;
    this.link.detach();
    void BleClient.disconnect(deviceId).catch(() => undefined);
    this.setStatus({
      phase: 'disconnected',
      message: 'The display stopped answering over Bluetooth. Keep it near the phone, then tap Bluetooth HUD to reconnect.',
    });
  }

  private handleDisconnect(deviceId: string): void {
    if (this.deviceId !== deviceId) return; // a disconnect we initiated ourselves
    this.deviceId = null;
    this.link.detach();
    this.setStatus({
      phase: 'disconnected',
      message: 'The display disconnected. Keep it near the phone, then tap Bluetooth HUD to reconnect.',
    });
  }

  private setStatus(status: HudBleStatus): void {
    this.status = status;
    this.onStatus?.(status);
  }
}
