import { MODULE_ID, I18N_PREFIX, escapeHtml } from "../core.js";
import { skirmishPairs, leaderCanCommand } from "./skirmish.js";
import { routDC } from "./skirmish-rout.js";

const localize = (key) => game.i18n.localize(`${I18N_PREFIX}.ActionPlus.CoInitiative.${key}`);
const isTroop = (actor) => actor?.system?.traits?.value?.includes("troop");
function pairsFor(actor) {
  return (game.scenes?.contents ?? []).flatMap((scene) => skirmishPairs(scene))
    .filter(({ segments }) => segments.some((s) => s.actor?.uuid === actor.uuid || (!actor.isToken && s.actorId === actor.id)));
}
export function commandDescription(dc) {
  return `<p>${localize("CommandRequirements")}</p><p>@Check[diplomacy|dc:${dc}|traits:concentrate,auditory,linguistic] ${localize("CommandEffect")}</p>
    <p><strong>${localize("CommandSuccessLabel")}</strong> ${localize("CommandSuccess")}</p>
    <p><strong>${localize("CommandFailureLabel")}</strong> ${localize("CommandFailure")}</p>
    <p><strong>${localize("CommandCriticalFailureLabel")}</strong> ${localize("CommandCriticalFailure")}</p>`;
}
async function ensureCommand(actor) {
  if (!isTroop(actor) || !actor.isOwner) return null;
  const existing = actor.items.find((item) => item.getFlag(MODULE_ID, "skirmishCommand"));
  if (existing) return existing;
  const dc = Math.max(0, (routDC(actor.level, game.pf2e.settings.variants.pwol.enabled) ?? 15) - 2);
  const [item] = await actor.createEmbeddedDocuments("Item", [{ name: localize("Command"), type: "action", img: "icons/svg/flag.svg",
    system: { actionType: { value: "action" }, actions: { value: 2 }, category: "interaction",
      traits: { value: ["concentrate", "auditory", "linguistic"] }, description: { value: commandDescription(dc) } },
    flags: { [MODULE_ID]: { skirmishCommand: true } } }]);
  return item;
}
Hooks.on("renderActorSheet", (app, html) => {
  const actor = app.actor ?? app.document, root = html?.[0] ?? html;
  if (!isTroop(actor) || !root?.querySelector) return;
  const main = root.querySelector('.tab[data-tab="main"]');
  if (!main) return;
  const led = pairsFor(actor).some(({ leader }) => leaderCanCommand(leader));
  const bondSources = new Set(pairsFor(actor).flatMap(({ bonds }) => bonds.map((bond) => bond.uuid)));
  const items = actor.items.filter((item) => item.getFlag(MODULE_ID, "skirmishBond")
    || bondSources.has(item.sourceId) || item.getFlag(MODULE_ID, "skirmishCommand"));
  // Move the native rows, preserving PF2e's summary, chat, use, edit and drag handlers.
  // This also avoids displaying the same ability in both Passives and Bonds.
  const rows = items.map((item) => ({ item, row: main.querySelector(`[data-item-id="${item.id}"]`) }))
    .filter(({ row }) => row);
  for (const { row } of rows) row.remove();
  root.querySelector(".ts-skirmish-bonds")?.remove();
  const section = document.createElement("div");
  section.className = "ts-skirmish-bonds section-container";
  section.innerHTML = `<div class="section-header"><h4>${escapeHtml(localize("Bonds"))}</h4></div>
    <div class="section-body"><ol class="actions-list item-list"></ol></div>`;
  const list = section.querySelector(".item-list");
  for (const { item, row } of rows) {
    if (led && item.getFlag(MODULE_ID, "skirmishCommand")) continue;
    list.append(row);
  }
  const anchor = main.querySelector(".tsu-actor-corrections") ?? main.querySelector(".passives");
  if (anchor) anchor.after(section); else main.append(section);
  if (!led) void ensureCommand(actor).catch(console.error);
});
