// test/skill-roll-bonuses.test.mjs
//
// A situational bonus to a characteristic (power armour's Strength, say) was offered on a direct
// test of that characteristic and nowhere else: rolling a skill WITH that characteristic showed no
// checkbox for it. The skill dialog also lets the player pick the characteristic, so the bonus has
// to follow the pick — offered while its characteristic is selected, and never counted otherwise.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import {
  installFoundryStub, resetCaptures, capturedMessages, makeActor, primeDice, primeDialogForm, makeDialogForm,
} from "./helpers/foundry-stub.mjs";

const NS = "better-dh2e";

let rollSkill, promptTest;
beforeAll(async () => {
  installFoundryStub();
  ({ rollSkill, promptTest } = await import("../scripts/rolls/roll-test.mjs"));
});
beforeEach(() => resetCaptures());

const bonus = (kind, key, amount, situational = true) => ({ kind, key, amount, situational });
const armour = (name, bonuses) => ({ type: "armour", name, system: { equipped: true, stashed: false, bonuses } });
const gear = (name, bonuses) => ({ type: "gear", name, system: { stashed: false, bonuses } });
const climber = (...items) => makeActor({ system: { skills: { athletics: { rank: "known" } } }, items });

/** Roll Athletics with the dialog answered by `answer`. Resolves to the dialog's config and the
 *  reroll record of the card it posted. */
async function rollAthletics(actor, answer) {
  const Dialog = foundry.applications.api.DialogV2;
  const prompt = Dialog.prompt;
  let config = null;
  Dialog.prompt = async (c) => { config = c; return { modifier: "+0", characteristicKey: null, situationalIds: [], ...answer }; };
  primeDice([50]);
  try { await rollSkill(actor, "athletics"); } finally { Dialog.prompt = prompt; }
  return { config, card: capturedMessages().at(-1)?.flags[NS].reroll };
}

describe("a situational characteristic bonus on a skill roll", () => {
  const powerArmour = () => armour("Power Armour", [bonus("characteristic", "strength", 20)]);

  it("is offered as a checkbox", async () => {
    const { config } = await rollAthletics(climber(powerArmour()), {});
    expect(config.content).toContain('name="sit_b0"');
    expect(config.content).toContain("Power Armour +20");
  });
  it("is added when ticked and the skill is rolled with that characteristic", async () => {
    const { card } = await rollAthletics(climber(powerArmour()), { characteristicKey: "strength", situationalIds: ["b0"] });
    expect(card.modifier).toBe(20);
    expect(card.label).toBe("BDH.Skill.Athletics (S) [Power Armour +20]");
    expect(card.characteristic).toBe("strength");
  });
  it("is left out when not ticked", async () => {
    const { card } = await rollAthletics(climber(powerArmour()), { characteristicKey: "strength" });
    expect(card.modifier).toBe(0);
    expect(card.label).toBe("BDH.Skill.Athletics (S)");
  });
  it("is left out when the skill is rolled with another characteristic, even if it was ticked", async () => {
    const { card } = await rollAthletics(climber(powerArmour()), { characteristicKey: "agility", situationalIds: ["b0"] });
    expect(card.modifier).toBe(0);
    expect(card.label).toBe("BDH.Skill.Athletics (Ag)");
  });
  it("follows the characteristic picked in the dialog, not the skill's usual one", async () => {
    const gyro = armour("Gyro-stabiliser", [bonus("characteristic", "agility", 10)]);
    const { card } = await rollAthletics(climber(gyro), { characteristicKey: "agility", situationalIds: ["b0"] });
    expect(card.modifier).toBe(10);
    expect(card.label).toBe("BDH.Skill.Athletics (Ag) [Gyro-stabiliser +10]");
  });
  it("stacks with the skill's own bonuses, which count whatever characteristic is picked", async () => {
    const actor = climber(gear("Climbing Claws", [bonus("skill", "athletics", 10)]), powerArmour());
    const both = await rollAthletics(actor, { characteristicKey: "strength", situationalIds: ["b0", "b1"] });
    expect(both.card.modifier).toBe(30);
    const swapped = await rollAthletics(actor, { characteristicKey: "agility", situationalIds: ["b0", "b1"] });
    expect(swapped.card.modifier).toBe(10);
  });
  it("is not offered, or added twice, when it is always on", async () => {
    const actor = climber(armour("Power Armour", [bonus("characteristic", "strength", 20, false)]));
    const { config, card } = await rollAthletics(actor, { characteristicKey: "strength" });
    expect(config.content).not.toContain("Power Armour");
    expect(card.modifier).toBe(0);
  });
});

describe("the skill dialog's situational checkboxes", () => {
  const CHARS = [
    { key: "strength", label: "BDH.Char.Strength", value: 40, selected: true },
    { key: "agility", label: "BDH.Char.Agility", value: 40, selected: false },
  ];
  const STR = { id: "b0", label: "Power Armour +20", amount: 20, characteristic: "strength" };
  const AG = { id: "b1", label: "Gyro +10", amount: 10, characteristic: "agility" };
  const SKILL = { id: "b2", label: "Climbing Claws +10", amount: 10 };

  /** Open the dialog over a fake form holding one checkbox per offered bonus. */
  async function open(situational, picked = "strength") {
    const form = makeDialogForm({ characteristic: picked, ...Object.fromEntries(situational.map((s) => [`sit_${s.id}`, "on"])) });
    const rows = {};
    for (const s of situational) {
      const box = form.elements[`sit_${s.id}`];
      rows[s.id] = { style: {} };
      box.checked = true;                                   // ticked, so a hidden row can be seen to untick
      box.closest = () => rows[s.id];
    }
    const group = { style: {} };
    form.querySelector = (sel) => (sel === ".bdh-situational" ? group : null);
    primeDialogForm([form]);
    await promptTest({ title: "Athletics", characteristics: CHARS, situational });
    const pick = (key) => { form.elements.characteristic.value = key; form.fire("characteristic", "change"); };
    const shown = (id) => rows[id].style.display !== "none";
    return { form, group, pick, shown, ticked: (id) => form.elements[`sit_${id}`].checked };
  }

  it("shows a characteristic's bonus only while that characteristic is picked", async () => {
    const d = await open([STR, AG, SKILL]);
    expect([d.shown("b0"), d.shown("b1"), d.shown("b2")]).toEqual([true, false, true]);

    d.pick("agility");
    expect([d.shown("b0"), d.shown("b1"), d.shown("b2")]).toEqual([false, true, true]);
  });
  it("unticks a bonus when it is hidden, so it cannot ride along unseen", async () => {
    const d = await open([STR, SKILL]);
    expect(d.ticked("b0")).toBe(true);

    d.pick("agility");
    expect(d.ticked("b0")).toBe(false);
    expect(d.ticked("b2")).toBe(true);

    d.pick("strength");
    expect(d.shown("b0")).toBe(true);
    expect(d.ticked("b0")).toBe(false);
  });
  it("hides the whole Situational group while it has nothing to show", async () => {
    const d = await open([STR]);
    expect(d.group.style.display).not.toBe("none");

    d.pick("agility");
    expect(d.group.style.display).toBe("none");

    d.pick("strength");
    expect(d.group.style.display).not.toBe("none");
  });
});
