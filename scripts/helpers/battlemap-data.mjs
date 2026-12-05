// scripts/helpers/battlemap-data.mjs — battlemap helpers. All PURE except battlemapEnabled, which reads the setting.

/** DH2e range band for a measured distance (m) vs the weapon's range (m). Point-Blank (≤2m) takes priority. */
export function rangeBand(distance, weaponRange) {
  const r = weaponRange;
  if (distance <= 2) return "pointBlank";
  if (distance <= r / 2) return "short";
  if (distance <= r) return "normal";
  if (distance <= 2 * r) return "long";
  return "extreme";   // ≤3× and beyond → Extreme (out of normal range; GM adjudicates if it can fire)
}

/** Classify a moved distance (m) against the actor's move rates {half, full, charge, run}. */
export function classifyMovement(distance, rates) {
  if (distance <= (rates?.half ?? 0)) return "half";
  if (distance <= rates.full) return "full";
  if (distance <= rates.charge) return "charge";
  if (distance <= rates.run) return "run";
  return "tooFar";
}

/** Metres a token has covered THIS TURN, including the leg it has just moved, read from Foundry's
 *  movement record (`TokenDocument#movement`; the `moveToken` hook's second argument).
 *
 *  The record keeps the turn in separate parts: `history` is what was recorded BEFORE this movement
 *  (core clears it when the combatant's turn starts) and `passed` is the leg this update has just
 *  covered. `history.distance` on its own is therefore always one move behind — a single 18 m drag
 *  reads 0 — so the two are summed. (`pending` is deliberately left out: those legs have not been
 *  moved yet, and each fires its own hook when it is.)
 *
 *  Returns null when the record says nothing usable about this turn:
 *   - the movement is not being recorded — core records only for a token whose combatant is in a
 *     STARTED combat, so outside one there is no "this turn" to total;
 *   - an undo (also unrecorded) — its history still contains the leg being taken back.
 *  `inStartedCombat` is only consulted if the record carries no `recorded` flag at all, and applies
 *  the same rule core uses to set that flag.
 *
 *  With `byCost` the total is movement COST (difficult ground counts double) rather than distance:
 *  each of `history` and `passed` contributes its `cost` when that is a finite number, else its
 *  `distance`. A cost of 0 is a real value (core costed the part at nothing) and is used as is. Core
 *  computes cost only on a client where the token is drawn; elsewhere a part carries no usable cost
 *  (absent or recorded as 0 alongside a real distance), so callers ask for `byCost` only when the
 *  token is rendered. */
export function movedThisTurn(movement, { inStartedCombat = false, byCost = false } = {}) {
  if (!movement) return null;
  if (!(movement.recorded ?? inStartedCombat)) return null;
  const part = (p) => (byCost && Number.isFinite(p?.cost) ? p.cost : (Number(p?.distance) || 0));
  return part(movement.history) + part(movement.passed);
}

/** Whether any waypoint lies on difficult ground (`terrain.difficulty` above 1). Tolerates a missing
 *  list and missing or null waypoints. */
export function crossedDifficult(waypoints) {
  return (waypoints ?? []).some((w) => Number(w?.terrain?.difficulty) > 1);
}

/** The pace ("charge" or "run") at which THIS leg makes the turn qualify for a difficult-terrain test,
 *  or null. A turn qualifies once it has crossed difficult ground AND its movement cost is past the Full
 *  Move rate; the leg that first makes it so is the one that fires, so the test is offered once per turn.
 *  The turn's cost before the leg is `history.cost`, after it `history.cost + passed.cost` (a missing cost
 *  is 0); difficult ground counts if it is in the history (recorded or not) or in the leg.
 *  Returns null for movement that is not recorded, by the same rule as `movedThisTurn`. */
export function difficultTerrainPace(movement, rates, { inStartedCombat = false } = {}) {
  if (!movement || !rates) return null;
  if (!(movement.recorded ?? inStartedCombat)) return null;
  const cost = (p) => (Number.isFinite(p?.cost) ? p.cost : 0);
  const before = cost(movement.history);
  const after = before + cost(movement.passed);
  const h = movement.history;
  const crossedBefore = crossedDifficult([...(h?.recorded?.waypoints ?? []), ...(h?.unrecorded?.waypoints ?? [])]);
  const crossedNow = crossedDifficult(movement.passed?.waypoints);
  const qualifies = (total, crossed) => crossed && total > rates.full;
  if (!qualifies(after, crossedBefore || crossedNow) || qualifies(before, crossedBefore)) return null;
  return classifyMovement(after, rates) === "charge" ? "charge" : "run";
}

/** Whether the user has opted into battlemap integration. */
export function battlemapEnabled() {
  return game.settings.get("better-dh2e", "enableBattlemap");
}
