// scripts/canvas/terrain-test.mjs — offer an Agility test when a token Runs or Charges through difficult terrain.
import { battlemapEnabled, difficultTerrainPace } from "../helpers/battlemap-data.mjs";
import { escapeHtml } from "../helpers/html-escape.mjs";
import { gmUserIds } from "../helpers/gm-whisper.mjs";

const NS = "better-dh2e";

export function terrainTestCard(name, pace) {
  const head = pace === "charge" ? "moves at Charge speed through difficult terrain" : "is Running through difficult terrain";
  return `<div class="bdh-card"><header class="bdh-card-head">${escapeHtml(name)} ${head}</header>`
    + `<div class="bdh-card-line">Agility test or fall Prone — GM's call.</div>`
    + `<div class="bdh-card-actions"><button type="button" data-bdh="terrainTest">Agility Test</button></div></div>`;
}

/** `moveToken` handler. Runs on the mover's client only, so one card is posted per move. The card
 *  only offers the test; the GM decides whether it is rolled. Posts nothing unless this move is the
 *  one that makes the turn qualify (see difficultTerrainPace). Undoing a move and making it again
 *  posts the card again: core's undo removes that leg from the turn's history, and this trigger
 *  keeps no state of its own. */
export async function offerTerrainTest(doc, movement, user) {
  if ((user?.id ?? user) !== game.user.id || !battlemapEnabled()) return;
  // Movement cost is computed only where the token is drawn.
  if (!doc.rendered) return;
  const actor = doc.actor;
  if (!actor || !["acolyte", "npc"].includes(actor.type)) return;
  const rates = actor.system?.movement;
  if (!rates) return;
  const pace = difficultTerrainPace(movement ?? doc.movement, rates, { inStartedCombat: !!doc.combatant?.parent?.started });
  if (!pace) return;
  const data = {
    speaker: ChatMessage.getSpeaker({ actor }),
    content: terrainTestCard(actor.name, pace),
    flags: { [NS]: { kind: "terrainTest", targetUuid: actor.uuid, targetName: actor.name, pace } },
  };
  // An unseen NPC's position is not announced to the table. `secret` carries that to the test the
  // card leads to, so its result and any Prone card stay with the GMs as well.
  if (!actor.hasPlayerOwner || doc.hidden) {
    data.whisper = gmUserIds();
    data.flags[NS].secret = true;
  }
  await ChatMessage.create(data);
}
