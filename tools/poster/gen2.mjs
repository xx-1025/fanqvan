// 展板海报生成器：3200×8000 px = 800×2000 mm（1px = 0.25mm，约 101.6 dpi）
// 用法：node tools/poster/gen.mjs
// 产出：桌面 饭圈-展板-800x2000mm-设计版.png（风格实验版）
//
// 改文案直接编辑本目录的 poster2.html；改完跑一遍即可。
// 字体不放进仓库（17MB），运行时从系统字体目录读。
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { homedir } from 'node:os';

const ROOT = 'C:/Users/user/Desktop/fanqvan/tools/poster/';
const FONT = 'C:/Windows/Fonts/NotoSansSC-VF.ttf';
const OUT = 'C:/Users/user/Desktop/饭圈-展板-800x2000mm-设计版.png';
const TMP = 'C:/Users/user/Desktop/fanqvan/.workbuddy/tmp/poster2/';
const PORT = 8223;
const MIME = { '.html': 'text/html; charset=utf-8', '.ttf': 'font/ttf', '.webp': 'image/webp', '.png': 'image/png' };

const srv = createServer(async (req, res) => {
  const name = req.url.replace(/^\//, '').split('?')[0] || 'poster2.html';
  const p = name === 'NotoSansSC-VF.ttf' ? FONT : ROOT + name;
  try {
    const buf = await readFile(p);
    res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch (e) { res.writeHead(404); res.end('no'); }
});
await new Promise(r => srv.listen(PORT, r));

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const DPORT = 9372;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
mkdirSync(TMP + '_edge', { recursive: true });
const child = spawn(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--force-device-scale-factor=1',
  '--remote-debugging-port=' + DPORT, '--user-data-dir=' + TMP + '_edge',
  '--window-size=3200,8000', 'http://127.0.0.1:' + PORT + '/poster2.html']);

async function waitList() {
  for (let i = 0; i < 60; i++) {
    try { const j = await (await fetch('http://127.0.0.1:' + DPORT + '/json/list')).json(); const p = j.find(t => t.type === 'page'); if (p) return p; } catch (e) {}
    await sleep(300);
  }
  throw new Error('no devtools');
}
const page = await waitList();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const waiters = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } };
function send(method, params) { const i = ++id; ws.send(JSON.stringify({ id: i, method, params: params || {} })); return new Promise(r => waiters.set(i, r)); }
async function ev(expression) { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result && r.result.result && r.result.result.value; }

await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 3200, height: 8000, deviceScaleFactor: 1, mobile: false });
await ev(`(async()=>{ await document.fonts.ready; return 1; })()`);
await sleep(1800);

// 排版自检：字体、图片、各区块位置
console.log(await ev(`(()=>{
  const r=[];
  r.push('fonts:'+document.fonts.size);
  r.push('h1:'+document.querySelector('h1').getBoundingClientRect().height.toFixed(0));
  const st=document.querySelector('.stage').getBoundingClientRect();
  r.push('stage:'+st.top.toFixed(0)+'/'+st.height.toFixed(0));
  const rd=document.querySelector('.red').getBoundingClientRect();
  r.push('red:'+rd.top.toFixed(0));
  r.push('loc_bottom:'+document.querySelector('.red .loc').getBoundingClientRect().bottom.toFixed(0));
  r.push('imgs:'+[...document.images].map(i=>i.naturalWidth).join(','));
  // 溢出检查：任何元素右边缘超页宽
  const over=[...document.querySelectorAll('body *')].filter(e=>{const b=e.getBoundingClientRect();return b.width>0&&(b.right>3201||b.left<-1);}).map(e=>e.className||e.tagName);
  r.push('overflow:'+(over.length?over.join('/'):'none'));
  return r.join(' | ');
})()`));

const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 3200, height: 8000, scale: 1 } });
writeFileSync(TMP + 'poster_raw.png', Buffer.from(shot.result.data, 'base64'));

child.kill(); srv.close();

// 转 RGB 后另存（截图本身带 alpha）
const { execFileSync } = await import('node:child_process');
execFileSync('python', ['-c', `
from PIL import Image
im=Image.open(r'${TMP}poster_raw.png').convert('RGB')
im.save(r'${OUT}', optimize=True)
print('saved', im.size)
`], { stdio: 'inherit' });
process.exit(0);
