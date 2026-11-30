import { escapeHtml, I18N_PREFIX, MODULE_ID } from "../core.js";
import { isActionPlusFeatureEnabled, registerActionPlusFeature } from "./actionplus.js";

const FEATURE = "coInitiative";
const localize = (key) => game.i18n.localize(`${I18N_PREFIX}.ActionPlus.CoInitiative.${key}`);
export function automaticMembers(actor) {
  const members = new Map();
  for (const item of actor?.items?.contents ?? []) {
    for (const [feature, field, name] of [["mountedCombat", "mountUuid", "mountName"], ["familiarOwner", "familiarUuid", "familiarName"]]) {
      const config = item.getFlag(MODULE_ID, feature);
      if (!isActionPlusFeatureEnabled(item, feature) || !config?.[field]) continue;
      const doc = resolve(config[field]);
      members.set(config[field], { uuid: config[field], name: doc?.name ?? config[name] ?? config[field], automatic: true });
    }
  }
  return [...members.values()];
}
const entries = (actor) => (actor?.items?.contents ?? []).flatMap((item) => {
  if (!["action", "feat"].includes(item.type)) return [];
  const members = isActionPlusFeatureEnabled(item, FEATURE) ? item.getFlag(MODULE_ID, FEATURE)?.members ?? [] : [];
  const automatic = [["mountedCombat", "mountUuid"], ["familiarOwner", "familiarUuid"]].flatMap(([feature, field]) => {
    const uuid = isActionPlusFeatureEnabled(item, feature) && item.getFlag(MODULE_ID, feature)?.[field];
    return uuid ? [{ uuid }] : [];
  });
  return [...members, ...automatic];
});

function resolve(uuid) {
  try { return fromUuidSync(uuid); } catch { return null; }
}

export async function loadBondLibrary() {
  const pack = game.packs.get("pf2e.bestiary-family-ability-glossary");
  if (!pack) return [];
  const index = await pack.getIndex({ fields: ["system.slug"] });
  return index.filter((entry) => entry.system?.slug?.startsWith("special-forces-bond-")
    || /special forces bond/i.test(entry.name)).map((entry) => ({
      uuid: `Compendium.${pack.collection}.Item.${entry._id}`, name: entry.name,
    })).sort((a, b) => a.name.localeCompare(b.name));
}

export function matchingTokens(scene, reference) {
  const document = resolve(reference.uuid);
  if (!document && reference.troop && reference.formationId && reference.sceneId === scene?.id) {
    return (scene.tokens?.contents ?? []).filter((token) => token.flags?.pf2e?.troop?.id === reference.formationId);
  }
  if (document?.documentName === "Token") return document.parent === scene ? [document] : [];
  if (document?.documentName !== "Actor") return [];
  const tokens = (scene?.tokens?.contents ?? []).filter((token) => token.actor === document
    || token.actor?.uuid === document.uuid || (document.id && token.actorId === document.id));
  // Troop actors intentionally have several segments (and possibly several
  // formations). A token reference still selects one specific formation.
  return tokens.length === 1 || tokens.every((token) => token.flags?.pf2e?.troop?.id
    || token.actor?.system?.traits?.value?.includes("troop")) ? tokens : [];
}

function combatantTokens(combatant) {
  return combatant.tokens ?? (combatant.token ? [combatant.token] : []);
}

export function representsToken(combatant, token) {
  const troop = token.flags?.pf2e?.troop?.id;
  return combatantTokens(combatant).includes(token) || Boolean(troop
    && combatant.sceneId === token.parent?.id && combatant.flags?.pf2e?.troop === troop);
}

export function coInitiativeParents(combat) {
  const combatants = combat.combatants.contents;
  const parents = new Map();
  for (const parent of combatants) {
    for (const reference of entries(parent.actor)) {
      const tokens = matchingTokens(combat.scene ?? parent.token?.parent, reference);
      for (const child of combatants) {
        if (child !== parent && child.actor?.uuid !== parent.actor?.uuid && tokens.some((token) => representsToken(child, token)) && !parents.has(child.id)) parents.set(child.id, parent.id);
      }
    }
  }
  // Flatten chains; cyclic configurations keep their independent turns.
  const flattened = new Map();
  for (const [child, parent] of parents) {
    const visited = new Set([child]);
    let root = parent;
    while (parents.has(root) && !visited.has(root)) { visited.add(root); root = parents.get(root); }
    if (!visited.has(root)) flattened.set(child, root);
  }
  return flattened;
}

function refreshTurnMarkers() {
  if (!globalThis.canvas?.ready) return;
  for (const token of canvas.tokens?.placeables ?? []) token.renderFlags.set({ refreshTurnMarker: true });
}

export function isCoInitiativeTokenActive(token, combat = game.combat) {
  if (!combat?.started || !combat.combatant || !combat.isView) return false;
  return children(combat, combat.combatant).some((child) => representsToken(child, token));
}

export function installTurnMarkerWrapper() {
  const prototype = CONFIG.Token?.objectClass?.prototype;
  if (!prototype?._refreshTurnMarker || prototype.__tsCoInitiativeMarker) return;
  prototype.__tsCoInitiativeMarker = true;
  const original = prototype._refreshTurnMarker;
  prototype._refreshTurnMarker = function (...args) {
    if (!isCoInitiativeTokenActive(this.document)) return original.apply(this, args);
    const enabled = CONFIG.Combat.settings.turnMarker.enabled
      && this.document.turnMarker.mode !== CONST.TOKEN_TURN_MARKER_MODES.DISABLED;
    if (enabled) {
      this.turnMarker ??= this.addChildAt(new foundry.canvas.placeables.tokens.TokenTurnMarker(this), 0);
      canvas.tokens.turnMarkers.add(this);
      this.turnMarker.draw();
    } else if (this.turnMarker) {
      canvas.tokens.turnMarkers.delete(this);
      this.turnMarker.destroy();
      this.turnMarker = null;
    }
  };
}

function children(combat, parent) {
  const parents = coInitiativeParents(combat);
  return combat.combatants.contents.filter((child) => parents.get(child.id) === parent.id);
}

async function saveMember(item, uuid) {
  const document = resolve(uuid.trim());
  const actor = document?.documentName === "Token" ? document.actor : document;
  if (actor?.documentName !== "Actor" || actor === item.actor || !["character", "npc", "familiar"].includes(actor.type)) {
    return ui.notifications.warn(localize("Invalid"));
  }
  const members = item.getFlag(MODULE_ID, FEATURE)?.members ?? [];
  if (!members.some((entry) => entry.uuid === document.uuid)) {
    await item.setFlag(MODULE_ID, FEATURE, { members: [...members, { uuid: document.uuid, name: document.name }] });
  }
}

registerActionPlusFeature({
  id: FEATURE,
  label: `${I18N_PREFIX}.ActionPlus.CoInitiative.FeatureLabel`,
  itemTypes: ["action", "feat"],
  render: ({ item }) => `<p>${localize("Hint")}</p>
    <label><input type="checkbox" class="ts-co-leader" ${item.getFlag(MODULE_ID, FEATURE)?.leader ? "checked" : ""}>${localize("Leader")}</label>
    <div class="ts-co-drop">
    ${automaticMembers(item.actor).filter((entry) => !(item.getFlag(MODULE_ID, FEATURE)?.members ?? []).some((member) => member.uuid === entry.uuid)).map((entry) => `<div class="ts-co-member-row ts-co-automatic">${escapeHtml(entry.name)}</div>`).join("")}
    ${(item.getFlag(MODULE_ID, FEATURE)?.members ?? []).map((entry, index) => `<div data-co-member="${index}">
      <div class="ts-co-member-row"><span>${escapeHtml(entry.name || entry.uuid)}</span>
      <label><input type="checkbox" data-co-troop="${index}" ${entry.troop ? "checked" : ""}>${localize("Troop")}</label>
      ${automaticMembers(item.actor).some((a) => a.uuid === entry.uuid) ? "" : `<button type="button" data-co-remove="${index}">${localize("Remove")}</button>`}</div>
      ${entry.troop ? `<fieldset class="ts-co-bonds" data-co-bonds="${index}"><legend>${localize("Bonds")}</legend>
        ${(entry.bonds ?? []).map((bond, bi) => `<div>${escapeHtml(bond.name || bond.uuid)} <button type="button" data-co-bond-remove="${bi}">${localize("Remove")}</button></div>`).join("")}
        <div class="ts-co-member-row"><select class="ts-co-bond-library"><option value="">${localize("BondLibrary")}</option></select><button type="button" class="ts-co-bond-select">${localize("Add")}</button></div>
        <input type="text" class="ts-co-bond-uuid" placeholder="${localize("BondPlaceholder")}"><button type="button" class="ts-co-bond-add">${localize("Add")}</button></fieldset>` : ""}
    </div>`).join("")}
    <input type="text" class="ts-co-uuid" placeholder="${localize("Placeholder")}"><button type="button" class="ts-co-add">${localize("Add")}</button></div>`,
  activateListeners: ({ html, item, optionIndex }) => {
    const panel = html.querySelector(`[data-feature-id="${FEATURE}"][data-option-index="${optionIndex}"]`);
    if (!panel) return;
    const leaderLabel = panel.querySelector(".ts-co-leader")?.closest("label");
    if (leaderLabel) {
      panel.firstElementChild.classList.add("ts-co-heading");
      panel.firstElementChild.append(leaderLabel);
    }
    panel.querySelector(".ts-co-leader")?.addEventListener("change", (event) => item.setFlag(MODULE_ID, FEATURE, { leader: event.target.checked }));
    async function updateMember(index, patch) {
      const members = foundry.utils.deepClone(item.getFlag(MODULE_ID, FEATURE)?.members ?? []);
      if (!members[index]) return;
      Object.assign(members[index], patch);
      const token = resolve(members[index].uuid);
      if (members[index].troop && token?.documentName === "Token" && token.flags?.pf2e?.troop?.id) {
        Object.assign(members[index], { formationId: token.flags.pf2e.troop.id, sceneId: token.parent.id });
      }
      await item.setFlag(MODULE_ID, FEATURE, { members });
    }
    for (const checkbox of panel.querySelectorAll("[data-co-troop]")) checkbox.addEventListener("change", () => updateMember(Number(checkbox.dataset.coTroop), { troop: checkbox.checked }));
    for (const area of panel.querySelectorAll("[data-co-bonds]")) {
      const index = Number(area.dataset.coBonds);
      const bonds = () => item.getFlag(MODULE_ID, FEATURE)?.members?.[index]?.bonds ?? [];
      async function addBond(uuid) {
        let ability;
        try { ability = await fromUuid(String(uuid).trim()); } catch { /* Invalid UUID. */ }
        if (ability?.documentName !== "Item" || !["action", "feat"].includes(ability.type)) return ui.notifications.warn(localize("InvalidBond"));
        if (!bonds().some((bond) => bond.uuid === ability.uuid)) await updateMember(index, { bonds: [...bonds(), { uuid: ability.uuid, name: ability.name }] });
      }
      area.querySelector(".ts-co-bond-add").addEventListener("click", () => addBond(area.querySelector(".ts-co-bond-uuid").value));
      const select = area.querySelector(".ts-co-bond-library");
      void loadBondLibrary().then((entries) => {
        for (const bond of entries) select.add(new Option(bond.name, bond.uuid));
      }).catch((error) => console.error(`${MODULE_ID} | Bond library`, error));
      area.querySelector(".ts-co-bond-select").addEventListener("click", () => { if (select.value) void addBond(select.value); });
      area.addEventListener("drop", async (event) => {
        event.preventDefault(); event.stopPropagation();
        let data;
        try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (data?.uuid) await addBond(data.uuid);
      });
      for (const button of area.querySelectorAll("[data-co-bond-remove]")) button.addEventListener("click", () => updateMember(index, { bonds: bonds().filter((_, bi) => bi !== Number(button.dataset.coBondRemove)) }));
    }
    panel.querySelector(".ts-co-add")?.addEventListener("click", () => saveMember(item, panel.querySelector(".ts-co-uuid").value));
    panel.addEventListener("dragover", (event) => event.preventDefault());
    panel.addEventListener("drop", async (event) => {
      event.preventDefault(); event.stopPropagation();
      let data;
      try { data = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
      if (data?.uuid) await saveMember(item, data.uuid);
    });
    for (const button of panel.querySelectorAll("[data-co-remove]")) button.addEventListener("click", async () => {
      const members = [...(item.getFlag(MODULE_ID, FEATURE)?.members ?? [])];
      members.splice(Number(button.dataset.coRemove), 1);
      await item.setFlag(MODULE_ID, FEATURE, { members });
    });
  },
  cleanup: ({ item }) => item.unsetFlag(MODULE_ID, FEATURE),
});

export function installCombatWrappers() {
  const prototype = CONFIG.Combat.documentClass.prototype;
  if (prototype.__tsCoInitiative) return;
  prototype.__tsCoInitiative = true;
  const setup = prototype.setupTurns;
  prototype.setupTurns = function (...args) {
    // Foundry also calls setupTurns while constructing temporary encounter
    // clones, before turns exists. The combatant getter assumes that array.
    const activeId = this.turns?.[this.turn]?.id;
    const turns = setup.apply(this, args);
    const parents = coInitiativeParents(this);
    this.turns = turns.filter((combatant) => !parents.has(combatant.id));
    const index = this.turns.findIndex((combatant) => combatant.id === (parents.get(activeId) ?? activeId));
    if (index >= 0 && this.turn !== null) this.turn = index;
    return this.turns;
  };
  for (const [method, event] of [["_onStartTurn", "start"], ["_onEndTurn", "end"]]) {
    const original = prototype[method];
    prototype[method] = async function (parent, options = {}) {
      const result = await original.call(this, parent, options);
      if (!parent || !this.started || options.skipped) return result;
      const round = options.round ?? this.round;
      const processedActors = new Set([parent.actor?.uuid]);
      for (const child of children(this, parent)) {
        if (processedActors.has(child.actor?.uuid)) continue;
        processedActors.add(child.actor?.uuid);
        const flag = event === "start" ? "roundOfLastTurn" : "roundOfLastTurnEnd";
        if (child.flags.pf2e?.[flag] === round) continue;
        const familiarHandled = parent.actor?.type === "character" && parent.actor.familiar === child.actor;
        if (!familiarHandled) {
          if (event === "start") await child.onStartTurn();
          else await child.onEndTurn({ round });
        } else {
          // PF2e already runs the familiar's effects and end-turn conditions on its master.
          if (event === "start") {
            const actorUpdates = {};
            for (const rule of child.actor.rules ?? []) await rule.onUpdateEncounter?.({ event: "turn-start", actorUpdates });
            await child.actor.update(actorUpdates);
            await child.actor.recharge({ duration: "round" });
          }
          await child.update({ [`flags.pf2e.${flag}`]: round }, { render: false });
          Hooks.callAll(`pf2e.${event}Turn`, child, this, game.user.id);
        }
      }
      return result;
    };
  }
}

let syncQueue = Promise.resolve();
let hudTracker = null;
function scheduleSync() {
  syncQueue = syncQueue.then(syncCombats).catch((error) => console.error(`${MODULE_ID} | Co-initiative`, error));
  return syncQueue;
}

async function syncCombats() {
  for (const combat of game.combats?.contents ?? []) {
    const activeId = combat.combatant?.id;
    if (game.users.activeGM?.id === game.user.id) {
      const pending = new Map();
      for (const parent of combat.combatants.contents) {
        for (const reference of entries(parent.actor)) {
          for (const token of matchingTokens(combat.scene ?? parent.token?.parent, reference)) {
            if (!combat.combatants.some((entry) => representsToken(entry, token))) {
              const troop = token.flags?.pf2e?.troop?.id;
              const key = troop ? `${token.parent.id}:troop:${troop}` : token.uuid;
              pending.set(key, troop
                ? { sceneId: token.parent.id, hidden: token.hidden, flags: { pf2e: { troop } } }
                : { tokenId: token.id, actorId: token.actorId, sceneId: token.parent.id, hidden: token.hidden });
            }
          }
        }
      }
      // EncounterPF2e#createEmbeddedDocuments rejects minions and eidolons.
      // These explicitly linked creatures need real Combatants for turn events,
      // but setupTurns above excludes them from independent turn navigation.
      // Use the document API, retaining permissions, validation and create hooks.
      if (pending.size) await CONFIG.Combatant.documentClass.createDocuments([...pending.values()], { parent: combat });
      const parents = coInitiativeParents(combat);
      const updates = combat.combatants.contents.flatMap((child) => {
        const parent = combat.combatants.get(parents.get(child.id));
        return parent && child.initiative !== parent.initiative ? [{ _id: child.id, initiative: parent.initiative }] : [];
      });
      if (updates.length) await combat.updateEmbeddedDocuments("Combatant", updates);
      combat.setupTurns();
      const nextId = parents.get(activeId) ?? activeId;
      const index = combat.turns.findIndex((entry) => entry.id === nextId);
      if (combat.started && index >= 0 && (combat._source?.turn ?? combat.turn) !== index) await combat.update({ turn: index });
    } else combat.setupTurns();
    ui.combat?.render();
  }
  hudTracker?.render?.();
  refreshTurnMarkers();
}

export function renderCoInitiative(app, html) {
  const root = html?.[0] ?? html ?? app.element;
  if (root?.id !== "pf2e-hud-tracker") return;
  hudTracker = app;
  const combat = app.viewed;
  if (!combat) return;
  root.querySelectorAll(".ts-co-initiative").forEach((row) => row.remove());
  for (const row of root.querySelectorAll("li.combatant[data-combatant-id]")) {
    const parent = combat.combatants.get(row.dataset.combatantId);
    if (!parent) continue;
    let anchor = row;
    for (const child of children(combat, parent)) {
      if (!child.visible || (!game.user.isGM && parent.hidden)) continue;
      const element = document.createElement("li");
      element.className = "ts-co-initiative";
      element.classList.toggle("active", row.classList.contains("active"));
      element.classList.toggle("defeated", child.isDefeated);
      element.style.height = `${Math.max(24, (row.getBoundingClientRect().height || 64) / 2)}px`;
      if (root.classList.contains("collapsed") && !row.classList.contains("active") && !row.classList.contains("next")) element.hidden = true;
      const branch = document.createElement("span"); branch.textContent = "└";
      const image = document.createElement("img"); image.src = child.token?.texture?.src || child.actor?.img || "icons/svg/mystery-man.svg";
      const name = document.createElement("span");
      name.textContent = game.user.isGM || !game.pf2e.settings.tokens.nameVisibility || child.playersCanSeeName
        ? child.name : game.i18n.localize("COMBAT.UnknownCombatant");
      element.append(branch, image, name);
      element.addEventListener("dblclick", () => { if (child.actor?.isOwner) child.actor.sheet.render(true); });
      anchor.after(element); anchor = element;
    }
  }
}

Hooks.once("init", installCombatWrappers);
Hooks.once("ready", installTurnMarkerWrapper);
Hooks.once("ready", scheduleSync);
Hooks.on("canvasReady", scheduleSync);
for (const hook of ["updateCombat", "deleteCombat"]) Hooks.on(hook, refreshTurnMarkers);
Hooks.on("updateToken", (token, changes) => {
  if (changes.flags || "actorId" in changes || "actorLink" in changes) scheduleSync();
});
for (const hook of ["createCombatant", "deleteCombatant", "updateCombatant", "createToken", "deleteToken"]) Hooks.on(hook, scheduleSync);
for (const hook of ["createItem", "updateItem", "deleteItem"]) Hooks.on(hook, (item) => {
  if (item.actor && ["action", "feat"].includes(item.type)) scheduleSync();
});
Hooks.on("renderApplicationV2", renderCoInitiative);

Hooks.on("renderItemSheet", (app, html) => {
  const item = app.item ?? app.document;
  const root = html?.[0] ?? html;
  if (!root?.querySelector || isActionPlusFeatureEnabled(item, FEATURE)) return;
  if (!["mountedCombat", "familiarOwner"].some((id) => isActionPlusFeatureEnabled(item, id))) return;
  root.querySelector(".ts-co-implicit")?.remove();
  const members = automaticMembers(item.actor);
  if (members.length) root.querySelector(".ts-utility-feature-blocks")?.insertAdjacentHTML("beforeend",
    `<fieldset class="ts-co-implicit"><legend>${localize("FeatureLabel")}</legend>${members.map((entry) => `<div class="ts-co-member-row">${escapeHtml(entry.name)}</div>`).join("")}</fieldset>`);
});
