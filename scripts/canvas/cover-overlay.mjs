// scripts/canvas/cover-overlay.mjs — draws cover pieces (AP label + location badge) and terrain squares
// (difficult ground, hazards) on the canvas.
// The Region itself stays a faint tint; this overlay is the visible piece. Per-client visibility toggle.
import { isCoverRegion, coverFlag, coverMechanicsEnabled } from "./cover.mjs";
import { locationBadge } from "../helpers/cover-templates.mjs";
import { TERRAIN_KINDS, terrainKindOf, terrainLabelSlot } from "../helpers/terrain.mjs";

let _layer = null;
let _visible = true;

// Hidden mode drops the overlay entirely, but core still draws the Region's diagonal hatch — which is
// wanted, it keeps the piece findable. Knock it well back so it reads as scenery rather than as a
// marked-up obstacle. This is the *placeable container's* alpha, which multiplies over the hatch mesh's
// own 0.5 (Region#_draw), so the hatch lands at ~0.17 effective. Nothing is written to the document, so
// this stays per-client like the rest of the toggle.
const HIDDEN_REGION_ALPHA = 1 / 3;

function ensureLayer() {
  if (_layer && !_layer.destroyed) return _layer;
  _layer = new PIXI.Container();
  _layer.eventMode = "none";        // never intercept canvas interaction
  _layer.visible = _visible;
  canvas.interface.addChild(_layer); // interface group = scene coordinates, above tokens; pans/zooms automatically
  return _layer;
}

const BADGE = [["h", "H"], ["a", "A"], ["b", "B"], ["l", "L"]];

function drawPiece(layer, shape, cover) {
  const { x, y, width: w, height: h } = shape;

  // A single outline: the piece is an obstacle now, so no side is special.
  const g = new PIXI.Graphics();
  g.lineStyle(3, 0xffcc44, 0.9);
  g.beginFill(0x000000, 0.15);
  g.drawRect(x, y, w, h);
  g.endFill();
  layer.addChild(g);

  // AP, sitting a little above centre to leave room for the badge row.
  const ap = new PIXI.Text(String(cover.ap ?? 0), {
    fontFamily: "Georgia, serif",
    fontSize: Math.round(Math.min(w, h) * 0.32),
    fontWeight: "bold",
    fill: 0xffe08a,
    stroke: 0x1a1207,
    strokeThickness: 3,
  });
  ap.anchor.set(0.5);
  ap.position.set(x + w / 2, y + h * 0.38);
  layer.addChild(ap);

  // H A B L — bright where the piece covers that group, dim where it does not.
  const badge = locationBadge(cover.locations);
  const size = Math.round(Math.min(w, h) * 0.17);
  const gap = size * 1.25;
  const startX = x + w / 2 - (gap * (BADGE.length - 1)) / 2;
  for (const [i, [key, glyph]] of BADGE.entries()) {
    const on = badge[key];
    const t = new PIXI.Text(glyph, {
      fontFamily: "Georgia, serif",
      fontSize: size,
      fontWeight: "bold",
      fill: on ? 0xffe08a : 0x6b6357,
      stroke: 0x1a1207,
      strokeThickness: 2,
    });
    t.anchor.set(0.5);
    t.position.set(startX + gap * i, y + h * 0.72);
    layer.addChild(t);
  }
}

const hexToInt = (hex) => parseInt(hex.slice(1), 16);

function drawTerrain(layer, shape, kind, slot) {
  const { x, y, width: w, height: h } = shape;
  const spec = TERRAIN_KINDS[kind];
  const color = hexToInt(spec.color);
  const hazard = kind === "hazard";

  const g = new PIXI.Graphics();
  g.lineStyle(hazard ? 3 : 1, color, hazard ? 0.9 : 0.5);
  g.drawRect(x, y, w, h);
  layer.addChild(g);

  const t = new PIXI.Text(spec.label, {
    fontFamily: "Georgia, serif",
    fontSize: Math.round(Math.min(w, h) * slot.size),
    fontWeight: hazard ? "bold" : "normal",
    fill: hazard ? color : 0xd8dccf,
    ...(hazard ? { stroke: 0x1a0707, strokeThickness: 3 } : {}),
  });
  t.alpha = hazard ? 1 : 0.8;
  t.anchor.set(0.5);
  t.position.set(x + w * slot.x, y + h * slot.y);
  layer.addChild(t);
}

/** Rebuild the whole overlay from the current scene's cover and terrain Regions. */
export function redrawCoverOverlay() {
  if (!canvas?.ready) return;
  const layer = ensureLayer();
  for (const child of layer.removeChildren()) child.destroy();
  if (!coverMechanicsEnabled()) return;
  // Group by cell so a square holding several things can place their labels apart.
  const cells = new Map();
  for (const region of canvas.scene.regions) {
    const isCover = isCoverRegion(region);
    const kind = isCover ? null : terrainKindOf(region);
    if (!isCover && !kind) continue;
    const shape = region.shapes?.[0];
    if (!shape || shape.type !== "rectangle") continue;
    const key = `${shape.x},${shape.y}`;
    if (!cells.has(key)) cells.set(key, { covers: [], terrain: [] });
    const cell = cells.get(key);
    if (isCover) cell.covers.push({ shape, region });
    else cell.terrain.push({ shape, kind });
  }
  for (const { covers, terrain } of cells.values()) {
    for (const { shape, region } of covers) drawPiece(layer, shape, coverFlag(region));
    for (const { shape, kind } of terrain) {
      const slot = terrainLabelSlot(kind, { withCover: covers.length > 0, withOther: terrain.length > 1 });
      drawTerrain(layer, shape, kind, slot);
    }
  }
}

/** Dim (or restore) one cover or terrain Region placeable to match the current visibility state. */
function applyRegionAlpha(region) {
  const kind = terrainKindOf(region.document);
  // With Cover Mechanics off no mark is drawn, so a terrain square keeps core's own hatch unchanged.
  const base = kind ? (coverMechanicsEnabled() ? TERRAIN_KINDS[kind].regionAlpha : 1) : isCoverRegion(region.document) ? 1 : null;
  if (base === null) return;
  region.alpha = base * (_visible ? 1 : HIDDEN_REGION_ALPHA);
}

/** Per-client: show/hide the cover overlay (does not change any document). */
export function setCoverVisibility(v) {
  _visible = !!v;
  if (_layer) _layer.visible = _visible;
  for (const region of canvas?.regions?.placeables ?? []) applyRegionAlpha(region);
}
// No toast: the canvas itself is the feedback, so announcing the new state is pure noise.
export function toggleCoverVisibility() {
  setCoverVisibility(!_visible);
}
/** Hook the overlay to canvas readiness and cover-Region changes. Call once at ready. */
export function initCoverOverlay() {
  Hooks.on("canvasReady", () => { _layer = null; redrawCoverOverlay(); });
  const onRegion = (region) => { if (isCoverRegion(region) || terrainKindOf(region)) redrawCoverOverlay(); };
  Hooks.on("createRegion", onRegion);
  Hooks.on("updateRegion", onRegion);
  Hooks.on("deleteRegion", onRegion);
  // A placeable is born at alpha 1 and PlaceableObject#draw never resets it, so re-apply the hidden dim
  // once per draw — this is the one point that catches every path (scene load, a freshly painted piece,
  // any core-triggered redraw) and it fires after _draw, when the hatch mesh exists.
  Hooks.on("drawRegion", applyRegionAlpha);
  if (canvas?.ready) redrawCoverOverlay();
}
