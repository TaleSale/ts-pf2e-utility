import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../scripts/actionplus/appearances.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '');
function harness() {
  const user = {};
  const context = vm.createContext({ MODULE_ID: 'ts', I18N_PREFIX: 'TS', escapeHtml: String,
    registerActionPlusFeature() {}, getItemActionPlusOptions: item => item.options,
    Hooks: { on() {} }, game: { user, i18n: { localize: key => key } }, console,
  });
  vm.runInContext(source, context);
  return { context, user };
}
function actorFixture(user) {
  let state;
  const configs = [
    { name: 'Manual', actorImg: 'manual.webp' },
    { name: 'Rage', actorImg: 'rage.webp', effectUuid: 'Compendium.effects.Item.rage' },
    { name: 'Bear', actorImg: 'bear.webp', effectUuid: 'form', choiceFlag: 'animal', choiceValue: 'bear' },
    { name: 'Wolf', actorImg: 'wolf.webp', effectUuid: 'form', choiceFlag: 'animal', choiceValue: 'wolf' },
  ];
  const token = { texture: { scaleX: -1, scaleY: 1 }, async update(data) { this.last = data; } };
  const actor = { type: 'character', primaryUpdater: user, name: 'Hero', img: 'original.webp',
    prototypeToken: { name: 'Hero', texture: { src: 'original.webp', scaleX: -1, scaleY: 1 } },
    itemTypes: { action: [{ id: 'action', options: configs.map(() => 'appearances'), getFlag: () => configs }], effect: [] },
    getFlag: () => state, getActiveTokens: () => [token], updates: 0,
    async update(data) { this.updates++; this.name = data.name; this.img = data.img; state = data['flags.ts.appearanceState']; },
  };
  return { actor, token };
}

test('source identity survives copying, choice keys disambiguate, expired effects do not match', () => {
  const { context: c } = harness();
  const effect = { id: 'copy', sourceId: 'Compendium.effects.Item.form', flags: { pf2e: { rulesSelections: { animal: 'bear', other: 'wolf' } } } };
  assert.equal(c.matchesEffect(effect, 'form'), true);
  assert.equal(c.matchesEffect(effect, 'Compendium.other.Item.form'), false);
  assert.equal(c.matchesChoice(effect, { choiceFlag: 'animal', choiceValue: 'wolf' }), false);
  assert.equal(c.matchesChoice(effect, { choiceFlag: 'animal', choiceValue: 'bear' }), true);
  const configs = [{ id: 'any', auto: true, effectUuid: 'form', priority: 0 }, { id: 'bear', auto: true, effectUuid: 'form', priority: 0, choiceValue: 'bear' }];
  const actor = { itemTypes: { effect: [effect] } };
  assert.equal(c.selectAutomaticAppearance(actor, configs).id, 'bear');
  configs[0].priority = 5;
  assert.equal(c.selectAutomaticAppearance(actor, configs).id, 'any');
  effect.system = { expired: true };
  assert.equal(c.selectAutomaticAppearance(actor, configs), undefined);
});

test('rage restores previous appearance; manual selection changes fallback without disabling automatic rules', async () => {
  const { context: c, user } = harness();
  const { actor, token } = actorFixture(user);
  await c.applyAppearance(actor, 'action:0', c.getActorAppearances(actor));
  actor.itemTypes.effect.push({ sourceId: 'Compendium.effects.Item.rage' });
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'rage.webp');
  assert.equal(token.last['texture.scaleX'], -1);
  actor.itemTypes.effect = [];
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'manual.webp');
  actor.itemTypes.effect.push({ sourceId: 'Compendium.effects.Item.rage' });
  await c.applyAppearance(actor, '', c.getActorAppearances(actor), { mode: 'manual', manual: '' });
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'rage.webp');
  actor.itemTypes.effect = [];
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'original.webp');
});

test('changing animal switches appearance and expiration restores original without repeated writes', async () => {
  const { context: c, user } = harness();
  const { actor } = actorFixture(user);
  const effect = { sourceId: 'Compendium.effects.Item.form', system: { rules: [{ key: 'ChoiceSet', flag: 'animal', selection: 'bear' }] } };
  actor.itemTypes.effect = [effect];
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'bear.webp');
  effect.system.rules[0].selection = 'wolf';
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'wolf.webp');
  effect.system.expired = true;
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'original.webp');
  const writes = actor.updates;
  await Promise.all([c.scheduleAppearance(actor), c.scheduleAppearance(actor)]);
  assert.equal(actor.updates, writes);
});

test('only primary updater runs automatic changes and deleting active configuration restores original', async () => {
  const { context: c, user } = harness();
  const { actor } = actorFixture(user);
  actor.itemTypes.effect = [{ sourceId: 'Compendium.effects.Item.rage' }];
  actor.primaryUpdater = {};
  await c.scheduleAppearance(actor);
  assert.equal(actor.updates, 0);
  actor.primaryUpdater = user;
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'rage.webp');
  actor.itemTypes.action = [];
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'original.webp');
});


test('auto checkbox hides settings by default and retains configured values when disabled', () => {
  const { context: c } = harness();
  assert.equal(c.normalizeAppearance({}).auto, false);
  assert.match(c.renderControls({ flags: {} }), /ts-appearance-auto-fields" hidden style="display:none"/);
  const config = { name: 'Rage', auto: false, effectUuid: 'rage', choiceValue: 'bear', priority: 7 };
  const normalized = c.normalizeAppearance(config);
  assert.equal(normalized.effectUuid, 'rage');
  assert.equal(normalized.choiceValue, 'bear');
  const actor = { itemTypes: { effect: [{ id: 'rage', flags: { pf2e: { rulesSelections: { animal: 'bear' } } } }] } };
  assert.equal(c.selectAutomaticAppearance(actor, [normalized]), undefined);
  normalized.auto = true;
  assert.equal(c.selectAutomaticAppearance(actor, [normalized]).name, 'Rage');
  assert.doesNotMatch(c.renderControls({ flags: { appearances: [normalized] } }), /ts-appearance-auto-fields" hidden/);
});

test('turning off auto on active appearance restores fallback even with effect present', async () => {
  const { context: c, user } = harness();
  const { actor } = actorFixture(user);
  actor.itemTypes.effect = [{ sourceId: 'Compendium.effects.Item.rage' }];
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'rage.webp');
  actor.itemTypes.action[0].getFlag()[1].auto = false;
  await c.scheduleAppearance(actor, true);
  assert.equal(actor.img, 'original.webp');
});


test('repeated effect choices show once and match either selection slot', () => {
  const { context: c } = harness();
  const entries = ['spellEffectThermalRemedy', 'spellEffectThermalRemedyTwo'].flatMap(flag =>
    ['temp-hp', 'fire-resistance', 'disease-bonus'].map(value => ({ flag, value, label: value })));
  const choices = c.mergeAppearanceChoices(entries);
  assert.equal(choices.length, 3);
  assert.equal(choices[0].flag, '');
  for (const key of ['spellEffectThermalRemedy', 'spellEffectThermalRemedyTwo']) {
    const effect = { flags: { pf2e: { rulesSelections: { [key]: 'temp-hp' } } } };
    assert.equal(c.matchesChoice(effect, { choiceFlag: choices[0].flag, choiceValue: choices[0].value }), true);
  }
});

test('Change Shape suboptions appear in the same list and switch appearances on an action', async () => {
  const { context: c, user } = harness();
  const { actor } = actorFixture(user);
  const rule = { key: 'RollOption', option: 'change-shape', alwaysActive: true, selection: 'pukwudgie',
    suboptions: [{ label: 'Pukwudgie', value: 'pukwudgie' }, { label: 'Giant porcupine', value: 'porcupine-giant' }] };
  const action = { id: 'shape', sourceId: 'Compendium.actions.Item.shape', system: { rules: [rule] }, options: [], getFlag: () => [] };
  actor.itemTypes.action.push(action);
  const choices = await c.getAppearanceChoices(action);
  assert.deepEqual(Array.from(choices, choice => choice.label), ['Pukwudgie', 'Giant porcupine']);
  const configs = actor.itemTypes.action[0].getFlag();
  configs[2] = { name: 'Pukwudgie', auto: true, effectUuid: action.sourceId, actorImg: 'pukwudgie.webp', choiceFlag: choices[0].flag, choiceValue: choices[0].value };
  configs[3] = { name: 'Porcupine', auto: true, effectUuid: action.sourceId, actorImg: 'porcupine.webp', choiceFlag: choices[1].flag, choiceValue: choices[1].value };
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'pukwudgie.webp');
  rule.selection = 'porcupine-giant';
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'porcupine.webp');
  rule.alwaysActive = false;
  rule.value = false;
  await c.scheduleAppearance(actor);
  assert.equal(actor.img, 'original.webp');
});

test('prepared roll options honor default selection and inactive predicates', () => {
  const { context: c } = harness();
  const source = { key: 'RollOption', option: 'change-shape', selection: 'old', alwaysActive: true };
  const prepared = { ...source, sourceIndex: 0, selection: 'pukwudgie', domain: 'all' };
  const item = { system: { rules: [source] }, rules: [prepared], actor: { rollOptions: { all: { 'change-shape:pukwudgie': true } } } };
  const config = { choiceFlag: 'rolloption:change-shape', choiceValue: 'pukwudgie' };
  assert.equal(c.matchesChoice(item, config), true);
  item.actor.rollOptions.all = {};
  assert.equal(c.matchesChoice(item, config), false);
  item.actor.rollOptions.all['change-shape:pukwudgie'] = true;
  prepared.ignored = true;
  assert.equal(c.matchesChoice(item, config), false);
});
