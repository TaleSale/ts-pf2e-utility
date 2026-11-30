import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

function harness() {
  const hooks = new Map(), documents = new Map(), calls = [];
  const scene = { id: "scene", grid: { size: 100 }, tokens: { contents: [] } };
  class Token { static updateDocuments(updates, operation) { calls.push({ updates, operation }); return Promise.resolve(updates); } }
  const context = vm.createContext({ console, MODULE_ID: "ts-pf2e-utility", I18N_PREFIX: "TS_PF2E_UTILITY", escapeHtml: String,
    CONFIG: { Token: { documentClass: Token } },
    Hooks: { on(name, fn) { hooks.set(name, fn); }, once() {} },
    game: { user: { id: "gm" }, users: { activeGM: { id: "gm" } }, combats: { contents: [] }, scenes: { contents: [scene] }, actors: { contents: [] }, i18n: { localize: (key) => key } },
    ui: { notifications: { warn: (value) => calls.push({ warning: value }) } },
    foundry: { utils: { deepClone: structuredClone, randomID: () => "move" } },
    isActionPlusFeatureEnabled: (item, feature) => feature === "coInitiative" && item.enabled,
    matchingTokens: (_, ref) => [documents.get(ref.uuid)].filter(Boolean),
    representsToken: (combatant, token) => combatant.token === token,
  });
  for (const file of ["skirmish", "skirmish-rout"]) {
    // Each ES module has its own lexical scope; expose only functions under test.
    const source = readFileSync(new URL(`../scripts/actionplus/${file}.js`, import.meta.url), "utf8").replace(/^import .*;\r?\n/gm, "").replaceAll("export async function", "async function").replaceAll("export function", "function");
    vm.runInContext(`{ ${source}\nObject.assign(globalThis, { ${file === "skirmish" ? "insideSegments, skirmishPairs, installSkirmishMovement, leaderCanCommand, syncSkirmishes" : "routDC, crossedThreshold, requestRout, snapshot, installRoutWrappers"} }); }`, context);
  }
  function token(id, x, y, width = 1, height = 1) {
    const value = { id, uuid: id, x, y, width, height, elevation: 0, parent: scene, flags: {}, canUserModify: () => true,
      actor: { items: { contents: [] } }, async update(changes) { Object.assign(this, changes); } };
    documents.set(id, value); scene.tokens.contents.push(value); return value;
  }
  function pair(leader, segment) {
    leader.actor.items.contents.push({ type: "action", enabled: true, getFlag: () => ({ leader: true, members: [{ uuid: segment.uuid, troop: true }] }) });
  }
  return { context, token, pair, scene, calls, Token };
}

test("leader footprint can span adjacent segments but cannot bridge a gap", () => {
  const { context, token } = harness();
  const leader = token("leader", 150, 0), left = token("left", 0, 0, 2, 2), right = token("right", 200, 0, 2, 2);
  assert.equal(context.insideSegments(leader, leader, [left, right]), true);
  right.x = 201;
  assert.equal(context.insideSegments(leader, leader, [left, right]), false);
  assert.equal(context.insideSegments(leader, { x: -1, y: 0 }, [left]), false);
});

test("token reference expands only the selected troop formation", () => {
  const { context, token, pair, scene } = harness();
  const leader = token("leader", 0, 0), first = token("a", 0, 0, 2, 2), second = token("b", 200, 0, 2, 2), other = token("c", 400, 0, 2, 2);
  first.flags = second.flags = { pf2e: { troop: { id: "one" } } }; other.flags = { pf2e: { troop: { id: "two" } } };
  pair(leader, first);
  assert.deepEqual(Array.from(context.skirmishPairs(scene)[0].segments, (s) => s.id), ["a", "b"]);
});

test("batch movement carries leader with its original segment and preserves physical elevation", async () => {
  const { context, token, pair, scene, calls, Token } = harness();
  const leader = token("leader", 100, 0), segment = token("segment", 0, 0, 2, 2);
  pair(leader, segment); context.installSkirmishMovement();
  await Token.updateDocuments([{ _id: "segment" }], { parent: scene, movement: { segment: { waypoints: [{ x: 300, y: 200, elevation: 5, width: 2, height: 2 }] } } });
  const point = calls[0].operation.movement.leader.waypoints[0];
  assert.equal(point.x, 400); assert.equal(point.y, 200); assert.equal(point.elevation, 5); assert.equal(point.width, 1);
  assert.equal(calls[0].updates.filter((u) => u._id === "leader").length, 1);
});

test("moving another segment does not carry the leader; leaving the troop is rejected", async () => {
  const { context, token, pair, scene, calls, Token } = harness();
  const leader = token("leader", 0, 0), first = token("a", 0, 0, 2, 2), second = token("b", 200, 0, 2, 2);
  first.flags = second.flags = { pf2e: { troop: { id: "formation" } } }; pair(leader, first); context.installSkirmishMovement();
  await Token.updateDocuments([{ _id: "b", x: 400 }], { parent: scene });
  assert.equal(calls[0].updates.length, 1);
  await Token.updateDocuments([{ _id: "leader", x: 700 }], { parent: scene });
  assert.ok(calls[1].warning); assert.equal(calls.length, 2);
  await Token.updateDocuments([{ _id: "leader", x: 100 }], { parent: scene });
  assert.equal(calls[2].updates[0].x, 100);
});

test("placement recovery bypasses the restriction for a deleted segment", async () => {
  const { context, token, pair, scene, calls, Token } = harness();
  const leader = token("leader", 500, 0), segment = token("segment", 0, 0, 2, 2); pair(leader, segment); context.installSkirmishMovement();
  await Token.updateDocuments([{ _id: "leader", x: 0 }], { parent: scene, tsSkirmishPlacement: true });
  assert.equal(calls[0].updates[0].x, 0);
});

test("rout thresholds fire on crossings, not healing or repeated damage in the same band", () => {
  const { context } = harness(); const thresholds = [{ hp: 90, segments: 4 }, { hp: 60, segments: 3 }, { hp: 30, segments: 2 }];
  assert.equal(context.crossedThreshold(61, 60, thresholds), true);
  assert.equal(context.crossedThreshold(85, 20, thresholds), true);
  assert.equal(context.crossedThreshold(60, 59, thresholds), false);
  assert.equal(context.crossedThreshold(20, 80, thresholds), false);
  assert.equal(context.routDC(1), 15); assert.equal(context.routDC(20), 40); assert.equal(context.routDC(20, true), 20); assert.equal(context.routDC(null), null);
});

test("unconscious or unable leaders cannot grant bond and morale benefits", () => {
  const { context, token } = harness(); const leader = token("leader", 0, 0);
  assert.equal(context.leaderCanCommand(leader), true);
  leader.actor.hasCondition = () => true; assert.equal(context.leaderCanCommand(leader), false);
  leader.actor.hasCondition = () => false; leader.actor.canAct = false; assert.equal(context.leaderCanCommand(leader), false);
});

test("rout requests deduplicate a shared damage event and include unled enemy troops", async () => {
  const { context, token, pair, scene } = harness();
  const leader = token("leader", 0, 0), troop = token("troop", 0, 0, 2, 2), enemy = token("enemy", 500, 0, 2, 2);
  pair(leader, troop);
  for (const t of [leader, troop, enemy]) {
    t.actor.uuid = `Actor.${t.id}`;
    t.actor.name = t.id;
    t.actor.system = { attributes: { hp: { value: 50 } }, traits: { value: t === leader ? [] : ["troop"] } };
  }
  const combat = { uuid: "Combat.one", started: true, scene, combatants: { contents: [leader, troop, enemy].map((t) => ({ id: t.id, actor: t.actor, token: t, tokens: [t] })) } };
  context.game.combats.contents.push(combat);
  context.game.messages = { contents: [] };
  context.game.pf2e = { settings: { variants: { pwol: { enabled: false } } } };
  context.ChatMessage = { getSpeaker: () => ({}), async create(data) { context.game.messages.contents.push({ ...data, getFlag: (scope, flag) => data.flags[scope][flag] }); } };
  const snapshot = { hp: 80, thresholds: [{ hp: 60 }], unconscious: false, event: "damage", level: 5 };
  await context.requestRout(troop.actor, snapshot);
  await context.requestRout(troop.actor, snapshot);
  await context.requestRout(enemy.actor, snapshot);
  assert.equal(context.game.messages.contents.length, 2);
  assert.equal(context.game.messages.contents[0].flags["ts-pf2e-utility"].skirmishRout.dc, 20);
  troop.actor.attributes = { immunities: [{ test: () => true }] };
  await context.requestRout(troop.actor, { ...snapshot, event: "next-damage" });
  assert.equal(context.game.messages.contents.length, 2);
});

test("bonds are temporary, deduplicated, and never remove an ordinary ability", async () => {
  const { context, token, pair, scene } = harness();
  const leader = token("leader", 0, 0), troop = token("troop", 0, 0, 2, 2);
  pair(leader, troop);
  const config = { leader: true, members: [{ uuid: troop.uuid, troop: true, bonds: [{ uuid: "Item.bond" }] }] };
  leader.actor.items.contents[0].getFlag = (_scope, flag) => flag === "coInitiative" ? config : undefined;
  context.game.combats.contents.push({ scene, combatants: { contents: [{ token: leader }, { token: troop }] } });
  let creates = 0, deletes = 0;
  context.fromUuid = async () => ({ documentName: "Item", type: "action", toObject: () => ({ name: "Bond", type: "action", flags: {} }) });
  context.foundry.utils.setProperty = (data, path, value) => { const keys = path.split("."); let target = data; for (const key of keys.slice(0, -1)) target = target[key] ??= {}; target[keys.at(-1)] = value; };
  const ordinary = { id: "ordinary", getFlag: () => undefined };
  troop.actor.items.contents.push(ordinary);
  troop.actor.createEmbeddedDocuments = async (_, data) => {
    creates++;
    for (const item of data) troop.actor.items.contents.push({ ...item, id: "generated", getFlag: (scope, flag) => item.flags[scope]?.[flag] });
  };
  troop.actor.deleteEmbeddedDocuments = async (_, ids) => { deletes++; troop.actor.items.contents = troop.actor.items.contents.filter((item) => !ids.includes(item.id)); };
  await context.syncSkirmishes(); await context.syncSkirmishes();
  assert.equal(creates, 1);
  leader.actor.hasCondition = () => true;
  await context.syncSkirmishes();
  assert.equal(deletes, 1); assert.deepEqual(troop.actor.items.contents, [ordinary]);
  leader.actor.hasCondition = () => false;
  await context.syncSkirmishes(); assert.equal(creates, 2);
  context.game.combats.contents = [];
  await context.syncSkirmishes(); assert.equal(deletes, 1);
  config.members = [];
  await context.syncSkirmishes(); assert.equal(deletes, 2);
});

function routFixture() {
  const h = harness(), { context, token, pair, scene } = h;
  const leader = token("leader", 0, 0), troop = token("troop", 0, 0, 2, 2);
  pair(leader, troop);
  for (const t of [leader, troop]) {
    Object.assign(t.actor, { uuid: `Actor.${t.id}`, name: t.id,
      system: { attributes: { hp: { value: 60, thresholds: t === troop ? [{ hp: 40 }, { hp: 20 }] : [] } },
        traits: { value: t === troop ? ["troop"] : [] } } });
  }
  const combat = { uuid: "Combat.test", started: false, scene,
    combatants: { contents: [leader, troop].map((t) => ({ id: t.id, actor: t.actor, token: t, tokens: [t] })) } };
  context.game.combats.contents.push(combat);
  context.game.messages = { contents: [] };
  context.game.pf2e = { settings: { variants: { pwol: { enabled: false } } }, Check: { roll() {} } };
  context.ChatMessage = { getSpeaker: () => ({}), async create(data) {
    context.game.messages.contents.push({ ...data, getFlag: (scope, flag) => data.flags[scope][flag] });
  } };
  return { ...h, leader, troop, combat, messages: context.game.messages.contents };
}

test("rout works in initiative before round one and after leader reaches zero HP", async () => {
  const { context, leader, messages } = routFixture();
  const before = context.snapshot(leader.actor);
  leader.actor.system.attributes.hp.value = 0;
  await context.requestRout(leader.actor, before);
  assert.equal(messages.length, 1);
});

test("rout retains its encounter when the referenced segment disappears during damage", async () => {
  const { context, leader, troop, messages } = routFixture();
  const before = JSON.parse(JSON.stringify(context.snapshot(troop.actor)));
  leader.actor.items.contents = [];
  troop.actor.system.attributes.hp.value = 39;
  await context.requestRout(troop.actor, before);
  assert.equal(messages.length, 1);
});

test("manual HP edit snapshots before PF2e resets a troop actor during update", async () => {
  const { context, troop, messages } = routFixture();
  class Actor {
    async applyDamage() {}
    async update(changes) {
      this.system.attributes.hp.value = changes["system.attributes.hp.value"];
      return this;
    }
  }
  context.CONFIG.PF2E = { Actor: { documentClasses: { npc: Actor, character: Actor } } };
  Object.setPrototypeOf(troop.actor, Actor.prototype);
  context.installRoutWrappers();
  await troop.actor.update({ "system.attributes.hp.value": 39 });
  assert.equal(messages.length, 1);
  await troop.actor.update({ "system.attributes.hp.value": 38 });
  assert.equal(messages.length, 1);
});

for (const targetName of ["troop", "leader"]) test(`Toolbelt contextual damage clone triggers rout for ${targetName}`, async () => {
  const h = routFixture(), { context, messages, combat } = h;
  combat.started = true;
  const target = h[targetName];
  class Actor {
    async update() { return this; }
    async applyDamage({ token, damage }) {
      // PF2e updates the persisted actor but returns the contextual clone.
      token.actor.system.attributes.hp.value -= damage;
      return this;
    }
  }
  context.CONFIG.PF2E = { Actor: { documentClasses: { npc: Actor, character: Actor } } };
  context.installRoutWrappers();
  const clone = Object.assign(new Actor(), target.actor, { system: structuredClone(target.actor.system) });
  await clone.applyDamage({ token: target, damage: targetName === "troop" ? 21 : 60,
    item: { actor: { level: 7 } }, rollOptions: new Set(["origin:level:7"]) });
  assert.equal(clone.system.attributes.hp.value, 60);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].flags["ts-pf2e-utility"].skirmishRout.dc, 23);
});
