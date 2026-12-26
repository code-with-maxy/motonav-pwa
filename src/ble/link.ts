import type { HudLink } from './hudEngine';

export const MIN_PAYLOAD = 20; // BLE default ATT MTU 23 minus the 3-byte notification header
export const MAX_PAYLOAD = 244; // matches the old BikeNav app's clamp

/** Converts a negotiated ATT MTU into the largest safe GATT write payload. */
export function payloadForMtu(mtu: number): number {
  if (!Number.isFinite(mtu) || mtu <= 0) return MIN_PAYLOAD;
  return Math.max(MIN_PAYLOAD, Math.min(MAX_PAYLOAD, Math.floor(mtu) - 3));
}

type ChunkWriter = (characteristic: string, chunk: Uint8Array, withoutResponse: boolean) => Promise<void>;

type QueuedJob = {
  key: string;
  characteristic: string;
  chunks: Uint8Array[];
  next: number;
  withoutResponse: boolean;
};

/**
 * Queued GATT writer used by the HUD engine.
 *
 * Mirrors the old BikeNav link: writes are serialised, keyed jobs (`pose`,
 * `nav`, `route`, `roads`) replace any pending job with the same key so a
 * slow link never builds a stale backlog, and a job that is superseded while
 * in flight stops after its current chunk.
 */
export class HudBleLink implements HudLink {
  device: string | null = null;
  payloadSize = MIN_PAYLOAD;
  onWriteError: ((error: unknown) => void) | null = null;

  private writer: ChunkWriter | null = null;
  private queue: QueuedJob[] = [];
  private draining = false;
  private generation = 0;
  private anonSeq = 0;

  get connected(): boolean {
    return Boolean(this.device && this.writer);
  }

  attach(device: string, payloadSize: number, writer: ChunkWriter): void {
    this.generation += 1;
    this.device = device;
    this.payloadSize = Math.max(MIN_PAYLOAD, Math.min(MAX_PAYLOAD, Math.floor(payloadSize)));
    this.writer = writer;
    this.queue = [];
  }

  detach(): void {
    this.generation += 1;
    this.device = null;
    this.writer = null;
    this.queue = [];
  }

  write(
    characteristic: string,
    data: Uint8Array | Uint8Array[],
    options: { key?: string; withoutResponse?: boolean } = {},
  ): boolean {
    if (!this.connected) return false;
    // Arrays are pre-chunked by the protocol layer (one BLE write per entry);
    // single messages (pose, navigation) always fit in one payload.
    const chunks = Array.isArray(data) ? data.slice() : [data];
    if (!chunks.length) return false;
    const job: QueuedJob = {
      key: options.key || `anon:${this.anonSeq += 1}`,
      characteristic,
      chunks,
      next: 0,
      withoutResponse: Boolean(options.withoutResponse),
    };
    const existing = this.queue.findIndex((queued) => queued.key === job.key && options.key);
    if (options.key && existing !== -1) this.queue[existing] = job;
    else this.queue.push(job);
    void this.drain();
    return true;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const job = this.queue[0];
        const generation = this.generation;
        let failure: unknown = null;
        while (job.next < job.chunks.length) {
          if (this.generation !== generation || this.queue[0] !== job) break;
          const chunk = job.chunks[job.next];
          job.next += 1;
          try {
            await this.writer?.(job.characteristic, chunk, job.withoutResponse);
          } catch (error) {
            failure = error ?? new Error('Bluetooth write failed');
            break;
          }
        }
        if (this.generation !== generation) break; // detached or re-attached while writing
        if (failure) {
          this.queue = [];
          try { this.onWriteError?.(failure); } catch { /* listener errors are not link errors */ }
          break;
        }
        if (this.queue[0] === job) this.queue.shift();
        // Otherwise the job was replaced in place while in flight; the newer job is now the head.
      }
    } finally {
      this.draining = false;
    }
    if (this.queue.length && this.connected) void this.drain();
  }
}
