#!/usr/bin/env node
// Browser tests for Eisenhower Matrix+.
// No dependencies: Node 22+ (built-in WebSocket and fetch) and Chrome or Chromium.
// Run: node tests/run.mjs        (CHROME=/path/to/chrome to pick a browser, KEEP=1 to keep the profile,
//      ONLY=text for matching tests, PART=1/4 for every fourth test, to run parts side by side)
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- static server for the repository ---------- */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.css': 'text/css' };
function startServer() {
  const srv = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

/* ---------- Chrome + CDP ---------- */
const CANDIDATES = [process.env.CHROME, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
async function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-test-'));
  const args = ['--headless=new', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${dir}`,
    '--no-first-run', '--no-default-browser-check', '--lang=de-CH', 'about:blank'];
  if (process.env.CI) args.unshift('--no-sandbox');
  for (const bin of CANDIDATES) {
    const proc = spawn(bin, args, { stdio: 'ignore' });
    const ok = await new Promise(r => { proc.once('error', () => r(false)); setTimeout(() => r(true), 300); });
    if (!ok) continue;
    const portFile = path.join(dir, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
    if (!fs.existsSync(portFile)) { proc.kill(); continue; }
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
    return { proc, dir, url: `ws://127.0.0.1:${port}${wsPath}` };
  }
  throw new Error('Chrome/Chromium not found. Set CHROME=/path/to/chrome');
}
class Browser {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const b = new Browser(ws);
    ws.onmessage = m => {
      const d = JSON.parse(m.data);
      if (d.id && b.pending.has(d.id)) { const { r, j } = b.pending.get(d.id); b.pending.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result); }
      else if (d.sessionId && b.handlers.has(d.sessionId)) b.handlers.get(d.sessionId)(d);
    };
    return b;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((r, j) => this.pending.set(id, { r, j }));
  }
  // every page gets its own browser context = its own empty localStorage / IndexedDB
  // ctx: open a second window in the same context (shared localStorage / IndexedDB, own sessionStorage)
  async page({ width = 1440, height = 860, mobile = false, init = '', ctx = null } = {}) {
    const { browserContextId } = ctx ? { browserContextId: ctx } : await this.send('Target.createBrowserContext');
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const p = new Page(this, sessionId, browserContextId);
    this.handlers.set(sessionId, d => p.onEvent(d));
    await p.send('Runtime.enable'); await p.send('Page.enable');
    await p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    if (mobile) await p.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    if (init) await p.send('Page.addScriptToEvaluateOnNewDocument', { source: init });
    return p;
  }
}
class Page {
  constructor(b, sessionId, ctx) { this.b = b; this.sessionId = sessionId; this.ctx = ctx; this.errors = []; this.loaded = null; }
  send(m, p) { return this.b.send(m, p, this.sessionId); }
  onEvent(d) {
    if (d.method === 'Runtime.exceptionThrown') this.errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') this.errors.push(d.params.args.map(a => a.value ?? a.description).join(' '));
    if (d.method === 'Page.loadEventFired' && this.loaded) { this.loaded(); this.loaded = null; }
  }
  async goto(url) { const done = new Promise(r => this.loaded = r); await this.send('Page.navigate', { url }); await done; await sleep(300); }
  async reload() { const done = new Promise(r => this.loaded = r); await this.send('Page.reload'); await done; await sleep(300); }
  async ev(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('in page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async close() { await this.b.send('Target.disposeBrowserContext', { browserContextId: this.ctx }).catch(() => {}); }
}

/* ---------- tiny test runner ---------- */
const results = [];
let current = null, testNo = 0;
function check(cond, msg) { if (!cond) throw new Error(msg); }
function near(a, b, tol, msg) { check(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`); }
async function test(name, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  if (process.env.PART) { const [i, n] = process.env.PART.split('/').map(Number); if (testNo++ % n !== i - 1) return; }
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`  ✓ ${name} (${Date.now() - t0} ms)`); }
  catch (e) { results.push({ name, ok: false }); console.log(`  ✗ ${name}\n      ${e.message}`); }
  finally { if (current) { await current.close().catch(() => {}); current = null; } }
}
async function open(browser, base, opts = {}) {
  current = await browser.page(opts);
  await current.goto(base + (opts.query ?? '?nohelp'));
  await current.ev(`setLang('${opts.lang || 'de'}')`);
  return current;
}
function noErrors(p) { check(p.errors.length === 0, 'console errors: ' + p.errors.join(' | ')); }

/* ---------- in-page helpers ---------- */
// desktop: both arrow lines start in the same point, the heads end at the matrix edges
const MEASURE_DESKTOP = `(()=>{
  const r=e=>e.getBoundingClientRect();
  const ya=document.querySelector('.ax-arrow.y'), xa=document.querySelector('.ax-arrow.x');
  const yl=r(ya.querySelector('.ln')), yh=r(ya.querySelector('.hd')), xl=r(xa.querySelector('.ln')), xh=r(xa.querySelector('.hd'));
  const cells=[...document.querySelectorAll('#board .cell')].map(r);
  const top=Math.min(...cells.map(c=>c.top)), bottom=Math.max(...cells.map(c=>c.bottom)), left=Math.min(...cells.map(c=>c.left)), right=Math.max(...cells.map(c=>c.right));
  const down=ya.classList.contains('down'), toLeft=xa.classList.contains('left');
  return {yX:yl.left+yl.width/2, xY:xl.top+xl.height/2,
    yOriginY:down?yl.top:yl.bottom, xOriginX:toLeft?xl.right:xl.left,
    yTip:down?yh.bottom:yh.top, xTip:toLeft?xh.left:xh.right,
    edgeY:down?bottom:top, edgeX:toLeft?left:right};
})()`;
// phone: same idea for the pad below the list
const MEASURE_PAD = `(()=>{
  const pe=(el,p)=>{const cs=getComputedStyle(el,p),b=el.getBoundingClientRect();return {l:b.left+parseFloat(cs.left),t:b.top+parseFloat(cs.top),w:parseFloat(cs.width),h:parseFloat(cs.height)}};
  const y=pe(document.querySelector('.pad-arrow.y'),'::before'), x=pe(document.querySelector('.pad-arrow.x'),'::before');
  const pad=document.querySelector('#mobilePad').getBoundingClientRect();
  const ty=document.querySelector('.pad-title.y').getBoundingClientRect(), tx=document.querySelector('.pad-title.x').getBoundingClientRect();
  return {yX:y.l+y.w/2, xStartX:state.flipX?x.l+x.w:x.l, xY:x.t+x.h/2, yEndY:state.flipY?y.t:y.t+y.h,
    tyMid:ty.top+ty.height/2, padMidY:(pad.top+pad.bottom)/2, txMid:tx.left+tx.width/2, padMidX:(pad.left+pad.right)/2};
})()`;
// Google Identity Services + Drive REST, emulated in memory (injected before the page scripts run)
const DRIVE_MOCK = `
// the emulated Drive survives a page reload (kept in sessionStorage)
window.__drive=JSON.parse(sessionStorage.getItem('__drive')||'null')||{files:[],ver:0};
Object.assign(window.__drive,{offline:false,revoked:false,confirms:0});
const __keep=()=>sessionStorage.setItem('__drive',JSON.stringify(window.__drive));
addEventListener('pagehide',__keep);
window.google={accounts:{oauth2:{
  initTokenClient:cfg=>({requestAccessToken:()=>setTimeout(()=>cfg.callback({access_token:'tok',expires_in:3600}),0)}),
  initCodeClient:cfg=>({requestCode:()=>setTimeout(()=>cfg.callback({code:'code1'}),0)}),
  revoke:()=>{window.__drive.revoked=true;}
}}};
window.confirm=()=>{window.__drive.confirms++;return true;};
// questions now come as the in-page dialog: count them and answer OK
{const sm=HTMLDialogElement.prototype.showModal;HTMLDialogElement.prototype.showModal=function(){
  if(this.id==='askDlg'){window.__drive.confirms++;setTimeout(()=>this.querySelector('#askOk').click(),0);}return sm.call(this);};}
(()=>{const real=window.fetch.bind(window);
const j=(o,s)=>new Response(JSON.stringify(o),{status:s||200,headers:{'Content-Type':'application/json'}});
const meta=f=>({id:f.id,name:f.name,version:f.version,modifiedTime:f.modifiedTime,trashed:!!f.trashed});
window.fetch=async(url,opts={})=>{
  url=String(url);
  const D=window.__drive;
  // token helper (Cloudflare worker): code -> lasting connection, refresh -> new access token
  if(/\\/(token|refresh)$/.test(url)&&!url.startsWith(location.origin)){
    if(D.offline) throw new TypeError('Failed to fetch');
    D.helperCalls=(D.helperCalls||0)+1;
    return j({access_token:'tok'+D.helperCalls,expires_in:3600,refresh_token:url.endsWith('/token')?'rt1':undefined});
  }
  if(url.includes('oauth2.googleapis.com/revoke')) return new Response('');
  if(!url.includes('googleapis.com')) return real(url,opts);
  if(D.offline) throw new TypeError('Failed to fetch');
  const method=(opts.method||'GET').toUpperCase(), m=url.match(/files\\/([^?]+)/), id=m&&m[1];
  const f=id&&D.files.find(x=>x.id===id);
  if(url.includes('/upload/')){
    if(method==='POST'){const b=String(opts.body),s=b.indexOf('\\r\\n\\r\\n',b.indexOf('\\r\\n\\r\\n')+4)+4,e=b.lastIndexOf('\\r\\n--');
      let nm='Eisenhower Matrix.matrix.json'; try{nm=JSON.parse(b.slice(b.indexOf('{'),b.indexOf('}')+1)).name||nm;}catch(x){}
      const nf={id:'f'+(++D.ver),name:nm,version:String(D.ver),modifiedTime:new Date().toISOString(),content:b.slice(s,e)};
      D.files.push(nf); return j(meta(nf));}
    if(!f) return j({},404);
    f.content=String(opts.body); f.version=String(++D.ver); f.modifiedTime=new Date().toISOString(); return j(meta(f));
  }
  if(id){ if(!f) return j({},404);
    if(method==='PATCH'){const b=JSON.parse(opts.body);if('name' in b){D.renames=(D.renames||0)+1;f.name=b.name;}if('trashed' in b)f.trashed=!!b.trashed;f.version=String(++D.ver);return j(meta(f));}
    return /alt=media/.test(url)?new Response(f.content):j(meta(f)); }
  return j({files:D.files.filter(f=>!f.trashed).map(meta).sort((a,b)=>b.modifiedTime.localeCompare(a.modifiedTime))});
};})();`;

/* ---------- the tests ---------- */
async function main() {
  const srv = await startServer();
  const base = `http://localhost:${srv.address().port}/`;   // localhost: Drive is only offered on https or localhost
  const chrome = await launchChrome();
  const browser = await Browser.connect(chrome.url);
  console.log('Eisenhower Matrix+ tests');

  await test('loads without errors (de and en)', async () => {
    const p = await open(browser, base);
    check(await p.ev(`document.querySelectorAll('#board .cell').length`) === 9, '3x3 example expected');
    await p.ev(`setLang('en')`);
    check(await p.ev(`document.querySelector('#helpList').textContent.length>0`), 'help text');
    noErrors(p);
  });

  await test('desktop axes: common origin, heads at the matrix edges (4 directions x swap)', async () => {
    const p = await open(browser, base);
    for (const swapped of [false, true]) {
      if (swapped) await p.ev(`swapAxes()`);
      for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        await p.ev(`state.flipX=${!!fx};state.flipY=${!!fy};renderBoard()`);
        const m = await p.ev(MEASURE_DESKTOP), tag = `swap=${swapped} fx=${fx} fy=${fy}`;
        near(m.yOriginY, m.xY, 2, `${tag} vertical arrow starts at the horizontal one`);
        near(m.xOriginX, m.yX, 2, `${tag} horizontal arrow starts at the vertical one`);
        near(m.yTip, m.edgeY, 1.5, `${tag} vertical head at the matrix edge`);
        near(m.xTip, m.edgeX, 1.5, `${tag} horizontal head at the matrix edge`);
      }
    }
    noErrors(p);
  });

  await test('phone axes: common origin, titles centred (4 directions)', async () => {
    const p = await open(browser, base, { width: 390, height: 844, mobile: true });
    for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      await p.ev(`state.flipX=${!!fx};state.flipY=${!!fy};renderMobile()`);
      const m = await p.ev(MEASURE_PAD), tag = `fx=${fx} fy=${fy}`;
      near(m.yX, m.xStartX, 1.5, `${tag} origin x`);
      near(m.yEndY, m.xY, 1.5, `${tag} origin y`);
      near(m.tyMid, m.padMidY, 1.5, `${tag} vertical title centred`);
      near(m.txMid, m.padMidX, 1.5, `${tag} horizontal title centred`);
    }
    noErrors(p);
  });

  await test('swap twice restores the state, swap and resize do not mark tasks as edited', async () => {
    const p = await open(browser, base);
    await p.ev(`addTask('stamp',[0,0])`);   // leaves the example, every task gets its position
    const r = await p.ev(`(()=>{const mods=()=>JSON.stringify(state.tasks.map(t=>t.mod)), m0=mods(), a=JSON.stringify(state);
      swapAxes(); const m1=mods(); swapAxes(); const same=a===JSON.stringify(state);
      resizeMatrix(4,4); const m2=mods(); resizeMatrix(3,3); flipAxis('x'); flipAxis('x');
      return {same, swapMod:m1===m0, resizeMod:m2===m0, flipMod:mods()===m0};})()`);
    check(r.same, 'state differs after swapping twice');
    check(r.swapMod && r.resizeMod && r.flipMod, 'structural change stamped tasks as edited: ' + JSON.stringify(r));
  });

  await test('phone: sort inside a field by long press and drag', async () => {
    const p = await open(browser, base, { width: 390, height: 844, mobile: true });
    await p.ev(`addTask('one',[0,2]);addTask('two',[0,2]);addTask('three',[0,2]);setMobileSel('0,2')`); await sleep(100);
    const titles = () => p.ev(`[...document.querySelectorAll('#mobileCellList .task-card')].map(c=>findTask(c.dataset.task).title)`);
    const t0 = await titles();
    const box = n => p.ev(`(()=>{const r=document.querySelectorAll('#mobileCellList .task-card')[${n}].getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,h:r.height};})()`);
    const touch = (type, x, y) => p.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const drag = async (from, toY) => {
      await touch('touchStart', from.x, from.y); await sleep(550);          // long press
      for (let i = 1; i <= 6; i++) { await touch('touchMove', from.x, from.y + (toY - from.y) * i / 6); await sleep(30); }
      await touch('touchEnd'); await sleep(200);
    };
    const last = await box(t0.length - 1), first = await box(0);
    await drag(last, first.y - first.h * 0.3);                              // last card to the top
    const t1 = await titles();
    check(t1[0] === t0[t0.length - 1] && t1.length === t0.length, 'last card moved to the top: ' + t1.join(', '));
    const u = await p.ev(`undoStack.length`);
    const b0 = await box(0); await drag(b0, b0.y + 2);                      // dropped in place: nothing changes
    check(JSON.stringify(await titles()) === JSON.stringify(t1) && await p.ev(`undoStack.length`) === u, 'drop in place is no change');
    await p.ev(`undo()`);
    check(JSON.stringify(await titles()) === JSON.stringify(t0), 'undo restores the order');
    noErrors(p);
  });

  await test('task detail: done check next to the title, undo from the message', async () => {
    for (const phone of [false, true]) {
      const p = await open(browser, base, phone ? { width: 390, height: 844, mobile: true } : {});
      const id = await p.ev(`(addTask('finish me',[0,0]), state.tasks.find(t=>t.title==='finish me').id)`);
      await p.ev(`openDetail('${id}')`); await sleep(150);
      const r = await p.ev(`(()=>{const b=document.querySelector('#detailDone').getBoundingClientRect(),i=document.querySelector('#dTitle').getBoundingClientRect();
        return {left:b.right<=i.left+1, row:Math.abs((b.top+b.bottom)/2-(i.top+i.bottom)/2)<3, visible:b.width>0,
          noFooterDone:!document.querySelector('.drawer-actions #detailDone')};})()`);
      check(r.left && r.row && r.visible && r.noFooterDone, `${phone ? 'phone' : 'desktop'}: check left of the title, not in the footer ` + JSON.stringify(r));
      await p.ev(`document.querySelector('#detailDone').click()`); await sleep(150);
      check(await p.ev(`!findTask('${id}') && state.archive.some(a=>a.id==='${id}')`), 'archived');
      await p.ev(`document.querySelector('#toast .toast-act').click()`); await sleep(150);
      check(await p.ev(`!!findTask('${id}')`), 'undo in the message restores the task');
      noErrors(p); await p.close(); current = null;
    }
  });

  await test('coins: own quick values in the settings, kept in the file and merged', async () => {
    const p = await open(browser, base);
    await p.ev(`addTask('q',[0,0]); setCoinsEnabled(true); openSettings&&openSettings()`); await sleep(100);
    await p.ev(`(()=>{const i=document.querySelector('#setCoinQuick');i.value='50, 3, 3, abc, 0, 20000';i.dispatchEvent(new Event('change'));})()`);
    check(await p.ev(`JSON.stringify(state.coins.quick)`) === '[3,50]', 'parsed, sorted, invalid dropped');
    await p.ev(`openDetail(state.tasks.find(t=>t.title==='q').id)`); await sleep(100);
    check(await p.ev(`[...document.querySelectorAll('#dCoinQuick button')].map(b=>b.textContent).join()`) === '?,0,3,50', 'detail shows the own values');
    await p.ev(`document.querySelector('#dCoinQuick [data-coin-quick="50"]').click()`);
    check(await p.ev(`state.tasks.find(t=>t.title==='q').coins`) === 50, 'quick value sets the coins');
    check(await p.ev(`JSON.stringify(parseFileText(driveText()).coins.quick)`) === '[3,50]', 'kept in the file');
    let bad = false; try { await p.ev(`parseFileText(JSON.stringify({...state,coins:{...state.coins,quick:[0]}}))`); } catch (e) { bad = true; }
    check(bad, 'invalid quick values in a file are rejected');
    const m = await p.ev(`(()=>{const C=o=>JSON.parse(JSON.stringify(o)),b=C(state),l=C(b),r=C(b);l.coins.quick=[2,4];return JSON.stringify(mergeStates(b,l,r).state.coins.quick);})()`);
    check(m === '[2,4]', 'local change of the quick values survives a merge: ' + m);
    await p.ev(`(()=>{const i=document.querySelector('#setCoinQuick');i.value='';i.dispatchEvent(new Event('change'));})()`);
    check(await p.ev(`state.coins.quick===undefined && document.querySelector('#setCoinQuick').value==='1, 2, 4, 6, 8'`), 'empty field restores the default');
    noErrors(p);
  });

  await test('coins: ? asks for the value when the task is done', async () => {
    const p = await open(browser, base);
    await p.ev(`setCoinsEnabled(true); openSettings&&openSettings()`); await sleep(100);
    const s = await p.ev(`(()=>{const sec=document.querySelector('.set-section[data-section="coins"]');
      return {icon:sec.querySelector('h3').textContent.includes('🪙'), rule:!document.querySelector('#setCoinsRule').hidden};})()`);
    check(s.icon && s.rule, 'settings: coin in the heading and rule of thumb ' + JSON.stringify(s));
    await p.ev(`document.querySelector('#settingsDlg').close()`);
    const id = await p.ev(`(addTask('mystery',[0,0]), state.tasks.find(t=>t.title==='mystery').id)`);
    check(await p.ev(`findTask('${id}').coins===0 && findTask('${id}').coinsAsk===true`), 'coins on: new task starts with ?');
    await p.ev(`setCoinsEnabled(false); addTask('plain',[0,0]); setCoinsEnabled(true)`);
    check(await p.ev(`!state.tasks.find(t=>t.title==='plain').coinsAsk`), 'coins off: new task starts without ?');
    await p.ev(`setTaskCoins('${id}',0)`);
    check(await p.ev(`findTask('${id}').coins===0 && !findTask('${id}').coinsAsk`), '0 in the task removes ?');
    await p.ev(`openDetail('${id}')`); await sleep(100);
    await p.ev(`document.querySelector('#dCoinQuick [data-coin-quick="?"]').click()`); await sleep(100);
    check(await p.ev(`findTask('${id}').coinsAsk===true && JSON.parse(driveText()).tasks.find(t=>t.id==='${id}').coinsAsk===true`), '? chosen in the task, kept in the file');
    await p.ev(`closeDetail()`); await sleep(100);
    check(await p.ev(`document.querySelector('.task-card[data-task="${id}"] .coins-badge')?.textContent==='? 🪙'`), 'card shows ? 🪙');
    await p.ev(`openDetail('${id}')`); await sleep(100);
    check(await p.ev(`document.querySelector('#dCoinQuick [data-coin-quick="?"]').classList.contains('on') && document.querySelector('#dCoins').value===''`), 'detail: ? is selected');
    check(await p.ev(`[...document.querySelectorAll('#dCoinQuick button')].map(b=>b.textContent).join()`) === '?,0,1,2,4,6,8', 'detail quick values ?,0,1,2,4,6,8');
    await p.ev(`closeDetail()`);
    p.ev(`archiveTask('${id}')`); await sleep(150);
    check(await p.ev(`document.querySelector('#coinAskDlg').open && !!findTask('${id}')`), 'done opens the question, task still open');
    await p.ev(`document.querySelector('#coinAskDlg button[value=""]').click()`); await sleep(150);
    check(await p.ev(`!document.querySelector('#coinAskDlg').open && !!findTask('${id}') && state.coins.balance===0`), 'cancel keeps the task');
    p.ev(`archiveTask('${id}')`); await sleep(150);
    await p.ev(`document.querySelector('#coinAskQuick [data-coin-ask="4"]').click()`); await sleep(150);
    check(await p.ev(`!findTask('${id}') && state.archive.find(a=>a.id==='${id}').coins===4 && state.coins.balance===4`), 'chosen value is booked');
    await p.ev(`undo()`); await sleep(100);
    check(await p.ev(`findTask('${id}').coinsAsk===true && state.coins.balance===0`), 'undo brings back ?');
    p.ev(`archiveTask('${id}')`); await sleep(150);
    await p.ev(`(()=>{const i=document.querySelector('#coinAskInput');i.value='3';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`); await sleep(150);
    check(await p.ev(`state.coins.balance===3`), 'own value with Enter');
    // repeat: keep the value for the next entries
    const rid = await p.ev(`(addTask('weekly',[0,1]), (()=>{const t=state.tasks.find(t=>t.title==='weekly');t.coinsAsk=true;t.due=localDateStr();t.repeat={f:'w',n:1,days:[isoDow(t.due)]};return t.id;})())`);
    p.ev(`archiveTask('${rid}')`); await sleep(150);
    check(await p.ev(`!document.querySelector('#coinAskKeepRow').hidden`), 'repeat: keep option shown');
    await p.ev(`document.querySelector('#coinAskKeep').checked=true; document.querySelector('#coinAskQuick [data-coin-ask="2"]').click()`); await sleep(150);
    check(await p.ev(`(()=>{const n=state.tasks.find(t=>t.series==='${rid}');return !!n&&n.coins===2&&!n.coinsAsk;})()`), 'next repeat keeps the value, no ?');
    // value set in the detail is not asked
    const fid = await p.ev(`(addTask('fixed',[0,0]), state.tasks.find(t=>t.title==='fixed').id)`);
    await p.ev(`setTaskCoins('${fid}',6)`);
    await p.ev(`archiveTask('${fid}')`); await sleep(150);
    check(await p.ev(`!document.querySelector('#coinAskDlg').open && state.coins.balance===11`), 'fixed value booked without question');
    let bad = false; try { await p.ev(`parseFileText(JSON.stringify({...state,tasks:[{...state.tasks[0],coinsAsk:'yes'}]}))`); } catch (e) { bad = true; }
    check(bad, 'invalid coinsAsk in a file is rejected');
    const m = await p.ev(`(()=>{const C=o=>JSON.parse(JSON.stringify(o)),b=C(state),l=C(b),r=C(b);const x=l.tasks.find(t=>true);x.coinsAsk=true;x.mod=new Date(Date.now()+1000).toISOString();return mergeStates(b,l,r).state.tasks.find(t=>t.id===x.id).coinsAsk===true;})()`);
    check(m, 'a local ? survives a merge');
    noErrors(p);
  });

  await test('steps: break a task down, each step pays its coins, drop a task onto another as a step', async () => {
    const p = await open(browser, base);
    await p.ev(`leaveExample(); setCoinsEnabled(true)`);
    const id = await p.ev(`(addTask('big',[0,0]), (()=>{const t=state.tasks.find(t=>t.title==='big');setTaskCoins(t.id,8);return t.id;})())`);
    { const one = await p.ev(`(()=>{addTask('solo',[0,0]);const t=state.tasks.find(x=>x.title==='solo');setTaskCoins(t.id,8);const r=[];for(const n of ['x','y','z']){addSteps(t.id,n);r.push(findTask(t.id).steps.map(s=>s.coins).join('+'));}deleteTask(t.id);return r.join(' ');})()`);
      check(one === '0 0+0 0+0+0', 'steps added one by one: nothing spread, each starts with ? ' + one); }
    await p.ev(`addSteps('${id}','- a\\n- b\\n- c\\n- d')`);
    check(await p.ev(`JSON.stringify(findTask('${id}').steps.map(s=>s.title+(s.ask?'?':s.coins)))`) === '["a?","b?","c?","d?"]', 'new steps start with ?, list marks stripped');
    await p.ev(`findTask('${id}').steps.forEach(s=>setStepCoins('${id}',s.id,2))`);
    await p.ev(`addSteps('${id}','e')`);
    check(await p.ev(`findTask('${id}').steps.map(s=>s.coins).join()==='2,2,2,2,0' && findTask('${id}').steps[4].ask===true`), 'a later step starts with ?, nothing is spread');
    await p.ev(`setStepCoins('${id}',findTask('${id}').steps[4].id,4)`);
    await p.ev(`addSteps('${id}','f')`);
    check(await p.ev(`(()=>{const s=findTask('${id}').steps;return s[4].coins===4&&s[5].ask===true&&findTask('${id}').coinsAsk===true;})()`), 'own values stay, the new step is asked');
    await p.ev(`openDetail('${id}')`); await sleep(50);
    check(await p.ev(`document.querySelector('#dCoinsField .coin-edit').hidden && !document.querySelector('#dCoinsStepsHint').hidden`), 'detail: no task value with steps, the hint says the steps pay');
    await p.ev(`setTaskCoins('${id}',50); closeDetail()`);
    check(await p.ev(`findTask('${id}').coins===12`), 'a task with steps takes no value of its own');
    check(await p.ev(`document.querySelector('.task-card[data-task="${id}"] .steps-badge').textContent`) === '▸0/6', 'card shows 0/6');
    check(await p.ev(`document.querySelector('.task-card[data-task="${id}"] .coins-badge').textContent`) === '12+? 🪙', 'card shows the open value and ?');
    await p.ev(`document.querySelector('.task-card[data-task="${id}"] .steps-badge').click()`); await sleep(50);
    check(await p.ev(`document.querySelectorAll('.task-card[data-task="${id}"].steps-open .card-steps .step-row').length`) === 6 && await p.ev(`ui.detailId===null`), 'the badge unfolds the steps inside the card, no detail opened');
    check(await p.ev(`(()=>{const c=document.querySelector('.task-card[data-task="${id}"]'),r=c.getBoundingClientRect(),l=c.querySelector('.card-steps .step-row:last-child').getBoundingClientRect(),ti=c.querySelector('.task-title').getBoundingClientRect();return l.bottom<=r.bottom&&ti.bottom<=c.querySelector('.card-steps').getBoundingClientRect().top+1;})()`), 'the card grows, the steps stand under the title');
    check(await p.ev(`document.querySelector('.task-card[data-task="${id}"] .steps-badge .chev').textContent==='▸' && document.querySelector('.task-card[data-task="${id}"] .steps-badge').classList.contains('open')`), 'the badge shows an arrow, turned when open');
    await p.ev(`document.querySelector('.task-card[data-task="${id}"] .card-steps .step-done').click()`); await sleep(100);
    check(await p.ev(`ui.detailId===null`), 'ticking a step in the card opens no detail');
    check(await p.ev(`state.coins.balance===2 && !!findTask('${id}').steps[0].done && findTask('${id}').coins===10`), 'ticking a step books its coins at once');
    check(await p.ev(`document.querySelector('.task-card[data-task="${id}"] .steps-badge').textContent`) === '▸1/6', 'card shows 1/6');
    await p.ev(`undo()`);
    check(await p.ev(`state.coins.balance===0 && !findTask('${id}').steps[0].done`), 'undo takes the tick and the coins back');
    await p.ev(`redo()`); await p.ev(`toggleStep('${id}',findTask('${id}').steps[0].id)`);
    check(await p.ev(`state.coins.balance===0 && !findTask('${id}').steps[0].done && state.coins.log.at(-1).amount===-2`), 'unticking books the coins back');
    // a ? step asks when ticked
    p.ev(`toggleStep('${id}',findTask('${id}').steps[5].id)`); await sleep(150);
    check(await p.ev(`document.querySelector('#coinAskDlg').open && document.querySelector('#coinAskText').textContent.includes('big: f')`), 'a ? step asks its value');
    await p.ev(`document.querySelector('#coinAskQuick [data-coin-ask="4"]').click()`); await sleep(150);
    check(await p.ev(`state.coins.balance===4 && findTask('${id}').steps[5].got===4 && !findTask('${id}').coinsAsk`), 'the asked value is booked');
    // drop a task onto the middle of another: it becomes the last step and keeps what it had
    const sid = await p.ev(`(addTask('small',[1,1]), (()=>{const t=state.tasks.find(t=>t.title==='small');setTaskCoins(t.id,3);t.desc='note';t.due='2030-01-02';return t.id;})())`);
    await p.ev(`renderAllDynamic()`);
    const dr = await p.ev(`(()=>{
      const card=document.querySelector('.task-card[data-task="${sid}"]'), tgt=document.querySelector('.task-card[data-task="${id}"]');
      const r=tgt.getBoundingClientRect(), mid={clientX:r.left+r.width/2,clientY:r.top+r.height/2,bubbles:true,cancelable:true,dataTransfer:new DataTransfer()};
      card.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()}));
      tgt.querySelector('.task-title').dispatchEvent(new DragEvent('dragover',mid));
      const marked=tgt.classList.contains('drop-into')&&tgt.dataset.dropLabel==='Als Schritt einfügen';
      tgt.querySelector('.task-title').dispatchEvent(new DragEvent('drop',mid));
      return {marked};
    })()`);
    check(dr.marked, 'the middle of a card is marked as step drop');
    check(await p.ev(`!findTask('${sid}') && (()=>{const s=findTask('${id}').steps.at(-1);return s.title==='small'&&s.coins===3&&s.from.desc==='note'&&s.from.due==='2030-01-02';})()`), 'dropped task is the last step, with its value and data');
    // the edge of a card still sorts
    const er = await p.ev(`(()=>{
      addTask('other',[0,0]); renderAllDynamic();
      const o=state.tasks.find(t=>t.title==='other'), card=document.querySelector('.task-card[data-task="'+o.id+'"]'), tgt=document.querySelector('.task-card[data-task="${id}"]');
      const r=tgt.getBoundingClientRect(), top={clientX:r.left+r.width/2,clientY:r.top+2,bubbles:true,cancelable:true,dataTransfer:new DataTransfer()};
      card.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()}));
      tgt.dispatchEvent(new DragEvent('dragover',top)); tgt.dispatchEvent(new DragEvent('drop',top));
      const cell=state.tasks.filter(t=>t.cell&&t.cell[0]===0&&t.cell[1]===0).map(t=>t.title);
      return {before:cell.indexOf('other')===cell.indexOf('big')-1, kept:!!findTask(o.id)};
    })()`);
    check(er.before && er.kept, 'the upper edge sorts before the card: ' + JSON.stringify(er));
    // take it out again: it comes back whole
    await p.ev(`extractStep('${id}',findTask('${id}').steps.at(-1).id)`);
    check(await p.ev(`(()=>{const t=findTask('${sid}');return !!t&&t.desc==='note'&&t.due==='2030-01-02'&&t.coins===3&&t.cell[0]===1&&t.cell[1]===1;})()`), 'extracted step is the old task again, in its old field');
    await p.ev(`(()=>{const t=findTask('${sid}');t.repeat={f:'d',n:1};})()`);
    check(await p.ev(`mergeIntoSteps('${sid}','${id}')===false && !!findTask('${sid}')`), 'a repeating task does not become a step');
    // finishing with open steps: asked in the page, their coins booked, restore takes them back
    const bal = await p.ev(`state.coins.balance`);
    const openSum = await p.ev(`openStepsOf(findTask('${id}')).reduce((a,s)=>a+s.coins,0)`);
    p.ev(`archiveTask('${id}')`); await sleep(150);
    check(await p.ev(`document.querySelector('#askDlg').open && document.querySelector('#askText').textContent.includes('noch offen')`), 'open steps: asked in the page');
    await p.ev(`document.querySelector('#askOk').click()`); await sleep(150);
    check(await p.ev(`!findTask('${id}') && state.coins.balance===${bal + openSum} && state.archive.find(a=>a.id==='${id}').steps.length===6`), 'finished: open steps booked, steps kept in the archive');
    await p.ev(`restoreArchive('${id}')`);
    check(await p.ev(`!!findTask('${id}') && state.coins.balance===${bal} && findTask('${id}').steps.length===6`), 'restore takes the booking back, steps return');
    // repeats: the next entry has the same steps, all open
    const rid = await p.ev(`(()=>{addTask('daily',[0,1]);const t=state.tasks.find(t=>t.title==='daily');t.due=localDateStr();t.repeat={f:'d',n:1};t.coinsAsk=false;delete t.coinsAsk;addSteps(t.id,'x\\ny');findTask(t.id).steps.forEach(s=>setStepCoins(t.id,s.id,1));toggleStep(t.id,findTask(t.id).steps[0].id);toggleStep(t.id,findTask(t.id).steps[1].id);return t.id;})()`);
    await sleep(100);
    await p.ev(`archiveTask('${rid}')`); await sleep(150);
    check(await p.ev(`(()=>{const n=state.tasks.find(t=>t.series==='${rid}');return !!n&&n.steps.length===2&&n.steps.every(s=>!s.done&&!s.got);})()`), 'next repeat: same steps, all open');
    // two devices tick different steps: both ticks survive; the same step ticked on both counts once
    const m = await p.ev(`(()=>{
      const C=o=>JSON.parse(JSON.stringify(o)), tk=findTask('${id}');
      tk.steps.forEach(s=>{delete s.done;delete s.got;}); syncStepValue(tk);
      const b=C(state), l=C(b), r=C(b);
      const tick=(st,i)=>{const t=st.tasks.find(x=>x.id==='${id}'),s=t.steps[i];s.n=(s.n||0)+1;s.done=new Date().toISOString();s.got=s.coins;st.coins.balance+=s.coins;st.coins.log.push({id:stepLogId(t,s),at:s.done,amount:s.coins,text:'x',taskId:t.id});syncStepValue(t);t.mod=s.done;};
      tick(l,0); tick(r,1);
      const a=mergeStates(b,l,r).state, ta=a.tasks.find(x=>x.id==='${id}');
      const l2=C(b), r2=C(b); tick(l2,0); tick(r2,0);
      const c=mergeStates(b,l2,r2).state;
      return {both:!!ta.steps[0].done&&!!ta.steps[1].done, bal:a.coins.balance===b.coins.balance+b.tasks.find(x=>x.id==='${id}').steps[0].coins+b.tasks.find(x=>x.id==='${id}').steps[1].coins,
        once:c.coins.balance===b.coins.balance+b.tasks.find(x=>x.id==='${id}').steps[0].coins, value:ta.coins===ta.steps.filter(s=>!s.done).reduce((x,s)=>x+(s.ask?0:s.coins),0)};
    })()`);
    check(m.both && m.bal && m.value, 'merge: ticks of two devices both kept ' + JSON.stringify(m));
    check(m.once, 'merge: the same step ticked on two devices is booked once');
    // files: a doubled step id is repaired, a broken step rejected
    const v = await p.ev(`(()=>{const st=JSON.parse(driveText());const t=st.tasks.find(x=>x.id==='${id}');t.steps[1].id=t.steps[0].id;const ok=parseFileText(JSON.stringify(st)).tasks.find(x=>x.id==='${id}').steps;
      let bad=false;try{t.steps[0].coins='x';parseFileText(JSON.stringify(st));}catch(e){bad=true;}return {unique:new Set(ok.map(s=>s.id)).size===ok.length,bad};})()`);
    check(v.unique && v.bad, 'file: doubled step id repaired, broken step rejected ' + JSON.stringify(v));
    // the detail: add with Enter, a pasted list gives one step per line
    await p.ev(`openDetail('${sid}')`); await sleep(80);
    await p.ev(`document.querySelector('#dStepAdd').click()`); await sleep(50);
    await p.ev(`(()=>{const a=document.querySelector('#dSteps input.inline-add');a.value='one';a.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`); await sleep(80);
    check(await p.ev(`findTask('${sid}').steps.length===1 && document.querySelectorAll('#dSteps .step-card').length===1 && document.activeElement.matches('#dSteps input.inline-add')`), 'detail: + opens an input like a new task, Enter adds and opens the next');
    await p.ev(`(()=>{const a=document.querySelector('#dSteps input.inline-add');const dt=new DataTransfer();dt.setData('text','two\\nthree');a.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));})()`); await sleep(80);
    { const got = await p.ev(`findTask('${sid}').steps.map(s=>s.title).join()`); check(got === 'one,two,three', 'detail: a pasted list adds one step per line: ' + got); }
    await p.ev(`(()=>{const a=document.querySelector('#dSteps input.inline-add');a&&a.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.querySelector('#dSteps [data-step-name]').click();})()`); await sleep(50);
    await p.ev(`(()=>{const a=document.querySelector('#dSteps input.step-name');a.value='first';a.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`); await sleep(80);
    check(await p.ev(`findTask('${sid}').steps[0].title==='first' && document.querySelector('#dSteps .step-card .step-title').textContent==='first'`), 'detail: a click on a step title edits it in place');
    await p.ev(`document.querySelector('#dSteps .step-card .step-done').click()`); await sleep(80);
    check(await p.ev(`document.querySelector('#coinAskDlg').open`), 'detail: a new step starts with ? and asks its value when ticked');
    await p.ev(`document.querySelector('#coinAskQuick [data-coin-ask="1"]').click()`); await sleep(80);
    { const dd = await p.ev(`JSON.stringify({done:!!findTask('${sid}').steps[0].done,cls:document.querySelector('#dSteps .step-card').className,inp:document.querySelectorAll('#dSteps input').length,dlg:document.querySelector('#coinAskDlg').open})`); check(dd.includes('"done":true') && / done /.test(JSON.parse(dd).cls+' '), 'detail: a step has its done button like a task ' + dd); }
    // drag and drop of steps: reorder, into another task, out into a field
    await p.ev(`closeDetail(); ui.openSteps.add('${sid}'); renderAllDynamic()`);
    const drag = (fromSel, toSel, where) => p.ev(`(()=>{
      const a=document.querySelector(${JSON.stringify(fromSel)}), b=document.querySelector(${JSON.stringify(toSel)}); if(!a||!b) return 'missing';
      const r=b.getBoundingClientRect(), y=${where}==='top'?r.top+2:${where}==='bottom'?r.bottom-2:r.top+r.height/2;
      const o={clientX:r.left+r.width/2,clientY:y,bubbles:true,cancelable:true,dataTransfer:new DataTransfer()};
      a.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()}));
      b.dispatchEvent(new DragEvent('dragover',o)); b.dispatchEvent(new DragEvent('drop',o)); a.dispatchEvent(new DragEvent('dragend',{bubbles:true})); return 'ok';})()`);
    await drag(`.task-card[data-task="${sid}"] .step-row[data-step-id="${await p.ev(`findTask('${sid}').steps[2].id`)}"]`, `.task-card[data-task="${sid}"] .step-row[data-step-id="${await p.ev(`findTask('${sid}').steps[1].id`)}"]`, "'top'");
    check(await p.ev(`findTask('${sid}').steps.map(s=>s.title).join()`) === 'first,three,two', 'drag a step above another: reordered');
    await drag(`.task-card[data-task="${sid}"] .step-row[data-step-id="${await p.ev(`findTask('${sid}').steps[1].id`)}"]`, `.task-card[data-task="${id}"] .task-title`, "'mid'");
    check(await p.ev(`findTask('${sid}').steps.map(s=>s.title).join()==='first,two' && findTask('${id}').steps.at(-1).title==='three'`), 'drag a step onto another task: it moves there');
    await drag(`.task-card[data-task="${sid}"] .step-row[data-step-id="${await p.ev(`findTask('${sid}').steps[1].id`)}"]`, `.cell-list[data-cellkey="2,2"]`, "'mid'");
    check(await p.ev(`(()=>{const t=state.tasks.find(x=>x.title==='two');return !!t&&t.cell[0]===2&&t.cell[1]===2&&findTask('${sid}').steps.length===1;})()`), 'drag a step into a field: a task of its own there');
    noErrors(p);
  });

  await test('steps on the phone: add as step to another task from the detail', async () => {
    const p = await open(browser, base, { width: 390, height: 800, mobile: true });
    const r = await p.ev(`(()=>{leaveExample();addTask('host',[0,0]);addTask('guest',[0,1]);renderAllDynamic();
      const h=state.tasks.find(t=>t.title==='host'),g=state.tasks.find(t=>t.title==='guest');
      openDetail(g.id); const shown=getComputedStyle(document.querySelector('#detailAsStep')).display!=='none';
      document.querySelector('#detailAsStep').click();
      const list=[...document.querySelectorAll('#pickerGrid [data-pick-step]')].map(b=>b.textContent);
      document.querySelector('#pickerGrid [data-pick-step="'+h.id+'"]').click();
      return {shown,list,merged:!findTask(g.id)&&findTask(h.id).steps[0].title==='guest',closed:document.querySelector('#movePicker').hidden};})()`);
    check(r.shown && r.list.includes('host') && !r.list.includes('guest') && r.merged && r.closed, 'phone: picker lists the other tasks and adds as step ' + JSON.stringify(r));
    noErrors(p);
  });

  await test('sounds: off by default, per device; coins fly to the counter and it counts up', async () => {
    const p = await open(browser, base);
    await p.ev(`setCoinsEnabled(true)`);
    const id = await p.ev(`(addTask('quiet',[0,0]), state.tasks.find(t=>t.title==='quiet').id)`);
    check(await p.ev(`soundOn===false && soundLog.length===0`), 'off by default, nothing played');
    await p.ev(`openSettings()`); await sleep(100);
    check(await p.ev(`document.querySelector('#setSoundVolRow').hidden && !document.querySelector('#setSound').checked`), 'volume hidden while off');
    await p.ev(`(()=>{const c=document.querySelector('#setSound');c.checked=true;c.dispatchEvent(new Event('change'));})()`);
    check(await p.ev(`soundOn && localStorage.getItem('em-sound')==='1' && !document.querySelector('#setSoundVolRow').hidden && !('sound' in JSON.parse(driveText()))`), 'switched on, stored on the device, not in the file');
    await p.ev(`document.querySelector('#settingsDlg').close()`);
    await p.ev(`soundLog.length=0; setTaskCoins('${id}',4); addTask('loud',[0,1])`);
    await p.ev(`moveByIdToCell(state.tasks.find(t=>t.title==='loud').id,'1,1')`);
    const before = await p.ev(`state.coins.balance`);
    await p.ev(`archiveTask('${id}')`); await sleep(120);
    const mid = await p.ev(`({fly:document.querySelectorAll('.coin-fly').length, txt:document.querySelector('#coinsBtn').textContent})`);
    check(mid.fly === 4 && mid.txt === before + ' 🪙', 'four coins in flight, counter still at the old value ' + JSON.stringify(mid));
    await sleep(1200);
    const end = await p.ev(`({fly:document.querySelectorAll('.coin-fly').length, txt:document.querySelector('#coinsBtn').textContent, log:soundLog.join()})`);
    check(end.fly === 0 && end.txt === (before + 4) + ' 🪙', 'coins arrived, counter counted up ' + JSON.stringify(end));
    check(end.log === 'add,move,done,coin,coin,coin,coin', 'sounds for add, move, done and each coin: ' + end.log);
    await p.ev(`soundLog.length=0; undo()`);
    check(await p.ev(`soundLog.join()`) === 'undo', 'undo sound');
    await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await p.ev(`archiveTask('${id}')`); await sleep(80);
    check(await p.ev(`document.querySelectorAll('.coin-fly').length===0 && document.querySelector('#coinsBtn').textContent==='${before + 4} 🪙'`), 'reduced motion: no flight, counter set at once');
    await p.reload();
    check(await p.ev(`soundOn===true && document.querySelector('#soundBtn').textContent==='🔊'`), 'setting kept after reload, toolbar shows 🔊');
    await p.ev(`document.querySelector('#soundBtn').click()`);
    check(await p.ev(`soundOn===false && localStorage.getItem('em-sound')==='0' && document.querySelector('#soundBtn').textContent==='🔇' && document.querySelector('#soundBtn').getAttribute('aria-pressed')==='false'`), 'toolbar button switches off');
    await p.ev(`document.querySelector('#soundBtn').click()`);
    check(await p.ev(`soundOn===true && document.querySelector('#soundBtn').textContent==='🔊'`), 'and on again');
    const q = await open(browser, base, { width: 390, height: 844, mobile: true });
    await q.ev(`buildMobileMenu()`);
    check(await q.ev(`!!document.querySelector('#mobileMenuList [data-mobile-action="sound"]')`), 'phone: sound in the menu');
    await q.ev(`performAction('sound')`);
    check(await q.ev(`soundOn===true`), 'phone: menu switches it on');
    await q.close(); current = p;
    noErrors(p);
  });

  await test('repeat: next dates like Google Calendar', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`({
      daily: nextOccurrence('2026-11-03',{f:'d',n:1}),
      every3: nextOccurrence('2026-11-03',{f:'d',n:3}),
      weekdayFri: nextOccurrence('2026-11-06',{f:'w',n:1,days:[0,1,2,3,4]}),
      biweekly: [nextOccurrence('2026-11-04',{f:'w',n:2,days:[0,2]}), nextOccurrence('2026-11-02',{f:'w',n:2,days:[0,2]})],
      monthEnd: [nextOccurrence('2026-01-31',{f:'m',n:1,md:31}), nextOccurrence('2026-02-28',{f:'m',n:1,md:31})],
      lastFri: nextOccurrence('2026-11-27',{f:'m',n:1,nth:-1,wd:4}),
      firstMon: nextOccurrence('2026-11-02',{f:'m',n:1,nth:1,wd:0}),
      leap: nextOccurrence('2028-02-29',{f:'y',n:1,md:29,mo:2})
    })`);
    check(r.daily === '2026-11-04' && r.every3 === '2026-11-06', 'days ' + JSON.stringify(r));
    check(r.weekdayFri === '2026-11-09', 'weekday after Friday is Monday: ' + r.weekdayFri);
    check(r.biweekly[0] === '2026-11-16' && r.biweekly[1] === '2026-11-04', 'every 2 weeks Mon+Wed: ' + r.biweekly);
    check(r.monthEnd[0] === '2026-02-28' && r.monthEnd[1] === '2026-03-31', 'monthly on the 31st keeps the 31st: ' + r.monthEnd);
    check(r.lastFri === '2026-12-25' && r.firstMon === '2026-12-07', 'nth weekday: ' + r.lastFri + ' ' + r.firstMon);
    check(r.leap === '2029-02-28', 'yearly 29 Feb: ' + r.leap);
  });

  await test('repeat: tick off creates the next entry, it sleeps until its day', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const today=localDateStr();
      addTask('weekly',[0,0]); const t=state.tasks.find(x=>x.title==='weekly'); t.due=today; t.repeat={f:'w',n:1,days:[isoDow(today)]}; renderAllDynamic();
      const id=t.id; archiveTask(id);
      const nt=state.tasks.find(x=>x.title==='weekly');
      const visible=!!document.querySelector('#board .task-card[data-task="'+(nt&&nt.id)+'"]');
      const chip=document.querySelector('#board .planned-chip'); const chipText=chip&&chip.textContent;
      chip&&chip.click();
      const shown=!!document.querySelector('#board .task-card.sleeping[data-task="'+(nt&&nt.id)+'"]');
      const toast=document.querySelector('#toast').textContent;
      undo();
      return {due:nt&&nt.due, want:dAdd(today,7), sleep:nt&&nt.sleep, id:nt&&nt.id, series:id, visible, chipText, shown, toast,
        afterUndo:state.tasks.filter(x=>x.title==='weekly').length, archived:state.archive.some(x=>x.id===id)};
    })()`);
    check(r.due === r.want && r.sleep === r.want, 'next entry one week later, sleeping: ' + JSON.stringify(r));
    check(r.id === r.series + '_' + r.want.replace(/-/g, ''), 'deterministic id');
    check(!r.visible && r.chipText === '+1 geplant' && r.shown, 'hidden, chip shows it: ' + JSON.stringify(r));
    check(r.toast.includes('Nächste Wiederholung'), 'toast names the next date: ' + r.toast);
    check(r.afterUndo === 1 && !r.archived, 'undo restores the original only');
    noErrors(p);
  });

  await test('repeat: late, from completion, end by count or date', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const today=localDateStr(), mk=(title,rep,due)=>{addTask(title,[0,0]);const t=state.tasks.find(x=>x.title===title);t.repeat=rep;t.due=due;return t.id;};
      const next=title=>{const t=state.tasks.find(x=>x.title===title);archiveTask(t.id);const n=state.tasks.find(x=>x.title===title);return n?n.due:null;};
      mk('late daily',{f:'d',n:1},dAdd(today,-10));
      mk('water',{f:'d',n:3,fromDone:true},dAdd(today,-20));
      mk('last one',{f:'d',n:1,left:1},today);
      mk('two left',{f:'d',n:1,left:2},today);
      mk('until',{f:'w',n:1,until:dAdd(today,3)},today);
      const twoLeft=next('two left'), twoLeftRep=state.tasks.find(x=>x.title==='two left').repeat.left;
      return {late:next('late daily'), water:next('water'), last:next('last one'), twoLeft, twoLeftRep, until:next('until'), today};
    })()`);
    check(r.late === await p.ev(`dAdd(localDateStr(),1)`), 'overdue daily continues tomorrow: ' + r.late);
    check(r.water === await p.ev(`dAdd(localDateStr(),3)`), 'from completion: 3 days after today: ' + r.water);
    check(r.last === null, 'left=1: series over');
    check(r.twoLeftRep === 1, 'left counts down');
    check(r.until === null, 'until reached: series over');
    noErrors(p);
  });

  await test('repeat: stacking is a setting of the series, switched from any entry; nothing stacked backwards', async () => {
    const p = await open(browser, base);
    const ids = await p.ev(`(()=>{
      const today=localDateStr();
      addTask('daily',[0,0]); const a=state.tasks.find(x=>x.title==='daily'); a.day=dAdd(today,-8); a.repeat={f:'d',n:1,stack:true};
      leaveExample(); spawnStacked();
      return state.tasks.filter(x=>x.title==='daily').map(x=>x.id);
    })()`);
    const flags = () => p.ev(`state.tasks.filter(x=>x.title==='daily').map(x=>(x.repeat?(x.repeat.stack?'s':'-'):'n')+(x.spawned?'':'H')).join(' ')`);
    check(ids.length === 5 && await flags() === 's s s s sH', 'five stacked, the newest makes the next: ' + await flags());
    // off at an older entry: off for the whole series, the open entries stay
    await p.ev(`openDetail('${ids[1]}')`); await sleep(100);
    await p.ev(`document.querySelector('#dRepeatStack').click()`);
    check(await flags() === '- - - - -H' && await p.ev(`spawnStacked()`) === 0, 'off at an older entry: off everywhere, all five stay: ' + await flags());
    // the pattern changed at an older entry reaches the entry that makes the next
    await p.ev(`(()=>{const s=document.querySelector('#dRepeat');s.value='wd';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    check(await p.ev(`state.tasks.filter(x=>x.title==='daily').every(x=>JSON.stringify(x.repeat.days)==='[0,1,2,3,4]')`), 'pattern holds for the series');
    // on again at an older entry: on everywhere, from today, nothing created for the days before
    await p.ev(`document.querySelector('#dRepeatStack').click()`);
    check(await flags() === 's s s s sH' && await p.ev(`state.tasks.filter(x=>x.title==='daily').every(x=>x.repeat.since===localDateStr())`), 'on at an older entry: on everywhere, from today: ' + await flags());
    // switching on at a task that has been open for days creates nothing and keeps the task
    const oid = await p.ev(`(addTask('open',[1,1]), (()=>{const t=state.tasks.find(t=>t.title==='open');t.day=dAdd(localDateStr(),-10);t.repeat={f:'d',n:1,fromDone:true};return t.id;})())`);
    await p.ev(`closeDetail()`); await p.ev(`openDetail('${oid}')`); await sleep(100);
    await p.ev(`document.querySelector('#dRepeatStack').click()`);
    const on = await p.ev(`({n:state.tasks.filter(x=>x.title==='open').length, there:!!findTask('${oid}'), r:findTask('${oid}')&&findTask('${oid}').repeat})`);
    check(on.n === 1 && on.there && on.r.stack === true && on.r.fromDone === undefined, 'switched on late: one entry, stacking replaces counting from completion: ' + JSON.stringify(on));
    // counting from completion ends stacking
    await p.ev(`(()=>{const s=document.querySelector('#dRepeat');s.value='custom';s.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(100);
    await p.ev(`document.querySelector('#rcFromDone').click()`);
    const fd = await p.ev(`findTask('${oid}').repeat`);
    check(fd.fromDone === true && fd.stack === undefined && fd.since === undefined, 'from completion: stacking off: ' + JSON.stringify(fd));
    // "never" ends the series for all its open entries
    await p.ev(`closeDetail()`); await p.ev(`openDetail('${ids[2]}')`); await sleep(100);
    await p.ev(`(()=>{const s=document.querySelector('#dRepeat');s.value='none';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    check(await flags() === 'nH nH nH nH nH', 'never: the series ends, the entries stay as tasks: ' + await flags());
    noErrors(p);
  });

  await test('repeat: a stacked series survives a moved date', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const today=localDateStr();
      addTask('moved',[0,0]); const a=state.tasks.find(x=>x.title==='moved'); a.day=dAdd(today,-3); a.repeat={f:'d',n:1,stack:true};
      leaveExample(); spawnStacked();
      const all=()=>state.tasks.filter(x=>x.title==='moved');
      const head=all().find(x=>!x.spawned); head.day=dAdd(today,-1);
      spawnStacked(); spawnStacked();
      return {heads:all().filter(x=>!x.spawned).length, n:all().length, same:all().find(x=>!x.spawned)===head};
    })()`);
    check(r.heads === 1 && r.same && r.n === 4, 'the entry with the moved date still makes the next: ' + JSON.stringify(r));
    noErrors(p);
  });

  await test('repeat: stacking keeps at most five open entries, never twice', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const today=localDateStr();
      addTask('hours',[0,0]); const a=state.tasks.find(x=>x.title==='hours'); a.due=dAdd(today,-30); a.repeat={f:'d',n:1,stack:true};
      addTask('report',[0,0]); const b=state.tasks.find(x=>x.title==='report'); b.due=dAdd(today,-35); b.repeat={f:'w',n:1,stack:true};
      leaveExample(); const skipped=spawnStacked(); const again=spawnStacked();
      const dues=title=>state.tasks.filter(x=>x.title===title).map(x=>x.due);
      const hours=dues('hours'), report=dues('report');
      /* a day passes: the new entry comes, the oldest open one gives way */
      const hs=state.tasks.filter(x=>x.title==='hours'), head=hs[4], prev=hs[3];
      state.tasks=state.tasks.filter(x=>x!==head); delete prev.spawned;
      const old=makeNextInstance(hs[0],dAdd(today,-5)); old.spawned=true; state.tasks.splice(state.tasks.indexOf(hs[0]),0,old);
      const nextDay=spawnStacked(), hours2=dues('hours');
      return {skipped, again, hours, report, nextDay, hours2, today, from:dAdd(today,-4)};
    })()`);
    check(r.hours.length === 5 && r.hours[0] === r.from && r.hours[4] === r.today, 'daily: the last 5 days: ' + JSON.stringify(r.hours));
    check(r.report.length === 5 && r.report[4] === r.today, 'weekly: the last 5 weeks: ' + JSON.stringify(r.report));
    check(r.skipped === 25 + 1 + 1 && r.again === 0, 'skipped counted, second run adds nothing: ' + r.skipped + ' ' + r.again);
    check(r.nextDay === 1 && r.hours2.length === 5 && r.hours2[0] === r.from && r.hours2[4] === r.today, 'next day: still 5, oldest gone: ' + JSON.stringify(r.hours2));
    noErrors(p);
  });

  await test('drag onto the bin deletes without a question, undo brings it back', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(async()=>{
      let asked=0; window.confirm=()=>{asked++;return true;};
      leaveExample(); addTask('bin me',[0,0]); renderAllDynamic();
      const id=state.tasks.find(x=>x.title==='bin me').id, card=document.querySelector('.task-card[data-task="'+id+'"]');
      const ev=(type,el)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()}));
      ev('dragstart',card); const shown=getComputedStyle(document.querySelector('#dropTrash')).visibility;
      ev('dragover',document.querySelector('#dropTrash')); const over=document.querySelector('#dropTrash').classList.contains('over');
      ev('drop',document.querySelector('#dropTrash'));
      const gone=!state.tasks.some(x=>x.id===id), archived=state.archive.some(x=>x.id===id);
      undo(); const back=state.tasks.some(x=>x.id===id);
      return {shown, over, gone, archived, back, asked, dragging:document.body.classList.contains('dragging')};
    })()`);
    check(r.shown === 'visible' && r.over, 'bin shown while dragging: ' + JSON.stringify(r));
    check(r.gone && !r.archived && r.asked === 0 && !r.dragging, 'deleted, not archived, no question: ' + JSON.stringify(r));
    check(r.back, 'undo restores it');
    noErrors(p);
  });

  await test('delete in the task detail and in the archive works even when the browser blocks dialogs', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(async()=>{
      window.confirm=()=>false; leaveExample();
      const id=state.tasks[0].id; openDetail(id); document.querySelector('#detailDelete').click();
      const gone=!state.tasks.some(x=>x.id===id), closed=document.querySelector('#detailDrawer').hidden;
      undo(); const back=state.tasks.some(x=>x.id===id);
      archiveTask(id); openArchive(); document.querySelector('[data-archive-delete="'+id+'"]').click();
      const archGone=!state.archive.some(x=>x.id===id);
      return {gone, closed, back, archGone};
    })()`);
    check(r.gone && r.closed && r.back && r.archGone, JSON.stringify(r));
    noErrors(p);
  });

  await test('questions come in the page, never as browser popups; deleting offers undo', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(async()=>{
      let popups=0; window.confirm=window.alert=()=>{popups++;return false;};
      const tick=()=>new Promise(r=>setTimeout(r,50)), dlg=document.querySelector('#askDlg');
      leaveExample(); addTask('keep me',[0,0]); dirty=true;
      // Escape cancels: the matrix stays
      let pr=openExample(); await tick(); const shown=dlg.open, text=document.querySelector('#askText').textContent;
      dlg.dispatchEvent(new Event('cancel')); dlg.close(); await pr; await tick();
      const kept=state.tasks.some(x=>x.title==='keep me');
      // OK twice (unsaved changes, then load the example): the example replaces it
      pr=openExample(); await tick(); document.querySelector('#askOk').click(); await tick(); document.querySelector('#askOk').click(); await pr;
      const replaced=!state.tasks.some(x=>x.title==='keep me');
      // label, archive: gone at once, undo brings them back
      leaveExample(); const lab=state.labels[0].id; deleteLabel(lab); const labGone=!state.labels.some(x=>x.id===lab); undo();
      const labBack=state.labels.some(x=>x.id===lab);
      archiveTask(state.tasks[0].id); const n=state.archive.length; openArchive(); document.querySelector('#archiveClear').click(); const archGone=state.archive.length===0; undo();
      const archBack=n>0 && state.archive.length===n && document.querySelectorAll('#archiveList .archive-item').length===n;
      return {popups, shown, text, kept, replaced, labGone, labBack, archGone, archBack};
    })()`);
    check(r.popups === 0, 'no browser popup: ' + r.popups);
    check(r.shown && r.text.length > 10 && r.kept, 'in-page question, Escape keeps the matrix: ' + JSON.stringify(r));
    check(r.replaced, 'OK goes on');
    check(r.labGone && r.labBack && r.archGone && r.archBack, 'label and archive deleted at once, undo restores: ' + JSON.stringify(r));
    noErrors(p);
  });

  await test('repeat: two devices tick off the same task, merged without a duplicate', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const today=localDateStr(); addTask('shared',[0,0]); const t=state.tasks.find(x=>x.title==='shared'); t.due=today; t.repeat={f:'d',n:1};
      const C=o=>JSON.parse(JSON.stringify(o)), base=C(state);
      archiveTask(t.id); const L=C(state);
      state=C(base); archiveTask(t.id); const R=C(state);
      const m=mergeStates(base,L,R).state;
      return {open:m.tasks.filter(x=>x.title==='shared').length, archived:m.archive.filter(x=>x.title==='shared').length,
        file:(()=>{try{parseFileText(JSON.stringify(m));return true;}catch(e){return e.message;}})()};
    })()`);
    check(r.open === 1 && r.archived === 1 && r.file === true, 'one open, one archived: ' + JSON.stringify(r));
    let bad = false; try { await p.ev(`parseFileText(JSON.stringify({...state,tasks:[{...state.tasks[0],repeat:{f:'x'}}]}))`); } catch (e) { bad = true; }
    check(bad, 'invalid repeat in a file is rejected');
    noErrors(p);
  });

  await test('repeat: set in the task detail, presets and custom', async () => {
    for (const phone of [false, true]) {
      const p = await open(browser, base, phone ? { width: 390, height: 844, mobile: true } : {});
      const id = await p.ev(`(addTask('gym',[0,0]), state.tasks.find(t=>t.title==='gym').id)`);
      await p.ev(`openDetail('${id}')`); await sleep(100);
      const sel = v => p.ev(`(()=>{const s=document.querySelector('#dRepeat');s.value='${v}';s.dispatchEvent(new Event('change'));})()`);
      await sel('wd');
      const r1 = await p.ev(`({rep:JSON.stringify(findTask('${id}').repeat), due:findTask('${id}').due, day:findTask('${id}').day, today:localDateStr(),
        ic:!!document.querySelector('.task-card[data-task="${id}"] .repeat-ic'), stackRow:!document.querySelector('#dRepeatStackRow').hidden,
        dayRow:!document.querySelector('#dDayRow').hidden, note:!document.querySelector('#dDueNote').hidden})`);
      check(r1.rep === '{"f":"w","n":1,"days":[0,1,2,3,4]}' && r1.due === null && r1.day === r1.today && r1.ic && r1.stackRow && r1.dayRow && !r1.note, 'weekday preset, no due date: ' + JSON.stringify(r1));
      await sel('custom'); await sleep(50);
      check(await p.ev(`!document.querySelector('#dRepeatCustom').hidden`), 'custom panel opens');
      await p.ev(`(()=>{const n=document.querySelector('#rcN');n.value='2';n.dispatchEvent(new Event('change'));
        document.querySelector('#rcDays [data-rc-day="5"]').click();
        const e=document.querySelector('#rcEnd');e.value='count';e.dispatchEvent(new Event('change'));})()`);
      const r2 = await p.ev(`JSON.stringify(findTask('${id}').repeat)`);
      check(r2 === '{"f":"w","n":2,"days":[0,1,2,3,4,5],"left":10}', 'custom every 2 weeks + Sat, 10 times: ' + r2);
      check((await p.ev(`document.querySelector('#dRepeat').selectedOptions[0].textContent`)).startsWith('Benutzerdefiniert: Alle 2 Wochen'), 'summary in the select');
      await p.ev(`document.querySelector('#dRepeatStack').click()`);
      check(await p.ev(`findTask('${id}').repeat.stack===true`), 'stack switch');
      await sel('none');
      check(await p.ev(`findTask('${id}').repeat===undefined`), 'repeat removed');
      noErrors(p); await p.close(); current = null;
    }
  });

  await test('repeat: without a due date by default, a set due date repeats at the same distance', async () => {
    const p = await open(browser, base);
    const today = await p.ev(`localDateStr()`);
    const id = await p.ev(`(addTask('plain',[0,0]), state.tasks.find(t=>t.title==='plain').id)`);
    await p.ev(`openDetail('${id}')`); await sleep(100);
    const sel = v => p.ev(`(()=>{const s=document.querySelector('#dRepeat');s.value='${v}';s.dispatchEvent(new Event('change'));})()`);
    const done = tid => p.ev(`(archiveTask('${tid}'), (()=>{const n=state.tasks.find(x=>x.series==='${id}');return n?{id:n.id,due:n.due,day:n.day,sleep:n.sleep,dueIn:n.repeat.dueIn}:null;})())`);
    await sel('d');
    const n1 = await done(id); await sleep(100);
    check(n1 && n1.due === null && n1.day === await p.ev(`dAdd(localDateStr(),1)`) && n1.sleep === n1.day && n1.dueIn === undefined, 'next repeat has no due date either: ' + JSON.stringify(n1));
    // due date two days after the occurrence: shown in the detail and repeated (planned entries shown, as with the chip)
    await p.ev(`(ui.showPlanned=true, renderAllDynamic(), openDetail('${n1.id}'))`); await sleep(100);
    await p.ev(`(()=>{const d=document.querySelector('#dDue');d.value=dAdd('${n1.day}',2);d.dispatchEvent(new Event('change'));})()`);
    const shown = await p.ev(`({dueIn:findTask('${n1.id}').repeat.dueIn, note:document.querySelector('#dDueNote').hidden?'':document.querySelector('#dDueNote').textContent})`);
    check(shown.dueIn === 2 && shown.note.includes('2 Tage nach dem Termin'), 'due distance set and named: ' + JSON.stringify(shown));
    // moving the occurrence moves the due date with it
    await p.ev(`(()=>{const d=document.querySelector('#dDay');d.value=dAdd('${n1.day}',1);d.dispatchEvent(new Event('change'));})()`);
    const moved = await p.ev(`({day:findTask('${n1.id}').day, due:findTask('${n1.id}').due, want:dAdd('${n1.day}',1), wantDue:dAdd('${n1.day}',3), field:document.querySelector('#dDue').value})`);
    check(moved.day === moved.want && moved.due === moved.wantDue && moved.field === moved.wantDue, 'due date follows the occurrence: ' + JSON.stringify(moved));
    const n2 = await done(n1.id);
    check(n2 && n2.due === await p.ev(`dAdd('${n2.day}',2)`) && n2.dueIn === 2, 'next repeat: due 2 days after its day: ' + JSON.stringify(n2));
    // clearing the due date ends it for the following repeats too
    await p.ev(`openDetail('${n2.id}')`); await sleep(100);
    await p.ev(`document.querySelector('#dDueClear').click()`);
    check(await p.ev(`findTask('${n2.id}').repeat.dueIn===undefined && findTask('${n2.id}').due===null && document.querySelector('#dDueNote').hidden`), 'due cleared for the series');
    const n3 = await done(n2.id);
    check(n3 && n3.due === null, 'after clearing: no due date: ' + JSON.stringify(n3));
    // a repeat on a task with a due date counts from today and keeps the distance to the due date: the order of the two fields does not matter
    const did = await p.ev(`(addTask('dated',[0,0]), (()=>{const t=state.tasks.find(t=>t.title==='dated');t.due=dAdd(localDateStr(),3);return t.id;})())`);
    await p.ev(`openDetail('${did}')`); await sleep(100); await sel('w');
    const dated = await p.ev(`({day:findTask('${did}').day, due:findTask('${did}').due, dueIn:findTask('${did}').repeat.dueIn})`);
    check(dated.day === await p.ev(`localDateStr()`) && dated.due === await p.ev(`dAdd(localDateStr(),3)`) && dated.dueIn === 3, 'with a due date: counts from today, due 3 days later: ' + JSON.stringify(dated));
    const nd = await p.ev(`(archiveTask('${did}'), (()=>{const n=state.tasks.find(x=>x.series==='${did}');return n?{due:n.due,day:n.day,sleep:n.sleep}:null;})())`);
    check(nd && nd.day === await p.ev(`dAdd(localDateStr(),7)`) && nd.sleep === nd.day && nd.due === await p.ev(`dAdd(localDateStr(),10)`), 'its next repeat appears 3 days before its due date: ' + JSON.stringify(nd));
    // a due date in the past becomes the date itself
    const pid = await p.ev(`(addTask('late',[0,0]), (()=>{const t=state.tasks.find(t=>t.title==='late');t.due=dAdd(localDateStr(),-2);return t.id;})())`);
    await p.ev(`openDetail('${pid}')`); await sleep(100); await sel('w');
    const late = await p.ev(`({day:findTask('${pid}').day, due:findTask('${pid}').due, dueIn:findTask('${pid}').repeat.dueIn})`);
    check(late.day === late.due && late.dueIn === 0, 'with a due date in the past: counts from it: ' + JSON.stringify(late));
    // the file keeps day and dueIn
    const kept = await p.ev(`(()=>{const s=parseFileText(JSON.stringify(state));const t=s.tasks.find(x=>x.id==='${pid}');return {day:t.day,dueIn:t.repeat.dueIn};})()`);
    check(kept.day === late.day && kept.dueIn === 0, 'saved and loaded: ' + JSON.stringify(kept));
    noErrors(p);
  });

  await test('date fields follow the matrix language or the chosen format, typing works', async () => {
    const p = await open(browser, base);
    const id = await p.ev(`(addTask('date',[0,0]), state.tasks.find(t=>t.title==='date').id)`);
    await p.ev(`(findTask('${id}').due='2026-11-03', openDetail('${id}'))`); await sleep(100);
    const txt = () => p.ev(`document.querySelector('#dDueText').value`);
    check(await txt() === '03.11.2026', 'German: dd.mm.yyyy, not the browser format: ' + await txt());
    const type = v => p.ev(`(()=>{const i=document.querySelector('#dDueText');i.focus();i.value='${v}';i.dispatchEvent(new Event('change'));i.blur();})()`);
    await type('5.12.');
    check(await p.ev(`findTask('${id}').due`) === new Date().getFullYear() + '-12-05', 'typed without year');
    await type('31.2.2026');
    check(await p.ev(`findTask('${id}').due`) === new Date().getFullYear() + '-12-05', 'invalid date ignored');
    check(await txt() === '05.12.' + new Date().getFullYear(), 'invalid text reverted on blur: ' + await txt());
    await p.ev(`setDateFmt('mdy')`);
    check(await txt() === '12/05/' + new Date().getFullYear(), 'chosen format mm/dd/yyyy');
    await type('1/2/27');
    check(await p.ev(`findTask('${id}').due`) === '2027-01-02', 'typed in the chosen format');
    await p.ev(`setDateFmt('ymd')`);
    check(await txt() === '2027-01-02', 'ISO format');
    await p.ev(`setDateFmt('auto'); setLang('en')`); await sleep(50);
    const us = await p.ev(`/^en-US/i.test(navigator.language||'')`);
    check(await txt() === (us ? '01/02/2027' : '02/01/2027'), 'English matrix: browser region decides between mm/dd and dd/mm: ' + await txt());
    await p.ev(`document.querySelector('[data-date-pick="dDue"]').click()`);
    noErrors(p);
  });

  await test('view settings: field names, task font, axis buttons, label filter', async () => {
    const p = await open(browser, base);
    check(await p.ev(`document.querySelectorAll('.ax-origin-btn,.ax-flip-btn').length`) === 0, 'axis buttons hidden by default');
    await p.ev(`setCellNames(false)`);
    check(await p.ev(`[...document.querySelectorAll('.cell-name')].every(e=>e.textContent==='')`), 'field names hidden');
    await p.ev(`setCellNames(true)`);
    check(await p.ev(`[...document.querySelectorAll('.cell-name')].some(e=>e.textContent!=='')`), 'field names back');
    const f100 = await p.ev(`parseFloat(getComputedStyle(document.querySelector('.cell .task-title')).fontSize)`);
    await p.ev(`setTaskFont(140)`);
    const f140 = await p.ev(`parseFloat(getComputedStyle(document.querySelector('.cell .task-title')).fontSize)`);
    check(f140 > f100 * 1.3, `task font grows (${f100} -> ${f140})`);
    await p.ev(`setTaskFont(100)`);
    // long titles wrap (up to 3 lines) and their card grows; short titles keep the one-line card
    const wr = await p.ev(`(()=>{
      const mk=(id,title)=>({...state.tasks[0],id,title,desc:'',cell:[0,0],steps:[],repeat:null,series:undefined,sleep:undefined});
      state.tasks=state.tasks.concat([mk('wS','Short'),mk('wL','A long task title that cannot fit on one line of a quadrant card at all, so it must wrap '.repeat(3))]);
      renderBoard();
      const c=id=>document.querySelector('#board .task-card[data-task="'+id+'"]'), tt=id=>c(id).querySelector('.task-title');
      const lh=parseFloat(getComputedStyle(tt('wL')).lineHeight);
      return {short:c('wS').offsetHeight, long:c('wL').offsetHeight, lines:Math.round(tt('wL').clientHeight/lh), cut:tt('wL').scrollHeight>tt('wL').clientHeight+1};})()`);
    check(wr.lines === 3 && wr.long > wr.short && wr.cut, 'long title wraps to 3 lines, card grows: ' + JSON.stringify(wr));
    check(await p.ev(`document.querySelector('#board .task-card[data-task="wL"]').title`) === '', 'no hover tooltip on a task card, the card shows the title');
    // hovering a task with a description extends the card downward with the description, without shifting the cards below
    const hv = await p.ev(`(async()=>{
      findTask('wS').desc='Call the client\\nbefore noon'; renderBoard();
      const c=()=>document.querySelector('#board .task-card[data-task="wS"]'), next=()=>c().nextElementSibling;
      const y0=next()?.getBoundingClientRect().top;
      c().dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
      await new Promise(r=>setTimeout(r,400));
      const d=document.querySelector('body>.card-desc'), cr=c().getBoundingClientRect(), dr=d&&d.getBoundingClientRect();
      const res={text:d&&d.textContent, below:!!d&&(Math.abs(dr.top-cr.bottom)<3||Math.abs(dr.bottom-cr.top)<3), still:next()?.getBoundingClientRect().top===y0, top:!!d&&getComputedStyle(d).position==='fixed'&&+getComputedStyle(d).zIndex>=10000};
      document.body.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
      res.closed=!document.querySelector('.card-desc');
      document.querySelector('#board .task-card[data-task="wL"]').dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
      await new Promise(r=>setTimeout(r,400));
      const pan=document.querySelector('body>.card-desc');
      res.fullTitle=!!pan&&pan.querySelector('.card-desc-title')?.textContent===findTask('wL').title&&pan.children.length===1;
      document.body.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
      return res;})()`);
    check(hv.text === 'Call the client\nbefore noon' && hv.below && hv.still && hv.top && hv.closed && hv.fullTitle, 'hover shows the description, and the full title of a cut title, next to the card: ' + JSON.stringify(hv));
    const up = await p.ev(`(async()=>{
      const cards=[...document.querySelectorAll('#board .task-card')].sort((a,b)=>a.getBoundingClientRect().bottom-b.getBoundingClientRect().bottom);
      const id=cards.pop().dataset.task; findTask(id).desc='Line\\n'.repeat(25)+'end'; renderBoard();
      const c=document.querySelector('#board .task-card[data-task="'+id+'"]');
      // the window ends 40 px under this card: no room for the panel below it
      Object.defineProperty(window,'innerHeight',{value:Math.round(c.getBoundingClientRect().bottom)+40,configurable:true});
      c.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})); await new Promise(r=>setTimeout(r,400));
      const d=document.querySelector('body>.card-desc'), dr=d.getBoundingClientRect(), cr=c.getBoundingClientRect();
      const res={up:d.classList.contains('up')&&Math.abs(dr.bottom-cr.top)<3, inside:dr.top>=0&&dr.bottom<=innerHeight};
      delete window.innerHeight;
      document.body.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})); return res;})()`);
    check(up.up && up.inside, 'near the bottom of the window the panel opens upward and stays inside the window: ' + JSON.stringify(up));
    await p.ev(`hideAllLabels()`);
    check(await p.ev(`[...document.querySelectorAll('#board .task-card')].filter(e=>e.offsetParent).length`) === 0, 'all hidden');
    await p.ev(`showAllLabels()`);
    check(await p.ev(`[...document.querySelectorAll('#board .task-card')].filter(e=>e.offsetParent).length`) > 0, 'all shown');
    // sort once by label or by coins: stored, drag & drop keeps working, one undo step
    const so = await p.ev(`(()=>{
      const id=state.labels[0].id, cell=[0,0];
      const mk=(title,labels,coins,ask)=>({...state.tasks[0],id:'f'+title,title,cell,labels,coins,coinsAsk:!!ask,repeat:null,series:undefined,sleep:undefined});
      state.tasks=state.tasks.filter(x=>!(x.cell&&x.cell[0]===0&&x.cell[1]===0)).concat([mk('a',[],2),mk('b',[id],1),mk('c',[],8),mk('d',[id],5,true)]);
      renderBoard();
      const shown=()=>[...document.querySelectorAll('#board .cell[data-r="0"][data-c="0"] .task-card .task-title')].map(e=>e.textContent).join('');
      const stored=()=>state.tasks.filter(x=>x.cell&&x.cell[0]===0&&x.cell[1]===0).map(x=>x.title).join('');
      const others=()=>state.tasks.filter(x=>!(x.cell&&x.cell[0]===0&&x.cell[1]===0)).map(x=>x.id).join();
      const o0=others();
      document.querySelector('#labelsMenuBtn').click();
      document.querySelector('#labelsMenuList [data-label-focus="'+id+'"]').click();
      const label=shown()+'/'+stored(), menuClosed=document.querySelector('#labelsMenuList').hidden;
      moveTaskTo('fa','0,0','fb',false); const dragged=shown();
      undo(); undo(); const back=shown();
      setCoinsEnabled(true); sortByCoins(); const coins=shown();
      sortByCoins(-1); const up=shown(); sortByCoins(1);
      labelToTop(id); const both=shown();
      const again=labelToTop(id)===undefined&&shown()===both;
      setCoinsEnabled(false); document.querySelector('#labelsMenuBtn').click();
      const noCoinItem=!document.querySelector('#labelsMenuList [data-label-sort]:not([data-label-sort="due"])'); closeMenus(); setCoinsEnabled(true);
      return {label,menuClosed,dragged,back,coins,up,both,again,noCoinItem,othersKept:others()===o0};
    })()`);
    check(so.label === 'bdac/bdac' && so.menuClosed, 'by label: its tasks on top, stored: ' + JSON.stringify(so));
    check(so.dragged === 'abdc' && so.back === 'abcd', 'drag & drop works after sorting, undo takes it back: ' + JSON.stringify(so));
    check(so.coins === 'cabd' && so.up === 'bacd' && so.both === 'bdca' && so.again, 'by coins up and down, "?" last; label after coins keeps the coin order: ' + JSON.stringify(so));
    check(so.noCoinItem && so.othersKept, 'coins off: no coin sort offered; other cells untouched: ' + JSON.stringify(so));
    noErrors(p);
  });

  await test('phone map: red ! for overdue, orange clock for due soon, also on the Inbox button', async () => {
    const p = await open(browser, base, { width: 390, height: 844, mobile: true });
    const r = await p.ev(`(()=>{
      const day=n=>{const d=new Date();d.setDate(d.getDate()+n);return localDateStr(d);};
      const mk=(id,cell,due)=>({...state.tasks[0],id,title:id,cell,due,labels:[],repeat:null,series:undefined,sleep:undefined,steps:undefined});
      state.tasks=[mk('o',[0,0],day(-1)),mk('o2',[0,0],day(1)),mk('s',[0,1],day(1)),mk('n',[0,2],null),mk('i',null,day(-3))];
      renderMobile();
      const mark=k=>{const b=document.querySelector('[data-pad-cell="'+k+'"]'),m=b&&b.querySelector('.pad-dot');
        if(!m) return {none:true,label:b&&b.getAttribute('aria-label')};
        const r=m.getBoundingClientRect(),br=b.getBoundingClientRect(),cs=getComputedStyle(m);
        return {cls:m.className,text:m.textContent,svg:!!m.querySelector('svg'),w:r.width,inside:r.right<=br.right&&r.top>=br.top,bg:cs.backgroundColor,color:cs.color,label:b.getAttribute('aria-label')};};
      const ib=document.querySelector('#mobileInboxBtn'),im=ib.querySelector('.pad-dot');
      const ir=im&&im.getBoundingClientRect(),ibr=ib.getBoundingClientRect();
      return {over:mark('0,0'),soon:mark('0,1'),none:mark('0,2'),inbox:im?{cls:im.className,inside:ir.right<=ibr.right&&ir.top>=ibr.top,w:ir.width}:null,inboxLabel:ib.getAttribute('aria-label')};
    })()`);
    check(r.over.cls.includes('overdue') && r.over.text === '!' && r.over.w === 15 && r.over.inside && r.over.label.includes(await p.ev(`t('overdue')`)), 'overdue: red ! inside the square ' + JSON.stringify(r.over));
    check(r.soon.cls.includes('soon') && r.soon.svg && r.soon.w === 15 && r.soon.inside && r.soon.label.includes(await p.ev(`t('dueSoon')`)), 'due soon: orange clock ' + JSON.stringify(r.soon));
    check(r.none.none, 'no due date: no mark ' + JSON.stringify(r.none));
    check(r.inbox && r.inbox.cls.includes('overdue') && r.inbox.inside && r.inbox.w === 15 && r.inboxLabel.includes(await p.ev(`t('overdue')`)), 'Inbox button shows the mark inside it ' + JSON.stringify(r.inbox));
    noErrors(p);
  });

  await test('sort by due date: overdue first, no date at the end, other cells untouched, one undo', async () => {
    for (const phone of [false, true]) {
      const p = await open(browser, base, phone ? { width: 390, height: 844, mobile: true } : {});
      const r = await p.ev(`(()=>{
        const cell=[0,0], day=n=>{const d=new Date();d.setDate(d.getDate()+n);return localDateStr(d);};
        const mk=(title,due)=>({...state.tasks[0],id:'s'+title,title,cell,due,labels:[],repeat:null,series:undefined,sleep:undefined,steps:undefined});
        state.tasks=state.tasks.filter(x=>!(x.cell&&x.cell[0]===0&&x.cell[1]===0)).concat([mk('a',null),mk('b',day(5)),mk('c',day(-2)),mk('d',null),mk('e',day(1))]);
        renderBoard();
        const order=()=>state.tasks.filter(x=>x.cell&&x.cell[0]===0&&x.cell[1]===0).map(x=>x.title).join('');
        const others=()=>state.tasks.filter(x=>!(x.cell&&x.cell[0]===0&&x.cell[1]===0)).map(x=>x.id).join(), o0=others();
        ${phone ? `buildMobileMenu(); const item=document.querySelector('#mobileMenuList [data-mobile-action="sortdue"]');`
                : `document.querySelector('#labelsMenuBtn').click(); const item=document.querySelector('#labelsMenuList [data-label-sort="due"]');`}
        if(!item) return {missing:true};
        item.click();
        const sorted=order(), kept=others()===o0;
        undo(); const back=order();
        return {sorted,kept,back};
      })()`);
      check(!r.missing, (phone ? 'phone' : 'desktop') + ': due-date sort offered in the menu');
      check(r.sorted === 'cebad' && r.kept && r.back === 'abcde', (phone ? 'phone' : 'desktop') + ': ' + JSON.stringify(r));
      noErrors(p);
      await p.close();
    }
  });

  await test('nothing saved yet: the status offers Google Drive first', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    check((await p.ev(`document.querySelector('#fileStatus').textContent`)).includes('Noch nicht gespeichert'), 'status says nothing is saved yet');
    await p.ev(`document.querySelector('#fileStatus').click()`);
    check(await p.ev(`!document.querySelector('#storePop').hidden`), 'choice opens');
    check(await p.ev(`document.querySelector('#storePop [data-store-action]').dataset.storeAction`) === 'gdrive', 'Google Drive is the first choice');
    await p.ev(`document.querySelector('[data-store-action=gdrive]').click()`); await sleep(500);
    check(await p.ev(`gdriveMode && document.querySelector('#storePop').hidden`), 'connected from the choice');
    noErrors(p);
  });

  await test('help links to the Google Drive connection', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`openHelp()`);
    check(await p.ev(`!!document.querySelector('#helpList .help-drive')`), 'link in the help');
    await p.ev(`document.querySelector('#helpList .help-drive').click()`); await sleep(600);
    check(await p.ev(`gdriveMode && !document.querySelector('#helpDlg').open`), 'connected from the help, help closed');
    await p.ev(`openHelp()`);
    check(await p.ev(`!document.querySelector('#helpList .help-drive') && document.querySelector('#helpList').textContent.includes('Mit Google Drive synchronisiert')`), 'plain text once connected');
    noErrors(p);
  });

  await test('new device or cleared site data: connecting loads the own matrix, no example tasks mixed in', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`(()=>{const s=JSON.parse(JSON.stringify(state));s.title='Own matrix';s.tasks=[{...s.tasks[0],id:'u1',title:'own 1'},{...s.tasks[1],id:'u2',title:'own 2'}];s.archive=[];
      __drive.files.push({id:'f9',name:'Eisenhower Matrix.matrix.json',version:'5',modifiedTime:new Date().toISOString(),content:JSON.stringify(s)});})()`);
    check(await p.ev(`exampleMode`), 'starts with the example');
    await p.ev(`connectDrive()`); await sleep(800);
    const r = await p.ev(`({title:state.title,tasks:state.tasks.map(t=>t.title),drive:JSON.parse(__drive.files[0].content).tasks.map(t=>t.title),ex:exampleMode})`);
    check(r.title === 'Own matrix' && r.tasks.join() === 'own 1,own 2' && r.drive.join() === 'own 1,own 2' && !r.ex, 'own matrix only: ' + JSON.stringify(r));
    noErrors(p);
  });

  await test('duplicate id: repaired on load, the repeat bug that made it is gone, nothing replaced silently', async () => {
    const p = await open(browser, base);
    // file with the same id open and in the archive (made by the old repeat bug)
    const d = await p.ev(`(()=>{const s=JSON.parse(JSON.stringify(state)); const x=s.tasks[0];
      s.archive.push({id:x.id,title:'old copy',desc:'',due:null,created:x.created,doneAt:new Date().toISOString(),fromCell:x.cell,at:null,labels:[],coins:0});
      const a=parseFileText(JSON.stringify(s)), b=parseFileText(JSON.stringify(s));
      const ids=[...a.tasks,...a.archive].map(t=>t.id);
      return {unique:new Set(ids).size===ids.length, kept:a.tasks.length===s.tasks.length&&a.archive.length===s.archive.length,
        open:a.tasks[0].id===x.id, same:JSON.stringify(b.archive.map(t=>t.id))===JSON.stringify(a.archive.map(t=>t.id))};})()`);
    check(d.unique && d.kept && d.open && d.same, 'duplicate repaired, all entries kept, same on every device: ' + JSON.stringify(d));
    // tomorrow's entry of a daily task, without a date, ticked off today: the next one must not take its id
    const r = await p.ev(`(async()=>{setCoinsEnabled(false);
      const tom=(()=>{const d=new Date();d.setDate(d.getDate()+1);return d.toLocaleDateString('sv');})();
      const id='s_rep_'+tom.replace(/-/g,'');
      state.tasks.push({id,title:'daily',desc:'',due:null,cell:[0,0],at:null,created:new Date().toISOString(),labels:[],coins:0,repeat:{f:'d',n:1},series:'s_rep'});
      await archiveTask(id);
      const ids=[...state.tasks,...state.archive].map(t=>t.id); const next=state.tasks.find(t=>t.series==='s_rep');
      return {unique:new Set(ids).size===ids.length, next:next&&next.id, own:id, valid:(()=>{try{parseFileText(driveText());return true;}catch(e){return e.message;}})()};})()`);
    check(r.unique && r.next && r.next !== r.own && r.valid === true, 'next repeat gets its own id: ' + JSON.stringify(r));
    // an unreadable stored matrix is kept aside, not just replaced by the example
    await p.ev(`localStorage.setItem('em-state','{"format":"eisenhower-matrix","broken":true}')`);
    await p.reload();
    check(await p.ev(`localStorage.getItem('em-state-broken')`) === '{"format":"eisenhower-matrix","broken":true}', 'unreadable stored matrix kept as em-state-broken');
  });

  await test('Drive (emulated): an unreadable local matrix never touches the Drive file', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`connectDrive()`); await sleep(400);
    await p.ev(`state.tasks=[];state.archive=[];commit(()=>{});addTask('mine 1',[0,0]);addTask('mine 2',[1,1])`); await sleep(1500);
    const before = await p.ev(`__drive.files[0].content`);
    check(JSON.parse(before).tasks.map(t=>t.title).join() === 'mine 1,mine 2', 'own matrix in Drive');
    // local copy damaged (e.g. by an old bug), Drive file fine: reload
    await p.ev(`localStorage.setItem('em-state','{"format":"eisenhower-matrix","broken":true}')`);
    await p.reload(); await sleep(1500);
    const r = await p.ev(`({shown:state.tasks.map(t=>t.title).join(), drive:JSON.parse(__drive.files[0].content).tasks.map(t=>t.title).join(), ex:exampleMode, mode:gdriveMode})`);
    check(r.drive === 'mine 1,mine 2', 'Drive file untouched: ' + JSON.stringify(r));
    check(r.shown === 'mine 1,mine 2' && !r.ex && r.mode, 'own matrix loaded from Drive, no example: ' + JSON.stringify(r));
    // a Drive file this version cannot read is never overwritten without a copy
    await p.ev(`(()=>{const f=__drive.files[0];f.content='{"format":"eisenhower-matrix","future":true}';f.version=String(++__drive.ver);})()`);
    await p.ev(`addTask('edit here',[2,2])`); await sleep(1800);
    const k = await p.ev(`({kept:localStorage.getItem('em-drive-broken'), drive:__drive.files[0].content})`);
    check(k.kept === '{"format":"eisenhower-matrix","future":true}' || k.drive === '{"format":"eisenhower-matrix","future":true}', 'unreadable Drive file kept: ' + JSON.stringify(k).slice(0,200));
  });

  await test('phone: help panel fits the visible screen, title and close button not under the browser bar', async () => {
    const p = await open(browser, base, { width: 412, height: 600, mobile: true });
    const r = await p.ev(`(()=>{openHelp();const d=document.querySelector('#helpDlg'),b=d.getBoundingClientRect(),x=document.querySelector('#helpClose').getBoundingClientRect();
      // 100vh on phones counts the space under the browser bar; dialogs must size to the visible part (dvh)
      const rules=[];const walk=l=>{for(const r of l){if(r.selectorText==='dialog'&&r.style.maxHeight)rules.push(r.style.maxHeight);else if(r.cssRules)walk(r.cssRules);}};
      for(const s of document.styleSheets)walk(s.cssRules);
      return {top:b.top,bottom:b.bottom,vh:innerHeight,closeTop:x.top,rules};})()`);
    check(r.top >= 0 && r.bottom <= r.vh && r.closeTop >= 0, 'help inside the screen ' + JSON.stringify(r));
    check(r.rules.length >= 2 && r.rules.every(v => v.includes('dvh')), 'dialog height follows the visible screen (dvh) ' + JSON.stringify(r.rules));
    noErrors(p);
  });

  await test('merge: the order of the device that reordered wins', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{const C=o=>JSON.parse(JSON.stringify(o)),b=C(state),ids=s=>s.tasks.map(t=>t.id).join();
      const rot=s=>{s.tasks.push(s.tasks.shift());return s;}, rev=s=>{s.tasks.reverse();return s;};
      const l1=rot(C(b)), m1=mergeStates(b,l1,C(b)).state;                 // only here
      const r2=rot(C(b)), m2=mergeStates(b,C(b),r2).state;                 // only there
      const l3=rot(C(b)), r3=rev(C(b)), m3=mergeStates(b,l3,r3).state;     // both: remote leads
      const l4=rot(C(b)), r4=C(b); r4.tasks.push({...r4.tasks[0],id:'newR',title:'new there'});
      const m4=mergeStates(b,l4,r4).state;                                 // reorder here, task added there
      return {only_here:ids(m1)===ids(l1), only_there:ids(m2)===ids(r2), both:ids(m3)===ids(r3),
        added:m4.tasks.filter(t=>t.id!=='newR').map(t=>t.id).join()===ids(l4)&&m4.tasks.some(t=>t.id==='newR')};})()`);
    check(r.only_here && r.only_there && r.both && r.added, JSON.stringify(r));
    noErrors(p);
  });

  await test('merge: two devices worked offline', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const C=o=>JSON.parse(JSON.stringify(o)), base=C(state), L=C(base), R=C(base);
      const [t0,t1,t2,t3]=base.tasks.map(t=>t.id);
      L.tasks.push({...C(base.tasks[4]),id:'L_new',title:'only on laptop',mod:'2026-01-02T10:00:00.000Z'});
      R.tasks.push({...C(base.tasks[4]),id:'R_new',title:'only on phone',mod:'2026-01-02T09:00:00.000Z'});
      Object.assign(L.tasks.find(x=>x.id===t0),{title:'laptop title',mod:'2026-01-02T10:05:00.000Z'});
      Object.assign(R.tasks.find(x=>x.id===t0),{title:'phone title',mod:'2026-01-02T09:30:00.000Z'});
      L.tasks=L.tasks.filter(x=>x.id!==t1);                                   // deleted on laptop, untouched on phone
      L.tasks=L.tasks.filter(x=>x.id!==t2); Object.assign(R.tasks.find(x=>x.id===t2),{title:'kept',mod:'2026-01-02T09:00:00.000Z'}); // deleted vs edited
      const d=R.tasks.find(x=>x.id===t3); R.tasks=R.tasks.filter(x=>x.id!==t3); R.archive.unshift({...d,doneAt:'2026-01-02T09:40:00.000Z',fromCell:d.cell,mod:'2026-01-02T09:40:00.000Z'});
      const {state:m,conflicts}=mergeStates(base,L,R), ids=m.tasks.map(x=>x.id), T=id=>m.tasks.find(x=>x.id===id);
      return {conflicts, L:ids.includes('L_new'), R:ids.includes('R_new'), t0:T(t0)?.title, t1:ids.includes(t1),
        t2:T(t2)?.title, t3arch:m.archive.some(x=>x.id===t3), t3task:ids.includes(t3), n:m.tasks.length, nb:base.tasks.length};
    })()`);
    check(r.L && r.R, 'new tasks of both devices kept');
    check(r.t0 === 'laptop title', 'newer edit wins: ' + r.t0);
    check(r.conflicts === 1, 'one conflict expected, got ' + r.conflicts);
    check(!r.t1, 'deleted on one device, untouched on the other: deleted');
    check(r.t2 === 'kept', 'deleted vs edited: edited one kept');
    check(r.t3arch && !r.t3task, 'done on one device: in the archive');
    check(r.n === r.nb + 2 - 1 - 1, `task count ${r.n}`);
  });

  await test('merge: one task changed on two devices, merged field by field', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const C=o=>JSON.parse(JSON.stringify(o)), b=C(state), id=b.tasks[0].id, T=(s,i=id)=>s.tasks.find(x=>x.id===i);
      const lab=b.labels.map(x=>x.id);
      const other=c=>{const o=b.tasks.find(x=>x.cell&&(x.cell[0]!==c[0]||x.cell[1]!==c[1]));return o?o.cell:[1,1];};
      const out={};
      // moved here, text edited there (phone later): both kept, no conflict
      { const L=C(b),R=C(b), to=other(T(b).cell);
        Object.assign(T(L),{cell:to.slice(),at:[0.9,0.9],mod:'2026-01-02T10:00:00.000Z'});
        Object.assign(T(R),{title:'phone text',desc:'phone desc',mod:'2026-01-02T10:05:00.000Z'});
        const m=mergeStates(b,L,R), x=T(m.state);
        out.move=x.cell.join()===to.join()&&x.at.join()==='0.9,0.9'&&x.title==='phone text'&&x.desc==='phone desc'&&m.conflicts===0; }
      // same field on both: the newer wins, one conflict
      { const L=C(b),R=C(b);
        Object.assign(T(L),{title:'laptop',due:'2026-03-01',mod:'2026-01-02T10:10:00.000Z'});
        Object.assign(T(R),{title:'phone',mod:'2026-01-02T10:05:00.000Z'});
        const m=mergeStates(b,L,R), x=T(m.state);
        out.same=x.title==='laptop'&&x.due==='2026-03-01'&&m.conflicts===1; }
      // a label added here, another removed there
      { const B=C(b); T(B).labels=[lab[0]]; const L=C(B),R=C(B);
        T(L).labels=[lab[0],lab[1]]; T(L).mod='2026-01-02T10:00:00.000Z';
        T(R).labels=[]; T(R).title='x'; T(R).mod='2026-01-02T10:05:00.000Z';
        const m=mergeStates(B,L,R), x=T(m.state);
        out.labels=x.labels.join()===lab[1]&&x.title==='x'&&m.conflicts===0; }
      // done there, moved and edited here later: stays done, edit and position go into the archive entry
      { const L=C(b),R=C(b), d=T(R), to=other(d.cell);
        R.tasks=R.tasks.filter(x=>x.id!==id);
        R.archive.unshift({id,title:d.title,desc:d.desc,due:d.due,created:d.created,doneAt:'2026-01-02T09:00:00.000Z',fromCell:d.cell,at:d.at,labels:d.labels,coins:3,mod:'2026-01-02T09:00:00.000Z'});
        Object.assign(T(L),{title:'edited later',cell:to.slice(),at:[0.8,0.8],mod:'2026-01-02T10:00:00.000Z'});
        const m=mergeStates(b,L,R), a=m.state.archive.find(x=>x.id===id);
        out.done=!T(m.state)&&!!a&&a.title==='edited later'&&a.fromCell.join()===to.join()&&a.coins===3&&m.conflicts===0; }
      // done here, edited there: the same from the other side
      { const L=C(b),R=C(b), d=T(L);
        L.tasks=L.tasks.filter(x=>x.id!==id);
        L.archive.unshift({id,title:d.title,desc:d.desc,due:d.due,created:d.created,doneAt:'2026-01-02T09:00:00.000Z',fromCell:d.cell,at:d.at,labels:d.labels,coins:0,mod:'2026-01-02T09:00:00.000Z'});
        Object.assign(T(R),{desc:'from phone',mod:'2026-01-02T10:00:00.000Z'});
        const m=mergeStates(b,L,R), a=m.state.archive.find(x=>x.id===id);
        out.done2=!T(m.state)&&!!a&&a.desc==='from phone'; }
      return out;
    })()`);
    check(r.move, 'moved here, edited there: both kept, no conflict');
    check(r.same, 'same field on both: newer wins, one conflict');
    check(r.labels, 'label added here and removed there: both applied');
    check(r.done && r.done2, 'done on one device, edited on the other: stays done with the edit ' + JSON.stringify(r));
    noErrors(p);
  });

  await test('merge: labels, coins, base missing, identical inputs', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const C=o=>JSON.parse(JSON.stringify(o)), base=C(mergeStates(null,state,state).state);   // normalised example
      base.coins={enabled:true,balance:10,rewards:[],log:[]};
      const L=C(base), R=C(base);
      L.labels[0].name='renamed here'; R.labels.push({id:'l_new',name:'new there',color:'#123456'});
      L.coins.log.push({id:'c1',at:'2026-01-02T10:00:00.000Z',amount:5,text:'a',taskId:null}); L.coins.balance=15;
      R.coins.log.push({id:'c2',at:'2026-01-02T11:00:00.000Z',amount:3,text:'b',taskId:null}); R.coins.balance=13;
      const m=mergeStates(base,L,R).state;
      const u=mergeStates(null,L,R).state;
      const same=mergeStates(base,L,L).state;
      return {label0:m.labels[0].name, newLabel:m.labels.some(l=>l.id==='l_new'), balance:m.coins.balance, logs:m.coins.log.length,
        nullTasks:u.tasks.length, nullLabels:u.labels.length, sameTasks:JSON.stringify(same.tasks)===JSON.stringify(L.tasks)};
    })()`);
    check(r.label0 === 'renamed here' && r.newLabel, 'label rename and new label merged');
    check(r.balance === 18 && r.logs === 2, `coins: base 10 + 5 + 3 = ${r.balance}, logs ${r.logs}`);
    check(r.nullTasks > 0 && r.nullLabels === 3, 'merge without base keeps the union');
    check(r.sameTasks, 'merging identical states changes nothing');
  });

  await test('merge: remote swapped axes or resized, local edits survive', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{
      const C=o=>JSON.parse(JSON.stringify(o)), base=C(state), L=C(base);
      const nt={...C(base.tasks[0]),id:'L_new',title:'new local',mod:'2026-01-02T10:00:00.000Z'}; L.tasks.push(nt);
      const R1=transposeStateCore(C(base)), m1=mergeStates(base,L,R1).state;
      const expect=transposeStateCore(C(L)).tasks.find(t=>t.id==='L_new').cell;
      const R2=resizeStateCore(C(base),4,4,LANG); L.tasks[0]={...L.tasks[0],title:'edited local',mod:'2026-01-02T10:00:00.000Z'};
      const m2=mergeStates(base,L,R2).state;
      return {swapped:m1.swapped, cell:JSON.stringify(m1.tasks.find(t=>t.id==='L_new').cell), expect:JSON.stringify(expect),
        rows:m2.rows, cols:m2.cols, edited:m2.tasks.some(t=>t.title==='edited local')};
    })()`);
    check(r.swapped === true, 'remote swap taken over');
    check(r.cell === r.expect, `new local task in the transposed cell: ${r.cell} vs ${r.expect}`);
    check(r.rows === 4 && r.cols === 4 && r.edited, 'remote resize taken over, local edit kept');
  });

  await test('Google Drive (emulated): connect, autosave, merge with another device, offline', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`connectDrive()`); await sleep(400);
    check(await p.ev(`__drive.files.length`) === 1, 'file created in Drive');
    check(await p.ev(`gdriveMode`) === true, 'Drive mode on');
    await p.ev(`addTask('from this device',[0,0])`); await sleep(1500);
    check(await p.ev(`JSON.parse(__drive.files[0].content).tasks.some(t=>t.title==='from this device')`), 'autosave reached Drive');
    // another device writes in between
    await p.ev(`(()=>{const f=__drive.files[0],s=JSON.parse(f.content);s.tasks.push({...s.tasks[0],id:'other',title:'from the other device',mod:new Date().toISOString()});f.content=JSON.stringify(s);f.version=String(++__drive.ver);})()`);
    await p.ev(`addTask('second here',[1,1])`); await sleep(1500);
    const t = await p.ev(`JSON.parse(__drive.files[0].content).tasks.map(t=>t.title)`);
    check(t.includes('from the other device') && t.includes('second here'), 'both devices merged in Drive: ' + t.join(', '));
    check(await p.ev(`state.tasks.some(t=>t.id==='other')`), 'merged state shown here');
    check(await p.ev(`__drive.confirms`) === 0, 'no question asked');
    // Drive raises the version without a content change: nothing is taken over, undo keeps working
    await p.ev(`addTask('undo me',[2,2])`); await sleep(1500);
    await p.ev(`__drive.files[0].version=String(++__drive.ver)`);
    await p.ev(`drivePull()`); await sleep(300);
    check(await p.ev(`undoStack.length>0 && !document.querySelector('#undo').disabled`), 'history kept after a version-only change (pull)');
    await p.ev(`__drive.files[0].version=String(++__drive.ver)`);
    await p.ev(`addTask('undo me too',[2,2])`); await sleep(1500);
    check(await p.ev(`undoStack.length>1`), 'history kept after a version-only change (save)');
    await p.ev(`document.querySelector('#undo').click()`); await p.ev(`document.querySelector('#undo').click()`); await sleep(1500);
    check(!(await p.ev(`state.tasks.some(t=>/^undo me/.test(t.title))`)), 'undo button removes both tasks');
    check(!(await p.ev(`JSON.parse(__drive.files[0].content).tasks.some(t=>/^undo me/.test(t.title))`)), 'undo reaches Drive');
    // reordering here while Drive raised the version without a content change: the new order stays, no "merged" note
    const ro = await p.ev(`(async()=>{
      const ids=()=>state.tasks.map(t=>t.id).join();
      __drive.files[0].version=String(++__drive.ver);
      const toasts=[]; const tw=window.toast; window.toast=(m,...a)=>{toasts.push(String(m));return tw(m,...a);};
      const a=state.tasks[0].id, last=state.tasks[state.tasks.length-1].id;
      moveTaskTo(a,state.tasks[state.tasks.length-1].cell?state.tasks[state.tasks.length-1].cell.join():'inbox',last,true);
      const want=ids(); await new Promise(r=>setTimeout(r,1500)); window.toast=tw;
      return {kept:ids()===want, drive:JSON.parse(__drive.files[0].content).tasks.map(t=>t.id).join()===want, merged:toasts.some(m=>m.includes(t('gdriveMerged')))};
    })()`);
    check(ro.kept && ro.drive && !ro.merged, 'reorder survives a version-only change, no merge note: ' + JSON.stringify(ro));
    // the other device saves while this one only looks: pulled without writing back
    await p.ev(`(()=>{const f=__drive.files[0],s=JSON.parse(f.content);s.tasks.push({...s.tasks[0],id:'other2',title:'pulled',mod:new Date().toISOString()});f.content=JSON.stringify(s);f.version=String(++__drive.ver);})()`);
    const v0 = await p.ev(`__drive.ver`);
    await p.ev(`drivePull()`); await sleep(300);
    check(await p.ev(`state.tasks.some(t=>t.id==='other2')`), 'change of the other device pulled');
    check(await p.ev(`__drive.ver`) === v0, 'pulling does not write to Drive (no ping-pong)');
    // taking over changes must not interrupt: open detail stays open; while typing nothing is pulled
    const openId = await p.ev(`state.tasks[0].id`);
    await p.ev(`openDetail('${openId}')`); await sleep(200);
    await p.ev(`(()=>{const f=__drive.files[0],s=JSON.parse(f.content);s.tasks.push({...s.tasks[0],id:'other3',title:'quiet',mod:new Date().toISOString()});f.content=JSON.stringify(s);f.version=String(++__drive.ver);})()`);
    await p.ev(`document.querySelector('#search').focus()`);
    await p.ev(`drivePull()`); await sleep(300);
    check(!(await p.ev(`state.tasks.some(t=>t.id==='other3')`)), 'no pull while a field is focused');
    await p.ev(`document.activeElement.blur(); drivePull()`); await sleep(300);
    check(await p.ev(`state.tasks.some(t=>t.id==='other3')`), 'pulled after leaving the field');
    check(await p.ev(`ui.detailId==='${openId}' && !document.querySelector('#detailDrawer').hidden`), 'detail stayed open while taking over changes');
    await p.ev(`closeDetail()`);
    // the other device deletes a task, this one edits something else: the deletion must win
    const gone = await p.ev(`state.tasks[0].id`);
    await p.ev(`(()=>{const f=__drive.files[0],s=JSON.parse(f.content);s.tasks=s.tasks.filter(t=>t.id!=='${gone}');f.content=JSON.stringify(s);f.version=String(++__drive.ver);})()`);
    await p.ev(`addTask('edit after remote delete',[2,0])`); await sleep(1500);
    check(!(await p.ev(`JSON.parse(__drive.files[0].content).tasks.some(t=>t.id==='${gone}')`)), 'deleted on the other device stays deleted in Drive');
    check(!(await p.ev(`state.tasks.some(t=>t.id==='${gone}')`)), 'deleted on the other device disappears here');
    // and the other way round: deleted here, pulled by the other device
    const mine = await p.ev(`state.tasks[1].id`);
    await p.ev(`deleteTask?deleteTask('${mine}'):0`); await sleep(1500);
    check(!(await p.ev(`JSON.parse(__drive.files[0].content).tasks.some(t=>t.id==='${mine}')`)), 'deleted here is deleted in Drive');
    // offline, then back
    await p.ev(`__drive.offline=true; addTask('offline task',[2,2])`); await sleep(1500);
    check(await p.ev(`gdriveStatusState`) === 'offline', 'status offline');
    await p.ev(`__drive.offline=false; window.dispatchEvent(new Event('online'))`); await sleep(800);
    check(await p.ev(`JSON.parse(__drive.files[0].content).tasks.some(t=>t.title==='offline task')`), 'offline change uploaded later');
    // after a restart within the token lifetime: continues by itself
    await p.reload(); await sleep(600);
    check(await p.ev(`gdriveMode&&state.tasks.some(t=>t.title==='offline task')`), 'continued with Drive without a click');
    check(await p.ev(`document.querySelector('#continueBar').hidden && document.querySelector('#syncAlert').hidden`), 'no bar while signed in');
    // lasting connection (token helper configured): an expired token renews itself, no click at all
    if (await p.ev(`!!GDRIVE_TOKEN_URL`)) {
      check(await p.ev(`!!localStorage.getItem('em-gdrive-refresh')`), 'lasting connection stored');
      await p.ev(`localStorage.setItem('em-gdrive-token',JSON.stringify({t:'old',exp:Date.now()-1000}))`);
      await p.reload(); await sleep(800);
      check(await p.ev(`gdriveMode && document.querySelector('#continueBar').hidden`), 'expired token renewed without a click');
      await p.ev(`localStorage.removeItem('em-gdrive-refresh')`);
    } else console.log('      (token helper not configured: lasting-connection check skipped)');
    // token expired: the red bar says so, one click reconnects
    await p.ev(`localStorage.setItem('em-gdrive-token',JSON.stringify({t:'old',exp:Date.now()-1000}))`);
    await p.reload(); await p.ev(`setLang('de')`);
    check(await p.ev(`!document.querySelector('#syncAlert').hidden && !gdriveMode && document.querySelector('#syncAlertText').textContent.includes('getrennt')`), 'red bar after the token expired');
    await p.ev(`document.querySelector('#syncAlertAct').click()`); await sleep(600);
    check(await p.ev(`document.querySelector('#syncAlert').hidden`), 'red bar gone after reconnecting');
    const c = await p.ev(`JSON.stringify({mode:gdriveMode,has:state.tasks.some(t=>t.title==='offline task')})`);
    check(JSON.parse(c).mode && JSON.parse(c).has, 'continued with Drive after one click: ' + c);
    // disconnect forgets the stored sign-in
    await p.ev(`disconnectDrive()`);
    check(await p.ev(`localStorage.getItem('em-gdrive-token')===null && localStorage.getItem('em-gdrive-refresh')===null && !gdriveMode`), 'disconnect clears the stored sign-in');
    noErrors(p);
  });

  await test('missing sync is shown plainly: red bar until it works again', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`connectDrive()`); await sleep(400);
    await p.ev(`SYNC_ALERT_MS=1500`);
    const bar = () => p.ev(`(()=>{const b=document.querySelector('#syncAlert');return b.hidden?null:b.dataset.kind+': '+document.querySelector('#syncAlertText').textContent;})()`);
    check(await bar() === null, 'no bar while synced');
    // typing for a long time is no false alarm: the connection is still checked
    await p.ev(`openDetail(state.tasks[0].id); document.querySelector('#dTitle').focus()`);
    for (let i = 0; i < 3; i++) { await p.ev(`drivePull()`); await sleep(700); }
    await p.ev(`renderSyncAlert()`);
    check(await bar() === null, 'no bar while typing and Drive is reachable');
    await p.ev(`document.activeElement.blur(); closeDetail()`);
    // offline: after the limit the bar shows since when, and goes away when Drive is back
    await p.ev(`__drive.offline=true`);
    for (let i = 0; i < 3; i++) { await p.ev(`drivePull()`); await sleep(700); }
    await p.ev(`addTask('while offline',[0,0])`); await sleep(1500); await p.ev(`renderSyncAlert()`);
    const b1 = await bar();
    check(b1 && b1.startsWith('stale') && /Seit \d\d:\d\d/.test(b1), 'stale bar with time: ' + b1);
    await p.ev(`refreshHeader()`);
    check(!(await p.ev(`document.querySelector('#fileStatus').classList.contains('ok')`)), 'status in the header is not green while not synced');
    await p.ev(`__drive.offline=false`); await p.ev(`document.querySelector('#syncAlertAct').click()`); await sleep(800);
    check(await bar() === null, 'bar gone after trying again');
    check(await p.ev(`JSON.parse(__drive.files[0].content).tasks.some(t=>t.title==='while offline')`), 'offline change uploaded');
    // access revoked at Google: bar at once, disconnect makes it local on purpose
    await p.ev(`clearGdriveToken(); localStorage.removeItem('em-gdrive-refresh'); gdriveStatusState='auth'; refreshHeader()`);
    check((await bar() || '').startsWith('lost'), 'lost bar when signed out');
    await p.ev(`document.querySelector('#syncAlertOff').click()`); await sleep(200);
    check(await bar() === null && !(await p.ev(`gdriveMode`)), 'disconnect hides the bar for good');
    await p.reload(); await sleep(400);
    check(await bar() === null, 'no bar after reload once disconnected');
    noErrors(p);
  });

  await test('two windows, Drive and a local file: the Drive matrix is never replaced by the other window', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`connectDrive()`); await sleep(400);
    await p.ev(`addTask('work task',[0,0])`); await sleep(1500);
    // the other window opens a private file: it writes its own matrix and leaves Drive (as leaveDriveMode does)
    await p.ev(`(()=>{const s=JSON.parse(localStorage.getItem('em-state'));s.tasks=[{...s.tasks[0],id:'priv',title:'private task'}];
      localStorage.setItem('em-writer','other');localStorage.setItem('em-state',JSON.stringify(s));
      localStorage.removeItem('em-gdrive');localStorage.removeItem('em-gdrive-base');})()`);
    await p.ev(`addTask('work 2',[0,0])`); await sleep(1500);
    const st = await p.ev(`JSON.stringify({writer:localStorage.getItem('em-writer')===WIN_ID,conn:!!localStorage.getItem('em-gdrive'),base:!!localStorage.getItem('em-gdrive-base'),
      local:JSON.parse(localStorage.getItem('em-state')).tasks.map(t=>t.title)})`);
    const o = JSON.parse(st);
    check(o.writer && o.conn && o.base && o.local.includes('work 2') && !o.local.includes('private task'), 'this window wrote its whole set again: ' + st);
    await p.reload(); await sleep(800);
    const drive = await p.ev(`JSON.parse(__drive.files[0].content).tasks.map(t=>t.title)`);
    check(await p.ev(`gdriveMode`) && drive.includes('work task') && drive.includes('work 2') && !drive.includes('private task'), 'Drive after the restart: ' + drive.join(', '));
    noErrors(p);
  });

  await test('two windows on the same Drive matrix: a task from the other window survives', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`connectDrive()`); await sleep(400);
    await p.ev(`addTask('here',[0,0])`); await sleep(1500);
    // the other window uploads a new task and stores its merge base
    await p.ev(`(()=>{const f=__drive.files[0],s=JSON.parse(f.content);s.tasks.push({...s.tasks[0],id:'otherwin',title:'other window',mod:new Date().toISOString()});
      f.content=JSON.stringify(s);f.version=String(++__drive.ver);localStorage.setItem('em-gdrive-base',f.content);localStorage.setItem('em-writer','other');})()`);
    await p.ev(`addTask('here 2',[1,1])`); await sleep(1500);
    const t = await p.ev(`JSON.parse(__drive.files[0].content).tasks.map(t=>t.title)`);
    check(t.includes('other window') && t.includes('here') && t.includes('here 2'), 'all tasks in Drive: ' + t.join(', '));
    noErrors(p);
  });

  await test('the same local file in two windows is refused, the last file follows its window', async () => {
    const a = await open(browser, base);
    const b = await browser.page({ ctx: a.ctx });
    await b.goto(base + '?nohelp');
    const H = name => `(await (await navigator.storage.getDirectory()).getFileHandle('${name}',{create:true}))`;
    await a.ev(`(async()=>{fileHandle=${H('a.matrix.json')};})()`);
    check(await b.ev(`(async()=>fileOpenElsewhere(${H('a.matrix.json')}))()`) === true, 'other window reports the file as open');
    check(await b.ev(`(async()=>fileOpenElsewhere(${H('b.matrix.json')}))()`) === false, 'another file is free');
    check(await a.ev(`(async()=>fileOpenElsewhere(${H('a.matrix.json')}))()`) === false, 'own window does not block itself');
    // b saves after a: then a saves again, and the stored last file is a's file
    await b.ev(`addTask('in b',[0,0])`); await sleep(100);
    await a.ev(`addTask('in a',[0,0])`); await sleep(300);
    check(await a.ev(`(async()=>{const h=await idbGetHandle();return !!h&&await h.isSameEntry(fileHandle);})()`), 'last file is the one of the window that saved last');
    check(await a.ev(`JSON.parse(localStorage.getItem('em-state')).tasks.some(t=>t.title==='in a')`), 'local copy of that window');
    noErrors(a); noErrors(b);
  });

  await test('workspace: only its tasks, new tasks get its label, ends when the window closes', async () => {
    const p = await open(browser, base);
    await p.ev(`replaceWithState(blankState())`); await sleep(200);
    const ids = JSON.parse(await p.ev(`(()=>{const w=addLabel('Arbeit'),q=addLabel('Privat');
      addTask('w1',[0,0]);toggleTaskLabel(state.tasks.at(-1).id,w);
      addTask('p1',[0,0]);toggleTaskLabel(state.tasks.at(-1).id,q);
      addTask('both',[1,1]);toggleTaskLabel(state.tasks.at(-1).id,w);toggleTaskLabel(state.tasks.at(-1).id,q);
      addTask('none',[1,1]);return JSON.stringify({w,q});})()`));
    const shown = () => p.ev(`[...document.querySelectorAll('#board .task-card .task-title')].map(e=>e.textContent).sort().join()`);
    check(await shown() === 'both,none,p1,w1', 'all shown before: ' + await shown());
    await p.ev(`setWorkspace('${ids.w}')`); await sleep(100);
    check(await shown() === 'both,w1', 'workspace shows only its tasks: ' + await shown());
    await p.ev(`addTask('new',[2,2])`); await sleep(100);
    check(await p.ev(`state.tasks.at(-1).labels.join()==='${ids.w}'`), 'new task gets the workspace label');
    check(await shown() === 'both,new,w1', 'new task visible');
    check(await p.ev(`!document.querySelector('#workspaceChip').hidden && document.title.includes('Arbeit · ')`), 'chip and window title show the workspace');
    check(await p.ev(`(buildMobileMenu(),[...document.querySelectorAll('#mobileMenuList [data-mobile-action^="ws:"]')].length)`) === 3, 'phone menu offers the workspaces');
    await p.reload(); await sleep(300);
    check(await shown() === 'both,new,w1', 'workspace survives a reload');
    const second = await browser.page({ ctx: p.ctx });
    await second.goto(base + '?nohelp');
    check(await second.ev(`workspaceLabel()===null && document.querySelector('#workspaceChip').hidden`), 'a new window starts without workspace');
    await p.ev(`document.querySelector('#workspaceChip').click()`); await sleep(100);
    check(await shown() === 'both,new,none,p1,w1', 'chip ends the workspace: ' + await shown());
    check(await p.ev(`sessionStorage.getItem('em-workspace')===null`), 'nothing kept');
    await p.ev(`setWorkspace('${ids.q}')`); await p.ev(`deleteLabel('${ids.q}')`); await sleep(100);
    check(await p.ev(`workspaceLabel()===null && document.querySelector('#workspaceChip').hidden`), 'deleting the label ends its workspace');
    noErrors(p); noErrors(second);
  });

  await test('several matrices in Google Drive: new, name follows the title, switch, each keeps its tasks', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await p.ev(`connectDrive()`); await sleep(400);
    await p.ev(`state.title='Privat';commit(()=>{});addTask('private task',[0,0])`); await sleep(1500);
    check(await p.ev(`__drive.files[0].name`) === 'Privat.matrix.json', 'file name follows the title: ' + await p.ev(`__drive.files[0].name`));
    const privId = await p.ev(`gdrive.fileId`);
    await p.ev(`newMatrix()`); await sleep(500);
    check(await p.ev(`__drive.files.length`) === 2 && await p.ev(`gdriveMode && gdrive.fileId!=='${privId}' && state.tasks.length===0`), 'New makes a second, empty matrix in Drive');
    await p.ev(`state.title='Arbeit';commit(()=>{});addTask('work task',[0,0])`); await sleep(1500);
    const workId = await p.ev(`gdrive.fileId`);
    check(await p.ev(`__drive.files.find(f=>f.id==='${workId}').name`) === 'Arbeit.matrix.json', 'second file named after its title');
    await p.ev(`refreshDriveFiles()`); await sleep(200);
    const menu = await p.ev(`[...document.querySelectorAll('#fileDriveList [data-action^="driveOpen:"]')].map(b=>b.textContent.replace('✓','')).sort().join()`);
    check(menu === 'Arbeit,Privat', 'file menu lists both: ' + menu);
    await p.ev(`(buildMobileMenu(),0)`);
    check(await p.ev(`document.querySelectorAll('#mobileMenuList [data-mobile-action^="driveOpen:"]').length`) === 2, 'phone menu lists both');
    await p.ev(`openDriveMatrix('${privId}')`); await sleep(400);
    check(await p.ev(`gdrive.fileId==='${privId}' && state.title==='Privat' && state.tasks.some(t=>t.title==='private task') && !state.tasks.some(t=>t.title==='work task')`), 'switched to Privat: ' + await p.ev(`JSON.stringify({id:gdrive.fileId,priv:'${privId}',title:state.title,tasks:state.tasks.map(t=>t.title),st:gdriveStatusState,dirty,toast:document.querySelector('#toast')?.textContent})`));
    await p.ev(`addTask('private 2',[1,1])`); await sleep(1500);
    const files = JSON.parse(await p.ev(`JSON.stringify(__drive.files.map(f=>({n:f.name,t:JSON.parse(f.content).tasks.map(x=>x.title).sort().join()})))`));
    const by = Object.fromEntries(files.map(f => [f.n, f.t]));
    const pv = (by['Privat.matrix.json'] || '').split(',');
    check(pv.includes('private 2') && pv.includes('private task') && !pv.includes('work task') && by['Arbeit.matrix.json'] === 'work task', 'each file keeps its own tasks: ' + JSON.stringify(by));
    // offline with an unsaved change: switching is refused, nothing is lost
    await p.ev(`__drive.offline=true; addTask('unsaved',[0,0])`); await sleep(1200);
    await p.ev(`openDriveMatrix('${workId}')`); await sleep(300);
    check(await p.ev(`gdrive.fileId==='${privId}' && state.tasks.some(t=>t.title==='unsaved')`), 'no switch while the change is not in Drive');
    await p.ev(`__drive.offline=false; window.dispatchEvent(new Event('online'))`); await sleep(800);
    await p.ev(`openDriveMatrix('${workId}')`); await sleep(400);
    check(await p.ev(`gdrive.fileId==='${workId}' && state.title==='Arbeit'`), 'switch works once saved');
    await p.reload(); await sleep(800);
    check(await p.ev(`gdriveMode && gdrive.fileId==='${workId}' && state.title==='Arbeit'`), 'a restart continues with the matrix open last');
    // delete: to the trash, switch to the other one, undo brings it back
    await p.ev(`refreshDriveFiles()`); await sleep(200);
    check(await p.ev(`!!document.querySelector('#fileDriveList [data-action="driveDelete"]')`), 'delete offered with two matrices');
    await p.ev(`deleteDriveMatrix()`); await sleep(500);
    check(await p.ev(`__drive.files.find(f=>f.id==='${workId}').trashed===true && gdrive.fileId==='${privId}' && state.title==='Privat'`), 'deleted to the trash, switched to Privat');
    await p.ev(`document.querySelector('#toast button')?.click()`); await sleep(600);
    check(await p.ev(`!__drive.files.find(f=>f.id==='${workId}').trashed && gdrive.fileId==='${workId}' && state.title==='Arbeit'`), 'undo restores and opens it');
    // deleted elsewhere (another device or in Drive): this window moves on by itself
    await p.ev(`__drive.files.find(f=>f.id==='${workId}').trashed=true; drivePull()`); await sleep(600);
    check(await p.ev(`gdriveMode && gdrive.fileId==='${privId}'`), 'deleted elsewhere: continues with the other matrix');
    // the only matrix cannot be deleted
    await p.ev(`deleteDriveMatrix()`); await sleep(400);
    check(await p.ev(`gdriveMode && gdrive.fileId==='${privId}' && !__drive.files.find(f=>f.id==='${privId}').trashed`), 'the only matrix stays');
    check(await p.ev(`!document.querySelector('#fileDriveList [data-action="driveDelete"]')`), 'no delete entry with one matrix');
    noErrors(p);
  });

  await test('typing in a task far down a full cell keeps its details open', async () => {
    const p = await open(browser, base);
    await p.ev(`(()=>{for(let i=0;i<30;i++) addTask('fill '+i,[0,0]);})()`); await sleep(200);
    const id = await p.ev(`state.tasks.filter(t=>t.cell&&t.cell[0]===0&&t.cell[1]===0).at(-1).id`);
    await p.ev(`(()=>{const c=document.querySelector('.task-card[data-task="${id}"]');c.closest('.cell-scroll').scrollTop=1e6;})()`); await sleep(100);
    await p.ev(`openDetail('${id}')`); await sleep(150);
    check(await p.ev(`!document.querySelector('#detailDrawer').hidden`), 'details open');
    for (const f of ['#dDesc', '#dTitle']) {
      await p.ev(`(()=>{const e=document.querySelector('${f}');e.focus();e.value+='x';e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150);
      check(await p.ev(`!document.querySelector('#detailDrawer').hidden`), 'details still open after typing in ' + f);
    }
    noErrors(p);
  });

  /* ---------- fixed bugs: each of these failed before its fix ---------- */
  const CL = `const C=o=>JSON.parse(JSON.stringify(o));`;
  const waitFor = async (p, expr, msg) => { for (let i = 0; i < 80; i++) { if (await p.ev(expr)) return; await sleep(100); } throw new Error('timeout: ' + msg); };
  const onDrive = async p => {
    await p.ev(`replaceWithState(blankState(),{})`); await p.ev(`addTask('mine',[0,0])`); await p.ev(`connectDrive()`);
    await waitFor(p, `gdriveMode&&!dirty&&__drive.files.length===1`, 'connected');
  };

  await test('fixed: first edit after opening marks only the edited task as changed', async () => {
    const p = await open(browser, base);
    await p.ev(`replaceWithState(blankState(),{})`); await p.ev(`['A','B','C'].forEach(x=>addTask(x,[0,0]))`); await p.reload();
    const r = await p.ev(`(async()=>{${CL}const b=C(state);await new Promise(r=>setTimeout(r,30));
      const A=b.tasks.find(t=>t.title==='A').id;addTask('new',[1,1]);const l=C(state),r=C(b);r.tasks=r.tasks.filter(t=>t.id!==A);
      return {stamped:b.tasks.filter(t=>l.tasks.find(x=>x.id===t.id).mod!==t.mod).length,merged:mergeStates(b,l,r).state.tasks.map(t=>t.title).sort().join()};})()`);
    check(r.stamped === 0, `untouched tasks marked as changed: ${r.stamped}`);
    check(r.merged === 'B,C,new', 'a task deleted on the other device stays deleted: ' + r.merged);
    noErrors(p);
  });

  await test('fixed: a cancelled Open file or Save as keeps the Drive connection', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await onDrive(p);
    const abort = `async()=>{throw new DOMException('x','AbortError')}`;
    const steps = { 'open cancelled': `window.showOpenFilePicker=${abort};openFile()`, 'save as cancelled': `window.showSaveFilePicker=${abort};saveFileAs()`,
      'open cancelled without file access': `window.showOpenFilePicker=undefined;openFile()`,
      'unreadable file': `window.showOpenFilePicker=async()=>[{getFile:async()=>new File(['nonsense'],'x.json')}];openFile()`,
      'copy downloaded': `window.showSaveFilePicker=undefined;saveFileAs()` };
    for (const [name, js] of Object.entries(steps)) {
      await p.ev(js); await sleep(100);
      check(await p.ev(`gdriveMode&&!!gdrive`), name + ': still connected');
      await p.ev(`addTask(${JSON.stringify('after ' + name)},[0,0])`);
      await waitFor(p, `__drive.files[0].content.includes(${JSON.stringify('after ' + name)})`, name + ': edit reaches Drive');
    }
    // a file really chosen: this window leaves Drive, the Drive file stays as it is
    await p.ev(`window.__w='';window.showSaveFilePicker=async()=>({name:'f.json',createWritable:async()=>({write:async d=>{__w=d;},close:async()=>{}})});saveFileAs()`);
    check(await p.ev(`!gdriveMode&&!!fileHandle&&!dirty&&__w.includes('after copy downloaded')`), 'save as with a file switches to the file');
    check(await p.ev(`driveBaseMem===null`), 'no merge base left behind');
  });

  await test('fixed: connecting never mixes unrelated matrices, it asks', async () => {
    const p = await open(browser, base, { init: DRIVE_MOCK });
    await onDrive(p);
    const own = async () => { await p.ev(`(()=>{disconnectDrive();replaceWithState(blankState(),{});state.title='Private';addTask('PRIVATE',[0,0]);})()`); };
    const files = () => p.ev(`__drive.files.map(f=>JSON.parse(f.content).tasks.map(t=>t.title).join()).join('|')`);
    const answer = async sel => { // the mock answers questions with OK at once: here the button is chosen by the test
      await p.ev(`(()=>{const d=document.querySelector('#askDlg');d.showModal=function(){this.setAttribute('open','');setTimeout(()=>{window.__q=[document.querySelector('#askText').textContent,document.querySelector('#askOk').textContent];this.returnValue='${sel}';this.close('${sel}');},0);};})()`);
      await p.ev(`connectDrive()`); await sleep(500);
    };
    await own(); await answer('');
    check(await files() === 'mine' && !await p.ev(`gdriveMode`) && await p.ev(`state.tasks[0].title`) === 'PRIVATE', 'cancel: nothing changes: ' + await files());
    await answer('ok');
    check(await files() === 'mine|PRIVATE' && await p.ev(`gdriveMode&&gdrive.fileId===__drive.files[1].id`), 'saved as a second matrix: ' + await files());
    await own(); await p.ev(`__drive.files[0].modifiedTime='2099-01-01T00:00:00.000Z'`); await answer('alt');
    check(await files() === 'mine|PRIVATE' && await p.ev(`state.tasks.map(t=>t.title).join()`) === 'mine', 'open the one in Drive: ' + await files());
    // the same matrix is recognised, also when it is not the one changed last
    await p.ev(`openDriveMatrix(__drive.files[1].id)`); await waitFor(p, `state.tasks[0].title==='PRIVATE'`, 'switched');
    await p.ev(`window.__q=null;disconnectDrive();`); await p.ev(`connectDrive()`); await sleep(500);
    check(await p.ev(`window.__q===null&&gdrive.fileId===__drive.files[1].id`), 'reconnects to its own matrix without a question');
  });

  await test('fixed: a repeat ticked off on two devices on different days stays one entry', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(async()=>{${CL}
      const D0=localDateStr(),real=localDateStr;let off=0;localDateStr=d=>d?real(d):dAdd(D0,off);replaceWithState(blankState(),{});
      const out={};
      for(const stack of [false,true]){
        off=0;state.tasks=[];state.archive=[];addTask('R',[0,0]);const x=state.tasks[0];x.day=D0;x.repeat={f:'d',n:1,...(stack?{stack:true}:{})};
        const b=C(state);await archiveTask(x.id);const l=C(state);state=C(b);off=1;await archiveTask(x.id);const r=C(state);
        const m=mergeStates(b,l,r).state,n=mergeStates(b,r,l).state,z=mergeStates(null,l,r).state;
        const s=m=>m.tasks.map(t=>dDiff(D0,t.day)+(t.spawned?'s':'')).sort().join();
        out[stack]=[s(m),s(n),s(z)].join(' ');
      }
      // several entries one device already had open side by side are never removed
      const e=C(state.tasks[0]);delete e.repeat.stack;const two=C(state);two.tasks=[e,{...C(e),id:e.id+'x',day:dAdd(e.day,3)}];const t2=C(two);t2.title='other';
      out.kept=mergeStates(two,two,t2).state.tasks.length;
      return out;})()`);
    check(r.false === '2 2 2', 'without stacking only the newest: ' + r.false);
    check(r.true === '1s,2 1s,2 1s,2', 'with stacking both, one of them continues the series: ' + r.true);
    check(r.kept === 2, 'entries that were open side by side stay');
  });

  await test('fixed: resize or swap on this device survives a merge', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{${CL}const b=C(mergeStates(null,state,state).state),r=C(b);r.tasks[0].title='edited there';r.tasks.push({...C(b.tasks[1]),id:'R_new',title:'new there'});
      const size=resizeStateCore(C(b),4,5,LANG),swap=transposeStateCore(resizeStateCore(C(b),2,3,LANG));
      const f=l=>{const m=mergeStates(b,l,r);return {shape:[m.state.swapped,m.state.rows,m.state.cols].join(),want:[l.swapped,l.rows,l.cols].join(),edit:m.state.tasks.some(t=>t.title==='edited there'),n:m.state.tasks.length-b.tasks.length,conf:m.conflicts,
        labels:JSON.stringify(m.state.rowLabels)===JSON.stringify(l.rowLabels),cells:l.tasks.every(t=>JSON.stringify(m.state.tasks.find(x=>x.id===t.id).cell)===JSON.stringify(t.cell))};};
      const both=mergeStates(b,resizeStateCore(C(b),4,4,LANG),resizeStateCore(C(b),2,2,LANG)).state;
      return {size:f(size),swap:f(swap),both:both.rows};})()`);
    for (const k of ['size', 'swap']) check(r[k].shape === r[k].want && r[k].edit && r[k].n === 1 && r[k].conf === 0 && r[k].labels && r[k].cells, k + ': ' + JSON.stringify(r[k]));
    check(r.both === 2, 'changed on both sides: the one in Drive wins');
  });

  await test('fixed: the offline copy of the app is not replaced by the privacy page', async () => {
    const p = await open(browser, base);
    await p.ev(`navigator.serviceWorker.ready.then(()=>1)`); await p.reload(); await p.goto(base + 'privacy.html'); await sleep(300);
    const r = await p.ev(`(async()=>{const has=async k=>{const x=await caches.match(k);return x?(await x.text()).includes('id="board"'):null;};return {app:await has('./'),privacy:await has('privacy.html')};})()`);
    check(r.app === true, 'the app page is still the app'); check(r.privacy === false, 'the privacy page has its own copy');
  });

  await test('fixed: coins are paid once for one task, undo takes them back also after a sync', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(async()=>{${CL}replaceWithState(blankState(),{});setCoinsEnabled(true);addTask('T',[0,0]);const id=state.tasks[0].id;setTaskCoins(id,5);
      const o={},b0=C(state),other=s=>{const x=C(s);x.title='other';return x;},bal=m=>m.state.coins.balance+'/'+m.state.coins.log.length;
      await archiveTask(id);const l=C(state);state=C(b0);await archiveTask(id);o.twice=bal(mergeStates(b0,l,C(state)));
      const b=C(state);undo();o.undone=bal(mergeStates(b,C(state),other(b)));
      await archiveTask(id);o.again=bal(mergeStates(b,C(state),other(b)));
      restoreArchive(id);const back=C(state);await archiveTask(id);o.restored=bal(mergeStates(b,C(state),other(b)));o.ids=new Set(state.coins.log.map(x=>x.id)).size;
      // entries that only fell out of the full log are not taken back
      const full=C(b);full.coins.log=Array.from({length:MAX_COIN_LOG},(_,i)=>({id:'n'+i,at:new Date(Date.UTC(2020,0,1)+i*1000).toISOString(),amount:1,text:'',taskId:null}));full.coins.balance=MAX_COIN_LOG;
      const fl=C(full);fl.coins.log=fl.coins.log.slice(1).concat({id:'z',at:'2026-01-01T00:00:00.000Z',amount:1,text:'',taskId:null});fl.coins.balance++;
      o.full=bal(mergeStates(full,fl,other(full)));return o;})()`);
    check(r.twice === '5/1', 'ticked on two devices: ' + r.twice);
    check(r.undone === '0/0', 'undone after the sync: ' + r.undone);
    check(r.again === '5/1', 'undone and ticked again: ' + r.again);
    check(r.restored === '5/3' && r.ids === 3, 'restored and ticked again: ' + r.restored);
    check(r.full === '2001/2000', 'full log: ' + r.full);
  });

  await test('fixed: a series goes on after several ticks on one day and after deleting its newest stacked entry', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(async()=>{replaceWithState(blankState(),{});const D0=localDateStr(),real=localDateStr;let off=0;localDateStr=d=>d?real(d):dAdd(D0,off);
      addTask('R',[0,0]);state.tasks[0].day=D0;state.tasks[0].repeat={f:'d',n:1,fromDone:true};const days=[];
      for(let i=0;i<5&&state.tasks[0];i++){days.push(dDiff(D0,state.tasks[0].day));await archiveTask(state.tasks[0].id);}
      state.tasks=[];state.archive=[];addTask('S',[0,0]);const x=state.tasks[0];x.day=dAdd(D0,-2);x.repeat={f:'d',n:1,stack:true,left:9};checkRepeats();
      const show=()=>state.tasks.map(t=>dDiff(D0,t.day)+(t.spawned?'s':'')).join();const o={days:days.join(),before:show()};
      deleteTask(state.tasks.find(t=>!t.spawned).id);checkRepeats();o.deleted=show();off=1;checkRepeats();o.next=show();o.left=state.tasks.at(-1).repeat.left;
      for(const t of [...state.tasks].reverse())deleteTask(t.id);off=5;checkRepeats();o.end=show();return o;})()`);
    check(r.days === '0,1,2,3,4', 'counted from completion: ' + r.days);
    check(r.before === '-2s,-1s,0' && r.deleted === '-2s,-1', `deleted entry does not come back: ${r.before} -> ${r.deleted}`);
    check(r.next === '-2s,-1s,1' && r.left === 6, `next day continues: ${r.next}, left ${r.left}`);
    check(r.end === '', 'all entries deleted: the series is over');
  });

  await test('fixed: merging more labels or steps than allowed keeps the merge', async () => {
    const p = await open(browser, base);
    const r = await p.ev(`(()=>{${CL}const b=C(state),l=C(b),r=C(b);const f=(s,k)=>{while(s.labels.length<MAX_LABELS)s.labels.push({id:k+s.labels.length,name:k,color:'#123456'});s.tasks[0].steps=Array.from({length:40},(_,i)=>({id:k+i,title:k,coins:0}));};
      f(l,'a');f(r,'b');r.tasks[1].title='edited there';const m=mergeStates(b,l,r);return {labels:m.state.labels.length,steps:m.state.tasks[0].steps.length,edit:m.state.tasks[1].title,conf:m.conflicts>0};})()`);
    check(r.labels === 50 && r.steps === 50 && r.edit === 'edited there' && r.conf, JSON.stringify(r));
  });

  await browser.send('Browser.close').catch(() => {});
  await Promise.race([new Promise(r => chrome.proc.once('exit', r)), sleep(3000)]);
  chrome.proc.kill(); srv.close();
  // Chrome may still flush its profile for a moment: cleaning up must never fail the run
  if (!process.env.KEEP) { try { fs.rmSync(chrome.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
