import {slackWidgets} from './slack-catalog.js';
import {onMac} from './platform.js';
export const presets={One:[1],Two:[1,1],Three:[1,1,1],Four:[1,1,1,1],Five:[1,1,1,1,1],Six:[2,2,2],Featured:[1,2]};
export const titles={...Object.fromEntries(Object.entries(slackWidgets).map(([kind,w])=>[kind,'Slack '+w.name])),markets:'Market Watch',photos:'Apple Photos',shortcuts:'Mac Shortcuts',rundmd:'Run-DMD',cpu:'CPU',gpu:'GPU',memory:'Memory',disk:'Disk space',network:'Network',machine:onMac?'This Mac':'This computer',power:'Power & thermal',interfaces:'Network interfaces',volumes:'Storage volumes',world:'World clocks',clock:'Local time',focus:'Focus timer',notes:'Scratchpad',googledesk:'Mail & Calendar',spotify:'Spotify',applemusic:'Apple Music',empty:'Empty section'};
export const id=()=>crypto.randomUUID();
export const slot=(kind='empty')=>({id:id(),kind,source:'',volume:''});
export function makePage(name,preset,kinds=[]){return {id:id(),name,preset,slots:Array.from({length:count(preset)},(_,i)=>slot(kinds[i]))}}
export const count=p=>presets[p].reduce((x,y)=>x+y,0);
// A fresh layout. Off the Mac it leaves out the widgets that need the Mac itself.
export function initial(){return {version:1,pages:[makePage('System','Five',['cpu',onMac?'gpu':'volumes','memory','disk','network']),makePage('Studio','Featured',['comfy','empty',onMac?'spotify':'world']),makePage('Media','One',['emby']),makePage('Everyday','Four',['clock','focus','notes','machine'])],sources:[],plugins:[]}}
// Bundled package widgets, filled from their manifests by ui/packages.js.
export const originalKinds = [];
// Bundled widgets whose manifest says `page: false`: a fresh layout gets no page for them.
export const pagelessKinds = new Set();
export function addOriginalPages(config) {
  // Wait until the bundled packages are known, so an unreadable list can't mark this done.
  if (config.originalDashboards || !originalKinds.length) return false;
  for (const kind of originalKinds) {
    if (pagelessKinds.has(kind)) continue;
    if (config.pages.some(p => p.slots.length === 1 && p.slots[0].kind === kind)) continue;
    const page = makePage(titles[kind], 'One', [kind]);
    page.slots[0].source = config.sources.find(source => source.kind === kind)?.id || '';
    config.pages.push(page);
  }
  config.originalDashboards = true;
  return true;
}
export function resize(page,preset){
  if(!Object.hasOwn(presets,preset))throw Error('Unknown preset');
  const n=count(preset), occupied=page.slots.filter(s=>s.kind!=='empty');
  if(occupied.length>n)throw Error('Remove a widget before choosing fewer sections.');
  const kept=page.slots.length>n?occupied:page.slots;
  page.slots=Array.from({length:n},(_,i)=>kept[i]??slot());page.preset=preset;delete page.regions;delete page.divisions;
}
// Move a page to position `to` in the page order (clamped).
export function movePage(config,pageId,to){
  const from=config.pages.findIndex(p=>p.id===pageId);
  if(from<0)throw Error('That page is gone.');
  const [page]=config.pages.splice(from,1);
  config.pages.splice(Math.max(0,Math.min(to,config.pages.length)),0,page);
}
// A copy of a page right after it, with new page and section IDs, the same widgets,
// connections and settings, and an unused name ("Home copy", "Home copy 2"…).
export function duplicatePage(config,page){
  const copy=structuredClone(page),ids=new Map();
  copy.id=id();
  for(const s of copy.slots){const next=id();ids.set(s.id,next);s.id=next}
  if(copy.divisions)copy.divisions=renameLeaves(copy.divisions,ids);
  const names=new Set(config.pages.map(p=>p.name)),base=page.name+' copy';
  copy.name=base;for(let n=2;names.has(copy.name);n++)copy.name=base+' '+n;
  config.pages.splice(config.pages.indexOf(page)+1,0,copy);
  return copy;
}
// A split layout names its sections by ID: rename them all through `ids`.
function renameLeaves(node,ids){
  if(typeof node==='string')return ids.get(node)??node;
  return {...node,parts:node.parts.map(part=>({...part,node:renameLeaves(part.node,ids)}))};
}
// What choosing `preset` would do to a page, without changing it: the widgets that keep a
// section, in reading order, and those that don't fit.
export function resizePlan(page,preset){
  if(!Object.hasOwn(presets,preset))throw Error('Unknown preset');
  const n=count(preset),occupied=page.slots.filter(s=>s.kind!=='empty');
  return occupied.length<=n?{kept:occupied,overflow:[]}:{kept:occupied.slice(0,n),overflow:occupied.slice(n)};
}
// Empty sections on a page that a widget can move into.
export const freeSections=page=>page.slots.filter(s=>s.kind==='empty').length;
// A page name not used yet: `base`, then `base 2`, `base 3`…
export function uniquePageName(config,base){
  const names=new Set(config.pages.map(p=>p.name));
  let name=base;for(let n=2;names.has(name);n++)name=base+' '+n;
  return name;
}
// A split layout names its sections by ID: rename one leaf.
function renameSection(node,from,to){
  if(typeof node==='string')return node===from?to:node;
  return {...node,parts:node.parts.map(part=>({...part,node:renameSection(part.node,from,to)}))};
}
// Choose a smaller preset and send each widget that doesn't fit where `moves` says, by its
// section ID: {page: id} fills that page's next empty section, {newPage: name} adds a
// one-section page after this one, {remove: true} drops it. A moved widget keeps its
// section ID, settings and connection, so state kept per placement follows it. Throws, changing
// nothing, if a widget has no destination or a page has too few empty sections.
export function resizeMoving(config,page,preset,moves={}){
  const {overflow}=resizePlan(page,preset);
  const free=new Map(),added=[],into=new Map();
  for(const s of overflow){
    const move=moves[s.id];
    if(move?.remove)continue;
    if(move?.newPage){
      const next=makePage(uniquePageName({pages:[...config.pages,...added]},String(move.newPage).trim().slice(0,60)||'Page'),'One');
      next.slots[0]=s;added.push(next);continue;
    }
    const target=move?.page&&move.page!==page.id&&config.pages.find(p=>p.id===move.page);
    if(!target)throw Error('Choose where each widget that doesn’t fit should go.');
    if(!free.has(target.id))free.set(target.id,target.slots.map((v,i)=>v.kind==='empty'?i:-1).filter(i=>i>=0));
    const open=free.get(target.id);
    if(!open.length)throw Error(target.name+' doesn’t have enough empty sections.');
    into.set(s.id,[target,open.shift()]);
  }
  // Every destination is valid: move, then shrink the page.
  for(const s of overflow){
    const [target,i]=into.get(s.id)||[];
    if(!target)continue;
    if(target.divisions)target.divisions=renameSection(target.divisions,target.slots[i].id,s.id);
    target.slots[i]=s;
  }
  page.slots=page.slots.filter(s=>!overflow.includes(s));
  config.pages.splice(config.pages.indexOf(page)+1,0,...added);
  resize(page,preset);
  return added;
}
export function plugin(raw){
  if(!raw||raw.apiVersion!==1||!/^plugin\.[a-z0-9.-]{1,72}$/.test(raw.id)||typeof raw.title!=='string'||!raw.title.trim()||raw.title.length>64)throw Error('A widget needs an ID beginning with plugin., a title and API version 1.');
  if(!['mac','json'].includes(raw.feed)||typeof raw.field!=='string'||!raw.field.split('.').every(k=>/^[\w-]{1,64}$/.test(k)&&!['__proto__','constructor','prototype'].includes(k)))throw Error('Choose a data source and valid field path.');
  const view=raw.view||'number';
  if(!['number','trend','list'].includes(view))throw Error('Choose a number, trend or list.');
  const metadata={};
  for(const [key,limit] of [['description',240],['version',32]]){
    if(raw[key]!==undefined){
      if(typeof raw[key]!=='string'||raw[key].length>limit)throw Error('Invalid package '+key);
      metadata[key]=raw[key].trim();
    }
  }
  if(raw.iconData){
    if(typeof raw.iconData!=='string'||raw.iconData.length>87500||!/^data:image\/png;base64,iVBOR[0-9A-Za-z+/]+=*$/.test(raw.iconData))throw Error('Invalid package icon');
    metadata.iconData=raw.iconData;
  }
  return {...metadata,view,apiVersion:1,id:raw.id,title:raw.title.trim(),feed:raw.feed,field:raw.field,unit:String(raw.unit||'').slice(0,16),accent:/^#[0-9a-f]{6}$/i.test(raw.accent)?raw.accent:'#b8e883'};
}
export function readPath(data,path){return path.split('.').reduce((v,k)=>v!=null&&Object.hasOwn(v,k)?v[k]:undefined,data)}
export function regions(page){
  if(page.regions)return page.regions;
  const columns=presets[page.preset],units=page.preset==='Featured'?3:columns.length;
  let x=0;const boxes=[];
  columns.forEach((rows,i)=>{
    const width=(page.preset==='Featured'&&i===0?2:1)/units;
    for(let j=0;j<rows;j++)boxes.push({x,y:j/rows,w:width,h:1/rows});
    x+=width;
  });
  return boxes;
}
// Older layouts store just rectangles. Recover their full-width or full-height cuts
// once, then retain the actual split ancestry as sections are edited.
function recoverDivisions(cells){
  if(cells.length===1)return cells[0].id;
  for(const [axis,size] of [['x','w'],['y','h']]){
    const edges=[...new Set(cells.flatMap(c=>[c[axis],c[axis]+c[size]]).map(x=>Math.round(x*1e7)/1e7))].sort((a,b)=>a-b);
    const cuts=edges.filter(x=>!cells.some(c=>c[axis]+1e-6<x&&c[axis]+c[size]-1e-6>x));
    if(cuts.length<3)continue;
    return {axis,parts:cuts.slice(1).map((end,i)=>({
      weight:end-cuts[i],node:recoverDivisions(cells.filter(c=>c[axis]+c[size]/2>cuts[i]&&c[axis]+c[size]/2<end))
    }))};
  }
  throw Error('This layout has no shared edge to resize.');
}
function editDivisions(page,id,replacement){
  const root=page.divisions??recoverDivisions(regions(page).map((r,i)=>({...r,id:page.slots[i].id})));
  function edit(node){
    if(typeof node==='string')return node===id?replacement:node;
    const parts=node.parts.map(p=>({...p,node:edit(p.node)})).filter(p=>p.node);
    return parts.length===1?parts[0].node:{axis:node.axis,parts};
  }
  return edit(root);
}
function applyDivisions(page,tree){
  const boxes=new Map();
  function place(node,box){
    if(typeof node==='string'){boxes.set(node,box);return}
    const axis=node.axis,size=axis==='x'?'w':'h',sum=node.parts.reduce((total,p)=>total+p.weight,0);
    let offset=box[axis];
    for(const part of node.parts){
      const length=box[size]*part.weight/sum;
      place(part.node,{...box,[axis]:offset,[size]:length});
      offset+=length;
    }
  }
  place(tree,{x:0,y:0,w:1,h:1});
  page.divisions=tree;page.regions=page.slots.map(s=>boxes.get(s.id));
}
export function split(page,index,axis){
  const box=regions(page)[index];
  if(!box||!['row','column'].includes(axis))throw Error('Choose a section to split');
  if(axis==='column'?box.w<.09:box.h<.22)throw Error('This section is too small for another touch target');
  const existing=page.slots[index],added=slot();
  const tree=editDivisions(page,existing.id,{axis:axis==='column'?'x':'y',parts:[existing,added].map(s=>({weight:1,node:s.id}))});
  page.slots.splice(index+1,0,added);applyDivisions(page,tree);
}
export function removeSection(page,index){
  const selected=page.slots[index];
  if(!selected||selected.kind!=='empty')throw Error('Remove the widget first.');
  if(page.slots.length<2)throw Error('Keep one section on the page.');
  const tree=editDivisions(page,selected.id,null);
  page.slots.splice(index,1);applyDivisions(page,tree);
}
export function layout(grid,preset,custom,vertical=false){
  const source=custom||regions({preset});
  const boxes=vertical?source.map(({x,y,w,h})=>({x:y,y:x,w:h,h:w})):source;
  const round=v=>Math.round(v*1000000)/1000000;
  const bounds=(a,b)=>[...new Set(boxes.flatMap(r=>[round(r[a]),round(r[a]+r[b])]))].sort((a,b)=>a-b);
  const x=bounds('x','w'),y=bounds('y','h');
  const tracks=edges=>edges.slice(1).map((v,i)=>'minmax(0,'+round(v-edges[i])+'fr)').join(' ');
  grid.style.gridTemplateColumns=tracks(x);grid.style.gridTemplateRows=tracks(y);
  boxes.forEach((r,i)=>{const cell=grid.children[i];if(!cell)return;
    cell.style.gridColumn=(1+x.indexOf(round(r.x)))+' / '+(1+x.indexOf(round(r.x+r.w)));
    cell.style.gridRow=(1+y.indexOf(round(r.y)))+' / '+(1+y.indexOf(round(r.y+r.h)));
  });
}
