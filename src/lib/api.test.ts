import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, isAuthError } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("operator API client", () => {
  it("uses the same-origin proxy and disables caching for health checks", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "ready", db: "ok", worker: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ));

    await expect(api.health()).resolves.toEqual({ status: "ready", db: "ok", worker: "ok" });
    expect(fetch).toHaveBeenCalledWith("/api/health/ready", expect.objectContaining({
      cache: "no-store",
      credentials: "same-origin",
    }));
  });

  it("surfaces 401 and 403 API authorization failures via isAuthError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Identity-aware access is required" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    ));

    let caught: unknown;
    try {
      await api.listJunctions();
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      name: "ApiError",
      status: 401,
      message: "Identity-aware access is required",
    } satisfies Partial<ApiError>);
    expect(isAuthError(caught)).toBe(true);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response("", { status: 403 }),
    ));
    await expect(api.listJunctions()).rejects.toMatchObject({
      status: 403,
    });
  });

  it("reports proxy timeout errors cleanly", async () => {
    const timeoutErr = new DOMException("The operation timed out.", "TimeoutError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(timeoutErr));

    await expect(api.health()).rejects.toMatchObject({
      name: "ApiError",
      status: 504,
      message: "Request timed out while waiting for the API proxy.",
    });
  });

  it("validates backup file size before uploading restore", async () => {
    const tiny = new File([new Uint8Array(10)], "tiny.db");
    await expect(api.restoreBackup(tiny)).rejects.toMatchObject({
      status: 400,
      message: "Selected file is too small to be a valid SQLite backup.",
    });
  });
});
