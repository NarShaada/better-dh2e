// scripts/helpers/terrain.mjs — terrain kinds (difficult ground, hazard) and their Region data. All PURE.

const NS = "better-dh2e";

/** One row per paintable terrain kind. Every per-kind value lives here; the functions below read it. */
export const TERRAIN_KINDS = Object.freeze({
  difficult: Object.freeze({
    kind: "difficult",
    name: "Difficult Terrain",
    summary: "movement ×2",
    label: "diff",
    color: "#8a8f7a",
    regionAlpha: 0.5,
    difficulties: Object.freeze({ walk: 2, swim: 2, burrow: 2, fly: 1 }),
  }),
  hazard: Object.freeze({
    kind: "hazard",
    name: "Hazard",
    summary: "marker only",
    label: "!",
    color: "#e53935",
    regionAlpha: 1,
    difficulties: null,
  }),
});

/** The terrain kind a Region marks, or null for cover, an unknown kind, or a plain Region. */
export function terrainKindOf(region) {
  const kind = region?.flags?.[NS]?.terrain?.kind;
  return Object.hasOwn(TERRAIN_KINDS, kind) ? kind : null;
}

/** Region create data for one cell of the given terrain kind. Throws on an unknown kind. */
export function terrainRegionData(kind, rect) {
  if (!Object.hasOwn(TERRAIN_KINDS, kind)) throw new Error(`Unknown terrain kind: ${kind}`);
  const spec = TERRAIN_KINDS[kind];
  return {
    name: spec.name,
    color: spec.color,
    shapes: [{ type: "rectangle", x: rect.x, y: rect.y, width: rect.width, height: rect.height }],
    elevation: { bottom: 0, top: null },
    visibility: CONST.REGION_VISIBILITY.ALWAYS,
    flags: { [NS]: { terrain: { kind } } },
    behaviors: spec.difficulties
      ? [{ type: "modifyMovementCost", name: spec.name,
           system: { difficulties: { ...spec.difficulties } } }]
      : [],
  };
}

/** Where a terrain label sits in its square, as fractions of the cell. Cover takes the top-right
 *  when it shares the square; otherwise a coverless square shared with another marker splits
 *  top and bottom. Cover wins over the other-marker split. */
export function terrainLabelSlot(kind, { withCover = false, withOther = false } = {}) {
  if (withCover) {
    return kind === "hazard"
      ? { x: 0.84, y: 0.18, size: 0.24 }
      : { x: 0.5, y: 0.92, size: 0.15 };
  }
  if (withOther) {
    return kind === "hazard"
      ? { x: 0.5, y: 0.38, size: 0.3 }
      : { x: 0.5, y: 0.72, size: 0.2 };
  }
  return kind === "hazard"
    ? { x: 0.5, y: 0.5, size: 0.45 }
    : { x: 0.5, y: 0.5, size: 0.2 };
}
