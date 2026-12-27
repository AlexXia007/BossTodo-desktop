import { afterEach, describe, expect, it, vi } from "vitest";
import { adminPath } from "../src/utils/paths";

afterEach(() => vi.unstubAllEnvs());

describe("admin deployment paths", () => {
  it.each(["/bosstodo/admin/", "/admin/", "/"])(
    "keeps authentication and API calls inside %s",
    (base) => {
      vi.stubEnv("BASE_URL", base);
      expect(adminPath("auth/login")).toBe(`${base}auth/login`);
      expect(adminPath("/api/v1/session")).toBe(`${base}api/v1/session`);
    },
  );
});
