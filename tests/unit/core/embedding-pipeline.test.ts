import { describe, expect, it } from "vitest";
import { chunkText } from "../../../src/core/embedding-pipeline.js";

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
