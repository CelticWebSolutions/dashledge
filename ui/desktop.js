// A page or section pinned to the Mac desktop (desktop-host.js). The dashboard inside
// says which canvas to fit through data-canvas; the window's size is the user's.
import {fitDashboard,loadGeneral,general,onGeneral,dimensions} from './general.js';
import {invoke} from './common.js';
const screen=document.querySelector('.preview-screen');
const frame=screen.firstElementChild;
frame.src='index.html'+location.search;
const stop=fitDashboard(screen,frame,true);
loadGeneral().catch(()=>{});
// Keep the window at the canvas's shape, so resizing it scales the widget with no bars.
let locked='';
function lockShape(){
  const canvas=frame.dataset.canvas?.split('x').map(Number);
  const [w,h]=canvas?.length===2&&canvas.every(v=>v>0)?canvas:dimensions(general().vertical);
  if(locked===w+'x'+h)return;
  locked=w+'x'+h;
  invoke('desktop_window_aspect',{w,h}).catch(()=>{locked=''});
}
frame.addEventListener('dashboardfit',lockShape);
frame.addEventListener('load',lockShape);
const offGeneral=onGeneral(lockShape);
window.addEventListener('pagehide',()=>{stop();offGeneral()},{once:true});
