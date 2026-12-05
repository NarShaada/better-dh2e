// test/token-ruler.test.mjs — the drag ruler's colour bands follow movement cost, falling back to distance.
import { describe, it, expect, beforeAll } from "vitest";
import { installFoundryStub } from "./helpers/foundry-stub.mjs";

const RATES = { half: 3, full: 6, charge: 9, run: 18 };
const BLUE = 0x2196f3, RED = 0xe53935, BLACK = 0x000000;
let ruler;
beforeAll(async () => {
  installFoundryStub({ settings: { enableBattlemap: true } });
  const { makeDHTokenRuler } = await import("../scripts/canvas/token-ruler.mjs");
  class Base { _getSegmentStyle() { return { width: 4, color: 1 }; } _getGridHighlightStyle() { return { alpha: 0.5, color: 1 }; } }
  ruler = new (makeDHTokenRuler(Base))();
  ruler.token = { actor: { system: { movement: RATES } } };
});
const colours = (measurement) => [ruler._getSegmentStyle({ measurement }).color, ruler._getGridHighlightStyle({ measurement }, {}).color];

describe("ruler band colours", () => {
  it("follow the cost, not the distance", () => {
    expect(colours({ distance: 5, cost: 10 })).toEqual([RED, RED]);
  });
  it("fall back to distance when there is no cost", () => {
    expect(colours({ distance: 5 })).toEqual([BLUE, BLUE]);
    expect(colours({ distance: 5, cost: NaN })).toEqual([BLUE, BLUE]);
  });
  it("show impassable ground as too far", () => {
    expect(colours({ distance: 2, cost: Infinity })).toEqual([BLACK, BLACK]);
  });
});
