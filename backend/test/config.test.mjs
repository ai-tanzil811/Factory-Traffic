import { describe, expect, it } from "vitest";
import configModule from "../src/config.js";

const { loadConfig } = configModule;

describe("production configuration", () => {
  const productionEnv = {
    NODE_ENV: "production",
    DATABASE_PATH: "/tmp/interlock.db",
    API_TOKEN: "a".repeat(40),
    CORS_ORIGINS: "https://traffic.example.com",
    PORT: "8080"
  };

  it("accepts an absolute ephemeral database path, strong service token, and exact HTTPS origins", () => {
    const config = loadConfig(productionEnv);

    expect(config.port).toBe(8080);
    expect(config.databasePath).toBe(productionEnv.DATABASE_PATH);
    expect(config.ephemeralDatabase).toBe(true);
    expect(config.corsOrigins).toEqual(["https://traffic.example.com"]);
  });

  it("defaults production storage to /tmp and reads Render's dynamic port", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      API_TOKEN: productionEnv.API_TOKEN,
      CORS_ORIGINS: "*",
      PORT: "10000"
    });

    expect(config.databasePath).toBe("/tmp/interlock.db");
    expect(config.ephemeralDatabase).toBe(true);
    expect(config.port).toBe(10000);
    expect(config.host).toBe("0.0.0.0");
    expect(config.corsOrigins).toEqual(["*"]);
  });

  it("rejects relative production database paths and weak service tokens", () => {
    expect(() => loadConfig({ ...productionEnv, DATABASE_PATH: "interlock.db" }))
      .toThrow("DATABASE_PATH to be an absolute path");
    expect(() => loadConfig({ ...productionEnv, DATABASE_PATH: ":memory:" }))
      .toThrow("DATABASE_PATH to be an absolute path");
    expect(() => loadConfig({ ...productionEnv, API_TOKEN: "short" }))
      .toThrow("at least 32 bytes");
  });

  it("accepts wildcard or comma-separated exact HTTPS origins", () => {
    const listConfig = loadConfig({
      ...productionEnv,
      CORS_ORIGINS: "https://traffic.example.com, https://admin.example.com"
    });
    expect(listConfig.corsOrigins).toEqual([
      "https://traffic.example.com",
      "https://admin.example.com"
    ]);
  });

  it("rejects mixed wildcards, non-HTTPS, and malformed production origins", () => {
    for (const origin of [
      "*,https://traffic.example.com",
      "http://traffic.example.com",
      "https://*.example.com",
      "not-an-origin"
    ]) {
      expect(() => loadConfig({ ...productionEnv, CORS_ORIGINS: origin })).toThrow();
    }
  });
});
