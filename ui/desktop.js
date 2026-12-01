// A page or section pinned to the Mac desktop (desktop-host.js). The dashboard inside
// says which canvas to fit through data-canvas; the window's size is the user's.
import {fitDashboard,loadGeneral} from './general.js';
const screen=document.querySelector('.preview-screen');
const frame=screen.firstElementChild;
frame.src='index.html'+location.search;
const stop=fitDashboard(screen,frame,true);
loadGeneral().catch(()=>{});
window.addEventListener('pagehide',stop,{once:true});
