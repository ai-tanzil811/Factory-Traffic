import { createRemoteJWKSet, jwtVerify } from "jose";
import { createHash } from "node:crypto";

const allowedMethods = new Set(["GET", "POST"]);
let remoteJwks;

function requiredEnvironment(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function sendJson(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(payload));
}

function getPathSegments(request) {
  const value = request.query?.path;
  const segments = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  if (!segments.length || segments.some(segment => !/^[A-Za-z0-9_-]+$/.test(segment))) {
    return null;
  }
  return segments;
}

function getRemoteJwks(jwksUrl) {
  if (!remoteJwks) remoteJwks = createRemoteJWKSet(new URL(jwksUrl));
  return remoteJwks;
}

export default async function handler(request, response) {
  if (!allowedMethods.has(request.method)) {
    response.setHeader("Allow", [...allowedMethods].join(", "));
    return sendJson(response, 405, { error: "MethodNotAllowed", message: "Unsupported method" });
  }

  const accessToken = request.headers["cf-access-jwt-assertion"];
  if (typeof accessToken !== "string" || !accessToken) {
    return sendJson(response, 401, { error: "Unauthorized", message: "Identity-aware access is required" });
  }

  let issuer;
  let audience;
  let apiToken;
  let backendUrl;
  let jwksUrl;
  let rateLimitKey;
  try {
    issuer = requiredEnvironment("ACCESS_ISSUER");
    audience = requiredEnvironment("ACCESS_AUDIENCE");
    apiToken = requiredEnvironment("BACKEND_API_TOKEN");
    backendUrl = requiredEnvironment("API_BACKEND_URL");
    jwksUrl = process.env.ACCESS_JWKS_URL || `${issuer.replace(/\/+$/, "")}/cdn-cgi/access/certs`;
  } catch (error) {
    console.error("API proxy is not configured", error.message);
    return sendJson(response, 503, { error: "ProxyUnavailable", message: "API proxy configuration is incomplete" });
  }

  try {
    const { payload } = await jwtVerify(accessToken, getRemoteJwks(jwksUrl), { issuer, audience });
    if (typeof payload.sub !== "string" || !payload.sub) {
      return sendJson(response, 401, { error: "Unauthorized", message: "Identity-aware access token has no subject" });
    }
    rateLimitKey = createHash("sha256").update(payload.sub).digest("hex");
  } catch (error) {
    console.warn("Identity-aware access token rejected", { code: error.code || "invalid_token" });
    return sendJson(response, 401, { error: "Unauthorized", message: "Identity-aware access could not be verified" });
  }

  const segments = getPathSegments(request);
  if (!segments) {
    return sendJson(response, 400, { error: "InvalidPath", message: "Invalid API path" });
  }

  let target;
  try {
    const base = new URL(backendUrl);
    if (base.protocol !== "https:" && base.hostname !== "localhost") {
      return sendJson(response, 503, { error: "ProxyUnavailable", message: "API_BACKEND_URL must use HTTPS" });
    }
    const backendPath = segments[0] === "health"
      ? `/health/${segments.slice(1).join("/")}`
      : `/api/${segments.join("/")}`;
    target = new URL(backendPath, base);
    target.search = new URL(request.url, "https://vercel.invalid").search;
  } catch (error) {
    console.error("API proxy URL configuration is invalid", error.message);
    return sendJson(response, 503, { error: "ProxyUnavailable", message: "API proxy configuration is invalid" });
  }

  let upstream;
  try {
    const headers = new Headers({
      Authorization: `Bearer ${apiToken}`,
      Accept: "application/json",
    });
    if (typeof request.headers["content-type"] === "string") {
      headers.set("Content-Type", request.headers["content-type"]);
    }
    if (typeof request.headers["x-request-id"] === "string") {
      headers.set("X-Request-Id", request.headers["x-request-id"]);
    }
    headers.set("X-Rate-Limit-Key", rateLimitKey);

    let body;
    if (request.method !== "GET") {
      body = Buffer.isBuffer(request.body)
        ? request.body
        : typeof request.body === "string"
          ? request.body
          : JSON.stringify(request.body ?? {});
    }

    upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
  } catch (error) {
    console.error("API upstream request failed", { message: error.message });
    return sendJson(response, 502, { error: "UpstreamUnavailable", message: "The API service did not respond" });
  }

  const responseBody = Buffer.from(await upstream.arrayBuffer());
  response.statusCode = upstream.status;
  response.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(responseBody);
}
