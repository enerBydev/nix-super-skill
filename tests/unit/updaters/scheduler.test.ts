import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { scheduler, nextRunFor } from "../../../src/updaters/scheduler.js";

describe("UpdaterScheduler", () => {
  beforeEach(() => {
    scheduler.clear();
  });

  afterEach(() => {
    scheduler.stop();
  });

  it("should register and start a job", async () => {
    let ran = false;
    scheduler.registerJob({
      name: "test-job",
      cronExpression: "*/5 * * * *",
      run: async () => {
        ran = true;
      },
    });

    // Manually run the job
    await scheduler.runJobNow("test-job");
    expect(ran).toBe(true);
  });

  it("should track job run count", async () => {
    let count = 0;
    scheduler.registerJob({
      name: "count-job",
      cronExpression: "*/5 * * * *",
      run: async () => {
        count++;
      },
    });

    await scheduler.runJobNow("count-job");
    await scheduler.runJobNow("count-job");

    const status = scheduler.getJobStatus("count-job");
    expect(status).toBeDefined();
    if (status) {
      expect(status.runCount).toBe(2);
    }
  });

  it("should return undefined for unknown job", () => {
    const status = scheduler.getJobStatus("nonexistent");
    expect(status).toBeUndefined();
  });

  it("should list all job statuses", () => {
    scheduler.registerJob({
      name: "job-1",
      cronExpression: "*/5 * * * *",
      run: async () => {},
    });
    scheduler.registerJob({
      name: "job-2",
      cronExpression: "*/10 * * * *",
      run: async () => {},
    });

    const statuses = scheduler.getAllJobStatuses();
    expect(statuses.length).toBe(2);
    expect(statuses.map((s) => s.name)).toContain("job-1");
    expect(statuses.map((s) => s.name)).toContain("job-2");
  });

  it("should throw for unknown job run", async () => {
    await expect(scheduler.runJobNow("nonexistent")).rejects.toThrow(
      "Updater job not found: nonexistent"
    );
  });

  it("computes nextRun from the cron expression", () => {
    const next = nextRunFor("*/5 * * * *", new Date("2026-01-01T00:00:00Z"));
    expect(next.toISOString()).toBe("2026-01-01T00:05:00.000Z");
  });

  it("prevents overlapping runs", async () => {
    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const runStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    scheduler.registerJob({
      name: "overlap-job",
      cronExpression: "*/5 * * * *",
      run: () => new Promise<void>((resolve) => {
        calls++;
        release = resolve;
        started();
      }),
    });

    const first = scheduler.runJobNow("overlap-job");
    // Wait until the first run actually holds the overlap lock, not a guessed delay.
    await runStarted;
    await scheduler.runJobNow("overlap-job");
    release();
    await first;
    expect(calls).toBe(1);
    expect(scheduler.getJobStatus("overlap-job")?.runCount).toBe(1);
  });

  it("retries failures with bounded backoff", async () => {
    let calls = 0;
    scheduler.registerJob({
      name: "retry-job",
      cronExpression: "*/5 * * * *",
      maxRetries: 1,
      retryBackoffMs: 1,
      run: async () => {
        calls++;
        if (calls === 1) throw new Error("temporary failure");
      },
    });

    await scheduler.runJobNow("retry-job");
    const status = scheduler.getJobStatus("retry-job");
    expect(calls).toBe(2);
    expect(status?.errorCount).toBe(1);
    expect(status?.runCount).toBe(2);
    expect(status?.nextRun).toBeInstanceOf(Date);
  });

  it("avoids duplicate schedules and registrations", () => {
    scheduler.registerJob({ name: "unique-job", cronExpression: "*/5 * * * *", run: async () => {} });
    expect(() => scheduler.registerJob({ name: "unique-job", cronExpression: "*/5 * * * *", run: async () => {} })).toThrow("already registered");
    scheduler.start();
    scheduler.start();
    expect((scheduler as any).cronTasks.size).toBe(1);
    scheduler.clear();
    expect(scheduler.getAllJobStatuses()).toHaveLength(0);
  });
});