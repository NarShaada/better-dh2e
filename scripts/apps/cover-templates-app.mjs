// scripts/apps/cover-templates-app.mjs — GM library manager (ApplicationV2) + per-template editor (DialogV2).
import {
  LOCATION_KEYS, LOCATION_LABELS,
  newTemplate, validateTemplate, summarizeTemplate, loadLibrary, saveLibrary,
} from "../helpers/cover-templates.mjs";
import { beginCoverPainting, endCoverPainting } from "../canvas/cover.mjs";
import { TERRAIN_KINDS } from "../helpers/terrain.mjs";
import { beginTerrainPainting } from "../canvas/terrain.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/** Modal editor for one template. Returns the validated template, or null if cancelled. */
async function editTemplateDialog(template) {
  const locRow = LOCATION_KEYS.map((l) =>
    `<label class="bdh-cover-chk"><input type="checkbox" name="loc-${l}" ${template.locations.includes(l) ? "checked" : ""}/> ${LOCATION_LABELS[l]}</label>`,
  ).join("");
  const content = `
    <div class="bdh-cover-editor">
      <div class="form-group"><label>Name</label><input type="text" name="name" value="${template.name}" autofocus/></div>
      <div class="form-group"><label>Colour</label><input type="color" name="color" value="${template.color}"/></div>
      <div class="form-group"><label>AP</label><input type="number" name="ap" value="${template.ap}" min="0" step="1"/></div>
      <fieldset><legend>Protected locations</legend><div class="bdh-cover-chks">${locRow}</div></fieldset>
    </div>`;
  return DialogV2.prompt({
    window: { title: `Cover Template — ${template.name}` },
    position: { width: 380 },
    content,
    ok: {
      label: "Save",
      callback: (event, button) => {
        const f = new foundry.applications.ux.FormDataExtended(button.form).object;
        return validateTemplate({
          id: template.id,
          name: f.name,
          color: f.color,
          ap: f.ap,
          locations: LOCATION_KEYS.filter((l) => f[`loc-${l}`]),
        });
      },
    },
    rejectClose: false,
  });
}

export class CoverTemplatesApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "bdh-cover-templates",
    classes: ["bdh-cover-window"],
    window: { title: "Cover & Terrain", resizable: true },
    position: { width: 460, height: 520 },
    actions: {
      create: CoverTemplatesApp.#onCreate,
      edit: CoverTemplatesApp.#onEdit,
      remove: CoverTemplatesApp.#onRemove,
      place: CoverTemplatesApp.#onPlace,
      paintTerrain: CoverTemplatesApp.#onPaintTerrain,
    },
  };

  static PARTS = { body: { template: "systems/better-dh2e/templates/apps/cover-templates.hbs" } };

  async _prepareContext() {
    const templates = loadLibrary().map((t) => ({ ...t, summary: summarizeTemplate(t) }));
    const terrain = Object.values(TERRAIN_KINDS).map(({ kind, name, summary, color }) => ({ kind, name, summary, color }));
    return { templates, terrain };
  }

  #find(id) {
    return loadLibrary().find((t) => t.id === id) ?? null;
  }

  static async #onCreate() {
    const draft = newTemplate(foundry.utils.randomID());
    const saved = await editTemplateDialog(draft);
    if (!saved) return;
    const lib = loadLibrary();
    lib.push({ ...saved, id: draft.id });
    await saveLibrary(lib);
    this.render();
  }

  static async #onEdit(event, target) {
    const id = target.dataset.id;
    const current = this.#find(id);
    if (!current) return;
    const saved = await editTemplateDialog(current);
    if (!saved) return;
    const lib = loadLibrary().map((t) => (t.id === id ? { ...saved, id } : t));
    await saveLibrary(lib);
    this.render();
  }

  static async #onRemove(event, target) {
    const id = target.dataset.id;
    const current = this.#find(id);
    if (!current) return;
    const ok = await DialogV2.confirm({
      window: { title: "Delete Cover Template" },
      content: `<p>Delete the template <b>${current.name}</b>? Cover pieces already on the map are unaffected.</p>`,
      rejectClose: false,
    });
    if (!ok) return;
    await saveLibrary(loadLibrary().filter((t) => t.id !== id));
    this.render();
  }

  static async #onPlace(event, target) {
    const current = this.#find(target.dataset.id);
    if (!current) return;
    await this.minimize();
    beginCoverPainting(current);
  }

  static async #onPaintTerrain(event, target) {
    const kind = target.dataset.kind;
    if (!Object.hasOwn(TERRAIN_KINDS, kind)) return;
    await this.minimize();
    beginTerrainPainting(kind);
  }

  // Painting lives only as long as this manager is open (minimised still counts). Closing it stops painting.
  _onClose(options) {
    super._onClose?.(options);
    endCoverPainting();
  }
}
