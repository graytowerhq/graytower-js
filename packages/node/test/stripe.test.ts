import { describe, expect, it } from "vitest";
import { checkoutMetadata, USER_METADATA_KEY, VISITOR_METADATA_KEY } from "../src/stripe.js";

const VISITOR = "3f2c8a1e-5b7d-4c9e-8f1a-2b3c4d5e6f70";

describe("checkoutMetadata", () => {
  it("uses the metadata keys Graytower's Stripe matcher reads", () => {
    expect(VISITOR_METADATA_KEY).toBe("graytower_visitor_id");
    expect(USER_METADATA_KEY).toBe("graytower_user_id");
  });

  it("returns both IDs", () => {
    expect(checkoutMetadata({ visitorId: VISITOR, userId: "user_42" })).toEqual({
      graytower_visitor_id: VISITOR,
      graytower_user_id: "user_42",
    });
  });

  it("returns only the IDs it was given", () => {
    expect(checkoutMetadata({ visitorId: VISITOR })).toEqual({ graytower_visitor_id: VISITOR });
    expect(checkoutMetadata({ userId: "user_42" })).toEqual({ graytower_user_id: "user_42" });
    expect(checkoutMetadata({ visitorId: undefined, userId: null })).toEqual({});
    expect(checkoutMetadata()).toEqual({});
  });

  it("returns plain string values, ready for Stripe's metadata", () => {
    const metadata = checkoutMetadata({ visitorId: VISITOR, userId: "user_42" });
    expect(Object.values(metadata).every((value) => typeof value === "string")).toBe(true);
    expect(JSON.parse(JSON.stringify(metadata))).toEqual(metadata);
  });

  it("trims the user ID, the way payments.attribute() does", () => {
    expect(checkoutMetadata({ userId: "  user_42 " })).toEqual({ graytower_user_id: "user_42" });
  });

  it("leaves out a visitor ID that isn't a _gt_id value", () => {
    for (const visitorId of [
      "",
      "not-a-uuid",
      "0189c2a4-7b1e-7c3d-8e4f-5a6b7c8d9e0f", // a UUIDv7, not a visitor ID
      "00000000-0000-4000-8000-000000000000", // the cookieless placeholder
      ` ${VISITOR}`,
    ]) {
      expect(checkoutMetadata({ visitorId, userId: "user_42" })).toEqual({
        graytower_user_id: "user_42",
      });
    }
  });

  it("leaves out a user ID Graytower would refuse", () => {
    for (const userId of ["", "   ", "x".repeat(257), "user\n42", "user\u000042"]) {
      expect(checkoutMetadata({ visitorId: VISITOR, userId })).toEqual({
        graytower_visitor_id: VISITOR,
      });
    }
    expect(checkoutMetadata({ userId: "x".repeat(256) })).toEqual({
      graytower_user_id: "x".repeat(256),
    });
  });

  it("never throws, even on input of the wrong type", () => {
    expect(checkoutMetadata(null as never)).toEqual({});
    expect(checkoutMetadata({ visitorId: 42, userId: 42 } as never)).toEqual({});
    const throwing = {
      get visitorId(): string {
        throw new Error("boom");
      },
    };
    expect(checkoutMetadata(throwing)).toEqual({});
  });
});
