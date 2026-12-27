import { describe, expect, it } from "vitest";
import {
  canRetry,
  date,
  field,
  text,
  validTimezone,
} from "../src/utils/display";

describe("admin display and operation guards", () => {
  it("does not expose nested secrets through display helpers", () => {
    expect(
      field({ profile: { displayName: "A" } }, "profile.displayName"),
    ).toBe("A");
    expect(text(undefined)).toBe("—");
    expect(date("not-a-date")).toBe("—");
    expect(validTimezone("Asia/Shanghai")).toBe(true);
    expect(validTimezone("not/a-timezone")).toBe(false);
  });

  it("allows retry only for explicit, known failures that are marked retryable", () => {
    expect(canRetry({ status: "failed" })).toBe(true);
    expect(canRetry({ status: "dead_letter" })).toBe(true);
    expect(canRetry({ status: "failed", retryable: false })).toBe(false);
    expect(canRetry({ status: "failed", deliveryUnknown: true })).toBe(false);
    expect(canRetry({ status: "delivery_unknown" })).toBe(false);
    expect(canRetry({ status: "sending" })).toBe(false);
  });
});
