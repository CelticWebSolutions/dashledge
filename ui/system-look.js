// The Look choice for a CPU, GPU, Memory, Disk or Network placement (Pages & layouts),
// each option drawn as a small sample of that look.
import {el,button} from './common.js';
import {systemStyles,refreshRates} from './system-data.js';

// The look of a CPU, GPU, Memory, Disk or Network placement, each choice drawn as a small sample.
function lookSample(id){
  const NS='http://www.w3.org/2000/svg',root=document.createElementNS(NS,'svg');
  root.setAttribute('viewBox','0 0 56 32');root.setAttribute('aria-hidden','true');
  const add=(tag,attrs)=>{const e=document.createElementNS(NS,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);root.append(e)};
  if(id==='family'){
    add('rect',{x:2,y:3,width:52,height:15,rx:3,fill:'currentColor'});
    add('path',{d:'M2 25h52',stroke:'currentColor','stroke-width':4,'stroke-dasharray':'3 1.5',opacity:.55});
  }else if(id==='orbit'){
    add('circle',{cx:28,cy:16,r:9,fill:'none',stroke:'currentColor','stroke-width':3});
    for(let i=0;i<16;i++){const a=i/16*2*Math.PI,r=12+i*7%4;
      add('line',{x1:28+12*Math.sin(a),y1:16-12*Math.cos(a),x2:28+r*Math.sin(a)+Math.sin(a),y2:16-r*Math.cos(a)-Math.cos(a),stroke:'currentColor','stroke-width':1.4,opacity:.6})}
  }else{
    [3,5,2,6,4,7,3,5,6,2,4,5].forEach((h,i)=>{for(let j=0;j<h;j++)add('rect',{x:2+i*4.4,y:28-j*3.6,width:3.4,height:2.8,fill:'currentColor',opacity:j===h-1?1:.55})});
  }
  return root;
}
export function lookPicker(value,choose){
  const wrap=el('div','field look-field'),group=el('div','segments look-picker');
  group.setAttribute('role','radiogroup');group.setAttribute('aria-label','Look');
  for(const [id,name] of systemStyles){
    const b=button('',()=>choose(id),value===id?'selected':'');
    b.setAttribute('role','radio');b.setAttribute('aria-checked',String(value===id));
    b.append(lookSample(id),el('span','',name));group.append(b);
  }
  wrap.append(el('span','','Look'),group);return wrap;
}
// How often the placement redraws.
export function refreshPicker(value,choose){
  const wrap=el('div','field look-field'),group=el('div','segments refresh-picker');
  group.setAttribute('role','radiogroup');group.setAttribute('aria-label','Refresh');
  for(const [n,name] of refreshRates){
    const b=button(name,()=>choose(n),value===n?'selected':'');
    b.setAttribute('role','radio');b.setAttribute('aria-checked',String(value===n));group.append(b);
  }
  wrap.append(el('span','','Refresh'),group,el('small','sub','Readings are still taken every second, so charts and peaks stay complete.'));return wrap;
}
