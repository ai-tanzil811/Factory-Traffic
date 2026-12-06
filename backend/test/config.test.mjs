import { describe, expect, it } from "vitest";
import configModule from "../src/config.js";

const { loadConfig } = configModule;

describe("production configuration", () => {
  const productionEnv = {
    NODE_ENV: "production",
    DATABASE_PATH: "/var/lib/factory-traffic/interlock.db",
    API_TOKEN: "a".repeat(40),
    CORS_ORIGINS: "https://traffic.example.com",
    PORT: "8080"
  };

  it("accepts a durable database path, strong service token, and exact HTTPS origins", () => {
    const config = loadConfig(productionEnv);

    expect(config.port).toBe(8080);
    expect(config.databasePath).toBe(productionEnv.DATABASE_PATH);
    expect(config.corsOrigins).toEqual(["https://traffic.example.com"]);
  });

  it("rejects production configuration without durable storage or a strong service token", () => {
    expect(() => loadConfig({ ...productionEnv, DATABASE_PATH: undefined }))
      .toThrow("Production requires DATABASE_PATH");
    expect(() => loadConfig({ ...productionEnv, DATABASE_PATH: ":memory:" }))
      .toThrow("Production requires DATABASE_PATH");
    expect(() => loadConfig({ ...productionEnv, DATABASE_PATH: "/tmp/interlock.db" }))
      .toThrow("Production requires DATABASE_PATH");
    expect(() => loadConfig({ ...productionEnv, API_TOKEN: "short" }))
      .toThrow("at least 32 bytes");
  });

  it("rejects wildcard, non-HTTPS, and malformed production origins", () => {
    for (const origin of ["*", "http://traffic.example.com", "https://*.example.com", "not-an-origin"]) {
      expect(() => loadConfig({ ...productionEnv, CORS_ORIGINS: origin })).toThrow("exact HTTPS origins");
    }
  });
});
