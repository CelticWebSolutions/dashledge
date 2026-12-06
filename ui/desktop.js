// A page or section pinned to the desktop (desktop-host.js). The dashboard inside
// says which canvas to fit through data-canvas; the window's size is the user's.
import {fitDashboard,loadGeneral,general,onGeneral,dimensions} from './general.js';
import {invoke} from './common.js';
import {onMac} from './platform.js';
const screen=document.querySelector('.preview-screen');
const frame=screen.firstElementChild;
frame.src='index.html'+location.search;
const stop=fitDashboard(screen,frame,true);
loadGeneral().catch(()=>{});
// Keep the window at the canvas's shape, so resizing it scales the widget with no bars.
// Only once the dashboard has drawn what this window shows (it says so with
// `dashboardfit`): before that a pinned section has no canvas yet, and the Edge's own
// shape would squash the window, and could leave it squashed.
let locked='',drawn=false;
function lockShape(){
  if(!drawn)return;
  const canvas=frame.dataset.canvas?.split('x').map(Number);
  const [w,h]=canvas?.length===2&&canvas.every(v=>v>0)?canvas:dimensions(general().vertical);
  if(locked===w+'x'+h)return;
  locked=w+'x'+h;
  invoke('desktop_window_aspect',{w,h}).catch(()=>{locked=''});
}
frame.addEventListener('dashboardfit',()=>{drawn=true;lockShape()});
const offGeneral=onGeneral(lockShape);
// Off the Mac: a grip at the top that moves the window (the Mac moves it with ⌥-drag).
// It sits in this page, above the dashboard, so a widget's sandboxed frame can't hide it.
// It shows while the pointer moves over the window, then fades.
let offGrip=()=>{};
if(!onMac){
  const grip=document.createElement('div');
  grip.className='pin-grip';grip.title='Drag to move';
  grip.setAttribute('role','button');grip.setAttribute('aria-label','Move this widget');
  document.body.append(grip);
  // A Wayland layer surface can't use the system's move or resize loops, so there this
  // page moves the window by its margins and resizes it from a corner of its own.
  let own=false;
  const corner=document.createElement('div');
  corner.className='pin-corner';corner.title='Drag to resize';
  corner.setAttribute('role','button');corner.setAttribute('aria-label','Resize this widget');
  invoke('desktop_window_abilities').then(a=>{own=!!a?.ownMoves;if(own)document.body.append(corner)}).catch(()=>{});
  // While a button is held the pointer stays this window's. A move is sent as how far
  // the pointer is from where it took hold, which is only true once the last move has
  // reached the screen: so one at a time, two frames apart, with the newest position.
  const frames=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  const follow=(el,start,step)=>el.addEventListener('pointerdown',e=>{
    if(e.button!==0)return;
    e.preventDefault();
    if(!own){if(el===grip)invoke('desktop_window_drag').catch(()=>{});return}
    el.setPointerCapture(e.pointerId);
    const from=start(e);let busy=false,latest=null,sent=null;
    const pump=()=>{
      if(busy||!latest)return;
      const ev=latest;latest=null;busy=true;sent=ev;
      invoke(...step(from,ev,false,false)).catch(()=>{}).then(frames).finally(()=>{busy=false;pump()});
    };
    const move=ev=>{latest=ev;pump()};
    const up=ev=>{
      el.removeEventListener('pointermove',move);el.removeEventListener('pointerup',up);el.removeEventListener('pointercancel',up);
      latest=null;
      // A move still landing makes this one's distance stale; then it only saves. So does
      // a release where the last move was: the system sends no new position when the
      // window moves under a still pointer, so the release repeats that move's position,
      // measured before it, and would count it twice.
      const repeat=sent&&ev.clientX===sent.clientX&&ev.clientY===sent.clientY;
      invoke(...step(from,ev,true,busy||repeat)).catch(()=>{});
    };
    el.addEventListener('pointermove',move);el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);
  });
  follow(grip,e=>({x:e.clientX,y:e.clientY}),(from,e,done,stale)=>['desktop_window_nudge',
    stale?{dx:0,dy:0,done}:{dx:e.clientX-from.x,dy:e.clientY-from.y,done}]);
  // The corner's distance is from the window's own top-left, which a resize doesn't move.
  follow(corner,e=>({dx:innerWidth-e.clientX,dy:innerHeight-e.clientY}),(from,e,done)=>['desktop_window_resize',
    {w:Math.max(120,Math.round(e.clientX+from.dx)),h:Math.max(120,Math.round(e.clientY+from.dy)),done}]);
  let timer=0;
  const wake=()=>{grip.classList.add('awake');corner.classList.add('awake');clearTimeout(timer);timer=setTimeout(()=>{grip.classList.remove('awake');corner.classList.remove('awake')},2000)};
  // The dashboard is this page's own; widget frames inside it are sandboxed and say
  // nothing, so the grip also wakes as the pointer crosses into one.
  const watch=()=>{try{frame.contentDocument?.addEventListener('pointermove',wake,{passive:true});frame.contentDocument?.addEventListener('pointerover',wake,{passive:true})}catch{}};
  frame.addEventListener('load',watch);watch();
  document.addEventListener('pointermove',wake,{passive:true});
  offGrip=()=>clearTimeout(timer);
}
window.addEventListener('pagehide',()=>{stop();offGeneral();offGrip()},{once:true});
