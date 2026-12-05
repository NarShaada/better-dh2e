// test/terrain-clear.test.mjs — clearing cover, difficult terrain and hazards by kind.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { installSheetStub, primeDialogSubmit } from "./helpers/sheet-stub.mjs";
import { cover, piece, kinds, makeScene } from "./helpers/terrain-fixtures.mjs";

let terrain, seen;
beforeAll(async () => {
  installSheetStub({ faithfulDialogs: true });
  const { DialogV2 } = foundry.applications.api;
  const prompt = DialogV2.prompt;
  DialogV2.prompt = async (config) => { seen = config; return prompt(config); };
  terrain = await import("../scripts/canvas/terrain.mjs");
});
beforeEach(() => {
  seen = null;
  canvas.scene = makeScene([cover(1, 1), piece("difficult", 1, 1), piece("hazard", 2, 2)]);
});

describe("clearPieces", () => {
  it("removes only the kinds asked for, in one delete", async () => {
    expect(await terrain.clearPieces(canvas.scene, { difficult: true, hazard: true })).toBe(2);
    expect(kinds(canvas.scene)).toEqual(["cover"]);
    expect(canvas.scene.deleted).toHaveLength(1);
  });
  it("sends nothing when nothing matches or nothing is asked for", async () => {
    expect(await terrain.clearPieces(canvas.scene, {})).toBe(0);
    expect(await terrain.clearPieces(null, { cover: true })).toBe(0);
    expect(canvas.scene.deleted).toEqual([]);
  });
});

describe("confirmClearPieces", () => {
  it("offers three boxes with only Cover ticked", async () => {
    primeDialogSubmit(null);
    await terrain.confirmClearPieces();
    expect(seen.window.title).toBe("Clear Cover & Terrain");
    expect(seen.content).toMatch(/name="cover"[^>]*checked/);
    expect(seen.content).not.toMatch(/name="difficult"[^>]*checked/);
    expect(seen.content).not.toMatch(/name="hazard"[^>]*checked/);
  });
  it("clears what was ticked", async () => {
    primeDialogSubmit({ cover: true, hazard: true });
    expect(await terrain.confirmClearPieces()).toBe(2);
    expect(kinds(canvas.scene)).toEqual(["difficult"]);
  });
  it("does nothing when dismissed", async () => {
    primeDialogSubmit(null);
    expect(await terrain.confirmClearPieces()).toBeNull();
    expect(kinds(canvas.scene)).toEqual(["cover", "difficult", "hazard"]);
  });
});
