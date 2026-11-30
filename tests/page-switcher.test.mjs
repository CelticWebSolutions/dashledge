import './helpers/bundled-packages.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {fitGrid,pageIcons,widgetIcon} from '../ui/page-switcher.js';

// The dashboard's em on the Edge: 1.18vw of 1920 (scaled) or 30px (native 2560).
const sizes=em=>({gap:em*.6,aspect:2.2,minWidth:em*7.5,minHeight:em*4.2});

test('eighteen pages fit on one landscape screen as a 6 × 3 grid',()=>{
  for(const [w,h,em] of [[1880,427,22.66],[2508,570,30]]){
    const grid=fitGrid(18,w,h,sizes(em));
    assert.deepEqual([grid.columns,grid.rows,grid.scroll],[6,3,false]);
  }
});

test('a few pages get big cards and a vertical display stacks two across',()=>{
  assert.deepEqual(fitGrid(1,1880,427,sizes(22.66)),{columns:1,rows:1,scroll:false,rowHeight:null});
  const four=fitGrid(4,1880,427,sizes(22.66));
  assert.equal(four.scroll,false);assert.ok(four.columns*four.rows>=4);
  const vertical=fitGrid(18,514,1856,{...sizes(14),aspect:1.3});
  assert.deepEqual([vertical.columns,vertical.rows,vertical.scroll],[2,9,false]);
});

test('past what fits, rows keep a fingertip height and the grid scrolls',()=>{
  const grid=fitGrid(60,1880,427,sizes(22.66));
  assert.equal(grid.scroll,true);
  assert.ok(grid.rowHeight>=44);
  assert.ok(grid.columns>=6&&grid.columns<=9);
  assert.equal(grid.rows,Math.ceil(60/grid.columns));
});

// A HID harness: a dashboard 2560 × 720 with one scrollable button under the finger.
async function harness({dialog=false,remote=false}={}){
  const script=await readFile(new URL('../ui/touch.js',import.meta.url),'utf8');
  class Event{constructor(type,options){this.type=type;Object.assign(this,options)}}
  const out={pickers:0,clicks:0,pointers:[],scrolled:0,forwarded:[]};
  const button={tagName:'BUTTON',isConnected:true,classList:{add(){},remove(){}},closest:q=>q.startsWith('input')?null:button,
    dispatchEvent:e=>out.pointers.push(e.type),click:()=>out.clicks++,scrollWidth:100,clientWidth:100,scrollLeft:0,
    scrollHeight:2000,clientHeight:300,scrollBy(o){out.scrolled+=o.top??0}};
  const doc={elementFromPoint:()=>button,querySelector:()=>dialog,defaultView:{PointerEvent:Event,MouseEvent:Event,
    getComputedStyle:()=>({overflowX:'hidden',overflowY:'auto'})}};
  button.ownerDocument=doc;
  const frame=remote
    ?{tagName:'IFRAME',dataset:{packageFrame:'1'},closest:()=>null,ownerDocument:null,offsetWidth:2560,offsetHeight:720,clientLeft:0,clientTop:0,
      getBoundingClientRect:()=>({left:0,top:0,width:2560,height:720}),contentWindow:{postMessage:m=>out.forwarded.push(m)}}
    :{tagName:'IFRAME',contentDocument:doc,offsetWidth:2560,offsetHeight:720,clientLeft:0,clientTop:0,
      getBoundingClientRect:()=>({left:0,top:0,width:2560,height:720})};
  const win={innerWidth:2560,innerHeight:720,addEventListener(){},dispatchEvent:e=>{if(e.type==='edgepagepicker')out.pickers++}};
  const document={elementFromPoint:()=>frame,querySelector:()=>dialog,defaultView:{getComputedStyle:()=>({overflowX:'visible',overflowY:'visible'})}};
  if(remote)frame.ownerDocument=document;
  vm.runInNewContext(script,{window:win,document,CustomEvent:Event});
  out.drag=(x1,y1,x2,y2)=>{win.__edgeTouch('down',x1,y1);for(let i=1;i<=4;i++)win.__edgeTouch('move',x1+(x2-x1)*i/5,y1+(y2-y1)*i/5);win.__edgeTouch('up',x2,y2)};
  out.win=win;
  return out;
}

test('a swipe up from the bottom middle opens the page selector instead of scrolling or tapping',async()=>{
  const t=await harness();
  t.drag(1280,712,1290,560);
  assert.equal(t.pickers,1);assert.equal(t.clicks,0);assert.equal(t.scrolled,0);
  assert.equal(t.pointers.at(-1),'pointercancel');
  // Too short, from a corner, or from mid-screen: no selector. Mid-screen still scrolls.
  t.drag(1280,712,1282,690);assert.equal(t.pickers,1);
  t.drag(150,712,150,500);assert.equal(t.pickers,1);
  t.drag(1280,400,1280,200);assert.equal(t.pickers,1);assert.ok(t.scrolled>0);
  // Sideways from the strip turns nothing on and a tap there still taps.
  t.drag(1280,712,1290,712);assert.equal(t.clicks,1);assert.equal(t.pickers,1);
});

test('an open dialog keeps the home strip from reopening the selector',async()=>{
  const t=await harness({dialog:true});
  t.drag(1280,712,1280,520);
  assert.equal(t.pickers,0);
});

test('a package view under the home strip stops receiving the drag once the selector owns it',async()=>{
  const t=await harness({remote:true});
  t.drag(1280,714,1280,520);
  assert.equal(t.pickers,1);
  const moves=t.forwarded.filter(m=>m.kind==='move');
  assert.ok(moves.length<4,'moves after the claim stay with the host');
  assert.equal(t.forwarded.at(-1).kind,'up');assert.equal(t.forwarded.at(-1).turned,true);
  // An ordinary vertical drag in the view still reaches it in full.
  t.forwarded.length=0;t.drag(1280,300,1280,100);
  assert.equal(t.forwarded.filter(m=>m.kind==='move').length,4);assert.equal(t.forwarded.at(-1).turned,false);
});

test('a mouse drag a package view reports opens the selector only from the home strip',async()=>{
  const t=await harness();
  assert.equal(t.win.__edgeLift(1280,712,1280,560),true);
  assert.equal(t.win.__edgeLift(1280,500,1280,300),false);
  assert.equal(t.win.__edgeLift(1280,712,1280,700),false);
  assert.equal(t.pickers,1);
});

test('cards show an icon for built-in widgets and for installed packages without a stored one',()=>{
  const config={plugins:[{id:'plugin.dgruhin-hrizn.scorebug',apiVersion:2,title:'Scorebug'},{id:'plugin.x.y',apiVersion:2,title:'Y',iconData:'data:image/png;base64,iVBORw0'}],removedWidgets:[]};
  assert.equal(widgetIcon(config,'cpu'),'widget-icons/cpu.svg');
  assert.equal(widgetIcon(config,'plugin.dgruhin-hrizn.scorebug'),'/widget-icon/plugin.dgruhin-hrizn.scorebug');
  assert.equal(widgetIcon(config,'plugin.x.y'),'data:image/png;base64,iVBORw0');
  assert.equal(widgetIcon(config,'not-installed'),'');
});

test('a card label lists each widget icon once, in layout order, capped with a count',()=>{
  const config={plugins:[],removedWidgets:[]};
  const page=kinds=>({slots:kinds.map(kind=>({kind}))});
  assert.deepEqual(pageIcons(config,page(['cpu'])),{icons:['widget-icons/cpu.svg'],more:0});
  assert.deepEqual(pageIcons(config,page(['clock','empty','clock','not-installed','notes'])),
    {icons:['widget-icons/clock.svg','widget-icons/notes.svg'],more:0});
  assert.deepEqual(pageIcons(config,page(['cpu','gpu','memory','disk','network'])),
    {icons:['widget-icons/cpu.svg','widget-icons/gpu.svg','widget-icons/memory.svg'],more:2});
  assert.deepEqual(pageIcons(config,page(['empty'])),{icons:[],more:0});
});
