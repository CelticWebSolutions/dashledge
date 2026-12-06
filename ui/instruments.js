import {createReading} from './metric-reading.js';
import {titles} from './model.js';
import {el} from './common.js';
import {icon} from './admin-icons.js';
import {systemKinds} from './system-data.js';
import {systemView} from './system-widgets.js';
import {onMac} from './platform.js';

const fixed=new Intl.NumberFormat(undefined,{minimumFractionDigits:1,maximumFractionDigits:1});
function bytes(n){
  if(!Number.isFinite(n))return '—';
  const units=['B','KB','MB','GB','TB'];let i=0;
  while(n>=999.95&&i<units.length-1){n/=1000;i++}
  return fixed.format(n)+' '+units[i];
}
const names={cpu:'CPU',gpu:'GPU',memory:'Memory',disk:'Disk space',network:'Network',power:'Power & thermal',machine:titles.machine,interfaces:'Network interfaces',volumes:'Storage volumes'};
export const instrumentKinds=Object.keys(names);
function heading(kind){
  const head=el('div','instrument-head');head.append(icon(kind),el('h2','',names[kind]));return head;
}
function hero(label,number,unit=''){
  const wrap=el('div','instrument-hero'),line=el('div','reading');
  line.append(el('strong','',number),el('span','unit',unit));wrap.append(el('small','caption',label),line);return wrap;
}
function numeric(tile,label,n,kind){
  tile.readings??=new Map();
  let reading=tile.readings.get(label);
  if(!reading){reading=createReading(label,kind);tile.readings.set(label,reading)}
  if(!reading.nextUpdate || Date.now()>=reading.nextUpdate){
    reading.update(n);
    reading.nextUpdate=Number.isFinite(n)?Date.now()+2800:0;
  }
  if(!reading.wrapper){
    reading.wrapper=el('div','instrument-hero');
    reading.wrapper.append(el('small','caption',label),reading.root);
  }
  return reading.wrapper;
}
function ram(n){
  if(!Number.isFinite(n))return '—';
  return n>0&&n<2**30?fixed.format(n/2**20)+' MiB':fixed.format(n/2**30)+' GiB';
}
function rows(items){
  const list=el('dl','instrument-facts');
  for(const [k,v] of items){const pair=el('div');pair.append(el('dt','',k),el('dd','',v));list.append(pair)}
  return list;
}
function activity(n){return Number.isFinite(n)?bytes(n)+'/s':'—'}
export function renderInstrument(kind,m,tile){
  // CPU, GPU, Memory, Disk and Network draw in the placement's chosen look.
  if(systemKinds.includes(kind))return [systemView(kind,m,tile)];
  const head=tile.heading??=heading(kind),e=m.extra||{};
  switch(kind){
    case 'machine':return [head,hero('Host',m.host||'—'),rows([['Processor',m.model||'—'],['Logical cores',m.cores??'—'],['Memory',ram(m.capacity)],[onMac?'macOS':'System',m.os||'—'],['Uptime',m.uptime==null?'—':Math.floor(m.uptime/3600)+'h '+Math.floor(m.uptime/60%60)+'m']])];
    case 'power':return [head,e.battery==null?hero('Thermal state',e.thermal||'—'):numeric(tile,'Battery charge',e.battery,'percent'),rows([['Thermal state',e.thermal||'—'],['Power source',e.power||'—'],['Charging',e.charging==null?'—':e.charging?'Yes':'No']])];
    case 'interfaces':return [head,...(m.interfaces||[]).map(i=>{const section=el('section','instrument-section');section.append(el('h3','',i.name),rows([['↓ Receive',activity(i.rx)],['↑ Transmit',activity(i.tx)]]));return section})];
    case 'volumes':return [head,...(m.disks||[]).map(d=>{const section=el('section','instrument-section');section.append(el('h3','',d.name),rows([['Available',bytes(d.free)],['Capacity',bytes(d.total)]]));return section})];
  }
}
