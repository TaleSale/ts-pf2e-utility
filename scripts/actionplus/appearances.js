import { escapeHtml, I18N_PREFIX, MODULE_ID } from "../core.js";
import { getItemActionPlusOptions, registerActionPlusFeature } from "./actionplus.js";

const FEATURE_ID = "appearances";
const FLAG_KEY = "appearances";
const ACTOR_STATE_FLAG = "appearanceState";

const htmlElement = (html) => html instanceof HTMLElement ? html : html?.[0] ?? html?.element ?? null;
const localize = (key) => game.i18n.localize(`${I18N_PREFIX}.ActionPlus.Appearances.${key}`);
const validScale = (value, fallback = 1, minimum = 0.2) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(3, Math.max(minimum, number)) : fallback;
};

function normalizeAppearance(value) {
  const source = value && typeof value === "object" ? value : {};
  return {
    auto: source.auto === undefined ? Boolean(String(source.effectUuid ?? "").trim()) : Boolean(source.auto),
    effectUuid: String(source.effectUuid ?? "").trim(),
    choiceFlag: String(source.choiceFlag ?? "").trim(),
    choiceValue: String(source.choiceValue ?? "").trim(),
    priority: Number.isFinite(Number(source.priority)) ? Number(source.priority) : 0,
    name: String(source.name ?? ""),
    actorName: String(source.actorName ?? ""),
    tokenName: String(source.tokenName ?? source.actorName ?? ""),
    actorImg: String(source.actorImg ?? ""),
    tokenImg: String(source.tokenImg ?? ""),
    tokenScale: validScale(source.tokenScale),
    dynamicTokenImg: String(source.dynamicTokenImg ?? ""),
    dynamicRingEnabled: Boolean(source.dynamicRingEnabled),
    dynamicTokenScale: validScale(source.dynamicTokenScale, 1, 0.5),
  };
}

function getConfigs(item) {
  const configs = item.getFlag(MODULE_ID, FLAG_KEY);
  return Array.isArray(configs) ? configs.map(normalizeAppearance) : [];
}

function renderControls({ flags, occurrenceIndex = 0 }) {
  const config = normalizeAppearance(flags?.[FLAG_KEY]?.[occurrenceIndex]);
  const fields = [
    ["name", "AppearanceName", false],
    ["actorName", "ActorName", false],
    ["tokenName", "TokenName", false],
    ["actorImg", "ActorImage", true],
    ["tokenImg", "TokenImage", true],
    ["dynamicTokenImg", "DynamicTokenImage", true],
  ];
  return `<div class="ts-appearance-editor">
    <div class="form-group"><label>${escapeHtml(localize("Auto"))}</label><div class="form-fields"><input type="checkbox" class="ts-appearance-input" data-field="auto" ${config.auto ? "checked" : ""}></div></div>
    <fieldset class="ts-appearance-auto-fields" ${config.auto ? "" : 'hidden style="display:none"'}><legend>${escapeHtml(localize("Automatic"))}</legend>
      <div class="form-group"><label>${escapeHtml(localize("Effect"))}</label><div class="form-fields"><input class="ts-appearance-input ts-appearance-effect" data-field="effectUuid" value="${escapeHtml(config.effectUuid)}" placeholder="UUID / ID"></div></div>
      <p class="hint">${escapeHtml(localize("EffectHint"))}</p>
      <div class="ts-appearance-choices"></div>
      <input type="hidden" class="ts-appearance-input" data-field="choiceFlag" value="${escapeHtml(config.choiceFlag)}">
      <input type="hidden" class="ts-appearance-input" data-field="choiceValue" value="${escapeHtml(config.choiceValue)}">
      <div class="form-group"><label>${escapeHtml(localize("Priority"))}</label><div class="form-fields"><input type="number" class="ts-appearance-input" data-field="priority" value="${config.priority}" step="1"></div></div>
    </fieldset>
    <div class="ts-appearance-drop-zone"><i class="fas fa-user-plus" aria-hidden="true"></i> ${escapeHtml(localize("DropHint"))}</div>
    ${fields.map(([field, label, isImage, inputType = "text"]) => `<div class="form-group"><label>${escapeHtml(localize(label))}</label><div class="form-fields">${isImage
      ? `<file-picker class="ts-appearance-input" data-field="${field}" type="imagevideo" value="${escapeHtml(config[field])}"></file-picker>`
      : `<input type="${inputType}" class="ts-appearance-input" data-field="${field}" value="${escapeHtml(config[field])}" ${inputType === "number" ? 'min="0.2" max="3" step="0.05"' : ""}>`
    }</div></div>`).join("")}
    <div class="form-group"><label>${escapeHtml(localize("TokenScale"))}</label><div class="form-fields">
      <input type="number" class="ts-appearance-input" data-field="tokenScale" value="${config.tokenScale}" min="0.2" max="3" step="0.05">
    </div></div>
    <div class="form-group"><label>${escapeHtml(localize("DynamicRingEnabled"))}</label><div class="form-fields">
      <input type="checkbox" class="ts-appearance-input" data-field="dynamicRingEnabled" ${config.dynamicRingEnabled ? "checked" : ""}>
    </div></div>
    <div class="form-group"><label>${escapeHtml(localize("DynamicTokenScale"))}</label><div class="form-fields">
      <input type="number" class="ts-appearance-input" data-field="dynamicTokenScale" value="${config.dynamicTokenScale}" min="0.5" max="3" step="0.02">
    </div></div>
  </div>`;
}

function readPanel(panel, value) {
  const config = normalizeAppearance(value);
  for (const input of panel.querySelectorAll(".ts-appearance-input")) {
    if (input.type === "checkbox") config[input.dataset.field] = input.checked;
    else if (input.type === "number") {
      const minimum = input.dataset.field === "dynamicTokenScale" ? 0.5 : 0.2;
      config[input.dataset.field] = input.dataset.field === "priority" ? Number(input.value) || 0 : validScale(input.value, 1, minimum);
    }
    else config[input.dataset.field] = input.value.trim();
  }
  return config;
}

async function persist(item, occurrenceIndex, panel) {
  const configs = getConfigs(item);
  configs[occurrenceIndex] = readPanel(panel, configs[occurrenceIndex]);
  await item.update({ [`flags.${MODULE_ID}.${FLAG_KEY}`]: configs }, { render: false });
  const actor = item.actor;
  if (actor) {
    await scheduleAppearance(actor, true);
    actor.sheet?.render(false);
  }
}

function activateListeners({ app, item, html, optionIndex, occurrenceIndex = 0 }) {
  const root = htmlElement(html);
  const panel = root?.querySelector(`.ts-utility-feature-panel[data-feature-id="${FEATURE_ID}"][data-option-index="${optionIndex}"] .ts-appearance-editor`);
  if (!panel) return;
  panel.addEventListener("change", (event) => {
    if (!event.target.closest(".ts-appearance-input")) return;
    if (event.target.dataset.field === "auto") {
      const fields = panel.querySelector(".ts-appearance-auto-fields");
      fields.hidden = !event.target.checked;
      fields.style.display = event.target.checked ? "" : "none";
      if (event.target.checked) void refreshChoices(panel, item);
    }
    void persist(item, occurrenceIndex, panel).catch(reportAppearanceError);
    if (event.target.dataset.field === "effectUuid") void refreshChoices(panel, item);
  });
  void refreshChoices(panel, item);
  panel.querySelector(".ts-appearance-effect").addEventListener("dragover", (event) => event.preventDefault());
  panel.querySelector(".ts-appearance-effect").addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      const data = TextEditor.getDragEventData(event);
      if (data.type !== "Item") return;
      const effect = await Item.implementation.fromDropData(data);
      if (!["effect", "action"].includes(effect?.type)) return ui.notifications.warn(localize("EffectOnly"));
      event.target.value = effect.sourceId || effect._stats?.compendiumSource || effect.uuid;
      panel.querySelector('[data-field="choiceFlag"]').value = "";
      panel.querySelector('[data-field="choiceValue"]').value = "";
      await persist(item, occurrenceIndex, panel);
      await refreshChoices(panel, item);
    } catch (error) { reportAppearanceError(error); }
  });
  const dropZone = panel.querySelector(".ts-appearance-drop-zone");
  let importing = false;
  dropZone.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.stopPropagation();
    dropZone.classList.add("is-dragover");
  });
  dropZone.addEventListener("dragleave", (event) => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove("is-dragover");
  });
  dropZone.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    dropZone.classList.remove("is-dragover");
    if (importing || !item.isOwner) return;
    importing = true;
    try {
      const data = TextEditor.getDragEventData(event);
      if (data?.type !== "Actor") return ui.notifications.warn(localize("DropActorOnly"));
      const actor = await Actor.implementation.fromDropData(data);
      if (!actor) return ui.notifications.warn(localize("DropActorOnly"));
      const options = getItemActionPlusOptions(item);
      const configs = getConfigs(item);
      const count = options.filter((id) => id === FEATURE_ID).length;
      const nextConfigs = Array.from({ length: count }, (_, index) => normalizeAppearance(configs[index]));
      for (const editor of root.querySelectorAll('.ts-utility-feature-panel[data-feature-id="appearances"]')) {
        const index = Number(editor.dataset.occurrenceIndex);
        const fields = editor.querySelector(".ts-appearance-editor");
        if (fields && Number.isInteger(index) && index >= 0 && index < count) {
          nextConfigs[index] = readPanel(fields, nextConfigs[index]);
        }
      }
      const original = readOriginal(actor);
      nextConfigs.push(normalizeAppearance({ ...original, name: actor.name, actorName: actor.name }));
      const nextOptions = [...options, FEATURE_ID];
      await item.update({
        [`flags.${MODULE_ID}.${FLAG_KEY}`]: nextConfigs,
        [`flags.${MODULE_ID}.actionOptions`]: nextOptions,
        [`flags.${MODULE_ID}.actionOption`]: nextOptions[0],
      }, { render: false });
      app.render(false);
      item.actor?.sheet?.render(false);
    } catch (error) {
      console.error(`${MODULE_ID} | Appearance actor import failed`, error);
      ui.notifications.error(localize("DropError"));
    } finally {
      importing = false;
    }
  });
}

async function cleanup({ item, occurrenceIndex = 0 }) {
  const configs = getConfigs(item);
  configs.splice(occurrenceIndex, 1);
  await item.update({ [`flags.${MODULE_ID}.${FLAG_KEY}`]: configs }, { render: false });
  item.actor?.sheet?.render(false);
}

function getActorAppearances(actor) {
  const results = [];
  for (const item of actor.itemTypes?.action ?? []) {
    const count = getItemActionPlusOptions(item).filter((id) => id === FEATURE_ID).length;
    const configs = getConfigs(item);
    for (let index = 0; index < count; index += 1) {
      const config = normalizeAppearance(configs[index]);
      if (config.name) results.push({ id: `${item.id}:${index}`, ...config });
    }
  }
  return results;
}

function readOriginal(actor) {
  return {
    name: actor.name,
    actorImg: actor.img,
    tokenName: actor.prototypeToken?.name ?? actor.name,
    tokenImg: actor.prototypeToken?.texture?.src ?? actor.img,
    tokenScale: Math.abs(actor.prototypeToken?.texture?.scaleX ?? 1),
    dynamicTokenImg: actor.prototypeToken?.ring?.subject?.texture ?? "",
    dynamicRingEnabled: actor.prototypeToken?.ring?.enabled ?? false,
    dynamicTokenScale: actor.prototypeToken?.ring?.subject?.scale ?? 1,
  };
}

async function applyAppearance(actor, appearanceId, appearances, statePatch = {}) {
  const currentState = actor.getFlag(MODULE_ID, ACTOR_STATE_FLAG) ?? {};
  const liveOriginal = readOriginal(actor);
  const savedOriginal = currentState.original && typeof currentState.original === "object" ? currentState.original : {};
  const original = currentState.active ? {
    ...liveOriginal,
    ...savedOriginal,
    tokenScale: validScale(savedOriginal.tokenScale, liveOriginal.tokenScale),
    dynamicTokenScale: validScale(savedOriginal.dynamicTokenScale, liveOriginal.dynamicTokenScale, 0.5),
    dynamicRingEnabled: typeof savedOriginal.dynamicRingEnabled === "boolean"
      ? savedOriginal.dynamicRingEnabled
      : liveOriginal.dynamicRingEnabled,
  } : liveOriginal;
  const appearance = appearances.find((entry) => entry.id === appearanceId) ?? null;
  const data = appearance ? {
    name: appearance.actorName || original.name,
    actorImg: appearance.actorImg || original.actorImg,
    tokenName: appearance.tokenName || original.tokenName,
    tokenImg: appearance.tokenImg || original.tokenImg,
    tokenScale: appearance.tokenScale,
    dynamicTokenImg: appearance.dynamicTokenImg || original.dynamicTokenImg,
    dynamicRingEnabled: appearance.dynamicRingEnabled,
    dynamicTokenScale: appearance.dynamicTokenScale,
  } : original;
  data.tokenScale = validScale(data.tokenScale, original.tokenScale);
  data.dynamicTokenScale = validScale(data.dynamicTokenScale, original.dynamicTokenScale, 0.5);

  const update = {
    name: data.name,
    img: data.actorImg,
    "prototypeToken.name": data.tokenName,
    "prototypeToken.texture.src": data.tokenImg,
    "prototypeToken.texture.scaleX": data.tokenScale * Math.sign(actor.prototypeToken?.texture?.scaleX || 1),
    "prototypeToken.texture.scaleY": data.tokenScale * Math.sign(actor.prototypeToken?.texture?.scaleY || 1),
    "prototypeToken.ring.enabled": data.dynamicRingEnabled,
    "prototypeToken.ring.subject.texture": data.dynamicTokenImg,
    "prototypeToken.ring.subject.scale": data.dynamicTokenScale,
    [`flags.${MODULE_ID}.${ACTOR_STATE_FLAG}`]: { ...currentState, ...statePatch, original, active: appearance?.id ?? "" },
  };
  await actor.update(update);

  const tokenUpdate = {
    name: data.tokenName,
    "texture.src": data.tokenImg,
    "ring.enabled": data.dynamicRingEnabled,
    "ring.subject.texture": data.dynamicTokenImg,
    "ring.subject.scale": data.dynamicTokenScale,
  };
  for (const token of actor.getActiveTokens?.(false, true) ?? []) {
    const document = token.document ?? token;
    if (document.canUserModify instanceof Function && !document.canUserModify(game.user, "update")) continue;
    await document.update({
      ...tokenUpdate,
      "texture.scaleX": data.tokenScale * Math.sign(document.texture?.scaleX || 1),
      "texture.scaleY": data.tokenScale * Math.sign(document.texture?.scaleY || 1),
    });
  }
}

function injectSelector(app, html) {
  const actor = app?.document ?? app?.actor ?? null;
  if (!actor || !["npc", "character"].includes(actor.type)) return;
  const root = htmlElement(html);
  if (!root) return;
  if (actor.canUserModify instanceof Function ? !actor.canUserModify(game.user, "update") : !actor.isOwner) return;
  const appearances = getActorAppearances(actor);
  if (!appearances.length || root.querySelector(".ts-appearance-selector")) return;
  const state = actor.getFlag(MODULE_ID, ACTOR_STATE_FLAG) ?? {};
  const active = state.active ?? "";
  const options = [
    `<option value="" ${!active ? "selected" : ""}>${escapeHtml(localize("Original"))}</option>`,
    ...appearances.map((entry) => `<option value="${escapeHtml(entry.id)}" ${entry.id === active ? "selected" : ""}>${escapeHtml(entry.name)}</option>`),
  ].join("");
  const selectorTitle = actor.type === "npc"
    ? `<span style="font-weight:600">${escapeHtml(localize("SelectorLabel"))}</span>`
    : "";
  const characterSpacing = actor.type === "character" ? "margin-top:10px;" : "";
  const markup = `<label class="ts-appearance-selector" style="display:flex;flex-direction:column;align-items:stretch;gap:3px;width:100%;${characterSpacing}">${selectorTitle}<select style="width:100%">${options}</select></label>`;
  const portrait = actor.type === "character"
    ? root.querySelector('.tab[data-tab="character"] .subsection.details .image-container')
    : root.querySelector(".sidebar .image-container");
  if (portrait && actor.type === "character") {
    const column = document.createElement("div");
    column.className = "ts-appearance-column";
    portrait.before(column);
    column.append(portrait);
    column.insertAdjacentHTML("beforeend", markup);
  } else if (portrait) portrait.insertAdjacentHTML("afterend", markup);
  else return;
  root.querySelector(".ts-appearance-selector select")?.addEventListener("change", async (event) => {
    const select = event.currentTarget;
    select.disabled = true;
    try {
      const value = select.value;
      await queueAppearance(actor, async () => {
        await syncAppearance(actor, true, { manual: value });
      });
    } catch (error) { reportAppearanceError(error); }
    finally { select.disabled = false; }
  });
}

registerActionPlusFeature({
  id: FEATURE_ID,
  label: `${I18N_PREFIX}.ActionPlus.Appearances.FeatureLabel`,
  allowMultiple: true,
  render: renderControls,
  activateListeners,
  cleanup,
});

Hooks.on("renderActorSheet", injectSelector);


function reportAppearanceError(error) {
  console.error(`${MODULE_ID} | Appearance automation failed`, error);
  ui.notifications.error(localize("AutomationError"));
}

function matchesEffect(effect, reference) {
  const ids = [effect.id, effect.uuid, effect.sourceId, effect._stats?.compendiumSource, effect.flags?.core?.sourceId].filter(Boolean);
  return ids.some((id) => id === reference || (!reference.includes(".") && id.split(".").at(-1) === reference));
}

function appearanceSources(actor) {
  return [...(actor?.itemTypes?.effect ?? []), ...(actor?.itemTypes?.action ?? [])];
}

function rollOptionSelection(item, source, index) {
  const prepared = item.rules?.find((rule) => rule.key === "RollOption" && rule.sourceIndex === index)
    ?? item.rules?.find((rule) => rule.key === "RollOption" && rule.option === source.option);
  const rule = prepared ?? source;
  if (rule.ignored) return null;
  const option = rule.option;
  const selection = rule.selection ?? (Array.isArray(rule.suboptions) ? rule.suboptions[0]?.value : null);
  if (selection == null) return null;
  // Prepared roll options reflect predicates, disabled toggles and PF2e's default selection.
  if (item.actor?.rollOptions) {
    return item.actor.rollOptions[rule.domain ?? "all"]?.[`${option}:${selection}`] ? selection : null;
  }
  return (rule.alwaysActive || rule.value === true) ? selection : null;
}

function matchesChoice(effect, config) {
  if (!config.choiceValue) return true;
  if (config.choiceFlag?.startsWith("rolloption:")) {
    const option = config.choiceFlag.slice("rolloption:".length);
    return (effect.system?.rules ?? []).some((rule, index) => rule.key === "RollOption" && rule.option === option
      && String(rollOptionSelection(effect, rule, index) ?? "") === config.choiceValue);
  }
  const selections = effect.flags?.pf2e?.rulesSelections ?? {};
  const rules = effect.system?.rules ?? [];
  const values = config.choiceFlag
    ? [selections[config.choiceFlag], ...rules.filter((rule) => rule.key === "ChoiceSet" && rule.flag === config.choiceFlag).map((rule) => rule.selection)]
    : [...Object.values(selections), ...rules.filter((rule) => rule.key === "ChoiceSet").map((rule) => rule.selection)];
  if (values.some((value) => value != null && String(value) === config.choiceValue)) return true;
  return !config.choiceFlag && rules.some((rule, index) => rule.key === "RollOption"
    && String(rollOptionSelection(effect, rule, index) ?? "") === config.choiceValue);
}

function selectAutomaticAppearance(actor, appearances) {
  return appearances.filter((config) => config.auto && config.effectUuid && appearanceSources(actor).some((effect) =>
    !effect.isExpired && !effect.system?.expired && matchesEffect(effect, config.effectUuid) && matchesChoice(effect, config)
  )).sort((a, b) => b.priority - a.priority || Number(Boolean(b.choiceValue)) - Number(Boolean(a.choiceValue)))[0];
}

function mergeAppearanceChoices(entries) {
  const choices = new Map();
  for (const entry of entries) {
    const existing = choices.get(entry.value);
    if (!existing) choices.set(entry.value, { ...entry });
    else if (existing.flag !== entry.flag) existing.flag = "";
  }
  return [...choices.values()];
}

async function getAppearanceChoices(item) {
  const entriesByRule = [];
  for (const rule of item?.system?.rules ?? []) {
    let entries;
    let flag;
    if (rule.key === "RollOption") {
      const prepared = item.rules?.find((entry) => entry.key === "RollOption" && entry.option === rule.option);
      entries = Array.isArray(rule.suboptions) ? rule.suboptions : prepared?.getSelfSuboptions?.() ?? [];
      flag = `rolloption:${rule.option}`;
    } else if (rule.key === "ChoiceSet") {
      const prepared = item.rules?.find((entry) => entry.key === "ChoiceSet" && (rule.flag ? entry.flag === rule.flag : entry.slug === rule.slug));
      flag = rule.flag || prepared?.flag || "";
      entries = Array.isArray(rule.choices) ? rule.choices : [];
      if (!entries.length && prepared?.inflateChoices && item.actor) {
        entries = await prepared.inflateChoices(item.actor.getRollOptions(), []);
      }
    } else continue;
    for (const entry of entries) {
      if (!["string", "number", "boolean"].includes(typeof entry.value)) continue;
      entriesByRule.push({ flag, value: String(entry.value), label: game.i18n.localize(entry.label || String(entry.value)) });
    }
  }
  return mergeAppearanceChoices(entriesByRule);
}

async function refreshChoices(panel, item) {
  const reference = panel.querySelector('[data-field="effectUuid"]').value.trim();
  const container = panel.querySelector(".ts-appearance-choices");
  container.replaceChildren();
  if (!reference || !panel.querySelector('[data-field="auto"]').checked) return;
  try {
    const effect = appearanceSources(item.actor).find((entry) => matchesEffect(entry, reference))
      ?? (reference.includes(".") ? await fromUuid(reference) : game.items?.get(reference));
    if (panel.querySelector('[data-field="effectUuid"]').value.trim() !== reference) return;
    const choices = await getAppearanceChoices(effect);
    if (panel.querySelector('[data-field="effectUuid"]').value.trim() !== reference || !choices.length) return;
    const flag = panel.querySelector('[data-field="choiceFlag"]');
    const value = panel.querySelector('[data-field="choiceValue"]');
    container.innerHTML = `<div class="form-group"><label>${escapeHtml(localize("Variant"))}</label><div class="form-fields"><select><option value="">${escapeHtml(localize("Any"))}</option>${choices.map((entry, index) => `<option value="${index}" ${entry.value === value.value ? "selected" : ""}>${escapeHtml(entry.label)}</option>`).join("")}</select></div></div>`;
    container.querySelector("select").addEventListener("change", (event) => {
      const choice = event.target.value === "" ? null : choices[Number(event.target.value)];
      flag.value = choice?.flag ?? "";
      value.value = choice?.value ?? "";
      value.dispatchEvent(new Event("change", { bubbles: true }));
    });
  } catch (error) {
    console.warn(`${MODULE_ID} | Could not read appearance effect choices`, error);
  }
}

const appearanceQueues = new WeakMap();
function queueAppearance(actor, operation) {
  const previous = appearanceQueues.get(actor) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(operation);
  appearanceQueues.set(actor, pending);
  return pending.finally(() => { if (appearanceQueues.get(actor) === pending) appearanceQueues.delete(actor); });
}

async function syncAppearance(actor, force = false, patch = {}) {
  const state = { ...actor.getFlag(MODULE_ID, ACTOR_STATE_FLAG), ...patch };
  const appearances = getActorAppearances(actor);
  const match = selectAutomaticAppearance(actor, appearances);
  // Preserve the manually selected appearance from before automation was enabled.
  const manual = state.manual ?? state.active ?? "";
  const target = match?.id ?? (appearances.some((entry) => entry.id === manual) ? manual : "");
  if (!force && target === (state.active ?? "") && state.mode === "auto") return;
  if (!appearances.length && !state.active) return;
  await applyAppearance(actor, target, appearances, { ...patch, mode: "auto", manual });
}

function scheduleAppearance(actor, force = false) {
  if (!actor || !["npc", "character"].includes(actor.type) || game.user !== actor.primaryUpdater) return Promise.resolve();
  return queueAppearance(actor, () => syncAppearance(actor, force));
}

function syncAllAppearances() {
  const actors = new Set([...(game.actors ?? []), ...(canvas.tokens?.placeables ?? []).map((token) => token.actor)]);
  for (const actor of actors) void scheduleAppearance(actor).catch(reportAppearanceError);
}

for (const hook of ["createItem", "updateItem", "deleteItem"]) {
  Hooks.on(hook, (item) => {
    if (["effect", "action"].includes(item.type)) void scheduleAppearance(item.actor, item.type === "action").catch(reportAppearanceError);
  });
}
for (const hook of ["ready", "canvasReady", "updateWorldTime", "updateCombat", "deleteCombat"]) Hooks.on(hook, syncAllAppearances);
Hooks.on("updateActor", (actor, changes) => {
  if (!changes.flags?.[MODULE_ID]?.[ACTOR_STATE_FLAG]) void scheduleAppearance(actor).catch(reportAppearanceError);
});
