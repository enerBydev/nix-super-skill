import { promisify } from "node:util";
import { execFile } from "child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmSwitchTool } from "../../../src/skills/nix-home-manager/tools/hm-switch.js";
import { createNixosRebuildTool } from "../../../src/skills/nix-nixos/tools/nixos-rebuild.js";
import { createNixosOptionTool } from "../../../src/skills/nix-nixos/tools/nixos-option.js";

vi.mock("child_process", async () => {
  const { promisify } = await import("node:util");
  const asyncExec = vi.fn();
  const exec = vi.fn();
  Object.defineProperty(exec, promisify.custom, { value: asyncExec });
  return { execFile: exec };
});

const execAsyncMock = (execFile as unknown as {
  [promisify.custom]: ReturnType<typeof vi.fn>;
})[promisify.custom];

describe("system tool command contracts", () => {
  beforeEach(() => {
    execAsyncMock.mockReset();
    execAsyncMock.mockResolvedValue({ stdout: "ok", stderr: "" });
  });

  it("uses --file for an explicit Home Manager configuration", async () => {
    const result = await createHmSwitchTool().execute({
      config: "/tmp/home.nix",
      extraOptions: ["--dry-run"],
    });
    expect(result.success).toBe(true);
    expect(execAsyncMock).toHaveBeenCalledWith(
      "home-manager",
      ["switch", "--file", "/tmp/home.nix", "--dry-run"],
      expect.objectContaining({ timeout: 600000 })
    );
  });

  it("rejects implicit, conflicting, or unsafe Home Manager options", async () => {
    const tool = createHmSwitchTool();
    expect((await tool.execute({})).success).toBe(false);
    expect((await tool.execute({ flake: ".#me", config: "/tmp/home.nix" })).success).toBe(false);
    expect((await tool.execute({ config: "/tmp/home.nix", extraOptions: ["--impure"] })).success).toBe(false);
    expect(execAsyncMock).not.toHaveBeenCalled();
  });

  it("requires an explicit NixOS rebuild action", async () => {
    const tool = createNixosRebuildTool();
    expect((await tool.execute({})).success).toBe(false);
    expect(execAsyncMock).not.toHaveBeenCalled();

    const result = await tool.execute({ action: "build-vm", config: "/tmp/configuration.nix" });
    expect(result.success).toBe(true);
    expect(execAsyncMock).toHaveBeenCalledWith(
      "nixos-rebuild",
      ["build-vm", "-I", "nixos-config=/tmp/configuration.nix"],
      expect.objectContaining({ timeout: 600000 })
    );
  });

  it("rejects invalid rebuild actions and timeouts", async () => {
    const tool = createNixosRebuildTool();
    expect((await tool.execute({ action: "restart" })).success).toBe(false);
    expect((await tool.execute({ action: "test", maxTime: 0 })).success).toBe(false);
    expect(execAsyncMock).not.toHaveBeenCalled();
  });

  it("calls nixos-option with only the option name", async () => {
    execAsyncMock.mockResolvedValue({ stdout: "option details\n", stderr: "" });
    const result = await createNixosOptionTool().execute({ pattern: "services.nginx.enable" });
    expect(result).toMatchObject({ success: true, data: "option details" });
    expect(execAsyncMock).toHaveBeenCalledWith(
      "nixos-option",
      ["services.nginx.enable"],
      expect.objectContaining({ timeout: 60000 })
    );
  });
});
