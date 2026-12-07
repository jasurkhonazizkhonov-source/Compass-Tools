import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// System Health row "Daily maintenance": expired rate-limit counters (their keys hold client addresses) must not pile up unnoticed when the maintenance timer,
// which nothing installs by itself, is missing or failing. Read only: the check counts, it never deletes.
const count = vi.fn();
const deleteMany = vi.fn();
vi.mock("@/lib/prisma", () => ({ prisma: { rateLimitCounter: { count: (...a: unknown[]) => count(...a), deleteMany: (...a: unknown[]) => deleteMany(...a) } } }));

import { checkDailyMaintenance, MAINTENANCE_OVERDUE_HOURS } from "../health-checks";

const NOW = Date.parse("2026-11-28T12:00:00Z");

beforeEach(() => {
  count.mockReset();
  deleteMany.mockReset();
  vi.stubEnv("APP_ENV", "production");
});
afterEach(() => vi.unstubAllEnvs());

describe("System Health - Daily maintenance", () => {
  it("counts only counters that expired more than the overdue window ago, and deletes nothing", async () => {
    count.mockResolvedValue(0);
    const r = await checkDailyMaintenance(NOW);
    expect(count).toHaveBeenCalledWith({ where: { expiresAt: { lt: new Date(NOW - MAINTENANCE_OVERDUE_HOURS * 3600_000) } } });
    expect(r).toMatchObject({ id: "maintenance.daily", state: "HEALTHY" });
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it("production with leftovers: a WARNING that names the consequence and the step", async () => {
    count.mockResolvedValue(37);
    const r = await checkDailyMaintenance(NOW);
    expect(r.state).toBe("WARNING");
    expect(r.classification).toBe("manual_action");
    expect(r.summary).toMatch(/has not run for over two days/);
    expect(r.summary).toMatch(/IP addresses/);
    expect(r.action).toContain("compass-tools-maintenance.timer");
    expect(r.facts?.[0].value).toBe("37");
  });

  it("outside production the same leftovers are only information", async () => {
    vi.stubEnv("APP_ENV", "development");
    count.mockResolvedValue(5);
    expect((await checkDailyMaintenance(NOW)).state).toBe("HEALTHY");
  });

  it("a database failure is one UNKNOWN row", async () => {
    count.mockRejectedValue(new Error("down"));
    expect((await checkDailyMaintenance(NOW)).state).toBe("UNKNOWN");
  });
});
