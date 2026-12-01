import {makePage, slot, titles} from './model.js';
import {defaultSource,catalogGroups,widgetInfo} from './widget-catalog.js';
import {openWidgetPicker} from './widget-picker.js';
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
  const name=kind=>widgetInfo(config,kind)?.title||titles[kind]||kind;
  const note=kind=>{const state=stateOf?.(kind);return state&&ATTENTION.has(state.key)?{label:state.label,tone:state.tone}:null};
  return openWidgetPicker({title,touch,onPick:choose,
    groups:()=>catalogGroups(config).map(([group,kinds])=>({title:group,
      items:kinds.map(kind=>({key:kind,name:name(kind),icon:widgetInfo(config,kind)?.icon||'',match:kind,state:note(kind)}))}))});
}
