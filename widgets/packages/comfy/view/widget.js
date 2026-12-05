(() => {
  const wall=document.querySelector('main'),detail=document.querySelector('#detail'),jobs=document.querySelector('#jobs');
  const el=(tag,cls='',text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
  const gib=n=>(n/2**30).toFixed(1);
  const M=globalThis.comfyModel,root=document.documentElement;
  const host=window.Dashledge;
  let data,open=null,focus=null,hideTimer,loading=false,layout='wide',settings=M.imageSettings();
  // Hide every tapped-open image; images set to Show stay.
  function conceal(){
    clearTimeout(hideTimer);
    for(const c of cards||[])c.revealUntil=0;
    if(cards)draw();
  }
  function go(index){conceal();open=index;wall.hidden=index!==null;detail.hidden=index===null;draw();}
  // One worker across the whole widget, with its queue beside it where there is room. Its image follows
  // the placement's settings as on the wall: expanding never reveals one that waits for a tap.
  function focusOn(index){conceal();focus=index;draw();}
  document.querySelector('#back').onclick=()=>go(null);
  function card(i){
    const item=el('article'),head=el('div','heading'),name=el('h2'),badge=el('span','badge');
    const address=el('small','address'),expand=el('span','expand'),back=el('button','unfocus','‹ Both workers');
    expand.setAttribute('aria-hidden','true');back.type='button';
    head.append(name,address,badge,expand,back);head.setAttribute('role','button');head.tabIndex=0;
    const body=el('div','body'),preview=el('button','preview');
    preview.setAttribute('aria-pressed','false');
    const label=el('span','photo-label','LATEST OUTPUT'),hint=el('b','','No preview');
    preview.append(el('i','shutter'),label,hint);
    const readings=el('div','readings'),node=el('strong'),step=el('small'),track=el('div','track');
    track.append(el('i'));const gpu=el('div','gpu'),queue=el('button','queue');
    const load=el('span','gpu-load'),percent=el('b');
    load.hidden=true;load.append(percent);
    load.title='Worker GPU utilization (highest GPU load)';
    load.setAttribute('role','meter');load.setAttribute('aria-label',load.title);
    load.setAttribute('aria-valuemin','0');load.setAttribute('aria-valuemax','100');
    const note=el('small','gpu-note');note.hidden=true;
    readings.append(node,step,track,gpu,queue,note);
    const more=el('section','more'),moreList=el('div','more-list');more.append(el('h3','more-title','Queue'),moreList);
    body.append(preview,readings,more);item.append(head,body);
    queue.onclick=()=>go(i);
    back.onclick=e=>{e.stopPropagation();focusOn(null);};
    // The heading and readings expand the card; tapping them again, or the button, goes back.
    item.onclick=e=>{
      if(e.target.closest('button,.more'))return;
      if(focus===null&&wall.dataset.count!=='2')return;
      focusOn(focus===i?null:i);
    };
    head.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();item.onclick(e);}};
    preview.onclick=()=>{
      const c=cards[i],pick=c.pick;
      if(!pick?.file)return;
      if(pick.policy==='show')c.tapHidden=!c.tapHidden;
      else if(c.revealUntil>Date.now())c.revealUntil=0;
      else{
        if(document.hidden||open!==null)return;
        for(const other of cards)other.revealUntil=0;
        c.revealUntil=Date.now()+15000;clearTimeout(hideTimer);hideTimer=setTimeout(draw,15000);
      }
      draw();
    };
    return {item,more,moreList,name,address,badge,node,step,track,gpu,queue,preview,label,hint,head,load,percent,note,pick:null,revealUntil:0,tapHidden:false,img:null,want:null};
  }
  const cards=[card(0),card(1)];wall.append(...cards.map(c=>c.item));
  // Swap in a new frame only once it has loaded, so a live preview never blanks between frames.
  function show(c,file){
    if(!file){c.want=null;c.img?.remove();c.img=null;return;}
    if(c.want===file)return;
    c.want=file;
    const img=new Image();img.alt=c.pick?.kind==='live'?'Image being generated':'Latest output';
    img.onload=()=>{if(c.want!==file)return;c.img?.remove();c.img=img;c.preview.append(img);};
    img.onerror=()=>{if(c.want===file)c.want=null;};
    img.src='previews/'+file;
  }
  function paintImage(c,i,w,stale){
    const pick=M.pickImage(w,i,settings,stale);
    // A new kind of image (live frame to finished output) asks again before it shows.
    if(c.pick?.kind!==pick.kind){c.revealUntil=0;c.tapHidden=false;}
    c.pick=pick;
    const visible=!!pick.file&&M.previews(layout)&&(pick.policy==='show'?!c.tapHidden:c.revealUntil>Date.now()&&!document.hidden&&open===null);
    c.item.dataset.images=settings.live==='hide'&&settings.output==='hide'?'off':M.imageHeld(w,settings,stale)?'held':'on';
    c.preview.disabled=!pick.file;
    c.preview.dataset.kind=pick.kind||'';
    c.label.textContent=pick.kind==='live'?'GENERATING':'LATEST OUTPUT';
    c.hint.textContent=!pick.file?'No preview':visible?(pick.kind==='live'?'Generating · tap to hide':'Tap to hide'):pick.policy==='show'?'Tap to show':'Tap to reveal';
    c.preview.setAttribute('aria-pressed',String(visible));
    c.preview.setAttribute('aria-label',(pick.kind==='live'?'Image being generated':'Latest output')+', '+c.hint.textContent);
    show(c,visible?pick.file:null);
  }
  function memoryRow(label,total,free){
    if(!Number.isFinite(total)||total<=0||!Number.isFinite(free))return null;
    const used=Math.max(0,Math.min(total,total-free)),row=el('div','hw-meter');
    const meter=el('meter');meter.max=total;meter.value=used;meter.setAttribute('aria-label',label+' used');
    row.append(el('span','',label),meter,el('span','amount',gib(used)+' / '+gib(total)+' GiB'));
    return row;
  }
  function meterOf(label,m,kind){
    if(!m)return null;
    const row=memoryRow(label,m.total,m.total-m.used);if(row&&kind)row.dataset.kind=kind;
    return row;
  }
  // Apple silicon: the  mark, the chip as Apple names it, Metal, and one pool of unified memory.
  function applePanel(apple,system,device,load){
    const a=M.appleSilicon(apple,system,device),panel=el('section','accelerator'),head=el('div','accelerator-head');
    panel.dataset.vendor='Apple';
    const mark=el('span','apple-mark','');mark.setAttribute('role','img');mark.setAttribute('aria-label','Apple');
    head.append(mark);if(a.os)head.append(el('span','apple-os',a.os));head.append(el('span','metal-badge',a.metal));
    if(load)head.append(load);
    const title=el('h3','chip');
    if(a.family){title.append(el('span','chip-family',a.family));if(a.tier)title.append(' ',el('span','chip-tier',a.tier));}
    else title.textContent=a.chip;
    panel.append(head,title);
    if(a.details.length)panel.append(el('small','runtime',a.details.join(' · ')));
    for(const row of [meterOf('Unified memory',a.memory,'unified'),meterOf('GPU memory',a.gpuMemory,'gpu')])if(row)panel.append(row);
    return panel;
  }
  function devicePanel(d,system={},load,apple){
    const raw=String(d.name||'Accelerator');
    if(String(d.type).toLowerCase()==='mps'||/^mps$/i.test(raw.trim()))return applePanel(apple,system,d,load);
    const prefix=raw.match(/^(cuda|xpu|hip|rocm):(\d+)\s+/i);
    const type=String(d.type||prefix?.[1]||'').toLowerCase();
    const allocator=raw.match(/\s+:\s+(\S+)\s*$/)?.[1];
    const model=raw.replace(/^(cuda|xpu|hip|rocm):\d+\s+/i,'').replace(/\s+:\s*\S*\s*$/,'').trim();
    const rocm=['hip','rocm'].includes(type)||(type==='cuda' && /rocm/i.test(system.torch||''));
    let vendor='',backend='';
    if(type!=='cpu'){
      if(type==='mps'||/^mps$/i.test(model)||/\bApple\b/i.test(model))vendor='Apple';
      else if(type==='xpu'||/\bIntel\b/i.test(model))vendor='Intel';
      else if(rocm||/\b(AMD|Radeon|Instinct)\b/i.test(model))vendor='AMD';
      else if(/\bNVIDIA\b/i.test(model))vendor='NVIDIA';
    }
    if(type==='mps')backend='Metal';
    else if(type==='xpu')backend='XPU';
    else if(rocm)backend='ROCm';
    const panel=el('section','accelerator'),head=el('div','accelerator-head');
    panel.dataset.vendor=vendor;
    if(vendor==='NVIDIA'){
      const logo=el('img','nvidia');logo.src='nvidia.svg';logo.alt='NVIDIA';head.append(logo);
    }
    else if(vendor)head.append(el('b','gpu-vendor',vendor));
    if(backend)head.append(el('span','backend-badge',backend));
    if(vendor==='NVIDIA'&&type==='cuda'){
      const badge=el('span','cuda-badge'),logo=el('img');
      logo.alt='CUDA';logo.src='cuda.jpg';logo.onerror=()=>logo.remove();
      badge.append(el('span','','CUDA'),logo);head.append(badge);
    }
    if(load)head.append(load);
    panel.append(head,el('h3','',vendor==='Apple'&&/^mps$/i.test(model)?'Apple GPU':model.replace(/^(NVIDIA|AMD|Intel)(?:\(R\))?\s+/i,'')||raw));
    const metadata=[prefix?'Device '+prefix[2]:Number.isInteger(d.index)?'Device '+d.index:null,allocator,system.torch?'Torch '+system.torch:null].filter(Boolean);
    if(metadata.length)panel.append(el('small','runtime',metadata.join(' · ')));
    for(const row of [memoryRow(vendor==='Apple'?'Unified memory':vendor==='AMD'||vendor==='Intel'?'GPU RAM':'VRAM',d.total,d.free),memoryRow('Host RAM',system.ram,system.ramFree)])if(row)panel.append(row);
    return panel;
  }
  function utilization(w){
    const reading=w.gpuLoad;
    return w.status!=='Offline' && Date.now()-reading?.at<=15000 ? reading.percent : null;
  }
  function busyGPU(w){return w.status==='Idle' && !w.active && utilization(w)>5;}
  function draw(){
    const workers=data?.workers||[],stale=data&&Date.now()-data.at>45000;
    document.querySelector('#summary').textContent=!data?'Waiting for capture':stale?'Last reading':workers.filter(w=>w.status==='Rendering'||busyGPU(w)).length+' rendering · '+workers.reduce((n,w)=>n+(w.queued||0),0)+' queued';
    // One card per saved connection: the collector reports a worker for each, from the start.
    const shown=Math.max(1,Math.min(cards.length,workers.length));
    if(focus!==null&&(shown<2||focus>=shown))focus=null;
    // Expanded, the worker lays out as a single connection does, at every size.
    wall.dataset.count=String(focus===null?shown:1);
    if(focus===null)delete wall.dataset.focus;else wall.dataset.focus='on';
    cards.forEach((c,i)=>{
      const focused=focus===i;
      c.item.hidden=i>=shown||(focus!==null&&!focused);
      c.item.classList.toggle('focused',focused);
      c.head.setAttribute('aria-expanded',String(focused));
      const w=workers[i]||{},j=w.active;
      const load=stale?null:utilization(w),busy=!stale && busyGPU(w);
      c.load.hidden=load==null;
      if(load!=null){
        c.load.style.setProperty('--load',load+'%');c.percent.textContent=Math.round(load)+'%';
        c.load.setAttribute('aria-valuenow',String(load));
      }
      const status=busy?'Rendering':w.status;
      c.name.textContent=w.name||'Worker '+(i+1);c.item.dataset.state=stale?'Stale':status||'Connecting';
      c.address.textContent=w.host||'';
      c.badge.textContent=stale?'Last reading':status||'Connecting';
      c.node.textContent=j?.node||(j?'Workflow running':busy?'Rendering':w.status==='Idle'?'Ready to render':w.status==='Offline'?'Server unreachable':'Awaiting queue');
      const p=j?.progress;c.step.textContent=p?'Node step '+p[0]+' of '+p[1]:j?j.steps+' workflow nodes':busy?'GPU activity outside the queue':'';
      c.track.firstChild.style.width=p?Math.min(100,100*p[0]/p[1])+'%':'0%';c.track.hidden=!j&&!busy;
      c.track.classList.toggle('indeterminate',busy);
      const roomy=M.roomy(layout),devices=w.devices||[],apple=w.apple?{...w.apple,at:0}:null,signature=JSON.stringify([devices,w.hardware,apple,roomy]);
      if(c.gpu.dataset.devices!==signature){
        c.gpu.dataset.devices=signature;
        c.gpu.replaceChildren(...devices.map((d,index)=>devicePanel(d,w.hardware,roomy&&index===0?c.load:null,w.apple)));
      }
      // Without the hardware bay, the GPU-load ring sits in the worker's heading.
      if((!devices.length||!roomy) && c.load.parentElement!==c.head)c.head.append(c.load);
      // Say where GPU load comes from, or why there is none and how to add it.
      c.load.title=w.gpuSource?'GPU load via '+w.gpuSource:'Worker GPU utilization (highest GPU load)';
      const unavailable=!stale&&w.status!=='Offline'&&load==null&&w.gpuHint;
      c.note.hidden=!unavailable;c.note.textContent=unavailable?'GPU load unavailable · '+w.gpuHint:'';
      c.queue.textContent='View queue';
      c.queue.dataset.count=w.queued??'—';
      c.queue.setAttribute('aria-label','View '+c.name.textContent+' queue, '+(w.queued??'unknown')+' pending');
      c.head.setAttribute('aria-label',focused?'Back to both workers from '+c.name.textContent:'Show '+c.name.textContent+' across the whole widget');
      if(shown<2){c.head.removeAttribute('role');c.head.tabIndex=-1;}else{c.head.setAttribute('role','button');c.head.tabIndex=0;}
      paintImage(c,i,w,stale);
      if(focused){const top=c.moreList.scrollTop;c.moreList.replaceChildren(...queueRows(w));c.moreList.scrollTop=top;}
    });
    if(open!==null){
      const w=workers[open]||{},top=jobs.scrollTop;
      detail.querySelector('h2').textContent=(w.name||'Worker')+' · Queue';
      jobs.replaceChildren(...queueRows(w));jobs.scrollTop=top;
    }
  }
  // A worker's running, queued and recent jobs, for the queue view and an expanded card.
  function queueRows(w){
    const entries=[];
    function line(label,id,info){const r=el('div','row');r.append(el('b','',label),el('code','',String(id).slice(0,8)),el('small','',info));entries.push(r);}
    if(w.active)line('Running',w.active.id,w.active.node||'Workflow');
    for(const [i,j] of (w.pending||[]).entries())line('Queued '+(i+1),j.id,j.steps+' nodes');
    if(w.queued>w.pending?.length)entries.push(el('small','',w.queued-w.pending.length+' more queued'));
    for(const j of w.recent||[])line('Recent',j.id,j.status);
    return entries.length?entries:[el('p','',w.error||'No jobs recorded')];
  }
  // Lay out for the section's size in reference px, as the Weather package does.
  const scale=()=>Number(getComputedStyle(root).getPropertyValue('--px-scale'))||1;
  function relayout(){
    const s=scale(),next=M.layoutFor(innerWidth/s,innerHeight/s);
    if(next===layout&&root.dataset.layout)return;
    layout=next;root.dataset.layout=next;root.classList.toggle('compact',!M.roomy(next));
    draw();
  }
  new ResizeObserver(relayout).observe(root);relayout();
  window.comfySnapshot=s=>{if(Array.isArray(s?.workers)){data=s;draw();}};
  // This placement's image settings, live; the gear opens the same editor as Pages & layouts.
  const gear=document.querySelector('#gear');
  if(host){
    gear.hidden=false;gear.onclick=()=>host.settings.open().catch(()=>{});
    host.subscribe(state=>{if(!state.settings)return;settings=M.imageSettings(state.settings);draw();});
  }
  function refresh(){
    if(document.hidden||loading)return;draw();loading=true;
    const script=document.createElement('script');const done=()=>{clearTimeout(timer);script.remove();loading=false;};
    const timer=setTimeout(done,3000);script.onload=script.onerror=done;script.src='snapshot.js?t='+Date.now();document.head.append(script);
  }
  window.addEventListener('blur',conceal);window.addEventListener('pagehide',conceal);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)conceal();else refresh();});
  refresh();setInterval(refresh,1500);
})();
