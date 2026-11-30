import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../scripts/actionplus/co-initiative.js", import.meta.url), "utf8")
  .replace(/^import .*;\r?\n/gm, "").replaceAll("export async function", "async function").replaceAll("export function", "function");

function harness() {
  const documents = new Map();
  const events = [];
  let feature;
  class Combat {
    constructor() {
      this.scene = { tokens: { contents: [] } };
      this.combatants = { contents: [], get(id) { return this.contents.find((entry) => entry.id === id); }, some(fn) { return this.contents.some(fn); } };
      this.turns = []; this.turn = 0; this.round = 1; this.started = true;
    }
    get combatant() { return this.turns[this.turn]; }
    setupTurns() { return this.turns = [...this.combatants.contents]; }
    async _onStartTurn(parent, options) {
      if (parent.flags.pf2e.roundOfLastTurn !== options.round) await parent.onStartTurn();
    }
    async _onEndTurn(parent, options) {
      if (!options.skipped && parent.flags.pf2e.roundOfLastTurnEnd !== options.round) await parent.onEndTurn(options);
    }
  }
  const context = vm.createContext({
    MODULE_ID: "ts-pf2e-utility", I18N_PREFIX: "TS_PF2E_UTILITY", console,
    escapeHtml: String, fromUuidSync: (uuid) => documents.get(uuid),
    registerActionPlusFeature: (value) => { feature = value; },
    isActionPlusFeatureEnabled: (item) => item.enabled,
    Hooks: { once() {}, on() {}, callAll: (...args) => events.push(args) },
    CONFIG: { Combat: { documentClass: Combat } },
    game: { user: { id: "gm" } },
  });
  vm.runInContext(source, context);
  context.installCombatWrappers();
  const combat = new Combat();
  function member(id, type = "npc") {
    const actor = { uuid: `Actor.${id}`, documentName: "Actor", type, items: { contents: [] }, rules: [],
      update: async () => {}, recharge: async () => {} };
    const token = { uuid: `Scene.scene.Token.${id}`, documentName: "Token", parent: combat.scene, actor };
    documents.set(actor.uuid, actor); documents.set(token.uuid, token);
    combat.scene.tokens.contents.push(token);
    const entry = { id, actor, token, flags: { pf2e: {} }, starts: 0, ends: 0,
      async onStartTurn() { this.starts++; this.flags.pf2e.roundOfLastTurn = combat.round; },
      async onEndTurn({ round }) { this.ends++; this.flags.pf2e.roundOfLastTurnEnd = round; },
      async update(data) { for (const [key, value] of Object.entries(data)) this.flags.pf2e[key.split(".").at(-1)] = value; },
    };
    combat.combatants.contents.push(entry);
    return entry;
  }
  function link(parent, ...children) {
    parent.actor.items.contents.push({ type: "feat", enabled: true, getFlag: () => ({ members: children.map((entry) => ({ uuid: entry.token.uuid })) }) });
  }
  return { context, combat, member, link, events, feature };
}

test("character feats support multiple companions and remove them from turn navigation", () => {
  const { combat, member, link, feature } = harness();
  assert.deepEqual(Array.from(feature.itemTypes), ["action", "feat"]);
  const owner = member("owner", "character"), child = member("child"), second = member("second"), enemy = member("enemy");
  combat.setupTurns(); combat.turn = 3;
  link(owner, child, second);
  assert.deepEqual(Array.from(combat.setupTurns(), (entry) => entry.id), ["owner", "enemy"]);
  assert.equal(combat.combatant, enemy);
  owner.actor.items.contents = [];
  combat.setupTurns();
  assert.equal(combat.turns.length, 4);
  assert.equal(combat.combatant, enemy);
});

test("cycles fail open and chains share the root owner's turn", () => {
  const { context, combat, member, link } = harness();
  const a = member("a"), b = member("b"), c = member("c");
  link(a, b); link(b, c);
  assert.equal(context.coInitiativeParents(combat).get("c"), "a");
  link(c, a);
  assert.equal(context.coInitiativeParents(combat).size, 0);
  assert.equal(combat.setupTurns().length, 3);
});

test("start and end events run once per round for all companions", async () => {
  const { combat, member, link } = harness();
  const owner = member("owner"), child = member("child"), second = member("second");
  link(owner, child, second); combat.setupTurns();
  for (let i = 0; i < 2; i++) {
    await combat._onStartTurn(owner, { round: 1 });
    await combat._onEndTurn(owner, { round: 1 });
  }
  for (const entry of [owner, child, second]) {
    assert.equal(entry.starts, 1); assert.equal(entry.ends, 1);
  }
  combat.round = 2;
  await combat._onEndTurn(owner, { round: 2, skipped: true });
  assert.equal(child.ends, 1);
  await combat._onStartTurn(owner, { round: 2 });
  await combat._onEndTurn(owner, { round: 2 });
  assert.equal(child.starts, 2); assert.equal(child.ends, 2);
});

test("native familiar processing is not duplicated but hooks and round flags advance", async () => {
  const { combat, member, link, events } = harness();
  const owner = member("owner", "character"), familiar = member("familiar", "familiar");
  owner.actor.familiar = familiar.actor;
  let recharge = 0, rules = 0;
  familiar.actor.recharge = async () => { recharge++; };
  familiar.actor.rules = [{ onUpdateEncounter: async () => { rules++; } }];
  link(owner, familiar); combat.setupTurns();
  for (let i = 0; i < 2; i++) {
    await combat._onStartTurn(owner, { round: 1 });
    await combat._onEndTurn(owner, { round: 1 });
  }
  assert.equal(familiar.starts, 0); assert.equal(familiar.ends, 0);
  assert.equal(recharge, 1); assert.equal(rules, 1);
  assert.equal(events.length, 2);
  assert.equal(familiar.flags.pf2e.roundOfLastTurnEnd, 1);
});

test("actor references reject ambiguous scene copies; token references remain exact", () => {
  const { context, combat, member, link } = harness();
  const owner = member("owner"), child = member("child");
  owner.actor.items.contents.push({ type: "action", enabled: true, getFlag: () => ({ members: [{ uuid: child.actor.uuid }] }) });
  assert.equal(context.coInitiativeParents(combat).get(child.id), owner.id);
  combat.scene.tokens.contents.push({ ...child.token, uuid: "Scene.scene.Token.copy" });
  assert.equal(context.coInitiativeParents(combat).size, 0);
  link(owner, child);
  assert.equal(context.coInitiativeParents(combat).get(child.id), owner.id);
});

test("an actor reference resolves a single unlinked NPC token", () => {
  const { context, combat, member } = harness();
  const owner = member("owner"), child = member("child");
  const baseActor = child.actor;
  baseActor.id = "child";
  child.token.actorId = baseActor.id;
  child.actor = child.token.actor = { ...baseActor, uuid: `${child.token.uuid}.Actor.child` };
  owner.actor.items.contents.push({ type: "action", enabled: true, getFlag: () => ({ members: [{ uuid: baseActor.uuid }] }) });
  assert.equal(context.coInitiativeParents(combat).get(child.id), owner.id);
});

test("sync creates linked minions and eidolons through the Combatant API, bypassing PF2e's encounter exclusion", async () => {
  const { context, combat, member, link } = harness();
  const owner = member("owner", "character"), minion = member("minion"), eidolon = member("eidolon");
  combat.scene.id = "scene";
  for (const entry of [owner, minion, eidolon]) {
    entry.token.id = entry.tokenId = entry.id;
    entry.token.actorId = entry.id;
    entry.sceneId = "scene";
    entry.initiative = null;
  }
  link(owner, minion, eidolon);
  combat.combatants.contents = [owner];
  combat.setupTurns();
  combat.createEmbeddedDocuments = () => { throw new Error("PF2e rejects minions and eidolons here"); };
  let creations = 0;
  context.CONFIG.Combatant = { documentClass: {
    async createDocuments(data, options) {
      creations++;
      assert.equal(options.parent, combat);
      assert.deepEqual(Array.from(data, (entry) => entry.tokenId), ["minion", "eidolon"]);
      combat.combatants.contents.push(minion, eidolon);
      return [minion, eidolon];
    },
  } };
  context.game.users = { activeGM: { id: "gm" } };
  context.game.combats = { contents: [combat] };
  context.ui = { combat: { render() {} } };
  await context.syncCombats();
  await context.syncCombats();
  assert.equal(creations, 1, "subsequent sync must not add duplicates");
  assert.equal(combat.combatants.contents.length, 3);
  assert.deepEqual(Array.from(combat.turns, (entry) => entry.id), ["owner"]);
  await combat._onEndTurn(owner, { round: 1 });
  assert.equal(minion.ends, 1);
  assert.equal(eidolon.ends, 1);
});

function troop(h, id, size = 3, base = null) {
  const entry = h.member(id);
  entry.sceneId = h.combat.scene.id = "scene";
  entry.flags.pf2e.troop = id;
  entry.actor.id = base?.id ?? id;
  entry.actor.system = { traits: { value: ["troop"] } };
  const tokens = [entry.token];
  for (let i = 1; i < size; i++) {
    const token = { ...entry.token, uuid: `${entry.token.uuid}-${i}` };
    h.combat.scene.tokens.contents.push(token);
    tokens.push(token);
  }
  for (const token of tokens) {
    token.actorId = base?.id ?? entry.actor.id;
    token.flags = { pf2e: { troop: { id } } };
    token.turnMarker = { mode: 1 };
  }
  entry.tokens = tokens;
  entry.initiative = null;
  return entry;
}

test("actor references bind multiple troop formations; any segment selects its whole formation", () => {
  const h = harness();
  const owner = h.member("owner");
  const first = troop(h, "first"), second = troop(h, "second", 4, first.actor);
  owner.actor.items.contents.push({ type: "action", enabled: true, getFlag: () => ({ members: [{ uuid: first.actor.uuid }] }) });
  assert.equal(h.context.coInitiativeParents(h.combat).size, 2);
  assert.deepEqual(Array.from(h.combat.setupTurns(), (entry) => entry.id), ["owner"]);
  // A non-primary segment is represented by the same combatant.
  owner.actor.items.contents = [];
  h.link(owner, { token: first.tokens[0] });
  const primary = first.token;
  first.token = first.tokens[1];
  assert.equal(h.context.coInitiativeParents(h.combat).get(first.id), owner.id);
  assert.equal(h.context.coInitiativeParents(h.combat).has(second.id), false);
  first.token = primary;
});

test("sync creates exactly one native troop combatant per formation and reuses existing formations", async () => {
  const h = harness();
  const owner = h.member("owner"); owner.initiative = null;
  const first = troop(h, "first"), second = troop(h, "second", 4, first.actor);
  owner.actor.items.contents.push({ type: "action", enabled: true, getFlag: () => ({ members: [{ uuid: first.actor.uuid }] }) });
  h.combat.combatants.contents = [owner, first];
  h.combat.setupTurns();
  let creations = 0;
  h.context.CONFIG.Combatant = { documentClass: { async createDocuments(data, options) {
    creations++;
    assert.equal(options.parent, h.combat);
    assert.equal(data.length, 1);
    assert.equal(data[0].flags.pf2e.troop, "second");
    assert.equal(data[0].tokenId, undefined);
    assert.equal(data[0].actorId, undefined);
    h.combat.combatants.contents.push(second);
  } } };
  h.context.game.users = { activeGM: { id: "gm" } };
  h.context.game.combats = { contents: [h.combat] };
  h.context.ui = { combat: { render() {} } };
  await h.context.syncCombats();
  await h.context.syncCombats();
  assert.equal(creations, 1);
  await h.combat._onEndTurn(owner, { round: 1 });
  assert.equal(first.ends, 1); assert.equal(second.ends, 1);
});

test("native turn markers cover every allied troop segment, respect disabled mode, and clear on turn change", () => {
  const h = harness();
  const owner = h.member("owner"), ally = troop(h, "ally"), enemy = troop(h, "enemy");
  h.link(owner, ally);
  h.combat.setupTurns(); h.combat.isView = true;
  h.context.game.combat = h.combat;
  h.context.canvas = { tokens: { turnMarkers: new Set() } };
  h.context.CONST = { TOKEN_TURN_MARKER_MODES: { DISABLED: 0 } };
  h.context.CONFIG.Combat.settings = { turnMarker: { enabled: true } };
  class Marker { draw() { this.drawn = true; } destroy() { this.destroyed = true; } }
  class Token {
    constructor(document) { this.document = document; }
    addChildAt(marker) { return marker; }
    _refreshTurnMarker() {
      this.nativeRefresh = true;
      this.turnMarker?.destroy(); this.turnMarker = null;
      h.context.canvas.tokens.turnMarkers.delete(this);
    }
  }
  h.context.CONFIG.Token = { objectClass: Token };
  h.context.foundry = { canvas: { placeables: { tokens: { TokenTurnMarker: Marker } } } };
  h.context.installTurnMarkerWrapper();
  const tokens = ally.tokens.map((document) => new Token(document));
  for (const token of tokens) { token._refreshTurnMarker(); assert.equal(token.turnMarker.drawn, true); }
  for (const token of enemy.tokens) assert.equal(h.context.isCoInitiativeTokenActive(token), false);
  tokens[0].document.turnMarker.mode = 0;
  tokens[0]._refreshTurnMarker(); assert.equal(tokens[0].turnMarker, null);
  h.combat.turn = 1;
  for (const token of tokens) { token._refreshTurnMarker(); assert.equal(token.turnMarker, null); }
  assert.equal(h.context.canvas.tokens.turnMarkers.size, 0);
  h.combat.turn = 0; h.combat.started = false;
  assert.equal(h.context.isCoInitiativeTokenActive(ally.token), false);
});

test("mount and familiar settings automatically share initiative without a co-initiative option", () => {
  const { context, combat, member } = harness();
  const owner = member("owner", "character"), mount = member("mount"), familiar = member("familiar", "familiar");
  context.isActionPlusFeatureEnabled = (item, feature) => item.feature === feature;
  owner.actor.items.contents.push(
    { type: "action", feature: "mountedCombat", getFlag: (_scope, key) => key === "mountedCombat" ? { mountUuid: mount.token.uuid } : undefined },
    { type: "action", feature: "familiarOwner", getFlag: (_scope, key) => key === "familiarOwner" ? { familiarUuid: familiar.actor.uuid } : undefined },
  );
  assert.deepEqual(Array.from(combat.setupTurns(), (entry) => entry.id), ["owner"]);
  owner.actor.items.contents.shift();
  assert.deepEqual(Array.from(combat.setupTurns(), (entry) => entry.id), ["owner", "mount"]);
});

test("initial encounter preparation works before the turns array exists", () => {
  const { combat, member, link } = harness();
  const owner = member("owner"), companion = member("companion");
  link(owner, companion);
  delete combat.turns;
  assert.deepEqual(Array.from(combat.setupTurns(), (entry) => entry.id), ["owner"]);
});
