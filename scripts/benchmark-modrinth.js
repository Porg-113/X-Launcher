'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const createNativeModrinth = require('../src/core/native-modrinth');

async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-modrinth-benchmark-'));
  try {
    const fetch = createNativeModrinth(directory);
    const url = 'https://api.modrinth.com/v2/search?limit=20&index=downloads&facets=%5B%5B%22project_type%3Amodpack%22%5D%2C%5B%22categories%3Afabric%22%5D%5D';
    const timed = async (urls, options) => {
      const start = performance.now();
      const result = await fetch(urls, options);
      return { ms: Math.round(performance.now() - start), result };
    };
    const cold = await timed([url], { forceRefresh: true });
    if (!cold.result.length) throw new Error('Native catalog fetch failed');
    const warm = await timed([url]);
    const hits = JSON.parse(Buffer.from(cold.result[0].data, 'base64').toString()).hits;
    const icons = hits.map(hit => hit.icon_url).filter(Boolean);
    const coldIcons = await timed(icons);
    const warmIcons = await timed(icons);
    const iconStore = require('../src/core/modrinth-icon-store')({ directory,
      fetch: () => { throw new Error('cached icon unexpectedly required the network'); } });
    const iconReadStart = performance.now();
    await Promise.all(icons.map(url => iconStore.cached(url)));
    const diskIconsMs = +(performance.now() - iconReadStart).toFixed(2);
    const iconMemoryStart = performance.now();
    await Promise.all(icons.map(url => iconStore.cached(url)));
    const memoryIconsMs = +(performance.now() - iconMemoryStart).toFixed(2);
    console.log(JSON.stringify({ catalog: { results: hits.length, networkMs: cold.ms, cacheMs: warm.ms },
      icons: { results: warmIcons.result.length, networkMs: coldIcons.ms, cacheMs: warmIcons.ms,
        directDiskMs: diskIconsMs, memoryMs: memoryIconsMs } }));

    const source = fs.readFileSync(path.join(__dirname, '../app.parts/part-03.jsfrag'), 'utf8');
    const method = source.slice(source.indexOf('  renderModrinthResults(options = {})'), source.indexOf('  observeModrinthImages(container)'));
    const probe = path.join(directory, 'render.cjs');
    const evaluation = `(() => {
      const state = { ${method},
        modrinthResults: Array.from({length:100},(_,i)=>({projectId:String(i),title:'Project '+i,description:'Description',iconUrl:''})),
        modrinthVirtualOverscanBefore:2,modrinthVirtualOverscanAfter:4,modrinthDataRevision:0,
        installedModProjectIds:new Set(),minecraftLaunchState:'idle',modrinthProjectType:'modpack',
        getModrinthResultRowHeight:()=>108,getVisibleInstalledModProjectIds:()=>[],getInstalledModSlugsFromLoadedMods:()=>[],
        getModrinthTypeConfig:()=>({value:'modpack',pluralLabel:'Modpacks',installLabel:'Install'}),
        getContentOperationStatus:()=>null,isModrinthProjectWrongVersion:()=>false,
        escapeHtml:s=>s,renderModrinthPackTargetControls:()=>'',updateModrinthPackTargetFields(){},
        observeModrinthImages(){},observeModrinthLoadSentinel(){},localizeText:s=>s
      };
      state.renderModrinthResults();
      const first = document.querySelector('[data-modrinth-project-card]');
      let removals = 0;
      const observer = new MutationObserver(()=>{});
      observer.observe(document.getElementById('modrinth-results'),{childList:true});
      const start = performance.now();
      for(let i=0;i<100;i++) { state.modrinthDataRevision++;state.renderModrinthResults(); }
      for(const record of observer.takeRecords())removals+=record.removedNodes.length;
      const ms=performance.now()-start;
      if(first!==document.querySelector('[data-modrinth-project-card]')||removals!==0)throw new Error('Stable cards were detached');
      document.getElementById('modrinth').scrollTop=1800;
      state.renderModrinthResults();
      return {refreshes:100,ms:Math.round(ms),detachedCards:removals,mountedCards:document.querySelectorAll('[data-modrinth-project-card]').length};
    })()`;
    fs.writeFileSync(probe, `const {app,BrowserWindow}=require('electron');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({show:false,width:1000,height:800});
        await win.loadURL('data:text/html,'+encodeURIComponent('<div id="modrinth" style="height:700px;overflow:auto"><div id="modrinth-results" style="position:relative"></div></div>'));
        console.log(JSON.stringify({renderer:await win.webContents.executeJavaScript(${JSON.stringify(evaluation)})}));
        app.quit();
      }).catch(error=>{console.error(error);app.exit(1)});`);
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    console.log(execFileSync(require('electron'), [probe], { env, windowsHide: true, timeout: 20000, encoding: 'utf8' }).trim());
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
