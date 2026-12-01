import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { scheduler, UpdaterJobInput } from "../../../src/updaters/scheduler.js";

describe("UpdaterScheduler", () => {
  beforeEach(() => {
    // Clear all jobs before each test
    // Access internal jobs map for testing
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jobs = (scheduler as any).jobs;
    jobs.clear();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cronTasks = (scheduler as any).cronTasks;
    cronTasks.clear();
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
});