// Mock for @xenova/transformers to avoid sharp dependency in tests

import { vi } from "vitest";

export const pipeline = vi.fn().mockResolvedValue(
  async (texts: string[], options?: { pooling?: string; normalize?: boolean }) => {
    return texts.map(() => ({
      data: new Float32Array(768).fill(0.1),
    }));
  }
);

export default {
  pipeline,
};