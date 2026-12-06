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
  grip.addEventListener('pointerdown',e=>{if(e.button===0){e.preventDefault();invoke('desktop_window_drag').catch(()=>{})}});
  let timer=0;
  const wake=()=>{grip.classList.add('awake');clearTimeout(timer);timer=setTimeout(()=>grip.classList.remove('awake'),2000)};
  // The dashboard is this page's own; widget frames inside it are sandboxed and say
  // nothing, so the grip also wakes as the pointer crosses into one.
  const watch=()=>{try{frame.contentDocument?.addEventListener('pointermove',wake,{passive:true});frame.contentDocument?.addEventListener('pointerover',wake,{passive:true})}catch{}};
  frame.addEventListener('load',watch);watch();
  document.addEventListener('pointermove',wake,{passive:true});
  offGrip=()=>clearTimeout(timer);
}
window.addEventListener('pagehide',()=>{stop();offGeneral();offGrip()},{once:true});
