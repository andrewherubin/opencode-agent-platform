import { describe, expect, it } from "vitest";
import { callIdFromEvent } from "../../../src/plugin/telemetry.js";

describe("callIdFromEvent", () => {
  it("prefers the event envelope id", () => {
    expect(callIdFromEvent({ id: "ev-1" }, { id: "data-1" }, () => "fallback")).toBe("ev-1");
  });

  it("falls back to the data id when the event has no id", () => {
    expect(callIdFromEvent({ type: "x" }, { id: "data-2" }, () => "fallback")).toBe("data-2");
  });

  it("falls back to the provided value when neither has an id", () => {
    expect(callIdFromEvent({}, {}, () => "generated")).toBe("generated");
  });

  it("accepts a plain string fallback", () => {
    expect(callIdFromEvent(null, undefined, "constant")).toBe("constant");
  });

  it("ignores empty or whitespace-only ids", () => {
    expect(callIdFromEvent({ id: "  " }, { id: "data-3" }, () => "fallback")).toBe("data-3");
    expect(callIdFromEvent({ id: "" }, { id: "  " }, () => "fallback")).toBe("fallback");
  });

  it("ignores non-string ids", () => {
    expect(callIdFromEvent({ id: 42 }, { id: "data-4" }, () => "fallback")).toBe("data-4");
    expect(callIdFromEvent({ id: 42 }, { id: 99 }, () => "fallback")).toBe("fallback");
  });
});
