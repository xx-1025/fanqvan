/**
 * Q版男孩视频 → 透明序列帧
 *
 * 用法：node tools/kid_cutout.mjs
 * 依赖：Node 22 + 本机 Edge/Chrome（零 npm 包）。
 * 输入：桌面的 mp4（路径见 VPATH）
 * 输出：.workbuddy/tmp/kid-frames/f_000.webp ...（121 帧，360×360 透明 WebP）
 *
 * 抠图算法（踩过的坑记在这里）：
 *  1. 背景是逐行渐变的中性灰（R≈G≈B），人物是暖色（R-B 明显为正）——
 *     单用颜色阈值会把白T恤的浅色区域抠出洞，所以必须加连通性。
 *  2. 从画面四边 floodfill「中性灰」，只把和边缘连通的当背景；
 *     被描边包住的人物内部浅色自动保留。
 *  3. 前景取最大连通块，滤掉「豆包」水印和地面噪点碎块。
 *  4. 手和脸/手臂之间的三角区也是背景色，但被人物围住、和边缘不连通，
 *     第 2 步的 floodfill 进不去，会残留在立绘上（深底上是一块浅灰）。
 *     再挖一次「内部中性灰洞」（连通块>=400px），T恤 R-B=+23 不会被误挖。
 *  5. 关键：深色背景下，抗锯齿边缘那圈「半灰半人物」的像素会变成明显浅色毛边，
 *     白底上看不出来。用 alpha matting 救不回来（取内侧邻居当 F 时它已被污染），
 *     最终靠**腐蚀 2px**砍掉整圈污染像素——卡通厚涂线条够粗，掉 2px 无感。
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

delete process.env.HTTP_PROXY; delete process.env.HTTPS_PROXY;
delete process.env.http_proxy; delete process.env.https_proxy;

const PORT = 9361, HTTP_PORT = 9362;
const VPATH = process.env.KID_VIDEO || 'C:/Users/user/Desktop/Q版动漫男角色透明背景动作视频生成.mp4';
const OUT = process.env.KID_OUT || '.workbuddy/tmp/kid-frames';
const FPS = 8, DUR = 15.07, SIZE = 360, ERODE = 2;
const N = Math.round(FPS * DUR);

fs.mkdirSync(OUT, { recursive: true });
const srv = http.createServer((q, s) => {
  if (q.url === '/v.mp4') {
    const st = fs.statSync(VPATH);
    const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || '');
    if (m) {
      const a = +m[1], b = m[2] ? +m[2] : st.size - 1;
      s.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
      fs.createReadStream(VPATH, { start: a, end: b }).pipe(s);
    } else {
      s.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
      fs.createReadStream(VPATH).pipe(s);
    }
  } else { s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); s.end('<!doctype html><body></body>'); }
});
srv.listen(HTTP_PORT, '127.0.0.1');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kidcut-'));
const browser = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
].find((p) => fs.existsSync(p));
if (!browser) throw new Error('找不到 Edge/Chrome');
const child = spawn(browser, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--mute-audio',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'
], { stdio: 'ignore' });

let ws, id = 0; const pending = new Map();
function send(m, p) { const i = ++id; ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); return new Promise((res, rej) => pending.set(i, { res, rej })); }
async function ev(e) {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception));
  return r.result && r.result.value;
}
async function waitJson(u) { for (let i = 0; i < 60; i++) { try { const r = await fetch(u); if (r.ok) return await r.json(); } catch (e) {} await sleep(250); } throw new Error('devtools 未就绪'); }

try {
  const list = await waitJson(`http://127.0.0.1:${PORT}/json/list`);
  ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${HTTP_PORT}/` }); await sleep(800);

  const jobs = await ev(`(async () => {
    const v = document.createElement('video');
    v.src = '/v.mp4'; v.muted = true; v.playsInline = true;
    await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('视频加载失败')); });
    const SRCW = v.videoWidth, SRCH = v.videoHeight;
    const SIZE = ${SIZE}, N = ${N}, FPS = ${FPS}, ERODE = ${ERODE};

    function cutAndScale(cv) {
      const W = cv.width, H = cv.height, Npx = W * H;
      const x = cv.getContext('2d');
      const S = x.getImageData(0, 0, W, H).data;
      // 1) 候选背景 = 中性灰
      const cand = new Uint8Array(Npx);
      for (let p = 0; p < Npx; p++) {
        const i = p * 4, r = S[i], g = S[i + 1], b = S[i + 2];
        if (r - b <= 16 && r - b >= -16 && Math.abs(r - g) <= 12) cand[p] = 1;
      }
      // 2) 边缘 floodfill
      const bgc = new Uint8Array(Npx), st = [];
      for (let xx = 0; xx < W; xx++) { st.push(xx); st.push((H - 1) * W + xx); }
      for (let yy = 0; yy < H; yy++) { st.push(yy * W); st.push(yy * W + W - 1); }
      while (st.length) {
        const p = st.pop(); if (bgc[p] || !cand[p]) continue; bgc[p] = 1;
        const px = p % W, py = (p / W) | 0;
        if (px > 0) st.push(p - 1); if (px < W - 1) st.push(p + 1);
        if (py > 0) st.push(p - W); if (py < H - 1) st.push(p + W);
      }
      // 3) 最大连通块
      const lab = new Int32Array(Npx).fill(-1), sizes = [];
      for (let p = 0; p < Npx; p++) {
        if (bgc[p] || lab[p] >= 0) continue;
        const cid = sizes.length; let sz = 0; const s2 = [p]; lab[p] = cid;
        while (s2.length) {
          const q = s2.pop(); sz++;
          const px = q % W, py = (q / W) | 0, nb = [];
          if (px > 0) nb.push(q - 1); if (px < W - 1) nb.push(q + 1);
          if (py > 0) nb.push(q - W); if (py < H - 1) nb.push(q + W);
          for (const r of nb) if (!bgc[r] && lab[r] < 0) { lab[r] = cid; s2.push(r); }
        }
        sizes.push(sz);
      }
      let big = 0; for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[big]) big = i;
      let fg = new Uint8Array(Npx);
      for (let p = 0; p < Npx; p++) if (!bgc[p] && lab[p] === big) fg[p] = 1;
      // 4) 挖掉人物内部的「背景洞」：手和脸/手臂之间的三角区是背景色，
      //    但被人物围住、和画面边缘不连通，floodfill 进不去，会残留在立绘上。
      //    判据：前景 + 中性灰(R-B<=16,|R-G|<=12) + 连通块>=400px。
      //    白T恤 R-B=+23、皮肤 +30~70，不会被误挖。
      const holeCand = new Uint8Array(Npx);
      for (let p = 0; p < Npx; p++) {
        if (!fg[p]) continue;
        const i = p * 4, r = S[i], g = S[i + 1], b = S[i + 2];
        if (r - b <= 16 && r - b >= -16 && Math.abs(r - g) <= 12) holeCand[p] = 1;
      }
      const hlab = new Int32Array(Npx).fill(-1), hsizes = [];
      for (let p = 0; p < Npx; p++) {
        if (!holeCand[p] || hlab[p] >= 0) continue;
        const cid = hsizes.length; let sz = 0; const s2 = [p]; hlab[p] = cid;
        while (s2.length) {
          const q = s2.pop(); sz++;
          const px = q % W, py = (q / W) | 0, nb = [];
          if (px > 0) nb.push(q - 1); if (px < W - 1) nb.push(q + 1);
          if (py > 0) nb.push(q - W); if (py < H - 1) nb.push(q + W);
          for (const r of nb) if (holeCand[r] && hlab[r] < 0) { hlab[r] = cid; s2.push(r); }
        }
        hsizes.push(sz);
      }
      for (let cid = 0; cid < hsizes.length; cid++) {
        if (hsizes[cid] < 400) continue;
        for (let p = 0; p < Npx; p++) if (hlab[p] === cid) fg[p] = 0;
      }
      // 5) 腐蚀 ERODE 像素，砍掉深色底上会显形的浅色毛边
      for (let r = 0; r < ERODE; r++) {
        const nx = new Uint8Array(Npx);
        for (let yy = 1; yy < H - 1; yy++) for (let xx = 1; xx < W - 1; xx++) {
          const p = yy * W + xx;
          if (fg[p] && fg[p - 1] && fg[p + 1] && fg[p - W] && fg[p + W]) nx[p] = 1;
        }
        fg = nx;
      }
      const o = x.createImageData(W, H), O = o.data;
      for (let p = 0; p < Npx; p++) {
        const i = p * 4;
        if (!fg[p]) { O[i + 3] = 0; continue; }
        O[i] = S[i]; O[i + 1] = S[i + 1]; O[i + 2] = S[i + 2]; O[i + 3] = 255;
      }
      x.putImageData(o, 0, 0);
      // 缩到 SIZE×SIZE（保持透明）
      const sc = document.createElement('canvas'); sc.width = SIZE; sc.height = SIZE;
      const sx = sc.getContext('2d'); sx.imageSmoothingQuality = 'high';
      sx.drawImage(cv, 0, 0, SIZE, SIZE);
      return sc.toDataURL('image/webp', 0.9).split(',')[1];
    }

    const out = [];
    for (let k = 0; k < N; k++) {
      const t = Math.min(v.duration - 0.02, k / FPS);
      v.currentTime = t;
      await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
      const c = document.createElement('canvas'); c.width = SRCW; c.height = SRCH;
      c.getContext('2d').drawImage(v, 0, 0);
      out.push({ k, t: +t.toFixed(3), webp: cutAndScale(c) });
    }
    return { w: SRCW, h: SRCH, frames: out };
  })()`);
  console.log('视频', `${jobs.w}x${jobs.h}`, '帧数', jobs.frames.length);
  jobs.frames.forEach((f) => fs.writeFileSync(path.join(OUT, `f_${String(f.k).padStart(3, '0')}.webp`), Buffer.from(f.webp, 'base64')));
  const total = jobs.frames.reduce((a, f) => a + f.webp.length * 3 / 4, 0);
  console.log('输出', OUT, `~${Math.round(total / 1024)}KB`);
} catch (e) { console.error('失败', e.message); process.exitCode = 1; }
finally { try { ws && ws.close(); } catch (e) {} try { child.kill(); } catch (e) {} try { srv.close(); } catch (e) {} }
