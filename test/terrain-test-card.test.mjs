// test/terrain-test-card.test.mjs — the chat card that offers an Agility test for difficult terrain.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { installFoundryStub, resetCaptures, capturedMessages, makeActor } from "./helpers/foundry-stub.mjs";

const NS = "better-dh2e";
const ME = { id: "user-1" };
const RATES = { half: 3, full: 6, charge: 9, run: 18 };
const moved = (cost, { recorded = true } = {}) => ({
  recorded,
  history: { cost: 0, recorded: { waypoints: [] }, unrecorded: { waypoints: [] } },
  passed: { cost, waypoints: [{ terrain: { difficulty: 2 } }] },
});
function makeToken({ name = "Kael", type = "acolyte", hasPlayerOwner = true, hidden = false, rendered = true, started = true } = {}) {
  const actor = makeActor({ name, type, system: { movement: RATES } });
  actor.hasPlayerOwner = hasPlayerOwner;
  return { actor, hidden, rendered, combatant: started ? { parent: { started: true } } : null };
}

let offerTerrainTest;
beforeAll(async () => {
  installFoundryStub({ settings: { enableBattlemap: true }, userId: "user-1" });
  game.users = [{ id: "gm-1", isGM: true }, { id: "p-1", isGM: false }];
  ({ offerTerrainTest } = await import("../scripts/canvas/terrain-test.mjs"));
});
beforeEach(() => resetCaptures());

describe("offerTerrainTest", () => {
  it("posts one public card for a player's character running through difficult terrain", async () => {
    const token = makeToken();
    await offerTerrainTest(token, moved(12), ME);
    const [m, ...rest] = capturedMessages();
    expect(rest).toEqual([]);
    expect(m.flags[NS]).toEqual({ kind: "terrainTest", targetUuid: token.actor.uuid, targetName: "Kael", pace: "run" });
    expect(m.speaker.actor).toBe(token.actor.id);
    expect(m.whisper ?? []).toEqual([]);
    expect(m.content).toContain("Kael is Running through difficult terrain");
    expect(m.content).toContain("Agility test or fall Prone — GM's call.");
    expect(m.content).toContain('data-bdh="terrainTest"');
  });
  it("words a Charge-distance move as Charge speed", async () => {
    await offerTerrainTest(makeToken(), moved(8), ME);
    const [m] = capturedMessages();
    expect(m.flags[NS].pace).toBe("charge");
    expect(m.content).toContain("Kael moves at Charge speed through difficult terrain");
  });
  it("whispers to the GMs for a character no player owns, and for a hidden token", async () => {
    await offerTerrainTest(makeToken({ hasPlayerOwner: false }), moved(12), ME);
    await offerTerrainTest(makeToken({ hidden: true }), moved(12), ME);
    expect(capturedMessages().map((m) => m.whisper)).toEqual([["gm-1"], ["gm-1"]]);
    // The secrecy rides on the card, so the test it leads to stays private too.
    expect(capturedMessages().map((m) => m.flags[NS].secret)).toEqual([true, true]);
  });
  it("escapes the character's name", async () => {
    await offerTerrainTest(makeToken({ name: "<img src=x onerror=alert(1)>" }), moved(12), ME);
    const [m] = capturedMessages();
    expect(m.content).not.toContain("<img");
    expect(m.content).toContain("&lt;img");
  });
  // Thunks: the rows are built when the file is collected, before the stub is installed.
  it.each([
    ["a vehicle", () => makeToken({ type: "vehicle" }), moved(12), ME],
    ["a horde", () => makeToken({ type: "horde" }), moved(12), ME],
    ["another user's move", () => makeToken(), moved(12), { id: "someone-else" }],
    ["a token not drawn on this client", () => makeToken({ rendered: false }), moved(12), ME],
    ["movement outside a started combat", () => makeToken({ started: false }), moved(12, { recorded: false }), ME],
    ["a move within a Full Move", () => makeToken(), moved(6), ME],
  ])("posts nothing for %s", async (_what, token, movement, user) => {
    await offerTerrainTest(token(), movement, user);
    expect(capturedMessages()).toEqual([]);
  });
  it("posts nothing when battlemap integration is off", async () => {
    const get = game.settings.get;
    game.settings.get = (scope, key) => (key === "enableBattlemap" ? false : get(scope, key));
    try { await offerTerrainTest(makeToken(), moved(12), ME); } finally { game.settings.get = get; }
    expect(capturedMessages()).toEqual([]);
  });
  it("posts nothing for an actor with no movement rates", async () => {
    const token = makeToken();
    delete token.actor.system.movement;
    await offerTerrainTest(token, moved(12), ME);
    expect(capturedMessages()).toEqual([]);
  });
});
