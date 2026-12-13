'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../assets/winter-theme/theme.js'), 'utf8');
function setup({saved = null, legacy = null, storageFails = false, canvasAvailable = true, automatic = false, now = '2026-11-22T12:00:00Z'} = {}) {
  const documentEvents = {}, windowEvents = {}, mediaEvents = {}, classes = new Set(), frames = new Map();
  const stored = new Map([['xLauncherSeasonalTheme',saved],['xLauncherWinterTheme',legacy],['xLauncherAutomaticSeason',String(automatic)]]);
  let observer, nextFrame = 0, paints = 0, largestLeaf = 0, currentTime = Date.parse(now), timerId = 0;
  const timers = new Map();
  function element() {
    const attrs = new Map(), events = {};
    return {dataset:{},children:[],hidden:false,events,
      setAttribute:(k,v)=>attrs.set(k,v),getAttribute:k=>attrs.get(k)??null,
      addEventListener:(k,fn)=>{events[k]=fn;},appendChild(child){this.children.push(child);},
      contains(node){return this===node||this.children.includes(node);},focus(){document.activeElement=this;},
      click(){events.click?.();}};
  }
  const context = {setTransform(){},clearRect(){},beginPath(){},moveTo(){},arc(){},fill(){paints++;},
    save(){},restore(){},translate(){},rotate(){},ellipse(x,y,r){largestLeaf=Math.max(largestLeaf,r);},lineTo(){},stroke(){}};
  const canvas={getContext:()=>canvasAvailable?context:null}, launch=element(), toggle=element(), picker=element(), options=element();
  options.hidden=false;
  const root={dataset:{},classList:{contains:v=>classes.has(v),toggle(v,force=!classes.has(v)){if(force)classes.add(v);else classes.delete(v);return force;}}};
  const document={documentElement:root,hidden:false,hasFocus:()=>true,activeElement:toggle,
    createElement:element,getElementById:id=>({'theme-picker':picker,'seasonal-auto-toggle':toggle,'theme-options':options,'winter-snow':canvas,'launch-btn':launch})[id],
    addEventListener:(k,fn)=>{documentEvents[k]=fn;},removeEventListener:k=>delete documentEvents[k]};
  const media={matches:false,addEventListener:(k,fn)=>{mediaEvents[k]=fn;},removeEventListener(){}};
  const window={setTimeout:(fn,delay)=>{timers.set(++timerId,{fn,delay});return timerId;},innerWidth:3840,innerHeight:2160,matchMedia:()=>media,
    requestAnimationFrame:fn=>{frames.set(++nextFrame,fn);return nextFrame;},cancelAnimationFrame:id=>frames.delete(id),
    addEventListener:(k,fn)=>{windowEvents[k]=fn;},removeEventListener:k=>delete windowEvents[k]};
  vm.runInNewContext(source,{document,window,clearTimeout:id=>timers.delete(id),Date:class extends Date {
    constructor(...args){super(...(args.length?args:[currentTime]));}static now(){return currentTime;}
  },navigator:{hardwareConcurrency:8},localStorage:{
    getItem(k){if(storageFails)throw Error('unavailable');return stored.get(k)??null;},
    setItem(k,v){if(storageFails)throw Error('unavailable');stored.set(k,v);}},
    MutationObserver:class{constructor(fn){observer=fn;}observe(){}disconnect(){}}});
  const restored=root.dataset.launcherTheme;
  documentEvents.DOMContentLoaded();
  return {root,classes,stored,frames,canvas,launch,toggle,picker,options,document,documentEvents,windowEvents,media,mediaEvents,restored,timers,setDate:value=>{currentTime=Date.parse(value);},
    select:id=>options.children.find(b=>b.dataset.theme===id).click(),sync:()=>observer(),paints:()=>paints,largestLeaf:()=>largestLeaf,
    tick(time){const [id,fn]=frames.entries().next().value;frames.delete(id);fn(time);}};
}
test('all six themes persist, restore before paint, and Original restores the baseline',()=>{
  const state=setup();assert.equal(state.restored,'normal');assert.equal(state.frames.size,0);
  for(const id of ['summer','autumn','spring','winter','christmas','normal']){
    state.select(id);assert.equal(state.root.dataset.launcherTheme,id);
    assert.equal(state.stored.get('xLauncherSeasonalTheme'),id);
    assert.equal(state.classes.has('seasonal-theme'),id!=='normal');
    assert.equal(state.options.children.filter(b=>b.getAttribute('aria-pressed')==='true').length,1);
    assert.equal(setup({saved:id}).restored,id);
  }
  assert.equal(state.frames.size,0);assert.equal(setup({saved:'bad'}).restored,'normal');
});
test('old winter preference migrates without overriding an explicit new choice',()=>{
  assert.equal(setup({legacy:'true'}).restored,'winter');
  assert.equal(setup({saved:'normal',legacy:'true'}).restored,'normal');
});
test('settings theme choices are always visible and support keyboard navigation',()=>{
  const state=setup();assert.equal(state.options.hidden,false);
  state.options.children[0].focus();
  state.picker.events.keydown({key:'ArrowRight',preventDefault(){}});
  assert.equal(state.document.activeElement,state.options.children[1]);
  state.picker.events.keydown({key:'End',preventDefault(){}});
  assert.equal(state.document.activeElement,state.options.children[5]);
});
test('automatic defaults off and maps all twelve months to the correct season',()=>{
  const defaults=setup();assert.equal(defaults.toggle.checked,false);assert.equal(defaults.timers.size,0);
  const expected=['winter','winter','spring','spring','spring','summer','summer','summer','autumn','autumn','autumn','christmas'];
  for(let month=1;month<=12;month++){
    const s=setup({automatic:true,now:`2026-${String(month).padStart(2,'0')}-15T12:00:00Z`});
    assert.equal(s.restored,expected[month-1]);assert.equal(s.toggle.checked,true);assert.equal(s.timers.size,1);
  }
});
test('automatic updates at the Zurich month boundary and restores the saved manual choice when disabled',()=>{
  const s=setup({saved:'summer',now:'2026-11-30T22:30:00Z'});
  s.toggle.checked=true;s.toggle.events.change();assert.equal(s.root.dataset.launcherTheme,'autumn');
  assert.equal(s.stored.get('xLauncherAutomaticSeason'),'true');
  s.setDate('2026-11-30T23:00:00Z');[...s.timers.values()][0].fn();
  assert.equal(s.root.dataset.launcherTheme,'christmas');
  s.setDate('2026-12-31T23:00:00Z');s.windowEvents.focus();assert.equal(s.root.dataset.launcherTheme,'winter');
  s.toggle.checked=false;s.toggle.events.change();assert.equal(s.root.dataset.launcherTheme,'summer');assert.equal(s.timers.size,0);
  assert.equal(s.stored.get('xLauncherSeasonalTheme'),'summer');
});
test('manual selection turns automatic off even when the selected theme already matches',()=>{
  const s=setup({automatic:true,now:'2026-12-15T12:00:00Z'});s.select('christmas');
  assert.equal(s.toggle.checked,false);assert.equal(s.stored.get('xLauncherAutomaticSeason'),'false');assert.equal(s.timers.size,0);
});
test('all animated themes pause during Minecraft, blur, reduced motion and low performance',()=>{
  for(const saved of ['summer','autumn','spring','winter','christmas']){
    const s=setup({saved});assert.equal(s.frames.size,1);s.tick(0);
    for(const game of ['launching','running','idle']){s.launch.dataset.minecraftState=game;s.sync();assert.equal(s.frames.size,game==='idle'?1:0);}
    s.document.hidden=true;s.documentEvents.visibilitychange();assert.equal(s.frames.size,0);
    s.document.hidden=false;s.documentEvents.visibilitychange();assert.equal(s.frames.size,1);
    s.windowEvents.blur();assert.equal(s.frames.size,0);s.windowEvents.focus();assert.equal(s.frames.size,1);
    s.media.matches=true;s.mediaEvents.change();assert.equal(s.frames.size,0);s.media.matches=false;
    s.classes.add('low-performance-mode');s.sync();assert.equal(s.frames.size,0);
    s.classes.delete('low-performance-mode');s.sync();assert.equal(s.frames.size,1);
    s.windowEvents.pagehide({persisted:false});assert.equal(s.frames.size,0);
  }
});
test('Modrinth browsing pauses seasonal drawing and leaving it resumes drawing',()=>{
  const s=setup({saved:'winter'});
  assert.equal(s.frames.size,1);
  s.classes.add('modrinth-active');s.sync();assert.equal(s.frames.size,0);
  s.classes.delete('modrinth-active');s.sync();assert.equal(s.frames.size,1);
});

test('resolution and paint rate are capped and spring leaves grow over time',()=>{
  const s=setup({saved:'winter'});assert.ok(s.canvas.width<=1280&&s.canvas.height<=800);
  for(let i=0;i<10;i++)s.sync();assert.equal(s.frames.size,1);
  s.tick(0);s.tick(16);s.tick(32);s.tick(50);assert.equal(s.paints(),2);
  const spring=setup({saved:'spring'});spring.tick(0);const initial=spring.largestLeaf();
  for(let time=50;time<5000;time+=50)spring.tick(time);
  assert.ok(spring.largestLeaf()>initial);
});
test('storage and Canvas failures leave all theme buttons usable; storage events synchronize selection',()=>{
  for(const config of [{storageFails:true},{canvasAvailable:false}]){
    const s=setup(config);s.select('autumn');assert.equal(s.root.dataset.launcherTheme,'autumn');s.select('normal');assert.equal(s.frames.size,0);
  }
  const s=setup();s.stored.set('xLauncherSeasonalTheme','christmas');s.windowEvents.storage({key:'xLauncherSeasonalTheme'});
  assert.equal(s.root.dataset.launcherTheme,'christmas');assert.equal(s.frames.size,1);
  s.stored.clear();s.windowEvents.storage({key:null});assert.equal(s.root.dataset.launcherTheme,'normal');assert.equal(s.frames.size,0);
});
