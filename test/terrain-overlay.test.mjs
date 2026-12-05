import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { installFoundryStub } from "./helpers/foundry-stub.mjs";
import { NS, shape, cover, piece } from "./helpers/terrain-fixtures.mjs";

let overlay, layer;
const handlers = {};
beforeAll(async () => {
  installFoundryStub({ settings: { coverMechanics: true } });
  class Node { destroy() {} }
  globalThis.PIXI = {
    Container: class extends Node { children = []; addChild(c) { this.children.push(c); return c; } removeChildren() { const c = this.children; this.children = []; return c; } },
    Graphics: class extends Node { lineStyle() { return this; } beginFill() { return this; } drawRect() { return this; } endFill() { return this; } },
    Text: class extends Node { constructor(text, style) { super(); this.text = text; this.style = style; this.anchor = { set() {} }; this.position = { set: (x, y) => { this.x = x; this.y = y; } }; } },
  };
  globalThis.Hooks = { on: (name, cb) => { (handlers[name] ??= []).push(cb); }, once() {}, off() {} };
  canvas.ready = true;
  canvas.interface = { addChild: (l) => { layer = l; } };
  canvas.regions = { placeables: [] };
  canvas.scene = { regions: [] };
  overlay = await import("../scripts/canvas/cover-overlay.mjs");
  overlay.initCoverOverlay();
});
beforeEach(() => { overlay.setCoverVisibility(true); canvas.regions.placeables = []; });

const draw = (...regions) => { canvas.scene.regions = regions; overlay.redrawCoverOverlay(); };
const label = (text) => layer.children.find((c) => c instanceof PIXI.Text && c.text === text);
const at = (text) => { const t = label(text); return t ? [t.x, t.y] : null; };

describe("terrain on the overlay", () => {
  it("labels a lone square in the middle", () => {
    draw(piece("difficult", 2, 3), piece("hazard", 5, 5));
    expect(at("diff")).toEqual([250, 350]);
    expect(at("!")).toEqual([550, 550]);
  });
  it("stacks the two marks in a square they share", () => {
    draw(piece("difficult", 2, 3), piece("hazard", 2, 3));
    expect(at("!")).toEqual([250, 338]);
    expect(at("diff")).toEqual([250, 372]);
  });
  it("moves the marks out of cover's way and leaves cover's own labels where they were", () => {
    draw(cover(2, 3), piece("difficult", 2, 3), piece("hazard", 2, 3));
    expect(at("8")).toEqual([250, 338]);
    expect(at("!")).toEqual([284, 318]);
    expect(at("diff")).toEqual([250, 392]);
  });
  it("draws nothing for a kind it does not know", () => {
    draw({ shapes: shape(1, 1), flags: { [NS]: { terrain: { kind: "lava" } } } });
    expect(layer.children.filter((c) => c instanceof PIXI.Text)).toEqual([]);
  });
  it("redraws when a terrain piece is created", () => {
    draw();
    const p = piece("hazard", 1, 1);
    canvas.scene.regions = [p];
    for (const cb of handlers.createRegion) cb(p);
    expect(at("!")).toEqual([150, 150]);
  });
});

describe("Region alpha by kind", () => {
  const placeable = (document) => ({ document, alpha: 1 });
  const dim = (p) => { for (const cb of handlers.drawRegion) cb(p); return p.alpha; };

  it("draws difficult terrain at half strength, hazards and cover at full", () => {
    expect(dim(placeable(piece("difficult", 1, 1)))).toBeCloseTo(0.5);
    expect(dim(placeable(piece("hazard", 1, 1)))).toBeCloseTo(1);
    expect(dim(placeable(cover(1, 1)))).toBeCloseTo(1);
  });
  it("draws difficult terrain at full strength while Cover Mechanics is off, as core's own hatch", () => {
    const get = game.settings.get;
    game.settings.get = (scope, key) => (key === "coverMechanics" ? false : get(scope, key));
    try {
      expect(dim(placeable(piece("difficult", 1, 1)))).toBe(1);
      expect(dim(placeable(cover(1, 1)))).toBe(1);
    } finally { game.settings.get = get; }
    expect(dim(placeable(piece("difficult", 1, 1)))).toBeCloseTo(0.5);
  });
  it("leaves a Region that is not ours alone", () => {
    const other = { document: { flags: {} }, alpha: 0.9 };
    expect(dim(other)).toBe(0.9);
  });
  it("hidden mode dims every kind by a third of its own strength", () => {
    const d = placeable(piece("difficult", 1, 1)), h = placeable(piece("hazard", 1, 1)), c = placeable(cover(1, 1));
    canvas.regions.placeables = [d, h, c];
    overlay.setCoverVisibility(false);
    expect(d.alpha).toBeCloseTo(0.5 / 3);
    expect(h.alpha).toBeCloseTo(1 / 3);
    expect(c.alpha).toBeCloseTo(1 / 3);
  });
});
