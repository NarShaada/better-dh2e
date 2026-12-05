// scripts/helpers/gm-whisper.mjs — the user ids a GM-only chat message is whispered to.
export function gmUserIds() {
  return game.users.filter((u) => u.isGM).map((u) => u.id);
}
