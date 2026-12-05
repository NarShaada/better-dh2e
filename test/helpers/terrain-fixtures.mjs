// test/helpers/terrain-fixtures.mjs
// Shared fixtures for the terrain tests: one-cell shapes, cover and terrain pieces, and a fake scene whose
// documents land only after a round trip, as they do in Foundry.

export const NS = "better-dh2e";
export const tick = () => new Promise((r) => setTimeout(r, 5));
export const shape = (cx, cy) => [{ type: "rectangle", x: cx * 100, y: cy * 100, width: 100, height: 100 }];
export const cover = (cx, cy) => ({ id: `c${cx}${cy}`, shapes: shape(cx, cy), flags: { [NS]: { cover: { isCover: true, ap: 8, locations: [] } } } });
export const piece = (kind, cx, cy) => ({ id: `${kind}${cx}${cy}`, shapes: shape(cx, cy), flags: { [NS]: { terrain: { kind } } } });
export const kinds = (scene) => scene.regions.map((r) => r.flags[NS].terrain?.kind ?? "cover").sort();

/** Documents land only after a round trip, as they do in Foundry. */
export function makeScene(regions = []) {
  let n = 0;
  const s = {
    regions: [...regions], deleted: [],
    async createEmbeddedDocuments(_t, data) { await tick(); const docs = data.map((d) => ({ id: `r${++n}`, ...d })); s.regions.push(...docs); return docs; },
    async deleteEmbeddedDocuments(_t, ids) { await tick(); s.deleted.push(ids); s.regions = s.regions.filter((r) => !ids.includes(r.id)); },
  };
  return s;
}
