import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildStrategies } from "./strategies";

const root = path.resolve("resources", "zapret2");
const luaArgs = [
  `--lua-init=@${path.join(root, "lua", "zapret-lib.lua")}`,
  `--lua-init=@${path.join(root, "lua", "zapret-antidpi.lua")}`,
];

describe("buildStrategies", () => {
  it("returns three fixed full profiles with unique identifiers", () => {
    const strategies = buildStrategies(root, luaArgs);

    expect(strategies).toHaveLength(3);
    expect(new Set(strategies.map(({ id }) => id)).size).toBe(strategies.length);
    for (const strategy of strategies) {
      expect(strategy.name.length).toBeGreaterThan(0);
      expect(strategy.args).toContain("--new");
      expect(strategy.args).toContain(luaArgs[0]);
      expect(strategy.args).toContain(luaArgs[1]);
      expect(strategy.args.indexOf(luaArgs[0])).toBeLessThan(strategy.args.indexOf(luaArgs[1]));
    }
  });

  it("keeps paths with spaces and Cyrillic as single absolute argv entries", () => {
    const localizedRoot = path.resolve("resources", "F__K Blocks Тест", "zapret2");
    const localizedLua = [
      `--lua-init=@${path.join(localizedRoot, "lua", "zapret-lib.lua")}`,
      `--lua-init=@${path.join(localizedRoot, "lua", "zapret-antidpi.lua")}`,
    ];

    for (const strategy of buildStrategies(localizedRoot, localizedLua)) {
      expect(strategy.args[0]).toBe(`--chdir=${localizedRoot}`);
      expect(strategy.args[0]).not.toContain('"');
      expect(strategy.args).toContain(localizedLua[0]);
      expect(strategy.args).toContain(localizedLua[1]);
    }
  });

  it("limits every profile to known target domains and service protocols", () => {
    for (const strategy of buildStrategies(root, luaArgs)) {
      expect(strategy.args.some((arg) => arg.startsWith("--hostlist-domains="))).toBe(true);
      expect(strategy.args).not.toContain("--ipset");
      expect(strategy.args).not.toContain("--hostlist=");
      expect(strategy.args).not.toContain("--hostlist-auto");
      expect(strategy.args).not.toContain("--wf-udp-out=*");
      expect(strategy.args).not.toContain("--wf-tcp-out=*");
    }
  });

  it("does not add external scripts or custom blobs", () => {
    for (const strategy of buildStrategies(root, luaArgs)) {
      const desyncArgs = strategy.args.filter((arg) => arg.startsWith("--lua-desync="));
      for (const arg of desyncArgs) {
        expect(arg).not.toContain("@/");
        expect(arg).not.toContain("@\\");
      }
      expect(strategy.args.some((arg) => arg.startsWith("--blob="))).toBe(false);
    }
  });

  it("requires an absolute zapret2 resource root", () => {
    expect(() => buildStrategies("relative/zapret2", luaArgs)).toThrow(TypeError);
  });
});
