import { PATTERNS } from "../generated/contract.js";

const HEX: string[] = [];
for (let i = 0; i < 256; i++) HEX.push((i + 0x100).toString(16).slice(1));

/**
 * Creates a UUIDv7: 48 bits of Unix milliseconds, then random bits (RFC 9562).
 * Graytower reads the event's time from it, so create it when the action happens,
 * store it with the action if you retry later, and send the same ID on every retry.
 */
export function createEventId(timestampMs: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let ms = Math.max(0, Math.floor(timestampMs));
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes[6] = 0x70 | ((bytes[6] as number) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] as number) & 0x3f);
  const h = Array.from(bytes, (b) => HEX[b] as string);
  return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h.slice(6, 8).join("")}-${h.slice(8, 10).join("")}-${h.slice(10).join("")}`;
}

/** Whether a value is a UUIDv7 in the format the API accepts. */
export function isEventId(value: unknown): value is string {
  return typeof value === "string" && PATTERNS.eventId.test(value);
}
