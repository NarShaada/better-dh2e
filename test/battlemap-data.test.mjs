import { describe, it, expect } from "vitest";
import { rangeBand, classifyMovement, movedThisTurn, crossedDifficult, difficultTerrainPace } from "../scripts/helpers/battlemap-data.mjs";

describe("rangeBand (DH2e bands)", () => {
  it("Point-Blank at ≤ 2 m regardless of range", () => {
    expect(rangeBand(1, 30)).toBe("pointBlank");
    expect(rangeBand(2, 30)).toBe("pointBlank");
    expect(rangeBand(2, 4)).toBe("pointBlank");
  });
  it("Short ≤ ½ range, Normal ≤ range", () => {
    expect(rangeBand(10, 30)).toBe("short");
    expect(rangeBand(15, 30)).toBe("short");
    expect(rangeBand(16, 30)).toBe("normal");
    expect(rangeBand(30, 30)).toBe("normal");
  });
  it("Long ≤ 2× range, Extreme ≤ 3× range, beyond → extreme", () => {
    expect(rangeBand(45, 30)).toBe("long");
    expect(rangeBand(60, 30)).toBe("long");
    expect(rangeBand(80, 30)).toBe("extreme");
    expect(rangeBand(90, 30)).toBe("extreme");
    expect(rangeBand(300, 30)).toBe("extreme");
  });
});

describe("classifyMovement", () => {
  const r = { half: 4, full: 8, charge: 12, run: 24 };
  it("bands a move distance against the actor's rates", () => {
    expect(classifyMovement(1, r)).toBe("half");
    expect(classifyMovement(4, r)).toBe("half");
    expect(classifyMovement(5, r)).toBe("full");
    expect(classifyMovement(8, r)).toBe("full");
    expect(classifyMovement(10, r)).toBe("charge");
    expect(classifyMovement(12, r)).toBe("charge");
    expect(classifyMovement(20, r)).toBe("run");
    expect(classifyMovement(24, r)).toBe("run");
    expect(classifyMovement(25, r)).toBe("tooFar");
  });
});

// Foundry's movement record (TokenDocument#movement / the moveToken hook's 2nd argument) splits a
// turn's movement: `history` is what was recorded BEFORE this movement, `passed` is the leg this
// update has just covered. Reading `history.distance` alone therefore lags one move behind — a
// single 18 m drag reads 0 — which is the bug movedThisTurn() exists to prevent.
describe("movedThisTurn", () => {
  const record = ({ history = 0, passed = 0, ...rest } = {}) => ({
    recorded: true, method: "dragging",
    history: { distance: history }, passed: { distance: passed }, pending: { distance: 0 },
    ...rest,
  });

  it("counts the leg just moved on the first move of a turn", () => {
    expect(movedThisTurn(record({ history: 0, passed: 18 }))).toBe(18);
  });
  it("adds the leg just moved to what was already recorded this turn", () => {
    expect(movedThisTurn(record({ history: 10, passed: 8 }))).toBe(18);
  });
  it("is null when the movement is not being recorded (token not in a started combat)", () => {
    expect(movedThisTurn(record({ passed: 18, recorded: false }))).toBeNull();
  });
  it("is null for an undo — its history still holds the leg being taken back", () => {
    expect(movedThisTurn(record({ history: 18, passed: 18, recorded: false, method: "undo" }))).toBeNull();
  });
  it("falls back to the caller's combat check when the record carries no `recorded` flag", () => {
    const noFlag = record({ passed: 12 });
    delete noFlag.recorded;
    expect(movedThisTurn(noFlag, { inStartedCombat: true })).toBe(12);
    expect(movedThisTurn(noFlag, { inStartedCombat: false })).toBeNull();
    expect(movedThisTurn(noFlag)).toBeNull();
  });
  it("is null with no record, and treats missing distances as 0", () => {
    expect(movedThisTurn(null)).toBeNull();
    expect(movedThisTurn(undefined)).toBeNull();
    expect(movedThisTurn({ recorded: true })).toBe(0);
  });
  it("totals cost when asked to", () => {
    const m = { recorded: true, history: { distance: 4, cost: 6 }, passed: { distance: 3, cost: 6 } };
    expect(movedThisTurn(m, { byCost: true })).toBe(12);
    expect(movedThisTurn(m)).toBe(7);
  });
  it("uses distance for a part that carries no cost", () => {
    const m = { recorded: true, history: { distance: 4 }, passed: { distance: 3, cost: 6 } };
    expect(movedThisTurn(m, { byCost: true })).toBe(10);
  });
  it("counts a part core costed at zero as zero", () => {
    const m = { recorded: true, history: { distance: 5, cost: 0 }, passed: { distance: 2, cost: 2 } };
    expect(movedThisTurn(m, { byCost: true })).toBe(2);
  });
});

describe("difficultTerrainPace", () => {
  const RATES = { half: 3, full: 6, charge: 9, run: 18 };
  const D = { terrain: { difficulty: 2 } }, C = { terrain: null };
  const rec = ({ h = 0, hw = [], p = 0, pw = [], recorded = true } = {}) => ({
    recorded,
    history: { cost: h, recorded: { waypoints: hw }, unrecorded: { waypoints: [] } },
    passed: { cost: p, waypoints: pw },
  });
  const pace = (r, o) => difficultTerrainPace(r, RATES, o);

  it("fires at Charge speed: past Full, within Charge", () => expect(pace(rec({ p: 8, pw: [C, D] }))).toBe("charge"));
  it("fires as a Run past the Charge distance", () => expect(pace(rec({ p: 12, pw: [D] }))).toBe("run"));
  it("does not fire at exactly a Full Move", () => expect(pace(rec({ p: 6, pw: [D] }))).toBeNull());
  it("does not fire without difficult ground", () => expect(pace(rec({ p: 12, pw: [C] }))).toBeNull());
  it("fires when earlier difficult ground is followed by passing Full on clear ground", () =>
    expect(pace(rec({ h: 4, hw: [D], p: 4, pw: [C] }))).toBe("charge"));
  it("fires when a turn already past Full reaches difficult ground", () =>
    expect(pace(rec({ h: 8, hw: [C], p: 2, pw: [D] }))).toBe("run"));
  it("fires once: a turn that already qualified stays quiet", () =>
    expect(pace(rec({ h: 8, hw: [D], p: 4, pw: [D] }))).toBeNull());
  it("is quiet for unrecorded movement — outside a started combat, or an undo", () =>
    expect(pace(rec({ p: 12, pw: [D], recorded: false }))).toBeNull());
  it("uses the caller's combat check when the record has no flag", () => {
    const r = rec({ p: 12, pw: [D] }); delete r.recorded;
    expect(pace(r, { inStartedCombat: true })).toBe("run");
    expect(pace(r)).toBeNull();
  });
  it("is quiet with no record or no rates", () => {
    expect(pace(null)).toBeNull();
    expect(difficultTerrainPace(rec({ p: 12, pw: [D] }), null)).toBeNull();
  });
  it("counts difficult ground in the unrecorded history too", () => {
    const r = rec({ h: 4, p: 4, pw: [C] });
    r.history.unrecorded.waypoints = [D];
    expect(pace(r)).toBe("charge");
  });
  it("tolerates missing parts of the record", () => {
    expect(pace({ recorded: true, passed: { cost: 12, waypoints: [D, null] } })).toBe("run");
    expect(pace({ recorded: true, history: null, passed: null })).toBeNull();
    expect(pace({ recorded: true, history: { cost: 8 }, passed: { cost: 2, waypoints: [D] } })).toBe("run");
  });
});

describe("crossedDifficult", () => {
  it("is true only for a difficulty above 1", () => {
    expect(crossedDifficult([{ terrain: null }, { terrain: { difficulty: 2 } }])).toBe(true);
    expect(crossedDifficult([{ terrain: { difficulty: 1 } }, { terrain: { difficulty: 0.5 } }, {}, null])).toBe(false);
    expect(crossedDifficult(undefined)).toBe(false);
  });
});
