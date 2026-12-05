// Mock for @huggingface/transformers to avoid native model dependencies in tests

import { vi } from "vitest";

export const pipeline = vi.fn().mockResolvedValue(
  async (input: string | string[], _options?: { pooling?: string; normalize?: boolean }) => {
    if (typeof input === "string") {
      return { data: new Float32Array(768).fill(0.1) };
    }
    return input.map(() => ({
      data: new Float32Array(768).fill(0.1),
    }));
  }
);

export default {
  pipeline,
};