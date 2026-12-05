// test/armour-mod-sync.test.mjs
//
// An armour lists its installed modifications by a name copied when each was installed. The ＋ Add
// button creates the modification under a placeholder name and copies THAT, and nothing refreshed
// the copy when the modification was then renamed — so the armour went on listing
// "New Armour Modification". The modification is the master; these pin the copy following it.
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { installFoundryStub, makeActor, applyDotUpdate } from "./helpers/foundry-stub.mjs";
import { refreshArmourModNames } from "../scripts/helpers/weapon-parts.mjs";

let refreshArmourReferencing, registerWeaponPartHooks;
beforeAll(async () => {
  installFoundryStub();
  ({ refreshArmourReferencing, registerWeaponPartHooks } = await import("../scripts/weapons/parts.mjs"));
});
afterEach(() => {
  game.actors = [];
  game.items.length = 0;
  canvas.tokens.placeables = [];
});

const PLACEHOLDER = "New Armour Modification";
const SOURCE = { uuid: "Item.ceramite", type: "armourMod", name: "Ceramite Plating", system: { usedWith: "Any armour" } };
const tick = () => new Promise((resolve) => setTimeout(resolve));

let n = 0;
/** An armour holding a just-added link to SOURCE, still under the placeholder name. */
function makeArmour({ mods = [{ uuid: SOURCE.uuid, name: PLACEHOLDER }], isOwner = true } = {}) {
  const armour = {
    id: `armour-${++n}`, type: "armour", name: "Carapace", isOwner, system: { mods }, writes: 0,
    update: async (changes) => { armour.writes++; applyDotUpdate(armour, changes); return armour; },
  };
  return armour;
}

describe("refreshArmourModNames", () => {
  it("renames every entry linked to the source and reports the change", () => {
    const system = { mods: [{ uuid: SOURCE.uuid, name: PLACEHOLDER }, { uuid: SOURCE.uuid, name: "Old name" }] };
    const { mods, changed } = refreshArmourModNames(system, SOURCE);
    expect(changed).toBe(true);
    expect(mods).toEqual([{ uuid: SOURCE.uuid, name: "Ceramite Plating" }, { uuid: SOURCE.uuid, name: "Ceramite Plating" }]);
    expect(system.mods[0].name).toBe(PLACEHOLDER);          // the input is not mutated
  });
  it("reports no change when the name already matches", () => {
    const { changed } = refreshArmourModNames({ mods: [{ uuid: SOURCE.uuid, name: "Ceramite Plating" }] }, SOURCE);
    expect(changed).toBe(false);
  });
  it("leaves entries linked elsewhere, and unlinked entries, alone", () => {
    const system = { mods: [{ uuid: "Item.other", name: "Hexagrammic Wards" }, { uuid: "", name: "Loose plating" }] };
    const { mods, changed } = refreshArmourModNames(system, SOURCE);
    expect(changed).toBe(false);
    expect(mods).toEqual(system.mods);
  });
  it("ignores a source that is not an armour modification", () => {
    const { changed } = refreshArmourModNames({ mods: [{ uuid: SOURCE.uuid, name: PLACEHOLDER }] }, { ...SOURCE, type: "weaponMod" });
    expect(changed).toBe(false);
  });
});

describe("refreshing armour when a modification is renamed", () => {
  it("reaches armour on a world actor", async () => {
    const armour = makeArmour();
    game.actors = [makeActor({ items: [armour] })];

    await refreshArmourReferencing(SOURCE);

    expect(armour.system.mods).toEqual([{ uuid: SOURCE.uuid, name: "Ceramite Plating" }]);
  });
  it("reaches armour in the world Items directory", async () => {
    const armour = makeArmour();
    game.items.push(armour);

    await refreshArmourReferencing(SOURCE);

    expect(armour.system.mods[0].name).toBe("Ceramite Plating");
  });
  it("reaches armour on an unlinked token's actor", async () => {
    const armour = makeArmour();
    canvas.tokens.placeables = [{ actor: makeActor({ items: [armour] }) }];

    await refreshArmourReferencing(SOURCE);

    expect(armour.system.mods[0].name).toBe("Ceramite Plating");
  });
  it("writes nothing when the listed name is already right", async () => {
    const armour = makeArmour({ mods: [{ uuid: SOURCE.uuid, name: "Ceramite Plating" }] });
    game.actors = [makeActor({ items: [armour] })];

    await refreshArmourReferencing(SOURCE);

    expect(armour.writes).toBe(0);
  });
  it("skips armour the acting user may not update, and still refreshes the rest", async () => {
    const theirs = makeArmour({ isOwner: false }), mine = makeArmour();
    theirs.update = async () => { throw new Error("User lacks permission to update Item"); };
    canvas.tokens.placeables = [{ actor: makeActor({ items: [theirs] }) }, { actor: makeActor({ items: [mine] }) }];

    await refreshArmourReferencing(SOURCE);

    expect(theirs.system.mods[0].name).toBe(PLACEHOLDER);
    expect(mine.system.mods[0].name).toBe("Ceramite Plating");
  });
});

describe("the part-sync hooks", () => {
  /** Register the hooks against a recording Hooks.on and hand back the updateItem handler. */
  function updateItemHandler() {
    const handlers = {};
    const on = Hooks.on;
    Hooks.on = (name, fn) => { handlers[name] = fn; };
    try { registerWeaponPartHooks(); } finally { Hooks.on = on; }
    return handlers.updateItem;
  }

  it("refresh armour when this user renames an armour modification", async () => {
    const armour = makeArmour();
    game.actors = [makeActor({ items: [armour] })];

    updateItemHandler()(SOURCE, { name: SOURCE.name }, {}, game.user.id);
    await tick();

    expect(armour.system.mods[0].name).toBe("Ceramite Plating");
  });
  it("leave another user's edit to that user's client", async () => {
    const armour = makeArmour();
    game.actors = [makeActor({ items: [armour] })];

    updateItemHandler()(SOURCE, { name: SOURCE.name }, {}, "someone-else");
    await tick();

    expect(armour.system.mods[0].name).toBe(PLACEHOLDER);
  });
});
