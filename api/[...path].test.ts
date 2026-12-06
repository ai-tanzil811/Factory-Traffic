import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import handler, { resetJwksCache } from "./[...path].js";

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

describe("Vercel /api/* Cloudflare Access proxy", () => {
  const originalEnv = { ...process.env };
  let server: http.Server;
  let baseUrl = "";
  let privateKey: CryptoKey;
  let lastUpstreamRequest: {
    url?: string;
    method?: string;
    headers?: http.IncomingHttpHeaders;
    body?: string;
  } = {};
  let upstreamMode: "ok" | "html-502" | "slow" = "ok";

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    const publicJwk = await exportJWK(pair.publicKey);
    publicJwk.kid = "test-kid-1";
    publicJwk.alg = "RS256";
    publicJwk.use = "sig";

    server = http.createServer((req, res) => {
      if (req.url === "/cdn-cgi/access/certs") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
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
    resetJwksCache();
    upstreamMode = "ok";
    lastUpstreamRequest = {};
    process.env = {
      ...originalEnv,
      VERCEL_ENV: "preview",
      ACCESS_ISSUER: baseUrl,
      ACCESS_AUDIENCE: "test-audience-tag",
      ACCESS_JWKS_URL: `${baseUrl}/cdn-cgi/access/certs`,
      API_BACKEND_URL: baseUrl,
      BACKEND_API_TOKEN: "super-secret-backend-token-32-bytes",
    };
  });

  async function signAccessJwt(overrides: {
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number | string;
    nbf?: number;
  } = {}) {
    const builder = new SignJWT({ email: "operator@example.com" })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid-1" })
      .setIssuer(overrides.iss ?? baseUrl)
      .setAudience(overrides.aud ?? "test-audience-tag")
      .setIssuedAt()
      .setExpirationTime(overrides.exp ?? "5m");
    if (overrides.sub !== "") {
      builder.setSubject(overrides.sub ?? "operator-123");
    }
    if (overrides.nbf !== undefined) {
      builder.setNotBefore(overrides.nbf);
    }
    return builder.sign(privateKey);
  }

  it("rejects missing Cloudflare Access JWT with 401 and no-store caching", async () => {
    const { res, headers, done } = createMockResponse();
    await handler({ method: "GET", url: "/api/junctions", headers: {}, query: { path: ["junctions"] } }, res);
    await done;
    expect(res.statusCode).toBe(401);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(JSON.parse(res.body).error).toBe("Unauthorized");
  });

  it("rejects expired, wrong-audience, wrong-issuer, and missing-sub JWTs", async () => {
    const expired = await signAccessJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
    const wrongAud = await signAccessJwt({ aud: "other-app" });
    const wrongIss = await signAccessJwt({ iss: "https://evil.example.com" });
    const noSub = await signAccessJwt({ sub: "" });

    for (const token of [expired, wrongAud, wrongIss, noSub]) {
      const { res, done } = createMockResponse();
      await handler({
        method: "GET",
        url: "/api/junctions",
        headers: { "cf-access-jwt-assertion": token },
        query: { path: ["junctions"] },
      }, res);
      await done;
      expect(res.statusCode).toBe(401);
    }
  });

  it("fails closed with 503 if proxy environment configuration is missing", async () => {
    delete process.env.BACKEND_API_TOKEN;
    const token = await signAccessJwt();
    const { res, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/junctions",
      headers: { "cf-access-jwt-assertion": token },
      query: { path: ["junctions"] },
    }, res);
    await done;
    expect(res.statusCode).toBe(503);
  });

  it("strips spoofable headers, injects BACKEND_API_TOKEN, and preserves query strings", async () => {
    const token = await signAccessJwt();
    const { res, headers, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/junctions/A/history?event_type=COMMAND&path=junctions",
      headers: {
        "cf-access-jwt-assertion": token,
        cookie: "session=secret",
        "x-forwarded-for": "1.2.3.4",
        authorization: "Bearer client-spoof",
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

  it("sanitizes non-JSON 5xx responses from Render upstream", async () => {
    upstreamMode = "html-502";
    const token = await signAccessJwt();
    const { res, headers, done } = createMockResponse();
    await handler({
      method: "GET",
      url: "/api/health/ready",
      headers: { "cf-access-jwt-assertion": token },
      query: { path: ["health", "ready"] },
    }, res);
    await done;

    expect(res.statusCode).toBe(502);
    expect(headers.get("content-type")).toContain("application/json");
    expect(JSON.parse(res.body).error).toBe("UpstreamError");
    expect(res.body).not.toContain("<html>");
  });
});
