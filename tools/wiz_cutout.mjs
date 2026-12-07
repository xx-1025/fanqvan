/**
 * 小魔法师视频 → 透明序列帧（第二只序列帧角色）
 *
 * 用法：
 *   node tools/wiz_cutout.mjs                 # 出全部帧
 *   node tools/wiz_cutout.mjs --check 0 30    # 只出指定帧的检查图（深底 / 浅底各一张）
 *
 * 依赖：Node 22 + 本机 Edge/Chrome（零 npm 包）。
 *
 * 和上一个男孩（kid_cutout.mjs）的区别 —— 这一只**不能**只靠「中性灰」判背景：
 *   男孩穿白 T 恤、皮肤暖，中性灰阈值很安全；
 *   魔法师是**全深色**（黑帽、黑斗篷、深棕裤），R≈G≈B，按色相判会把整个人当背景掏空。
 *   所以这一只的第一判据是**亮度**：背景是 202~250 的浅灰，人物最亮的地方是脸和火，
 *   斗篷/帽子都在 90 以下。取「中性灰 + 足够亮」当背景候选，深色人物就掉不出去。
 *
 * 其余四坑同前（白/浅色衣物、内部洞、水印碎块、深底露毛边）：
 *  1. 画面是浅灰渐变 + 圆角卡片，卡片内和外都是中性灰，floodfill 一起吃掉，正好；
 *  2. 只把和画面四边连通的中性亮像素当背景（边缘 floodfill），描边围住的浅色保住；
 *  3. 前景取最大连通块，滤掉左上角「豆包AI生成」水印和火星碎点；
 *  4. 手与身体之间的三角区是背景色但被围住，floodfill 进不去 → 再挖一次「内部亮洞」；
 *  5. 深色底下，抗锯齿那圈「半灰半人物」的浅色像素会变成明显毛边，腐蚀 2px 砍掉。
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

delete process.env.HTTP_PROXY; delete process.env.HTTPS_PROXY;
delete process.env.http_proxy; delete process.env.https_proxy;

const VPATH = process.env.WIZ_VIDEO || 'C:/Users/user/Desktop/Q版动漫男角色透明背景动作视频.mp4';
const OUT = process.env.WIZ_OUT || '.workbuddy/tmp/wiz-frames';
const FPS = 8, DUR = 15.07, SIZE = 360, ERODE = 2;
/* 背景亮度的下限：卡片最暗处实测 200 左右，人物最亮处（脸）是暖色，靠色相再挡一层。
   190 是留了安全余量的值——把阈值再往下压就会开始吃帽子上的高光。 */
const BG_LUM = 190;
const N = Math.round(FPS * DUR);

const argv = process.argv.slice(2);
const checkIdx = argv[0] === '--check' ? argv.slice(1).map(Number) : null;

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
srv.listen(9374, '127.0.0.1');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wizcut-'));
const browser = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
].find((p) => fs.existsSync(p));
if (!browser) throw new Error('找不到 Edge/Chrome');
const child = spawn(browser, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--mute-audio',
  '--remote-debugging-port=9373', `--user-data-dir=${profile}`, 'about:blank'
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
  const list = await waitJson('http://127.0.0.1:9373/json/list');
  ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:9374/' }); await sleep(800);

  const jobs = await ev(`(async () => {
    const v = document.createElement('video');
    v.src = '/v.mp4'; v.muted = true; v.playsInline = true;
    await new Promise((r, j) => { v.onloadedmetadata = r; v.onerror = () => j(new Error('视频加载失败')); });
    const SRCW = v.videoWidth, SRCH = v.videoHeight;
    const SIZE = ${SIZE}, ERODE = ${ERODE}, BG_LUM = ${BG_LUM};
    const CHECK = ${JSON.stringify(checkIdx)};

    function cutAndScale(cv, wantCheck) {
      const W = cv.width, H = cv.height, Npx = W * H;
      const x = cv.getContext('2d');
      const S = x.getImageData(0, 0, W, H).data;
      /* 背景参考色：四个角平均。不用写死 244 —— 换一版视频、换个导出色温就不一样了。
         角上永远是背景（人物站在中间），这是这张画唯一能确定的事。 */
      const bgRef = [0, 0, 0];
      [[2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3]].forEach((pt) => {
        const i = (pt[1] * W + pt[0]) * 4;
        bgRef[0] += S[i] / 4; bgRef[1] += S[i + 1] / 4; bgRef[2] += S[i + 2] / 4;
      });
      // 1) 背景候选 = 「接近背景色」 或 「中性灰且够亮」
      const cand = new Uint8Array(Npx);
      let candN = 0;
      for (let p = 0; p < Npx; p++) {
        const i = p * 4, r = S[i], g = S[i + 1], b = S[i + 2];
        const lum = Math.max(r, g, b);
        /* 两种背景都要进去：
           ① 偏灰的卡片底（202~250，几乎无色偏）；
           ② 火苗打亮的那圈**暖白**光晕（240 上下、R-B 能到 20+）。
              只按「中性灰」判，这圈光晕会被当成人物留下，深底上就是一块白斑。
              皮肤 R-B≈74、火心虽白但被橙色包着（floodfill 进不去），都不会被误吃。 */
        if (Math.abs(r - bgRef[0]) <= 34 && Math.abs(g - bgRef[1]) <= 34 && Math.abs(b - bgRef[2]) <= 34) { cand[p] = 1; candN++; }
        else if (lum >= BG_LUM && r - b <= 16 && r - b >= -16 && Math.abs(r - g) <= 12) { cand[p] = 1; candN++; }
        /* ③ 火焰照亮的那圈**暖奶油色**光晕：实测 242,216,198 / 227,207,199，
           比背景色蓝通道低 30~40，按「接近背景色」判不进去。
           皮肤是 213,173,147（R-B=66），用 R-B<=52 把它挡在外面；
           就算真被标成候选，脸被头发围住、floodfill 也进不去。 */
        else if (lum >= 212 && r - b <= 52) { cand[p] = 1; candN++; }
      }
      // 2) 四边 floodfill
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
          const px = q % W, py = (q / W) | 0;
          if (px > 0 && !bgc[q - 1] && lab[q - 1] < 0) { lab[q - 1] = cid; s2.push(q - 1); }
          if (px < W - 1 && !bgc[q + 1] && lab[q + 1] < 0) { lab[q + 1] = cid; s2.push(q + 1); }
          if (py > 0 && !bgc[q - W] && lab[q - W] < 0) { lab[q - W] = cid; s2.push(q - W); }
          if (py < H - 1 && !bgc[q + W] && lab[q + W] < 0) { lab[q + W] = cid; s2.push(q + W); }
        }
        sizes.push(sz);
      }
      let big = 0; for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[big]) big = i;
      const fg = new Uint8Array(Npx);
      for (let p = 0; p < Npx; p++) if (!bgc[p] && lab[p] === big) fg[p] = 1;
      // 4) 内部「背景洞」：手与身体之间那块，和画面边缘不连通，floodfill 进不去
      const holeCand = new Uint8Array(Npx);
      for (let p = 0; p < Npx; p++) {
        if (!fg[p]) continue;
        const i = p * 4, r = S[i], g = S[i + 1], b = S[i + 2];
        if (Math.max(r, g, b) >= BG_LUM && r - b <= 16 && r - b >= -16 && Math.abs(r - g) <= 12) holeCand[p] = 1;
      }
      const hlab = new Int32Array(Npx).fill(-1), hsizes = [];
      for (let p = 0; p < Npx; p++) {
        if (!holeCand[p] || hlab[p] >= 0) continue;
        const cid = hsizes.length; let sz = 0; const s2 = [p]; hlab[p] = cid;
        while (s2.length) {
          const q = s2.pop(); sz++;
          const px = q % W, py = (q / W) | 0;
          if (px > 0 && holeCand[q - 1] && hlab[q - 1] < 0) { hlab[q - 1] = cid; s2.push(q - 1); }
          if (px < W - 1 && holeCand[q + 1] && hlab[q + 1] < 0) { hlab[q + 1] = cid; s2.push(q + 1); }
          if (py > 0 && holeCand[q - W] && hlab[q - W] < 0) { hlab[q - W] = cid; s2.push(q - W); }
          if (py < H - 1 && holeCand[q + W] && hlab[q + W] < 0) { hlab[q + W] = cid; s2.push(q + W); }
        }
        hsizes.push(sz);
      }
      /* 洞的门槛按画布比例算，不写死 400 —— 720×720 和 360×360 差四倍，
         写死就会在小图上挖不动、在大图上挖过头。 */
      const holeMin = Math.round(Npx * 0.0008);
      for (let cid = 0; cid < hsizes.length; cid++) {
        if (hsizes[cid] < holeMin) continue;
        for (let p = 0; p < Npx; p++) if (hlab[p] === cid) fg[p] = 0;
      }
      // 5) 腐蚀
      let cur = fg;
      for (let r = 0; r < ERODE; r++) {
        const nx = new Uint8Array(Npx);
        for (let yy = 1; yy < H - 1; yy++) for (let xx = 1; xx < W - 1; xx++) {
          const p = yy * W + xx;
          if (cur[p] && cur[p - 1] && cur[p + 1] && cur[p - W] && cur[p + W]) nx[p] = 1;
        }
        cur = nx;
      }
      /* 6) 地面影子。人物脚下一圈浅灰椭圆，亮度 150~180、几乎无色偏，
         既不是「够亮的背景」也不是「够深的人物」，前五步都会把它当人物留下。
         深底上它就是一块脏灰斑，必须单独砍：只砍贴在地面（底部 15%）的
         中性浅灰连通块，帽子和斗篷（亮度 < 100）不会中招。 */
      /* 影子只可能出现在人物脚下那一带（画面底部 18% = y>590），
         那里除了影子只有靴子（亮度 < 90）。所以不必做连通块，直接按像素判：
         「底部 + 够亮 + 几乎无色偏」就是影子，删掉。
         上一版用连通块 + 宽高比，残留了一圈 165~200 的渐变带，深底上仍看得出来。 */
      let shKilled = 0;
      const yFrom = Math.floor(H * 0.78);
      for (let yy = yFrom; yy < H; yy++) {
        for (let xx = 0; xx < W; xx++) {
          const p = yy * W + xx;
          if (!cur[p]) continue;
          const i = p * 4, r = S[i], g = S[i + 1], b = S[i + 2];
          const lum = Math.max(r, g, b);
          /* 两档：脚下最底那一带（y>87%）只可能是靴子底，亮度超过 100 一律当残影；
             再往上一档（78%~87%）放松到暖灰，靴面的高光还在 90 以下，不会被削。 */
          const weak = yy >= H * 0.87;
          if (weak ? (lum >= 100) : (lum >= 110 && r - b <= 45 && Math.abs(r - g) <= 30)) { cur[p] = 0; shKilled++; }
        }
      }

      /* 7) 扫掉孤立碎点：火苗边的火星、脚边亮点，一个一个都不够一个指甲盖，
         留在身上只会像屏幕脏了。按连通块面积砍，不按颜色砍。 */
      {
        const cl = new Int32Array(Npx).fill(-1);
        for (let p = 0; p < Npx; p++) {
          if (!cur[p] || cl[p] >= 0) continue;
          const cid = p, s3 = [p]; cl[p] = cid;
          let sz = 0;
          while (s3.length) {
            const q = s3.pop(); sz++;
            const px3 = q % W, py3 = (q / W) | 0;
            if (px3 > 0 && cur[q - 1] && cl[q - 1] < 0) { cl[q - 1] = cid; s3.push(q - 1); }
            if (px3 < W - 1 && cur[q + 1] && cl[q + 1] < 0) { cl[q + 1] = cid; s3.push(q + 1); }
            if (py3 > 0 && cur[q - W] && cl[q - W] < 0) { cl[q - W] = cid; s3.push(q - W); }
            if (py3 < H - 1 && cur[q + W] && cl[q + W] < 0) { cl[q + W] = cid; s3.push(q + W); }
          }
          if (sz < Npx * 0.0006) for (let p2 = 0; p2 < Npx; p2++) if (cl[p2] === cid) cur[p2] = 0;
        }
      }

      const o = x.createImageData(W, H), O = o.data;
      let kept = 0;
      for (let p = 0; p < Npx; p++) {
        const i = p * 4;
        if (!cur[p]) { O[i + 3] = 0; continue; }
        kept++;
        O[i] = S[i]; O[i + 1] = S[i + 1]; O[i + 2] = S[i + 2];
        /* 贴在透明边上的**高亮**像素（就是火苗那圈白光）留着就是一整圈白边：
           深底上尤其像贴纸没撕干净。给它半透明，过渡就软了。 */
        let edge = false;
        const px4 = p % W, py4 = (p / W) | 0;
        if (px4 === 0 || px4 === W - 1 || py4 === 0 || py4 === H - 1) edge = true;
        else if (!cur[p - 1] || !cur[p + 1] || !cur[p - W] || !cur[p + W]) edge = true;
        O[i + 3] = (edge && Math.max(S[i], S[i + 1], S[i + 2]) >= 205) ? 96 : 255;
      }
      x.putImageData(o, 0, 0);

      const sc = document.createElement('canvas'); sc.width = SIZE; sc.height = SIZE;
      const sx = sc.getContext('2d'); sx.imageSmoothingQuality = 'high';
      sx.drawImage(cv, 0, 0, SIZE, SIZE);
      const webp = sc.toDataURL('image/webp', 0.9).split(',')[1];
      if (!wantCheck) return { webp };

      // 检查图：同一个抠图结果分别放到深底和浅底上，各出一张
      const ck = [];
      [['#17120e', 'dark'], ['#f6efe2', 'light'], ['#ff00ff', 'mask']].forEach(([bg, nm]) => {
        const c2 = document.createElement('canvas'); c2.width = SIZE; c2.height = SIZE;
        const x2 = c2.getContext('2d');
        x2.fillStyle = bg; x2.fillRect(0, 0, SIZE, SIZE);
        x2.drawImage(sc, 0, 0);
        ck.push({ nm, png: c2.toDataURL('image/png').split(',')[1] });
      });
      return { webp, checks: ck, shKilled, candPct: +(candN / Npx * 100).toFixed(1), keptPct: +(kept / Npx * 100).toFixed(1) };
    }

    const out = [];
    const list = CHECK && CHECK.length ? CHECK : Array.from({ length: ${N} }, (_, k) => k);
    for (const k of list) {
      const t = Math.min(v.duration - 0.02, k / ${FPS});
      v.currentTime = t;
      await new Promise((r) => { v.onseeked = r; setTimeout(r, 3000); });
      const c = document.createElement('canvas'); c.width = SRCW; c.height = SRCH;
      c.getContext('2d').drawImage(v, 0, 0);
      const r = cutAndScale(c, !!CHECK);
      out.push({ k, t: +t.toFixed(3), webp: r.webp, checks: r.checks, shKilled: r.shKilled, candPct: r.candPct, keptPct: r.keptPct });
    }
    return { w: SRCW, h: SRCH, frames: out };
  })()`);
  console.log('视频', `${jobs.w}x${jobs.h}`, '帧数', jobs.frames.length);
  let total = 0;
  jobs.frames.forEach((f) => {
    fs.writeFileSync(path.join(OUT, `f_${String(f.k).padStart(3, '0')}.webp`), Buffer.from(f.webp, 'base64'));
    total += f.webp.length * 3 / 4;
    if (f.checks) {
      f.checks.forEach((c) => fs.writeFileSync(path.join(OUT, `chk_${String(f.k).padStart(3, '0')}_${c.nm}.png`), Buffer.from(c.png, 'base64')));
      console.log(`  帧 ${f.k} 影子砍掉 ${f.shKilled}`);
      console.log(`  帧 ${f.k} t=${f.t}s 背景候选 ${f.candPct}% 保留 ${f.keptPct}%`);
    }
  });
  console.log('输出', OUT, `~${Math.round(total / 1024)}KB`);
} catch (e) { console.error('失败', e.message); process.exitCode = 1; }
finally { try { ws && ws.close(); } catch (e) {} try { child.kill(); } catch (e) {} try { srv.close(); } catch (e) {} }
