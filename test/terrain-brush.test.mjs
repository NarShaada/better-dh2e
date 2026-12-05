import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { installFoundryStub } from "./helpers/foundry-stub.mjs";
import { shape, cover, piece, kinds, makeScene } from "./helpers/terrain-fixtures.mjs";

let terrain, isCoverRegion, warnings;
const CELL = { x: 2, y: 3 };
beforeAll(async () => {
  installFoundryStub();
  terrain = await import("../scripts/canvas/terrain.mjs");
  ({ isCoverRegion } = await import("../scripts/canvas/cover.mjs"));
});
beforeEach(() => {
  canvas.grid = { isSquare: true, sizeX: 100, sizeY: 100, getTopLeftPoint: ({ i, j }) => ({ x: j * 100, y: i * 100 }) };
  warnings = [];
  ui.notifications.warn = (m) => warnings.push(String(m));
});

describe("the terrain brush", () => {
  it("paints a piece of its kind in an empty square", async () => {
    const scene = makeScene();
    await terrain.applyTerrainBrushAtCell(scene, CELL, false, "difficult");
    expect(kinds(scene)).toEqual(["difficult"]);
    expect(scene.regions[0].shapes).toEqual(shape(2, 3));
  });
  it("never makes something the cover rules would read as cover", async () => {
    const scene = makeScene();
    await terrain.applyTerrainBrushAtCell(scene, CELL, false, "difficult");
    await terrain.applyTerrainBrushAtCell(scene, CELL, false, "hazard");
    expect(scene.regions.map((r) => isCoverRegion(r))).toEqual([false, false]);
  });
  it("leaves a square that already holds its kind alone", async () => {
    const scene = makeScene([piece("difficult", 2, 3)]);
    await terrain.applyTerrainBrushAtCell(scene, CELL, false, "difficult");
    expect(kinds(scene)).toEqual(["difficult"]);
  });
  it("paints beside cover and beside the other kind", async () => {
    const scene = makeScene([cover(2, 3), piece("hazard", 2, 3)]);
    await terrain.applyTerrainBrushAtCell(scene, CELL, false, "difficult");
    expect(kinds(scene)).toEqual(["cover", "difficult", "hazard"]);
  });
  it("erases only its own kind", async () => {
    const scene = makeScene([cover(2, 3), piece("difficult", 2, 3), piece("hazard", 2, 3)]);
    await terrain.applyTerrainBrushAtCell(scene, CELL, true, "hazard");
    expect(kinds(scene)).toEqual(["cover", "difficult"]);
  });
  it("erasing a square without its kind sends no delete", async () => {
    const scene = makeScene([cover(2, 3)]);
    await terrain.applyTerrainBrushAtCell(scene, CELL, true, "difficult");
    expect(scene.deleted).toEqual([]);
  });
  it("two paints of one square fired together make one piece", async () => {
    const scene = makeScene();
    await Promise.all([
      terrain.applyTerrainBrushAtCell(scene, CELL, false, "difficult"),
      terrain.applyTerrainBrushAtCell(scene, CELL, false, "difficult"),
    ]);
    expect(kinds(scene)).toEqual(["difficult"]);
  });
  it("a paint and an erase fired together land in the order they were made", async () => {
    const scene = makeScene();
    await Promise.all([
      terrain.applyTerrainBrushAtCell(scene, CELL, false, "difficult"),
      terrain.applyTerrainBrushAtCell(scene, CELL, true, "difficult"),
    ]);
    expect(kinds(scene)).toEqual([]);
  });
});

describe("beginTerrainPainting", () => {
  it("refuses a scene that is not on a square grid", () => {
    canvas.grid.isSquare = false;
    expect(() => terrain.beginTerrainPainting("difficult")).not.toThrow();
    expect(warnings).toEqual(["Terrain painting needs a square grid."]);
  });
});
