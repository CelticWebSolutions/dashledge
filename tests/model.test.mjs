import './helpers/bundled-packages.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {initial,makePage,resize,plugin,readPath,count,presets} from '../ui/model.js';
test('each preset places the advertised number of independent instances',()=>{
  for(const preset of Object.keys(presets)){
    const page=makePage('Test',preset);
    assert.equal(page.slots.length,count(preset));
    assert.equal(new Set(page.slots.map(s=>s.id)).size,page.slots.length);
  }
});
test('page nine and beyond survive a settings round trip',()=>{
  const config=initial();
  for(let n=config.pages.length;n<32;n++) config.pages.push(makePage('Page '+(n+1),'One',['cpu']));
  const restored=JSON.parse(JSON.stringify(config));
  assert.equal(restored.pages[8].name,'Page 9');
  assert.equal(restored.pages.length,32);
});
test('smaller layouts retain configured instances and reject destructive changes',()=>{
  const page=makePage('Performance','Five',['empty','disk','network']);
  page.slots[1].volume='/Volumes/Example';const disk=page.slots[1].id;
  resize(page,'Two');assert.equal(page.slots[0].id,disk);assert.equal(page.slots[0].volume,'/Volumes/Example');
  const snapshot=structuredClone(page);assert.throws(()=>resize(page,'One'));assert.deepEqual(page,snapshot);
});
test('widget packages validate their data feed and can read nested JSON arrays',()=>{
  const sample={apiVersion:1,id:'plugin.example',title:'Free memory',feed:'json',field:'rows.0.free',unit:' GB',accent:'#abc123'};
  assert.equal(readPath({rows:[{free:12}]},plugin(sample).field),12);
  for(const field of ['constructor.name','__proto__.x','a..b'])assert.throws(()=>plugin({...sample,field}));
  assert.throws(()=>plugin({...sample,feed:'shell'}));
});
test('splits preserve existing tile identity and divide exactly the selected region',async()=>{
  const {split,regions}=await import('../ui/model.js');
  const page=makePage('Studio','Featured',['cpu','gpu','memory']), original=page.slots[0].id;
  split(page,0,'row');split(page,1,'column');
  assert.equal(page.slots.length,5);assert.equal(page.slots[0].id,original);
  assert.equal(regions(page).reduce((sum,r)=>sum+r.w*r.h,0).toFixed(4),'1.0000');
  resize(page,'Five');assert.equal(page.regions,undefined);
});

test('Add page activates a new numbered canvas without requiring a keyboard',async()=>{
  const {appendPage}=await import('../ui/page-actions.js');const cfg=initial();
  const n=cfg.pages.length;cfg.pages[0].name='Page '+(n+1);
  const added=appendPage(cfg);
  assert.equal(added.name,'Page '+(n+2),'the next number, skipping one a page already has');assert.equal(added.slots[0].kind,'empty');
});

test('clearing a widget then collapsing a nested split retains neighboring slots and restores the parent bounds',async()=>{
  const {regions,split,removeSection}=await import('../ui/model.js');
  const {assignWidget}=await import('../ui/page-actions.js');
  const config=initial(),page=config.pages[0],original=regions(page);
  split(page,1,'column');split(page,2,'row');
  page.slots[2]=assignWidget(config,'memory',page.slots[2]);
  assert.throws(()=>removeSection(page,2));
  page.slots[2]=assignWidget(config,'empty',page.slots[2]);removeSection(page,2);
  removeSection(page,2);
  assert.deepEqual(page.slots.map(s=>s.kind),['cpu','gpu','memory','disk','network']);
  assert.deepEqual(regions(page).map(r=>[r.x,r.y,r.w,r.h].map(v=>v.toFixed(6))),original.map(r=>[r.x,r.y,r.w,r.h].map(v=>v.toFixed(6))));
  const legacy=makePage('Old','Featured',['cpu','empty','gpu']);legacy.regions=regions(legacy);
  removeSection(legacy,1);
  assert.equal(regions(legacy)[1].h,1);assert.equal(legacy.slots[1].kind,'gpu');
  assert.throws(()=>removeSection(makePage('Last','One'),0));
});

test('removing an installed widget clears its placements, retains credentials and filters the available widgets',async()=>{
  const {installed,placements,removeWidget,connectionsFor,useDefault,defaultSource}=await import('../ui/widget-catalog.js');
  // A stand-in bundled widget that takes several connections, like the ones since handed to plugins.
  const {registerPackages}=await import('../ui/packages.js');
  registerPackages([{id:'fixture',title:'Fixture',origin:'bundled',tier:'collector',sources:{min:1,max:20,auth:'bearer'}}]);
  const config=initial(),page=config.pages[0];
  config.sources=[{id:'one',kind:'fixture'},{id:'two',kind:'fixture'},{id:'endpoint',kind:'json',owner:'plugin.custom'}];
  page.slots[0].kind=page.slots[1].kind='fixture';page.slots[1].source='two';
  useDefault(config,'fixture','one');assert.equal(page.slots[0].source,'one');assert.equal(page.slots[1].source,'two');
  assert.equal(defaultSource(config,'fixture'),'one');removeWidget(config,'fixture');
  assert.equal(installed(config,'fixture'),false);assert.equal(placements(config,'fixture').length,0);
  assert.equal(config.sources.length,3);
  config.plugins=['plugin.custom','plugin.another'].map(id=>({id,feed:'json'}));
  assert.equal(connectionsFor(config,'plugin.another').length,0);assert.equal(connectionsFor(config,'plugin.custom')[0].id,'endpoint');
  const legacy={id:'legacy',kind:'json'};config.sources.push(legacy);page.slots[2]={...page.slots[2],kind:'plugin.custom',source:'legacy'};
  assert.ok(connectionsFor(config,'plugin.custom').includes(legacy));assert.ok(!connectionsFor(config,'plugin.another').includes(legacy));
});

test('pages reorder and duplicate with fresh IDs',async()=>{
  const {movePage,duplicatePage,split}=await import('../ui/model.js');
  const config=initial();
  const [a,b,c]=config.pages;
  movePage(config,a.id,2);
  assert.deepEqual(config.pages.slice(0,3).map(p=>p.id),[b.id,c.id,a.id],'a page takes the drop target’s place');
  movePage(config,a.id,-5);assert.equal(config.pages[0].id,a.id,'clamped to the start');
  assert.throws(()=>movePage(config,'gone',0));

  split(a,0,'row');a.slots[0].volume='/Volumes/Keep';
  const copy=duplicatePage(config,a);
  assert.equal(config.pages[1],copy,'right after the original');
  assert.equal(copy.name,a.name+' copy');
  assert.notEqual(copy.id,a.id);
  assert.deepEqual(copy.slots.map(s=>s.kind),a.slots.map(s=>s.kind));
  assert.equal(copy.slots[0].volume,'/Volumes/Keep');
  assert.ok(copy.slots.every((s,i)=>s.id!==a.slots[i].id),'new section IDs');
  const leaves=JSON.stringify(copy.divisions);
  assert.ok(copy.slots.every(s=>leaves.includes(s.id))&&!a.slots.some(s=>leaves.includes(s.id)),'the split layout names the copies');
  assert.equal(duplicatePage(config,a).name,a.name+' copy 2');
});

test('a smaller preset says which widgets keep a section and which don’t fit, changing nothing',async()=>{
  const {resizePlan}=await import('../ui/model.js');
  const page=makePage('Home','Three',['cpu','gpu','memory']),before=structuredClone(page);
  const plan=resizePlan(page,'Two');
  assert.deepEqual(plan.kept.map(s=>s.kind),['cpu','gpu']);
  assert.deepEqual(plan.overflow.map(s=>s.kind),['memory']);
  assert.deepEqual(page,before);
  assert.deepEqual(resizePlan(makePage('Gap','Three',['empty','cpu']),'One').overflow,[],'empty sections never overflow');
});

test('widgets that don’t fit move to another page, a new page, or off the page',async()=>{
  const {resizeMoving,split}=await import('../ui/model.js');
  const config=initial();
  const home=makePage('Home','Four',['cpu','gpu','memory','disk']);
  const spare=makePage('Spare','Featured',['clock']);
  split(spare,1,'row');
  config.pages=[home,spare];
  const [,,memory,disk]=home.slots;memory.volume='/Volumes/Keep';
  const moves={[memory.id]:{page:spare.id},[disk.id]:{newPage:'Spare'}};
  const added=resizeMoving(config,home,'Two',moves);
  assert.deepEqual(home.slots.map(s=>s.kind),['cpu','gpu']);
  assert.equal(home.preset,'Two');
  const moved=spare.slots.find(s=>s.kind==='memory');
  assert.equal(moved.id,memory.id,'it keeps its ID, so per-placement state follows it');
  assert.equal(moved.volume,'/Volumes/Keep');
  assert.equal(spare.regions.length,spare.slots.length);
  assert.ok(JSON.stringify(spare.divisions).includes(memory.id),'the split layout names the moved widget');
  assert.equal(added.length,1);assert.equal(added[0].name,'Spare 2','a new page gets an unused name');
  assert.equal(config.pages[1],added[0],'right after the page being changed');
  assert.equal(added[0].slots[0].id,disk.id);
});

test('a move with nowhere to go, or too few empty sections, changes nothing',async()=>{
  const {resizeMoving}=await import('../ui/model.js');
  const config=initial();
  const home=makePage('Home','Three',['cpu','gpu','memory']),spare=makePage('Spare','Two',['clock']);
  config.pages=[home,spare];
  const [,gpu,memory]=home.slots,before=structuredClone(config);
  assert.throws(()=>resizeMoving(config,home,'One',{[gpu.id]:{page:spare.id}}),/Choose where/);
  assert.throws(()=>resizeMoving(config,home,'One',{[gpu.id]:{page:spare.id},[memory.id]:{page:spare.id}}),/enough empty sections/);
  assert.throws(()=>resizeMoving(config,home,'One',{[gpu.id]:{page:home.id},[memory.id]:{remove:true}}),/Choose where/,'not onto itself');
  assert.deepEqual(config,before);
  resizeMoving(config,home,'One',{[gpu.id]:{remove:true},[memory.id]:{remove:true}});
  assert.deepEqual(home.slots.map(s=>s.kind),['cpu']);
});
