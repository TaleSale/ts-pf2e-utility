import { MODULE_ID, I18N_PREFIX } from "../core.js";
import { isActionPlusFeatureEnabled } from "./actionplus.js";
import { matchingTokens, representsToken } from "./co-initiative.js";

const GENERATED = "skirmishBond";
const localize = (key) => game.i18n.localize(`${I18N_PREFIX}.ActionPlus.CoInitiative.${key}`);

export function leaderCanCommand(leader) {
  const actor = leader.actor;
  return actor && !actor.isDead && actor.canAct !== false
    && !actor.hasCondition?.("unconscious") && (actor.system?.attributes?.hp?.value ?? 1) > 0;
}

export function leaderMount(leader) {
  if (!leader.actor?.getFlag?.(MODULE_ID, "ridingEnabled")) return null;
  for (const item of leader.actor.items?.contents ?? []) {
    if (!isActionPlusFeatureEnabled(item, "mountedCombat")) continue;
    const uuid = item.getFlag(MODULE_ID, "mountedCombat")?.mountUuid;
    if (uuid) return matchingTokens(leader.parent, { uuid })[0] ?? null;
  }
  return null;
}

function movementPairs(scene) {
  return skirmishPairs(scene).filter(({ segments }) => segments.some((s) => (s.actor?.system?.attributes?.hp?.value ?? 1) > 0)
    && !(game.combats?.contents ?? []).some((combat) => combat.scene?.id === scene.id
      && combat.combatants.contents.some((c) => c.isDefeated && segments.some((s) => representsToken(c, s)))));
}

export function skirmishPairs(scene) {
  const pairs = [];
  for (const leader of scene?.tokens?.contents ?? []) {
    for (const item of leader.actor?.items?.contents ?? []) {
      if (!["action", "feat"].includes(item.type) || !isActionPlusFeatureEnabled(item, "coInitiative")) continue;
      const config = item.getFlag(MODULE_ID, "coInitiative");
      if (!config?.leader) continue;
      for (const [memberIndex, member] of (config.members ?? []).entries()) {
        if (!member.troop) continue;
        let segments = matchingTokens(scene, member).filter((token) => token !== leader);
        // A token UUID selects its entire formation, never another formation of the same actor.
        const formation = segments.length === 1 && segments[0].flags?.pf2e?.troop?.id;
        if (formation) segments = scene.tokens.contents.filter((token) => token.flags?.pf2e?.troop?.id === formation);
        if (segments.length) pairs.push({ leader, segments, bonds: member.bonds ?? [], item, memberIndex });
      }
    }
  }
  return pairs;
}

export function insideSegments(leader, position, segments) {
  const size = Number(leader.parent?.grid?.size) || 100;
  const x = position.x ?? leader.x, y = position.y ?? leader.y;
  const width = (position.width ?? leader.width) * size, height = (position.height ?? leader.height) * size;
  // Partition at every segment edge; checking each rectangle covers unions and gaps,
  // including leaders spanning two adjacent segments.
  const xs = [x, x + width], ys = [y, y + height];
  for (const segment of segments) {
    for (const edge of [segment.x, segment.x + segment.width * size]) if (edge > x && edge < x + width) xs.push(edge);
    for (const edge of [segment.y, segment.y + segment.height * size]) if (edge > y && edge < y + height) ys.push(edge);
  }
  xs.sort((a, b) => a - b); ys.sort((a, b) => a - b);
  for (let i = 1; i < xs.length; i++) for (let j = 1; j < ys.length; j++) {
    const cx = (xs[i - 1] + xs[i]) / 2, cy = (ys[j - 1] + ys[j]) / 2;
    if (!segments.some((s) => cx >= s.x && cx <= s.x + s.width * size && cy >= s.y && cy <= s.y + s.height * size)) return false;
  }
  return true;
}

function anchorFor(leader, segments) {
  const size = Number(leader.parent?.grid?.size) || 100;
  const x = leader.x + leader.width * size / 2, y = leader.y + leader.height * size / 2;
  return segments.find((s) => x >= s.x && x < s.x + s.width * size && y >= s.y && y < s.y + s.height * size);
}

export function installSkirmishMovement() {
  const cls = CONFIG.Token.documentClass;
  if (cls.__tsSkirmishMovement) return;
  cls.__tsSkirmishMovement = true;
  const original = cls.updateDocuments;
  cls.updateDocuments = function (updates = [], operation = {}) {
    const scene = operation.parent;
    if (!scene?.tokens || operation.tsSkirmishPlacement || operation[`${MODULE_ID}.mountedCombat`]) return original.call(this, updates, operation);
    if (!updates.some((update) => "x" in update || "y" in update)
      && !Object.values(operation.movement ?? {}).some((movement) => movement.waypoints?.length)) {
      return original.call(this, updates, operation);
    }
    const pairs = movementPairs(scene);
    if (!pairs.length) return original.call(this, updates, operation);
    updates = foundry.utils.deepClone(updates);
    operation = { ...operation, movement: foundry.utils.deepClone(operation.movement ?? {}) };
    const carried = new Set();
    for (const pair of pairs) {
      const { segments } = pair;
      const mount = leaderMount(pair.leader);
      for (const leader of [mount, pair.leader].filter(Boolean)) {
      if (segments.some((segment) => segment.id === leader.id)) continue;
      if (carried.has(leader.id)) continue;
      const anchor = anchorFor(leader, segments);
      if (!anchor) continue;
      const change = updates.find((u) => u._id === anchor.id);
      const movement = operation.movement[anchor.id];
      if (!movement?.waypoints?.length && !(change && ("x" in change || "y" in change))) continue;
      if (!leader.canUserModify(game.user, "update")) continue;
      carried.add(leader.id);
      let target = updates.find((u) => u._id === leader.id);
      if (!target) updates.push(target = { _id: leader.id });
      const dx = leader.x - anchor.x, dy = leader.y - anchor.y;
      if (movement?.waypoints?.length) {
        let previous = { x: anchor.x, y: anchor.y, elevation: anchor.elevation };
        operation.movement[leader.id] = { ...movement, id: foundry.utils.randomID(), planned: false,
          constrainOptions: { ...movement.constrainOptions, ignoreWalls: true, ignoreCost: true },
          waypoints: movement.waypoints.map((point) => {
            previous = { ...previous, ...Object.fromEntries(Object.entries(point).filter(([, value]) => value !== undefined)) };
            return { ...previous, x: previous.x + dx, y: previous.y + dy,
              elevation: previous.elevation + (leader.elevation - anchor.elevation),
              width: leader.width, height: leader.height, depth: leader.depth, shape: foundry.utils.deepClone(leader.shape) };
          }) };
      } else Object.assign(target, { x: (change.x ?? anchor.x) + dx, y: (change.y ?? anchor.y) + dy,
        elevation: (change.elevation ?? anchor.elevation) + (leader.elevation - anchor.elevation) });
      }
    }
    // Validate before submitting the batch: do not leave a formation behind while its leader is rejected.
    for (const leader of new Set(pairs.map((pair) => pair.leader))) {
      if (carried.has(leader.id)) continue;
      const segments = pairs.filter((pair) => pair.leader === leader).flatMap((pair) => pair.segments);
      const mover = leaderMount(leader) ?? leader;
      if (segments.some((s) => s.id === mover.id)) continue;
      const update = updates.find((u) => u._id === mover.id);
      const path = operation.movement[mover.id]?.waypoints ?? (update && ("x" in update || "y" in update) ? [update] : []);
      let previous = { x: mover.x, y: mover.y };
      for (const point of path) {
        const next = { ...previous, ...point };
        const steps = Math.max(1, Math.ceil(Math.hypot(next.x - previous.x, next.y - previous.y) / ((scene.grid.size || 100) / 4)));
        for (let step = 1; step <= steps; step++) {
          const position = { ...next, x: previous.x + (next.x - previous.x) * step / steps, y: previous.y + (next.y - previous.y) * step / steps };
          if (!insideSegments(mover, position, segments)) {
            ui.notifications.warn(localize("InsideTroop"));
            return Promise.resolve([]);
          }
        }
        previous = next;
      }
    }
    return original.call(this, updates, operation);
  };
}

async function syncSkirmishes() {
  if (game.users.activeGM?.id !== game.user.id) { refreshLeaderOrder(); return; }
  const desired = new Map();
  for (const scene of game.scenes?.contents ?? []) {
    for (const pair of movementPairs(scene)) {
      const { leader, segments, bonds } = pair;
      const mount = leaderMount(leader);
      const occupant = mount ?? leader;
      const anchor = anchorFor(occupant, segments) ?? segments.find((s) => s.width >= occupant.width && s.height >= occupant.height);
      if (anchor) {
        const position = insideSegments(occupant, occupant, segments) ? {} : { x: anchor.x, y: anchor.y };
        if (!mount && leader.elevation !== anchor.elevation) position.elevation = anchor.elevation;
        if (Object.keys(position).length) await occupant.update(position, { animate: false, tsSkirmishPlacement: true });
        // The document sort is used for hit testing as well as rendering in Foundry v14.
        const sort = Math.max(...segments.map((s) => s.sort ?? 0), mount?.sort ?? 0) + 1;
        if ((leader.sort ?? 0) < sort) await leader.update({ sort }, { tsSkirmishPlacement: true });
      }
      if (!leaderCanCommand(leader)) continue;
      for (const actor of new Set(segments.map((s) => s.actor).filter(Boolean))) {
        if (!desired.has(actor)) desired.set(actor, new Set());
        for (const bond of [...bonds, ...actor.getFlag?.(MODULE_ID, "skirmishBonds") ?? []]) desired.get(actor).add(bond.uuid);
      }
    }
  }
  const actors = new Set([...(game.actors?.contents ?? []), ...desired.keys(),
    ...(game.scenes?.contents ?? []).flatMap((s) => s.tokens.contents.map((t) => t.actor).filter(Boolean))]);
  for (const actor of actors) {
    const wanted = desired.get(actor) ?? new Set();
    const generated = actor.items.contents.filter((item) => item.getFlag(MODULE_ID, GENERATED));
    const remove = generated.filter((item) => !wanted.has(item.getFlag(MODULE_ID, GENERATED))).map((item) => item.id);
    if (remove.length) await actor.deleteEmbeddedDocuments("Item", remove);
    for (const uuid of wanted) {
      if (actor.items.contents.some((item) => item.getFlag(MODULE_ID, GENERATED) === uuid || item.sourceId === uuid)) continue;
      let source;
      try { source = await fromUuid(uuid); } catch { continue; }
      if (source?.documentName !== "Item" || !["action", "feat"].includes(source.type)) continue;
      const data = source.toObject(); delete data._id;
      if (actor.type === "npc" && data.type === "feat") data.type = "action";
      foundry.utils.setProperty(data, `flags.${MODULE_ID}.${GENERATED}`, uuid);
      await actor.createEmbeddedDocuments("Item", [data]);
    }
  }
  refreshLeaderOrder();
}

const orderedTokens = new Map();
let renderScene = null;
let renderPairs = null;
let renderParticipants = new Set();
function invalidateRenderPairs() {
  renderPairs = null;
}
function refreshLeaderOrder(refreshedToken) {
  if (!globalThis.canvas?.ready) return;
  // refreshToken runs for every token, often every animation frame. Resolve
  // actor abilities only after a document/encounter change, never per frame.
  const rebuild = renderPairs === null || renderScene !== canvas.scene;
  if (rebuild) {
    renderScene = canvas.scene;
    renderPairs = movementPairs(canvas.scene);
    renderParticipants = new Set(renderPairs.flatMap(({ leader, segments }) => [leader, ...segments]));
  } else if (refreshedToken && !renderParticipants.has(refreshedToken.document)) return;
  const current = new Set(renderPairs.map((pair) => pair.leader.object));
  for (const [token, zIndex] of orderedTokens) {
    if (token.destroyed || !token.mesh) { orderedTokens.delete(token); continue; }
    if (!current.has(token)) {
      if (token.mesh.sort !== token.document.sort) {
        token.mesh.sort = token.document.sort;
        if (token.mesh.parent) token.mesh.parent.sortDirty = true;
      }
      if (token.zIndex !== zIndex) {
        token.zIndex = zIndex;
        if (token.parent) token.parent.sortDirty = true;
      }
      orderedTokens.delete(token);
    }
  }
  for (const { leader, segments } of renderPairs) {
    const token = leader.object;
    if (!token?.mesh) continue;
    if (!orderedTokens.has(token)) orderedTokens.set(token, token.zIndex);
    const sort = Math.max(leader.sort ?? 0, ...segments.map((s) => (s.sort ?? 0) + 1));
    const zIndex = Math.max(token.zIndex ?? 0, ...segments.map((s) => (s.object?.zIndex ?? 0) + 1));
    if (token.mesh.sort !== sort) {
      token.mesh.sort = sort;
      if (token.mesh.parent) token.mesh.parent.sortDirty = true;
    }
    if (token.zIndex !== zIndex) {
      token.zIndex = zIndex;
      if (token.parent) token.parent.sortDirty = true;
    }
  }
}

let queue = null;
let syncPending = false;
function schedule() {
  invalidateRenderPairs();
  syncPending = true;
  // At most one running pass and one pending pass, including events emitted by
  // our own embedded-item updates. Do not accumulate an unbounded promise chain.
  if (!queue) queue = Promise.resolve().then(async () => {
    try {
      while (syncPending) {
        syncPending = false;
        try { await syncSkirmishes(); }
        catch (error) { console.error(`${MODULE_ID} | Skirmish`, error); }
      }
    } finally { queue = null; }
  });
  return queue;
}
Hooks.once("init", installSkirmishMovement);
for (const hook of ["ready", "canvasReady", "createToken", "deleteToken", "createCombatant", "deleteCombatant", "updateCombatant", "deleteCombat", "updateCombat"]) Hooks.on(hook, schedule);
Hooks.on("updateActor", (_actor, changes) => {
  if (changes.system || changes.flags || Object.keys(changes).some((key) => key.startsWith("system.") || key.startsWith("flags."))) schedule();
});
Hooks.on("updateToken", (_token, changes, options) => { if (!options?.tsSkirmishPlacement && (changes.flags || "sort" in changes || "width" in changes || "height" in changes || "actorId" in changes || "actorLink" in changes)) schedule(); });
for (const hook of ["createItem", "updateItem", "deleteItem"]) Hooks.on(hook, (item) => { if (item.actor && ["action", "feat", "condition"].includes(item.type)) schedule(); });
Hooks.on("refreshToken", refreshLeaderOrder);
