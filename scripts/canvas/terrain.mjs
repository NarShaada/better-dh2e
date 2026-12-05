// scripts/canvas/terrain.mjs — the terrain brush: paint and erase difficult-terrain and hazard squares.
import { TERRAIN_KINDS, terrainKindOf, terrainRegionData } from "../helpers/terrain.mjs";
import { createWriteQueue } from "../helpers/write-queue.mjs";
import { beginCellMode } from "./cell-mode.mjs";
import { isCoverRegion, regionsAtCell } from "./cover.mjs";

// Every brush write goes through one queue, so the lookup for a stroke's next square runs only after the
// previous write has landed: two paints of one square can never both see it empty.
const queue = createWriteQueue();

/** Create a one-cell piece of `kind` at `cell`. */
export async function createTerrainPiece(scene, cell, kind) {
  const tl = canvas.grid.getTopLeftPoint({ i: cell.y, j: cell.x });
  const rect = {
    x: Math.round(tl.x),
    y: Math.round(tl.y),
    width: canvas.grid.sizeX,
    height: canvas.grid.sizeY,
  };
  const [region] = await scene.createEmbeddedDocuments("Region", [terrainRegionData(kind, rect)]);
  return region;
}

/** Paint one cell (skipping a cell that already holds this kind) or erase this kind's pieces from it. */
export function applyTerrainBrushAtCell(scene, cell, erasing, kind) {
  return queue.run(async () => {
    const existing = regionsAtCell(scene, cell, (r) => terrainKindOf(r) === kind);
    if (existing.length) {
      if (erasing) await scene.deleteEmbeddedDocuments("Region", existing.map((r) => r.id));
    } else if (!erasing) {
      await createTerrainPiece(scene, cell, kind);
    }
  });
}

/** Begin painting terrain of `kind`. Left paints, right erases, both drag; Escape exits. */
export function beginTerrainPainting(kind) {
  if (!canvas.grid?.isSquare) {
    ui.notifications.warn("Terrain painting needs a square grid.");
    return;
  }
  beginCellMode({
    notice: `Painting "${TERRAIN_KINDS[kind].name}" — left-drag to paint, right-drag to erase, Esc to stop.`,
    onCell: (cell, button) => applyTerrainBrushAtCell(canvas.scene, cell, button === 2, kind),
    owner: "cover-paint",
  });
}

/** Delete, in one request, every piece on `scene` of the kinds asked for. Resolves to how many went. */
export async function clearPieces(scene, { cover = false, difficult = false, hazard = false } = {}) {
  if (!scene) return 0;
  const wanted = { difficult, hazard };
  const ids = scene.regions
    .filter((r) => (isCoverRegion(r) ? cover : wanted[terrainKindOf(r)]))
    .map((r) => r.id);
  if (!ids.length) return 0;
  await scene.deleteEmbeddedDocuments("Region", ids);
  return ids.length;
}

/** Ask which kinds to clear, then clear them on the current scene. `null` when the dialog was dismissed. */
export async function confirmClearPieces() {
  const { DialogV2 } = foundry.applications.api;
  const content = `<div class="bdh-add-dialog">
    <label><input type="checkbox" name="cover" checked/> Cover</label><br/>
    <label><input type="checkbox" name="difficult"/> Difficult terrain</label><br/>
    <label><input type="checkbox" name="hazard"/> Hazards</label>
    <p>This cannot be undone.</p>
  </div>`;
  const picked = await DialogV2.prompt({
    window: { title: "Clear Cover & Terrain" }, position: { width: 340 }, content, rejectClose: false,
    ok: { label: "Clear", callback: (ev, button) => {
      const f = new foundry.applications.ux.FormDataExtended(button.form).object;
      return { cover: !!f.cover, difficult: !!f.difficult, hazard: !!f.hazard };
    } },
  });
  if (!picked || typeof picked !== "object") return null;
  return clearPieces(canvas.scene, picked);
}
