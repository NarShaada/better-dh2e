// scripts/rolls/attack.mjs
// Full to-hit flow: dialog → 1d100 → DoS/hits/locations/jam → attack chat card.
import { evaluateTest, parseModifier } from "./test-logic.mjs";
import { performTest, promptTest } from "./roll-test.mjs";
import { hitLocation, computeHits, locationSequence, checkJam, soak, applyWounds, reverseD100, penetrationWithBonus } from "../helpers/attack-math.mjs";
import { computeArmour, corrodeArmour } from "../helpers/combat-data.mjs";
import { BDH } from "../config.mjs";
import { qualityToHitMod, weaponDamageFormula, accurateBonusDice, parryModifier, hasShocking, concussiveValue, fellingValue, felledToughnessBonus, hasGraviton, hasFlame, hasForce, hallucinogenicValue, hasFlexible, hasUnwieldy, hasUnbalanced, hasInaccurate, effectivePenetration, hasOverheats, primitiveValue, provenValue, devastatingValue, transformDamageDie, hasMaximal, hasTwinLinked, twinLinkedExtraHits, hasCorrosive, scatterToHit, scatterDamage, hasStorm, snareValue, vengefulValue, toxicValue, hasRadPhage, cripplingValue, taintedBonus } from "../helpers/quality-modules.mjs";
import { effectiveWeapon } from "../helpers/weapon-effects.mjs";
import { homebrewQualitiesEnabled } from "../helpers/homebrew.mjs";
import { gatherActiveBonusEntries, rollBonusesFor, effectiveStrengthBonus } from "../helpers/item-bonuses.mjs";
import { effectiveJamFloor, meleeCraftToHit, meleeCraftDamageBonus } from "../helpers/craftsmanship-data.mjs";
import { weaponClassFlags } from "../helpers/weapon-data.mjs";
import { resolveFocusTarget } from "../helpers/psychic-manifest.mjs";
import { forceFieldResult } from "../helpers/force-field-data.mjs";
import { coverApFromInput, coverDegradationPlan } from "../helpers/cover.mjs";
import { facingFromDelta, armourSideFromAttack } from "../helpers/facing.mjs";
import { woundsShown, reverseWoundsEnabled } from "../helpers/wounds-display.mjs";
import { vehicleHitLocation, VEHICLE_LOCATION_LABELS, applyIntegrity } from "../helpers/vehicle-data.mjs";
import { coverPieceAdjacentTo, coverFlag, applyCoverDegradation } from "../canvas/cover.mjs";
import { coverPrefill, coverContextLabel } from "../helpers/cover-templates.mjs";
import { rangeBand, battlemapEnabled } from "../helpers/battlemap-data.mjs";
import { sizeToHitModifier, unnaturalDoSBonus, governingCharacteristic, skillTotal, corruptionBonus } from "../helpers/derived.mjs";
import { targetAttackModifiers, selfAttackModifiers, evadeConditionModifier, doubleDamageDice } from "../helpers/condition-data.mjs";
import { applyProne, addFatigue, applyToxic, applyCrippled } from "./conditions.mjs";
import { safeRoll } from "./dice.mjs";
import { rollResistTest } from "./resist-effects.mjs";
import { scatterOffset } from "../helpers/scatter.mjs";
import { createBlastRegion, tokensInRegion, deleteRegionByUuid, placeConeRegion, placeBlastRegion } from "../canvas/region.mjs";
import { hordeMagnitudeLoss, hordeMagnitudeLossTotal, hordeExtraHits, hordeDamageBonusDice, hordeSprayHits } from "../helpers/horde-data.mjs";

const NS = "better-dh2e";
const { DialogV2 } = foundry.applications.api;
const { renderTemplate } = foundry.applications.handlebars;

/** Resolve a message's weapon from the acting actor's items, falling back to its stored UUID when the
 *  actor doesn't own it — vehicle-mounted weapons are fired by a seat's occupant (a different actor).
 *  Normal attacks hit `items.get` first, so their behaviour is unchanged. */
async function resolveWeapon(actor, f) {
  return actor?.items.get(f?.weaponId) ?? (f?.weaponUuid ? await fromUuid(f.weaponUuid) : null);
}

/** Comma-joined "Label (value)" for the weapon qualities whose config noteOn matches `on` (red card note). */
function qualityNotes(qualities, on, { maximal = false } = {}) {
  const items = (qualities ?? [])
    .filter((q) => CONFIG.BDH.qualities[q.key]?.noteOn === on)
    .map((q) => {
      let v = q.value;
      if (maximal && q.key === "blast" && v) v = String(Number(v) + 2);   // Maximal: +2 Blast
      return `${CONFIG.BDH.qualities[q.key].label}${v ? ` (${v})` : ""}`;
    });
  if (maximal && on === "attack") {
    items.unshift("Maximal");
    if (!qualities?.some((q) => q.key === "recharge")) items.push("Recharge");   // Maximal grants Recharge
  }
  return items.join(", ");
}

const CARD = "systems/better-dh2e/templates/chat/attack-card.hbs";

/** Bind attack/damage card buttons (called from the renderChatMessageHTML hook). */
export function bindCardButtons(message, html) {
  const flags = message.flags?.[NS];
  if (!flags) return;
  // Apply Damage and the condition-applying resist tests (Shocking/Concussive) write to the target —
  // usable only by an owner of the target (GM owns everything). Hide them for everyone else so a
  // non-owner click can't half-apply and throw on the permission-gated write.
  if (flags.kind === "spray") {
    // Spray Apply writes to MANY actors — GM-only gate. AgTest buttons are open to all.
    if (!game.user.isGM) {
      html.querySelectorAll('[data-bdh="sprayApply"]').forEach((b) => b.remove());
    }
  } else if (flags.blast) {
    // Blast Apply writes to MANY actors — GM-only gate (GM owns everything).
    if (!game.user.isGM) {
      html.querySelectorAll('[data-bdh="applyDamage"]').forEach((b) => b.remove());
    }
  } else if (flags.kind === "sprayResult") {
    // Spray quality resist tests — no single target; the GM resolves each per selected hit token.
    if (!game.user.isGM) {
      html.querySelectorAll('[data-bdh="shockTest"],[data-bdh="concussiveTest"],[data-bdh="flameTest"],[data-bdh="hallucinogenicTest"],[data-bdh="snareTest"]').forEach((b) => b.remove());
    }
  } else if (flags.kind === "suppressWP") {
    // suppressPin writes conditions (Pinned) to targets — GM-only. suppressWP (roll) is open to all.
    if (!game.user.isGM) {
      html.querySelectorAll('[data-bdh="suppressPin"]').forEach((b) => b.remove());
    }
  } else if (flags.kind === "suppressHit") {
    // suppressApply writes damage to targets — GM-only. suppressEvade (roll) is open to all.
    if (!game.user.isGM) {
      html.querySelectorAll('[data-bdh="suppressApply"]').forEach((b) => b.remove());
    }
  } else {
    const target = flags.targetUuid ? fromUuidSync(flags.targetUuid) : null;
    // Buttons that exist FOR one particular actor — Apply Damage (the damage was rolled against
    // it) and the On Fire / Toxic-resist cards' own buttons (the card was posted for it). Only an
    // owner of that actor may press them, and with no such actor (never bound, or deleted since)
    // nobody may: they must not fall through to whichever token happens to be selected.
    if (!target?.isOwner) {
      html.querySelectorAll('[data-bdh="applyDamage"],[data-bdh="toxicResist"],[data-bdh="onFireApply"],[data-bdh="terrainTest"]')
        .forEach((b) => b.remove());
    }
    // The quality chips whose failure WRITES to the defender (a condition, Fatigue, characteristic
    // damage). With a bound target they are for its owners only — Flame and Snare included, which
    // used to be left out: a non-owner could post the target's Agility test and then have the On
    // Fire / Helpless write refused. With NO bound target (an untargeted attack, or a target that
    // is gone) they stay for everyone: the handler resolves the defender from the clicking user's
    // selected token or assigned character, and resolveWritableDefender refuses one that user does
    // not own. (Reading "no target" as "not an owner" used to strip these for the GM too.)
    if (target && !target.isOwner) {
      html.querySelectorAll('[data-bdh="shockTest"],[data-bdh="concussiveTest"],[data-bdh="flameTest"],[data-bdh="snareTest"],[data-bdh="radPhageTest"]')
        .forEach((b) => b.remove());
    }
  }
  html.querySelectorAll("[data-bdh]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (btn.dataset.bdh === "rollDamage") await rollDamage(message);
      else if (btn.dataset.bdh === "rollDamageForce") await rollDamageWithForce(message);
      else if (btn.dataset.bdh === "evade") await rollEvade(message);
      else if (btn.dataset.bdh === "applyDamage") await applyDamage(message);
      else if (btn.dataset.bdh === "shockTest") await rollShockTest(message);
      else if (btn.dataset.bdh === "concussiveTest") await rollConcussiveTest(message);
      else if (btn.dataset.bdh === "flameTest") await rollFlameTest(message);
      else if (btn.dataset.bdh === "terrainTest") await rollTerrainTest(message);
      else if (btn.dataset.bdh === "hallucinogenicTest") await rollHallucinogenicTest(message);
      else if (btn.dataset.bdh === "snareTest") await rollSnareTest(message);
      else if (btn.dataset.bdh === "toxicTest") await rollToxicTest(message);
      else if (btn.dataset.bdh === "overheatDrop") await rollOverheatDrop(message);
      else if (btn.dataset.bdh === "overheatDamage") await rollOverheatDamage(message);
      else if (btn.dataset.bdh === "castResist") await rollCastResist(message);
      else if (btn.dataset.bdh === "toxicResist") await rollToxicResist(message);
      else if (btn.dataset.bdh === "radPhageTest") await rollRadPhageTest(message);
      else if (btn.dataset.bdh === "onFireApply") await applyOnFireDamage(message);
      else if (btn.dataset.bdh === "onFireWP") await rollOnFireWP(message);
      else if (btn.dataset.bdh === "sprayAgTest") await rollSprayAgTest(message, btn.dataset.uuid);
      else if (btn.dataset.bdh === "sprayApply") await applySpray(message, html);
      else if (btn.dataset.bdh === "suppressWP") await rollSuppressWP(message, btn.dataset.uuid);
      else if (btn.dataset.bdh === "suppressPin") await applySuppressPinned(message, html);
      else if (btn.dataset.bdh === "suppressEvade") await rollSuppressEvade(message, btn.dataset.uuid);
      else if (btn.dataset.bdh === "suppressApply") await applySuppressDamage(message, btn.dataset.uuid);
    });
  });
}

/** Render a Roll as a transparent breakdown, e.g. "[4]+3+[5]+[2]" (dice in brackets, flats plain).
 *  Tearing-dropped dice show as "[a|b]" with the kept one bold; the DoS-substituted die (if any) reads "[v(N DoS)]". */
function formatRoll(roll, subResult = null, dos = 0, transform = (v) => v) {
  const ann = (r) => {
    if (r === subResult) return `${r.result}(${dos} DoS)`;
    const v = transform(r.result);
    return v === r.result ? `${v}` : `${r.result}→${v}`;   // e.g. 9→7
  };
  return roll.terms.map((t) => {
    if (Array.isArray(t.results)) {
      if (t.results.some((r) => !r.active)) {
        return `[${t.results.map((r) => (r.active ? `<b>${ann(r)}</b>` : `${ann(r)}`)).join("|")}]`;
      }
      return t.results.filter((r) => r.active).map((r) => `[${ann(r)}]`).join("+");
    }
    if (t.operator) return t.operator;
    if (t.number !== undefined && t.number !== null) return String(t.number);
    return "";
  }).join("");
}

// --- Follow-up step handlers ---
async function resolveDefender(f) {
  return (f.targetUuid ? await fromUuid(f.targetUuid) : null) ?? canvas.tokens?.controlled?.[0]?.actor ?? game.user.character;
}
/** The defender for a chip whose failure WRITES to it (a condition, Fatigue, wounds, characteristic
 *  damage): resolved as resolveDefender does, then required to be owned by the clicking user.
 *  bindCardButtons already hides these chips from non-owners of a BOUND target; this is the check
 *  for the untargeted case, where the defender is only known at click time, and it runs before
 *  anything is rolled so a refused click posts no half-finished test. Returns null (after a
 *  warning) when there is no defender or it is not this user's to change. */
async function resolveWritableDefender(f, selectPrompt) {
  const defender = await resolveDefender(f);
  if (!defender) { ui.notifications.warn(selectPrompt); return null; }
  if (!defender.isOwner) {
    ui.notifications.warn(`You don't own ${defender.name} — its owner or the GM rolls this.`);
    return null;
  }
  return defender;
}
/** Vehicles can't make characteristic resist tests — they auto-pass. Post a note and stop. */
async function autoPassIfVehicle(defender, label) {
  if (defender?.type !== "vehicle") return false;
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: defender }),
    content: `<div class="bdh-card"><header class="bdh-card-head">${defender.name} — ${label}: Target is a Vehicle</header></div>`
  });
  return true;
}
async function rollShockTest(message) {
  const defender = await resolveWritableDefender(message.flags[NS], "Select a token to test Toughness.");
  if (!defender) return;
  if (await autoPassIfVehicle(defender, "Shocking")) return;
  const label = "Toughness (Shocking)";
  const choice = await promptTest({ title: label });
  if (!choice) return null;
  // Failed → Stunned for half the degrees of failure (rounded up) + 1 Fatigue; see resist-effects.mjs.
  return rollResistTest(defender, { label, base: defender.system.characteristics.toughness.total, modifier: choice.modifier, characteristic: "toughness" }, "shocking");
}
async function rollCastResist(message) {
  const f = message.flags[NS];
  if (!f?.opposed) return;
  const defender = await resolveDefender(f);
  if (!defender) { ui.notifications.warn("Select a token to resist the power."); return; }
  const tgt = resolveFocusTarget(defender.system, f.opposedBy);
  const oppLabel = game.i18n.localize(
    CONFIG.BDH.characteristics[f.opposedBy]?.label ?? CONFIG.BDH.skills[f.opposedBy]?.label ?? f.opposedBy
  );
  const label = `${oppLabel} (Resist ${f.powerName} — caster ${f.casterDoS ?? 0} DoS)`;
  const choice = await promptTest({ title: label });
  if (!choice) return null;
  return performTest(defender, { label, base: tgt.total, modifier: choice.modifier, characteristic: governingCharacteristic(f.opposedBy) });
}
async function rollConcussiveTest(message) {
  const f = message.flags[NS];
  const defender = await resolveWritableDefender(f, "Select a token to test Toughness.");
  if (!defender) return;
  if (await autoPassIfVehicle(defender, "Concussive")) return;
  const x = concussiveValue(f.qualities);
  const label = `Toughness (Concussive ${x})`;
  const choice = await promptTest({ title: label, defaultModifier: `${-10 * x}` });   // penalty pre-filled, GM can adjust
  if (!choice) return null;
  // Failed → Stunned for the degrees of failure.
  return rollResistTest(defender, { label, base: defender.system.characteristics.toughness.total, modifier: choice.modifier, characteristic: "toughness" }, "concussive");
}
async function rollFlameTest(message) {
  const defender = await resolveWritableDefender(message.flags[NS], "Select a token to test Agility.");
  if (!defender) return;
  if (await autoPassIfVehicle(defender, "Flame")) return;
  const label = "Agility (Flame)";
  const choice = await promptTest({ title: label });
  if (!choice) return null;
  // Failed → On Fire.
  return rollResistTest(defender, { label, base: defender.system.characteristics.agility.total, modifier: choice.modifier, characteristic: "agility" }, "flame");
}
async function rollTerrainTest(message) {
  const defender = await resolveWritableDefender(message.flags[NS], "Select a token to test Agility.");
  if (!defender) return;
  const label = "Agility (Difficult Terrain)";
  const choice = await promptTest({ title: label, defaultModifier: "+0" });
  if (!choice) return null;
  // Failed → Prone.
  return rollResistTest(defender, { label, base: defender.system.characteristics.agility.total, modifier: choice.modifier, characteristic: "agility" }, "prone",
    message.flags[NS].secret ? { secret: true } : {});
}
async function rollHallucinogenicTest(message) {
  const f = message.flags[NS];
  const defender = await resolveDefender(f);
  if (!defender) { ui.notifications.warn("Select a token to test Toughness."); return; }
  if (await autoPassIfVehicle(defender, "Hallucinogenic")) return;
  const x = hallucinogenicValue(f.qualities);
  const label = `Toughness (Hallucinogenic ${x})`;
  const choice = await promptTest({ title: label, defaultModifier: `${-10 * x}` });
  if (!choice) return null;
  return performTest(defender, { label, base: defender.system.characteristics.toughness.total, modifier: choice.modifier, characteristic: "toughness" });
}
async function rollSnareTest(message) {
  const f = message.flags[NS];
  const defender = await resolveWritableDefender(f, "Select a token to test Agility.");
  if (!defender) return;
  if (await autoPassIfVehicle(defender, "Snare")) return;
  const x = snareValue(f.qualities);
  const label = `Agility (Snare ${x})`;
  const choice = await promptTest({ title: label, defaultModifier: `${-10 * x}` });
  if (!choice) return null;
  // Failed → Helpless.
  return rollResistTest(defender, { label, base: defender.system.characteristics.agility.total, modifier: choice.modifier, characteristic: "agility" }, "snare");
}
async function rollToxicTest(message) {
  const f = message.flags[NS];
  const defender = await resolveDefender(f);
  if (!defender) { ui.notifications.warn("Select a token to test Toughness."); return; }
  const x = toxicValue(f.qualities);
  const label = `Toughness (Toxic ${x})`;
  const choice = await promptTest({ title: label, defaultModifier: `${-10 * x}` });
  if (!choice) return null;
  return performTest(defender, { label, base: defender.system.characteristics.toughness.total, modifier: choice.modifier, characteristic: "toughness" });
}
async function rollToxicResist(message) {
  const f = message.flags[NS];
  const defender = await resolveWritableDefender(f, "Select a token to test Toughness.");
  if (!defender) return;
  const x = f.potency ?? 1;
  const label = `Toughness (Toxic Resist ${x})`;
  const choice = await promptTest({ title: label, defaultModifier: `${-10 * x}` });
  if (!choice) return null;
  // Failed → 1d10 of the stored damage type, unsoaked (toxicDamage in resist-effects.mjs).
  return rollResistTest(defender, { label, base: defender.system.characteristics.toughness.total, modifier: choice.modifier, characteristic: "toughness" },
    "toxicResist", { damageType: f.damageType ?? "" });
}
async function rollRadPhageTest(message) {
  const f = message.flags[NS];
  const defender = await resolveWritableDefender(f, "Select a token to test Toughness.");
  if (!defender) return;
  const label = "Toughness (Rad-Phage)";
  const choice = await promptTest({ title: label, defaultModifier: "+0" });
  if (!choice) return null;
  // Failed → 2d10 raw Toughness characteristic damage (radPhageDamage in resist-effects.mjs).
  return rollResistTest(defender, { label, base: defender.system.characteristics.toughness.total, modifier: choice.modifier, characteristic: "toughness" }, "radPhage");
}
async function rollSprayAgTest(message, uuid) {
  const target = uuid ? await fromUuid(uuid) : null;
  if (!target) { ui.notifications.warn("Token not found for the Agility test."); return; }
  const label = `Agility (Spray — ${target.name})`;
  const choice = await promptTest({ title: label, defaultModifier: "+0" });
  if (!choice) return null;
  return performTest(target, { label, base: target.system.characteristics.agility.total, modifier: choice.modifier, characteristic: "agility" });
}
async function applySpray(message, html) {
  const f = message.flags[NS];
  const attacker = await fromUuid(f.actorUuid);
  const weapon = await resolveWeapon(attacker, f);
  if (!weapon) { ui.notifications.warn("Weapon not found."); return; }
  const eff = effectiveWeapon(weapon.system);
  const checked = [...html.querySelectorAll(".bdh-spray-hit:checked")].map((c) => c.dataset.uuid);
  const qualities = eff.qualities;
  // Tainted adds the wielder's Corruption bonus to the weapon's damage on every path, spray included
  // (Enemies Beyond p. 40) — unlike Strength/craftsmanship/Force, which really are melee-only.
  const taintedDmg = taintedBonus(qualities, corruptionBonus(attacker?.system?.corruption));
  const sprayBase = taintedDmg ? `${eff.damage} + ${taintedDmg}` : eff.damage;
  const roll = await safeRoll(weaponDamageFormula(qualities, sprayBase), "weapon damage");
  if (!roll) return;
  // Penetration like the ranged path (no DoS for spray):
  const penBase = Number((await safeRoll(String(eff.penetration || "0"), "penetration"))?.total) || 0;
  const penetration = effectivePenetration(penBase, { qualities, dos: 0, success: true, closeRange: false });
  // Primitive/Proven clamp each die (same as the normal damage path — weaponDamageFormula only does Tearing).
  const primitiveX = primitiveValue(qualities), provenX = provenValue(qualities);
  const transform = (v) => transformDamageDie(v, { primitiveX, provenX });
  let dieDelta = 0;
  for (const d of roll.dice) for (const r of d.results) if (r.active) dieDelta += transform(r.result) - r.result;
  const damageTotal = roll.total + dieDelta;
  // Jam: Spray has its own rule (p.149) — a natural 9 on ANY active d10 damage die, before
  // modifiers. Reliable overrides it outright — p.148 exempts Reliable Spray weapons, and anything
  // that makes no hit roll, from jamming at all. effectiveJamFloor already folds craftsmanship into
  // reliability (Good promotes to Reliable, Best never jams, Poor cancels Reliable), so >= 100
  // is exactly "counts as Reliable here".
  const neverJams = effectiveJamFloor(qualities, weapon.system.craftsmanship) >= 100;
  const jammed = !neverJams
    && roll.dice.some((d) => d.faces === 10 && d.results.some((r) => r.active && r.result === 9));
  // A horde caught in the spray takes many separate hits, each its own roll (like a burst); non-hordes take the one shared roll.
  const sprayRolls = [];
  const rollSprayHit = async () => {
    const r = await safeRoll(weaponDamageFormula(qualities, sprayBase), "weapon damage");
    if (!r) return null;
    let delta = 0;
    for (const d of r.dice) for (const res of d.results) if (res.active) delta += transform(res.result) - res.result;
    sprayRolls.push(r);
    return r.total + delta;
  };
  const lines = [];
  for (const uuid of checked) {
    const actor = await fromUuid(uuid);
    if (!actor) continue;
    if (actor.type === "horde") {
      const d5 = (await safeRoll("1d5", "spray hits"))?.total ?? 1;
      const nHits = hordeSprayHits(weapon.system.range, d5) + hordeExtraHits(f.damageType, qualities);
      const effs = [];
      for (let i = 0; i < nHits; i++) {
        const total = await rollSprayHit();
        if (total == null) continue;
        effs.push(await applyHitToToken(actor, { damageTotal: total, penetration, damageType: f.damageType, qualities, location: "body" }));
      }
      const devX = homebrewQualitiesEnabled() ? devastatingValue(qualities) : 0;
      const loss = hordeMagnitudeLossTotal(effs, devX);
      const mag = Math.max(0, (actor.system.magnitude ?? 0) - loss);
      if (loss) await actor.update({ "system.magnitude": mag });
      lines.push(`${actor.name}: ${effs.join(" / ") || 0} dmg across ${effs.length} hits (Magnitude −${loss}${devX ? `, incl. Devastating ${devX}/hit` : ""})`);
      continue;
    }
    if (actor.type === "vehicle") { lines.push(await aoeVehicleLine(actor, damageTotal, penetration, aoeVehicleSide(attacker, actor))); continue; }
    const dealt = await applyHitToToken(actor, {
      damageTotal, penetration, damageType: f.damageType, qualities, location: "body",
    });
    lines.push(`${actor.name}: ${dealt} dmg (Body)`);
  }
  await deleteRegionByUuid(f.regionUuid);
  // Quality effects — select a hit token, then test (GM resolves each, like the normal resist buttons).
  const resist = [
    hasShocking(qualities) ? `<button type="button" class="bdh-qchip" data-bdh="shockTest"><span class="ic">&#9889;</span><b>Shocking</b> Toughness test or Stunned</button>` : "",
    concussiveValue(qualities) ? `<button type="button" class="bdh-qchip" data-bdh="concussiveTest"><span class="ic">&#9889;</span><b>Concussive (${concussiveValue(qualities)})</b> Toughness test or Stunned</button>` : "",
    hasFlame(qualities) ? `<button type="button" class="bdh-qchip" data-bdh="flameTest"><span class="ic">&#128293;</span><b>Flame</b> Agility test or set on fire</button>` : "",
    hallucinogenicValue(qualities) ? `<button type="button" class="bdh-qchip" data-bdh="hallucinogenicTest"><span class="ic">&#9763;</span><b>Hallucinogenic (${hallucinogenicValue(qualities)})</b> Toughness test</button>` : "",
    snareValue(qualities) ? `<button type="button" class="bdh-qchip" data-bdh="snareTest"><span class="ic">&#128376;</span><b>Snare (${snareValue(qualities)})</b> Agility test or Immobilised</button>` : "",
  ].filter(Boolean).join("");
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker(), rolls: [roll, ...sprayRolls],
    content: `<div class="bdh-card"><div class="bdh-card-head"><span class="t">${weapon.name} <span class="arrow">&mdash;</span> Spray damage</span><span class="sub">${damageTotal}</span></div>`
      + `<div class="bdh-card-line">${lines.join("<br>") || "No one hit."}</div>`
      + (jammed ? `<div class="bdh-card-line fail">&#9888; Jammed! (natural 9)</div>` : "")
      + (resist ? `<div class="bdh-card-line bdh-qnote">Select a hit token, then test:</div><div class="bdh-qchip-row">${resist}</div>` : "") + `</div>`,
    flags: { [NS]: { kind: "sprayResult", qualities, damageType: f.damageType } },
  });
}
async function applyOnFireDamage(message) {
  const f = message.flags[NS];
  const target = await resolveWritableDefender(f, "Select a token to apply fire damage.");
  if (!target) return;
  const tb = target.system.characteristics.toughness.bonus ?? 0;
  const dealt = Math.max(0, (f.damage ?? 0) - tb);   // ignore armour, toughness soaks
  let statusLine = "";
  if (target.type === "horde") {   // a horde has no wounds — apply the Magnitude rule instead
    const loss = hordeMagnitudeLoss(dealt);
    const mag = Math.max(0, (target.system.magnitude ?? 0) - loss);
    if (loss) await target.update({ "system.magnitude": mag });
    statusLine = `<div class="bdh-card-line">Magnitude: ${mag} (−${loss})</div>`;
  } else {
    const w = target.system.wounds;
    const res = applyWounds(w.value, w.max, dealt);
    await target.update({ "system.wounds.value": res.wounds, "system.wounds.critical": (w.critical ?? 0) + res.critical });
  }
  await addFatigue(target, 1);
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: target }),
    content: `<div class="bdh-card"><header class="bdh-card-head">${target.name} takes ${dealt} Energy damage (Body) and 1 Fatigue from fire</header>`
      + `<div class="bdh-card-line">1d10: ${f.damage} − Toughness ${tb} = ${dealt} (armour ignored)</div>${statusLine}</div>` });
}
async function rollOnFireWP(message) {
  const f = message.flags[NS];
  const target = await resolveDefender(f);
  if (!target) { ui.notifications.warn("Select a token for the Willpower test."); return; }
  const label = "Willpower (On Fire)";
  const choice = await promptTest({ title: label, defaultModifier: "0" });
  if (!choice) return null;
  return performTest(target, { label, base: target.system.characteristics.willpower.total, modifier: choice.modifier, characteristic: "willpower" });
}
const DAMAGE_CARD = "systems/better-dh2e/templates/chat/damage-card.hbs";

/** Force channel: one opposed WP+0 test (attacker vs victim, both in one dialog + card; the GM may type
 *  an arbitrary victim WP when there's no target), then roll damage with +1d10 per net DoS on the first hit. */
async function rollDamageWithForce(message) {
  const f = message.flags[NS];
  const attacker = await fromUuid(f.actorUuid);
  if (!attacker) return;
  const weapon = await resolveWeapon(attacker, f);
  const atkWP = attacker.system?.characteristics?.willpower ?? {};
  const defender = f.targetUuid ? await fromUuid(f.targetUuid) : null;
  const defWP = defender?.system?.characteristics?.willpower;
  const choice = await DialogV2.prompt({
    window: { title: `${weapon?.name ?? "Weapon"} — Force channel (opposed WP)` },
    content:
      `<div class="form-group"><label>Attacker WP</label><span class="bdh-ro">${atkWP.total ?? 0}</span></div>`
      + `<div class="form-group"><label>Attacker modifier</label><input type="text" name="atkMod" value="+0"/></div>`
      + `<div class="form-group"><label>Victim WP</label><input type="text" name="defWP" value="${defWP?.total ?? ""}" placeholder="WP"/></div>`
      + `<div class="form-group"><label>Victim modifier</label><input type="text" name="defMod" value="+0"/></div>`
      + `<div class="form-group"><label>Damage Modifier (flat or dice)</label><input type="text" name="dmgMod" value="+0"/></div>`,
    ok: { label: "Channel", callback: (e, b) => new foundry.applications.ux.FormDataExtended(b.form).object },
    rejectClose: false
  });
  if (!choice) return;
  const atkRoll = await safeRoll("1d100", "Force WP");
  const defRoll = await safeRoll("1d100", "resist WP");
  if (!atkRoll || !defRoll) return;
  const atkRes = evaluateTest({ base: atkWP.total ?? 0, modifier: parseModifier(choice.atkMod), roll: atkRoll.total });
  const defRes = evaluateTest({ base: Number(choice.defWP) || 0, modifier: parseModifier(choice.defMod), roll: defRoll.total });
  const atkDoS = atkRes.success ? atkRes.degrees + unnaturalDoSBonus(atkWP.unnatural) : 0;
  const defDoS = defRes.success ? defRes.degrees + unnaturalDoSBonus(defWP?.unnatural) : 0;
  const net = Math.max(0, atkDoS - defDoS);
  const row = (lbl, res, dos) => `<div class="bdh-card-line"><b>${lbl}</b> — ${res.roll} vs ${res.target} · ${res.success ? "Success" : "Failure"} (${dos} DoS)</div>`;
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: attacker }), rolls: [atkRoll, defRoll],
    content: `<div class="bdh-card"><div class="bdh-card-head"><span class="t">${weapon?.name ?? "Weapon"} <span class="arrow">&mdash;</span> Force channel</span></div>`
      + row("Attacker WP", atkRes, atkDoS) + row("Victim WP", defRes, defDoS)
      + `<div class="bdh-card-line ${net > 0 ? "ok" : "fail"}">Net ${net} DoS &rarr; +${net}d10 damage</div></div>`,
  });
  await rollDamage(message, { extraDice: net, presetChoice: { mod: choice.dmgMod } });   // no second dialog
}

async function rollDamage(message, { extraDice = 0, presetChoice = null } = {}) {
  const f = message.flags[NS];

  // --- Blast branch: ONE shared roll for all tokens still inside the template ---
  if (f.regionUuid) {
    const region = await fromUuid(f.regionUuid);
    // The pool below is read from the tokens on the scene this user is VIEWING. From any other
    // scene that either throws (a token and a region must share a scene) or finds nobody — and
    // "nobody left inside" deletes the template without a roll. Say where to click instead.
    if (region?.parent && region.parent.id !== canvas.scene?.id) {
      ui.notifications.warn(`Roll this blast's damage while viewing the scene it was fired on${region.parent.name ? ` (${region.parent.name})` : ""}.`);
      return;
    }
    const caught = new Set(f.caughtUuids ?? []);
    const pool = (region ? tokensInRegion(region) : [])
      .filter((t) => caught.has(t.actor.uuid));    // RAW: re-check who is STILL inside before rolling
    if (!pool.length) {
      // No toast: the empty template is already on screen, and it disappears here as the tell.
      await deleteRegionByUuid(f.regionUuid);   // everyone moved out → no damage, clean up
      return;
    }
    // Build the weapon formula the same way the normal path does (no RoF loop, no per-hit bonus).
    const actor = await fromUuid(f.actorUuid);
    const weapon = await resolveWeapon(actor, f);
    if (!weapon) return;
    const blastEff = effectiveWeapon(weapon.system);
    const baseFormula = f.damageFormula ?? blastEff.damage;
    const qualities = f.qualities ?? blastEff.qualities;
    // Ranged blast: strBonus is always 0, craftDmg is 0 (melee-only).
    let weaponBase = baseFormula;
    // Tainted is NOT melee-only — it adds the wielder's Corruption bonus to any hit this weapon
    // deals, so the blast pool has to get it too (Enemies Beyond p. 40).
    const blastTainted = taintedBonus(qualities, corruptionBonus(actor?.system?.corruption));
    if (blastTainted) weaponBase = `${weaponBase} + ${blastTainted}`;
    if (f.maximal) weaponBase = `${weaponBase} + 1d10`;
    if (f.scatterDmg) weaponBase = `${weaponBase} ${f.scatterDmg > 0 ? "+" : "-"} ${Math.abs(f.scatterDmg)}`;
    if (f.helpless) weaponBase = doubleDamageDice(weaponBase);
    const weaponFormula = weaponDamageFormula(qualities, weaponBase);
    const dmgRoll = await safeRoll(weaponFormula, "weapon damage");
    if (!dmgRoll) return;
    // Primitive caps each damage die and Proven floors it. The single-target and Spray paths
    // apply this; the blast pool has to as well, for the shared roll and for a horde's own hits.
    const primitiveX = primitiveValue(qualities), provenX = provenValue(qualities);
    const transform = (v) => transformDamageDie(v, { primitiveX, provenX });
    const clamped = (roll) => {
      let total = roll.total;
      for (const die of roll.dice) for (const r of die.results) if (r.active) total += transform(r.result) - r.result;
      return total;
    };
    const damageTotal = clamped(dmgRoll);
    const breakdown = formatRoll(dmgRoll, null, 0, transform);
    // Hordes caught in the zone take MANY separate hits, each its own roll (like a burst); non-hordes take the one shared roll.
    const blastHits = (Number(f.blast) || 1) + hordeExtraHits(f.damageType, qualities);
    const hordeBlast = [];
    const hordeRolls = [];
    for (const t of pool) {
      if (t.actor?.type !== "horde") continue;
      const totals = [];
      for (let i = 0; i < blastHits; i++) {
        const r = await safeRoll(weaponFormula, "weapon damage");
        if (r) { totals.push(clamped(r)); hordeRolls.push(r); }
      }
      hordeBlast.push({ uuid: t.actor.uuid, name: t.name, totals });
    }
    const cardData = {
      blast: true,
      weaponName: f.weaponName ?? weapon.name,
      damageType: f.damageType,
      penetration: f.penetration,
      poolNames: pool.map((t) => t.name).join(", "),
      damageTotal,
      breakdown,
      // Per-token quality resist buttons are NOT shown on blast cards — they would test only the primary
      // target, not the pool (multi-target quality conditions are a deferred slice).
      damageNotes: qualityNotes(qualities, "damage"),
    };
    const hordeNote = hordeBlast.length
      ? `<div class="bdh-card"><div class="bdh-card-line">${hordeBlast.map((h) => `${h.name} — ${h.totals.length} hits: ${h.totals.join(", ")}`).join("<br>")}</div></div>`
      : "";
    const content = (await renderTemplate(DAMAGE_CARD, cardData)) + hordeNote;
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content,
      rolls: [dmgRoll, ...hordeRolls],
      flags: {
        [NS]: {
          ...f,
          blast: true,
          poolUuids: pool.map((t) => t.actor.uuid),
          damageTotal,
          hordeBlast,
          penetration: f.penetration,
          damageType: f.damageType,
          qualities: f.qualities ?? [],
          // The template is deleted immediately below, so the damage card must not carry a uuid
          // pointing at a document that no longer exists. Explicitly null, not omitted: the flags
          // spread `...f` above re-introduces the attack card's regionUuid otherwise.
          regionUuid: null,
          // Same reason, different key: the spread also carries the attack card's Fate `reroll`
          // payload, and a damage card holding it offered "Spend Fate: Reroll" — which re-fired the
          // ATTACK and placed a fresh template after damage had already been rolled.
          reroll: null,
        },
      },
    });
    // The template's job ends here: the pool above is locked onto the card, and applyDamage reads
    // that list, never the region. Deleted AFTER the card is posted so a failed card leaves the
    // template on the map and the roll can be retried.
    await deleteRegionByUuid(f.regionUuid);
    return;
  }

  const actor = await fromUuid(f.actorUuid);
  // Everything below reads the attacker (Strength, Psy Rating, corruption, items).
  if (!actor) { ui.notifications.warn("The attacker on this card no longer exists — its damage can't be rolled."); return; }
  const psychic = !!f.psychic;
  const weapon = psychic ? null : await resolveWeapon(actor, f);
  if (!psychic && !weapon) return;
  const eff = weapon ? effectiveWeapon(weapon.system) : null;
  const baseFormula = psychic ? (f.damage || "0") : (f.damageFormula ?? eff.damage);   // e.g. "1d10+3" or PR-substituted formula
  const weaponDisplayName = f.weaponName ?? weapon?.name;
  // Multi-hit on one target: let the player drop hits mitigated by talents (latest hits drop first).
  const nHitsTotal = f.hits?.length ?? 0;
  const hitCountRow = nHitsTotal > 1
    ? `<div class="form-group"><label>How many hits?</label><select name="hits">${Array.from({ length: nHitsTotal }, (_, i) => `<option value="${nHitsTotal - i}">${nHitsTotal - i}</option>`).join("")}</select></div>` : "";
  const qualities = psychic ? (f.qualities ?? []) : (f.qualities ?? eff.qualities);
  // Strength Bonus applies to melee AND thrown weapons (RAW: thrown add SB unless explosive → Blast).
  const isBlastWeapon = qualities.some((q) => q.key === "blast");
  const addsStrength = !psychic && (!f.isRanged || (weapon?.system.weaponClass === "thrown" && !isBlastWeapon));
  // Offer the actor's situational Strength bonuses (e.g. a bionic limb) to opt into for this attack's SB.
  const strSit = addsStrength ? rollBonusesFor(gatherActiveBonusEntries(actor.items), "characteristic", "strength").situational : [];
  const strRow = strSit.length
    ? `<div class="form-group"><label>Bionic Strength</label><div>${strSit.map((s) => `<label class="bdh-sit"><input type="checkbox" name="sit_${s.id}"/> ${s.label} Str</label>`).join("")}</div></div>` : "";
  // Vehicle target: let the GM confirm/override the struck armour facing (auto-suggested from geometry).
  const facingRow = f.tgtIsVehicle
    ? `<div class="form-group"><label>Armour facing</label><select name="facing">${["front", "left", "right", "rear"].map((s) => `<option value="${s}"${s === (f.vehSide ?? "front") ? " selected" : ""}>${s[0].toUpperCase() + s.slice(1)}</option>`).join("")}</select></div>` : "";
  // presetChoice = the damage inputs already gathered elsewhere (Force channel), so we don't prompt twice.
  const choice = presetChoice ?? await DialogV2.prompt({
    window: { title: `${weaponDisplayName} — Damage` },
    content: `${hitCountRow}${facingRow}${strRow}<div class="form-group"><label>Damage Modifier (flat or dice)</label><input type="text" name="mod" value="+0"/></div><div class="form-group"><label>Bonus Penetration (flat or dice)</label><input type="text" name="pen" value="+0"/></div>`,
    ok: { label: "Roll", callback: (e, b) => new foundry.applications.ux.FormDataExtended(b.form).object },
    rejectClose: false
  });
  if (choice == null) return;
  const strDelta = strSit.filter((s) => choice[`sit_${s.id}`]).reduce((n, s) => n + s.amount, 0);
  const trimmed = String(choice.mod ?? "").trim();
  // Bonus penetration: one roll for the whole attack, because penetration is a single value that
  // every hit shares. Absent for the Force-channel presetChoice path, which never opens the dialog.
  const penInput = String(choice.pen ?? "").trim();
  let penRoll = null;
  // Any numerically-zero input (0, -0, ...) is treated as no bonus, same as the "no roll at all"
  // case — a dice formula like "1d5" is NaN here and still takes the roll path.
  if (penInput && Number(penInput) !== 0) {
    penRoll = await safeRoll(penInput, "bonus penetration");
    if (!penRoll) return;            // bad formula: safeRoll has already told the user
  }
  // No bonus → pass the original through untouched, so the card is byte-identical to before.
  const effectivePen = penRoll ? penetrationWithBonus(f.penetration, penRoll.total) : f.penetration;
  // Show the formula only when dice were actually rolled — for a flat "+3" the formula and its
  // total are the same number, and "4 + +3[3]" reads worse than "4 + 3".
  // Clamped: the raw sum went negative but penetration cannot, so say where the number came from —
  // "4 + -10" alone reads as -6, which is not what the card shows.
  const penClamped = penRoll && effectivePen === 0 && penRoll.total < 0;
  const penNote = penRoll
    ? `${Number(f.penetration) || 0} + ${penRoll.dice.length ? `${penInput.replace(/^\+/, "")}[${penRoll.total}]` : penRoll.total}${penClamped ? ` → ${effectivePen}` : ""}`
    : null;
  const hitsToRoll = nHitsTotal > 1 ? f.hits.slice(0, Number(choice.hits) || nHitsTotal) : (f.hits ?? []);   // latest hits drop first
  const dos = f.dos ?? 0;
  const rfThreshold = vengefulValue(qualities) || 10;
  const primitiveX = primitiveValue(qualities);
  const provenX = provenValue(qualities);
  const transform = (v) => transformDamageDie(v, { primitiveX, provenX });
  const dieDelta = (roll) => {
    if (!roll) return 0;
    let d = 0;
    for (const die of roll.dice) for (const r of die.results) if (r.active) d += transform(r.result) - r.result;
    return d;
  };
  // Melee-only bonuses: psychic powers skip craftsmanship and Strength bonus.
  const craftDmg = (!psychic && !f.isRanged) ? meleeCraftDamageBonus(weapon.system.craftsmanship) : 0;
  // Melee + thrown weapons add the attacker's Strength Bonus (incl. unnatural + any persistent/situational limb delta).
  const str = actor.system.characteristics.strength ?? {};
  const strBonus = addsStrength ? effectiveStrengthBonus(str.total ?? 0, str.unnatural ?? 0, strDelta) : 0;
  let weaponBase = baseFormula;
  if (strBonus) weaponBase = `${weaponBase} + ${strBonus}`;
  if (craftDmg) weaponBase = `${weaponBase} + ${craftDmg}`;
  // Force: a psyker adds their Psy Rating to the weapon's damage (penetration was added at attack time).
  const forcePR = (!psychic && weapon && hasForce(eff.qualities) && (actor.system.psyRating ?? 0) > 0) ? actor.system.psyRating : 0;
  if (forcePR) weaponBase = `${weaponBase} + ${forcePR}`;
  // Tainted: the wielder's Corruption bonus is added to damage (Enemies Beyond p. 40).
  const taintedDmg = weapon ? taintedBonus(eff.qualities, corruptionBonus(actor.system.corruption)) : 0;
  if (taintedDmg) weaponBase = `${weaponBase} + ${taintedDmg}`;
  if (actor.type === "horde" && weapon?.system.hordeEquipped) {   // `weapon` is null on the psychic path
    const hd = hordeDamageBonusDice(actor.system.magnitude);   // +1d10 per 10 Magnitude, cap +2d10
    if (hd) weaponBase = `${weaponBase} + ${hd}d10`;
  }
  if (f.maximal) weaponBase = `${weaponBase} + 1d10`;
  if (f.scatterDmg) weaponBase = `${weaponBase} ${f.scatterDmg > 0 ? "+" : "-"} ${Math.abs(f.scatterDmg)}`;
  if (f.helpless) weaponBase = doubleDamageDice(weaponBase);   // every die term doubles for Helpless
  const rolls = [];
  if (penRoll) rolls.push(penRoll);   // so the bonus dice are inspectable alongside the damage dice
  const rolled = [];   // per hit: { hit, wRoll, bRoll, fRoll, rf, baseTotal }
  for (const hit of hitsToRoll) {
    // Weapon damage — RF-eligible; Tearing applies to the weapon dice only.
    const weaponFormula = weaponDamageFormula(qualities, weaponBase);
    const wRoll = await safeRoll(weaponFormula, "weapon damage");
    if (!wRoll) return;
    const rf = wRoll.dice.some((d) => d.faces === 10 && d.results.some((res) => res.active && res.result >= rfThreshold));
    rolls.push(wRoll);
    // Bonus damage — non-RF; first hit only: the input modifier + Accurate's DoS dice.
    const bonusParts = [];
    let fRoll = null;
    if (hit.index === 0) {
      if (trimmed && trimmed !== "+0") bonusParts.push(trimmed);
      const acc = accurateBonusDice(qualities, {
        aiming: f.aiming, dos,
        singleShot: ["standard", "calledShot"].includes(f.attackType),
        basicWeapon: weapon?.system.weaponClass === "basic",
      });
      if (acc) bonusParts.push(acc);
      // Force channel: +1d10 Energy per net DoS, first hit only — RAW: this damage IGNORES Armour and
      // Toughness, so it is rolled separately and applied after soak (never doubled, never substituted).
      if (extraDice > 0) { fRoll = await safeRoll(`${extraDice}d10`, "force channel"); if (!fRoll) return; rolls.push(fRoll); }
    }
    let bRoll = null;
    if (bonusParts.length) { bRoll = await safeRoll(bonusParts.join(" + "), "damage modifier"); if (!bRoll) return; rolls.push(bRoll); }
    rolled.push({ hit, wRoll, bRoll, fRoll, rf, baseTotal: wRoll.total + (bRoll?.total ?? 0) + dieDelta(wRoll) + dieDelta(bRoll) });
  }
  // RAW: the attacker may replace ONE damage die in the whole attack with the DoS — auto-pick the global lowest active die if it's below the DoS.
  let subResult = null;
  let subHitIdx = -1;
  rolled.forEach(({ wRoll, bRoll }, i) => {
    for (const roll of [wRoll, bRoll].filter(Boolean)) {
      for (const die of roll.dice) for (const r of die.results) {
        if (r.active && (subResult === null || transform(r.result) < transform(subResult.result))) { subResult = r; subHitIdx = i; }
      }
    }
  });
  const applySub = subResult !== null && transform(subResult.result) < dos;
  const hits = rolled.map(({ hit, wRoll, bRoll, fRoll, rf, baseTotal }, i) => {
    const sr = applySub && i === subHitIdx ? subResult : null;
    const total = baseTotal + (sr ? dos - transform(subResult.result) : 0);
    const bonusBreak = bRoll ? formatRoll(bRoll, sr, dos, transform) : "";
    const breakdown = formatRoll(wRoll, sr, dos, transform) + (bonusBreak ? `+${bonusBreak.replace(/^\+/, "")}` : "");
    return { index: hit.index, location: hit.location, label: hit.label, total, rf, breakdown,
      unsoaked: fRoll?.total ?? 0, unsoakedBreak: fRoll ? formatRoll(fRoll) : "" };
  });
  const cardData = { weaponName: weaponDisplayName, damageType: f.damageType, penetration: effectivePen, penNote, hits,
    isVehicle: !!f.tgtIsVehicle,
    targetName: f.targetName, canApply: !!f.targetUuid, shocking: hasShocking(qualities),
    concussive: concussiveValue(qualities) || null,
    flame: hasFlame(qualities),
    hallucinogenic: hallucinogenicValue(qualities) || null,
    snare: snareValue(qualities) || null,
    toxic: battlemapEnabled() ? null : (toxicValue(qualities) || null),
    radPhage: homebrewQualitiesEnabled() && hasRadPhage(qualities),
    damageNotes: qualityNotes(qualities, "damage") };
  const content = await renderTemplate("systems/better-dh2e/templates/chat/damage-card.hbs", cardData);
  const messageData = {
    speaker: ChatMessage.getSpeaker({ actor }), rolls, content,
    flags: { [NS]: { type: "damage", targetUuid: f.targetUuid, targetName: f.targetName, penetration: effectivePen, damageType: f.damageType,
      qualities: f.qualities ?? [], coverApproach: f.coverApproach ?? null,
      tgtIsVehicle: f.tgtIsVehicle ?? false, facing: choice.facing ?? f.vehSide ?? "front",
      hits: hits.map((h) => ({ location: h.location, label: h.label, total: h.total, rf: h.rf, unsoaked: h.unsoaked || 0 })) } }
  };
  ChatMessage.applyRollMode(messageData, "roll");
  await ChatMessage.create(messageData);
}
/** Jink: a vehicle's evade — the driver rolls their Operate (or Agility−20 if untrained), exactly like a
 *  Dodge but with Operate instead of the Dodge skill. No manoeuvrability modifier. */
async function rollJink(vehicle) {
  const seat = (vehicle.system.crew ?? []).find((s) => s.role === "Driver") ?? vehicle.system.crew?.[0];
  const occ = seat?.actorUuid ? await fromUuid(seat.actorUuid) : null;
  if (!occ) { ui.notifications.warn("This vehicle has no driver to Jink."); return; }
  const ag = occ.system?.characteristics?.agility?.total ?? 0;
  const specs = occ.system?.skills?.operate?.specialties ?? [];
  const spec = seat.operate ? specs.find((s) => s.name === seat.operate) : null;
  let base, label, inherent, info;
  if (spec) { base = skillTotal(ag, spec.rank); label = `Jink — Operate (${spec.name})`; inherent = 0; info = []; }
  else { base = ag; label = "Jink — Agility (Operate, untrained)"; inherent = -20; info = [{ label: "Untrained (Agility)", value: "−20" }]; }
  const choice = await promptTest({ title: label, defaultModifier: "+0", info });
  if (!choice) return;
  const modifier = inherent + (parseInt(String(choice.modifier).replace(/[^-\d]/g, ""), 10) || 0);
  return performTest(occ, { label, base, modifier, characteristic: "agility" });
}

async function rollEvade(message) {
  const f = message.flags[NS];
  // Defender: the bound target if available, else the user's controlled token, else their assigned
  // character. A blast card is the exception — it catches several tokens but binds only one, so
  // when the clicking user's own token is among those caught, THAT token evades; otherwise every
  // bystander's Evade rolled with the primary target's stats and was posted in its name.
  const mine = canvas.tokens?.controlled?.[0]?.actor ?? game.user.character ?? null;
  const caughtMine = mine && (f.caughtUuids ?? []).includes(mine.uuid) ? mine : null;
  const defender = caughtMine ?? (f.targetUuid ? await fromUuid(f.targetUuid) : null) ?? mine;
  if (!defender) { ui.notifications.warn("Select a token to evade with."); return; }
  if (defender.type === "vehicle") return rollJink(defender);
  const meleeWeapons = defender.items.filter((i) => i.type === "weapon" && i.system.weaponClass === "melee" && i.system.equipped);
  const parryWeapons = meleeWeapons.filter((i) => !hasUnwieldy(effectiveWeapon(i.system).qualities));
  const onlyUnwieldy = meleeWeapons.length > 0 && parryWeapons.length === 0;   // holding only Unwieldy melee
  const flexible = hasFlexible(f.qualities);
  const noParry = flexible || onlyUnwieldy;
  const parryOption = noParry ? "" : `<option value="parry">Parry</option>`;
  const parryNote = flexible
    ? `<div class="form-group"><p class="hint">This weapon is Flexible — it cannot be parried.</p></div>`
    : onlyUnwieldy
    ? `<div class="form-group"><p class="hint">Your only melee weapon is Unwieldy — it cannot parry.</p></div>`
    : "";
  const choice = await DialogV2.prompt({
    window: { title: "Evade" },
    content: `${parryNote}<div class="form-group"><label>Reaction</label><select name="reaction"><option value="dodge">Dodge</option>${parryOption}</select></div>
              <div class="form-group"><label>Modifier</label><input type="text" name="modifier" value="+0"/></div>`,
    ok: { label: "React", callback: (e, b) => new foundry.applications.ux.FormDataExtended(b.form).object },
    rejectClose: false
  });
  if (!choice) return;
  const modifier = parseInt(String(choice.modifier).replace(/[^-\d]/g, ""), 10) || 0;
  const evadeCondMod = battlemapEnabled() ? evadeConditionModifier(defender.statuses) : 0;
  // Defensive guard: block Parry if the incoming weapon is Flexible or the defender's only melee weapons are Unwieldy.
  if (noParry && choice.reaction === "parry") {
    ui.notifications.warn(flexible ? "A Flexible weapon cannot be parried." : "An Unwieldy weapon cannot parry.");
    return null;
  }
  if (choice.reaction === "parry") {
    const pmod = parryModifier(parryWeapons.map((i) => ({ qualities: effectiveWeapon(i.system).qualities, craftsmanship: i.system.craftsmanship })));
    // Parry is a skill (WS-based) — untrained parries at WS−20, trained ranks add +0/+10/+20/+30.
    const base = defender.system.characteristics.weaponSkill.total + (BDH.skillRanks[defender.system.skills?.parry?.rank] ?? BDH.skillRanks.untrained);
    const label = pmod ? `Parry (weapon ${pmod >= 0 ? "+" : ""}${pmod})` : "Parry";
    return performTest(defender, { label, base, modifier: modifier + pmod + evadeCondMod, characteristic: "weaponSkill" });
  }
  const dodge = defender.system.skills.dodge;
  const base = defender.system.characteristics.agility.total + (BDH.skillRanks[dodge.rank] ?? -20);
  return performTest(defender, { label: "Dodge", base, modifier: modifier + evadeCondMod, characteristic: "agility" });
}
/**
 * Apply one hit's worth of damage to a token's actor: soak vs armour@location + toughness, then wounds.
 * `unsoaked` damage (e.g. a Force weapon channel) is added AFTER soak — it ignores armour and Toughness.
 * Returns the effective dealt amount (after soak).
 * @param {Actor} actor
 * @param {{damageTotal: number, penetration: number, damageType: string, qualities: object[], location: string, coverAp?: number, unsoaked?: number}} opts
 * @returns {Promise<number>}
 */
async function applyHitToToken(actor, { damageTotal, penetration, damageType, qualities, location, coverAp = 0, unsoaked = 0 }) {
  const sys = actor.system;
  if (actor.type === "vehicle") {
    // Blast/spray fallback for a caught vehicle (the direct-attack path is facing-aware in applyDamage);
    // soak with Front armour, no Toughness, and accumulate on Integrity.
    const eff = soak(damageTotal, sys.armour?.front ?? 0, penetration, 0) + unsoaked;
    await actor.update({ "system.integrity.value": applyIntegrity(sys.integrity?.value ?? 0, sys.integrity?.max ?? 0, eff) });
    return eff;
  }
  if (actor.type === "horde") location = "body";   // hordes always hit in Body
  const tb = sys.characteristics.toughness.bonus;
  const equipped = actor.items.filter((i) => i.type === "armour" && i.system.equipped).map((a) => a.system);
  const ap = computeArmour(equipped, 0);   // pure per-location AP (tb=0 so TB isn't folded in)
  const felX = fellingValue(qualities);
  const tbEff = felX ? felledToughnessBonus(tb, sys.characteristics.toughness.unnatural ?? 0, felX) : tb;
  const graviton = hasGraviton(qualities);
  const locAp = (ap[location] ?? 0) + coverAp;   // cover stacks as armour; penetration reduces the combined total
  const eff = soak(damageTotal + (graviton ? locAp : 0), locAp, penetration, tbEff) + unsoaked;
  if (actor.type === "horde") return eff;   // no wounds on a horde — caller reduces Magnitude
  const w = sys.wounds;
  const res = applyWounds(w.value, w.max, eff);
  await actor.update({ "system.wounds.value": res.wounds, "system.wounds.critical": (w.critical ?? 0) + res.critical });
  return eff;
}

/** The armour facing an AoE (blast/spray) strikes on a caught vehicle — from the attacker's position vs
 *  the vehicle + its facing, exactly like a direct attack. Falls back to "front" if positions are unknown. */
function aoeVehicleSide(attacker, vehicle) {
  const at = attacker?.getActiveTokens?.()[0] ?? null;
  const vt = vehicle?.getActiveTokens?.()[0] ?? null;
  if (!at?.center || !vt?.center || at.scene?.id !== vt.scene?.id) return "front";
  const facingDeg = Number(vt.document?.getFlag?.(NS, "facing") ?? 0) || 0;
  return armourSideFromAttack(at.center.x - vt.center.x, at.center.y - vt.center.y, facingDeg) ?? "front";
}

/** Apply one AoE hit to a caught vehicle (facing-aware armour, Hull location — AoE can't roll one) and
 *  return its card line with a vehicle-styled Integrity readout. */
async function aoeVehicleLine(vehicle, total, penetration, side) {
  const facing = side ?? "front";
  const ap = vehicle.system.armour?.[facing] ?? 0;
  const eff = soak(total, ap, penetration, 0);   // no Toughness
  const max = vehicle.system.integrity?.max ?? 0;
  const value = applyIntegrity(vehicle.system.integrity?.value ?? 0, max, eff);
  await vehicle.update({ "system.integrity.value": value });
  const shown = woundsShown(value, max, reverseWoundsEnabled());
  return `${vehicle.name}: Hull — ${facing[0].toUpperCase() + facing.slice(1)} AP ${ap}: ${total} → ${eff} · Integrity ${shown} / ${max}`;
}

async function applyDamage(message) {
  const f = message.flags[NS];

  // --- Blast branch: soak each pooled token individually, per-token hit location ---
  if (f.blast) {
    const lines = [];
    const attacker = f.actorUuid ? await fromUuid(f.actorUuid) : null;   // for vehicle armour-facing
    const hordeMap = new Map((f.hordeBlast ?? []).map((h) => [h.uuid, h]));
    for (const uuid of f.poolUuids ?? []) {
      const actor = await fromUuid(uuid);
      if (!actor) continue;
      const h = hordeMap.get(uuid);
      if (h) {   // horde: soak each of its separately-rolled hits independently
        const effs = [];
        for (const total of h.totals) {
          effs.push(await applyHitToToken(actor, {
            damageTotal: total, penetration: f.penetration, damageType: f.damageType, qualities: f.qualities ?? [], location: "body",
          }));
        }
        const devX = homebrewQualitiesEnabled() ? devastatingValue(f.qualities ?? []) : 0;
        const loss = hordeMagnitudeLossTotal(effs, devX);
        const mag = Math.max(0, (actor.system.magnitude ?? 0) - loss);
        if (loss) await actor.update({ "system.magnitude": mag });
        lines.push(`${actor.name}: ${effs.join(" / ") || 0} dmg across ${effs.length} hits (Magnitude −${loss}${devX ? `, incl. Devastating ${devX}/hit` : ""})`);
        continue;
      }
      if (actor.type === "vehicle") { lines.push(await aoeVehicleLine(actor, f.damageTotal, f.penetration, aoeVehicleSide(attacker, actor))); continue; }
      const location = hitLocation((await safeRoll("1d100", "hit location"))?.total ?? 50);
      const dealt = await applyHitToToken(actor, {
        damageTotal: f.damageTotal, penetration: f.penetration, damageType: f.damageType, qualities: f.qualities ?? [], location,
      });
      lines.push(`${actor.name}: ${dealt} dmg (${BDH.hitLocationLabels[location] ?? location})`);
    }
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker(),
      content: `<div class="bdh-card"><header class="bdh-card-head">Blast damage applied</header><div class="bdh-card-line">${lines.join("<br>") || "No targets."}</div></div>`,
    });
    return;
  }

  // --- Single-target branch ---
  const target = await fromUuid(f.targetUuid);
  if (!target) { ui.notifications.warn("No target to apply damage to."); return; }
  const sys = target.system;
  const qualities = f.qualities ?? [];
  // Vehicle: soak each hit with the struck facing's AP (no Toughness), Turret always uses Front, and
  // apply to Integrity (accumulates like wounds). No cover / crits / conditions automation.
  if (target.type === "vehicle") {
    const facing = f.facing ?? "front";
    const armour = target.system.armour ?? {};
    const max = target.system.integrity?.max ?? 0;
    let integ = target.system.integrity?.value ?? 0;
    const lines = [];
    for (const h of f.hits ?? []) {
      const loc = h.location || "hull";   // default to Hull if a location couldn't be determined
      const side = loc === "turret" ? "front" : facing;
      const ap = armour[side] ?? 0;
      const eff = soak(h.total, ap, f.penetration, 0) + (h.unsoaked || 0);   // Force channel ignores armour
      integ = applyIntegrity(integ, max, eff);
      lines.push(`${VEHICLE_LOCATION_LABELS[loc] ?? loc} — ${side} AP ${ap}: ${h.total} → ${eff}`);
    }
    await target.update({ "system.integrity.value": integ });
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: target }),
      content: `<div class="bdh-card"><div class="bdh-card-head">${target.name} — Damage Applied</div>`
        + `<div class="bdh-card-line">Facing: ${facing[0].toUpperCase() + facing.slice(1)}</div>`
        + `<div class="bdh-card-line">${lines.join("<br>") || "No hits."}</div>`
        + `<div class="bdh-card-line">Integrity: ${woundsShown(integ, max, reverseWoundsEnabled())} / ${max}</div></div>`,
    });
    return;
  }
  // Cover: an adjacent piece on the shot's approach side, or a manual In Cover flag, opens the prompt.
  // The piece only chooses the pre-filled value — the GM's confirmed number always applies, and an
  // open-ground shot is never interrupted.
  let coverAp = 0;
  const targetToken = target?.getActiveTokens?.()?.[0];
  const approach = f.coverApproach ?? null;
  const pieceRegion = targetToken ? coverPieceAdjacentTo(targetToken.document, approach) : null;
  const piece = pieceRegion ? coverFlag(pieceRegion) : null;
  const manualCover = target.statuses?.has?.("inCover") ?? false;
  let degradePlan = null;
  if (piece || manualCover) {
    const prefill = coverPrefill(piece, (f.hits ?? []).map((h) => h.location));
    const ctxLine = piece ? `<p class="notes">${coverContextLabel(piece, approach)}</p>` : "";
    // Only offered when there is a piece on the map to degrade — a manual In Cover status, and
    // blast/spray (which never resolve an approach side), have nothing to wear down. Also GM-only:
    // Region writes need GM rights, but Apply Damage itself is owner-gated, not GM-gated, so a
    // player who owns the target can legitimately reach this prompt — just not the write below.
    const degradeRow = pieceRegion && game.user.isGM
      ? `<div class="form-group"><label>Cover Degradation</label><input type="checkbox" name="degrade" checked/></div>`
      : "";
    const choice = await DialogV2.prompt({
      window: { title: "Apply Damage — Cover" },
      content: `<div class="form-group"><label>Cover (AP)</label><input type="text" name="cover" value="${prefill}" autofocus/></div>${degradeRow}${ctxLine}`,
      ok: { label: "Apply", callback: (e, b) => new foundry.applications.ux.FormDataExtended(b.form).object },
      rejectClose: false,
    });
    if (!choice) return;   // cancelled → abort the whole apply, change nothing
    coverAp = coverApFromInput(choice.cover);
    if (pieceRegion && choice.degrade) {
      degradePlan = coverDegradationPlan({
        // Re-read the live flag rather than reusing `piece` (snapshotted before the dialog was even
        // opened) — the piece is a live document, so its AP can change while the prompt is up (the
        // manual degrade tool, or another GM). Computing the plan from a stale higher AP could let a
        // concurrent decrease look like an increase to the write below, repairing the piece.
        pieceAp: Number(coverFlag(pieceRegion)?.ap) || 0,
        confirmedAp: coverAp,
        hits: (f.hits ?? []).map((h) => Number(h.total) || 0),
      });
    }
  }
  // Per-hit cover AP: the degrading sequence when the box is ticked, otherwise the flat confirmed
  // number for every hit — which is exactly the previous behaviour.
  const appliedAp = (i) => (degradePlan ? (degradePlan.applied[i] ?? 0) : coverAp);
  const appliedList = (f.hits ?? []).map((_, i) => appliedAp(i));
  const uniqueApplied = [...new Set(appliedList)];
  const coverLine = appliedList.some((a) => a > 0)
    ? `<div class="bdh-card-line">In cover: ${uniqueApplied.length === 1 ? `+${uniqueApplied[0]}` : appliedList.map((a) => `+${a}`).join(" / ")} AP</div>`
    : "";
  const coverDestroyedLine = degradePlan?.destroyed ? `<div class="bdh-card-line">Cover destroyed.</div>` : "";
  if (target.type === "horde") {
    const effs = [];
    for (const [i, h] of f.hits.entries()) {
      effs.push(await applyHitToToken(target, {
        damageTotal: h.total, penetration: f.penetration, damageType: f.damageType, qualities, location: "body", coverAp: appliedAp(i), unsoaked: h.unsoaked || 0,
      }));
    }
    const devX = homebrewQualitiesEnabled() ? devastatingValue(qualities) : 0;
    const loss = hordeMagnitudeLossTotal(effs, devX);
    const mag = Math.max(0, (target.system.magnitude ?? 0) - loss);
    if (loss) await target.update({ "system.magnitude": mag });
    // Degradation is a secondary effect layered on top of the wounds/magnitude write above, which has
    // already landed. Its own write (existence check + update/delete) isn't atomic, so a concurrent
    // deletion or a scene refusing the write can reject here — that must not throw past this point and
    // abort the ChatMessage.create below, or the damage lands with no card and nothing in the log.
    if (game.user.isGM && degradePlan?.degraded) {
      try {
        await applyCoverDegradation(pieceRegion, degradePlan.finalAp);
      } catch (err) {
        console.error("better-dh2e | cover degradation write failed", err);
        ui.notifications.warn("Cover degradation could not be saved — the damage was still applied.");
      }
    }
    const hLines = effs.map((eff, i) => `Body: ${f.hits[i].total} → ${eff} dmg`);
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: target }),
      content: `<div class="bdh-card"><div class="bdh-card-head">${target.name} — Damage Applied</div>${coverLine}${coverDestroyedLine}<div class="bdh-card-line">${hLines.join("<br>")}</div><div class="bdh-card-line">Magnitude: ${mag} (−${loss}${devX ? `, incl. Devastating ${devX}/hit` : ""})</div></div>`,
    });
    return;
  }
  let prevCrit = sys.wounds.critical ?? 0;
  let maxApplied = 0;   // largest single hit's effective damage (Concussive Prone trigger)
  const lines = [];
  const corrosive = hasCorrosive(qualities);
  for (const [i, h] of f.hits.entries()) {
    const eff = await applyHitToToken(target, {
      damageTotal: h.total, penetration: f.penetration, damageType: f.damageType, qualities, location: h.location, coverAp: appliedAp(i), unsoaked: h.unsoaked || 0,
    });
    const nowCrit = target.system.wounds.critical ?? 0;
    const hitCrit = nowCrit - prevCrit;
    maxApplied = Math.max(maxApplied, eff);
    lines.push(`${h.label}: ${h.total} → ${eff} dmg${h.unsoaked ? ` (incl. ${h.unsoaked} Force, unsoaked)` : ""}${hitCrit > 0 ? ` (${hitCrit} critical)` : ""}`);
    // Corrosive: after the hit soaks, 1d10 melts the struck location's armour (persisted on the items —
    // later hits in this burst and future attacks see the reduced AP); corrosion beyond the total AP
    // is dealt to the wearer, not reduced by Toughness.
    if (corrosive) {
      const armourItems = target.items.filter((i) => i.type === "armour" && i.system.equipped);
      const cRoll = await safeRoll("1d10", "corrosion");
      const { losses, excess } = corrodeArmour(armourItems.map((i) => i.system), h.location, cRoll?.total ?? 0);
      for (const l of losses) {
        const item = armourItems[l.index];
        await item.update({ [`system.locations.${h.location}`]: (item.system.locations?.[h.location] ?? 0) - l.loss });
      }
      if (excess > 0) {
        const w = target.system.wounds;
        const res = applyWounds(w.value, w.max, excess);
        await target.update({ "system.wounds.value": res.wounds, "system.wounds.critical": (w.critical ?? 0) + res.critical });
      }
      const apLost = losses.reduce((n, l) => n + l.loss, 0);
      lines.push(`Corrosive (${h.label}): 1d10 = ${cRoll?.total ?? 0} → −${apLost} AP${excess > 0 ? `, ${excess} dmg to wearer (ignores Toughness)` : ""}`);
    }
    prevCrit = target.system.wounds.critical ?? 0;   // include any corrosion-excess crit so the next hit's delta stays clean
  }
  // The character's TOTAL accumulated critical damage (parallels the Wounds line below); each hit's
  // own contribution is shown per-line above in "(N critical)".
  const critTotal = target.system.wounds.critical ?? 0;
  const wounds = target.system.wounds.value;
  // Concussive: a single blow exceeding the target's Strength Bonus knocks it Prone.
  if (battlemapEnabled() && qualities.some((q) => q.key === "concussive")
      && maxApplied > (target.system.characteristics.strength.bonus ?? 0)) {
    await applyProne(target);
  }
  // Toxic: if any hit dealt >=1 effective damage, apply the Toxic condition at the weapon's potency.
  const toxPot = toxicValue(qualities);
  if (battlemapEnabled() && toxPot > 0 && maxApplied >= 1) {
    await applyToxic(target, toxPot, f.damageType ?? "");
  }
  // Crippling (X), page 145: a target that suffers one or more wounds is Crippled until it heals
  // all damage or the encounter ends. Same >=1 effective damage trigger as Toxic.
  const cripX = cripplingValue(qualities);
  if (battlemapEnabled() && cripX > 0 && maxApplied >= 1) {
    await applyCrippled(target, cripX);
  }
  const crit = critTotal > 0 ? `<div class="bdh-card-line fail">Critical damage: ${critTotal}</div>` : "";
  if (game.user.isGM && degradePlan?.degraded) {
    try {
      await applyCoverDegradation(pieceRegion, degradePlan.finalAp);
    } catch (err) {
      console.error("better-dh2e | cover degradation write failed", err);
      ui.notifications.warn("Cover degradation could not be saved — the damage was still applied.");
    }
  }
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: target }),
    content: `<div class="bdh-card"><div class="bdh-card-head">${target.name} — Damage Applied</div>${coverLine}${coverDestroyedLine}<div class="bdh-card-line">${lines.join("<br>")}</div>${crit}<div class="bdh-card-line">Wounds: ${woundsShown(wounds, sys.wounds.max, reverseWoundsEnabled())} / ${sys.wounds.max}</div></div>`
  });
}

async function rollOverheatDrop(message) {
  const f = message.flags[NS];
  const attacker = await fromUuid(f.actorUuid);
  const weapon = await resolveWeapon(attacker, f);
  if (!weapon) return;
  await weapon.update({ "system.equipped": false });
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: attacker }),
    content: `<div class="bdh-card"><div class="bdh-card-line">${attacker.name} drops ${weapon.name} — overheat avoided.</div></div>`
  });
}

async function rollOverheatDamage(message) {
  const f = message.flags[NS];
  const attacker = await fromUuid(f.actorUuid);
  const weapon = await resolveWeapon(attacker, f);
  if (!weapon) return;
  const eff = effectiveWeapon(weapon.system);
  const hand = await DialogV2.prompt({
    window: { title: "Overheat — which hand?" },
    content: `<div class="form-group"><label>Hand</label><select name="hand"><option value="rightArm">Right Arm</option><option value="leftArm">Left Arm</option></select></div>`,
    ok: { label: "Roll Damage", callback: (event, button) => button.form.elements.hand.value },
    rejectClose: false
  });
  if (!hand) return;
  const roll = await safeRoll(eff.damage, "weapon damage");
  if (!roll) return;
  const rf = roll.dice.some((d) => d.faces === 10 && d.results.some((r) => r.active && r.result === 10));
  const hits = [{ location: hand, label: BDH.hitLocationLabels[hand], total: roll.total, rf, breakdown: formatRoll(roll) }];
  const cardData = {
    weaponName: `${weapon.name} (Overheat)`, damageType: eff.damageType, penetration: 0, hits,
    targetName: attacker.name, canApply: true,
    shocking: false, concussive: null, flame: false, hallucinogenic: null, damageNotes: ""
  };
  const content = await renderTemplate("systems/better-dh2e/templates/chat/damage-card.hbs", cardData);
  const messageData = {
    speaker: ChatMessage.getSpeaker({ actor: attacker }), rolls: [roll], content,
    flags: { [NS]: { type: "damage", targetUuid: attacker.uuid, targetName: attacker.name, penetration: 0,
      damageType: eff.damageType, qualities: [],
      hits: hits.map((h) => ({ location: h.location, label: h.label, total: h.total, rf: h.rf })) } }
  };
  ChatMessage.applyRollMode(messageData, "roll");
  await ChatMessage.create(messageData);
}

/** Auto-roll an equipped force field for a hit target. No-op if the target has no equipped field. */
async function rollForceField(actor) {
  const field = actor?.items.find((i) => i.type === "forceField" && i.system.equipped);
  if (!field) return;
  const roll = await new Roll("1d100").evaluate();
  const res = forceFieldResult(roll.total, field.system.protectionRating, field.system.overload);
  const content = await renderTemplate("systems/better-dh2e/templates/chat/forcefield-card.hbs", {
    fieldName: field.name,
    protection: field.system.protectionRating,
    overloadRating: field.system.overload,
    roll: roll.total,
    success: res.success,
    overloaded: res.overload,
  });
  const messageData = { speaker: ChatMessage.getSpeaker({ actor }), content, rolls: [roll] };
  ChatMessage.applyRollMode(messageData, "roll");
  await ChatMessage.create(messageData);
}

/**
 * Full to-hit roll for a weapon: dialog (Aim / Attack Type / Range / Called-Shot) →
 * 1d100 vs WS or BS → DoS → hits + locations + jam → attack chat card.
 * @param {Actor} actor
 * @param {string} weaponId
 * @returns {Promise<ChatMessage|null>}
 */
/** canvas.regions.placeRegion is v14-only; system.json still supports v13, where it does not exist. */
const canPlaceRegions = () => typeof canvas?.regions?.placeRegion === "function";

/** Hide every open window while the player aims a template on the map (the sheet covers it), and
 *  bring them back NO MATTER how the aiming ends — placed, cancelled, or rejected. Returns the
 *  placed Region, or null when it was cancelled or could not be placed (already reported). */
async function aimCone(token, length, angle) {
  const minimized = [];
  for (const app of foundry.applications.instances.values()) {
    if (app.rendered && !app.minimized) { await app.minimize(); minimized.push(app); }
  }
  try {
    return await placeConeRegion(token, length, angle);
  } catch (err) {
    // No permission to create the template, the canvas torn down mid-gesture, …
    console.error("Better DH2e | cone template placement failed:", err);
    ui.notifications.error("The template could not be placed — nothing was fired.");
    return null;
  } finally {
    for (const app of minimized) await app.maximize?.();
  }
}
const NO_CONE = "Aiming a cone template needs Foundry v14 — this attack can't be resolved on the map here.";

async function rollSpray(actor, weapon) {
  const token = actor.getActiveTokens()[0];
  if (!token) { ui.notifications.warn("The attacker needs a token on the scene."); return; }
  // Spray is single-shot: needs 1 round in the clip (checked before aiming, consumed once it fires).
  const usesAmmo = weaponClassFlags(weapon.system.weaponClass).usesAmmo;
  if (usesAmmo && (weapon.system.clip?.value ?? 0) < 1) { ui.notifications.warn("The weapon is empty."); return; }
  const eff = effectiveWeapon(weapon.system);
  // Checked BEFORE the windows go down: without placeRegion the call below would throw with the
  // whole UI minimised and no attack to show for it.
  if (!canPlaceRegions()) { ui.notifications.warn(NO_CONE); return; }
  const length = Number(weapon.system.range) || 10;            // cone length = weapon range (m)
  const region = await aimCone(token, length, 30);             // windows minimised while aiming, always restored
  if (!region) return;                                          // cancelled or not placed — no ammo spent
  if (usesAmmo) await weapon.update({ "system.clip.value": weapon.system.clip.value - 1 });   // single shot fired
  const caught = tokensInRegion(region).filter((t) => t.actor && t.actor.uuid !== actor.uuid);
  const rows = caught.map((t) => ({ uuid: t.actor.uuid, name: t.name, isVehicle: t.actor.type === "vehicle" }));
  if (!rows.length) await deleteRegionByUuid(region.uuid);   // caught no one → no apply step, clean up now
  const cardData = { weaponName: weapon.name, caught: rows, hasCaught: rows.length > 0, damageType: eff.damageType };
  const content = await renderTemplate("systems/better-dh2e/templates/chat/spray-card.hbs", cardData);
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }), content,
    flags: { [NS]: { kind: "spray", actorUuid: actor.uuid, weaponId: weapon.id, weaponUuid: weapon.uuid, regionUuid: rows.length ? region.uuid : null,
      caughtUuids: rows.map((r) => r.uuid), damageType: eff.damageType } },
  });
}

async function rollSuppressingFire(actor, weapon, mode) {
  const token = actor.getActiveTokens()[0];
  if (!token) { ui.notifications.warn("The attacker needs a token on the scene."); return; }
  // Suppressive Fire uses the SELECTED auto-burst mode — forbid any non-auto mode (e.g. a normal attack).
  if (mode !== "semiAuto" && mode !== "fullAuto") {
    ui.notifications.warn("Select Semi- or Full-Auto Burst to use Suppressive Fire."); return;
  }
  const rof = weapon.system.rateOfFire?.[BDH.attackTypes[mode].rof] || 0;   // semi → "short", full → "long"
  if (!rof) { ui.notifications.warn(`This weapon can't fire ${mode === "fullAuto" ? "full" : "semi"}-auto.`); return; }
  const angle = mode === "fullAuto" ? 45 : 30;
  const wpPenalty = mode === "fullAuto" ? -20 : -10;
  const usesAmmo = weaponClassFlags(weapon.system.weaponClass).usesAmmo;
  if (usesAmmo && (weapon.system.clip?.value ?? 0) < rof) { ui.notifications.warn(`Needs ${rof} rounds.`); return; }
  if (!canPlaceRegions()) { ui.notifications.warn(NO_CONE); return; }
  const region = await aimCone(token, Number(weapon.system.range) || 10, angle);
  if (!region) return;
  if (usesAmmo) await weapon.update({ "system.clip.value": weapon.system.clip.value - rof });
  const caught = tokensInRegion(region).filter((t) => t.actor && t.actor.uuid !== actor.uuid);
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }),
    content: await renderTemplate("systems/better-dh2e/templates/chat/suppress-wp-card.hbs", {
      weaponName: weapon.name, hasCaught: caught.length > 0,
      caught: caught.map((t) => ({ uuid: t.actor.uuid, name: t.name })), wpPenalty,
    }),
    flags: { [NS]: { kind: "suppressWP", wpPenalty } },
  });
  // Attacker's suppressing BS test (−20). Success → random burst hits, capped by RoF.
  const bsRoll = await new Roll("1d100").evaluate();
  const res = evaluateTest({ base: actor.system.characteristics.ballisticSkill.total, modifier: -20, roll: bsRoll.total });
  // Unnatural BS adds ceil(unnatural/2) extra DoS on a hit (0 on a miss → effDeg = raw DoF).
  const effDeg = res.degrees + (res.success ? unnaturalDoSBonus(actor.system.characteristics.ballisticSkill.unnatural) : 0);
  // BS result card — always printed (success or failure), with the roll.
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor }), rolls: [bsRoll],
    content: `<div class="bdh-card bdh-attack-card ${res.success ? "ok" : "fail"}">`
      + `<div class="bdh-card-head"><span class="t">${weapon.name} <span class="arrow">&mdash;</span> Suppressing Fire</span><span class="sub">BS &minus;20</span></div>`
      + `<div class="bdh-card-stats">`
      +   `<div class="bdh-stat"><b>${actor.system.characteristics.ballisticSkill.total}</b><span>Target</span></div>`
      +   `<div class="bdh-stat"><b>&minus;20</b><span>Modifier</span></div>`
      +   `<div class="bdh-stat rolled"><b>${bsRoll.total}</b><span>Rolled</span></div>`
      + `</div>`
      + `<div class="bdh-card-result ${res.success ? "ok" : "fail"}">${res.success ? "Hit" : "Miss"}`
      +   (effDeg ? `<span class="bdh-dos-pips">${"<i></i>".repeat(effDeg)}</span>` : "")
      +   `<span class="deg">${effDeg} ${effDeg === 1 ? "Degree" : "Degrees"} of ${res.success ? "Success" : "Failure"}</span>`
      + `</div></div>`,
  });
  if (res.success && caught.length) {
    // p. 224: one hit, plus an extra per two further degrees of success — the extras come from
    // the degrees beyond the first, matching computeHits' dosPer-2 shape.
    const nHits = Math.min(1 + Math.floor((effDeg - 1) / 2), rof);
    const locs = locationSequence(hitLocation(bsRoll.total), nHits);   // burst locations
    const byTarget = {};
    for (const loc of locs) {
      const idx = ((await safeRoll(`1d${caught.length}`, "random target"))?.total ?? 1) - 1;   // Foundry RNG
      const t = caught[Math.max(0, Math.min(idx, caught.length - 1))];
      (byTarget[t.actor.uuid] ??= { name: t.name, locations: [] }).locations.push(loc);
    }
    const rows = Object.entries(byTarget).map(([uuid, v]) => ({
      uuid, name: v.name, locs: v.locations.map((l) => BDH.hitLocationLabels[l]).join(", "), locKeys: v.locations,
    }));
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }),
      content: await renderTemplate("systems/better-dh2e/templates/chat/suppress-hit-card.hbs", { weaponName: weapon.name, rows, dos: effDeg }),
      flags: { [NS]: { kind: "suppressHit", actorUuid: actor.uuid, weaponId: weapon.id, weaponUuid: weapon.uuid, hits: rows.map((r) => ({ uuid: r.uuid, locKeys: r.locKeys })) } },
    });
  }
  await deleteRegionByUuid(region.uuid);   // existing line — keep it AFTER the BS/hit block
}

async function rollSuppressWP(message, uuid) {
  const target = uuid ? await fromUuid(uuid) : null;
  if (!target) { ui.notifications.warn("Token not found."); return; }
  if (await autoPassIfVehicle(target, "Suppressing Fire")) return;   // a vehicle has no Willpower to test
  const pen = message.flags[NS]?.wpPenalty ?? 0;
  const label = `Willpower (Suppressing — ${target.name})`;
  const choice = await promptTest({ title: label, defaultModifier: `${pen}` });
  if (!choice) return null;
  return performTest(target, { label, base: target.system.characteristics.willpower.total, modifier: choice.modifier, characteristic: "willpower" });
}

async function applySuppressPinned(message, html) {
  const checked = [...html.querySelectorAll(".bdh-pin-hit:checked")].map((c) => c.dataset.uuid);
  const names = [];
  for (const uuid of checked) {
    const a = await fromUuid(uuid);
    if (a && !a.statuses?.has?.("pinned")) { await a.toggleStatusEffect("pinned", { active: true }); names.push(a.name); }
  }
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker(), content: `<div class="bdh-card"><header class="bdh-card-head">Pinned: ${names.join(", ") || "none"}</header></div>` });
}

async function rollSuppressEvade(message, uuid) {
  const target = uuid ? await fromUuid(uuid) : null;
  if (!target) { ui.notifications.warn("Token not found."); return; }
  if (target.type === "vehicle") return rollJink(target);   // as rollEvade: a vehicle's evade is its driver's Jink
  const label = `Evade (Suppressing — ${target.name})`;
  const choice = await promptTest({ title: label, defaultModifier: "+0" });
  if (!choice) return null;
  // Dodge base — matches rollEvade: Agility total + skill rank bonus (untrained = -20) + condition mods (e.g. Prone -20).
  const modifier = parseInt(String(choice.modifier).replace(/[^-\d]/g, ""), 10) || 0;
  const evadeCondMod = battlemapEnabled() ? evadeConditionModifier(target.statuses) : 0;
  const dodge = target.system.skills.dodge;
  const base = target.system.characteristics.agility.total + (BDH.skillRanks[dodge.rank] ?? -20);
  return performTest(target, { label, base, modifier: modifier + evadeCondMod, characteristic: "agility" });
}

async function applySuppressDamage(message, uuid) {
  const f = message.flags[NS];
  const attacker = await fromUuid(f.actorUuid);
  const weapon = await resolveWeapon(attacker, f);
  const hit = (f.hits ?? []).find((h) => h.uuid === uuid);
  const target = await fromUuid(uuid);
  if (!weapon || !hit || !target) { ui.notifications.warn("Hit/weapon/target not found."); return; }
  const eff = effectiveWeapon(weapon.system);
  const qualities = eff.qualities;
  const penBase = Number((await safeRoll(String(eff.penetration || "0"), "penetration"))?.total) || 0;
  const penetration = effectivePenetration(penBase, { qualities, dos: 0, success: true, closeRange: false });
  const primitiveX = primitiveValue(qualities), provenX = provenValue(qualities);
  // Multi-hit on this target: let the GM drop hits mitigated by talents (latest drop first).
  let locKeys = hit.locKeys ?? [];
  if (locKeys.length > 1) {
    const n = locKeys.length;
    const pick = await DialogV2.prompt({
      window: { title: `${target.name} — Suppressing hits` },
      content: `<div class="form-group"><label>How many hits?</label><select name="hits">${Array.from({ length: n }, (_, i) => `<option value="${n - i}">${n - i}</option>`).join("")}</select></div>`,
      ok: { label: "Apply", callback: (e, b) => new foundry.applications.ux.FormDataExtended(b.form).object.hits },
      rejectClose: false,
    });
    if (pick == null) return;
    locKeys = locKeys.slice(0, Number(pick) || n);
  }
  // Tainted applies to suppressing hits like any other hit this weapon lands (Enemies Beyond p. 40).
  const taintedDmg = taintedBonus(qualities, corruptionBonus(attacker?.system?.corruption));
  const suppressBase = taintedDmg ? `${eff.damage} + ${taintedDmg}` : eff.damage;
  const lines = [];
  const effs = [];   // effective damage per hit — a horde's Magnitude loss is counted from these
  for (const loc of locKeys) {
    const roll = await safeRoll(weaponDamageFormula(qualities, suppressBase), "weapon damage");
    if (!roll) continue;
    let delta = 0; for (const d of roll.dice) for (const r of d.results) if (r.active) delta += transformDamageDie(r.result, { primitiveX, provenX }) - r.result;
    const dealt = await applyHitToToken(target, { damageTotal: roll.total + delta, penetration, damageType: eff.damageType, qualities, location: loc });
    effs.push(dealt);
    lines.push(`${BDH.hitLocationLabels[loc] ?? loc}: ${dealt}`);
  }
  // applyHitToToken writes nothing to a horde (it has no Wounds) and leaves the Magnitude write to
  // its caller. applySpray, the blast branch and applyDamage all do it; this path did not, so the
  // card listed the hits and the horde's Magnitude never moved.
  if (target.type === "horde") {
    const devX = homebrewQualitiesEnabled() ? devastatingValue(qualities) : 0;
    const loss = hordeMagnitudeLossTotal(effs, devX);
    const mag = Math.max(0, (target.system.magnitude ?? 0) - loss);
    if (loss) await target.update({ "system.magnitude": mag });
    lines.push(`Magnitude −${loss}${devX ? ` (incl. Devastating ${devX}/hit)` : ""}`);
  }
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: target }),
    content: `<div class="bdh-card"><header class="bdh-card-head">${target.name} takes suppressing hits</header><div class="bdh-card-line">${lines.join("<br>")}</div></div>` });
}

export async function rollAttack(actor, weaponId, { weapon: weaponOverride = null } = {}) {
  const weapon = weaponOverride ?? actor.items.get(weaponId);
  if (!weapon) return null;
  const eff = effectiveWeapon(weapon.system);

  const isSpray = eff.qualities.some((q) => q.key === "spray");
  if (battlemapEnabled() && isSpray) return rollSpray(actor, weapon);

  // Tile-aimed blast: with a Blast weapon on a battlemap and nothing targeted, the player aims a
  // point before the dialog — which lets the range band below measure to it, and stops the player
  // aiming after they already know whether they hit. Esc aborts the whole attack, no ammo spent.
  // Only a POINT is kept: Maximal's +2 radius is chosen in the dialog, so the real Region cannot be
  // built until afterwards.
  let aimPoint = null;
  const blastQuality = eff.qualities.find((q) => q.key === "blast");
  const aimRadius = Number(blastQuality?.value) || 0;
  // Radius must be > 0: resolveAttack's placement block is gated on `blastX > 0`, so aiming a
  // Blast(0) weapon would cost the player an invisible preview and then place nothing.
  // canvas?.ready guards a theatre-of-mind session (or an attack fired before the canvas finishes
  // loading): placeBlastRegion dereferences canvas.dimensions/canvas.regions directly and would
  // throw. Skipping the aim step here falls through to the pre-change path (normal dialog, no
  // blast centre) instead of throwing or silently aborting the attack.
  // canvas.regions?.placeRegion is v14-only — it does not exist on v13, which system.json still
  // supports. Feature-detecting it keeps a v13 world on the pre-branch behaviour (ordinary attack,
  // no template) instead of throwing mid-gesture with every window minimised.
  if (battlemapEnabled() && canvas?.ready && typeof canvas.regions?.placeRegion === "function"
      && aimRadius > 0 && !game.user.targets.first()) {
    const minimized = [];
    for (const app of foundry.applications.instances.values()) {
      if (app.rendered && !app.minimized) { await app.minimize(); minimized.push(app); }
    }
    // try/finally: any rejection from placeBlastRegion (no Region-create permission, canvas torn
    // down mid-gesture, …) must still restore the minimised windows rather than leaving the whole
    // UI hidden with no attack to show for it.
    try {
      const preview = await placeBlastRegion(aimRadius);
      if (!preview) return null;                       // cancelled — nothing placed, no ammo spent
      // shape is guarded (not just optional-chained) so a malformed/empty shapes array can never
      // throw between the Region document existing and its delete below — that would orphan the
      // preview circle on the map.
      const shape = preview.shapes?.[0];
      if (shape) aimPoint = { x: shape.x, y: shape.y };
      await preview.delete();          // keep the point, not the preview; direct delete, no uuid round-trip
    } finally {
      for (const app of minimized) await app.maximize?.();
    }
  }

  const isMelee = weapon.system.weaponClass === "melee";
  const isRanged = !isMelee;
  const charKey = isMelee ? "weaponSkill" : "ballisticSkill";

  // Build option HTML for selects.
  // Ranged weapons can only fire in a mode whose RoF is > 0: single↔single, semi↔short, full↔long.
  // (Safety net: a ranged weapon with NO RoF configured at all — 0/0/0 — still fires single shots.)
  const rof = weapon.system.rateOfFire ?? {};
  const rofConfigured = ((rof.single || 0) + (rof.short || 0) + (rof.long || 0)) > 0;
  const rofAllows = (k) => {
    if (isMelee) return true;
    if (k === "semiAuto") return (rof.short || 0) > 0;
    if (k === "fullAuto") return (rof.long || 0) > 0;
    if (k === "standard" || k === "calledShot") return (rof.single || 0) > 0 || !rofConfigured;
    return true;
  };
  const typeOpts = Object.entries(BDH.attackTypes)
    .filter(([k, t]) => (t.scope === "any" || t.scope === (isMelee ? "melee" : "ranged"))
      && !(k === "lightning" && (hasUnwieldy(eff.qualities) || hasUnbalanced(eff.qualities)))
      // p.149 bars Spray weapons from Called Shot actions outright, on grounds of their spread.
      // Only reachable with the battlemap off — with it on, rollSpray takes
      // over before this dialog is built.
      && !(k === "calledShot" && isSpray)
      && rofAllows(k))
    .map(([k, t]) => `<option value="${k}">${t.label}</option>`)
    .join("");

  const aimOpts = Object.entries(BDH.aimOptions)
    .map(([k, a]) => `<option value="${k}">${a.label}</option>`)
    .join("");

  const targetTok = game.user.targets.first() ?? null;

  let defaultRange = "normal";
  let measuredDistance = null;
  if (isRanged && battlemapEnabled() && (weapon.system.range ?? 0) > 0) {
    const attackerTok = actor.getActiveTokens?.()[0] ?? canvas.tokens?.controlled?.[0] ?? null;
    const measureTo = targetTok && targetTok.scene?.id === attackerTok?.scene?.id ? targetTok.center : aimPoint;
    if (measureTo && attackerTok) {
      // v13/v14 grid measurement from the shooter to the target token, or to the aimed point.
      const path = canvas.grid.measurePath([attackerTok.center, measureTo]);
      measuredDistance = Math.round(path?.distance ?? path ?? 0);
      // NOTE (deferred): if the attacker is engaged in melee, Point-Blank should NOT apply.
      // Requires melee-engagement tracking (Foundry statuses/conditions) — a later battlemap piece.
      defaultRange = rangeBand(measuredDistance, weapon.system.range);
    }
  }

  const rangeOpts = Object.entries(BDH.rangeOptions)
    .map(([k, r]) => `<option value="${k}"${k === defaultRange ? " selected" : ""}>${r.label}</option>`)
    .join("");

  const locOpts = Object.entries(BDH.hitLocationLabels)
    .map(([k, l]) => `<option value="${k}">${l}</option>`)
    .join("");

  const charShort = BDH.characteristics[charKey].short;
  const maximalRow = isRanged && hasMaximal(eff.qualities)
    ? `<div class="form-group"><label>Maximal (×3 ammo)</label><input type="checkbox" name="maximal"/></div>` : "";

  // Target-condition row and self-condition row for the dialog display (the to-hit modifier itself is
  // computed in resolveAttack, so it stays correct on Fate rerolls too).
  let targetCondRow = "", selfCondRow = "";
  if (battlemapEnabled()) {
    if (targetTok?.actor) {
      const cmods = targetAttackModifiers(targetTok.actor.statuses, isMelee, defaultRange);
      const parts = cmods.map((m) => `${m.label} (${m.mod > 0 ? "+" : ""}${m.mod})`);
      // Helpless isn't a numeric mod (melee auto-hit + doubled dice) — surface it in the row.
      if (isMelee && targetTok.actor.statuses?.has?.("helpless")) parts.unshift("Helpless (auto-hit, ×2 dice)");
      if (parts.length) targetCondRow = `<div class="form-group"><label>Target has</label><span class="bdh-target-cond">${parts.join(", ")}</span></div>`;
    }
    const smods = selfAttackModifiers(actor.statuses, isMelee);
    if (smods.length) selfCondRow = `<div class="form-group"><label>You have</label><span class="bdh-self-cond">${smods.map((m) => `${m.label} (${m.mod > 0 ? "+" : ""}${m.mod})`).join(", ")}</span></div>`;
  }

  // Target Size row — always shown when the target's size is not Average (4).
  let targetSizeRow = "";
  if (targetTok?.actor) {
    const sz = targetTok.actor.system?.size ?? 4;
    const m = sizeToHitModifier(sz);
    if (m !== 0) targetSizeRow = `<div class="form-group"><label>Target Size</label><span class="bdh-target-size">${BDH.sizes[sz]} (${m > 0 ? "+" : ""}${m})</span></div>`;
  }

  const dialogContent = `
    ${targetSizeRow}
    ${targetCondRow}
    ${selfCondRow}
    <div class="form-group"><label>Modifier</label><input type="text" name="modifier" value="+0"/></div>
    <div class="form-group"><label>Aim</label><select name="aim">${aimOpts}</select></div>
    <div class="form-group"><label>Attack Type</label><select name="attackType">${typeOpts}</select></div>
    ${isRanged && measuredDistance != null ? `<div class="form-group"><label>Range to Target</label><span class="bdh-measured">${measuredDistance} m</span></div>` : ""}
    ${isRanged ? `<div class="form-group"><label>Range</label><select name="range">${rangeOpts}</select></div>` : ""}
    <div class="form-group" id="bdh-cs-row" style="display:none"><label>Called-Shot Location</label><select name="calledShotLocation">${locOpts}</select></div>
    ${maximalRow}`;

  const renderFn = (event, dialog) => {
    const root = dialog.element;
    const sel = root.querySelector('[name="attackType"]');
    const row = root.querySelector('#bdh-cs-row');
    if (sel && row) {
      const toggle = () => { row.style.display = sel.value === "calledShot" ? "" : "none"; };
      sel.addEventListener("change", toggle);
      toggle();
    }
    // Maximal adds +10m to the weapon's range — re-suggest the range band from the measured
    // distance when toggled (the GM's manual selection afterwards still wins).
    const maxBox = root.querySelector('[name="maximal"]');
    const rangeSel = root.querySelector('[name="range"]');
    if (maxBox && rangeSel && measuredDistance != null) {
      maxBox.addEventListener("change", () => {
        const r = (Number(weapon.system.range) || 0) + (maxBox.checked ? 10 : 0);
        rangeSel.value = rangeBand(measuredDistance, r);
      });
    }
  };

  // Add a "Suppressive Fire" button when on the battlemap and the weapon can semi/full-auto.
  // Semi-auto uses the weapon's "short" RoF, full-auto its "long" RoF (per BDH.attackTypes).
  const canSuppress = battlemapEnabled() && isRanged
    && ((weapon.system.rateOfFire?.[BDH.attackTypes.semiAuto.rof] || 0) > 0
      || (weapon.system.rateOfFire?.[BDH.attackTypes.fullAuto.rof] || 0) > 0);

  let choice;
  if (canSuppress) {
    choice = await DialogV2.wait({
      window: { title: `${weapon.name} — Attack (${charShort})` },
      content: dialogContent,
      rejectClose: false,
      render: renderFn,
      buttons: [
        {
          action: "attack",
          label: "Attack",
          default: true,
          callback: (event, button) => ({ ...new foundry.applications.ux.FormDataExtended(button.form).object, action: "attack" }),
        },
        {
          action: "suppress",
          label: "Suppressive Fire",
          callback: (event, button) => ({ ...new foundry.applications.ux.FormDataExtended(button.form).object, action: "suppress" }),
        },
      ],
    });
  } else {
    choice = await DialogV2.prompt({
      window: { title: `${weapon.name} — Attack (${charShort})` },
      content: dialogContent,
      rejectClose: false,
      render: renderFn,
      ok: {
        label: "Attack",
        callback: (event, button) => new foundry.applications.ux.FormDataExtended(button.form).object
      }
    });
  }
  if (!choice) return null;
  if (choice.action === "suppress") return rollSuppressingFire(actor, weapon, choice.attackType);
  return resolveAttack(actor, weapon, choice, { consumeAmmo: true, aimPoint });
}

/**
 * Resolution body for an attack: 1d100 → DoS → hits/locations/jam → attack chat card.
 * Separated from rollAttack so Fate rerolls can invoke it without re-showing the dialog.
 * @param {Actor} actor
 * @param {Item} weapon
 * @param {object} choice   — the FormData object from the attack dialog
 * @param {object} [opts]
 * @param {boolean} [opts.consumeAmmo=true]  — set false to skip the clip deduction (Fate reroll)
 * @param {string|null} [opts.targetUuid]    — override live targets (Fate reroll re-targets original)
 * @param {boolean} [opts.replay=false]      — a Fate reroll / "+1 DoS" of an earlier card: the target is
 *   that card's (opts.targetUuid, possibly null = it had none), never the user's current live target
 * @param {boolean} [opts.fieldTested=false] — on a replay: the target's force field has already been
 *   tested for THIS attack (a field is tested once per attack, not once per roll of the dice)
 * @param {string|null} [opts.targetName]    — override live target name
 * @param {{x: number, y: number}|null} [opts.aimPoint]  — blast centre when no token is targeted
 * @returns {Promise<ChatMessage|null>}
 */
export async function resolveAttack(actor, weapon, choice, opts = {}) {
  const { consumeAmmo = true, fixedRoll = null, dosBonus = 0 } = opts;
  // Whoever the user has targeted RIGHT NOW. A replay never consults it: rerolling an untargeted
  // attack used to adopt the current target — its size and condition modifiers, its force field,
  // and its name on the new card.
  const liveFirst = opts.replay ? null : (game.user.targets.first() ?? null);

  // Recompute setup-scope locals (needed whether called from rollAttack or a reroll)
  const eff = effectiveWeapon(weapon.system);
  const isMelee = weapon.system.weaponClass === "melee";
  const isRanged = !isMelee;
  const charKey = isMelee ? "weaponSkill" : "ballisticSkill";
  const charShort = BDH.characteristics[charKey].short;
  const storm = hasStorm(eff.qualities);
  const maximal = isRanged && !!choice.maximal;

  // Target-condition + self-condition to-hit modifiers — resolved here (from the live target or the
  // reroll's stored target) so they apply on the normal path AND on Fate rerolls.
  const condTarget = opts.targetUuid ? fromUuidSync(opts.targetUuid) : (liveFirst?.actor ?? null);
  let conditionMod = 0;
  if (battlemapEnabled()) {
    if (condTarget) conditionMod += targetAttackModifiers(condTarget.statuses, isMelee, choice.range).reduce((s, m) => s + m.mod, 0);
    conditionMod += selfAttackModifiers(actor.statuses, isMelee).reduce((s, m) => s + m.mod, 0);
  }

  // Size modifier vs the target — always active, not battlemap-gated.
  const sizeMod = condTarget ? sizeToHitModifier(condTarget.system?.size ?? 4) : 0;

  // Combine modifiers, clamped ±60
  const at = BDH.attackTypes[choice.attackType];
  const stormHail = storm && at.hits?.mode === "multi";   // Storm only doubles automatic fire, never a single shot
  const aimMod = hasInaccurate(eff.qualities) ? 0 : (BDH.aimOptions[choice.aim]?.mod ?? 0);
  const rangeMod = isRanged ? (BDH.rangeOptions[choice.range]?.mod ?? 0) : 0;
  const manual = parseInt(String(choice.modifier).replace(/[^-\d]/g, ""), 10) || 0;
  const aiming = choice.aim !== "none";
  const qualMod = qualityToHitMod(eff.qualities, { aiming, isRanged });
  const gearMod = eff.attackMod;   // installed mods + loaded ammo
  const craftMod = isMelee ? meleeCraftToHit(weapon.system.craftsmanship) : 0;
  const scatterMod = scatterToHit(eff.qualities, choice.range);
  const rawModifier = manual + aimMod + rangeMod + at.mod + qualMod + gearMod + craftMod + scatterMod + conditionMod + sizeMod;
  const base = actor.system.characteristics[charKey].total;

  // Ammo check — block if clip is too low; compute rounds consumed for this attack type
  const usesAmmo = weaponClassFlags(weapon.system.weaponClass).usesAmmo;
  const twinLinked = isRanged && hasTwinLinked(eff.qualities);   // two barrels: ×2 ammo, +20 to hit, +1 hit at 2+ DoS
  const rounds = (at.rof ? (weapon.system.rateOfFire?.[at.rof] || 1) : (weapon.system.rateOfFire?.single || 1)) * (maximal ? 3 : 1) * (stormHail ? 2 : 1) * (twinLinked ? 2 : 1);
  // Only gate on ammo when we'd actually consume it — a Fate reroll re-resolves the same (already-fired) shot.
  if (consumeAmmo && usesAmmo && (weapon.system.clip?.value ?? 0) < rounds) {
    ui.notifications.warn(`Not enough ammo: needs ${rounds}, ${weapon.system.clip?.value ?? 0} in the clip.`);
    return null;
  }

  // Roll and evaluate
  const roll = fixedRoll != null ? { total: fixedRoll } : await new Roll("1d100").evaluate();
  const result = evaluateTest({ base, modifier: rawModifier, roll: roll.total });
  // evaluateTest returns: { base, modifier (clamped), target, roll, success, degrees }
  let { success, degrees, target, modifier } = result;

  // Degrees of success (0 on failure). Unnatural WS/BS adds ceil(unnatural/2) extra DoS on a hit
  // (rare on attackers, but RAW: any test using an unnatural characteristic).
  const unnaturalDoS = unnaturalDoSBonus(actor.system.characteristics[charKey]?.unnatural);
  let dos = success ? degrees + dosBonus + unnaturalDoS : 0;

  // Helpless target: melee attacks auto-succeed with DoS = attacker WS bonus
  const vsHelpless = isMelee && battlemapEnabled() && (condTarget?.statuses?.has?.("helpless") ?? false);
  if (vsHelpless) {
    success = true;
    dos = actor.system.characteristics.weaponSkill.bonus ?? 0;   // DoS = attacker WS bonus
  }

  // Effective penetration (Lance scales with DoS; Melta doubles at close range)
  // Force: a psyker (PR>0) wielding a Force weapon adds their Psy Rating to damage AND penetration.
  const forcePR = (hasForce(eff.qualities) && (actor.system.psyRating ?? 0) > 0) ? actor.system.psyRating : 0;
  const penetration = effectivePenetration((eff.penetration ?? 0) + (maximal ? 2 : 0) + forcePR, {
    qualities: eff.qualities,
    dos,
    success,
    closeRange: ["pointBlank", "short"].includes(choice.range)
  });

  // RoF cap
  const rofCap = at.rof ? (weapon.system.rateOfFire?.[at.rof] || 1) : Infinity;

  // Hit count and locations
  const hordeTarget = (opts.targetUuid ? fromUuidSync(opts.targetUuid) : (liveFirst?.actor ?? null));
  const tgtIsHorde = hordeTarget?.type === "horde";
  const tgtIsVehicle = hordeTarget?.type === "vehicle";
  const blastWeapon = eff.qualities.some((q) => q.key === "blast");   // blast resolves horde hits in the blast flow, not the direct hit
  let nHits = success ? computeHits(at, dos, stormHail ? Infinity : rofCap) : 0;
  if (stormHail && success) nHits = Math.min(nHits * 2, rofCap);
  if (success) nHits += twinLinkedExtraHits(eff.qualities, dos);   // Twin-Linked: the second barrel's hit sits on top of the RoF cap
  if (success && tgtIsHorde && !blastWeapon) nHits += hordeExtraHits(eff.damageType, eff.qualities);   // additive extras vs hordes
  const firstLoc = at.calledShot ? choice.calledShotLocation : hitLocation(roll.total);
  // Vehicle hit locations: first hit = reversed roll on the vehicle table; extra hits = fresh d100 rolls.
  let locs;
  if (!success) locs = [];
  else if (tgtIsHorde) locs = Array(nHits).fill("body");
  else if (tgtIsVehicle) {
    locs = [vehicleHitLocation(reverseD100(roll.total))];
    for (let i = 1; i < nHits; i++) locs.push(vehicleHitLocation((await safeRoll("1d100", "vehicle hit location"))?.total ?? 50));
  } else locs = locationSequence(firstLoc, nHits);

  // Jam / overheat check. RAW: single shots jam on 96+, semi/full-auto on 94+. Overheats weapons
  // never jam — they overheat on a natural 91+ instead (regardless of hit/miss; Best never overheats).
  const isAuto = isRanged && (choice.attackType === "semiAuto" || choice.attackType === "fullAuto");
  const overheatsWeapon = isRanged && hasOverheats(eff.qualities);
  const overheated = overheatsWeapon && weapon.system.craftsmanship !== "best" && roll.total >= 91;
  const jammed = !overheatsWeapon
    && checkJam(roll.total, success, isRanged, effectiveJamFloor(eff.qualities, weapon.system.craftsmanship, { auto: isAuto }));

  // Scatter flat damage modifier (range-based; 0 for melee or no Scatter quality)
  const scatterDmg = scatterDamage(eff.qualities, choice.range);

  // Target token — opts override takes precedence (Fate reroll), else read live targets
  const liveTarget = opts.targetUuid ? null : liveFirst;
  const targetUuid = opts.targetUuid ?? liveTarget?.actor?.uuid ?? null;
  // Force field: tested once per ATTACK, when a target with an active field is hit. Spending Fate
  // re-rolls the attack TEST, not the field, so across a chain of rerolls the field is tested the
  // first time the attack hits and never again: a miss rerolled into a hit tests it; a hit rerolled
  // into another hit does not get a second roll (nor a second chance to overload). The card's
  // reroll payload carries `fieldTested` so the chain remembers.
  const fieldActor = liveTarget?.actor ?? (opts.targetUuid ? fromUuidSync(opts.targetUuid) : null);
  const testField = success && !!fieldActor && !opts.fieldTested && fixedRoll == null;
  const fieldTested = !!opts.fieldTested || testField;
  const targetName = opts.targetName ?? liveTarget?.name ?? null;

  // Build hits array for the card and flags
  const locLabel = (loc) => (tgtIsVehicle ? VEHICLE_LOCATION_LABELS[loc] : BDH.hitLocationLabels[loc]) ?? loc;
  const hits = locs.map((loc, i) => ({ index: i, location: loc, label: locLabel(loc) }));

  // Blast(X) — place a circle Region on the target, scatter on miss
  let blastFlags = null, blastCaughtNames = "";
  const blastQuality = eff.qualities.find((q) => q.key === "blast");
  const blastX = blastQuality ? (Number(blastQuality.value) || 0) + (maximal ? 2 : 0) : 0;   // Maximal: +2 Blast
  // Resolve target token PLACEABLE (not just actor): liveTarget is already the Token placeable on live path;
  // on Fate-reroll path (opts.targetUuid set, liveTarget null), derive from game.user.targets or the actor.
  const targetToken = liveTarget ?? (opts.targetUuid
    ? (game.user.targets.first()?.actor?.uuid === opts.targetUuid
        ? game.user.targets.first()
        : fromUuidSync(opts.targetUuid)?.getActiveTokens?.()[0] ?? null)
    : null);
  // Centre: the point the player aimed at when nothing was targeted, or the targeted token.
  // aimPoint must win: it is only ever set on the tile-aimed path (nothing was targeted when the
  // aim step ran), and a Fate reroll of that attempt carries it forward while targetToken can pick
  // up whatever the rerolling user happens to have targeted live (see finding 1). On every targeted
  // path opts.aimPoint is null, so this falls through to targetToken?.center unchanged.
  const blastCentre = opts.aimPoint ?? targetToken?.center ?? null;
  if (battlemapEnabled() && blastX > 0 && blastCentre) {
    let { x, y } = blastCentre;
    if (!success) {                                   // MISS → scatter 1d5 squares in a 1d10 direction
      const dist = (await safeRoll("1d5", "scatter distance"))?.total ?? 1;
      const dir = (await safeRoll("1d10", "scatter direction"))?.total ?? 1;
      const off = scatterOffset(dir, dist, canvas.dimensions.size);   // size = pixels per square
      x += off.dx;
      y += off.dy;
    }
    // A blast catches whoever is within its radius of the impact — up and down as well as sideways.
    // Aimed at a token, the impact is at that token's height; aimed at a bare tile (aimPoint) there
    // is no height to go on, so the template spans every elevation and the GM rules on the rest.
    const tokenElevation = targetToken?.document?.elevation;
    const elevation = !opts.aimPoint && Number.isFinite(tokenElevation) ? tokenElevation : null;
    const region = await createBlastRegion(canvas.scene, x, y, blastX, { elevation });
    const caughtToks = tokensInRegion(region);
    if (caughtToks.length) {
      blastFlags = { blast: blastX, regionUuid: region.uuid, caughtUuids: caughtToks.map((t) => t.actor.uuid), scattered: !success };
      blastCaughtNames = caughtToks.map((t) => t.name).join(", ");
    } else {
      await deleteRegionByUuid(region.uuid);   // scattered into empty space → no damage step, clean up now
    }
  }

  // Cover approach side (Phase 2b): which face of the target's cell the shot crossed. Computed here (both
  // tokens are known) and consumed at Apply Damage. Ranged only; needs both tokens on the same scene.
  const attackerToken = actor.getActiveTokens?.()[0] ?? canvas.tokens?.controlled?.[0] ?? null;
  const coverApproach = (isRanged && attackerToken?.center && targetToken?.center
    && attackerToken.scene?.id === targetToken.scene?.id)
    ? facingFromDelta(attackerToken.center.x - targetToken.center.x, attackerToken.center.y - targetToken.center.y)
    : null;

  // Vehicle armour facing: which side the shot strikes, from attacker→vehicle delta rotated by the
  // vehicle's facing (melee + ranged). Auto-suggested at the shot; the GM can override on Roll Damage.
  const vehFacing = tgtIsVehicle ? Number(targetToken?.document?.getFlag?.(NS, "facing") ?? 0) || 0 : 0;
  const vehSide = (tgtIsVehicle && attackerToken?.center && targetToken?.center
    && attackerToken.scene?.id === targetToken.scene?.id)
    ? armourSideFromAttack(attackerToken.center.x - targetToken.center.x, attackerToken.center.y - targetToken.center.y, vehFacing)
    : null;

  // Message flags (namespace "better-dh2e")
  const flags = {
    [NS]: {
      type: "attack",
      actorUuid: actor.uuid,
      weaponId: weapon.id,
      weaponUuid: weapon.uuid,
      isRanged,
      maximal,
      penetration,
      damageType: eff.damageType,
      damageFormula: eff.damage,
      qualities: eff.qualities,
      aiming,
      attackType: choice.attackType,
      dos,
      targetUuid,
      targetName,
      coverApproach,
      tgtIsVehicle,
      vehSide,
      hits,
      success,
      jammed,
      overheated,
      scatterDmg,
      helpless: vsHelpless,
      reroll: { kind: "attack", actorUuid: actor.uuid, weaponId: weapon.id, weaponUuid: weapon.uuid, choice, targetUuid, targetName, roll: roll.total, success, dosBonus, fieldTested,
        // A reroll re-throws at the same spot (re-aiming would leak the first result), and deletes
        // the Region this attempt placed. regionUuid is null when the blast caught nobody — that
        // Region was already deleted at placement time.
        aimPoint: opts.aimPoint ?? null, regionUuid: blastFlags?.regionUuid ?? null },
      ...(blastFlags ?? {})
    }
  };

  // Quality labels for the card
  const qualityLabels = eff.qualities
    .map((q) => `${CONFIG.BDH.qualities[q.key]?.label ?? q.key}${q.value ? ` (${q.value})` : ""}`)
    .join(", ");
  // Mods/Ammo note: surfaces gearMod's contribution to the to-hit total the same way qualMod's
  // contributing qualities are surfaced via attackNotes below (no separate numeric line on the card).
  const gearNote = gearMod ? `Mods/Ammo ${gearMod > 0 ? "+" : ""}${gearMod}` : "";

  // Render card template
  const modifierLabel = `${modifier >= 0 ? "+" : ""}${modifier}`;
  const stripMod = (s) => (s ?? "").replace(/\s[+−-]\d+$/, "");   // "Half Aim +10" -> "Half Aim"
  const aimLabel = stripMod(BDH.aimOptions[choice.aim]?.label) || "No Aim";
  const rangeLabel = isRanged ? (stripMod(BDH.rangeOptions[choice.range]?.label) || "Normal") : null;
  const content = await renderTemplate(CARD, {
    weaponName: weapon.name,
    charShort,
    target,
    modifier,
    modifierLabel,
    roll: roll.total,
    success,
    degrees: success ? dos : degrees,
    attackTypeLabel: at.label,
    aimLabel,
    rangeLabel,
    loadedAmmo: weapon.system.loadedAmmo?.name ?? "",
    hits,
    jammed,
    overheated,
    targetName,
    hasHits: nHits > 0,
    hitCount: nHits,
    multiHit: nHits > 1,
    // Show Roll Damage / Evade on a HIT, OR for a blast that caught targets even on a miss (scatter still lands).
    showActions: nHits > 0 || !!blastFlags,
    forceWeapon: forcePR > 0 && success,   // psyker can channel Force on a hit
    qualityLabels,
    attackNotes: [qualityNotes(eff.qualities, "attack", { maximal }), gearNote].filter(Boolean).join(" · "),
    dosBonus,
    helplessNote: vsHelpless ? "Automatic Hit (Helpless)" : null,
    blastCaught: blastCaughtNames || null,
    blastScattered: blastFlags?.scattered ?? false
  });

  // Create chat message (apply current roll mode)
  const messageData = {
    speaker: ChatMessage.getSpeaker({ actor }),
    content,
    flags
  };
  if (fixedRoll == null) messageData.rolls = [roll];
  ChatMessage.applyRollMode(messageData, "roll");
  const msg = await ChatMessage.create(messageData);
  // A jam marks the attacker's token. Marker only — no roll effects and no auto-clear (the player
  // clears it when they clear the jam), which is why weaponJammed is absent from condition-data.mjs.
  // Guarded: toggling an already-active status would clear it.
  if (jammed && !actor.statuses?.has?.("weaponJammed")) await actor.toggleStatusEffect("weaponJammed", { active: true });
  // Force field: a hit target with an equipped field auto-tests it (see `testField` above).
  if (testField) await rollForceField(fieldActor);
  // Deduct rounds after the message is created (jam still consumes); skip on rerolls
  if (consumeAmmo && usesAmmo) await weapon.update({ "system.clip.value": weapon.system.clip.value - rounds });
  return msg;
}
