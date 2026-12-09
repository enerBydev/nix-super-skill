import { describe, expect, it } from "vitest";
import { parseNixModuleOptions } from "../../../src/core/nix-module-parser.js";

describe("parseNixModuleOptions", () => {
  it("parses nested options declared with mkOption, mkEnableOption and mkPackageOption", () => {
    const source = `{ lib, pkgs, ... }:
{
  options = {
    services.demo = {
      enable = lib.mkEnableOption "demo service";
      package = lib.mkPackageOption pkgs "demo" {
        description = "Demo package.";
      };
      settings = {
        port = lib.mkOption {
          type = lib.types.port;
          default = 8080;
          description = "Port for the demo service.";
        };
      };
    };
    services.demo.extra = lib.mkOption {
      description = ''
        Extra settings.
      '';
    };
  };
}`;

    const options = parseNixModuleOptions(source);

    expect(options).toEqual([
      { name: "services.demo.enable", description: "demo service" },
      { name: "services.demo.package", description: "Demo package." },
      { name: "services.demo.settings.port", description: "Port for the demo service." },
      { name: "services.demo.extra", description: "Extra settings." },
    ]);
  });

  it("ignores comments and handles quoted strings, indented strings and interpolation", () => {
    const source = `{ lib, ... }:
# a line comment mentioning options.fake = mkOption { }
{
  /* a block comment
     options.fake = mkOption { description = "fake"; }; */
  options.services.text = {
    quoted = lib.mkOption {
      description = "line1\\nline2\\t\\"quoted\\" carriage\\rreturn \${ { x = 1; }.x + "nested" /* block in interpolation */ # hash in interpolation
        + ''indented in interpolation'' }";
    };
    indented = lib.mkOption {
      description = ''
        dollar ''\${literal} quote ''' backslash\\n
        real \${ "interp" } end
      '';
    };
  };
}`;

    const options = parseNixModuleOptions(source);

    expect(options.map((option) => option.name)).toEqual([
      "services.text.quoted",
      "services.text.indented",
    ]);
    expect(options[0]?.description).toContain('line1 line2 "quoted" carriage return');
    expect(options[0]?.description).toContain('${ { x = 1; }.x + "nested"');
    expect(options[1]?.description).toContain("dollar ${literal}");
    expect(options[1]?.description).toContain("quote ''");
    expect(options[1]?.description).toContain('real ${ "interp" }');
  });

  it("follows options through with, let, rec and parenthesized wrappers", () => {
    const source = `{ lib, ... }:
{
  options = with (lib); let
    helper = { port = 8080; };
  in rec {
    services.wrapped.port = mkOption {
      description = "Port \${toString helper.port}";
    };
  };

  options = (with lib; {
    services.paren.enable = mkEnableOption "paren";
  });
}`;

    const options = parseNixModuleOptions(source);

    expect(options).toEqual([
      { name: "services.wrapped.port", description: "Port ${toString helper.port}" },
      { name: "services.paren.enable", description: "paren" },
    ]);
  });

  it("respects option and description limits and de-duplicates names", () => {
    const source = `{ lib, ... }: {
  options.services.limited = {
    a = lib.mkOption { description = "aaaaaaaaaaaaaaaaaaaa"; };
    a = lib.mkOption { description = "duplicate"; };
    b = lib.mkOption { description = "b"; };
    c = lib.mkOption { description = "c"; };
  };
}`;

    const options = parseNixModuleOptions(source, { maxOptions: 2, maxDescriptionLength: 10 });

    expect(options).toEqual([
      { name: "services.limited.a", description: "aaaaaaaaaa..." },
      { name: "services.limited.b", description: "b" },
    ]);
  });

  it("returns no options for malformed or non-module input", () => {
    expect(parseNixModuleOptions("this is not nix")).toEqual([]);
    expect(parseNixModuleOptions(`options = lib.mkOption { description = "root"; };`)).toEqual([]);
    expect(parseNixModuleOptions(`config.options.fake = lib.mkOption { description = "fake"; };`)).toEqual([]);

    const unbalanced = `{ options.services.broken = { enable = lib.mkOption { description = "broken"; };`;
    expect(parseNixModuleOptions(unbalanced)).toEqual([
      { name: "services.broken.enable", description: "broken" },
    ]);
  });

  it("keeps option entries without descriptions and ignores non-option values", () => {
    const source = `{ lib, ... }: {
  options.services.nodesc = lib.mkOption { type = lib.types.str; };
  options.services.deep = lib.mkOption { description = ("deep " + "description"); };
  options.services.merged = lib.mkMerge [ { } ];
  options.services.parenCtor = (mkOption { description = "paren ctor"; });
  options.services.bare = mkOption;
}`;

    const options = parseNixModuleOptions(source);

    expect(options).toEqual([
      { name: "services.nodesc", description: "" },
      { name: "services.deep", description: "deep description" },
      { name: "services.parenCtor", description: "paren ctor" },
      { name: "services.bare", description: "" },
    ]);
  });

  it("does not treat configuration assignments as option declarations", () => {
    const source = `{ config, lib, ... }:
{
  options.services.real.enable = lib.mkEnableOption "real";
  config = {
    services.real.enable = true;
  };
}`;

    expect(parseNixModuleOptions(source)).toEqual([
      { name: "services.real.enable", description: "real" },
    ]);
  });
});
