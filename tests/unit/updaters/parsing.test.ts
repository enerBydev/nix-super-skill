import { describe, expect, it } from "vitest";
import { extractText } from "../../../src/updaters/docs-sync.js";

describe("updater parsing", () => {
  it("extracts readable text from HTML", () => {
    const html = `<html><head><style>hidden { color: red; }</style><script>alert('hidden')</script></head>
      <body><h1>NixOS &amp; flakes</h1><p>Use &lt;nixpkgs&gt; &nbsp; safely.</p></body></html>`;
    expect(extractText(html)).toBe("NixOS & flakes Use <nixpkgs> safely.");
  });
});
