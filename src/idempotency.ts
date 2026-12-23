import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

interface StoredEntry<T> {
  key: string;
  fingerprint: string;
  createdAt: number;
  expiresAt: number;
  result: T;
}

interface InFlightEntry<T> {
  fingerprint: string;
  promise: Promise<T>;
}

export interface IdempotencyStats {
  upstreamExecutions: number;
  coalescedHits: number;
  cachedHits: number;
  storedKeys: number;
}

export function computePayloadFingerprint(payload: unknown): string {
  const canonical = stableStringify(payload);
  return createHash("sha256").update(canonical).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => stableStringify(item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

/**
 * Thread-safe (single-process async) idempotency store with:
 * - In-flight promise coalescing for simultaneous duplicate requests
 * - Payload fingerprint conflict detection
 * - TTL-based expiration
 * - Optional atomic JSON file persistence across restarts
 */
export class IdempotencyStore<T = unknown> {
  private readonly ttlMs: number;
  private readonly filePath?: string;
  private readonly completed = new Map<string, StoredEntry<T>>();
  private readonly inFlight = new Map<string, InFlightEntry<T>>();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private persistChain: Promise<void> = Promise.resolve();

  private upstreamExecutions = 0;
  private coalescedHits = 0;
  private cachedHits = 0;

  constructor(opts: { ttlMs?: number; filePath?: string } = {}) {
    this.ttlMs = opts.ttlMs ?? 24 * 60 * 60 * 1000;
    this.filePath = opts.filePath;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded || !this.filePath) {
      this.loaded = true;
      return;
    }
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        try {
          const raw = await readFile(this.filePath!, "utf8");
          const parsed = JSON.parse(raw) as StoredEntry<T>[];
          const now = Date.now();
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (entry && entry.key && entry.expiresAt > now) {
                this.completed.set(entry.key, entry);
              }
            }
          }
        } catch {
          // File may not exist yet
        } finally {
          this.loaded = true;
        }
      })();
    }
    await this.loadPromise;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.completed.entries()) {
      if (v.expiresAt <= now) {
        this.completed.delete(k);
      }
    }
  }

  private schedulePersist(): Promise<void> {
    if (!this.filePath) return Promise.resolve();
    const target = this.filePath;
    this.persistChain = this.persistChain.then(async () => {
      this.pruneExpired();
      const entries = Array.from(this.completed.values());
      await mkdir(dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, JSON.stringify(entries, null, 2), "utf8");
      await rename(tmp, target);
    });
    return this.persistChain;
  }

  async execute(
    key: string,
    payloadForFingerprint: unknown,
    fn: () => Promise<T>
  ): Promise<{ result: T; replayed: boolean }> {
    const cleanKey = key.trim();
    if (!cleanKey) {
      throw new Error("idempotency_key must be a non-empty string.");
    }

    await this.ensureLoaded();
    this.pruneExpired();

    const fingerprint = computePayloadFingerprint(payloadForFingerprint);

    // 1. Check completed cache
    const existing = this.completed.get(cleanKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new Error(
          `Idempotency conflict: key "${cleanKey}" was already used with a different order payload. Use a new idempotency_key for a different order.`
        );
      }
      this.cachedHits++;
      return { result: structuredClone(existing.result), replayed: true };
    }

    // 2. Check in-flight requests (coalesce simultaneous duplicates)
    const active = this.inFlight.get(cleanKey);
    if (active) {
      if (active.fingerprint !== fingerprint) {
        throw new Error(
          `Idempotency conflict: key "${cleanKey}" is currently in flight with a different order payload.`
        );
      }
      this.coalescedHits++;
      const res = await active.promise;
      return { result: structuredClone(res), replayed: true };
    }

    // 3. Execute upstream strictly once
    const runPromise = (async () => {
      this.upstreamExecutions++;
      const result = await fn();
      const now = Date.now();
      this.completed.set(cleanKey, {
        key: cleanKey,
        fingerprint,
        createdAt: now,
        expiresAt: now + this.ttlMs,
        result,
      });
      await this.schedulePersist();
      return result;
    })();

    this.inFlight.set(cleanKey, { fingerprint, promise: runPromise });

    try {
      const result = await runPromise;
      return { result: structuredClone(result), replayed: false };
    } finally {
      this.inFlight.delete(cleanKey);
    }
  }

  getStats(): IdempotencyStats {
    this.pruneExpired();
    return {
      upstreamExecutions: this.upstreamExecutions,
      coalescedHits: this.coalescedHits,
      cachedHits: this.cachedHits,
      storedKeys: this.completed.size,
    };
  }
}
