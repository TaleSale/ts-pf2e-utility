// Disposable, explicitly named fixtures for the in-browser skirmish regression check.
const M = "ts-pf2e-utility";
const tag = "skirmishBrowserTest";
const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
function report(title, lines) {
  new Dialog({ title, content: `<div style="max-height:65vh;overflow:auto"><pre style="white-space:pre-wrap">${foundry.utils.escapeHTML(lines.join("\n"))}</pre></div>`, buttons: { ok: { label: "OK" } } }).render(true);
}
export async function setup() {
  const existing = game.scenes.find((s) => s.getFlag(M, tag));
  if (existing) { await existing.view(); return report("Тестовая сцена уже создана", [existing.name]); }
  const folder = await Folder.create({ name: "TSU — Тест Схватки", type: "Actor" });
  async function actor(name, icon, traits = []) {
    return Actor.create({ name: `TSU Тест — ${name}`, type: "npc", folder: folder.id, img: icon,
      system: { details: { level: { value: 4 } }, attributes: { hp: { value: 60, max: 60 }, ac: { value: 20 }, speed: { value: 25 } },
        saves: { will: { value: 11 }, fortitude: { value: 10 }, reflex: { value: 10 } }, traits: { value: traits, size: { value: traits.includes("troop") ? "grg" : "med" } } },
      prototypeToken: { actorLink: false, texture: { src: icon }, displayName: 50, displayBars: 50, bar1: { attribute: "attributes.hp" } }, flags: { [M]: { [tag]: true } } });
  }
  const leader = await actor("Лидер", "icons/svg/angel.svg");
  const mount = await actor("Скакун", "icons/svg/pawprint.svg");
  const troop = await actor("Отряд", "icons/svg/shield.svg", ["humanoid", "troop"]);
  const foe = await actor("Посторонний", "icons/svg/skull.svg");
  const scene = await Scene.create({ name: "TSU — Тест Схватки", width: 1600, height: 1200, padding: 0,
    backgroundColor: "#454b50", tokenVision: false, grid: { type: 1, size: 100, distance: 5, units: "ft" },
    flags: { [M]: { [tag]: true, actors: { leader: leader.id, mount: mount.id, troop: troop.id, foe: foe.id } } } });
  const formation = foundry.utils.randomID();
  const data = [];
  for (const [x,y] of [[400,400],[600,400],[400,600],[600,600]]) {
    const t = (await troop.getTokenDocument({x,y,width:2,height:2,actorLink:false})).toObject();
    delete t._id; foundry.utils.setProperty(t,"flags.pf2e.troop",{id:formation,linked:false}); data.push(t);
  }
  for (const [a,x,y] of [[leader,400,400],[mount,1000,400],[foe,1100,700]]) {
    const t=(await a.getTokenDocument({x,y,width:1,height:1,actorLink:false})).toObject();delete t._id;data.push(t);
  }
  await scene.createEmbeddedDocuments("Token",data);
  const lt=scene.tokens.find((t)=>t.actorId===leader.id), mt=scene.tokens.find((t)=>t.actorId===mount.id), st=scene.tokens.find((t)=>t.actorId===troop.id);
  const bond = await fromUuid("Compendium.pf2e.bestiary-family-ability-glossary.Item.MZvxyPxzSUeoC8ec");
  await lt.actor.createEmbeddedDocuments("Item",[
    { name:"TSU — Командование",type:"action",system:{actionType:{value:"passive"}},flags:{[M]:{actionOptions:["coInitiative"],coInitiative:{leader:true,members:[{uuid:st.uuid,name:st.name,troop:true,formationId:formation,sceneId:scene.id,bonds:[{uuid:bond.uuid,name:bond.name}]}]}}}},
    { name:"TSU — Езда верхом",type:"action",system:{actionType:{value:"passive"}},flags:{[M]:{actionOptions:["mountedCombat"],mountedCombat:{mountUuid:mt.uuid,mountName:mt.name}}}}
  ]);
  await scene.view();
  await canvas.animatePan({ x:800, y:600, scale:0.7 });
  await wait(800);
  report("Тестовая сцена создана",[scene.name,"Четыре сегмента отряда, лидер, скакун и посторонний токен.","Проверка: запустите runChecks() из этого же макроса."]);
}
export async function runChecks() {
 const scene=game.scenes.find((s)=>s.getFlag(M,tag));if(!scene)throw Error("Сначала setup()");
 await scene.view();
 const ids=scene.getFlag(M,"actors"), get=(key)=>scene.tokens.find((t)=>t.actorId===ids[key]);
 const leader=get("leader"), mount=get("mount"), troop=get("troop"), foe=get("foe");
 const results=[];const check=(name,ok,detail="")=>results.push(`${ok?"PASS":"FAIL"} ${name} ${detail}`);
 const start={x:leader.x,y:leader.y,elevation:leader.elevation};
 check("Узы выданы отряду",troop.actor.items.some((i)=>i.getFlag(M,"skirmishBond")));
 check("Сортировка лидера над сегментами",leader.sort>troop.sort);
 check("Физическая высота не изменена",leader.elevation===troop.elevation);
 await leader.update({x:500,y:400},{animate:false});check("Лидер перемещается внутри сегмента",leader.x===500&&leader.y===400);
 await leader.update({x:600,y:400},{animate:false});check("Переход в соседний сегмент",leader.x===600);
 await leader.update({x:1200,y:400},{animate:false});check("Выход за отряд блокируется",leader.x===600);
 await foe.update({x:1200},{animate:false});check("Посторонний токен свободно двигается",foe.x===1200);
 await leader.update(start,{animate:false});
 const segments=scene.tokens.filter((t)=>t.actorId===ids.troop);
 await scene.updateEmbeddedDocuments("Token",segments.map((t)=>({_id:t.id,x:t.x+100,y:t.y})),{animate:false});
 check("Лидер переносится вместе с отрядом",leader.x===start.x+100);
 await scene.updateEmbeddedDocuments("Token",segments.map((t)=>({_id:t.id,x:t.x-100,y:t.y})),{animate:false});
 await mount.update({x:400,y:400},{animate:false});
 await leader.actor.setFlag(M,"ridingEnabled",true);await wait(900);
 check("Лидер остаётся верхом",leader.x===mount.x&&leader.y===mount.y&&leader.elevation===mount.elevation+1);
 await scene.updateEmbeddedDocuments("Token",segments.map((t)=>({_id:t.id,x:t.x+100})),{animate:false});await wait(900);
 check("Отряд переносит скакуна и наездника",mount.x===500&&leader.x===mount.x&&leader.elevation===mount.elevation+1);
 await foe.update({x:1100},{animate:false});await wait(300);
 check("Чужое движение не сдвигает лидера",leader.x===mount.x&&mount.x===500);
 await scene.updateEmbeddedDocuments("Token",segments.map((t)=>({_id:t.id,x:t.x-100})),{animate:false});await wait(400);
 await leader.actor.setFlag(M,"ridingEnabled",false);await wait(300);
 let combat=game.combats.find((c)=>c.scene?.id===scene.id);
 if(!combat)combat=await Combat.create({scene:scene.id,active:false});
 const missing=[leader,foe].filter((t)=>!combat.combatants.some((c)=>c.tokenId===t.id));
 if(missing.length)await combat.createEmbeddedDocuments("Combatant",missing.map((t)=>({tokenId:t.id,actorId:t.actorId,sceneId:scene.id,initiative:t===leader?20:10})));
 await wait(900);
 if(!combat.started)await combat.startCombat();
 await wait(500);
 check("Отряд и скакун добавлены в инициативу",combat.combatants.some((c)=>c.flags.pf2e?.troop)&&combat.combatants.some((c)=>c.tokenId===mount.id));
 const count=()=>game.messages.filter((m)=>m.getFlag(M,"skirmishRout")?.combatUuid===combat.uuid).length;
 const before=count();
 await troop.actor.applyDamage({damage:21,token:troop.object,rollOptions:new Set(["origin:level:4"]),skipIWR:true});await wait(900);
 check("Разгром при пересечении порога HP",count()>before,`HP=${troop.actor.hitPoints?.value??troop.actor.system.attributes.hp.value}; cards=${count()-before}`);
 await troop.actor.update({"system.attributes.hp.value":60});
 await scene.setFlag(M,"browserResults",results);
 report("Результаты проверки Схватки",results);
}
