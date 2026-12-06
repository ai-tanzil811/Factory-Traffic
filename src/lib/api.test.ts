import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("operator API client", () => {
  it("uses the same-origin proxy and disables caching for health checks", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "ready" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ));

    await expect(api.health()).resolves.toEqual({ status: "ready" });
    expect(fetch).toHaveBeenCalledWith("/api/health/ready", expect.objectContaining({
      cache: "no-store",
      credentials: "same-origin",
    }));
  });

  it("surfaces API authorization failures instead of returning placeholder data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Identity-aware access is required" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    ));

    await expect(api.listJunctions()).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      message: "Identity-aware access is required",
    } satisfies Partial<ApiError>);
  });
});
