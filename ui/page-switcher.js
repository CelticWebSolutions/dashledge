// The full-screen page selector. A swipe up from the bottom middle of the display,
// a tap on the left edge, Alt+P or a package's `pagepicker` message all open it.
// Every page is a card with its number, name and a map of its layout, sized so the
// whole set fits on one screen when it can.
import {el} from './common.js';
import {regions} from './model.js';
import {pageWallpaper,wallpaperUrl} from './page-wallpaper.js';
import {widgetInfo} from './widget-catalog.js';

// Choose columns and rows for `count` cards in a width × height area. The winner gives
// each card the largest area at the target aspect ratio without dropping below the
// minimum size. When even the minimum doesn't fit, rows keep the minimum height and
// the grid scrolls.
export function fitGrid(count,width,height,{gap=12,aspect=2.2,minWidth=180,minHeight=96}={}){
  count=Math.max(1,count|0);
  let best=null;
  for(let columns=1;columns<=count;columns++){
    const rows=Math.ceil(count/columns);
    const w=(width-gap*(columns-1))/columns,h=(height-gap*(rows-1))/rows;
    if(w<minWidth||h<minHeight)continue;
    const card=Math.min(w,h*aspect),score=Math.round(card*card/aspect);
    const empty=columns*rows-count;
    if(!best||score>best.score||score===best.score&&empty<best.empty)best={columns,rows,score,empty};
  }
  if(best)return {columns:best.columns,rows:best.rows,scroll:false,rowHeight:null};
  const columns=Math.max(1,Math.min(count,Math.floor((width+gap)/(Math.max(minWidth,minHeight*aspect)+gap))));
  return {columns,rows:Math.ceil(count/columns),scroll:true,rowHeight:minHeight};
}

// An installed package without a stored icon is served by the widget host.
export function widgetIcon(config,kind){
  return widgetInfo(config,kind)?.icon||(config.plugins.some(p=>p.id===kind)?'/widget-icon/'+encodeURIComponent(kind):'');
}

// The icons of a page's widgets, once each in layout order, for the card's label row.
// A compact card hides the layout map, so these name what is on the page.
export function pageIcons(config,page,max=3){
  const icons=[];
  for(const kind of new Set(page.slots.map(s=>s.kind)))
    if(kind!=='empty'){const icon=widgetIcon(config,kind);if(icon&&!icons.includes(icon))icons.push(icon)}
  return {icons:icons.slice(0,max),more:Math.max(0,icons.length-max)};
}

function iconRow(config,page){
  const {icons,more}=pageIcons(config,page);
  if(!icons.length)return null;
  const row=el('span','page-card-icons');row.setAttribute('aria-hidden','true');
  for(const src of icons){const img=el('img');img.src=src;img.alt='';img.decoding='async';row.append(img)}
  if(more)row.append(el('span','page-card-more','+'+more));
  return row;
}

// A schematic of the page: each section at its place, with its widget's icon.
function layoutMap(config,page,vertical){
  const map=el('span','page-card-map');
  map.style.setProperty('--ratio',vertical?String(540/1920):String(1920/540));
  // The page's wallpaper behind its map, undimmed, so a page is easy to recognise.
  const wallpaper=pageWallpaper(page);
  if(wallpaper){map.classList.add('has-wallpaper');map.style.setProperty('--wallpaper','url("'+wallpaperUrl(wallpaper.image)+'")')}
  const boxes=regions(page);
  page.slots.forEach((slot,i)=>{
    const r=boxes[i];if(!r)return;
    const [x,y,w,h]=vertical?[r.y,r.x,r.h,r.w]:[r.x,r.y,r.w,r.h];
    const cell=el('i',slot.kind==='empty'?'empty':'');
    Object.assign(cell.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'});
    const icon=slot.kind!=='empty'&&widgetIcon(config,slot.kind);
    if(icon){const img=el('img');img.src=icon;img.alt='';img.decoding='async';cell.append(img)}
    map.append(cell);
  });
  return map;
}

function card(config,page,index,currentId,vertical,choose,fixes){
  const b=el('button','page-card'+(page.id===currentId?' selected':''));
  b.type='button';b.dataset.page=page.id;
  const needs=fixes?.(page)||0;
  b.setAttribute('aria-label','Page '+(index+1)+': '+page.name+(page.id===currentId?', current page':'')+(needs?', '+needs+(needs===1?' tile needs':' tiles need')+' a fix':''));
  if(page.id===currentId)b.setAttribute('aria-current','page');
  const thumb=el('span','page-card-thumb');thumb.append(layoutMap(config,page,vertical));
  const meta=el('span','page-card-meta');
  meta.append(el('span','page-card-number',String(index+1)));
  const icons=iconRow(config,page);if(icons)meta.append(icons);
  meta.append(el('span','page-card-name',page.name));
  if(needs)meta.append(el('span','page-needs',String(needs)));
  b.append(thumb,meta);
  b.onclick=()=>choose(page);
  return b;
}

// Fill `list` with one card per page and keep the grid fitted while it's shown.
// Returns a function that stops the fitting.
// `fixes(page)` counts the tiles on a page that need a fix; each card shows its count.
export function renderPageCards(list,{config,currentId,vertical,choose,fixes}){
  // A refresh while the selector is open keeps the scroll position and the focused card.
  const top=list.scrollTop,focused=list.contains(document.activeElement)?document.activeElement.dataset.page:null;
  list.replaceChildren(...config.pages.map((p,i)=>card(config,p,i,currentId,vertical,choose,fixes)));
  list.dataset.count=String(config.pages.length);
  function fit(){
    const em=parseFloat(getComputedStyle(list).fontSize)||16;
    const grid=fitGrid(config.pages.length,list.clientWidth,list.clientHeight,{
      gap:em*.6,aspect:vertical?1.3:2.2,minWidth:em*7.5,minHeight:em*4.2});
    list.style.gridTemplateColumns='repeat('+grid.columns+',minmax(0,1fr))';
    list.style.gridAutoRows=grid.scroll?grid.rowHeight+'px':'minmax(0,1fr)';
    list.style.gridTemplateRows=grid.scroll?'':'repeat('+grid.rows+',minmax(0,1fr))';
    list.classList.toggle('scrolls',grid.scroll);
    list.dataset.columns=String(grid.columns);
  }
  const observer=new ResizeObserver(fit);observer.observe(list);fit();
  list.scrollTop=top;
  if(focused)[...list.children].find(c=>c.dataset.page===focused)?.focus({preventScroll:true});
  return ()=>observer.disconnect();
}

// Arrow keys move between cards in the grid.
export function cardKeys(list){
  list.addEventListener('keydown',e=>{
    const cards=[...list.querySelectorAll('.page-card')],i=cards.indexOf(document.activeElement);
    if(i<0)return;
    const columns=Number(list.dataset.columns)||1;
    const step={ArrowRight:1,ArrowLeft:-1,ArrowDown:columns,ArrowUp:-columns,Home:-i,End:cards.length-1-i}[e.key];
    if(step===undefined)return;
    e.preventDefault();
    cards[Math.max(0,Math.min(cards.length-1,i+step))].focus();
  });
}
