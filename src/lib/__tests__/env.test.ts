import { describe, it, expect, afterEach, vi } from "vitest";
import { getAppEnvironment, isProductionEnvironment } from "../env";

function stub(env: Record<string, string>) {
  for (const k of ["APP_ENV", "NODE_ENV"]) vi.stubEnv(k, env[k] ?? "");
}
afterEach(() => vi.unstubAllEnvs());

describe("getAppEnvironment — a production deployment is always identifiable as production", () => {
  it.each([
    [{ NODE_ENV: "production" }, "production"],
    [{ APP_ENV: "production", NODE_ENV: "development" }, "production"],
    [{ NODE_ENV: "development" }, "development"],
    [{ NODE_ENV: "test" }, "test"],
  ])("%j → %s", (env, expected) => {
    stub(env);
    expect(getAppEnvironment()).toBe(expected);
  });

  it("APP_ENV=production tightens any environment", () => {
    stub({ APP_ENV: "production", NODE_ENV: "development" });
    expect(getAppEnvironment()).toBe("production");
    expect(isProductionEnvironment()).toBe(true);
  });

  it("no other APP_ENV value can relax production on a production build", () => {
    for (const label of ["staging", "development", "test", "preview", "local", "true", "false", "1", "PRODUCTION", " production "]) {
      stub({ APP_ENV: label, NODE_ENV: "production" });
      expect(isProductionEnvironment(), `NODE_ENV=production APP_ENV=${label}`).toBe(true);
    }
  });

  it("a platform-specific environment label cannot change the environment on its own", () => {
    vi.stubEnv("APP_ENV", "");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEPLOYMENT_ENV", "production");
    expect(getAppEnvironment()).toBe("development");
    expect(isProductionEnvironment()).toBe(false);
  });

  it("only genuine local development/test is non-production", () => {
    stub({ NODE_ENV: "development", APP_ENV: "staging" });
    expect(isProductionEnvironment()).toBe(false);
    stub({ NODE_ENV: "test" });
    expect(isProductionEnvironment()).toBe(false);
  });
});
