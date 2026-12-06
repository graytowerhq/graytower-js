import { describe, expect, it } from "vitest";
import { PATTERNS } from "../src/generated/contract.js";
import { createEventId } from "../src/index.js";

describe("createEventId()", () => {
  it("creates UUIDv7s the API accepts", () => {
    for (let i = 0; i < 1000; i++) expect(createEventId()).toMatch(PATTERNS.eventId);
  });

  it("puts the time in the first 48 bits", () => {
    const at = Date.UTC(2026, 11, 6, 12, 0, 0, 123);
    const id = createEventId(at);
    expect(Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16)).toBe(at);
  });

  it("is unique", () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => createEventId()));
    expect(ids.size).toBe(10_000);
  });
});
