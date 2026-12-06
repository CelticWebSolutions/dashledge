process.umask(0o077);
import {mkdirSync,writeFileSync,renameSync,unlinkSync,existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
const run=promisify(execFile);
import { context } from '../../_shared/context.mjs';
import { decodeFrame } from './frames.mjs';
const root = context.directory;
import { remote, remoteSampler, localSampler, isThisComputer, validTarget } from '../../_shared/gpu-sampler.mjs';
const sshDir=join(context.directory,'ssh');
const sampleRemote=remoteSampler(remote(sshDir));
const sampleLocal=localSampler();
const configs = context.sources.map(s => ({ name: s.name, url: s.address, key: s.key, gpuGuest:s.gpuGuests?.worker, gpuSsh:s.gpuGuests?.ssh }));
const thumbs=join(root,'previews');mkdirSync(thumbs,{recursive:true,mode:0o700});
// Live sampler frames from an earlier run belong to no job now.
for(const f of readdirSync(thumbs))if(/^live-[01]-[a-f0-9]{16}\.(jpg|png)(\.\d+\.tmp(\.jpg)?)?$/.test(f))try{unlinkSync(join(thumbs,f))}catch{}
const states=configs.map(({name,url})=>({name,host:new URL(url).host,status:'Connecting',active:null,pending:[],recent:[]}));
let timer;
function publish(){
  if(timer)return;
  timer=setTimeout(()=>{
    timer=null;
    const file=join(root,'snapshot.js'),tmp=file+'.'+process.pid+'.tmp';
    writeFileSync(tmp,'window.comfySnapshot?.('+JSON.stringify({at:Date.now(),workers:states})+');',{mode:0o600});
    renameSync(tmp,file);
  },200);
}
function job(tuple){
  const graph=tuple[2]||{};
  return {id:String(tuple[1]),steps:Object.keys(graph).length,nodes:Object.fromEntries(Object.entries(graph).map(([id,n])=>[id,String(n?.class_type||'Node')]))};
}
async function request(url,key){const r=await fetch(url,{headers:key ? {Authorization:'Bearer '+key} : {},redirect:'error',signal:AbortSignal.timeout(4000)});if(!r.ok)throw Error('HTTP '+r.status);return r.json();}
async function worker(config,index){
  const state=states[index],base=new URL(config.url);if(!['http:','https:'].includes(base.protocol))throw Error('Invalid worker URL');
  base.pathname=base.pathname.replace(/\/*$/,'/');
  let ws,nodes={},nextStats=0,nextHistory=0,lastJob,failures=0,nextImage=0;
  let streamAt = 0;
  // Live sampler previews: only the newest frame is held, and one is written at most every second.
  let liveFrame=null,liveTimer=null,liveWriting=false,liveAt=0;
  const liveFiles=[];
  function clearLive(){
    liveFrame=null;clearTimeout(liveTimer);liveTimer=null;delete state.live;
    for(const f of liveFiles.splice(0))try{unlinkSync(join(thumbs,f))}catch{}
  }
  function scheduleLive(){
    if(liveTimer||liveWriting)return;
    liveTimer=setTimeout(()=>{liveTimer=null;writeLive();},Math.max(0,liveAt+1000-Date.now()));
  }
  async function writeLive(){
    const frame=liveFrame,job=state.active?.id;liveFrame=null;
    if(!frame||!job)return;
    liveWriting=true;liveAt=Date.now();
    const filename='live-'+index+'-'+randomBytes(8).toString('hex')+'.jpg',dest=join(thumbs,filename);
    const tmp=dest+'.'+process.pid+'.tmp',out=tmp+'.jpg';
    try{
      writeFileSync(tmp,frame.bytes,{mode:0o600});
      // The server's JPEG previews are already at most --preview-size (512 px); PNG ones are converted.
      if(frame.type==='png')await run('/usr/bin/sips',['-s','format','jpeg',tmp,'--out',out],{timeout:5000});
      renameSync(frame.type==='png'?out:tmp,dest);
      if(state.active?.id!==job){unlinkSync(dest);return;}
      liveFiles.push(filename);
      // Keep the frame the view may still be loading; drop older ones.
      while(liveFiles.length>2)try{unlinkSync(join(thumbs,liveFiles.shift()))}catch{}
      state.live={file:filename,id:job,at:Date.now()};publish();
    }catch{/* A bad frame is skipped; the next one replaces it. */}
    finally{
      for(const f of [tmp,out])if(existsSync(f))try{unlinkSync(f)}catch{}
      liveWriting=false;if(liveFrame)scheduleLive();
    }
  }
  function recordGPU(values){
    const loads=values.filter(v=>Number.isFinite(v) && v>=0 && v<=100);
    if(!loads.length)return false;
    state.gpuLoad={percent:Math.max(...loads),at:Date.now()};
    publish();return true;
  }
  // What the Dashledge observer's /dashledge/device says about an Apple silicon worker, kept to the
  // fields and sizes the view shows. Anything else from the server is dropped.
  function appleReport(r){
    const text=(v,n)=>typeof v==='string'?v.slice(0,n):undefined,count=v=>Number.isInteger(v)&&v>0&&v<10000?v:undefined;
    const size=v=>Number.isFinite(v)&&v>=0?v:undefined,pct=v=>Number.isFinite(v)&&v>=0&&v<=100?v:undefined;
    const gpu=r.gpu&&typeof r.gpu==='object'?{load:pct(r.gpu.load),memory:size(r.gpu.memory)}:undefined;
    return {chip:text(r.chip,60),gpuCores:count(r.gpuCores),metal:text(r.metal,20),os:text(r.os,20),model:text(r.model,20),
      memory:size(r.memory),memoryUsed:size(r.memoryUsed),gpu,
      cpu:Array.isArray(r.cpu)?r.cpu.slice(0,3).map(c=>({name:text(c?.name,24),cores:count(c?.cores)})):undefined};
  }
  // GPU load, in order: Crystools' stream (handled in socket()), the observer's device route on a
  // Mac, this computer, SSH to the worker (tool detected per host), then a Proxmox guest mapping. Each
  // source is used only while the one before it is silent.
  function pollTelemetry(){
    const ssh=config.gpuSsh?.target?config.gpuSsh:null;
    const guest=config.gpuGuest;
    const guestTarget=typeof guest==='string'?guest:guest?.target;
    const local=isThisComputer(base.hostname);
    const sampler=local||validTarget(ssh?.target)||(validTarget(guestTarget)&&guestTarget.split('@').pop().toLowerCase()===base.hostname.toLowerCase());
    let observerAt=0,observerAnswered=false;
    const apple=()=>state.devices?.some(d=>String(d.type).toLowerCase()==='mps');
    // The observer's route answers on a Mac running the Dashledge observer node; ask again after a
    // while when it doesn't, since ComfyUI may restart with it.
    async function observe(){
      try{
        const r=await request(new URL('dashledge/device',base),config.key);
        if(r?.platform!=='macOS'){observerAt=Date.now()+300000;return false;}
        state.apple=appleReport(r);observerAnswered=true;
        const load=state.apple.gpu?.load;
        if(Date.now()-streamAt>15000&&load!=null&&state.status!=='Offline'&&recordGPU([load])){state.gpuSource='Dashledge observer · ioreg';delete state.gpuHint;}
        else publish();
        return true;
      }catch(e){
        observerAt=Date.now()+(/HTTP 404/.test(e.message)?60000:30000);
        if(observerAnswered){delete state.apple;observerAnswered=false;publish();}
        return false;
      }
    }
    (async()=>{
      if(sampler)try{mkdirSync(sshDir,{recursive:true,mode:0o700})}catch{}
      while(true){
        if(state.status!=='Offline'){
          const observed=apple()&&Date.now()>=observerAt?await observe():false;
          if(!observed&&Date.now()-streamAt>15000){
            let reading=null;
            if(sampler){
              try{
                if(local)reading={...await sampleLocal(),source:process.platform==='darwin'?'This Mac':'This computer'};
                else if(validTarget(ssh?.target))reading={...await sampleRemote(ssh.target,ssh.identityFile),source:'SSH'};
                else reading={...await sampleRemote(guestTarget,guest?.identityFile),source:'Proxmox guest'};
              }catch{/* Optional telemetry expires independently of the queue. */}
            }
            if(reading&&Date.now()-streamAt>15000&&state.status!=='Offline'&&recordGPU(reading.devices.map(d=>d.load))){
              state.gpuSource=reading.source+' · '+reading.tool;delete state.gpuHint;
              // ioreg on a Mac names the chip, which ComfyUI calls only "mps".
              const d=reading.devices[0];
              if(!observerAnswered&&d?.chip)state.apple=appleReport({chip:d.chip,gpuCores:d.cores});
            }else if(!reading&&!state.gpuSource){
              state.gpuHint=!sampler?(apple()?'Install the Dashledge observer node or add SSH access':'Install Crystools or add SSH access'):'GPU telemetry unreachable · check SSH access';
            }
          }
        }
        await delay(5000);
      }
    })();
  }
  pollTelemetry();
  function socket(){
    if(ws)return;
    const u=new URL('ws',base);u.protocol=base.protocol==='https:'?'wss:':'ws:';
    const socket=new WebSocket(u, {headers:config.key ? {Authorization:'Bearer '+config.key} : {}});ws=socket;
    socket.binaryType='arraybuffer';
    // Ask to observe: with the Dashledge observer node installed, ComfyUI shares every job's progress
    // and previews, including jobs queued from its web page. Without it the flag is ignored.
    socket.onopen=()=>{try{socket.send(JSON.stringify({type:'feature_flags',data:{observer:true,supports_preview_metadata:true}}));}catch{}};
    socket.onclose=()=>{if(ws===socket)ws=null;};
    socket.onerror=()=>socket.close();
    socket.onmessage=e=>{
      if(typeof e.data!=='string'){
        // A sampler preview. ComfyUI sends them only with --preview-method (or a job's
        // preview_method), and only to the client that queued the job unless it gave no client_id.
        if(!state.active)return;
        const frame=decodeFrame(e.data);
        if(!frame||(frame.promptId&&frame.promptId!==state.active.id))return;
        liveFrame=frame;scheduleLive();return;
      }
      let msg;try{msg=JSON.parse(e.data);}catch{return;}
      const d=msg.data;
      if(msg.type==='crystools.monitor' && Array.isArray(d?.gpus)){
        if(state.status!=='Offline' && recordGPU(d.gpus.map(g=>g?.gpu_utilization))){streamAt=Date.now();state.gpuSource='Crystools';delete state.gpuHint;}
        return;
      }
      if(!d||!state.active||state.active.id!==String(d.prompt_id))return;
      if(msg.type==='executing' && d.node!=null){
        state.active.node=nodes[d.node]||'Node '+d.node;state.active.progress=null;publish();
      }else if(msg.type==='progress'&&Number.isFinite(d.value)&&d.max>0){
        if(d.node!=null)state.active.node=nodes[d.node]||'Node '+d.node;
        state.active.progress=[d.value,d.max];publish();
      }
    };
  }
  async function updateHistory(now){
    const history=await request(new URL('history?max_items=8',base),config.key);
    const items=Object.entries(history).sort((a,b)=>(b[1].prompt?.[0]||0)-(a[1].prompt?.[0]||0));
    state.recent=items.slice(0,5).map(([id,h])=>({id,status:h.status?.status_str||'Recorded'}));
    let image,id;
    for(const [key,h] of items){
      image=Object.values(h.outputs||{}).flatMap(o=>Array.isArray(o.images)?o.images:[]).find(i=>i.type==='output'&&i.filename);
      if(image){id=key;break;}
    }
    if(!image){delete state.preview;return;}
    const token=createHash('sha256').update(JSON.stringify([base.host,id,image.filename,image.subfolder])).digest('hex').slice(0,20);
    const filename=index+'-'+token+'.jpg',dest=join(thumbs,filename);
    if(state.preview!==filename)delete state.preview;
    if(!existsSync(dest)){
      if(now<nextImage)return;
      nextImage=now+15000;
      const url=new URL('view',base);url.search=new URLSearchParams({filename:image.filename,subfolder:image.subfolder||'',type:'output',preview:'jpeg;75'});
      const response=await fetch(url,{headers:config.key ? {Authorization:'Bearer '+config.key} : {},redirect:'error',signal:AbortSignal.timeout(8000)});
      if(!response.ok||Number(response.headers.get('content-length'))>16000000){await response.body?.cancel();return;}
      const chunks=[];let size=0;
      for await(const chunk of response.body){size+=chunk.length;if(size>16000000)return;chunks.push(chunk);}
      const tmp=dest+'.'+process.pid+'.tmp',out=tmp+'.jpg';
      try{
        writeFileSync(tmp,Buffer.concat(chunks),{mode:0o600});
        await run('/usr/bin/sips',['-Z','480','-s','format','jpeg',tmp,'--out',out],{timeout:5000});
        renameSync(out,dest);
      }finally{for(const f of [tmp,out])if(existsSync(f))unlinkSync(f);}
    }
    state.preview=filename;
    for(const f of readdirSync(thumbs))if(f.startsWith(index+'-')&&f!==filename&&/^[01]-[a-f0-9]{20}\.jpg$/.test(f))unlinkSync(join(thumbs,f));
  }
  while(true){
    const now=Date.now();
    try{
      const q=await request(new URL('queue',base),config.key);
      if(!Array.isArray(q.queue_running)||!Array.isArray(q.queue_pending))throw Error('Invalid queue');
      const j=q.queue_running.length?job(q.queue_running[0]):null;
      if(j?.id!==lastJob){clearLive();nextHistory=0;nodes=j?.nodes||{};state.active=j?{id:j.id,steps:j.steps}:null;lastJob=j?.id;}
      state.pending=q.queue_pending.slice(0,20).map(t=>({id:String(t[1]),steps:Object.keys(t[2]||{}).length}));
      state.queued=q.queue_pending.length;state.at=Date.now();state.status=j?'Rendering':'Idle';failures=0;publish();socket();
      await Promise.all([
        now<nextStats?null:(async()=>{nextStats=now+30000;try{
          const stats=await request(new URL('system_stats',base),config.key);const system=stats.system||{};
          state.hardware={ram:system.ram_total,ramFree:system.ram_free,torch:system.pytorch_version};
          state.devices=(stats.devices||[]).map(d=>({name:d.name,type:d.type,index:d.index,total:d.vram_total,free:d.vram_free}));
        }catch{delete state.devices;delete state.hardware;}})(),
        now<nextHistory?null:(async()=>{nextHistory=now+30000;try{await updateHistory(now);}catch{/* Queue remains usable if history or an image is unavailable. */}})()
      ]);
    }catch(e){
      delete state.gpuLoad;streamAt=0;state.status='Offline';state.error=e.message==='fetch failed'?'Unreachable':e.message;
      clearLive();state.active=null;lastJob=undefined;state.pending=[];delete state.queued;delete state.devices;delete state.hardware;delete state.apple;delete state.preview;nextStats=nextHistory=0;ws?.close();failures++;
    }
    if(state.status!=='Offline')delete state.error;publish();
    await delay(failures?Math.min(30000,5000*failures):state.active?3000:8000);
  }
}
publish();await Promise.all(configs.map(worker));
