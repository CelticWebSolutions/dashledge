import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {settled,carry,refreshOf,refreshRates,due,systemStyles,styleOf,percent,gib,bytes,rate,text,peak,quarterScale,buckets,recordCores,heatStep,memoryParts,volumes,diskView,volumeHistory,isLive,arc,polar} from '../ui/system-data.js';

const G=2**30;
const history=(values,key,end=1_000_000,step=1000)=>values.map((v,i)=>({at:end-(values.length-1-i)*step,[key]:v}));

test('a placement chooses Family, Orbit or Console, and anything else falls back to Family', () => {
  assert.deepEqual(systemStyles.map(([id])=>id),['family','orbit','console']);
  assert.equal(styleOf({}),'family');
  assert.equal(styleOf({systemStyle:'orbit'}),'orbit');
  assert.equal(styleOf({systemStyle:'console'}),'console');
  assert.equal(styleOf({systemStyle:'<script>'}),'family');
  assert.equal(styleOf(null),'family');
});

test('readings keep their unit and show a dash when unmeasured', () => {
  assert.deepEqual(percent(41.4),{number:'41',unit:'%'});
  assert.deepEqual(percent(140),{number:'100',unit:'%'});
  assert.equal(text(percent(null)),'—');
  assert.equal(text(percent(0)),'0%','zero is a reading, not missing');
  assert.equal(text(gib(12.9*G)),'12.9 GiB');
  assert.equal(text(gib(512*2**20)),'512.0 MiB');
  assert.equal(text(bytes(11.7e9)),'11.7 GB');
  assert.equal(text(bytes(2e12)),'2.0 TB');
  assert.equal(text(rate(85_000)),'85.0 KB/s');
  assert.equal(text(rate(999_960)),'1.0 MB/s','a value that rounds to 1000 is promoted');
  assert.equal(rate(undefined).unit,'KB/s');
});

test('history peaks, scales and buckets skip gaps', () => {
  const h=history([10,null,30,20],'gpu');
  assert.equal(peak(h,'gpu'),30);
  assert.equal(peak([],'gpu'),null);
  assert.equal(quarterScale(8),25);
  assert.equal(quarterScale(30),50);
  assert.equal(quarterScale(99),100);
  assert.equal(quarterScale(null),25);
  const b=buckets(history(Array(90).fill(50),'cpu'),s=>s.cpu,30);
  assert.equal(b.length,30);
  assert.ok(b.every(v=>v===50));
  const sparse=buckets(history([10,20],'cpu'),s=>s.cpu,30);
  assert.equal(sparse.filter(v=>v!=null).length,1,'two samples a second apart share the newest bucket');
  assert.equal(sparse.at(-1),15);
  assert.equal(sparse[0],null,'older time with no samples stays empty');
});

test('per-core history records each new sample once and resets when the core count changes', () => {
  const store={};
  const sample=(at,cores)=>({perCore:cores,history:[{at}]});
  recordCores(store,sample(1,[10,20]),3);
  recordCores(store,sample(1,[10,20]),3);
  assert.equal(store.columns.length,1,'the same sample is not recorded twice');
  recordCores(store,sample(2,[30,40]),3);recordCores(store,sample(3,[50,60]),3);recordCores(store,sample(4,[70,180]),3);
  assert.deepEqual(store.columns,[[30,40],[50,60],[70,100]],'bounded and clamped');
  recordCores(store,sample(5,[1,2,3]),3);
  assert.deepEqual(store.columns,[[1,2,3]]);
  assert.equal(heatStep(0),0);assert.equal(heatStep(100),6);assert.equal(heatStep(null),null);
});

test('memory splits into wired, app, compressed and free', () => {
  const p=memoryParts({memory:12.9*G,capacity:16*G,swap:6.6*G,extra:{wired:3.3*G,compressed:7.1*G}});
  assert.equal(Math.round(p.app/G*10)/10,2.5);
  assert.equal(Math.round(p.free/G*10)/10,3.1);
  assert.equal(p.swap,6.6*G);
  const bare=memoryParts({memory:4*G,capacity:8*G});
  assert.equal(bare.wired,null);
  assert.equal(bare.app,4*G,'without the macOS split, everything used is app memory');
  assert.equal(memoryParts({}).free,null);
});

const disks=[
  {name:'Macintosh HD',mount:'/',total:228e9,free:12e9},
  {name:'Macintosh HD - Data',mount:'/System/Volumes/Data',total:228e9,free:11e9},
  {name:'VM',mount:'/System/Volumes/VM',total:228e9,free:11e9},
  {name:'Preboot',mount:'/System/Volumes/Preboot',total:228e9,free:11e9},
  {name:'Archive',mount:'/Volumes/Archive',total:2e12,free:780e9},
  {name:'Empty',mount:'/Volumes/Empty',total:0,free:0},
  {name:'OpenChamber 2.8.1',mount:'/Volumes/OpenChamber 2.8.1',total:479.9e6,free:40960},
  {name:'Full drive',mount:'/Volumes/Full drive',total:4e12,free:0},
];

test('volumes leave out APFS system volumes and installer images, and show the startup volume once', () => {
  const v=volumes({disks});
  assert.deepEqual(v.map(x=>x.mount),['/System/Volumes/Data','/Volumes/Archive','/Volumes/Full drive'],'installer images are left out; a full real drive is not');
  assert.equal(v[0].name,'Macintosh HD');
  assert.equal(Math.round(v[1].pct),61);
});

test('the disk tile shows the chosen volume first, else the startup volume', () => {
  assert.equal(diskView({disks},'').selected.mount,'/System/Volumes/Data');
  assert.equal(diskView({disks},'/Volumes/Archive').selected.name,'Archive');
  assert.deepEqual(diskView({disks},'/Volumes/Archive').all.map(x=>x.name),['Archive','Macintosh HD','Full drive']);
  assert.equal(diskView({disks},'/').selected.mount,'/System/Volumes/Data','a saved "/" means the startup volume');
  assert.equal(diskView({disks},'/Volumes/Gone').selected.mount,'/System/Volumes/Data','an unplugged volume falls back');
  assert.equal(diskView({},'').selected,null);
  assert.equal(volumeHistory({volumes:{'/':80}},'/System/Volumes/Data'),80);
});

test('a tile is live only while samples keep arriving', () => {
  assert.equal(isLive({history:[{at:1000}]},3000),true);
  assert.equal(isLive({history:[{at:1000}]},9000),false);
  assert.equal(isLive({},0),false);
});

test('orbit arcs start at 12 o\'clock and run clockwise', () => {
  assert.deepEqual(polar(150,150,100,0),[150,50]);
  assert.deepEqual(polar(150,150,100,Math.PI/2),[250,150]);
  assert.equal(arc(150,150,100,0,0),'');
  assert.match(arc(150,150,100,0,Math.PI),/^M150 50A100 100 0 0 1 250 150|^M150 50A100 100 0 [01] 1 /);
  assert.ok(arc(150,150,100,0,2*Math.PI).length>0,'a full ring still draws');
});

test('system widgets follow placement colors and never paint gradients under live content', async () => {
  const css=readFileSync(new URL('../ui/system-widgets.css',import.meta.url),'utf8');
  assert.doesNotMatch(css,/gradient\(/i);
  assert.match(css,/var\(--accent\)/);
  assert.match(css,/var\(--primary\)/);
  // The highlight comes from --accent: no fixed orange or teal for a series.
  assert.doesNotMatch(css,/#f88d4f|#f08a4b|#7fd1e0/i);
  const js=readFileSync(new URL('../ui/system-widgets.js',import.meta.url),'utf8');
  assert.doesNotMatch(js,/innerHTML|insertAdjacentHTML/);
  // Their class prefix is theirs alone: Slack's `sw-` styles once hid these tiles' charts.
  const {readdirSync}=await import('node:fs');
  for(const f of readdirSync(new URL('../ui/',import.meta.url)).filter(f=>f.endsWith('.css')&&f!=='system-widgets.css'))
    assert.doesNotMatch(readFileSync(new URL('../ui/'+f,import.meta.url),'utf8'),/\.sx-/,f+' styles a system widget class');
  const html=readFileSync(new URL('../ui/index.html',import.meta.url),'utf8');
  assert.match(html,/system-widgets\.css/);
});

test('gaps between samples carry the last reading; nothing is invented before the first', () => {
  assert.deepEqual(carry([null,5,null,null,0,null]),[null,5,5,5,0,0]);
});

test('each placement redraws at its own rate, five seconds unless chosen', () => {
  assert.deepEqual(refreshRates.map(([n])=>n),[1,2,5,10,30]);
  assert.equal(refreshOf({}),5);
  assert.equal(refreshOf({refresh:1}),1);
  assert.equal(refreshOf({refresh:30}),30);
  assert.equal(refreshOf({refresh:0.01}),5,'no faster than Live');
  assert.equal(refreshOf({refresh:'30'}),5);
  assert.equal(due(0,1000,5),true,'a new view draws at once');
  assert.equal(due(10_000,12_000,5),false);
  assert.equal(due(10_000,14_800,5),true,'a sample landing just early still counts');
  assert.equal(due(10_000,10_900,1),true,'Live redraws with every sample');
});

test('a redraw shows the average over its refresh window, not the latest jitter', () => {
  const h=[0,1,2,3,4,5,6,7,8,9].map(i=>({at:10_000+i*1000,cpu:i%2?80:20,gpu:null,rx:1000}));
  const m={cpu:80,gpu:5,rx:1000,history:h};
  assert.equal(settled(m,5).cpu,56,'the last five samples (80, 20, 80, 20, 80)');
  assert.equal(settled(m,1).cpu,60,'Live still averages the last three seconds (80, 20, 80)');
  assert.equal(settled(m,5).gpu,5,'no samples in the window keeps the current reading');
  assert.equal(settled({cpu:3},5).cpu,3,'without history the reading is unchanged');
});
