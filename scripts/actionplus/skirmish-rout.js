import { MODULE_ID, I18N_PREFIX, escapeHtml } from "../core.js";
import { skirmishPairs, leaderCanCommand } from "./skirmish.js";
import { representsToken } from "./co-initiative.js";

const FLAG = "skirmishRout";
const MARKER = "action:skirmish-rout";
const TRAITS = ["mental", "fear", "emotion"];
const localize = (key) => game.i18n.localize(`${I18N_PREFIX}.ActionPlus.CoInitiative.${key}`);
const damageContexts = new Map();
const damageIds = new WeakMap();
const rolling = new Set();
const requests = new Set();

export function routDC(level, pwol = false) {
  const values = [13, 14, 15, 16, 18, 19, 20, 22, 23, 24, 26, 27, 28, 30, 31, 32, 34, 35, 36, 38, 39, 40, 42, 44, 46, 48, 50];
  if (!Number.isInteger(level) || level < -1 || level > 25) return null;
  return values[level + 1] - (pwol ? Math.max(0, level) : 0);
}
export function crossedThreshold(oldHP, newHP, thresholds = []) {
  return newHP < oldHP && thresholds.some((threshold) => oldHP > threshold.hp && newHP <= threshold.hp);
}
const unconscious = (actor) => actor?.hasCondition?.("unconscious") || actor?.isDead || (actor?.system?.attributes?.hp?.value ?? 1) <= 0;

function encountersFor(actor) {
  const results = [];
  for (const combat of game.combats?.contents ?? []) {
    if (!combat.scene) continue;
    const pairs = skirmishPairs(combat.scene);
    const activePairs = pairs.filter(({ leader, segments }) => combat.combatants.contents.some((c) => representsToken(c, leader))
      && combat.combatants.contents.some((c) => segments.some((s) => representsToken(c, s))));
    if (!activePairs.length) continue;
    for (const combatant of combat.combatants.contents) {
      if (combatant.isDefeated || !combatant.actor?.system?.traits?.value?.includes("troop")) continue;
      const leaders = activePairs.filter(({ segments }) => segments.some((s) => representsToken(combatant, s))).map((p) => p.leader);
      const sameTroop = combatant.actor.uuid === actor.uuid || (combatant.tokens ?? []).some((t) => t.actor?.uuid === actor.uuid);
      const lostLeader = leaders.some((leader) => leader.actor?.uuid === actor.uuid);
      if (sameTroop || lostLeader) results.push({ combat, combatant, leaders, sameTroop, lostLeader });
    }
  }
  return results;
}

function immune(actor) {
  const options = new Set(TRAITS.map((t) => `item:trait:${t}`));
  return (actor.attributes?.immunities ?? []).some((immunity) => immunity.test?.(options));
}

export async function requestRout(actor, snapshot) {
  const hp = actor.system?.attributes?.hp?.value;
  const lost = !snapshot.unconscious && unconscious(actor);
  const crossed = crossedThreshold(snapshot.hp, hp, snapshot.thresholds);
  if (!lost && !crossed) return;
  const encounters = snapshot.encounters ? snapshot.encounters.map((entry) => {
    const combat = game.combats.contents.find((combat) => combat.uuid === entry.combatUuid);
    const combatant = combat?.combatants.contents.find((combatant) => combatant.id === entry.combatantId);
    return { ...entry, combat, combatant };
  }).filter(({ combatant }) => combatant && !combatant.isDefeated) : encountersFor(actor);
  for (const { combat, combatant, sameTroop, lostLeader } of encounters) {
    if (!(sameTroop && crossed) && !(lostLeader && lost)) continue;
    const troop = combatant.actor;
    if (immune(troop)) continue;
    const key = `${combat.uuid}:${combatant.id}:${snapshot.event}`;
    // The same damage roll can hit both troop and leader. Its morale check is shared.
    if (requests.has(key) || game.messages.contents.some((message) => message.getFlag(MODULE_ID, FLAG)?.key === key)) continue;
    requests.add(key);
    const dc = routDC(snapshot.level, game.pf2e.settings.variants.pwol.enabled);
    try { await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor: troop, token: combatant.token }),
      content: `<section class="ts-skirmish-rout"><h3>${escapeHtml(localize("Rout"))}: ${escapeHtml(troop.name)}</h3>
        <p>${escapeHtml(localize("RoutHint"))}</p><label>${escapeHtml(localize("RoutDC"))} <input type="number" class="ts-rout-dc" min="0" value="${dc ?? ""}"></label>
        <button type="button" data-ts-rout>${escapeHtml(localize("RoutRoll"))}</button></section>`,
      flags: { [MODULE_ID]: { [FLAG]: { key, combatUuid: combat.uuid, combatantId: combatant.id, dc, resolved: false } } },
    }); } finally { requests.delete(key); }
  }
}

export function installRoutWrappers() {
  for (const type of ["character", "npc"]) {
    const prototype = CONFIG.PF2E.Actor.documentClasses[type].prototype;
    const original = prototype.applyDamage;
    if (!original || Object.hasOwn(prototype, "__tsRoutDamage")) continue;
    prototype.__tsRoutDamage = true;
    const update = prototype.update;
    prototype.update = async function (changes = {}, options = {}) {
      const changesHP = "system.attributes.hp.value" in changes || changes.system?.attributes?.hp?.value !== undefined;
      if (!changesHP || options.fromTroop || damageContexts.has(this.uuid)) return update.call(this, changes, options);
      // Capture before NPC._preUpdate mirrors the damage into the other segments.
      const before = snapshot(this);
      const result = await update.call(this, changes, { ...options, tsSkirmishRoutHandled: true });
      if (result) await requestRout(result, before);
      return result;
    };
    prototype.applyDamage = async function (args) {
      const uuid = args.token?.actor?.uuid ?? this.uuid;
      let event = foundry.utils.randomID();
      if (args.damage && typeof args.damage === "object") {
        if (!damageIds.has(args.damage)) damageIds.set(args.damage, event);
        event = damageIds.get(args.damage);
      }
      const previous = damageContexts.get(uuid);
      const levelOption = [...args.rollOptions ?? []].find((o) => /^origin:level:-?\d+$/.test(o));
      damageContexts.set(uuid, { event, level: args.item?.actor?.level ?? (levelOption ? Number(levelOption.split(":").at(-1)) : null) });
      // Synthetic troop actors mirror HP to other segments during _preUpdate.
      // Capture before PF2e starts that work, not in the later preUpdateActor hook.
      const before = snapshot(args.token?.actor ?? this);
      try {
        const result = await original.call(this, args);
        // Toolbelt/PF2e call applyDamage on a contextual clone and return that
        // unchanged clone. Only the token's persisted actor has the new HP.
        await requestRout(args.token?.actor ?? result ?? this, before);
        return result;
      }
      finally { if (previous) damageContexts.set(uuid, previous); else damageContexts.delete(uuid); }
    };
  }
  const check = game.pf2e.Check;
  const original = check.roll;
  check.roll = function (statistic, context = {}, ...rest) {
    if (context.options?.has(MARKER) && context.options.has("skirmish:boosted-morale")) {
      context.dosAdjustments = [...context.dosAdjustments ?? [], { adjustments: { all: { label: localize("Morale"), amount: 1 } } }];
    }
    return original.call(this, statistic, context, ...rest);
  };
}

function snapshot(actor) {
  return { hp: actor.system?.attributes?.hp?.value, thresholds: foundry.utils.deepClone(actor.system?.attributes?.hp?.thresholds ?? []),
    encounters: encountersFor(actor).map(({ combat, combatant, sameTroop, lostLeader }) => ({
      combatUuid: combat.uuid, combatantId: combatant.id, sameTroop, lostLeader,
    })), unconscious: unconscious(actor), event: foundry.utils.randomID(), ...damageContexts.get(actor.uuid) };
}
Hooks.once("ready", installRoutWrappers);
Hooks.on("preUpdateActor", (actor, changes, options) => {
  if (options.fromTroop || options.tsSkirmishRoutHandled || damageContexts.has(actor.uuid)) return; // Handled around applyDamage.
  if ("system.attributes.hp.value" in changes || changes.system?.attributes?.hp?.value !== undefined) options.tsSkirmishRout = snapshot(actor);
});
Hooks.on("updateActor", (actor, _changes, options, userId) => {
  if (userId === game.user.id && options.tsSkirmishRout) void requestRout(actor, options.tsSkirmishRout).catch(console.error);
});
Hooks.on("preCreateItem", (item, _data, options) => {
  if (item.actor && item.type === "condition" && item.slug === "unconscious") options.tsSkirmishRout = snapshot(item.actor);
});
Hooks.on("createItem", (item, options, userId) => {
  if (userId === game.user.id && options.tsSkirmishRout) void requestRout(item.actor, options.tsSkirmishRout).catch(console.error);
});

Hooks.on("renderChatMessageHTML", (message, html) => {
  const state = message.getFlag(MODULE_ID, FLAG);
  const button = html.querySelector("[data-ts-rout]");
  if (!state || !button) return;
  button.disabled = state.resolved || !game.user.isGM;
  if (state.resolved) button.textContent = localize("RoutResolved");
  button.addEventListener("click", async () => {
    if (!game.user.isGM || rolling.has(message.id) || message.getFlag(MODULE_ID, FLAG)?.resolved) return;
    const input = html.querySelector(".ts-rout-dc");
    if (!input.value.trim()) return ui.notifications.warn(localize("RoutMissingDC"));
    const dc = Number(input.value);
    if (!Number.isFinite(dc) || dc < 0) return;
    rolling.add(message.id); button.disabled = true;
    try {
      const combat = await fromUuid(state.combatUuid);
      const combatant = combat?.combatants.get(state.combatantId);
      const actor = combatant?.actor;
      if (!actor || combatant.isDefeated) return;
      if (immune(actor)) { await message.setFlag(MODULE_ID, FLAG, { ...state, resolved: true }); return; }
      const led = skirmishPairs(combat.scene).some(({ leader, segments }) => leaderCanCommand(leader)
        && combat.combatants.contents.some((c) => representsToken(c, leader) && !c.isDefeated)
        && segments.some((s) => representsToken(combatant, s)));
      const roll = await actor.saves.will.check.roll({ dc: { value: dc }, title: localize("Rout"), traits: TRAITS,
        token: combatant.token, extraRollOptions: [MARKER, ...TRAITS.map((t) => `item:trait:${t}`), ...(led ? ["skirmish:boosted-morale"] : [])] });
      if (!roll) return;
      const degree = roll.degreeOfSuccess ?? roll.options?.degreeOfSuccess;
      if (!Number.isInteger(degree)) return;
      await message.setFlag(MODULE_ID, FLAG, { ...state, resolved: true, degree, dc });
      if (degree === 1 || degree === 2) {
        const value = degree === 1 ? 2 : 1;
        const current = actor.getCondition("frightened")?.value ?? 0;
        if (current < value) await actor.increaseCondition("frightened", { value: value - current, max: value });
      } else if (degree === 0) {
        await combatant.update({ defeated: true, [`flags.${MODULE_ID}.skirmishRouted`]: true });
        await actor.increaseCondition("fleeing");
      }
    } finally { rolling.delete(message.id); button.disabled = Boolean(message.getFlag(MODULE_ID, FLAG)?.resolved); }
  });
});
