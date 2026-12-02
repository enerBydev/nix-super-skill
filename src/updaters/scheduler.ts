// Updater Scheduler - Cron scheduling with overlap protection and bounded retries

import { schedule } from "node-cron";
import { CronExpressionParser } from "cron-parser";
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
  maxRetries?: number;
  retryBackoffMs?: number;
}

export interface UpdaterJobInput {
  name: string;
  cronExpression: string;
  run: () => Promise<void>;
  maxRetries?: number;
  retryBackoffMs?: number;
}

export function nextRunFor(cronExpression: string, currentDate = new Date()): Date {
  return CronExpressionParser.parse(cronExpression, { currentDate }).next().toDate();
}

export class UpdaterScheduler {
  private jobs: Map<string, UpdaterJob> = new Map();
  private cronTasks: Map<string, ReturnType<typeof schedule>> = new Map();
  private runningJobs = new Set<string>();
  private retryTimers = new Map<string, NodeJS.Timeout>();

  registerJob(job: UpdaterJobInput): void {
    if (this.jobs.has(job.name)) throw new Error(`Updater job already registered: ${job.name}`);
    this.jobs.set(job.name, {
      ...job,
      nextRun: nextRunFor(job.cronExpression),
      runCount: 0,
      errorCount: 0,
    });
  }

  start(): void {
    this.stop();
    for (const [name, job] of this.jobs) {
      const task = schedule(job.cronExpression, async () => {
        await this.executeJob(name, false);
      });
      this.cronTasks.set(name, task);
      logger.info({ updater: name, cron: job.cronExpression, nextRun: job.nextRun }, "Updater registered");
    }
  }

  stop(): void {
    for (const [name, task] of this.cronTasks) {
      task.stop();
      logger.info({ updater: name }, "Updater stopped");
    }
    this.cronTasks.clear();
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
  }

  clear(): void {
    this.stop();
    this.jobs.clear();
  }

  getJobStatus(name: string): UpdaterJob | undefined {
    return this.jobs.get(name);
  }

  getAllJobStatuses(): UpdaterJob[] {
    return Array.from(this.jobs.values());
  }

  async runJobNow(name: string): Promise<void> {
    if (!this.jobs.has(name)) throw new Error(`Updater job not found: ${name}`);
    await this.executeJob(name, true);
  }

  private async executeJob(name: string, rethrow: boolean): Promise<void> {
    const job = this.jobs.get(name);
    if (!job || this.runningJobs.has(name)) {
      if (job) logger.warn({ updater: name }, "Skipping overlapping updater run");
      return;
    }

    this.runningJobs.add(name);
    const maxRetries = job.maxRetries ?? 0;
    let lastError: unknown;

    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          job.lastRun = new Date();
          job.runCount++;
          logger.info({ updater: name, attempt: attempt + 1 }, "Starting scheduled update");
          await job.run();
          job.lastError = undefined;
          job.nextRun = nextRunFor(job.cronExpression);
          logger.info({ updater: name, runCount: job.runCount }, "Scheduled update completed");
          return;
        } catch (error) {
          lastError = error;
          job.errorCount++;
          job.lastError = error instanceof Error ? error.message : String(error);
          logger.error({ updater: name, error: job.lastError, attempt: attempt + 1 }, "Scheduled update failed");
          if (attempt < maxRetries) {
            const delay = (job.retryBackoffMs ?? 1000) * 2 ** attempt;
            await this.waitForRetry(name, delay);
          }
        }
      }
      job.nextRun = nextRunFor(job.cronExpression);
      if (rethrow && lastError) throw lastError;
    } finally {
      this.runningJobs.delete(name);
    }
  }

  private waitForRetry(name: string, delayMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.retryTimers.delete(name);
        resolve();
      }, delayMs);
      this.retryTimers.set(name, timer);
    });
  }
}

export const scheduler = new UpdaterScheduler();
