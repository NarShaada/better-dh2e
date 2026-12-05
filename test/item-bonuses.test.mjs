import { describe, it, expect } from "vitest";
import {
  gatherActiveBonusEntries, persistentCharacteristicBonuses, applyPersistentBonuses, rollBonusesFor, effectiveStrengthBonus,
  persistentUnnaturalBonuses, applyUnnaturalBonuses, skillRollBonuses, appliedSituational
} from "../scripts/helpers/item-bonuses.mjs";

describe("traits + unnatural bonuses", () => {
  const traitItem = (bonuses) => ({ type: "trait", name: "Machine", system: { bonuses } });
  it("traits are always-active bonus sources", () => {
    const entries = gatherActiveBonusEntries([traitItem([{ kind: "characteristic", key: "strength", amount: 10, situational: false }])]);
    expect(entries).toHaveLength(1);
    expect(entries[0].sourceType).toBe("trait");
    expect(persistentCharacteristicBonuses(entries).strength).toBe(10);   // trait counts as a persistent source
  });
  it("unnatural bonuses raise .unnatural + recompute bonus, and flag boosted", () => {
    const entries = gatherActiveBonusEntries([traitItem([{ kind: "unnatural", key: "strength", amount: 3, situational: false }])]);
    expect(persistentUnnaturalBonuses(entries).strength).toBe(3);
    const chars = { strength: { total: 45, unnatural: 0, bonus: 4 } };
    applyUnnaturalBonuses(chars, entries);
    expect(chars.strength.unnatural).toBe(3);
    expect(chars.strength.bonus).toBe(7);   // tens(45)=4 + unnatural 3
    expect(chars.strength.boosted).toBe(true);
  });
});

const bonus = (o) => ({ kind: "skill", key: "", amount: 0, situational: false, ...o });
const item = (type, system, name = "Src") => ({ type, name, system });

describe("gatherActiveBonusEntries", () => {
  it("includes installed cybernetics, equipped armour, and all gear; excludes inactive", () => {
    const items = [
      item("cybernetic", { installed: true,  bonuses: [bonus({ key: "strength", kind: "characteristic", amount: 5 })] }, "Implant"),
      item("cybernetic", { installed: false, bonuses: [bonus({ key: "agility", kind: "characteristic", amount: 5 })] }),
      item("armour",     { equipped: true,   bonuses: [bonus({ key: "awareness", amount: 10, situational: true })] }, "Helm"),
      item("armour",     { equipped: false,  bonuses: [bonus({ key: "stealth", amount: 10 })] }),
      item("gear",       { bonuses: [bonus({ key: "intimidate", amount: 10 })] }, "Skull"),
      item("weapon",     { bonuses: [bonus({ key: "parry", amount: 10 })] }),
    ];
    const out = gatherActiveBonusEntries(items);
    expect(out.map((e) => e.key)).toEqual(["strength", "awareness", "intimidate"]);
    expect(out[0]).toMatchObject({ sourceType: "cybernetic", sourceName: "Implant", situational: false });
    expect("persistent" in out[0]).toBe(false);
  });
  it("coerces gear entries to situational", () => {
    const out = gatherActiveBonusEntries([
      item("gear", { bonuses: [bonus({ key: "fellowship", kind: "characteristic", amount: 5, situational: false })] }, "Trophy"),
    ]);
    expect(out[0]).toMatchObject({ situational: true });
  });
  it("handles missing/empty input", () => {
    expect(gatherActiveBonusEntries(undefined)).toEqual([]);
    expect(gatherActiveBonusEntries([item("gear", {})])).toEqual([]);
  });
  it("excludes stashed gear and stashed armour", () => {
    const items = [
      item("gear",   { stashed: true,  bonuses: [bonus({ key: "intimidate", amount: 10 })] }, "Stashed skull"),
      item("gear",   { stashed: false, bonuses: [bonus({ key: "charm", amount: 10 })] }, "Carried charm"),
      item("armour", { equipped: true, stashed: true, bonuses: [bonus({ key: "awareness", amount: 10 })] }),
    ];
    // The armour row is inconsistent on purpose: prepareDerivedData would have cleared `equipped`,
    // but this helper is pure and its callers' data does not always pass through the model.
    expect(gatherActiveBonusEntries(items).map((e) => e.key)).toEqual(["charm"]);
  });
});

describe("persistentCharacteristicBonuses", () => {
  it("sums UNCHECKED characteristic bonuses from cybernetic/armour sources, stacking", () => {
    const entries = [
      { kind: "characteristic", key: "strength", amount: 5, situational: false, sourceType: "cybernetic" },
      { kind: "characteristic", key: "strength", amount: 3, situational: false, sourceType: "armour" },
      { kind: "characteristic", key: "agility", amount: 10, situational: true, sourceType: "cybernetic" },   // situational → excluded
      { kind: "skill", key: "athletics", amount: 10, situational: false, sourceType: "cybernetic" },          // skill → excluded
      { kind: "characteristic", key: "fellowship", amount: 5, situational: false, sourceType: "gear" },        // gear source → excluded
    ];
    expect(persistentCharacteristicBonuses(entries)).toEqual({ strength: 8 });
  });
});

describe("applyPersistentBonuses", () => {
  const mk = (total, unnatural = 0) => ({ total, bonus: Math.floor(total / 10) + unnatural, unnatural });
  it("raises total, recomputes bonus, flags boosted on a positive increase", () => {
    const chars = { strength: mk(38) };
    applyPersistentBonuses(chars, [{ kind: "characteristic", key: "strength", amount: 5, situational: false, sourceType: "cybernetic" }]);
    expect(chars.strength.total).toBe(43);
    expect(chars.strength.bonus).toBe(4);
    expect(chars.strength.boosted).toBe(true);
  });
  it("preserves unnatural and ignores situational/skill entries", () => {
    const chars = { toughness: mk(40, 2) };
    applyPersistentBonuses(chars, [{ kind: "characteristic", key: "toughness", amount: 10, situational: false, sourceType: "armour" }]);
    expect(chars.toughness.bonus).toBe(7); // floor(50/10)=5 + 2
  });
});

describe("rollBonusesFor", () => {
  const entries = [
    { kind: "skill", key: "awareness", amount: 10, situational: false, sourceName: "Auspex" },     // unchecked skill → auto
    { kind: "skill", key: "awareness", amount: 5, situational: true, sourceName: "Bionic Eye" },    // checked skill → situational
    { kind: "characteristic", key: "strength", amount: 5, situational: false, sourceName: "Arm" },  // unchecked char → persistent (excluded from rolls)
    { kind: "characteristic", key: "strength", amount: 10, situational: true, sourceName: "Arm2" }, // checked char → situational
  ];
  it("auto = unchecked SKILLS only; situational = checked of either kind", () => {
    expect(rollBonusesFor(entries, "skill", "awareness")).toEqual({ auto: 10, situational: [{ id: "b1", label: "Bionic Eye +5", amount: 5 }] });
  });
  it("an unchecked characteristic is persistent — neither auto nor situational", () => {
    const r = rollBonusesFor(entries, "characteristic", "strength");
    expect(r.auto).toBe(0);
    expect(r.situational).toEqual([{ id: "b3", label: "Arm2 +10", amount: 10 }]);
  });
  it("empty for non-matching target", () => {
    expect(rollBonusesFor(entries, "skill", "dodge")).toEqual({ auto: 0, situational: [] });
  });
});

describe("effectiveStrengthBonus", () => {
  it("recomputes SB with a Strength-point delta", () => {
    expect(effectiveStrengthBonus(40, 0, 0)).toBe(4);    // == base bonus
    expect(effectiveStrengthBonus(40, 0, 10)).toBe(5);   // +10 → +1 SB
    expect(effectiveStrengthBonus(35, 0, 5)).toBe(4);    // crosses 40
    expect(effectiveStrengthBonus(34, 0, 5)).toBe(3);    // 39, no cross
    expect(effectiveStrengthBonus(40, 2, 10)).toBe(7);   // +unnatural
    expect(effectiveStrengthBonus(40, 0, -10)).toBe(3);  // negative delta lowers SB
  });
});

// A skill is rolled with a characteristic, and the roll dialog lets the player pick which. A
// situational bonus to that characteristic belongs on the roll as much as it does on a direct
// characteristic test; it was offered on the direct test only.
describe("skillRollBonuses", () => {
  const entries = [
    { kind: "skill", key: "athletics", amount: 10, situational: false, sourceName: "Grapnel" },            // b0 — auto
    { kind: "skill", key: "athletics", amount: 5, situational: true, sourceName: "Climbing Claws" },       // b1
    { kind: "characteristic", key: "strength", amount: 20, situational: true, sourceName: "Power Armour" }, // b2
    { kind: "characteristic", key: "agility", amount: 10, situational: true, sourceName: "Gyro" },          // b3
    { kind: "characteristic", key: "strength", amount: 5, situational: false, sourceName: "Bionic Arm" },   // persistent — already in the total
    { kind: "skill", key: "dodge", amount: 10, situational: true, sourceName: "Cloak" },                    // another skill
  ];
  const CHARS = ["strength", "agility", "toughness"];

  it("offers the skill's own bonuses, then each characteristic's situational ones tagged with it", () => {
    expect(skillRollBonuses(entries, "athletics", CHARS)).toEqual({
      auto: 10,
      situational: [
        { id: "b1", label: "Climbing Claws +5", amount: 5 },
        { id: "b2", label: "Power Armour +20", amount: 20, characteristic: "strength" },
        { id: "b3", label: "Gyro +10", amount: 10, characteristic: "agility" },
      ],
    });
  });
  it("never adds an always-on characteristic bonus, which the characteristic total already holds", () => {
    const { auto, situational } = skillRollBonuses(entries, "athletics", CHARS);
    expect(auto).toBe(10);
    expect(situational.map((s) => s.label)).not.toContain("Bionic Arm +5");
  });
});

describe("appliedSituational", () => {
  const offered = [
    { id: "b1", label: "Climbing Claws +5", amount: 5 },
    { id: "b2", label: "Power Armour +20", amount: 20, characteristic: "strength" },
    { id: "b3", label: "Gyro +10", amount: 10, characteristic: "agility" },
  ];
  it("counts a ticked characteristic bonus only on a roll using that characteristic", () => {
    expect(appliedSituational(offered, ["b1", "b2", "b3"], "strength").map((s) => s.id)).toEqual(["b1", "b2"]);
    expect(appliedSituational(offered, ["b1", "b2", "b3"], "agility").map((s) => s.id)).toEqual(["b1", "b3"]);
    expect(appliedSituational(offered, ["b1", "b2", "b3"], "fellowship").map((s) => s.id)).toEqual(["b1"]);
  });
  it("counts nothing that was not ticked", () => {
    expect(appliedSituational(offered, [], "strength")).toEqual([]);
    expect(appliedSituational(offered, ["b3"], "strength")).toEqual([]);
  });
});
