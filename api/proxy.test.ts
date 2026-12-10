import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import handler from "./proxy.js";

function createMockResponse() {
  const headers = new Map<string, string>();
  let resolveDone: () => void;
  const done = new Promise<void>(resolve => {
    resolveDone = resolve;
  });
  const res = {
    statusCode: 200,
    body: "",
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    end(chunk?: Buffer | string) {
      this.body = chunk ? Buffer.from(chunk).toString("utf8") : "";
      resolveDone();
    },
  };
  return { res, headers, done };
}

describe("Public Vercel /api/* proxy", () => {
  const originalEnv = { ...process.env };
  let server: http.Server;
  let baseUrl = "";
  let lastUpstreamRequest: {
    url?: string;
    method?: string;
    headers?: http.IncomingHttpHeaders;
    body?: string;
  } = {};
  let upstreamMode: "ok" | "html-502" | "slow" = "ok";

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", chunk => chunks.push(chunk));
      req.on("end", () => {
        lastUpstreamRequest = {
          url: req.url,
          method: req.method,
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        };
        if (upstreamMode === "html-502") {
          res.writeHead(502, { "Content-Type": "text/html" });
          res.end("<html><body>Render Bad Gateway</body></html>");
          return;
        }
        if (upstreamMode === "slow") {
          setTimeout(() => {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "ok" }));
          }, 9500).unref();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>(resolve => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") {
          baseUrl = `http://127.0.0.1:${address.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    process.env = originalEnv;
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  beforeEach(() => {
    upstreamMode = "ok";
    lastUpstreamRequest = {};
    process.env = {
      ...originalEnv,
      VERCEL_ENV: "preview",
      API_BACKEND_URL: baseUrl,
      BACKEND_API_TOKEN: "super-secret-backend-token-32-bytes",
    };
  });

  it("allows public requests without Cloudflare headers and keeps the backend token server-side", async () => {
    const { res, headers, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/junctions",
      headers: {},
      query: { path: ["junctions"] },
    }, res);
    await done;

    expect(res.statusCode).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(lastUpstreamRequest.headers?.authorization).toBe("Bearer super-secret-backend-token-32-bytes");
    expect(lastUpstreamRequest.headers?.["x-rate-limit-key"]).toMatch(/^[a-f0-9]{64}$/);
  });

  it("fails closed with 503 if proxy environment configuration is missing", async () => {
    delete process.env.BACKEND_API_TOKEN;
    const { res, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/junctions",
      headers: {},
      query: { path: ["junctions"] },
    }, res);
    await done;
    expect(res.statusCode).toBe(503);
  });

  it("strips client credentials, injects BACKEND_API_TOKEN, and preserves query strings", async () => {
    const { res, headers, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/junctions/A/history?event_type=COMMAND&path=junctions",
      headers: {
        cookie: "session=secret",
        "x-forwarded-for": "1.2.3.4",
        authorization: "Bearer client-spoof",
        "cf-access-jwt-assertion": "client-spoof",
      },
      query: { path: ["junctions", "A", "history"] },
    }, res);
    await done;

    expect(res.statusCode).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(lastUpstreamRequest.url).toBe("/api/junctions/A/history?event_type=COMMAND");
    expect(lastUpstreamRequest.headers?.authorization).toBe("Bearer super-secret-backend-token-32-bytes");
    expect(lastUpstreamRequest.headers?.cookie).toBeUndefined();
    expect(lastUpstreamRequest.headers?.["cf-access-jwt-assertion"]).toBeUndefined();
    expect(lastUpstreamRequest.headers?.["x-rate-limit-key"]).toMatch(/^[a-f0-9]{64}$/);
  });

  it("forwards nested API and readiness paths through the rewritten proxy function", async () => {
    const { res, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/proxy?path=junctions%2FJ-1%2Fstate",
      headers: {},
      query: { path: "junctions/J-1/state" },
    }, res);
    await done;

    expect(res.statusCode).toBe(200);
    expect(lastUpstreamRequest.url).toBe("/api/junctions/J-1/state");

    const healthResponse = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/proxy?path=health%2Fready",
      headers: {},
      query: { path: "health/ready" },
    }, healthResponse.res);
    await healthResponse.done;

    expect(healthResponse.res.statusCode).toBe(200);
    expect(lastUpstreamRequest.url).toBe("/health/ready");
  });

  it("sanitizes non-JSON 5xx responses from Render upstream", async () => {
    upstreamMode = "html-502";
    const { res, headers, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/health/ready",
      headers: {},
      query: { path: ["health", "ready"] },
    }, res);
    await done;

    expect(res.statusCode).toBe(502);
    expect(headers.get("content-type")).toContain("application/json");
    expect(JSON.parse(res.body).error).toBe("UpstreamError");
    expect(res.body).not.toContain("<html>");
  });
});
