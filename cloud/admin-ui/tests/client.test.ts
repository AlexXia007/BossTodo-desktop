import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, queryString, setCsrfToken } from "../src/api/client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setCsrfToken("");
});

describe("admin API client", () => {
  it.each(["/bosstodo/admin/", "/admin/"])(
    "sends session and mutation requests under %s",
    async (base) => {
      vi.stubEnv("BASE_URL", base);
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ data: {}, code: 0 })));
      vi.stubGlobal("fetch", fetchMock);
      await api("session");
      setCsrfToken("test-csrf-token");
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ data: {}, code: 0 })),
      );
      await api("logout", { method: "POST" });
      expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
        `${base}api/v1/session`,
        `${base}api/v1/logout`,
      ]);
    },
  );

  it("unwraps the common JSON envelope and keeps query parameters encoded", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({
              data: { items: [], total: 0 },
              code: 0,
              message: "ok",
            }),
            { status: 200 },
          ),
        ),
    );
    await expect(
      api("users?" + queryString({ q: "安娜 01", page: 1, empty: "" })),
    ).resolves.toEqual({ items: [], total: 0 });
    expect(queryString({ q: "安娜 01", page: 1, empty: "" })).toBe(
      "q=%E5%AE%89%E5%A8%9C+01&page=1",
    );
  });

  it("requires the session CSRF token for mutations and attaches it to the request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: { ok: true }, code: 0 }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      api("users/1/status", {
        method: "POST",
        body: { status: "disabled", reason: "incident review" },
      }),
    ).rejects.toMatchObject({ code: "MISSING_CSRF" });
    expect(fetchMock).not.toHaveBeenCalled();
    setCsrfToken("test-csrf-token");
    await api("users/1/status", {
      method: "POST",
      body: { status: "disabled", reason: "incident review" },
    });
    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(request.headers).get("x-admin-csrf")).toBe(
      "test-csrf-token",
    );
    expect(request.credentials).toBe("same-origin");
  });

  it("accepts an empty binary-upload response without retrying the upload", async () => {
    setCsrfToken("test-csrf-token");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
    );
    await expect(
      api("releases/1/files/setup.exe", {
        method: "PUT",
        body: new Blob(["binary"]),
        raw: true,
      }),
    ).resolves.toBeUndefined();
  });

  it("turns server errors into a safe actionable message", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ message: "database password leaked" }),
            { status: 409 },
          ),
        ),
    );
    await expect(api("users")).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("状态已变化"),
    });
    try {
      await api("users");
    } catch (error) {
      expect((error as ApiError).message).not.toContain("database password");
    }
  });

  it.each(["", "<html>private upstream failure</html>"])(
    "rejects failed raw uploads with a safe error",
    async (body) => {
      setCsrfToken("test-csrf-token");
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(body, { status: 502 })),
      );
      await expect(
        api("releases/1/files/setup.exe", {
          method: "PUT",
          body: new Blob(["binary"]),
          raw: true,
        }),
      ).rejects.toMatchObject({ status: 502, code: "REQUEST_FAILED" });
    },
  );

  it("rejects successful responses containing invalid JSON without exposing upstream text", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("<html>private upstream data</html>")),
    );
    await expect(api("users")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});
