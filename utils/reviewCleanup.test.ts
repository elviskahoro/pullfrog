import { describe, expect, it } from "vitest";
import { MAX_SAFETY_NET_DEPTH } from "./reviewCleanup.ts";

describe("safety-net re-review cap", () => {
  it("is a finite positive bound", () => {
    expect(MAX_SAFETY_NET_DEPTH).toBeGreaterThan(0);
    expect(Number.isFinite(MAX_SAFETY_NET_DEPTH)).toBe(true);
  });
});
