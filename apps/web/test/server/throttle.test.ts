import { describe, expect, it } from "vitest";
import { createLoginThrottle } from "../../src/lib/server/throttle";

describe("createLoginThrottle", () => {
  it("allows up to the limit and then blocks", () => {
    const throttle = createLoginThrottle({ maxFailures: 3, windowMs: 1000 });
    expect(throttle.check("k")).toBe(true);
    throttle.fail("k");
    throttle.fail("k");
    expect(throttle.check("k")).toBe(true);
    throttle.fail("k");
    expect(throttle.check("k")).toBe(false);
  });

  it("forgets failures once the window passes", () => {
    let now = 0;
    const throttle = createLoginThrottle({
      maxFailures: 1,
      windowMs: 1000,
      now: () => now,
    });
    throttle.fail("k");
    expect(throttle.check("k")).toBe(false);
    now = 1001;
    expect(throttle.check("k")).toBe(true);
  });

  it("clears failures on reset", () => {
    const throttle = createLoginThrottle({ maxFailures: 1, windowMs: 1000 });
    throttle.fail("k");
    throttle.reset("k");
    expect(throttle.check("k")).toBe(true);
  });

  it("scopes failures by key", () => {
    const throttle = createLoginThrottle({ maxFailures: 1, windowMs: 1000 });
    throttle.fail("a");
    expect(throttle.check("b")).toBe(true);
  });

  it("bounds the map by evicting the oldest key", () => {
    const throttle = createLoginThrottle({
      maxFailures: 1,
      windowMs: 1000,
      maxKeys: 1,
    });
    throttle.fail("oldest");
    throttle.fail("newest");
    expect(throttle.check("oldest")).toBe(true);
  });
});
