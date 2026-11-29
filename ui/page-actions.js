import {makePage, slot, titles} from './model.js';
import {defaultSource,catalogGroups,widgetInfo} from './widget-catalog.js';
import {button, el} from './common.js';
import {openTouchKeyboard} from './search-keyboard.js';
import {ATTENTION} from './widget-state.js';

export function appendPage(config){
  const names=new Set(config.pages.map(page=>page.name));
  let n=config.pages.length+1;
  while(names.has('Page '+n))n++;
  const page=makePage('Page '+n,'One');
  config.pages.push(page);
  return page;
}

export function assignWidget(config,kind,previous){
  const instance=slot(kind);
  if(previous)instance.id=previous.id;
  instance.source=defaultSource(config,kind);
  // A widget's own defaults for new placements (setting-defaults.js).
  const defaults=config.settingDefaults?.[kind];
  if(defaults)instance.packageSettings=structuredClone(defaults);
  return instance;
}

// The tiles on a page that can’t show anything until they’re fixed: a package the
// Marketplace pulled, or a widget that needs a connection and has none chosen.
// `bundledNeedsSource(slot)` answers for bundled widgets, whose sources come from their
// manifests.
export function tilesNeedingFix(config,page,bundledNeedsSource=()=>false){
  return page.slots.filter(slot=>{
    if(slot.kind==='empty')return false;
    const entry=config.plugins.find(p=>p.id===slot.kind);
    if(!entry)return bundledNeedsSource(slot);
    if(entry.disabled)return true;
    if(entry.apiVersion===2)return !!entry.sources?.min&&!config.sources.some(s=>s.kind===slot.kind&&s.id===slot.source);
    return entry.feed==='json'&&!config.sources.some(s=>s.id===slot.source);
  });
}
export const slotsNeedingFix=(config,page,bundledNeedsSource)=>tilesNeedingFix(config,page,bundledNeedsSource).length;

// Choose a widget for a section: icons, the catalog's categories, a search, and a note on
// any widget that needs attention first. `stateOf(kind)` gives a widget's state
// (widget-state.js). On the Edge, search opens the shared touch keyboard.
export function pickWidget(config, choose, {touch=false, stateOf=null, title='Add widget'}={}){
  const dlg=el('dialog','widget-picker'+(touch?' touch':''));
  dlg.setAttribute('aria-label',title);
  const pick=kind=>{dlg.close();choose(kind)};
  const name=kind=>widgetInfo(config,kind)?.title||titles[kind]||kind;
  const matches=query=>{
    const q=query.trim().toLowerCase();
    return catalogGroups(config).map(([group,kinds])=>[group,kinds.filter(k=>!q||name(k).toLowerCase().includes(q)||k.toLowerCase().includes(q))]).filter(([,kinds])=>kinds.length);
  };
  const tile=(kind,onPick=()=>pick(kind))=>{
    const b=button('',onPick,'picker-widget'),image=el('img'),state=stateOf?.(kind);
    image.src=widgetInfo(config,kind)?.icon||'';image.alt='';image.onerror=()=>image.style.visibility='hidden';
    b.append(image,el('span','picker-name',name(kind)));
    if(state&&ATTENTION.has(state.key))b.append(el('span','picker-state '+state.tone,state.label));
    b.setAttribute('aria-label',name(kind)+(state&&ATTENTION.has(state.key)?', '+state.label:''));
    return b;
  };
  const body=el('div','picker-body');
  const draw=(query='',into=body,onPick)=>{
    into.replaceChildren();
    for(const [group,kinds] of matches(query)){
      const grid=el('div','picker-grid');grid.append(...kinds.map(k=>tile(k,onPick&&(()=>onPick(k)))));
      into.append(el('h3','picker-group',group),grid);
    }
    if(!into.childElementCount)into.append(el('p','sub','No matching widgets'));
  };
  let search;
  if(touch){
    search=button('Search widgets',()=>{
      const sheet=openTouchKeyboard({title:'Find a widget',brand:'Dashledge',icon:'dashledge-icon.png',placeholder:'Widget name',actionLabel:'Done',onSubmit:()=>sheet.dialog.close()});
      const results=()=>draw(sheet.input.value,sheet.content,kind=>{sheet.dialog.close();pick(kind)});
      sheet.input.addEventListener('input',results);results();
    },'picker-search');
  }else{
    search=el('input','picker-search');search.type='search';search.placeholder='Find a widget';
    search.setAttribute('aria-label','Find a widget');search.oninput=()=>draw(search.value);
  }
  const head=el('div','picker-head');
  head.append(el('h2','',title),search,button('Cancel',()=>dlg.close()));
  dlg.append(head,body);draw();
  dlg.onclose=()=>dlg.remove();
  document.body.append(dlg);dlg.showModal();
  if(!touch)search.focus();
}
