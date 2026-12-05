import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

// Exercise the view's snapshot entry point across successive readings on one card.
async function mount(innerWidth=1920,innerHeight=540){
  function element(tag){
    return {tag,children:[],dataset:{},style:{setProperty(name,value){this[name]=value;}},classes:new Set(),
      classList:{toggle(name,on){if(on)this.owner.classes.add(name);else this.owner.classes.delete(name);}},
      append(...children){this.children.push(...children);},
      get firstChild(){return this.children[0];},
      querySelector(name){return this.children.find(child=>child.tag===name);},
      replaceChildren(...children){this.children=children;},setAttribute(name,value){(this.attributes||={})[name]=value;},
      removeAttribute(name){if(this.attributes)delete this.attributes[name];},querySelectorAll(){return [];}};
  }
  const roots=new Map();
  const document={hidden:true,querySelector(id){if(!roots.has(id))roots.set(id,element(id));return roots.get(id);},
    createElement(tag){const node=element(tag);node.classList.owner=node;return node;},addEventListener(){}};
  const window={addEventListener(){}};
  // A full-size section (1920 × 540 reference px) unless a test asks for another size.
  document.documentElement=element('html');document.documentElement.classList.owner=document.documentElement;
  const context={document,window,setInterval(){},clearTimeout(){},innerWidth,innerHeight,
    getComputedStyle:()=>({getPropertyValue:()=>'1'}),ResizeObserver:class{observe(){}}};
  vm.createContext(context);
  for(const file of ['model.js','widget.js'])
    vm.runInContext(await readFile(new URL('../widgets/packages/comfy/view/'+file,import.meta.url),'utf8'),context);
  const card=roots.get('main').firstChild;
  return {window,card,roots,root:document.documentElement};
}

test('GPU activity drives idle workers only while fresh and above five percent', async()=>{
  const {window,card,roots}=await mount();
  const [node,,track,gpu,queue]=card.children[1].children[1].children;
  function render(percent,age=0,active=null,status='Idle'){
    const worker={name:'Worker',status,queued:0,active,devices:[{name:'NVIDIA Test',type:'cuda'}]};
    if(percent!=null)worker.gpuLoad={percent,at:Date.now()-age};
    window.comfySnapshot({at:Date.now(),workers:[worker]});
  }
  render(98);
  const header=gpu.firstChild.firstChild;
  assert.deepEqual(header.children.map(child=>child.className),['nvidia','cuda-badge','gpu-load']);
  const load=header.children[2];
  assert.equal(queue.className,'queue');
  assert.equal(node.textContent,'Rendering');assert.equal(load.firstChild.textContent,'98%');
  assert.equal(load.style['--load'],'98%');
  assert.ok(track.classes.has('indeterminate'));assert.equal(roots.get('#summary').textContent,'1 rendering · 0 queued');
  for(const percent of [5,0]){
    render(percent);assert.equal(node.textContent,'Ready to render');assert.ok(track.hidden);assert.equal(load.hidden,false);
  }
  render(99,16000);assert.equal(node.textContent,'Ready to render');assert.ok(load.hidden);
  render(99,0,{node:'Sampler',progress:[3,10]},'Rendering');
  assert.equal(node.textContent,'Sampler');assert.equal(track.firstChild.style.width,'30%');assert.ok(!track.classes.has('indeterminate'));
  render(99,0,null,'Offline');assert.ok(load.hidden);assert.equal(node.textContent,'Server unreachable');
  render(null);assert.ok(load.hidden);assert.equal(node.textContent,'Ready to render');
});

test('ComfyUI hardware cards identify Radeon and Arc, including ROCm CUDA aliases',async()=>{
  const {window,card}=await mount();
  const gpu=card.children[1].children[1].children[3];
  for(const [name,type,torch,vendor,backend,model] of [
    ['cuda:0 AMD Radeon AI PRO R9700 : native','cuda','2.8+rocm6.4','AMD','ROCm','Radeon AI PRO R9700'],
    ['xpu:1 Intel(R) Arc(TM) B580 Graphics','xpu','2.8+xpu','Intel','XPU','Arc(TM) B580 Graphics'],
    ['cuda:0 AMD Radeon Graphics : native','cuda','2.8','AMD',null,'Radeon Graphics']
  ]){
    window.comfySnapshot({at:Date.now(),workers:[{status:'Idle',hardware:{torch,ram:1024,ramFree:256},
      devices:[{name,type,total:512,free:128}]}]});
    const panel=gpu.firstChild,header=panel.firstChild;
    assert.equal(panel.dataset.vendor,vendor);assert.equal(header.firstChild.textContent,vendor);
    assert.equal(panel.children[1].textContent,model);
    assert.equal(header.children.find(child=>child.className==='backend-badge')?.textContent??null,backend);
    assert.equal(panel.children[3].firstChild.textContent,'GPU RAM');
    assert.equal(panel.children[4].firstChild.textContent,'Host RAM');
  }
});

test('Apple GPUs are labeled and a worker without telemetry says how to add it', async()=>{
  const {window,card}=await mount();
  const readings=card.children[1].children[1];
  const [,,,gpu,,note]=readings.children;
  window.comfySnapshot({at:Date.now(),workers:[{name:'Mac Studio',status:'Idle',queued:0,active:null,
    devices:[{name:'mps',type:'mps',total:2**37,free:2**36}],gpuHint:'Install Crystools or add SSH access'}]});
  const panel=gpu.firstChild,head=panel.firstChild;
  assert.equal(panel.dataset.vendor,'Apple');
  assert.deepEqual(head.children.map(child=>child.className),['apple-mark','metal-badge','gpu-load']);
  assert.equal(head.children[0].textContent,'\uF8FF');
  assert.equal(head.children[1].textContent,'Metal');
  // Without the observer, no guessed chip: "Apple silicon", and one bar for the one pool of memory.
  assert.equal(panel.children[1].textContent,'Apple silicon');
  assert.equal(panel.children[2].textContent,'MPS');
  assert.deepEqual(panel.children.slice(3).map(row=>row.firstChild.textContent),['Unified memory']);
  assert.equal(panel.children[3].children[2].textContent,'64.0 / 128.0 GiB');
  assert.equal(note.hidden,false);
  assert.equal(note.textContent,'GPU load unavailable · Install Crystools or add SSH access');
  // The observer's report names the chip, its cores and Metal version, and the GPU's share of memory.
  window.comfySnapshot({at:Date.now(),workers:[{name:'Mac Studio',status:'Idle',queued:0,active:null,
    hardware:{ram:2**39,ramFree:2**38,torch:'2.15.0'},devices:[{name:'mps',type:'mps',total:2**39,free:2**38}],
    apple:{chip:'Apple M3 Ultra',gpuCores:80,metal:'Metal 4',os:'26.1',memory:2**39,memoryUsed:2**37,
      cpu:[{name:'Performance',cores:24},{name:'Efficiency',cores:8}],gpu:{load:12,memory:2**36}},
    gpuLoad:{percent:12,at:Date.now()},gpuSource:'Dashledge observer · ioreg'}]});
  const named=gpu.firstChild;
  assert.deepEqual(named.firstChild.children.slice(1,3).map(c=>c.textContent),['macOS 26.1','Metal 4']);
  assert.deepEqual(named.children[1].children.map(c=>c.textContent??c),['M3',' ','Ultra']);
  assert.equal(named.children[2].textContent,'80-core GPU · 32-core CPU · Torch 2.15.0');
  assert.deepEqual(named.children.slice(3).map(row=>[row.firstChild.textContent,row.children[2].textContent]),
    [['Unified memory','128.0 / 512.0 GiB'],['GPU memory','64.0 / 512.0 GiB']]);
  window.comfySnapshot({at:Date.now(),workers:[{name:'Mac Studio',status:'Idle',queued:0,active:null,
    devices:[{name:'mps',type:'mps'}],gpuLoad:{percent:20,at:Date.now()},gpuSource:'This Mac · ioreg'}]});
  assert.equal(note.hidden,true);
});

test('a compact section moves the GPU-load ring from the hidden hardware bay to the heading',async()=>{
  const {window,card,root}=await mount(470,540);
  assert.equal(root.dataset.layout,'tall');assert.ok(root.classes.has('compact'));
  window.comfySnapshot({at:Date.now(),workers:[{name:'Worker',status:'Idle',gpuLoad:{percent:40,at:Date.now()},
    devices:[{name:'NVIDIA Test',type:'cuda'}]}]});
  const head=card.children[0],gpu=card.children[1].children[1].children[3];
  assert.equal(head.children.at(-1).className,'gpu-load');assert.equal(head.children.at(-1).firstChild.textContent,'40%');
  assert.ok(!gpu.firstChild.firstChild.children.some(child=>child.className==='gpu-load'));
});

test('one saved connection shows one worker card, two show both',async()=>{
  const {window,roots}=await mount();
  const main=roots.get('main'),[first,second]=main.children;
  window.comfySnapshot({at:Date.now(),workers:[{name:'Only',status:'Idle'}]});
  assert.equal(main.dataset.count,'1');assert.ok(!first.hidden);assert.ok(second.hidden);
  window.comfySnapshot({at:Date.now(),workers:[{name:'A',status:'Idle'},{name:'B',status:'Idle'}]});
  assert.equal(main.dataset.count,'2');assert.ok(!first.hidden);assert.ok(!second.hidden);
});

test('tapping a worker shows it alone, without revealing an image that waits for a tap',async()=>{
  const {window,roots}=await mount();
  const main=roots.get('main'),[first,second]=main.children;
  const tap=(card,button=false)=>card.onclick({target:{closest:()=>button?{}:null}});
  const workers=[{name:'A',status:'Idle',preview:'0-0123456789abcdef0123.jpg',recent:[{id:'abcdef1234',status:'success'}]},
    {name:'B',status:'Idle'}];
  window.comfySnapshot({at:Date.now(),workers});
  const preview=first.children[1].children[0],hint=preview.children[2],more=first.children[1].children[2];
  assert.equal(hint.textContent,'Tap to reveal');
  tap(first,true);
  assert.equal(main.dataset.count,'2','a tap on a button is the button’s');
  tap(first);
  assert.equal(main.dataset.count,'1');assert.equal(main.dataset.focus,'on');
  assert.ok(first.classes.has('focused'));assert.ok(!first.hidden);assert.ok(second.hidden);
  assert.equal(first.children[0].attributes['aria-expanded'],'true');
  assert.equal(preview.attributes['aria-pressed'],'false');assert.equal(hint.textContent,'Tap to reveal');
  assert.equal(more.children[1].children[0].children[1].textContent,'abcdef12');
  tap(first);
  assert.equal(main.dataset.count,'2');assert.equal(main.dataset.focus,undefined);assert.ok(!second.hidden);
  tap(second);assert.ok(first.hidden);
  window.comfySnapshot({at:Date.now(),workers:[workers[0]]});
  assert.equal(main.dataset.count,'1');assert.equal(main.dataset.focus,undefined,'one worker left: nothing to expand');
  assert.ok(!first.classes.has('focused'));assert.equal(first.children[0].attributes.role,undefined);
  tap(first);assert.equal(main.dataset.focus,undefined);
});
