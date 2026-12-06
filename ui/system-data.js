// What the CPU, GPU, Memory, Disk and Network tiles show, worked out from a metrics
// sample without the DOM, so every style reads the same numbers and the tests can too.

// The looks a placement can choose for these tiles. The first is the default.
export const systemStyles=[['family','Family'],['orbit','Orbit'],['console','Console']];
export const systemKinds=['cpu','gpu','memory','disk','network'];
export const styleOf=slot=>systemStyles.some(([id])=>id===slot?.systemStyle)?slot.systemStyle:systemStyles[0][0];

// How often a placement redraws, in seconds. Samples keep arriving every second
// either way, so history and peaks stay complete; only the redraw waits.
export const refreshRates=[[1,'Live'],[2,'2 s'],[5,'5 s'],[10,'10 s'],[30,'30 s']];
export const defaultRefresh=5;
export const refreshOf=slot=>refreshRates.some(([n])=>n===slot?.refresh)?slot.refresh:defaultRefresh;
// Is a redraw due? A little slack, since samples land about every 0.85 s.
export const due=(lastPaint,now,seconds)=>!(lastPaint>0)||now-lastPaint>=seconds*1000-300;

export const historyWindow=90000;
// The readings a redraw shows: CPU, GPU and network averaged over the refresh window
// (at least 3 s), so a number moves with the trend instead of every sample's jitter.
export function settled(m,seconds){
  const h=m?.history||[],end=h.at(-1)?.at;
  if(!finite(end))return m;
  const from=end-Math.max(3,seconds)*1000+500,out={...m};
  for(const key of ['cpu','gpu','rx','tx']){
    const vs=h.filter(s=>s.at>=from&&finite(s[key])).map(s=>s[key]);
    if(vs.length)out[key]=vs.reduce((a,b)=>a+b,0)/vs.length;
  }
  return out;
}
export const finite=n=>typeof n==='number'&&Number.isFinite(n);
export const clamp=(n,lo=0,hi=100)=>Math.max(lo,Math.min(hi,n));

const decimal=new Intl.NumberFormat(undefined,{minimumFractionDigits:1,maximumFractionDigits:1,useGrouping:false});
const whole=new Intl.NumberFormat(undefined,{maximumFractionDigits:0,useGrouping:false});
const dash={number:'—',unit:''};

// A reading split into its number and unit, so a view can size them apart.
export function percent(n){return finite(n)?{number:whole.format(clamp(n)),unit:'%'}:{...dash,unit:'%'}}
export function gib(n){
  if(!finite(n))return {...dash,unit:'GiB'};
  return n>0&&n<2**30?{number:decimal.format(n/2**20),unit:'MiB'}:{number:decimal.format(n/2**30),unit:'GiB'};
}
function scaled(n,units,step=1000){
  let i=0;
  while(n>=999.95&&i<units.length-1){n/=step;i++}
  return {number:decimal.format(n),unit:units[i]};
}
export function bytes(n){return finite(n)?scaled(n,['B','KB','MB','GB','TB']):{...dash,unit:'GB'}}
export function rate(n){return finite(n)?scaled(n,['B/s','KB/s','MB/s','GB/s']):{...dash,unit:'KB/s'}}
export const text=r=>r.number==='—'?'—':r.number+(r.unit==='%'?'%':' '+r.unit);

export function peak(history,key){
  let top=null;
  for(const s of history||[])if(finite(s?.[key])&&(top==null||s[key]>top))top=s[key];
  return top;
}

// A chart scale that only steps in quarters, so a quiet GPU doesn't hug the floor
// and the scale doesn't wobble every sample.
export function quarterScale(top){return finite(top)&&top>0?Math.min(100,Math.max(25,Math.ceil(top/25)*25)):25}

// Samples placed on a 0…1 timeline ending now, gaps (missing or late samples) left out.
export function timeline(history,value,end=history?.at(-1)?.at){
  const out=[];
  if(!finite(end))return out;
  for(const s of history||[]){
    const v=value(s),t=1+(s.at-end)/historyWindow;
    if(finite(v)&&t>=0)out.push({t,v});
  }
  return out;
}

// The latest `count` samples bucketed by time, newest last; a bucket with no sample is null.
export function buckets(history,value,count,end=history?.at(-1)?.at){
  const out=Array(count).fill(null),sums=Array(count).fill(0),ns=Array(count).fill(0);
  for(const {t,v} of timeline(history,value,end)){
    const i=Math.min(count-1,Math.floor(t*count));
    sums[i]+=v;ns[i]++;
  }
  for(let i=0;i<count;i++)if(ns[i])out[i]=sums[i]/ns[i];
  return out;
}

// A bucket with no sample takes the one before it, so a shape doesn't dip to zero
// between samples; buckets before the first sample stay empty.
export function carry(values){
  let last=null;return values.map(v=>finite(v)?(last=v):last);
}

// Per-core history lives with the tile: the collector only sends the current spread.
// Keeps one column per new sample, at most `length` columns.
export function recordCores(store,m,length=30){
  const at=m?.history?.at(-1)?.at,cores=Array.isArray(m?.perCore)?m.perCore:[];
  if(!finite(at)||store.at===at)return store.columns||[];
  if(store.width!==cores.length)store.columns=[];
  store.at=at;store.width=cores.length;
  store.columns=[...(store.columns||[]),cores.map(v=>finite(v)?clamp(v):null)].slice(-length);
  return store.columns;
}
// A heat step 0…6 for a cell, null when unmeasured.
export const heatStep=v=>finite(v)?Math.round(clamp(v)/100*6):null;

// What the memory tiles call `app`, the rest of what's used, as a word and a letter. Only
// macOS reports wired and compressed memory; elsewhere the rest is all of it: Used.
export const appMemory=mac=>mac?{word:'App',letter:'A'}:{word:'Used',letter:'U'};

// Unified memory as wired, app (the rest of what's used), compressed and free.
export function memoryParts(m){
  const total=finite(m?.capacity)?m.capacity:null,used=finite(m?.memory)?m.memory:null;
  const wired=finite(m?.extra?.wired)?m.extra.wired:null,compressed=finite(m?.extra?.compressed)?m.extra.compressed:null;
  const app=used==null?null:Math.max(0,used-(wired||0)-(compressed||0));
  return {total,used,wired,app,compressed,free:total==null||used==null?null:Math.max(0,total-used),swap:finite(m?.swap)?m.swap:null};
}

// The volumes worth showing: the startup volume (its Data half on modern macOS) and
// anything the user mounted, never APFS's hidden system volumes.
export function volumes(m){
  const disks=(m?.disks||[]).filter(d=>finite(d?.total)&&d.total>0);
  const data=disks.find(d=>d.mount==='/System/Volumes/Data');
  const seen=new Set();
  return disks.filter(d=>{
    if(d.mount!=='/System/Volumes/Data'&&String(d.mount).startsWith('/System/Volumes/'))return false;
    if(d.mount==='/'&&data)return false;
    if(String(d.mount).startsWith('/private/'))return false;
    // A mounted installer image is read-only, so it always reads as full: leave out small
    // volumes with almost nothing free. A real disk that fills up is far larger and still shows.
    if(String(d.mount).startsWith('/Volumes/')&&d.total<16e9&&!(d.free>d.total*.01))return false;
    return true;
  }).map(d=>{
    const used=Math.max(0,d.total-(finite(d.free)?d.free:0));
    const name=(d.mount==='/'||d.mount==='/System/Volumes/Data')?String(d.name||'Macintosh HD').replace(/ - Data$/,''):String(d.name||d.mount.split('/').pop()||d.mount);
    return {mount:d.mount,name,total:d.total,free:d.free,used,pct:100*used/d.total};
  }).filter(v=>!seen.has(v.mount)&&seen.add(v.mount));
}
// The placement's chosen volume first, else the startup volume, then the rest.
export function diskView(m,chosen){
  const all=volumes(m);
  const pick=(chosen&&(all.find(v=>v.mount===chosen)||(chosen==='/'&&all.find(v=>v.mount==='/System/Volumes/Data'))))
    ||all.find(v=>v.mount==='/System/Volumes/Data')||all.find(v=>v.mount==='/')||all[0]||null;
  return {selected:pick,all:pick?[pick,...all.filter(v=>v!==pick)]:all};
}
// Disk history for the selected volume; samples key volumes by mount point.
export function volumeHistory(sample,mount){
  const v=sample?.volumes;if(!v)return null;
  return finite(v[mount])?v[mount]:(mount==='/System/Volumes/Data'&&finite(v['/'])?v['/']:null);
}

export const isLive=(m,now=Date.now())=>finite(m?.history?.at(-1)?.at)&&now-m.history.at(-1).at<6000;

// Polar helpers for the Orbit style: angle 0 at 12 o'clock, clockwise.
export const polar=(cx,cy,r,a)=>[+(cx+r*Math.sin(a)).toFixed(2),+(cy-r*Math.cos(a)).toFixed(2)];
export function arc(cx,cy,r,a0,a1){
  if(a1-a0>=2*Math.PI-1e-4)a1=a0+2*Math.PI-1e-3;
  if(a1<=a0)return '';
  const [x0,y0]=polar(cx,cy,r,a0),[x1,y1]=polar(cx,cy,r,a1);
  return `M${x0} ${y0}A${r} ${r} 0 ${a1-a0>Math.PI?1:0} 1 ${x1} ${y1}`;
}
