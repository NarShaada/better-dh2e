import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { installSheetStub } from "./helpers/sheet-stub.mjs";

vi.mock("../scripts/canvas/terrain.mjs", () => ({ beginTerrainPainting: vi.fn() }));

let CoverTemplatesApp, beginTerrainPainting;
beforeAll(async () => {
  installSheetStub({ settings: { coverTemplates: [] } });
  foundry.applications.api.ApplicationV2 = class {
    static DEFAULT_OPTIONS = {};
    render() {}
    async minimize() { this.minimized = true; }
    _onClose() {}
  };
  ({ beginTerrainPainting } = await import("../scripts/canvas/terrain.mjs"));
  ({ CoverTemplatesApp } = await import("../scripts/apps/cover-templates-app.mjs"));
});
beforeEach(() => beginTerrainPainting.mockClear());

const paint = (app, kind) => CoverTemplatesApp.DEFAULT_OPTIONS.actions.paintTerrain.call(app, {}, { dataset: { kind } });

describe("the Cover & Terrain window", () => {
  it("is titled for both", () => {
    expect(CoverTemplatesApp.DEFAULT_OPTIONS.window.title).toBe("Cover & Terrain");
  });
  it("lists the two fixed terrain brushes, difficult first", async () => {
    const { terrain } = await new CoverTemplatesApp()._prepareContext();
    expect(terrain).toEqual([
      { kind: "difficult", name: "Difficult Terrain", summary: "movement ×2", color: "#8a8f7a" },
      { kind: "hazard", name: "Hazard", summary: "marker only", color: "#e53935" },
    ]);
  });
  it("minimises and starts the brush for the row's kind", async () => {
    const app = new CoverTemplatesApp();
    await paint(app, "hazard");
    expect(app.minimized).toBe(true);
    expect(beginTerrainPainting).toHaveBeenCalledWith("hazard");
  });
  it("ignores a kind it does not know", async () => {
    await paint(new CoverTemplatesApp(), "lava");
    expect(beginTerrainPainting).not.toHaveBeenCalled();
  });
  it("puts the terrain rows above the templates in the template file", () => {
    const hbs = readFileSync(fileURLToPath(new URL("../templates/apps/cover-templates.hbs", import.meta.url)), "utf8");
    expect(hbs).toContain('data-action="paintTerrain"');
    expect(hbs.indexOf("{{#each terrain}}")).toBeGreaterThan(-1);
    expect(hbs.indexOf("{{#each terrain}}")).toBeLessThan(hbs.indexOf("{{#each templates}}"));
  });
});
