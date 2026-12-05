// test/terrain.test.mjs — tests for the pure terrain-kinds helper.
import { describe, it, expect, beforeAll } from "vitest";
import { TERRAIN_KINDS, terrainKindOf, terrainRegionData, terrainLabelSlot } from "../scripts/helpers/terrain.mjs";

const NS = "better-dh2e";
const region = (flags) => ({ flags: { [NS]: flags } });
const rect = { x: 200, y: 300, width: 100, height: 100 };
beforeAll(() => { globalThis.CONST = { REGION_VISIBILITY: { ALWAYS: 1 } }; });

describe("terrainKindOf", () => {
  it("reads the two kinds", () => {
    expect(terrainKindOf(region({ terrain: { kind: "difficult" } }))).toBe("difficult");
    expect(terrainKindOf(region({ terrain: { kind: "hazard" } }))).toBe("hazard");
  });
  it("is null for cover, an unknown kind, and anything without the flag", () => {
    expect(terrainKindOf(region({ cover: { isCover: true } }))).toBeNull();
    expect(terrainKindOf(region({ terrain: { kind: "lava" } }))).toBeNull();
    expect(terrainKindOf({})).toBeNull();
    expect(terrainKindOf(null)).toBeNull();
  });
});

describe("terrainRegionData", () => {
  it("difficult: a one-cell Region that doubles walk, swim and burrow and leaves fly alone", () => {
    expect(terrainRegionData("difficult", rect)).toEqual({
      name: "Difficult Terrain", color: "#8a8f7a",
      shapes: [{ type: "rectangle", x: 200, y: 300, width: 100, height: 100 }],
      elevation: { bottom: 0, top: null }, visibility: 1,
      flags: { [NS]: { terrain: { kind: "difficult" } } },
      behaviors: [{ type: "modifyMovementCost", name: "Difficult Terrain",
        system: { difficulties: { walk: 2, swim: 2, burrow: 2, fly: 1 } } }],
    });
  });
  it("hazard: red, and nothing attached", () => {
    const d = terrainRegionData("hazard", rect);
    expect(d.name).toBe("Hazard");
    expect(d.color).toBe("#e53935");
    expect(d.behaviors).toEqual([]);
    expect(d.flags).toEqual({ [NS]: { terrain: { kind: "hazard" } } });
  });
  it("refuses a kind it does not know", () => {
    expect(() => terrainRegionData("lava", rect)).toThrow();
  });
});

describe("terrainLabelSlot", () => {
  it("sits in the middle of a square it has to itself", () => {
    expect(terrainLabelSlot("difficult")).toEqual({ x: 0.5, y: 0.5, size: 0.2 });
    expect(terrainLabelSlot("hazard")).toEqual({ x: 0.5, y: 0.5, size: 0.45 });
  });
  it("shares a coverless square: ! above, diff below", () => {
    expect(terrainLabelSlot("hazard", { withOther: true })).toEqual({ x: 0.5, y: 0.38, size: 0.3 });
    expect(terrainLabelSlot("difficult", { withOther: true })).toEqual({ x: 0.5, y: 0.72, size: 0.2 });
  });
  it("gets out of cover's way: ! top-right, diff along the bottom", () => {
    expect(terrainLabelSlot("hazard", { withCover: true })).toEqual({ x: 0.84, y: 0.18, size: 0.24 });
    expect(terrainLabelSlot("difficult", { withCover: true, withOther: true })).toEqual({ x: 0.5, y: 0.92, size: 0.15 });
  });
});

it("difficult terrain is drawn fainter than cover and hazards", () => {
  expect(TERRAIN_KINDS.difficult.regionAlpha).toBe(0.5);
  expect(TERRAIN_KINDS.hazard.regionAlpha).toBe(1);
  expect(TERRAIN_KINDS.difficult.label).toBe("diff");
  expect(TERRAIN_KINDS.hazard.label).toBe("!");
});
