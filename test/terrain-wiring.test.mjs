import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("../scripts/better-dh2e.mjs", import.meta.url)), "utf8");

describe("terrain wiring in better-dh2e.mjs", () => {
  it("retitles the three scene-control buttons", () => {
    expect(source).toContain('title: "Cover & Terrain"');
    expect(source).toContain('title: "Clear Cover & Terrain"');
    expect(source).toContain('title: "Toggle Cover & Terrain Visibility"');
    expect(source).not.toContain('title: "Clear All Cover"');
  });
  it("opens the by-kind clear dialog and drops the old one", () => {
    expect(source).toMatch(/onClick:\s*\(\)\s*=>\s*confirmClearPieces\(\)/);
    expect(source).not.toContain("confirmClearCover");
  });
  it("offers the terrain test from the same moveToken hook that syncs Run", () => {
    const hook = source.slice(source.indexOf('Hooks.on("moveToken"'));
    const body = hook.slice(0, hook.indexOf("});") + 3);
    expect(body).toContain("syncRunStatus(doc, movement, user)");
    expect(body).toContain("offerTerrainTest(doc, movement, user)");
  });
});
