// Updater Scheduler - Cron-like scheduling for auto-updaters

import { schedule } from "node-cron";
import { getLogger } from "../core/logger.js";

const logger = getLogger();

export interface UpdaterJob {
  name: string;
  cronExpression: string;
  run: () => Promise<void>;
  lastRun?: Date;
  nextRun?: Date;
  runCount: number;
  errorCount: number;
  lastError?: string;
}

export interface UpdaterJobInput {
  name: string;
  cronExpression: string;
  run: () => Promise<void>;
}

export class UpdaterScheduler {
  private jobs: Map<string, UpdaterJob> = new Map();
  private cronTasks: Map<string, ReturnType<typeof schedule>> = new Map();

  registerJob(job: UpdaterJobInput): void {
    this.jobs.set(job.name, {
      ...job,
      runCount: 0,
      errorCount: 0,
    });
  }

  start(): void {
    for (const [name, job] of this.jobs) {
      const task = schedule(job.cronExpression, async () => {
        logger.info({ updater: name }, "Starting scheduled update");
        job.lastRun = new Date();
        job.runCount++;

        try {
          await job.run();
          job.nextRun = new Date(Date.now() + 60000);
          logger.info({ updater: name, runCount: job.runCount }, "Scheduled update completed");
        } catch (error) {
          job.errorCount++;
          job.lastError = error instanceof Error ? error.message : String(error);
          logger.error({ updater: name, error: job.lastError }, "Scheduled update failed");
        }
      });

      this.cronTasks.set(name, task);
      logger.info({ updater: name, cron: job.cronExpression }, "Updater registered");
    }
  }

  stop(): void {
    for (const [name, task] of this.cronTasks) {
      task.stop();
      logger.info({ updater: name }, "Updater stopped");
    }
    this.cronTasks.clear();
  }

  getJobStatus(name: string): UpdaterJob | undefined {
    return this.jobs.get(name);
  }

  getAllJobStatuses(): UpdaterJob[] {
    return Array.from(this.jobs.values());
  }

  async runJobNow(name: string): Promise<void> {
    const job = this.jobs.get(name);
    if (!job) {
      throw new Error(`Updater job not found: ${name}`);
    }
    job.lastRun = new Date();
    job.runCount++;
    try {
      await job.run();
      job.nextRun = new Date(Date.now() + 60000);
    } catch (error) {
      job.errorCount++;
      job.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }
}

// Default scheduler instance
export const scheduler = new UpdaterScheduler();