import { describe, expect, it, vi } from "vitest";
import { chunkText, getEmbedder, isEmbedderLoaded } from "../../../src/core/embedding-pipeline.js";
import { pipeline } from "@huggingface/transformers";

describe("chunkText", () => {
  it("splits text with the requested overlap", () => {
    expect(chunkText("abcdefgh", 4, 2)).toEqual(["abcd", "cdef", "efgh"]);
  });

  it("handles empty, short, and exact-size text", () => {
    expect(chunkText("", 4, 1)).toEqual([]);
    expect(chunkText("abc", 4, 1)).toEqual(["abc"]);
    expect(chunkText("abcd", 4, 1)).toEqual(["abcd"]);
  });

  it.each([0, -1, 1.5])("rejects invalid chunk size %s", (chunkSize) => {
    expect(() => chunkText("abc", chunkSize, 0)).toThrow(RangeError);
  });

  it.each([-1, 4, 5, 1.5])("rejects invalid overlap %s", (overlap) => {
    expect(() => chunkText("abcdef", 4, overlap)).toThrow(RangeError);
  });
});

describe("getEmbedder", () => {
  it("caches one instance per model and reports loaded models", async () => {
    vi.mocked(pipeline).mockClear();
    const first = await getEmbedder("test-model-a");
    expect(await getEmbedder("test-model-a")).toBe(first);
    const second = await getEmbedder("test-model-b");
    expect(second).toBeDefined();
    expect(pipeline).toHaveBeenCalledTimes(2);
    expect(pipeline).toHaveBeenNthCalledWith(1, "feature-extraction", "Xenova/test-model-a", { dtype: "q8" });
    expect(isEmbedderLoaded("test-model-a")).toBe(true);
    expect(isEmbedderLoaded("test-model-missing")).toBe(false);
  });
});
