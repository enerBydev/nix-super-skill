// File-based cache with TTL and size limits

import { mkdir, readFile, writeFile, rm, readdir, stat } from "fs/promises";
import { join } from "path";
import { homedir } from "os";
import { createHash } from "crypto";

export interface CacheEntry<T> {
  key: string;
  value: T;
  createdAt: number;
  expiresAt: number;
}

export class FileCache<T> {
  private cacheDir: string;
  private ttlMs: number;
  private maxSizeBytes: number;
  private index: Map<string, CacheEntry<T>> = new Map();

  constructor(name: string, ttl: string, maxSize: string) {
    this.cacheDir = join(homedir(), ".cache", "nix-super-skill", name);
    this.ttlMs = this.parseDuration(ttl);
    this.maxSizeBytes = this.parseSize(maxSize);
  }

  private parseDuration(str: string): number {
    const match = str.match(/^(\d+)([smhd])$/);
    if (!match || !match[1] || !match[2]) return 7 * 24 * 60 * 60 * 1000; // 7 days default
    const value = parseInt(match[1], 10);
    const unit = match[2];
    const multipliers = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };
    return value * (multipliers[unit as keyof typeof multipliers] ?? 1);
  }

  private parseSize(str: string): number {
    const match = str.match(/^(\d+)([KMGT]?)B?$/i);
    if (!match || !match[1] || !match[2]) return 2 * 1024 * 1024 * 1024; // 2GB default
    const value = parseInt(match[1], 10);
    const unit = match[2].toUpperCase();
    const multipliers = { "": 1, K: 1024, M: 1024 * 1024, G: 1024 * 1024 * 1024, T: 1024 * 1024 * 1024 * 1024 };
    return value * (multipliers[unit as keyof typeof multipliers] ?? 1);
  }

  private hashKey(key: string): string {
    return createHash("sha256").update(key).digest("hex").slice(0, 32);
  }

  async init(): Promise<void> {
    await mkdir(this.cacheDir, { recursive: true });
    await this.loadIndex();
    await this.cleanup();
  }

  private async loadIndex(): Promise<void> {
    try {
      const files = await readdir(this.cacheDir);
      for (const file of files) {
        if (file.endsWith(".json")) {
          const content = await readFile(join(this.cacheDir, file), "utf-8");
          const entry = JSON.parse(content) as CacheEntry<T>;
          if (entry.expiresAt > Date.now()) {
            this.index.set(entry.key, entry);
          } else {
            await rm(join(this.cacheDir, file));
          }
        }
      }
    } catch {
      // Ignore missing directory
    }
  }

  async get(key: string): Promise<T | null> {
    const entry = this.index.get(key);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      await this.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: T): Promise<void> {
    const now = Date.now();
    const entry: CacheEntry<T> = {
      key,
      value,
      createdAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.index.set(key, entry);

    const filename = `${this.hashKey(key)}.json`;
    await writeFile(join(this.cacheDir, filename), JSON.stringify(entry));
    await this.cleanup();
  }

  async delete(key: string): Promise<void> {
    this.index.delete(key);
    const filename = `${this.hashKey(key)}.json`;
    try {
      await rm(join(this.cacheDir, filename));
    } catch {
      // Ignore
    }
  }

  private async cleanup(): Promise<void> {
    // Remove expired
    const now = Date.now();
    for (const [key, entry] of this.index) {
      if (entry.expiresAt < now) {
        await this.delete(key);
      }
    }

    // Enforce size limit by deleting oldest entries first
    let totalSize = 0;
    const entries = Array.from(this.index.entries()).sort((a, b) => a[1].createdAt - b[1].createdAt);
    const sizes = new Map<string, number>();
    for (const [key] of entries) {
      try {
        const stats = await stat(join(this.cacheDir, `${this.hashKey(key)}.json`));
        sizes.set(key, stats.size);
        totalSize += stats.size;
      } catch {
        // File missing, already deleted
      }
    }

    for (const [key] of entries) {
      if (totalSize <= this.maxSizeBytes) break;
      await this.delete(key);
      totalSize -= sizes.get(key) ?? 0;
    }
  }

  async clear(): Promise<void> {
    this.index.clear();
    try {
      const files = await readdir(this.cacheDir);
      await Promise.all(files.map((f) => rm(join(this.cacheDir, f))));
    } catch {
      // Ignore
    }
  }
}