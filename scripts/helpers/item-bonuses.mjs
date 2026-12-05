// scripts/helpers/item-bonuses.mjs — PURE. Item bonuses (cybernetics/gear/armour).
// One flag: `situational`. Unchecked = always-on (auto roll bonus for skills; persistent flat increase
// for characteristics). Checked = opt-in at roll: a skill's on that skill's rolls, a characteristic's
// on its own tests and on any skill rolled with it. No imports: each entry carries its own `kind`.

/** Flatten bonus entries from an actor's ACTIVE bonus-bearing items.
 *  Active = installed cybernetics, equipped armour, or any carried gear (owned ⇒ present).
 *  Stashed items are off the character's person and contribute nothing.
 *  Gear is situational-only: its entries are coerced to situational. */
export function gatherActiveBonusEntries(items) {
  const out = [];
  for (const it of items ?? []) {
    const type = it?.type;
    const sys = it?.system ?? {};
    const active = (type === "cybernetic" && sys.installed) || (type === "armour" && sys.equipped && !sys.stashed)
      || (type === "gear" && !sys.stashed) || (type === "trait");   // traits are inherent → always active while owned
    if (!active) continue;
    for (const b of sys.bonuses ?? []) {
      const base = { kind: b.kind, key: b.key, amount: Number(b.amount) || 0, sourceType: type, sourceName: it.name ?? "Item" };
      out.push({ ...base, situational: type === "gear" ? true : !!b.situational });
    }
  }
  return out;
}

/** Sum persistent characteristic increases per key: UNCHECKED characteristic bonuses from
 *  cybernetic/armour sources (gear is always situational, so excluded). */
const PERSISTENT_SOURCES = new Set(["cybernetic", "armour", "trait"]);   // gear is always situational

export function persistentCharacteristicBonuses(entries) {
  const totals = {};
  for (const e of entries ?? []) {
    if (e.kind !== "characteristic" || e.situational) continue;
    if (!PERSISTENT_SOURCES.has(e.sourceType)) continue;
    const amt = Number(e.amount) || 0;
    if (!e.key || !amt) continue;
    totals[e.key] = (totals[e.key] ?? 0) + amt;
  }
  return totals;
}

/** Sum per key of UNNATURAL characteristic bonuses (kind "unnatural") from persistent sources. */
export function persistentUnnaturalBonuses(entries) {
  const totals = {};
  for (const e of entries ?? []) {
    if (e.kind !== "unnatural") continue;
    if (!PERSISTENT_SOURCES.has(e.sourceType)) continue;
    const amt = Number(e.amount) || 0;
    if (!e.key || !amt) continue;
    totals[e.key] = (totals[e.key] ?? 0) + amt;
  }
  return totals;
}

/** Mutate `chars`: add unnatural-bonus points to each characteristic's `unnatural`, recompute bonus
 *  (= tens(total) + unnatural), and flag `boosted`. Runs BEFORE persistent flat bonuses so their
 *  bonus-recompute already sees the raised unnatural. Feeds the unnatural-DoS rule too. */
export function applyUnnaturalBonuses(chars, entries) {
  for (const [key, amt] of Object.entries(persistentUnnaturalBonuses(entries))) {
    const c = chars?.[key];
    if (!c) continue;
    c.unnatural = (c.unnatural ?? 0) + amt;
    c.bonus = Math.floor((c.total ?? 0) / 10) + c.unnatural;
    if (amt > 0) c.boosted = true;
  }
  return chars;
}

/** Mutate `chars` in place: add persistent increases to the characteristic total, recompute bonus,
 *  and flag `boosted` when the net increase is positive (drives the green display). */
export function applyPersistentBonuses(chars, entries) {
  const totals = persistentCharacteristicBonuses(entries);
  for (const [key, amt] of Object.entries(totals)) {
    const c = chars[key];
    if (!c) continue;
    c.total = (c.total ?? 0) + amt;
    c.bonus = Math.floor(c.total / 10) + (c.unnatural ?? 0);
    if (amt > 0) c.boosted = true;
  }
  return chars;
}

/** For a roll target (kind+key): situational = matching checked entries (any kind); auto = matching
 *  unchecked SKILL entries only (an unchecked characteristic is persistent, never a roll bonus). */
export function rollBonusesFor(entries, kind, key) {
  let auto = 0;
  const situational = [];
  (entries ?? []).forEach((e, i) => {
    if (e.kind !== kind || e.key !== key) return;
    const amt = Number(e.amount) || 0;
    if (!amt) return;
    if (e.situational) situational.push({ id: `b${i}`, label: `${e.sourceName} ${amt >= 0 ? "+" : ""}${amt}`, amount: amt });
    else if (e.kind === "skill") auto += amt;
  });
  return { auto, situational };
}

/** Everything a SKILL roll can draw on: the skill's own bonuses, then the situational bonuses of
 *  each characteristic it might be rolled with (the roll dialog lets the player pick one). Those
 *  carry `characteristic`, and count only on a roll that uses it — see appliedSituational. An
 *  always-on characteristic bonus is not here: the characteristic's total already holds it. */
export function skillRollBonuses(entries, skillKey, characteristicKeys) {
  const { auto, situational } = rollBonusesFor(entries, "skill", skillKey);
  for (const characteristic of characteristicKeys ?? []) {
    for (const s of rollBonusesFor(entries, "characteristic", characteristic).situational) situational.push({ ...s, characteristic });
  }
  return { auto, situational };
}

/** The offered situational bonuses that count on a roll: ticked, and not tied to a characteristic
 *  other than the one the roll used. */
export function appliedSituational(situational, tickedIds, characteristic) {
  return (situational ?? []).filter((s) => (tickedIds ?? []).includes(s.id) && (!s.characteristic || s.characteristic === characteristic));
}

/** Strength Bonus for a damage roll given a situational Strength-point delta: floor((total+delta)/10)+unnatural. */
export function effectiveStrengthBonus(total, unnatural, delta) {
  return Math.floor(((total ?? 0) + (delta ?? 0)) / 10) + (unnatural ?? 0);
}
