import { createRemoteJWKSet, jwtVerify } from "jose";
import { createHash, randomUUID } from "node:crypto";

const allowedMethods = new Set(["GET", "POST"]);
const allowedAlgorithms = ["RS256", "RS384", "RS512", "ES256", "ES384", "ES512"];
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 8500;

let cachedJwksUrl = "";
let cachedRemoteJwks = null;

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function sendJson(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(JSON.stringify(payload));
}

function isLocalHostname(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1";
}

function validateServiceUrl(rawUrl, name) {
  const parsed = new URL(rawUrl);
  const isVercelProduction = process.env.VERCEL_ENV === "production";
  if (parsed.protocol !== "https:" && (isVercelProduction || !isLocalHostname(parsed.hostname))) {
    throw new Error(`${name} must use HTTPS`);
  }
  return parsed;
}

function getPathSegments(request) {
  let rawSegments = request.query?.path;
  if (!rawSegments && typeof request.url === "string") {
    const pathname = new URL(request.url, "https://vercel.invalid").pathname;
    const trimmed = pathname.replace(/^\/api\/?/, "");
    rawSegments = trimmed ? trimmed.split("/") : [];
  }
  const segments = Array.isArray(rawSegments)
    ? rawSegments
    : typeof rawSegments === "string"
      ? rawSegments.split("/").filter(Boolean)
      : [];
  if (!segments.length || segments.some(segment => !/^[A-Za-z0-9_-]+$/.test(segment))) {
    return null;
  }
  return segments;
}

function getRemoteJwks(jwksUrl) {
  if (!cachedRemoteJwks || cachedJwksUrl !== jwksUrl) {
    cachedRemoteJwks = createRemoteJWKSet(new URL(jwksUrl));
    cachedJwksUrl = jwksUrl;
  }
  return cachedRemoteJwks;
}

export function resetJwksCache() {
  cachedJwksUrl = "";
  cachedRemoteJwks = null;
}

async function readRequestBody(request) {
  if (Buffer.isBuffer(request.body)) {
    if (request.body.length > MAX_BODY_BYTES) {
      return { errorStatus: 413, errorCode: "PayloadTooLarge", message: "Request body exceeds proxy limit" };
    }
    return { body: request.body, contentType: request.headers["content-type"] || "application/json" };
  }
  if (typeof request.body === "string") {
    if (Buffer.byteLength(request.body) > MAX_BODY_BYTES) {
      return { errorStatus: 413, errorCode: "PayloadTooLarge", message: "Request body exceeds proxy limit" };
    }
    return { body: request.body, contentType: request.headers["content-type"] || "application/json" };
  }
  if (request.body !== undefined) {
    const serialized = JSON.stringify(request.body ?? {});
    if (Buffer.byteLength(serialized) > MAX_BODY_BYTES) {
      return { errorStatus: 413, errorCode: "PayloadTooLarge", message: "Request body exceeds proxy limit" };
    }
    return { body: serialized, contentType: "application/json" };
  }
  if (typeof request[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of request) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        return { errorStatus: 413, errorCode: "PayloadTooLarge", message: "Request body exceeds proxy limit" };
      }
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks);
    return {
      body: raw.length ? raw : "{}",
      contentType: request.headers["content-type"] || "application/json",
    };
  }
  return { body: "{}", contentType: "application/json" };
}

export default async function handler(request, response) {
  if (!allowedMethods.has(request.method)) {
    response.setHeader("Allow", [...allowedMethods].join(", "));
    return sendJson(response, 405, { error: "MethodNotAllowed", message: "Unsupported method" });
  }

  const accessToken = request.headers["cf-access-jwt-assertion"];
  if (typeof accessToken !== "string" || !accessToken.trim()) {
    return sendJson(response, 401, { error: "Unauthorized", message: "Identity-aware access is required" });
  }

  let issuer;
  let audience;
  let apiToken;
  let backendUrl;
  let jwksUrl;
  let rateLimitKey;
  try {
    issuer = requiredEnvironment("ACCESS_ISSUER").replace(/\/+$/, "");
    audience = requiredEnvironment("ACCESS_AUDIENCE");
    apiToken = requiredEnvironment("BACKEND_API_TOKEN");
    backendUrl = requiredEnvironment("API_BACKEND_URL");
    jwksUrl = process.env.ACCESS_JWKS_URL?.trim() || `${issuer}/cdn-cgi/access/certs`;
    validateServiceUrl(issuer, "ACCESS_ISSUER");
    validateServiceUrl(jwksUrl, "ACCESS_JWKS_URL");
  } catch (error) {
    console.error("API proxy is not configured", error.message);
    return sendJson(response, 503, { error: "ProxyUnavailable", message: "API proxy configuration is incomplete" });
  }

  try {
    const { payload } = await jwtVerify(accessToken.trim(), getRemoteJwks(jwksUrl), {
      issuer,
      audience,
      algorithms: allowedAlgorithms,
      requiredClaims: ["exp", "sub"],
    });
    if (typeof payload.sub !== "string" || !payload.sub.trim()) {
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
    const base = validateServiceUrl(backendUrl, "API_BACKEND_URL");
    const backendPath = segments[0] === "health"
      ? segments.length === 1 ? "/health" : `/health/${segments.slice(1).join("/")}`
      : `/api/${segments.join("/")}`;
    target = new URL(backendPath, base.origin);
    if (typeof request.url === "string") {
      const incoming = new URL(request.url, "https://vercel.invalid");
      if (request.query?.path !== undefined) {
        incoming.searchParams.delete("path");
      }
      const queryString = incoming.searchParams.toString();
      if (queryString) target.search = `?${queryString}`;
    }
  } catch (error) {
    console.error("API proxy URL configuration is invalid", error.message);
    return sendJson(response, 503, { error: "ProxyUnavailable", message: "API proxy configuration is invalid" });
  }

  let upstream;
  try {
    const headers = new Headers({
      Authorization: `Bearer ${apiToken}`,
      Accept: "application/json, application/octet-stream",
      "X-Rate-Limit-Key": rateLimitKey,
    });
    const rawRequestId = request.headers["x-request-id"];
    const requestId = typeof rawRequestId === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(rawRequestId)
      ? rawRequestId
      : randomUUID();
    headers.set("X-Request-Id", requestId);

    let body;
    if (request.method !== "GET") {
      const parsedBody = await readRequestBody(request);
      if (parsedBody.errorStatus) {
        return sendJson(response, parsedBody.errorStatus, {
          error: parsedBody.errorCode,
          message: parsedBody.message,
        });
      }
      if (parsedBody.contentType && !parsedBody.contentType.toLowerCase().includes("application/json")) {
        return sendJson(response, 415, {
          error: "UnsupportedMediaType",
          message: "Content-Type must be application/json",
        });
      }
      headers.set("Content-Type", "application/json");
      body = parsedBody.body;
    }

    upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      redirect: "error",
    });
  } catch (error) {
    const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    console.error("API upstream request failed", { message: error?.message, timeout: isTimeout });
    return sendJson(
      response,
      isTimeout ? 504 : 502,
      isTimeout
        ? { error: "GatewayTimeout", message: "The API service timed out" }
        : { error: "UpstreamUnavailable", message: "The API service did not respond" },
    );
  }

  const contentType = upstream.headers.get("content-type") || "application/json; charset=utf-8";
  if (upstream.status >= 500 && !contentType.toLowerCase().includes("application/json")) {
    return sendJson(response, upstream.status, {
      error: "UpstreamError",
      message: "The API service returned an unexpected error",
      statusCode: upstream.status,
    });
  }

  const responseBody = Buffer.from(await upstream.arrayBuffer());
  response.statusCode = upstream.status;
  response.setHeader("Content-Type", contentType);
  const contentDisposition = upstream.headers.get("content-disposition");
  if (contentDisposition) {
    response.setHeader("Content-Disposition", contentDisposition);
  }
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(responseBody);
}
