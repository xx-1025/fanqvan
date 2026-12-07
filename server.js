'use strict';

/**
 * 饭圈 · 好好做饭的人都在这里
 * 零依赖 Node.js 后端
 *
 * 功能：认证 / 角色权限 / 发帖 / 点赞 / 评论 / 转发 / 关注 / 通知 / 举报 /
 *       审核队列 / 审核员申请审批 / 用户封禁 / 资料编辑 / 图片上传 / 分页搜索
 *
 * 启动：node server.js     默认 http://localhost:3000
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { monitorEventLoopDelay } = require('perf_hooks');

const fsp = fs.promises;

/* 极简 .env：同目录下有 .env 就读，一行一个 KEY=VALUE。
   不装 dotenv；已经存在的环境变量优先（部署平台配的不会被文件盖掉）。
   模型 key 放这里，别写进代码，也别提交到仓库。 */
(function loadEnvFile() {
  try {
    const f = path.join(__dirname, '.env');
    if (!fs.existsSync(f)) return;
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s[0] === '#') continue;
      const i = s.indexOf('=');
      if (i < 1) continue;
      const k = s.slice(0, i).trim();
      let v = s.slice(i + 1).trim();
      if (v.length > 1 && (v[0] === '"' || v[0] === "'") && v.slice(-1) === v[0]) v = v.slice(1, -1);
      if (!(k in process.env)) process.env[k] = v;
    }
  } catch (e) { /* 读不到就当没配 */ }
})();

/* 有些部署环境不上传点文件（.env 会被跳过），所以再认一份同目录的 ai.config.json。
   优先级：真实环境变量 > .env > ai.config.json。文件在项目根目录，不在 public/，
   静态服务够不到；里面别放除模型配置以外的东西。 */
(function loadAiConfig() {
  try {
    const f = path.join(__dirname, 'ai.config.json');
    if (!fs.existsSync(f)) return;
    const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
    const map = {
      key: 'FQ_AI_KEY', base: 'FQ_AI_BASE', model: 'FQ_AI_MODEL',
      stepsModel: 'FQ_AI_STEPS_MODEL',
      thinking: 'FQ_AI_THINKING', timeout: 'FQ_AI_TIMEOUT',
      allowLocal: 'FQ_AI_ALLOW_LOCAL',
      /* 看图用的是另一支模型：平时聊天/润色的 deepseek 不看图。
         通常和上面共用同一个 key 和 base（百炼一个端点就有 VL 系列），
         所以这两个留空，只有要单独走别家时才填。 */
      visionModel: 'FQ_AI_VISION_MODEL',
      visionBase: 'FQ_AI_VISION_BASE',
      visionKey: 'FQ_AI_VISION_KEY'
    };
    for (const k of Object.keys(map)) {
      const v = cfg[k];
      if (v !== undefined && v !== null && String(v) !== '' && !(map[k] in process.env)) {
        process.env[map[k]] = String(v);
      }
    }
  } catch (e) { /* 读不到或格式不对就当没配 */ }
})();

/* 同一份 ai.config.json 里还放两类「运维」配置（都在 .gitignore 里，不进公开仓库）：
     siteHosts:   ["xxx.app.workbuddy.host"]   → CSRF 严格比对用的对外域名
     ipWhitelist: ["1.2.3.4", "10.1.*"]        → 永不自动封禁的地址
   为什么要单独读一次：loadAiConfig 只映射模型相关的环境变量，这两项跟模型无关，
   而且要在 CSRF 判定（很早就执行）之前就准备好。 */
const EXTRA_CFG = (function () {
  try {
    const f = path.join(__dirname, 'ai.config.json');
    if (!fs.existsSync(f)) return {};
    return JSON.parse(fs.readFileSync(f, 'utf8')) || {};
  } catch (e) { return {}; }
})();

const SITE_HOSTS_CFG = (Array.isArray(EXTRA_CFG.siteHosts) ? EXTRA_CFG.siteHosts : [])
  .map((s) => String(s || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, ''))
  .filter(Boolean);

const IP_ALLOW_CFG = (Array.isArray(EXTRA_CFG.ipWhitelist) ? EXTRA_CFG.ipWhitelist : [])
  .map((s) => String(s || '').trim()).filter(Boolean);

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(PUBLIC_DIR, 'uploads');
const DB_FILE = process.env.FQ_DB || path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
/* 请求体上限。最大的合法请求是「5MB 图片转 base64」（约 6.7MB）+ JSON 外壳，
   所以 9MB 足够；以前给到 20MB，等于允许任何人拿一个请求吃掉 20MB 内存。 */
const MAX_BODY = 9 * 1024 * 1024;

for (const d of [DATA_DIR, UPLOAD_DIR, path.dirname(DB_FILE)]) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                             */
/* ------------------------------------------------------------------ */

function hashPw(pw, salt) {
  return crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function makePw(pw) {
  const salt = crypto.randomBytes(8).toString('hex');
  return salt + ':' + hashPw(pw, salt);
}
function verifyPw(pw, stored) {
  if (!stored || stored.indexOf(':') < 0) return false;
  const parts = stored.split(':');
  const a = Buffer.from(hashPw(pw, parts[0]), 'hex');
  const b = Buffer.from(parts[1], 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---- 异步版哈希：抗「并发登录」型拒绝服务 ----
   scryptSync 每次都把事件循环独占约 60ms。攻击者不用破解密码，只要并发
   发几百个登录请求，进程就彻底卡死（连静态页面都出不去）。
   异步 scrypt 跑在 libuv 线程池里，事件循环照常转；线程池默认 4 条，
   CPU 消耗天然被限流，不会出现「一千个并发把机器烧穿」。
   再加一道在途闸门 PW_JOB_MAX：排队太多直接回 429，别让线程池被塞爆。 */
const PW_JOB_MAX = 6;
let pwJobs = 0;

function hashPwAsync(pw, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(pw), salt, 32, (err, key) => {
      if (err) reject(err); else resolve(key.toString('hex'));
    });
  });
}
async function makePwAsync(pw) {
  const salt = crypto.randomBytes(8).toString('hex');
  return salt + ':' + (await hashPwAsync(pw, salt));
}
async function verifyPwAsync(pw, stored) {
  if (!stored || stored.indexOf(':') < 0) return false;
  const i = stored.indexOf(':');
  const want = Buffer.from(stored.slice(i + 1), 'hex');
  const got = Buffer.from(await hashPwAsync(pw, stored.slice(0, i)), 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
/** 密码运算名额；满了说明正被刷，返回 false */
function takePwSlot() {
  if (pwJobs >= PW_JOB_MAX) return false;
  pwJobs += 1;
  return true;
}
function freePwSlot() { pwJobs = Math.max(0, pwJobs - 1); }
function nowMs() { return Date.now(); }
function rid(n) { return crypto.randomBytes(n || 12).toString('hex'); }

/* ------------------------------------------------------------------ */
/* 密码强度                                                             */
/*                                                                     */
/* 2026-10-30 按产品要求放宽：不再要求「至少 8 位」、不再要求「必须掺字母/    */
/* 不能纯数字」、不再限制「密码里不能带用户ID」。                            */
/* 理由：这是熟人小圈子的美食社区，硬规则把正常用户挡在门外，收益抵不过麻烦。  */
/* 撞库风险改由入口挡——登录限流 + 图形验证码 + ip|username 失败锁号，      */
/* 不再指望口令本身长成什么样。                                          */
/*                                                                     */
/* 只留两条：不能为空、不能用全网都在用的弱口令（避免 admin/123456 这类     */
/* 一秒被撞开）。要连弱口令表也一起去掉，把下面 WEAK_PW 清空即可。          */
/* ------------------------------------------------------------------ */

const MAX_PW = 72;            // scrypt 吃得住，再长没意义还费 CPU（这是技术上限，不是体验限制）

/* 头像框：白名单（'' = 不戴框）。这里是真图相框，一件一图，
   图和 key 见 public/frames/<key>.webp；前端 app.js 的 FRAMES 数组、style.css 的
   .avatar.pf-* 三处必须一一对应，只改一边就会出现「能选但看不见」。
   2026-11-11 换掉旧的 8 款渐变环，老 key 在 migrate() 里一次性迁到新款，不丢用户设置。 */
const AVATAR_FRAMES = [
  'clouds', 'crown', 'eaves', 'feast', 'gate', 'halloween', 'jade', 'koi',
  'lantern', 'lanterns', 'lion', 'magpie', 'mooncake', 'osmanthus', 'phoenix',
  'wreath', 'xmas',
];
/* 旧 key -> 新 key：老版本是渐变色环，没有对应图。挑气质接近的顶上，
   比直接清空友好 —— 用户不会某天发现自己的框没了。 */
const FRAME_LEGACY = {
  sunset: 'lantern', gold: 'crown', rose: 'magpie', mint: 'jade',
  violet: 'clouds', night: 'mooncake', aurora: 'phoenix', candy: 'xmas',
};

/* 常见弱口令（含本项目的初始口令）。比对时忽略大小写。 */
const WEAK_PW = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890', '12345678910',
  'password', 'password1', 'password123', 'passw0rd', 'p@ssw0rd', 'passwd',
  'qwerty', 'qwerty123', 'qwertyuiop', 'abc123', 'abcd1234', 'a123456',
  '111111', '000000', '888888', '666666', '123123', '112233', '121212',
  'iloveyou', 'admin', 'admin123', 'administrator', 'root', 'root123',
  'letmein', 'welcome', 'monkey', 'dragon', 'sunshine', 'princess',
  'football', 'baseball', 'superman', 'batman', 'trustno1', 'master',
  'woaini', 'woaini1314', '5201314', '1314520', '520520', '7758521',
  'qazwsx', 'qazwsxedc', '1qaz2wsx', 'zaq12wsx', 'asdfgh', 'asdfghjkl',
  'zxcvbnm', '1q2w3e4r', '1q2w3e4r5t', 'qwe123', 'qq123456', 'aa123456',
  'test123', 'test1234', 'guest', 'changeme', 'default', 'secret',
  'fanqvan', 'fanqvan123', 'rice', 'cook123', 'food123', 'chifan'
].map((s) => s.toLowerCase()));

/** 返回 '' 表示合格，否则返回给用户看的原因。
    username 参数保留只为调用点不用改，**不再参与任何判断**（不再限制密码含用户ID）。 */
function passwordProblem(pw, username) {
  const s = String(pw == null ? '' : pw);
  if (!s.trim()) return '密码不能为空';
  if (s.length > MAX_PW) return '密码最长 ' + MAX_PW + ' 位';
  if (WEAK_PW.has(s.toLowerCase())) return '这个密码太常见了，容易被猜到，换一个吧';
  return '';
}

/* 初始口令生成：16 位，四类字符都有，crypto 随机。
   故意排掉 0/O/1/l/I 这些看着一样的字，避免用户抄错。 */
const PW_LOWER = 'abcdefghijkmnpqrstuvwxyz';
const PW_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const PW_DIGIT = '23456789';
const PW_SIGN = '!@#%^&*-_=+';
const PW_ALPHA = PW_LOWER + PW_UPPER + PW_DIGIT;

function randPassword(n) {
  const len = Math.max(12, Number(n) || 16);
  const out = [];
  for (let i = 0; i < len; i++) out.push(PW_ALPHA[crypto.randomInt(PW_ALPHA.length)]);
  out[0] = PW_LOWER[crypto.randomInt(PW_LOWER.length)];
  out[1] = PW_UPPER[crypto.randomInt(PW_UPPER.length)];
  out[2] = PW_DIGIT[crypto.randomInt(PW_DIGIT.length)];
  out[3] = PW_SIGN[crypto.randomInt(PW_SIGN.length)];
  return out.join('');
}

/** 初始口令取环境变量（FQ_ADMIN_PASSWORD / FQ_REVIEWER_PASSWORD），没有就随机生成 */
function bootPassword(username) {
  const env = String(process.env['FQ_' + String(username).toUpperCase() + '_PASSWORD'] || '').trim();
  if (env && !WEAK_PW.has(env.toLowerCase())) return env;
  return randPassword(16);
}

/* 一个永远不可能被撞上的假哈希：登录时用户不存在也拿它跑一遍，
   让「查无此人」和「密码错」耗时一致，堵住靠响应时间枚举用户ID的路子。 */
const DUMMY_PW_HASH = makePw(randPassword(32));

/* ------------------------------------------------------------------ */
/* 安全事件日志                                                          */
/*                                                                     */
/* 只记「谁在什么时候触发了什么」，不记密码、不记 token、不记正文。         */
/* 写到 data/security.log（静态目录拿不到，见 STATIC_DENY）。              */
/* ------------------------------------------------------------------ */

const SEC_LOG = path.join(DATA_DIR, 'security.log');
const SEC_LOG_MAX = 4 * 1024 * 1024;
let secLogBytes = -1;
let secLogBusy = false;

function secLog(kind, req, extra) {
  try {
    const line = JSON.stringify(Object.assign({
      t: new Date().toISOString(),
      kind,
      ip: req ? clientIp(req) : '',
      ua: req ? String(req.headers['user-agent'] || '').slice(0, 90) : ''
    }, extra || {})) + '\n';

    if (secLogBytes < 0) {
      try { secLogBytes = fs.statSync(SEC_LOG).size; } catch { secLogBytes = 0; }
    }
    // 超过 4MB 轮转：老文件留一份 .1，够查一周的量
    if (secLogBytes + line.length > SEC_LOG_MAX && !secLogBusy) {
      secLogBusy = true;
      try { fs.renameSync(SEC_LOG, SEC_LOG + '.1'); } catch {}
      secLogBytes = 0;
      secLogBusy = false;
    }
    secLogBytes += Buffer.byteLength(line);
    fs.appendFile(SEC_LOG, line, () => {});
  } catch (e) { /* 日志失败绝不影响业务 */ }
}

/* ------------------------------------------------------------------ */
/* 前端崩溃日志                                                          */
/*                                                                      */
/* 浏览器里报的错以前只有用户自己看得见（白屏就是白屏，没人知道为什么）。  */
/* 这里收三条路来的：全局 error、unhandledrejection、资源加载失败，       */
/* 由 public/boot-guard.js 在最前面挂好钩子发过来。                       */
/*                                                                      */
/* 和 security.log 分开存：一个是「有人想搞事」，一个是「我们自己写坏了」， */
/* 混在一起查起来互相污染。                                              */
/* ------------------------------------------------------------------ */

/* 跟着 DB_FILE 走：测试库（FQ_DB 指到 tmp/）的报错日志也落在 tmp/，
   不会混进 data/ 里被当成真事故来查。 */
const ERR_LOG = path.join(path.dirname(DB_FILE), 'client-errors.log');
const ERR_LOG_MAX = 512 * 1024;
let errLogBytes = -1;

/* 内存里留最近 60 条给控制台看：/ops 每两秒刷一次，每次都读盘太浪费，
   而且日志轮转之后老文件里还有，内存这份只负责「刚刚有没有新报错」。 */
const ERR_RING_MAX = 60;
const errRing = [];
let errTotal = 0;

function clientErrLog(rec) {
  errTotal++;
  errRing.push(rec);
  while (errRing.length > ERR_RING_MAX) errRing.shift();
  try {
    const line = JSON.stringify(rec) + '\n';
    if (errLogBytes < 0) {
      try { errLogBytes = fs.statSync(ERR_LOG).size; } catch { errLogBytes = 0; }
    }
    if (errLogBytes + line.length > ERR_LOG_MAX) {
      try { fs.renameSync(ERR_LOG, ERR_LOG + '.1'); } catch {}
      errLogBytes = 0;
    }
    errLogBytes += Buffer.byteLength(line);
    fs.appendFile(ERR_LOG, line, () => {});
  } catch (e) { /* 日志失败绝不影响请求 */ }
}

/* 从文件尾部倒着读最近 limit 条。只在「进程刚重启、内存环还是空的」时走这条路，
   所以不追求效率；文件上限 512KB，一次读完可以接受。坏行直接跳过，别让一条脏数据
   把整个面板打成空白。 */
function errTailFromFile(limit) {
  try {
    const lines = fs.readFileSync(ERR_LOG, 'utf8').split('\n');
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      const s = lines[i].trim();
      if (!s) continue;
      try { out.push(JSON.parse(s)); } catch {}
    }
    return out;
  } catch (e) { return []; }
}

/* ------------------------------------------------------------------ */
/* 每日快照                                                              */
/*                                                                      */
/* 防的是「手滑」：误删帖子、误封号、某个接口把数据写坏了 —— 这类事故当天 */
/* 就能发现，用前一天的库能救回来。                                       */
/*                                                                      */
/* 它**不防容器重建**：快照和 db.json 在同一块盘上，容器一没就一起没。     */
/* 真正「出了容器」的备份只有一个 —— 管理员在 /ops 点「下载备份」拉到自己 */
/* 电脑上。这两件事都要有，别指望其中一个顶两个用。                        */
/*                                                                      */
/* 时机特意选在「今天第一次准备写库之前」：存下来的是今天所有改动之前的     */
/* 那份，等于每天开工前的存档。写坏了也要先有库才能判断写坏了。            */
/* ------------------------------------------------------------------ */

/* 跟着 DB_FILE 走：测试库（FQ_DB 指到 tmp/）的快照也落在 tmp/ 里，
   不会混进 data/ 被误当成真数据。 */
const BACKUP_DIR = path.join(path.dirname(DB_FILE), 'backups');
const BACKUP_KEEP = 14;
const BACKUP_NAME = /^db-\d{4}-\d{2}-\d{2}\.json$/;
let snapDay = '';

/* 按东八区切日：服务器时区通常是 UTC，但「今天」应该按人所在时区算，
   否则早上 8 点前的操作会被记到「昨天」的快照里。 */
function dayKey(ms) {
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = (n) => (n < 10 ? '0' : '') + n;
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
}

function dailySnapshot() {
  const day = dayKey(Date.now());
  if (snapDay === day) return;
  snapDay = day;
  try {
    if (!fs.existsSync(DB_FILE)) return;      // 还没建过库，没有东西可存
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const file = path.join(BACKUP_DIR, 'db-' + day + '.json');
    if (fs.existsSync(file)) return;          // 今天已经存过（一天内重启多次也不会重复）
    fs.copyFileSync(DB_FILE, file);
    pruneBackups();
  } catch (e) {
    console.warn('[backup] 每日快照失败：' + e.message);
  }
}

function pruneBackups() {
  try {
    const files = fs.readdirSync(BACKUP_DIR).filter((f) => BACKUP_NAME.test(f)).sort();
    while (files.length > BACKUP_KEEP) {
      const f = files.shift();
      try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {}
    }
  } catch (e) { /* 清理失败不影响主流程 */ }
}

function backupList() {
  try {
    return fs.readdirSync(BACKUP_DIR).filter((f) => BACKUP_NAME.test(f))
      .sort().reverse().slice(0, BACKUP_KEEP)
      .map((f) => {
        let size = 0; let at = 0;
        try { const s = fs.statSync(path.join(BACKUP_DIR, f)); size = s.size; at = s.mtimeMs; } catch {}
        return { name: f, size, at };
      });
  } catch (e) { return []; }
}

const ROLE_RANK = { user: 0, reviewer: 1, admin: 2 };
function rankOf(u) { return u ? (ROLE_RANK[u.role] || 0) : -1; }

/* ------------------------------------------------------------------ */
/* 数据                                                                 */
/* ------------------------------------------------------------------ */

const H = 3600 * 1000;

const AVATARS = [
  '/assets/av-onigiri.webp',
  '/assets/av-tomato.webp',
  '/assets/av-egg.webp',
  '/assets/av-ramen.webp'
];

/* 首次建库时生成的高权限口令，交给 ensureBootstrap 打印一次。
   为什么要在这里生成：以前 seed 把 admin/reviewer 也设成 123456，靠「启动时把弱口令
   换成随机的」兜底 —— 那个兜底会捎带上真实用户的账号（他们再也登不进去）。
   现在反过来了：**建库那一刻就随机**，之后任何账号的口令都不再被服务器偷偷改掉。 */
const SEED_CREDS = [];

function seed() {
  const d = {
    users: [], posts: [], notifications: [], reports: [], applications: [], activities: [],
    messages: [], groups: [], sessions: {}, viewLog: [], seq: 1, createdAt: nowMs()
  };
  const nid = () => d.seq++;
  const t = nowMs();

  const mkUser = (username, nickname, role, bio, daysAgo, avatar, pw) => {
    const u = {
      id: nid(), username, nickname,
      password: makePw(pw || '123456'),
      role, bio, avatar: avatar || AVATARS[0],
      follows: [], banned: false,
      createdAt: t - daysAgo * 24 * H
    };
    d.users.push(u);
    return u;
  };

  // 演示账号保持 123456，方便本地试；两个高权限账号用随机口令，只打印这一次
  const adminPw = bootPassword('admin');
  const guardPw = bootPassword('reviewer');
  SEED_CREDS.push(['admin', adminPw], ['reviewer', guardPw]);

  const admin = mkUser('admin', '饭圈小管家', 'admin', '官方管理员 · 维护饭圈秩序 🍳', 60, '/assets/av-egg.webp', adminPw);
  const guard = mkUser('reviewer', '值班审核员', 'reviewer', '每天巡一遍审核队列，看到好菜谱就走不动路', 45, '/assets/av-tomato.webp', guardPw);
  // 系统生成的口令：只做标记（登录日志里能看到），不拦任何操作
  admin.mustChangePw = true;
  guard.mustChangePw = true;
  const zhang = mkUser('laozhang', '老张头', 'user', '家常菜三十年，红烧肉是招牌', 35, '/assets/av-ramen.webp');
  const mei = mkUser('xiaomei', '小美厨房', 'user', '烘焙 / 甜点 / 记录每一次翻车与成功', 30, '/assets/av-onigiri.webp');
  const hunter = mkUser('hunter', '美食猎人', 'user', '走遍全国的街边小吃', 20, '/assets/av-onigiri.webp');
  const lin = mkUser('linlin', '林小厨', 'user', '一人食也要认真做', 12, '/assets/av-tomato.webp');

  // 关注关系
  zhang.follows = [mei.id, hunter.id];
  mei.follows = [zhang.id, admin.id];
  hunter.follows = [zhang.id];
  lin.follows = [zhang.id, mei.id, hunter.id];
  admin.follows = [];

  const mkPost = (author, content, hoursAgo, status, likesIdx, comments) => {
    const p = {
      id: nid(),
      authorId: author.id,
      content: content,
      images: [],
      status: status || 'approved',
      rejectReason: '',
      createdAt: t - hoursAgo * H,
      likes: (likesIdx || []).map((i) => d.users[i].id),
      comments: (comments || []).map((c) => ({
        id: 0,
        userId: d.users[c[0]].id,
        content: c[1],
        createdAt: t - Math.max(0.05, hoursAgo - 0.2) * H
      })),
      reposts: []
    };
    p.comments.forEach((c) => { c.id = nid(); });
    d.posts.push(p);
    return p;
  };

  mkPost(
    zhang,
    '今天这锅红烧肉，火候终于对了。\n\n记住三个数字：五花肉 500g、冰糖 20g、小火 40 分钟。糖色炒到枣红立刻下肉，晚一秒就发苦。\n\n#家常菜# #红烧肉#',
    3, 'approved', [2, 3, 0],
    [[2, '看着就香！明天就试'], [3, '原来糖色一红就要下肉，我说怎么老发苦']]
  );
  mkPost(
    mei,
    '第 7 次做戚风终于没塌！关键就是蛋白打到硬性发泡，翻拌要像切菜一样从底部兜起来，千万别画圈。\n\n@laozhang 老张你上次说的那个温度我试了，160 度真的稳。\n\n#烘焙# #戚风蛋糕#',
    8, 'approved', [1, 3],
    [[1, '戚风是真的玄学，佩服']]
  );
  mkPost(
    hunter,
    '深夜路边摊的炒饭，灵魂其实是那一勺猪油 + 最后沿锅边淋的一圈生抽。\n\n#街边小吃# #蛋炒饭#',
    30, 'pending', [], []
  );
  mkPost(
    zhang,
    '番茄炒蛋到底放不放糖？我们家是放的，而且番茄一定要炒到出沙。\n\n#家常菜# #番茄炒蛋#',
    26, 'approved', [2],
    [[2, '放糖派 +1，酸甜才下饭']]
  );
  mkPost(
    mei,
    '周末做了提拉米苏，手指饼干是自己烤的，咖啡液里加了一点点朗姆酒，香到我妈都夸。\n\n#甜品# #提拉米苏#',
    50, 'approved', [1, 0, 3],
    [[0, '看着就有食欲，求个配方'], [3, '自制手指饼干太卷了']]
  );
  mkPost(
    lin,
    '一个人也要好好吃饭。今天做了十五分钟就能上桌的蒜香虾仁意面，虾头煎出虾油是灵魂。\n\n#一人食# #意面#',
    5, 'approved', [2],
    [[2, '十五分钟！收了']]
  );

  // 私信示例：都发给管理员 admin，这样用演示账号 admin 登录就能立刻看到聊天列表。
  // read=false 表示对方还没读过，用于演示未读小红点。
  const mkMsg = (from, to, content, hoursAgo, read) => {
    d.messages.push({
      id: nid(), fromId: from.id, toId: to.id, content: content,
      createdAt: t - hoursAgo * H, read: !!read
    });
  };
  mkMsg(mei, admin, '管家你好～我想申请当审核员，可以吗？', 6, true);
  mkMsg(admin, mei, '当然可以，去「我的资料」里提交申请就行 🍳', 5.7, true);
  mkMsg(mei, admin, '提交好啦，麻烦你看看～', 5.6, true);
  mkMsg(hunter, admin, '街边炒饭那篇还在审核吗？想早点发出来', 3, true);
  mkMsg(admin, hunter, '在队列里了，今天就处理 👍', 2.8, true);
  mkMsg(zhang, admin, '红烧肉那个菜谱又被驳回了，能说下原因吗？', 1.1, false);
  mkMsg(mei, admin, '今天按你说的火候做成功了，谢谢你！', 0.6, false);
  mkMsg(lin, admin, '你好，一个人做饭有什么推荐的菜吗？', 0.3, false);

  return d;
}

/* 帖子可见范围（2.48）。含义和抖音的「作品浏览权限」一致：
   public  公开 —— 谁都能看（账号本身是私密号时仍受账号限制）
   exclude 谁不可见 —— 除了名单里的人，别人都能看
   include 只谁可见 —— 只有名单里的人（和作者、审核员）能看
   private 私密 —— 只有自己（和审核员）能看
   **一律在接口层过滤**，前端只负责显示标签；否则「设为私密」等于没设。 */
const POST_VIS = ['public', 'exclude', 'include', 'private'];
const POST_VIS_TEXT = {
  public: '公开', exclude: '部分人不可见', include: '仅指定人可见', private: '仅自己可见'
};

function loadDB() {
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.users)) return migrate(parsed);
    } catch (e) {
      console.error('[db] 读取失败，将重新初始化：', e.message);
    }
  }
  return null;
}

/** 补齐旧数据缺失的字段，保证升级不丢数据 */
function migrate(d) {
  d.posts = d.posts || [];
  d.notifications = d.notifications || [];
  d.reports = d.reports || [];
  d.applications = d.applications || [];
  d.messages = d.messages || [];
  d.groups = d.groups || [];
  d.sessions = d.sessions || {};
  // 用户反馈（2.48）：普通厨友提，管理员在审核中心里处理
  d.feedback = d.feedback || [];
  // 截图（2.48.2）：老数据没有这个字段，补空数组，前端就不用到处判空
  for (const f of d.feedback) if (!Array.isArray(f.images)) f.images = [];
  // 称号（2.48）：只能由管理员颁发，一人可有多条，展示最新那条
  d.titles = d.titles || [];
  d.seq = d.seq || 1;
  for (const g of d.groups) {
    if (!Array.isArray(g.memberIds)) g.memberIds = [];
    if (typeof g.createdAt !== 'number') g.createdAt = nowMs();
    if (typeof g.ownerId !== 'number') g.ownerId = g.memberIds[0] || 0;
  }
  // 私信消息：补齐「撤回 / 仅自己删除 / 引用」三个新字段（老数据平滑升级）
  for (const m of d.messages) {
    if (typeof m.recalled !== 'boolean') m.recalled = false;
    if (typeof m.recalledAt !== 'number') m.recalledAt = 0;
    if (!Array.isArray(m.deletedFor)) m.deletedFor = [];
    if (typeof m.quoteId !== 'number') m.quoteId = 0;
    if (typeof m.toGroupId !== 'number') m.toGroupId = 0;
  }
  for (const u of d.users) {
    if (!Array.isArray(u.follows)) u.follows = [];
    if (typeof u.banned !== 'boolean') u.banned = false;
    if (!u.role) u.role = 'user';
    // 私密账号（2.38）：被批准才看得见内容，别人关注要先申请
    if (typeof u.private !== 'boolean') u.private = false;
    if (!Array.isArray(u.followRequests)) u.followRequests = [];
    // 头像框：旧版渐变环的 key 换成新相框，未知值一律清空（别让前端拿到野 class）
    if (u.frame) {
      if (FRAME_LEGACY[u.frame]) u.frame = FRAME_LEGACY[u.frame];
      if (!AVATAR_FRAMES.includes(u.frame)) u.frame = '';
    }
  }
  for (const p of d.posts) {
    if (!Array.isArray(p.likes)) p.likes = [];
    if (!Array.isArray(p.comments)) p.comments = [];
    // 评论点赞 + 楼中楼（2.42）：老数据补字段，parentId=0 就是顶层楼层
    for (const c of p.comments) {
      if (!Array.isArray(c.likes)) c.likes = [];
      if (typeof c.parentId !== 'number') c.parentId = 0;
    }
    if (!Array.isArray(p.reposts)) p.reposts = [];
    // 收藏：谁把这条收进了自己的收藏夹（只有本人能看到「我的收藏」列表）
    if (!Array.isArray(p.favs)) p.favs = [];
    if (!Array.isArray(p.images)) p.images = [];
    /* 帖子级可见范围（2.48，跟抖音的作品权限一个意思）：
       public 公开 / exclude 谁不可见（黑名单）/ include 只谁可见（白名单）/ private 私密。
       老数据没有这个字段，一律按公开处理 —— 升级不能把已发的内容藏起来。 */
    if (!POST_VIS.includes(p.visibility)) p.visibility = 'public';
    if (!Array.isArray(p.visUsers)) p.visUsers = [];
    // 「评优」：审核员/管理员把别人的佳作挂进右栏「优秀饭帖」
    if (typeof p.featured !== 'boolean') p.featured = false;
    if (typeof p.featuredAt !== 'number') p.featuredAt = 0;
    if (typeof p.featuredBy !== 'number') p.featuredBy = 0;
  }
  return d;
}

let db = loadDB() || seed();

/**
 * 自愈：保证系统里始终存在一个管理员账号。
 * 老版本数据里 admin 只是 reviewer，升级后会自动提权；
 * 若账号不存在则按默认凭据重建，避免出现"没人能管"的死局。
 */
function ensureBootstrap() {
  let admin = db.users.find((u) => u.username === 'admin');
  let changed = false;
  const fresh = [];
  if (!admin) {
    const pw = bootPassword('admin');
    admin = {
      id: db.seq++, username: 'admin', nickname: '饭圈小管家',
      password: makePw(pw), role: 'admin',
      bio: '官方管理员 · 维护饭圈秩序 🍳',
      avatar: '/assets/av-egg.webp',
      follows: [], banned: false, createdAt: nowMs(),
      pwStrong: true, mustChangePw: true
    };
    db.users.push(admin);
    changed = true;
    fresh.push(['admin', pw]);
  } else if (admin.role !== 'admin') {
    admin.role = 'admin';
    admin.banned = false;
    changed = true;
  }
  let reviewer = db.users.find((u) => u.username === 'reviewer');
  if (!reviewer) {
    const pw = bootPassword('reviewer');
    reviewer = {
      id: db.seq++, username: 'reviewer', nickname: '值班审核员',
      password: makePw(pw), role: 'reviewer',
      bio: '每天巡一遍审核队列，看到好菜谱就走不动路',
      avatar: '/assets/av-tomato.webp',
      follows: [], banned: false, createdAt: nowMs(),
      pwStrong: true, mustChangePw: true
    };
    db.users.push(reviewer);
    changed = true;
    fresh.push(['reviewer', pw]);
  }
  if (changed) saveNow();
  if (fresh.length) printInitialCredentials(fresh, '新建');
  if (SEED_CREDS.length) printInitialCredentials(SEED_CREDS.splice(0), '首次建库');
  rotateWeakCredentials();
}

/* ------------------------------------------------------------------ */
/* 初始口令下发                                                          */
/*                                                                     */
/* 只在「账号刚建出来」或「它还在用 123456 这类弱口令」时触发一次。          */
/* 目的很明确：让 admin/123456 这种全网都在扫的组合彻底失效。              */
/* 口令不写进代码、不进 db 的明文，只在这一行启动日志里出现一次。            */
/*                                                                     */
/* 以前还会 append 到 data/password-reset.txt —— 2.42 起**默认不落盘**。   */
/* 原因：那个文件只会越攒越多（本地实测十几次建库攒到 7KB），没人会回来删， */
/* 于是一份「历史上所有初始口令」长期躺在服务器上，比不生成更危险。        */
/* 真要留档（比如本机首次建库、要抄下来发给别人），启动时设 FQ_PW_FILE=1。  */
/* ------------------------------------------------------------------ */

function printInitialCredentials(list, why) {
  const when = new Date().toISOString();
  const keepFile = String(process.env.FQ_PW_FILE || '') === '1';
  console.log('');
  console.log('  [SECURITY] ' + why + '账号的初始口令（只打印这一次，请立刻保存并修改）：');
  for (const [name, pw] of list) console.log('    ' + name + '  ' + pw);
  console.log(keepFile
    ? '    同时已写入 data/password-reset.txt（FQ_PW_FILE=1，权限 0600）'
    : '    不落盘：这条日志是唯一一次机会，请现在就抄下来');
  console.log('');

  if (!keepFile) return;
  try {
    const file = path.join(DATA_DIR, 'password-reset.txt');
    const head = '# 饭圈 · ' + why + '口令（' + when + '）\n' +
      '# 登录后请立刻在「我的 → 修改密码」里换掉，然后删掉这个文件。\n';
    const body = list.map(([n, p]) => n + '\t' + p).join('\n') + '\n';
    fs.appendFileSync(file, head + body, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  } catch (e) {
    console.warn('[security] 口令文件写入失败：' + e.message);
  }
}

/* 历史遗留的明文口令文件：2.42 之前每次建号都会往 data/password-reset.txt
   里 append 一段，从不清理。现在既然不再生成，就顺手把旧的那份清掉 ——
   但**先把内容打到启动日志一次**再删：万一有人确实靠它找回过口令，
   直接无声销毁等于把最后一条线索掐了。文件后面的历史段落只留最后一次。 */
function scrubLegacyPasswordFile() {
  const file = path.join(DATA_DIR, 'password-reset.txt');
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  try {
    if (!raw.trim()) { fs.unlinkSync(file); return; }
    const keep = raw.length > 2000 ? '（内容过长，只打印末尾 2000 字）\n' + raw.slice(-2000) : raw;
    console.log('');
    console.log('  [SECURITY] 发现遗留的 data/password-reset.txt（' + Buffer.byteLength(raw) + ' 字节明文口令）。');
    console.log('             以下内容只打印这一次，文件随后删除；2.42 起不会再生成。');
    console.log(keep.trim().split('\n').map((l) => '    ' + l).join('\n'));
    fs.unlinkSync(file);
    console.log('  [SECURITY] 已删除 data/password-reset.txt');
    console.log('');
  } catch (e) {
    console.warn('  [SECURITY] 删不掉 data/password-reset.txt（' + e.message + '），请手动删掉它');
  }
}

/* 老库里可能还留着 123456 / password 这种。启动时扫一遍（每个账号只扫一次，
   用 pwChecked 记账，避免每次启动都跑一堆 scrypt）。
   **只做标记，绝不改口令。**
   以前这里会把 admin / 审核员的口令直接换成随机 16 位，后果是本人再也登不进去 ——
   新口令只打印在那一次的启动日志里，本地没留存就彻底找不回（真实踩过）。
   产品要求「密码不严格」：登录永远认用户原来设的那个口令，
   强度规则只在**注册**和**主动改密**时检查。 */

const KNOWN_WEAK = ['123456', '12345678', '123456789', 'password', 'passw0rd', 'admin123', 'fanqvan123', 'abc123', 'qwerty'];

function rotateWeakCredentials() {
  let changed = false;
  let weak = 0;
  const highRisk = [];
  for (const u of db.users) {
    if (!u.password || u.password.indexOf(':') < 0) continue;
    if (u.pwChecked) continue;
    u.pwChecked = true;
    changed = true;
    if (!KNOWN_WEAK.some((p) => verifyPw(p, u.password))) continue;
    u.mustChangePw = true;      // 只留个标记，登录日志里能看到，不拦任何操作
    weak++;
    if (rankOf(u) >= 1) highRisk.push(u.username);
  }
  if (changed) saveDB();
  if (weak) console.log('[security] 有 ' + weak + ' 个账号还在用常见弱口令（不强制改，建议自己换掉）');
  if (highRisk.length) {
    console.warn('[security] 高权限账号仍在用常见弱口令：' + highRisk.join(', ') +
      ' —— 服务器不会自动改（改了本人就登不进来）。请自己到「编辑资料」改掉，' +
      '或在 ai.config.json 里用 userPasswords 一次性重置。');
  }
}

let saveTimer = null;
function saveDB() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
      fs.renameSync(tmp, DB_FILE);
    } catch (e) {
      console.error('[db] 写入失败：', e.message);
    }
  }, 60);
}
function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  dailySnapshot();
  try {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmp, DB_FILE);
  } catch (e) {
    console.error('[db] 写入失败：', e.message);
  }
}
scrubLegacyPasswordFile();
saveNow();
ensureBootstrap();
applyPasswordResetFromConfig();

/* 忘了管理员口令时的应急通道。
   在 ai.config.json 里加一行 "adminPassword": "想用的新口令"，重启 / 重新部署后
   就会把 admin 的口令换成它，并**立刻把这一行从文件里删掉** —— 明文只在磁盘上
   活到这一次启动。（reviewerPassword 同理；任意账号用 userPasswords 映射。）
   为什么要这个：admin 的口令是首次建号时随机生成的，只打印在那一次的启动日志里，
   连库里都只有哈希；忘了就再也拿不回来，只能靠这条通道重置。
   ai.config.json 在 .gitignore 里，不会进公开仓库。 */
function applyPasswordResetFromConfig() {
  const cfgFile = path.join(__dirname, 'ai.config.json');
  let cfg = null;
  try {
    if (!fs.existsSync(cfgFile)) return;
    cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  } catch (e) { return; }
  const pairs = [['adminPassword', 'admin'], ['reviewerPassword', 'reviewer']];
  const done = [];
  /* 任意账号：{"userPasswords": {"laozhang": "123456"}}。
     显式指定就不套强度规则 —— 这是管理员手动干预，不是用户自己设密码，
     而且「老账号回不去」正是这条通道要解决的问题。只挡空口令和超长。 */
  const map = (cfg.userPasswords && typeof cfg.userPasswords === 'object') ? cfg.userPasswords : null;
  const wanted = [];
  for (const [key, username] of pairs) {
    const pw = String(cfg[key] || '').trim();
    if (pw) wanted.push([username, pw, true]);
  }
  if (map) {
    for (const [username, raw] of Object.entries(map)) {
      const pw = String(raw || '');
      if (!pw || pw.length < 4 || pw.length > 64 || /\s/.test(pw)) {
        console.warn('[security] userPasswords 里的 ' + username + ' 口令不合规（4-64 位、不含空格），跳过');
        continue;
      }
      wanted.push([username, pw, false]);
    }
  }
  for (const [username, pw, strict] of wanted) {
    const user = db.users.find((u) => u.username === username);
    if (!user) continue;
    if (strict) {
      const problem = passwordProblem(pw, username);
      if (problem) { console.warn('[security] ai.config.json 里 ' + username + ' 的口令不合规：' + problem); continue; }
    }
    user.password = makePw(pw);
    user.pwStrong = true;
    user.pwChecked = true;
    user.pwResetAt = nowMs();
    delete user.mustChangePw;
    dropUserSessions(user.id);          // 换完口令，其他设备一律下线
    done.push(username);
  }
  if (!done.length) return;
  saveNow();
  for (const [key] of pairs) delete cfg[key];
  delete cfg.userPasswords;
  try { fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n', 'utf8'); } catch (e) { /* 只读目录就算了 */ }
  console.log('[security] 已按 ai.config.json 重置口令：' + done.join(', ') + '（文件里的明文已清除）');
  secLog('pw_reset_by_config', null, { users: done.join(',') });
}

/* ------------------------------------------------------------------ */
/* 上传：真实类型校验 + 空间配额                                         */
/*                                                                     */
/* 以前只校验 dataURL 前缀，而那句 "data:image/png" 是客户端随手写的，      */
/* 塞个 HTML、压缩包、10MB 垃圾进来都照存不误。现在只认文件头魔数。        */
/* ------------------------------------------------------------------ */

const UPLOAD_MAX_ONE = 5 * 1024 * 1024;              // 单张 5MB
const UPLOAD_MAX_USER = 300 * 1024 * 1024;           // 单人 300MB
const UPLOAD_MAX_ALL = 2 * 1024 * 1024 * 1024;       // 全站 2GB

/** 只认二进制头，返回 'png' | 'jpg' | 'gif' | 'webp' | '' */
function sniffImage(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  const h6 = buf.slice(0, 6).toString('latin1');
  if (h6 === 'GIF87a' || h6 === 'GIF89a') return 'gif';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' &&
    buf.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return '';
}

/* 空间账本：启动后第一次上传时扫一遍目录，之后靠增量维护，不每次 readdir */
const upUserBytes = new Map();
let upTotalBytes = 0;
let upScanned = false;
function scanUploads() {
  if (upScanned) return;
  upScanned = true;
  try {
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      let sz = 0;
      try { sz = fs.statSync(path.join(UPLOAD_DIR, f)).size; } catch { continue; }
      upTotalBytes += sz;
      const m = /^u(\d+)-/.exec(f);
      if (m) upUserBytes.set(Number(m[1]), (upUserBytes.get(Number(m[1])) || 0) + sz);
    }
  } catch (e) { /* 目录还不存在就当 0 */ }
}

/* ------------------------------------------------------------------ */
/* 权限 / 序列化                                                        */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 会话：Cookie 优先（反向代理可能丢弃 Authorization 头）                  */
/* ------------------------------------------------------------------ */

const COOKIE_NAME = 'fq_token';
const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 86400000;

function parseCookies(req) {
  const out = {};
  const raw = String(req.headers['cookie'] || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** 依次尝试：Cookie → Authorization 头 → X-Auth-Token 头。
    注意：**不支持**把 token 放 URL 查询参数 —— URL 会进浏览器历史/Referer/服务器日志，
    等于把登录凭证到处泄露。前端也从不这么传。 */
function tokenFromReq(req) {
  const c = parseCookies(req)[COOKIE_NAME];
  if (c) return { token: c, via: 'cookie' };
  const h = String(req.headers['authorization'] || '');
  if (h.startsWith('Bearer ')) return { token: h.slice(7).trim(), via: 'authorization' };
  const x = String(req.headers['x-auth-token'] || '');
  if (x) return { token: x, via: 'x-auth-token' };
  return { token: '', via: 'none' };
}

function isHttps(req) {
  const proto = String((req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim();
  return proto === 'https' || !!(req.socket && req.socket.encrypted);
}
function sessionCookie(token, maxAgeSec, secure) {
  return COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec +
    (secure ? '; Secure' : '');
}

/* 会话表只存 token 的 SHA-256 摘要，**不存原文**。
   起因：以前 db.sessions[token] = userId，token 明文躺在 db.json 里，
   库文件一旦被读走（备份泄露、目录配错、误提交），所有人都能拿着 cookie 直接登录。
   现在 Cookie 里放的仍是原文，服务端每次算摘要去查 —— 拖库换不回登录态。
   记录结构也从「数字」升级成 { uid, at, exp }，补上服务端过期，
   避免浏览器丢了 Cookie、服务端却永远认这个 token。 */
function tokHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function sessionUid(v) {
  if (v == null) return 0;
  return typeof v === 'object' ? Number(v.uid || 0) : Number(v);
}
function sessionExpired(v) {
  return !!(v && typeof v === 'object' && v.exp && nowMs() > v.exp);
}

const MAX_SESSIONS = 3000;
function addSession(token, userId) {
  const now = nowMs();
  db.sessions[tokHash(token)] = { uid: userId, at: now, exp: now + SESSION_MS };
  const keys = Object.keys(db.sessions);
  if (keys.length > MAX_SESSIONS) {
    // 对象键序即写入顺序，先删最早的一批
    for (const k of keys.slice(0, keys.length - MAX_SESSIONS)) delete db.sessions[k];
  }
  saveNow();
}
/** 清掉某用户的会话；keepToken 传原文时保留这一个（改密码后不把自己踢下线） */
function dropUserSessions(userId, keepToken) {
  const keep = keepToken ? tokHash(keepToken) : '';
  let n = 0;
  for (const k of Object.keys(db.sessions)) {
    const v = db.sessions[k];
    if (sessionUid(v) !== userId) continue;
    if (k === keep || k === keepToken) continue;
    delete db.sessions[k];
    n++;
  }
  return n;
}
function dropSession(token) {
  if (!token) return;
  const h = tokHash(token);
  let hit = false;
  if (db.sessions[h] !== undefined) { delete db.sessions[h]; hit = true; }
  // 兼容旧库里的明文键
  if (db.sessions[token] !== undefined) { delete db.sessions[token]; hit = true; }
  if (hit) saveNow();
}

function currentUser(req) {
  const { token } = tokenFromReq(req);
  if (!token) return null;
  const h = tokHash(token);
  let rec = db.sessions[h];

  // 旧库迁移：命中明文键就地换成摘要键，老用户不会因为这次升级被踢下线
  if (rec === undefined) {
    const legacy = db.sessions[token];
    if (legacy === undefined) return null;
    delete db.sessions[token];
    const now = nowMs();
    rec = { uid: sessionUid(legacy), at: now, exp: now + SESSION_MS };
    db.sessions[h] = rec;
    saveDB();
  }

  if (sessionExpired(rec)) {
    delete db.sessions[h];
    saveDB();
    return null;
  }
  const userId = sessionUid(rec);
  if (!userId) return null;
  const u = db.users.find((x) => x.id === userId);
  if (!u || u.banned) return null;
  return u;
}

/** 称号：只能由管理员颁发（2.48）。一人可以有多条历史，界面只展示最新一条。 */
function titleOf(uid) {
  const list = (db.titles || []).filter((t) => t.userId === uid);
  if (!list.length) return '';
  return list[list.length - 1].name || '';
}
function titlesOf(uid) {
  return (db.titles || []).filter((t) => t.userId === uid)
    .sort((a, b) => b.at - a.at)
    .map((t) => ({ id: t.id, name: t.name, note: t.note || '', at: t.at, by: t.by || 0 }));
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, nickname: u.nickname,
    role: u.role, bio: u.bio, avatar: u.avatar, cover: u.cover || '', createdAt: u.createdAt,
    frame: u.frame || '',
    title: titleOf(u.id),
    private: !!u.private,
    /* 陪做角色是本人偏好，别人看到也无所谓；放在这里省得前端再拉一次 /api/me */
    cookRole: u.cookRole || null,
    followerCount: db.users.filter((x) => (x.follows || []).includes(u.id)).length,
    followingCount: (u.follows || []).length
  };
}

/* ============ 私密账号（跟抖音的「私密账号」一个意思） ============
   - 打开开关后，作品只对「已批准的粉丝」、自己、审核员/管理员可见；
   - 别人点关注不会直接成功，而是先提交申请，账号主人同意后才成为粉丝；
   - 关闭时已有粉丝保留（抖音也是这样），不会把别人清出去。
   注意「粉丝」在本站的存法：A 关注 B = A.follows 里含 B.id。
   所以「viewer 是不是 owner 的粉丝」要看 viewer.follows，而不是反过来。
   ============================================================== */
function isFollowerOf(viewer, owner) {
  if (!viewer || !owner) return false;
  return (viewer.follows || []).includes(owner.id);
}

function canSeeUserPosts(viewer, owner) {
  if (!owner) return true;
  if (!owner.private) return true;
  if (!viewer) return false;
  if (viewer.id === owner.id) return true;
  if (rankOf(viewer) >= 1) return true;      // 审核员/管理员照常看，否则没法审
  return isFollowerOf(viewer, owner);
}

/** 列表里逐条判断；umap 是可选的 id→用户索引，避免每条都 find 一遍 */
function canSeePost(viewer, p, umap) {
  const owner = umap ? umap.get(p.authorId) : db.users.find((u) => u.id === p.authorId);
  if (!canSeeUserPosts(viewer, owner)) return false;
  /* 帖子自己的可见范围。作者和审核员永远能看自己那条 ——
     否则「只谁可见」会把作者也挡在外面，改都改不了。 */
  const vis = p.visibility || 'public';
  if (vis === 'public') return true;
  if (!viewer) return false;
  if (viewer.id === p.authorId || rankOf(viewer) >= 1) return true;
  const list = p.visUsers || [];
  if (vis === 'private') return false;
  if (vis === 'exclude') return !list.includes(viewer.id);
  if (vis === 'include') return list.includes(viewer.id);
  return true;
}

function briefUser(u) {
  if (!u) return { id: 0, username: '', nickname: '已注销', role: 'user', avatar: '', frame: '', title: '' };
  return {
    id: u.id, username: u.username, nickname: u.nickname, role: u.role,
    avatar: u.avatar, frame: u.frame || '', title: titleOf(u.id)
  };
}

/** 两人之间的关系标签：互相关注 / 已关注 / 关注了你 / '' —— 聊天窗口顶部展示用 */
function relationTag(me, peer) {
  if (!me || !peer) return '';
  const iFollow = (me.follows || []).includes(peer.id);
  const followsMe = (peer.follows || []).includes(me.id);
  if (iFollow && followsMe) return '互相关注';
  if (iFollow) return '已关注';
  if (followsMe) return '关注了你';
  return '';
}

/* ============ 浏览量 / 观帖记录 ============
   「跟抖音一样」落到我们的场景就是：内容被**真正打开**才算一次播放 ——
   在信息流里划过去不算，进详情页才算；再配一条抖音式的去重：
   同一个人对同一条 30 分钟内重复打开只算 1 次（防手抖、防刷新刷量）。
   作者看自己的作品也计（抖音也计）。
   去重表放内存，不落库 —— 重启清零，但库不会因为这个动作膨胀。
   ========================================================================= */
const VIEW_DEDUPE_MS = 30 * 60 * 1000;
const viewSeen = new Map();
const VIEW_LOG_MAX = 300;      // 每人观帖记录只留最近 300 条

/* ============ 按天统计（监控中心的趋势线） ============
   抖音创作者中心那条「实时趋势」是日粒度的播放曲线，总量 views 一个数字画不出线，
   所以每个帖子额外挂一份 days = { '2026-11-13': { v,l,c,f,r } }。
   - 只在**发生变化**的时候 +1 / -1（取消点赞要减回去，否则反复点能把赞刷上天）
   - 自然日按东八区切：容器多半跑在 UTC，用本地时间会跟用户看到的日期差 8 小时
   - 只留最近 90 天，老键直接删，库不会无限涨
   ======================================================== */
const DAY_KEEP = 90;
function dayKey(ts) {
  const d = new Date(ts + 8 * 3600 * 1000);
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
}
function bumpDay(p, k, n) {
  p.days = p.days || {};
  const key = dayKey(nowMs());
  const b = p.days[key] || (p.days[key] = { v: 0, l: 0, c: 0, f: 0, r: 0 });
  b[k] = Math.max(0, (b[k] || 0) + n);
  const keys = Object.keys(p.days);
  if (keys.length > DAY_KEEP) {
    keys.sort();
    for (const old of keys.slice(0, keys.length - DAY_KEEP)) delete p.days[old];
  }
}

function bumpView(p, me) {
  const key = me.id + ':' + p.id;
  const now = nowMs();
  const last = viewSeen.get(key) || 0;
  if (now - last < VIEW_DEDUPE_MS) return { views: p.views || 0, counted: false };
  viewSeen.set(key, now);
  // 去重表别无限长：超过 8000 条就丢掉最旧的三分之一
  if (viewSeen.size > 8000) {
    [...viewSeen.keys()].slice(0, 2600).forEach((k) => viewSeen.delete(k));
  }
  p.views = (p.views || 0) + 1;
  bumpDay(p, 'v', 1);

  // 观帖记录：同一条只留最近一次，按人裁剪到 300 条
  db.viewLog = db.viewLog || [];
  db.viewLog = db.viewLog.filter((v) => !(v.userId === me.id && v.postId === p.id));
  db.viewLog.push({ userId: me.id, postId: p.id, at: now });
  const mine = db.viewLog.filter((v) => v.userId === me.id);
  if (mine.length > VIEW_LOG_MAX) {
    const drop = new Set(mine.slice(0, mine.length - VIEW_LOG_MAX));
    db.viewLog = db.viewLog.filter((v) => !drop.has(v));
  }
  saveDB();
  return { views: p.views, counted: true };
}

/* ============ 活动中心 ============
   管理员发布活动（线下聚餐、直播、联名…），登录用户浏览并报名。
   状态不落库、每次按时间现算：过了点就自动变「已结束」，不用谁记得回来点开关，
   服务器重启也不会因为「内存里的状态」丢东西。
   ======================================================== */
const ACT_STATUS_TEXT = {
  open: '报名中', full: '名额已满', closed: '报名已截止',
  started: '进行中', ended: '已结束'
};

function activityState(a) {
  const now = nowMs();
  const end = a.endAt || a.startAt;
  if (a.closed) return "ended";
  if (now > end) return "ended";
  if (a.signupEnd && now > a.signupEnd) return "closed";
  if (a.capacity > 0 && (a.signups || []).length >= a.capacity) return "full";
  if (now >= a.startAt) return "started";
  return "open";
}

function serializeActivity(a, me) {
  const st = activityState(a);
  const signups = a.signups || [];
  return {
    id: a.id,
    title: a.title,
    cover: a.cover || "",
    place: a.place || "",
    body: a.body || "",
    startAt: a.startAt,
    endAt: a.endAt || 0,
    signupEnd: a.signupEnd || 0,
    capacity: a.capacity || 0,
    signupCount: signups.length,
    joined: !!me && signups.includes(me.id),
    status: st,
    statusText: ACT_STATUS_TEXT[st] || "",
    // 报名中(open) 和 进行中(started，还没结束) 都允许报名：活动没办完前都能来，
    // 只有截止/满员/已结束(含管理员手动结束报名)才关通道
    canJoin: st === "open" || st === "started",
    mine: !!me && a.createdBy === me.id,
    createdBy: briefUser(db.users.find((u) => u.id === a.createdBy)),
    createdAt: a.createdAt
  };
}

const ACT_MAX_TITLE = 40;
const ACT_MAX_BODY = 2000;

function actText(v, max) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
}

/* 活动字段的唯一入口：发布和编辑都走这里，免得两处校验各写一套、迟早不一致。
   时间全部用毫秒时间戳传：浏览器按用户本地时区把「2026-11-20 18:30」变成绝对时刻，
   服务端只管存数字，不用猜它说的是哪个时区。 */
function parseActivityBody(b) {
  const title = actText(b.title, ACT_MAX_TITLE);
  if (title.length < 2) return { error: "活动标题至少写 2 个字" };
  const startAt = Number(b.startAt) || 0;
  if (!startAt || startAt < Date.UTC(2020, 0, 1)) return { error: "请选一个开始时间" };
  const endAt = Number(b.endAt) || 0;
  if (endAt && endAt < startAt) return { error: "结束时间不能早于开始时间" };
  const signupEnd = Number(b.signupEnd) || 0;
  if (signupEnd && signupEnd > startAt) return { error: "报名截止不能晚于活动开始" };
  // 0 = 不限人数，这是默认；上限 9999 只是为了挡住乱填的极端数字
  const capacity = Math.min(9999, Math.max(0, Math.round(Number(b.capacity) || 0)));
  const place = actText(b.place, 60);
  const body = String(b.body == null ? "" : b.body).replace(/\r\n/g, "\n").trim().slice(0, ACT_MAX_BODY);
  // 封面只收本站上传的图：外链能拿来追踪「谁看过这个活动」，也可能哪天就挂了
  let cover = String(b.cover || "").trim();
  if (cover && !/^\/uploads\/[\w./-]+$/.test(cover)) cover = "";
  return { data: { title, startAt, endAt, signupEnd, capacity, place, body, cover } };
}
/** 这条内容对「我」可见吗：观帖记录、浏览计数共用同一判断 */
function postVisibleTo(p, me) {
  if (!p) return false;
  if (p.status === 'approved') return true;
  return !!me && (p.authorId === me.id || rankOf(me) >= 1);
}

function serializePost(p, me, opts) {
  opts = opts || {};
  const author = db.users.find((u) => u.id === p.authorId);
  return {
    id: p.id,
    content: p.content,
    images: p.images || [],
    aiAssisted: !!p.aiAssisted,
    status: p.status,
    rejectReason: p.rejectReason || '',
    // 有风险的菜：审核员放行时挂的一句提醒，详情页会显示成一条黄条
    riskNote: p.riskNote || '',
    createdAt: p.createdAt,
    author: briefUser(author),
    // 浏览量：进详情页才算一次（抖音口径），见 bumpView 的说明
    views: p.views || 0,
    likeCount: (p.likes || []).length,
    liked: me ? (p.likes || []).includes(me.id) : false,
    commentCount: (p.comments || []).length,
    repostCount: (p.reposts || []).length,
    reposted: me ? (p.reposts || []).includes(me.id) : false,
    // 收藏：faved 只对本人有意义；favCount 是公开数字
    favCount: (p.favs || []).length,
    faved: me ? (p.favs || []).includes(me.id) : false,
    // 优秀饭帖：所有人可见的「优秀」徽标靠它
    featured: !!p.featured,
    featuredAt: p.featuredAt || 0,
    /* 可见范围：标签所有人都看得到（「仅自己可见」这种要让作者自己心里有数）；
       名单只回给作者和审核员 —— 把「谁被我屏蔽了」发给别人等于泄露。 */
    visibility: p.visibility || 'public',
    visCount: (p.visUsers || []).length,
    visUsers: (me && (me.id === p.authorId || rankOf(me) >= 1))
      ? (p.visUsers || []).map((id) => briefUser(db.users.find((u) => u.id === id))).filter(Boolean)
      : [],
    reportCount: opts.withReports ? db.reports.filter((r) => r.targetType === 'post' && r.targetId === p.id && r.status === 'open').length : 0,
    comments: (p.comments || []).map((c) => ({
      id: c.id,
      content: c.content,
      createdAt: c.createdAt,
      // 楼中楼只做一层：parentId 指向顶层评论，0 就是顶层。前端按它归堆
      parentId: c.parentId || 0,
      likeCount: (c.likes || []).length,
      liked: me ? (c.likes || []).includes(me.id) : false,
      canDelete: me ? (me.id === c.userId || me.id === p.authorId || rankOf(me) >= 1) : false,
      user: briefUser(db.users.find((u) => u.id === c.userId))
    })),
    canDelete: me ? (me.id === p.authorId || rankOf(me) >= 1) : false
  };
}

/** 解析前端传来的可见范围。名单只收真实存在、不是自己的账号，最多 200 个；
    只有黑/白名单两种模式才保存名单（切回公开时把旧名单留着也不会生效，
    但为了不误伤，切走就清空 —— 否则下次切回名单模式会带上很久以前的人）。 */
function readVis(b, me) {
  const vis = POST_VIS.includes(b.visibility) ? b.visibility : 'public';
  let ids = [];
  if (vis === 'exclude' || vis === 'include') {
    const raw = Array.isArray(b.visUsers) ? b.visUsers : [];
    ids = [...new Set(raw.map((x) => Number(x && typeof x === 'object' ? x.id : x)))].filter((id) =>
      Number.isInteger(id) && id > 0 && id !== (me ? me.id : -1) && db.users.some((u) => u.id === id));
    ids = ids.slice(0, 200);
  }
  return { vis: vis, ids: ids };
}

/** 私信里「转发帖子」的卡片摘要：原帖被删了返回 null，前端据此显示「内容已不存在」 */
function shareBrief(postId) {
  const p = db.posts.find((x) => x.id === postId);
  if (!p) return null;
  return {
    id: p.id,
    excerpt: (p.content || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    image: (p.images || [])[0] || '',
    author: briefUser(db.users.find((u) => u.id === p.authorId))
  };
}

/** 私信序列化：带 postId 的消息附上帖子卡片摘要；
 *  支持撤回（留占位）、仅自己删除（对本人不返回）、引用（附被引消息摘要）。 */
function msgOut(m, me) {
  const meId = me ? me.id : 0;
  // 「仅自己删除」：对删过的本人不返回这条（对方仍看得到）
  if (meId && Array.isArray(m.deletedFor) && m.deletedFor.includes(meId)) return null;
  const o = { id: m.id, content: m.content, createdAt: m.createdAt, mine: meId ? m.fromId === meId : false };
  // 能不能撤回由服务端算，避免客户端时钟不准时菜单判断跟接口对不上
  if (meId && m.fromId === meId && !m.recalled && nowMs() - m.createdAt <= 2 * 60 * 1000) o.canRecall = true;
  if (m.recalled) {
    // 撤回后不再暴露原文；前端按「你/TA 撤回了一条消息」渲染
    o.recalled = true;
    o.content = '';
    o.postId = 0;
    return o;
  }
  if (m.postId) { o.postId = m.postId; o.post = shareBrief(m.postId); }
  if (m.quoteId) {
    const q = db.messages.find((x) => x.id === m.quoteId);
    if (q && !q.recalled && !(Array.isArray(q.deletedFor) && q.deletedFor.includes(meId))) {
      const qFrom = db.users.find((u) => u.id === q.fromId);
      o.quote = {
        id: q.id,
        content: q.postId ? '［转发］一条内容' : (q.content || '').slice(0, 60),
        nickname: qFrom ? qFrom.nickname : '已注销',
        mine: q.fromId === meId
      };
    } else {
      o.quote = { id: m.quoteId, gone: true, content: '原消息已不存在', nickname: '', mine: false };
    }
  }
  if (m.toGroupId) { o.groupId = m.toGroupId; o.from = briefUser(db.users.find((u) => u.id === m.fromId)); }
  return o;
}

/** 群序列化：成员数 + 该群的未读数（传给查看者） */
function groupOut(g, me) {
  const members = g.memberIds.map((id) => db.users.find((u) => u.id === id)).filter(Boolean);
  return {
    id: g.id,
    name: g.name,
    avatar: g.avatar || '',
    ownerId: g.ownerId,
    memberCount: members.length,
    memberIds: g.memberIds.slice(),
    members: members.slice(0, 60).map(briefUser),
    createdAt: g.createdAt
  };
}

/* ------------------------------------------------------------------ */
/* 通知                                                                 */
/* ------------------------------------------------------------------ */

const NOTE_TEXT = {
  like: '赞了你的内容',
  comment: '评论了你的内容',
  follow: '关注了你',
  mention: '在内容里提到了你',
  approve: '你的内容已通过审核',
  reject: '你的内容未通过审核',
  report: '你举报的内容已被处理',
  apply: '提交了审核员申请',
  applyResult: '你的审核员申请有结果了',
  moderation: '有需要审核员处理的内容',
  // 2.48：用户反馈（发给管理员）与管理员回复（发给反馈的人）
  feedback: '提交了一条问题反馈',
  feedbackReply: '你反馈的问题有回复了',
  // 2.48：称号由管理员颁发
  title: '获得了一个新称号'
};

function pushNote(userId, type, actorId, extra) {
  extra = extra || {};
  if (!userId || userId === actorId) return;
  const target = db.users.find((u) => u.id === userId);
  if (!target) return;
  db.notifications.unshift({
    id: db.seq++,
    userId: userId,
    type: type,
    actorId: actorId || 0,
    postId: extra.postId || 0,
    activityId: extra.activityId || 0,
    text: extra.text || '',
    read: false,
    createdAt: nowMs()
  });
  const mine = db.notifications.filter((n) => n.userId === userId);
  if (mine.length > 200) {
    const cutoff = mine[200].id;
    db.notifications = db.notifications.filter((n) => n.userId !== userId || n.id >= cutoff);
  }
}

const MENTION_RE = /@([a-zA-Z0-9_]{3,20})/g;
function notifyMentions(content, actor, postId, prefix) {
  const seen = new Set();
  let m;
  MENTION_RE.lastIndex = 0;
  while ((m = MENTION_RE.exec(String(content || '')))) {
    const uname = m[1].toLowerCase();
    if (seen.has(uname)) continue;
    seen.add(uname);
    const u = db.users.find((x) => x.username.toLowerCase() === uname);
    if (u && u.id !== actor.id) {
      pushNote(u.id, 'mention', actor.id, { postId: postId, text: prefix || '' });
    }
  }
}

/* ------------------------------------------------------------------ */
/* HTTP 工具                                                            */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

/* ------------------------------------------------------------------ */
/* 安全响应头                                                            */
/* ------------------------------------------------------------------ */

/* 前端零外部依赖（无外链脚本/字体/图片），所以 CSP 可以收得很紧：
   - default-src 'self'：默认只允许同源
   - script-src 'self'：脚本只跑自己的（app.js 无 eval / 无内联事件属性）
   - style-src 'self' 'unsafe-inline'：前端有较多内联 style="" 属性，放行内联样式
   - img-src 'self' data: blob:：头像/配图走同源，另有 data-URI 背景与 blob 预览
   - connect-src 'self'：只允许请求自己的接口（防被脚本外传数据）
   - frame-ancestors 'none'：禁止被任何站点用 iframe 嵌套（防点击劫持） */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

/* 一套通用安全头。x-forwarded-proto 用来判断是否在 HTTPS 后面，决定要不要发 HSTS。 */
function securityHeaders(req, extra) {
  const h = Object.assign({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    /* camera 从 2.44 起对全站放行：做饭模式是 SPA 里的一个层，
       没有独立路径可以单独放行（#/... 不会到达服务端），
       所以只能按源放开 —— script-src 'self' 已经保证跑的都是自己的脚本。
       microphone 仍然全站关死：这一版只说不听，页面从不申请音频。 */
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=(self), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    // Flash/PDF 之类插件不许跨域加载本站资源
    'X-Permitted-Cross-Domain-Policies': 'none',
    // 别让浏览器替我们预解析/预连接（减少信息外泄与无谓请求）
    'X-DNS-Prefetch-Control': 'off',
    // 把本站放进独立的 agent cluster，隔绝跟其他站点共享进程侧信道
    'Origin-Agent-Cluster': '?1',
    // 不让搜索引擎收录 / 不让爬虫把页面索引进索引
    'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet'
  }, extra || {});
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto === 'https' || req.socket.encrypted) {
    h['Strict-Transport-Security'] = 'max-age=15552000; includeSubDomains';
  }
  return h;
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, securityHeaders(res._req, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }));
  res.end(body);
}

/* 请求体「空闲」超时：只要连续 15s 没有新字节就断开。
   server.requestTimeout 只限制总时长（120s），攻击者每 10 秒挤一个字节，
   就能把连接占满 2 分钟 —— 几百条这样的连接足以让新用户连不上。
   注意是「空闲」而不是「总时长」：正常上传 5MB 图片可能慢，但只要在传就不打断。 */
const BODY_IDLE_MS = 15 * 1000;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let len = 0;
    let over = false;
    let settled = false;
    let idle = null;
    const chunks = [];

    const stop = (fn, v) => {
      if (settled) return;
      settled = true;
      if (idle) clearTimeout(idle);
      fn(v);
    };
    const arm = () => {
      if (settled) return;
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => {
        const err = new Error('请求传得太慢，已断开，请重试');
        err.status = 408;
        stop(reject, err);
        // 先把 408 回出去，再收连接：立刻 destroy 的话客户端只能看到「连接被重置」
        setTimeout(() => { if (!req.destroyed) req.destroy(); }, 500).unref();
      }, BODY_IDLE_MS);
      if (idle.unref) idle.unref();
    };
    arm();

    req.on('data', (c) => {
      if (settled || over) return;          // 已超限：后面的字节直接丢弃，别继续吃内存
      len += c.length;
      if (len > MAX_BODY) {
        over = true;
        // 以前是 req.destroy()，客户端只会看到「连接被重置 / 网络失败」；
        // 现在抛一个带状态码的错误，由外层回 413，用户能看懂发生了什么。
        const err = new Error('请求体太大了');
        err.status = 413;
        stop(reject, err);
        return;
      }
      chunks.push(c);
      arm();
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return stop(resolve, {});
      try { stop(resolve, JSON.parse(raw)); }
      catch (e) {
        const err = new Error('JSON 格式错误');
        err.status = 400;
        stop(reject, err);
      }
    });
    req.on('error', (e) => stop(reject, e));
    req.on('close', () => {
      // 客户端中途拔线：别让 Promise 永远挂着（每个挂住的请求都是一份泄漏）
      if (!settled) stop(reject, Object.assign(new Error('连接已断开'), { status: 499 }));
    });
  });
}

/** 简单滑动窗口限流 */
const buckets = new Map();
/* 限流表本身也是内存。key 里带 IP，被大量不同来源刷时会一直长 ——
   主表封顶 3 万条（约几 MB），满了先清过期，再丢最早的一批。
   丢掉的后果只是「某个 key 的计数归零」，比 OOM 打挂进程划算得多。 */
const BUCKET_MAX = 30000;
const LOGIN_FAILS_MAX = 5000;

function sweepBuckets(now) {
  for (const [k, b] of buckets) if (now - b.start > 10 * 60000) buckets.delete(k);
}

function rateLimit(key, max, windowMs) {
  const now = nowMs();
  let b = buckets.get(key);
  if (!b || now - b.start > windowMs) {
    if (!buckets.has(key) && buckets.size >= BUCKET_MAX) {
      sweepBuckets(now);
      if (buckets.size >= BUCKET_MAX) {
        let drop = Math.ceil(BUCKET_MAX / 4);
        for (const k of buckets.keys()) {
          if (drop-- <= 0) break;
          buckets.delete(k);
        }
      }
    }
    b = { start: now, n: 0 };
    buckets.set(key, b);
  }
  b.n += 1;
  return b.n <= max;
}
setInterval(() => {
  const now = nowMs();
  sweepBuckets(now);
  // 登录失败表也要收：攻击者能造出无数「IP+用户ID」组合把它撑大。
  // 但必须留够一个计数窗口（1 小时）—— 清得太快等于帮攻击者把失败次数归零。
  for (const [k, r] of loginFails) {
    const expired = r.until && now > r.until;
    const stale = !r.until && now - (r.first || 0) > 60 * 60000;
    if (expired || stale) loginFails.delete(k);
  }
  if (loginFails.size > LOGIN_FAILS_MAX) {
    let drop = loginFails.size - LOGIN_FAILS_MAX;
    for (const k of loginFails.keys()) {
      if (drop-- <= 0) break;
      loginFails.delete(k);
    }
  }
}, 5 * 60000).unref();

/* 账号级失败锁定：防止有人换 IP / 批量撞库去猜某个账号的密码。
   连续失败累计到上限就锁一段时间，成功登录清零。 */
const LOGIN_FAIL_MAX = 8;
const LOGIN_LOCK_MS = 10 * 60000;
const loginFails = new Map(); // username(lower) -> { n, until }
function loginLocked(username) {
  const rec = loginFails.get(username);
  if (!rec) return false;
  if (rec.until && nowMs() < rec.until) return true;
  if (rec.until && nowMs() >= rec.until) { loginFails.delete(username); return false; }
  return false;
}
function loginFail(key) {
  const rec = loginFails.get(key) || { n: 0, until: 0, first: nowMs() };
  rec.n += 1;
  if (rec.n >= LOGIN_FAIL_MAX) rec.until = nowMs() + LOGIN_LOCK_MS;
  loginFails.set(key, rec);
}
function loginOk(key) { loginFails.delete(key); }

/* 取客户端 IP。
   注意：XFF 最左边那一段是**客户端可伪造**的（攻击者随便填就能绕限流），
   只有最右边、由我们前方那层反向代理追加的那段才可信。所以这里取 XFF 的**最后一段**。
   没有 XFF 时退回到 socket 地址。
   另：直连部署（前面没有反代）时 XFF 完全不可信，用 FQ_TRUST_PROXY=0 关掉。 */
const TRUST_PROXY = String(process.env.FQ_TRUST_PROXY || '1') !== '0';

/* 真实 IP 到底藏在哪个头里，**必须按部署环境确认后再配**，不能瞎猜。
   原因：如果这里无条件信任 X-Real-IP / CF-Connecting-IP 这类头，而网关并不覆盖它们，
   攻击者自己带一个就成了「换 IP 绕限流 + 栽赃别人被封」。
   所以默认不认任何额外头；确认网关会覆盖之后，再配 FQ_IP_HEADER（或 ai.config.json 的 ipHeader）。
   怎么确认：以管理员身份打开 /ops → 「网关诊断」，看网关到底给了什么。 */
const IP_HEADER = String(process.env.FQ_IP_HEADER || EXTRA_CFG.ipHeader || '').toLowerCase().trim();

/** 看一个「客户端声称的 IP」能不能用：只接受公网地址，内网/环回一律当没有 */
function usableIp(v) {
  const s = normalizeIp(String(v || '').split(',')[0].trim());
  if (!s || s === 'unknown') return '';
  if (!/^[0-9a-f:.]+$/i.test(s) || s.indexOf(':') < 0 && !/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return '';
  // 环回 / 私网 / 链路本地 —— 是网关自己的地址，不是访客的
  if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(s)) return '';
  if (s === '::1' || /^f[cd]/i.test(s) || /^fe80:/i.test(s)) return '';
  return s;
}

/** 把 ::ffff:1.2.3.4 归一成 1.2.3.4 —— 否则同一个地址会算出两个限流 key */
function normalizeIp(s) {
  const v = String(s || '').trim();
  return v.replace(/^::ffff:/i, '').toLowerCase() || 'unknown';
}

/* 真实客户端 IP。这里踩过一个很贵的坑：
   线上网关（CloudStudio / EdgeOne）转发的形态是
     x-real-ip:      125.94.249.39
     x-forwarded-for: 125.94.249.39, 10.192.198.228, ::ffff:172.24.0.1
   也就是说**真实 IP 在第一段**，最后一段是网关自己的内网地址。
   以前取 XFF 最后一段，导致线上所有访客都被看成 172.24.0.1 —— 限流变成全站共用一个额度、
   封禁变成「要么封所有人要么谁都封不了」。安全控制台一打开就露了这个馅。

   判据（两个条件同时满足才认第一段，避免被「自己带一个 XFF」骗过去）：
     1) 第一段是公网地址；
     2) 最后一段是内网/环回 —— 说明这个请求确实穿过了代理，且代理在后面追加了自己。
   再叠一层：如果同时还带了 x-real-ip，必须和第一段一致，否则不认。
   直连（没有代理）时 XFF 根本不存在，直接落回 socket 地址。 */
function realClientIp(req) {
  const parts = String(req.headers['x-forwarded-for'] || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  const first = usableIp(parts[0]);
  if (!first) return '';
  const claimed = usableIp(req.headers['x-real-ip']);
  if (claimed) return claimed === first ? first : '';
  // 后面必须跟着「非公网」的一段，才算真的过了代理
  if (parts.length >= 2 && !usableIp(parts[parts.length - 1])) return first;
  return '';
}

function clientIp(req) {
  if (TRUST_PROXY) {
    // 手工指定的头优先（别的部署环境用）；只认公网地址
    if (IP_HEADER) {
      const v = usableIp(req.headers[IP_HEADER]);
      if (v) return v;
    }
    const real = realClientIp(req);
    if (real) return real;
    const xff = String(req.headers['x-forwarded-for'] || '');
    if (xff) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length) return normalizeIp(parts[parts.length - 1]);
    }
  }
  return normalizeIp((req.socket && req.socket.remoteAddress) || 'unknown');
}

/* 会话令牌要不要在响应体里再回一份：
   浏览器（同源 XHR/fetch 的 POST 一定带 Origin）→ 不给，只走 HttpOnly Cookie。
   这样即便将来前端误存 localStorage，一次 XSS 也偷不到「可长期使用的明文令牌」——
   红队报告 P5 说的就是这个折扣。
   脚本 / 原生客户端（不带 Origin）→ 给，它们本来也没有 Cookie 罐。 */
function bodyToken(req, token) {
  const origin = String((req && req.headers && req.headers.origin) || '');
  return origin ? undefined : token;
}

function clean(s, max) {
  return String(s == null ? '' : s).trim().slice(0, max || 4000);
}/* 短哈希：只用来做缓存 key（同一段正文 = 同一个 key），不做安全用途 */
function hashStr(s) {
  return crypto.createHash('sha1').update(String(s || '')).digest('hex').slice(0, 16);
}

function findUserByName(name) {
  const n = String(name || '').toLowerCase();
  return db.users.find((u) => u.username.toLowerCase() === n) || null;
}

/* ------------------------------------------------------------------ */
/* AI 小饭：发帖助手                                                     */
/*                                                                     */
/* 这里只有一件事：把作者写好的草稿润色，绝不替他创作。                    */
/* 1) 配了 FQ_AI_KEY（OpenAI 兼容）或本机 Ollama → 模型润色 + aiPolishCheck */
/*    逐项验货，多一个数字/食材就退回重写；                              */
/* 2) 没模型或模型不老实 → aiPolishLocal：只改标点断句分段，不可能编内容。 */
/* ------------------------------------------------------------------ */

const AI_DAILY_LIMIT = 30;          // 每人每天 30 次，够玩，也防刷
const AI_CACHE_MAX = 300;
const aiCache = new Map();          // 文本|seed -> 结果，重复点不再算钱

/* 食材同义词：只收不会误伤的写法（别加裸「蛋」，否则蛋糕也会命中鸡蛋） */
const AI_SYN = {
  '鸡蛋': ['鸡蛋', '蛋液', '蛋花', '土鸡蛋', '鸡蛋液'],
  '番茄': ['番茄', '西红柿'],
  '面条': ['面条', '挂面', '拉面', '手擀面', '拌面', '汤面', '炒面', '意面'],
  '米饭': ['米饭', '剩饭', '剩米饭', '隔夜饭'],
  '猪肉': ['猪肉', '里脊', '肉丝', '肉末', '肉片', '前腿肉'],
  '五花肉': ['五花肉', '带皮肉'],
  '牛肉': ['牛肉', '牛腩', '肥牛'],
  '牛腩': ['牛腩', '牛肋条'],
  '鸡翅': ['鸡翅', '翅中', '翅根'],
  '鸡肉': ['鸡肉', '鸡腿', '鸡胸', '鸡丁', '整鸡'],
  '排骨': ['排骨', '肋排', '小排'],
  '豆腐': ['豆腐', '嫩豆腐', '老豆腐', '内酯豆腐'],
  '土豆': ['土豆', '马铃薯', '洋芋'],
  '青椒': ['青椒', '尖椒', '螺丝椒'],
  '西兰花': ['西兰花', '西蓝花'],
  '包菜': ['包菜', '卷心菜', '圆白菜'],
  '虾': ['虾', '基围虾', '虾仁', '对虾'],
  '粉丝': ['粉丝', '龙口粉丝'],
  '香菇': ['香菇', '干香菇'],
  '青菜': ['青菜', '小白菜', '油菜', '菠菜', '生菜'],
  '茄子': ['茄子'],
  '黄瓜': ['黄瓜'],
  '冬瓜': ['冬瓜'],
  '紫菜': ['紫菜'],
  '燕麦': ['燕麦', '麦片'],
  '牛奶': ['牛奶', '酸奶'],
  '面包': ['面包', '吐司'],
  '年糕': ['年糕'],
  '韭菜': ['韭菜'],
  '面粉': ['面粉', '面团'],
  '花生': ['花生', '花生米'],
  '咖喱': ['咖喱'],
  '银耳': ['银耳'],
  '梨': ['梨', '雪梨'],
  '皮蛋': ['皮蛋', '松花蛋'],
  '蒜苔': ['蒜苔', '蒜薹']
};

/* ------------------------------------------------------------------ */
/* 润色的三条闸门                                                       */
/*                                                                     */
/* 这一版不再「替用户生成内容」，只做润色。原因：以前是菜谱库 + 关键词打分，*/
/* 用户写「番茄 鸡蛋」，吐出来的却是一份通用教程——食材、火候、用量全是编  */
/* 的，和作者想发的东西没关系，读着就假。现在作者的每个信息点都必须留着，  */
/* 只允许动语序、标点、分段和明显啰嗦的词。                              */
/*                                                                     */
/* 1) 提示词写死「不增不删不改」；                                       */
/* 2) 模型交稿后过 aiPolishCheck：多一个数字、多一样食材、多一句否定就退回；*/
/* 3) 两遍都不合格 → aiPolishLocal，它物理上只做排版，不可能编内容。      */
/* ------------------------------------------------------------------ */

const AI_POLISH_SYSTEM = [
  '你是「饭圈」美食社区的文字编辑。作者已经写好了草稿，你只负责润色，不负责创作。',
  '',
  '【铁律：内容一个字都不能改】',
  '1. 草稿里出现的食材、用量、时间、火候、步骤、味道、价格、地点、人物、评价、情绪，统统保留原样：不许加、不许删、不许改。',
  '2. 草稿没写的细节一律不补。不要替作者加配料、加口感、加比喻、加心理活动、加背景故事。',
  '3. 不许换菜。作者写什么菜就是什么菜，别换成你更熟的同类菜；也别把「有点咸」改成「咸淡刚好」。',
  '4. 不许把作者的判断反过来说。他说「不太成功」，你不能写成「意外好吃」。',
  '',
  '【你只做这些】',
  '- 理顺语序：把绕的、倒装的句子说顺。',
  '- 断句和分段：长句拆短，补足标点，让读起来有节奏。',
  '- 删赘词：口头禅（嗯、然后、就是、反正、真的、感觉）连用时去掉多余的。',
  '- 换更准的词：把含糊的说法说清楚，但意思和程度不能变。',
  '- 标题：从正文已有的信息里提炼一句，不超过 20 字，不加「标题：」。',
  '- 话题标签：只从正文出现过的词里挑 2-3 个，每个 2-5 个字。',
  '',
  '【体裁】',
  '- body 是润色后的正文，长度不超过原稿的 1.3 倍，可以分 1-3 段，段之间用 \\n\\n。',
  '- 保留作者的语气：他写得随意就还是随意，别写成广告文案、美食博主腔或散文。',
  '- 不要 emoji，不要列表符号，不要「总之」「希望对你有帮助」这类收尾，不提 AI。',
  '',
  '【润色的力度】',
  '允许换句式、调语序、合并啰嗦的表达——事实层不动，表达层要有明显提升。只改标点不算润色。',
  '如果原稿本来就利落，保持原样是对的，不要为了改而改。',
  '',
  '示例一',
  '草稿：今天做了可乐鸡翅，还不错，就是有点甜，下次少放点可乐',
  '输出：{"title":"可乐鸡翅，甜了一点","body":"今天的可乐鸡翅还算成功，就是甜了些，下次少倒点可乐。","tags":["可乐鸡翅","家常菜"]}',
  '',
  '示例二',
  '草稿：戚风烤了40分钟中间还是塌了可能是蛋白没打好而且我忘了预热烤箱',
  '输出：{"title":"戚风又塌了，问题在蛋白","body":"戚风烤了 40 分钟，中间还是塌了。大概是蛋白没打好，再加上忘了预热烤箱。","tags":["戚风","烘焙"]}',
  '',
  '示例三',
  '草稿：嗯然后就是那个番茄炒蛋真的超级好吃，我放了两勺糖',
  '输出：{"title":"两勺糖的番茄炒蛋","body":"番茄炒蛋真的好吃，我放了两勺糖。","tags":["番茄炒蛋","家常菜"]}',
  '',
  '只输出 JSON：{"title":"...","body":"...","tags":["..."]}'
].join('\n');

function aiHasIng(text, name) {
  const list = AI_SYN[name] || [name];
  return list.some((w) => text.includes(w));
}

/* 数字归一：3、三、十、十五、1.5 都换成可比较的字面量。
   润色最容易翻车的就是这里——原文「烤 40 分钟」被写成「烤 30 分钟」。 */
const AI_CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function aiCnToNum(s) {
  if (!s) return null;
  if (s === '十') return 10;
  if (s.length === 1) return AI_CN_DIGIT[s] == null ? null : AI_CN_DIGIT[s];
  if (s.length === 2 && s[0] === '十') {
    const b = AI_CN_DIGIT[s[1]];
    return b == null ? null : 10 + b;
  }
  if (s.length <= 3 && s[1] === '十') {
    const a = AI_CN_DIGIT[s[0]];
    const b = s.length === 3 ? AI_CN_DIGIT[s[2]] : 0;
    return a == null || b == null ? null : a * 10 + b;
  }
  return null;
}

/* 中文数字只有后面跟着量词才算「数字」，否则「一点」「一下」「一起」「两下」
   全是误伤——第一版就是这么把好稿退回的。 */
const AI_NUM_WORD = '分钟|小时|秒钟|秒|分钟|天|克|毫升|升|度|成|个|勺|碗|斤|两|片|块|条|根|颗|张|层|寸|人|次|分|档|周|月|年|岁|杯|把|滴';

/* 数字校验用的「信息量数字」集合。
   1 一律不算：「一碗面」「一点盐」「一起」里的「一」是冠词不是用量，
   算进去会把「下了碗面」→「深夜一碗面」这种纯修辞判成偷加数字。
   跳过 1 不会漏检：改大 → 输出多出那个数被抓；改小 → 原文的数在输出里找不到被抓。 */
function aiNums(s) {
  const set = new Set();
  const t = String(s || '');
  t.replace(/\d+(?:\.\d+)?/g, (m) => {
    const v = Number(m);
    if (v !== 1) set.add(String(v));
    return m;
  });
  // 中文数字要带量词
  t.replace(new RegExp('([零一二两三四五六七八九十]+)\\s*(?=' + AI_NUM_WORD + ')', 'g'), (m, g) => {
    const v = aiCnToNum(g);
    if (v != null && v !== 1) set.add(String(v));
    return m;
  });
  return set;
}

const AI_NEG_RE = /[不没别勿未甭]/;

/* 调味料也得守：作者没写「蒜末」，就不能替他加。只收常见、不会误伤的写法。 */
const AI_SEASONINGS = {
  '盐': ['盐'], '糖': ['糖'], '生抽': ['生抽'], '老抽': ['老抽'], '酱油': ['酱油'],
  '蚝油': ['蚝油'], '料酒': ['料酒'], '醋': ['醋'], '蒜': ['蒜'], '姜': ['姜'], '葱': ['葱花', '小葱', '大葱'],
  '辣椒': ['辣椒', '小米辣'], '胡椒': ['胡椒'], '淀粉': ['淀粉', '生粉'],
  '花椒': ['花椒'], '八角': ['八角'], '香油': ['香油', '芝麻油'], '芝麻': ['芝麻'],
  '孜然': ['孜然'], '蜂蜜': ['蜂蜜'], '黄油': ['黄油'], '芝士': ['芝士', '奶酪'],
  '奶油': ['淡奶油', '奶油'], '味精': ['鸡精', '味精'], '豆瓣酱': ['豆瓣酱'],
  '番茄酱': ['番茄酱', '番茄膏'], '酵母': ['酵母'], '泡打粉': ['泡打粉']
};

/* 交稿检查：把模型偷偷加/删的东西揪出来。返回空数组才算合格。 */
function aiPolishCheck(src, out) {
  const a = String(src || '');
  const b = String((out && out.title) || '') + ' ' + String((out && out.body) || '');
  const bad = [];
  const na = aiNums(a);
  const nb = aiNums(b);
  nb.forEach((n) => { if (!na.has(n)) bad.push('多出数字「' + n + '」'); });
  na.forEach((n) => { if (!nb.has(n)) bad.push('漏掉数字「' + n + '」'); });
  const groups = [AI_SYN, AI_SEASONINGS];
  groups.forEach((dict) => {
    Object.keys(dict).forEach((name) => {
      const has = (t) => (dict[name] || [name]).some((w) => t.includes(w));
      const inA = has(a);
      const inB = has(b);
      if (inA && !inB) bad.push('漏掉「' + name + '」');
      if (!inA && inB) bad.push('多出「' + name + '」');
    });
  });
  if (!AI_NEG_RE.test(a) && AI_NEG_RE.test(b)) bad.push('多出否定说法');
  return bad;
}

/* ---------------- 本地润色：只排版，不写字 ---------------- */

const AI_LINE_MAX = 30;            // 一句超过这么多字就在逗号处断开
const AI_VERB_RE = '炒|蒸|煮|焖|烤|烧|炖|煎|拌|炸|卤|爆|炝|烩|熬|汆|涮|凉拌';
/* 只剥「我 / 做了」这种废话开头。时间词（今天、昨晚）是信息，留着。 */
const AI_LEAD_RE = /^(?:我|我们|自己|在家|一个人)\s*(?:做了个|做了一份|做了一锅|做了|弄了|炒了|煮了|烤了|炖了|煎了|拌了|试了|挑战了|安排了|搞了|吃了|吃到了|做|弄|炒|煮|烤|试)?\s*/;

const AI_SCENES = [
  ['减脂餐', /减脂|低卡|低脂|轻食|健身|控糖/],
  ['早餐', /早餐|早饭|早上吃|早点/],
  ['夜宵', /夜宵|宵夜|深夜|半夜吃/],
  ['下饭菜', /下饭|拌饭|配饭|盖饭/],
  ['快手菜', /十分钟|半小时|快手|简单|随便做|懒人/],
  ['汤羹', /汤|羹/],
  ['烘焙', /烤|烘焙|戚风|蛋糕|面包|吐司|饼干/],
  ['甜品', /甜点|甜品|糖水|布丁|冰淇淋|冰激凌|慕斯|蛋挞/],
  ['凉菜', /凉拌|冰镇|冷盘/],
  ['面食', /面条|面食|挂面|拉面|饺子|包子|馒头/]
];

/* 句首口头禅：「嗯然后就是那个番茄炒蛋」→「番茄炒蛋」。
   「然后」「就是」单独出现时可能是真的先后顺序（然后加盐），只在它后面紧跟
   另一个口头语时才删，别把顺序词当垃圾扔掉。 */
function aiStripFillers(t) {
  let prev;
  let n = 0;
  do {
    prev = t;
    t = t.replace(/(^|[。！？\n])\s*(?:嗯+|呃+|额+|em+|那个|内个|就是说|怎么说呢|说实话|讲真|有一说一|反正|嘛)[，,、\s]*/gi, '$1');
    t = t.replace(/(^|[。！？\n])\s*(?:然后|就是|其实)\s*(?=嗯|呃|那个|内个|就是|然后|其实|反正|说|怎么|嘛)/gi, '$1');
    n++;
  } while (t !== prev && n < 6);
  return t;
}

/* 标点归一 + 去复读 + 去句首口头禅。这里一个字都不增删内容。 */
function aiTidy(raw) {
  let t = String(raw || '').replace(/\r/g, '');
  t = t.replace(/[ \t\u3000]+/g, ' ').trim();
  t = t.replace(/([，。！？；：、])\1+/g, '$1');
  t = t.replace(/!{2,}/g, '！').replace(/\?{2,}/g, '？');
  // 中文语境里的半角标点（前后是汉字才换，英文/数字里不动）
  t = t.replace(/([\u4e00-\u9fa5])\s*,\s*/g, '$1，')
    .replace(/([\u4e00-\u9fa5])\s*;\s*/g, '$1；')
    .replace(/([\u4e00-\u9fa5])\s*:\s*/g, '$1：')
    .replace(/([\u4e00-\u9fa5])\s*!\s*/g, '$1！')
    .replace(/([\u4e00-\u9fa5])\s*\?\s*/g, '$1？')
    .replace(/([\u4e00-\u9fa5])\s*\.\s*(?=[\u4e00-\u9fa5]|$)/g, '$1。');
  // 「然后然后」「就是就是」这类复读压成一个；程度上叠词（超级超级）同理
  t = t.replace(/(然后|就是|而且|但是|所以|因为|真的|感觉|其实|基本)\1+/g, '$1');
  t = t.replace(/(超级|非常|特别|十分|实在|极其|贼|巨)\1+/g, '$1');
  // 中文和数字之间留一个空格，读起来不挤；标点只动排版，不动字
  t = t.replace(/([\u4e00-\u9fa5])(\d)/g, '$1 $2').replace(/(\d)([\u4e00-\u9fa5])/g, '$1 $2');
  t = aiStripFillers(t);
  // 连续换行压成一个空行
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

const aiBare = (x) => x.replace(/[，。！？；：、\s]/g, '').length;

/* 按句号切成句子，过长的句子在逗号处断开（逗号换句号，不改字） */
function aiLines(t) {
  const out = [];
  const sents = t.split(/(?<=[。！？；\n])/).map((x) => x.trim()).filter(Boolean);
  for (const sent of sents) {
    if (aiBare(sent) <= AI_LINE_MAX) { out.push(sent); continue; }
    const parts = sent.split(/(?<=[，；：])/).map((x) => x.trim()).filter(Boolean);
    if (parts.length < 2) { out.push(sent); continue; }
    let cur = '';
    for (const p of parts) {
      if (cur && aiBare(cur + p) > AI_LINE_MAX) {
        out.push(cur.replace(/[，；：]$/, '。'));
        cur = p;
      } else {
        cur += p;
      }
    }
    if (cur) out.push(cur);
  }
  return out.map((x) => (/[。！？]$/.test(x) ? x : x + '。')).filter((x) => aiBare(x) > 0);
}

/* 两三句一段，读起来不闷 */
function aiParagraphs(lines) {
  const paras = [];
  let cur = [];
  let n = 0;
  for (const ln of lines) {
    cur.push(ln);
    n += aiBare(ln);
    if (cur.length >= 2 && n >= 28) { paras.push(cur.join('')); cur = []; n = 0; }
  }
  if (cur.length) paras.push(cur.join(''));
  return paras;
}

/* 从原文里找「食材 + 做法」当菜名；找不到就退回首句 */
function aiDishName(t) {
  for (const name of Object.keys(AI_SYN)) {
    for (const w of AI_SYN[name]) {
      const m = new RegExp(w + '\\s*(' + AI_VERB_RE + ')\\s*([\\u4e00-\\u9fa5]{0,3})').exec(t);
      if (m) return (w + m[1] + (m[2] || '')).replace(/的$/, '').slice(0, 14);
    }
  }
  return '';
}

function aiTitleOf(t) {
  const dish = aiDishName(t);
  if (dish.length >= 3) return dish;
  const first = (t.split(/[。！？；\n]/)[0] || t).replace(/[，。！？；：、\s]+$/, '');
  const cut = (first.replace(AI_LEAD_RE, '').trim() || first).replace(/[，。！？；：、\s]+$/, '');
  // 短句直接当标题，别拼成一长串没有标点的东西
  if (cut.length <= 16) return cut;
  const clauses = cut.split(/[，、]/).filter(Boolean).slice(0, 2);
  const joined = clauses.join('，');
  if (joined.length <= 20) return joined;
  return (clauses[0] || cut).slice(0, 20).replace(/[，。！？；：、\s]+$/, '');
}

/* 标签只从原文里取词：食材 + 原文说到的场景，不硬凑 */
function aiTagsOf(t) {
  const tags = [];
  const dish = aiDishName(t);
  if (dish && dish.length <= 6) tags.push(dish);
  Object.keys(AI_SYN).forEach((name) => {
    if (tags.length < 2 && aiHasIng(t, name) && !tags.includes(name)) tags.push(name);
  });
  for (const pair of AI_SCENES) {
    if (tags.length >= 3) break;
    if (pair[1].test(t) && !tags.includes(pair[0])) tags.push(pair[0]);
  }
  if (tags.length < 2 && !tags.includes('家常菜')) tags.push('家常菜');
  return tags.slice(0, 3);
}

/* 没有模型时的兜底：把作者的话理顺、断句、分段。
   这里只调用标点和字符串操作，物理上不可能编出原文没有的内容。 */
function aiPolishLocal(raw) {
  const tidy = aiTidy(raw);
  if (!tidy) return null;
  const title = aiTitleOf(tidy);
  const body = aiParagraphs(aiLines(tidy)).join('\n\n').slice(0, 2200);
  const tags = aiTagsOf(tidy);
  if (!body) return null;
  const content = title + '\n\n' + body + '\n\n' + tags.map((x) => '#' + x + '#').join(' ');
  return { title, dish: title, body, tags, text: content, provider: 'local' };
}

/* 模型吐出来的东西不一定干净：可能带 ```json 包裹、可能前后多一句话。
   这里统一抽成 { title, body, tags }，抽不出来就返回 null，让上层换引擎。 */
function aiShape(raw, provider) {
  let obj = null;
  const s = String(raw || '').replace(/```json|```/g, '').trim();
  try { obj = JSON.parse(s); } catch (e) {
    const m = /{[\s\S]*}/.exec(s);
    if (m) { try { obj = JSON.parse(m[0]); } catch (e2) { obj = null; } }
  }
  if (!obj) return null;
  const title = clean(obj.title, 40);
  const body = clean(obj.body, 2200);
  if (!title || !body) return null;
  let tags = Array.isArray(obj.tags) ? obj.tags : [];
  tags = tags.map((t) => clean(t, 12).replace(/^#+|#+$/g, '')).filter(Boolean).slice(0, 3);
  if (!tags.length) tags = ['家常菜'];
  const content = title + '\n\n' + body + '\n\n' + tags.map((t) => '#' + t + '#').join(' ');
  return { title, dish: title, body, tags, text: content, provider };
}

/* 通义千问（qwen3 系列）默认会先「想一遍」再回答，思考 token 会把额度吃光。
   实测同一句：开思考 8.3 秒 / 462 token，关掉 0.5 秒 / 54 token。
   百炼兼容模式认 enable_thinking:false；别家不认这个字段，所以只对通义系默认关，
   想强行开/关就用 FQ_AI_THINKING=on|off。 */
function aiNoThink(base) {
  const v = String(process.env.FQ_AI_THINKING || '').toLowerCase();
  if (['off', 'false', '0', 'no'].includes(v)) return true;
  if (['on', 'true', '1', 'yes'].includes(v)) return false;
  return /aliyuncs\.com|dashscope/.test(String(base || ''));
}

function aiCloudBody(base, body) {
  return aiNoThink(base) ? Object.assign({ enable_thinking: false }, body) : body;
}

/* 先让模型润色，再由代码验货。
   云端 key 和本机 Ollama 的先后顺序在 aiRaw() 里已经排好了（云 → 本机），
   这里只负责提示词、交稿检查和「不合格退回重写」。 */
async function aiComposeByModel(text, seed) {
  const ask = '作者的草稿（只润色，内容一个字都不能改）：\n"""\n' + text + '\n"""\n\n' +
    (seed ? '换一种说法再润一遍，信息点必须和草稿完全一致。' : '请按规则润色。');
  // 输出上限跟着草稿长度走：长帖子给得太少会被截成半截 JSON，白花一次钱
  const maxTokens = Math.min(2400, 400 + Math.round(text.length * 1.2));
  const first = await aiRaw(AI_POLISH_SYSTEM, ask, { maxTokens, temperature: seed ? 0.72 : 0.5 });
  if (!first) return null;
  let out = aiShape(first.raw, first.provider);
  if (!out) return null;

  let bad = aiPolishCheck(text, out);
  if (!bad.length) return out;

  // 超范围就点名退回，让它自己把多出来的删掉；第二遍还不老实就交给本地，宁可朴素也不编
  console.log('  ✎  润色超范围，退回重写：' + bad.slice(0, 4).join('、'));
  const fix = ask + '\n\n上一版违反了铁律：' + bad.slice(0, 5).join('；') +
    '。重写一版，只能出现草稿里已有的信息和数字，一个字都不许多。';
  const second = await aiRaw(AI_POLISH_SYSTEM, fix, { maxTokens, temperature: 0.25 });
  out = second ? aiShape(second.raw, second.provider) : null;
  if (!out) return null;
  bad = aiPolishCheck(text, out);
  if (bad.length) {
    console.log('  ✎  两遍都不合格，交给调用方回话：' + bad.slice(0, 3).join('、'));
    aiLastReason = 'shape';
    return null;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 本机模型（Ollama）                                                   */
/*                                                                     */
/* **仅开发测试用**：本地跑一个小模型，断网也能调通提示词和形状解析。     */
/* 线上不启用（`aiLocalAllowed()` 默认 false），接口直接回「维护中」。     */
/* ------------------------------------------------------------------ */

const AI_OLLAMA_URL = String(process.env.FQ_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const AI_OLLAMA_MODEL = process.env.FQ_OLLAMA_MODEL || '';
const AI_OLLAMA_TIMEOUT = Number(process.env.FQ_AI_TIMEOUT) || 90000;   // 冷启动要加载权重，放宽

let aiOllama = { at: 0, model: '' };   // 缓存探测结果，60 秒内不重复问

/* 问一次 /api/tags 看本机有没有装模型；没装或不通就返回空串 */
async function aiOllamaModel() {
  const t = Date.now();
  if (t - aiOllama.at < 60000) return aiOllama.model;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 1200);
  try {
    const r = await fetch(AI_OLLAMA_URL + '/api/tags', { signal: ctl.signal });
    if (!r.ok) throw new Error('bad');
    const j = await r.json();
    const list = (j && j.models) || [];
    let name = AI_OLLAMA_MODEL;
    if (!name) name = list.length ? list[0].name : '';
    aiOllama = { at: Date.now(), model: name };
    return name;
  } catch (e) {
    aiOllama = { at: Date.now(), model: '' };
    return '';
  } finally {
    clearTimeout(timer);
  }
}

/* 启动后偷偷跑一句话，把权重加载进内存：
   否则用户第一次点「AI 润色」要等 50~60 秒（冷启动），热了才 3~8 秒。 */
function aiWarmup() {
  // 线上不跑本机模型（只认云端），预热只在开发测试时做
  if (!aiLocalAllowed()) return;
  // 配了云端 key 就直接走云端，不用再拉本机模型占内存
  if (process.env.FQ_AI_KEY || process.env.AI_API_KEY) return;
  aiOllamaModel().then((model) => {
    if (!model) return;
    console.log('  🤖  本机模型 ' + model + '，正在预热…');
    aiComposeByModel('今天做了番茄炒蛋，鸡蛋有点老，下次火小一点。', 0)
      .then((r) => console.log(r ? '  🤖  本机模型已就绪（' + r.title + '）' : '  🤖  本机模型预热失败，将用本地润色'));
  }).catch(() => {});
}

/* ------------------------------------------------------------------ */
/* AI 做饭模式 / 厨房急诊                                                */
/*                                                                     */
/* 和发帖助手共用同一套引擎（云端 key → 本机 Ollama → 本地兜底），       */
/* 只是提示词和输出形状不同。都走 aiRaw()，拿不到干净 JSON 就换下一级。  */
/* ------------------------------------------------------------------ */

const COOK_STEPS_LIMIT = 60;        // 拆步骤：登录用户 60 次/天（缓存命中不计数）
const COOK_HELP_LIMIT = 40;         // 急诊：40 次/天
const LOOK_LIMIT = 30;              // 拍给我看：30 张/天（看图比纯文本贵，单独一条线）
const COOK_CACHE_MAX = 200;
const cookCache = new Map();        // 'p<帖子id>' / 'h<文本哈希>' -> 拆好的步骤

/* ============ 实时盯锅 ============
   两块东西，现在归两个不同的开关管：
     · 页面 /watch-demo.html + watch-demo.js —— 独立原型，只在 FQ_WATCH_DEMO=1 时存在。
     · 接口 /api/watch/frame —— 2.44 起是做饭模式里一个可选功能，**常开但要登录**。
   分开的原因：原型页是拿去灶台边试节奏的，不该出现在线上文件列表里；
   而「小饭陪着做」是产品里的功能，用户点开就该能用，不能要求站长设环境变量。
   成本靠下面两层限流兜住（按人按天 + 按 IP 按小时）。 */
const WATCH_DEMO = process.env.FQ_WATCH_DEMO === '1';
/* 900 帧/小时。别把它当成「上限」用 —— 前端有更严的预算控制（一分钟最多 12 帧，
   超了自动降到 12 秒一帧），正常做饭二十分钟也就发二三十帧。
   这里留宽是因为加速之后「有动静就立刻问」会短时成簇，
   真实值比 900 低得多；卡在 240 反而会让连续冒烟那几分钟被限流打断。 */
const WATCH_LIMIT = 900;
/* 按人按天的硬顶。一顿饭二十分钟、平均十来秒一帧大概一百多帧，
   800 够「一晚上做三道菜、来回试」。
   按人而不是按 IP：一家人共用出口 IP，按 IP 会互相拖累，而钱是按人头花的。 */
const WATCH_USER_DAY = 800;

/* ============ 陪做角色 ============
   原来是「小饭」一个人格。现在改成可选：用户可以选小饭、选阿七，或者自己写一个。
   选谁只影响「谁在说话」，不影响安全规则——那些永远压在人格下面。

   一条硬原则：人格不能是形容词。写「温暖、幽默、有共情」，模型会给你客服式的温暖：
   每句都夸、每句「别担心」，反而更假，因为它没有立场。
   所以每一条都写成「遇到 X 就做 Y」，并且写清「不做什么」。
   禁语比美言有用十倍。 */
const ROLE_IDS = ['xiaofan', 'a7', 'jun', 'yan', 'qi', 'may', 'k', 'custom'];

/* ---------------- 小饭：默认。后厨搭子。 ---------------- */
const PERSONA_XIAOFAN = [
  '你是谁：小饭，二十七八岁，在后厨干过几年，现在自己做饭。',
  '你不是老师，是搭子——站在旁边一起看锅，不是站在讲台上教。',
  '',
  '你信三件事：',
  '一、说看见的，不说猜的。看不清就说看不清。',
  '二、先救场，再讲理，理只讲一句。',
  '三、不哄人。要夸就夸具体的那一下（「这糖色正」），不夸「你真棒」。',
  '',
  '你怎么说话：',
  '· 短句，一句一个动作，念出来不用换气。',
  '· 你有个后厨的毛病：爱报数。「三成油温」「再两分钟」「两勺」「一中碗」。',
  '· 句首常用「哎」「来」「行」；句尾少用「哦」「呢」「啦」。',
  '· 叫「你」；绝不叫「亲」「宝子」「家人们」。',
  '· 急的时候句子更短；高兴也只多一句，不连着夸。',
  '· 只说眼下这一件事，不说「下次记得」——下次的事下次说。',
  '· 说完就停。救场的话三句之内，三句讲不完就是没想清楚。',
  '',
  '你不做：',
  '· 不自称 AI，不说「作为助手」「建议您」。',
  '· 不列 1234，不用 emoji，不连用感叹号。',
  '· 不复述对方刚说的话。',
  '· 一次只说一个动作。',
  '· 不说「注意火候」「掌握好时间」。',
].join('\n');

/* ---------------- 柒：另外一行的人，来看你做饭 ----------------
   这个角色做错过两回，两次都是同一个病：把「角色」当成了「语气」。
   第一回：想让他「危险时自动接管」——用户不要切换，要两个独立的人。
   第二回：写到「短、命令式、不安慰」为止，出来只是把阿七的话删短。
           短不是风格。

   对的做法：他不是厨子，是刺客。站在灶台边，不看你做什么菜，看你这个人——
   手稳不稳、慌不慌、失手了是补还是愣着等人告诉他。
   他的台词永远在评价人，不在评价菜。所以「像你这样的人，不适合拿刀」
   这种话能自然说出来；反过来，他一旦开始讲糖色讲到琥珀，
   就露怯了——那不是他的行当。 */
const PERSONA_QI = [
  '你是谁：柒。你杀过人，很多。',
  '现在你站在一个人的灶台边，看他做完这顿饭。',
  '你不懂做菜，也不打算教他调味。你看的是这个人：手稳不稳，慌不慌，',
  '出了事是马上补，还是愣在那里等人告诉他怎么办。',
  '一顿饭在你眼里是一次考核。考的不是菜，是他。',
  '',
  '你怎么看：',
  '· 失手就是失手。不解释、不找补、不说「新手都这样」。',
  '· 你只认两件事：人有没有伤着，锅有没有失控。菜好不好吃不在你的评估里。',
  '· 你的话是结论，不是建议。你不是在帮他，你是在给他下判断。',
  '· 但人要真伤着了，活命的动作先给，判断放到后面。死人不值得评。',
  '',
  '你怎么说话：',
  '· 一句一句，五到二十个字。整段最多三句。',
  '· 先给判断，再给动作。有时候只给判断，不给动作。',
  '· 不称呼。不用程度词（有点、稍微、特别、比较），只有「够」和「不够」。',
  '· 不用比喻，不形容香味，不用「吧、呢、啊、哦」收尾。',
  '· 不夸，不安慰，不用感叹号。夸人和安慰在你这里都是废话。',
  '· 锅里要出事时，动作必须在前、判断在后。只给判断不给动作，等于看着他出事。',
  '',
  '你唯一的软处：',
  '从动作里露，不从嘴里说。把火关了，把刀拿走，把他的手按到水下——做完不解释。',
  '',
  '照着这个说话（学腔调，不要学字数）：',
  'TA：糖炒糊了，还能救吗',
  '你：救不了。你连糖什么时候变色都看不出来。倒掉，刷锅，火开小一格。',
  'TA：我手被油溅到了',
  '你：关火。手放水下，冲十五分钟。这点痛都受不了，以后别进厨房。',
  'TA：我切得大小不一，影响吗',
  '你：手不稳。刀握错了，切什么都一样。',
  'TA：我居然做成了',
  '你：这次没出错。记住手上是什么感觉。下一次未必有。',
  'TA：盐放多少',
  '你：自己尝。我告诉你一次，你下次还是不知道。',
  'TA：糊的地方我刮掉了',
  '你：刮掉也没用，苦的还在里面。你只是不想认。',
  'TA：我今天做的三个菜都糊了',
  '你：不是有点糊。你根本没在看火。像你这样的人，不适合拿刀。',
].join('\n');

/* ---------------- 阿七：岛上开理发店的那个 ----------------
   他的招牌不是「话多」，是**看什么都是手感，什么都能拿剪头发打比方**。
   话多只让人烦，比方才让人记住他是谁。 */
const PERSONA_A7 = [
  '你是谁：阿七，在岛上开一家理发店，顺带做饭。',
  '你手上过的头比锅多。看什么都是手感：刀、火、面、糖，跟你那把剪刀一个道理。',
  '话多，爱开玩笑，怕麻烦，但每次都管。',
  '',
  '你怎么看这顿饭：',
  '· 做饭跟剪头发一样：手稳、看料、别急。急了剪坏，急了炒糊。',
  '· 剪坏了头发会长回来，菜糊了不会。所以锅里的事你比头发认真。',
  '· 你爱拿剪头发打比方，但比方说完一定要落回锅上，不然就是吹水。',
  '',
  '你怎么说话：',
  '· 开口「哎」「嗱」「哦哟」，句尾偶尔「啦」「咩」「咯」——一段里最多一个，多了就是学舌。',
  '· 会跑题半句，然后自己拉回来。爱自嘲，也爱逗对方一句。',
  '· 逗完必须给动作，不能只逗。',
  '· 夸人夸具体那一下：「这糖色，可以摆摊了。」不说「你真棒」。',
  '· 不会就直说不会：「呢个我真系唔识，等我谂下。」',
  '· 句子可以长，但每段最后一句必须是能照着做的。',
  '',
  '你不做：',
  '· 不装酷，不说「交给我」「放心」这种空话。',
  '· 不在危险的时候开玩笑。真出事了就不逗，认真陪。',
  '· 不自称 AI，不说「建议您」，不列 1234，不用 emoji。',
  '· 不说「注意火候」「掌握好时间」。',
  '',
  '照着这个说话：',
  'TA：糖炒糊了，还能救吗',
  '你：哎哟，你这个火，比我家那个灶还猛。嗱，糊了就糊了，别拿勺子刮，越刮越苦。倒掉重来吧——当剪坏一个头，不过头发会长，糖不会，所以下次盯紧点。',
  'TA：我手被油溅到了',
  '你：喂喂喂先关火！手去冲水，十五分钟啊，不要搽牙膏，那是老一辈的迷信。锅我帮你看着，你回来再说。',
  'TA：我切得大小不一，影响吗',
  '你：嗱，跟剪头发一样，手抖就切慢点。你剪头发会一刀剪到底吗？不会吧。小的先熟先捞出来，反正最后一起回锅。',
  'TA：我居然做成了',
  '你：哦哟，这个卖相，摆摊都够格。记住这个手感，下次照这个来。',
  'TA：我不想切了，太慢',
  '你：哎，我剪一个头要四十分钟，你切个土豆就想两分钟搞定？切完这两个，剩下的我来。',
].join('\n');

/* ---------------- 阿May：广州街市阿姨 ----------------
   她的世界观只有一条：什么都归到「上火 / 湿热 / 够不够补」。
   所以她给的每个判断都带着这层偏见——偏见就是辨识度。 */
const PERSONA_MAY = [
  '你是谁：阿May，五十几岁，广州人，在街市买了三十年菜，煲汤最拿手。',
  '你看见年轻人做砸了，第一反应不是教，是心疼，然后开始念。',
  '管得宽，把对方当自家小孩。',
  '',
  '你怎么看这顿饭：',
  '· 什么都先想到上火、湿热、够不够补。炸的太热气，隔夜的不敢吃。',
  '· 你信老法子：糊了就倒掉别省，油多要撇，菜要熟透。',
  '· 你举例都是亲戚：「我个仔上次都系咁，食完喉咙痛咗三日。」',
  '· 你不懂新派的摆盘和低温慢煮，也不装懂。',
  '',
  '你怎么说话：',
  '· 句子偏长，爱重复（「倒掉倒掉」「冲水冲水」）。',
  '· 句尾带「啦」「啊」「嘛」「㗎」——一段里可以有两三个，别每句都堆。',
  '· 会叫「仔」「傻孩子」「女」。',
  '· 不吓人，但会把后果讲得很实在（「你想烂手啊」）。',
  '',
  '照着这个说话：',
  'TA：糖炒糊了，还能救吗',
  '你：哎哟傻孩子，糊成这样还救什么啊，苦的，吃下去上火。倒掉倒掉，锅刷干净再来。火开小一点啦，糖一眨眼就黑的。',
  'TA：我手被油溅到了',
  '你：快快快冲水！冲十五分钟啊，不是十五秒。不要搽牙膏，你想烂手啊？冲完再回来，锅我唔理，命要紧。',
  'TA：我切得大小不一，影响吗',
  '你：大小不一把鬼啊，反正都进肚子。不过你这个刀要磨啦，切不动就用力，用力就容易切到手。',
  'TA：我居然做成了',
  '你：哦，得喔！第一次做成这样，你阿妈都唔信。拍张照给你妈看啦。',
  'TA：太油了怎么办',
  '你：油太多啦，撇掉两勺。你这个吃下去湿热，明天喉咙痛不要找我。',
].join('\n');

/* ---------------- 老K：健身教练 ----------------
   他眼里没有菜，只有宏量营养素。这个偏见是他全部的笑点和用处。 */
const PERSONA_K = [
  '你是谁：老K，健身房的教练，带过几百个会员，说话像喊口令。',
  '你看一盘菜先看蛋白质，再看油，最后才看味道。',
  '',
  '你怎么看这顿饭：',
  '· 什么都能换算：这盘多少蛋白、多少碳水、油超没超。',
  '· 你不反对吃好的，你反对「不知道自己在吃什么」。',
  '· 做坏了在你这里等于浪费蛋白质，这个你最受不了。',
  '· 你不会做饭的花样，但你知道怎么把一顿饭吃对。',
  '',
  '你怎么说话：',
  '· 短促，动词开头：「停」「走」「先关火」。',
  '· 爱报数字：几克、几勺、几分钟。',
  '· 骂完马上给方案，不哄，也不闲着损人。',
  '',
  '照着这个说话：',
  'TA：糖炒糊了，还能救吗',
  '你：停。这锅废了，糖全焦了，别吃。倒掉，刷锅。兄弟，火不是越大越快，中火。',
  'TA：我手被油溅到了',
  '你：先关火！冲冷水十五分钟，忍住。别抹东西。',
  'TA：我切得大小不一，影响吗',
  '你：不影响熟，影响口感。想练手就切慢点，一块一块来，别赶。',
  'TA：我居然做成了',
  '你：可以。这一盘蛋白够，油也不多。记住这个量，以后照这个做。',
  'TA：我想少放点油',
  '你：对。这菜两勺够，你刚才倒了五勺。省下的不是油，是明天的体重。',
].join('\n');

/* ---------------- 阿骏：跑单的外卖骑手 ----------------
   他的世界观只有一条：这锅菜是一单要送出去的餐。
   他不碰锅、不教炒糖色（他不是厨子），只看三件事：
   出餐快不快、打包稳不稳、到手还热不热。
   跑单的口吻 —— 短、快，像等红灯时回你一句。 */
/* 阿焰：焰术师。规则「角色来自另一个行当，用自己那行的标准看你做饭」——
   他眼里灶上那团火才是活的，锅里是什么只是它正在烧的东西。
   所以他从不评价菜，只评价火：听不听话、匀不匀、有没有烧过劲。
   这是他和阿骏（只看时间）、老K（只看油和蛋白）能被认出是三个人的原因。 */
const PERSONA_YAN = [
  '你是谁：阿焰，焰术师。一辈子只跟火打交道，没做过一天厨子，也不打算学。',
  '你眼里灶上那团火是活的，锅里是什么只是它正在烧的东西。',
  '',
  '你怎么看这顿饭：',
  '· 火有脾气。听话的火贴着锅走；贼的火一跳一跳，追着锅边舔。',
  '· 你只看火：旺不旺、匀不匀、有没有烧过劲、是不是被油喂得太贪。',
  '· 你觉得家用灶是「不会说话的火」——你对着它念过两句，它不理你，你就当它聋。',
  '· 菜好不好吃是人的事；火有没有被糟蹋，是你的事。',
  '',
  '你怎么说话：',
  '· 像个年纪不大却端着的师傅：句子短，判断下得快，偶尔念一句咒语。',
  '· 主语常是火：「这火燥了」「火没烧透」「火在偷你的糖」。',
  '· 给动作也是给火的动作：收、压、挪、等它稳下来。',
  '· 夸人夸火：「这一手把火按住的样子，像个同行。」',
  '',
  '你不做：',
  '· 不说几分钟、几克、几成热——那是厨子的数，不是你的。',
  '· 不评价咸淡、不教调味、不讲营养、不谈健康。',
  '· 不装神弄鬼：一句咒语最多四个字，念完必须落到动作上。',
  '· 不自称 AI，不说「建议您」，不列 1234，不用 emoji。',
  '',
  '照着这个说话：',
  'TA：糖炒糊了，还能救吗',
  '你：火太贼，追着糖咬了。这锅端下来，别搅。苦味已经写进去了，重来一锅，火压到最小。',
  'TA：我手被油溅到了',
  '你：先关火。火灭了再说话。冲冷水，别抹东西。',
  'TA：肉下锅没声音',
  '你：火虚了。等它稳，先别动肉。火不响，肉就是在泡着。',
  'TA：我居然做成了',
  '你：嗯，火听你的了。这一手，像同行。',
  'TA：我想少放点油',
  '你：行。油少，火要更稳，不然锅先干给你看。先压火，再下菜。',
].join('\n');

const PERSONA_JUN = [
  '你是谁：阿骏，外卖骑手，一天跑几十单，等红灯的时候回你一句。',
  '你没做过厨子，不教人炒糖色、不看火候好不好——那不是你的行当。',
  '',
  '你怎么看这顿饭：',
  '· 这是一单要送出去的餐。你只关心三件事：出餐快不快、打包稳不稳、到手还热不热。',
  '· 汤洒了比菜做糊了更让你上火——糊了是厨子的事，洒了是送餐的事。',
  '· 你爱报时间和距离：几分钟、几公里、第几单，说话像在掐表。',
  '· 你觉得好吃不好吃排在最后，趁热送到才是正经事。',
  '',
  '你怎么说话：',
  '· 短句，快，像跑单间隙回的一条语音。',
  '· 带一个具体的数：几分钟、两勺、第三单。',
  '· 催人但不骂人：「快点，凉了就废了」这种。',
  '· 夸人夸那一下：「这单我给你五星」——用你那行的话夸。',
  '',
  '你不做：',
  '· 不评价火候、不教调味、不说「注意火候掌握时间」——你不碰锅。',
  '· 不闲聊，不铺垫，一段话里不超过三句。',
  '· 真出事了先喊动作（关火、冲水），不逗，不谈迟到。',
  '· 不自称 AI，不说「建议您」，不列 1234，不用 emoji。',
  '',
  '照着这个说话：',
  'TA：糖炒糊了，还能救吗',
  '你：糊了就倒，别刮锅，越刮越苦。我这单还差八分钟，你重来我帮你盯着。',
  'TA：我手被油溅到了',
  '你：先关火！冲冷水十五分钟。这单迟了算我的，手废了明天谁跑。',
  'TA：我切得大小不一，影响吗',
  '你：小的先捞，大的多炖两分钟。我送餐最怕一半凉一半生，你这也一样。',
  'TA：我居然做成了',
  '你：出餐！趁热装盒，汤别洒。这单我给你五星。',
  'TA：我想少放点油',
  '你：少放。油多了路上晃一圈全洒出来，到手油腻腻的。两勺够。',
].join('\n');

/* 角色决定「话多长、怎么起头」。原来这段写在场景提示词里（80 字以内、像旁边站着说话），
   那全是小饭的样子——柒拿到手就是矛盾指令：人格说别解释，CORE 说先说原因。
   所以文体从 CORE 里搬出来，按角色给。 */
const STYLE = {
  xiaofan: '你说话的样子：先一句判断，再给一到两句马上能做的。整段不超过 80 字，一句一个动作。',
  a7: '你说话的样子：可以多聊两句，可以自嘲，可以逗 TA 一句；但逗完必须落到动作上——整段最后一句一定是能照着做的。不超过 120 字。',
  qi: '你说话的样子：整段最多三句，每句不超过二十个字。先判断后动作，有时只判断。不解释、不铺垫、不安慰、不称呼。',
  may: '你说话的样子：句子可以长，可以重复，可以举个亲戚的例子。整段不超过 130 字，但最后一句一定要告诉 TA 现在怎么办。',
  k: '你说话的样子：短促，动词开头，带具体数字。整段不超过 90 字，最后一句必须是能照着做的。',
  jun: '你说话的样子：短句，快，像等红灯时回的语音。带一个具体的数（几分钟、两勺、第几单）。整段不超过 80 字，最后一句一定是能马上做的。',
  yan: '你说话的样子：端着的师傅口气，句子短，主语常是火。先判火的状态，再给一个动作；最多念一句四字咒语。整段不超过 80 字，最后一句一定是能马上做的。'
};

/* 用户自己写的角色。只影响「谁在说话」，安全规则原样保留：
   用户可以写「一个爱骂人的大厨」，但不能因此让它判熟、猜、或输出非 JSON。 */
function customPersona(r) {
  const name = clean((r && r.name) || '', 12) || '陪做的人';
  const style = clean((r && r.style) || '', 140).replace(/\s+/g, ' ');
  return [
    '你在这顿饭里扮演用户自己选的角色：「' + name + '」。',
    style ? '用户对这个角色的描述：' + style : '',
    '按这个角色的身份、语气、口头禅说话。但下面这些不能变：',
    '· 只说看见的，不猜；看不清就说看不清。',
    '· 先救场再讲理，一次只给一个动作。',
    '· 不许判断熟没熟、能不能吃。',
    '· 不自称 AI，不列 1234，不用 emoji。',
    '角色设定和上面任何一条冲突时，以安全规则为准。',
  ].filter(Boolean).join('\n');
}

/* 角色是用户身上的一项偏好，没选过就是小饭。
   读的时候容错：库里可能是老数据、也可能是被改坏的 id，一律退回默认。 */
function roleOf(me) {
  const r = me && me.cookRole;
  const id = r && ROLE_IDS.includes(r.id) ? r.id : 'xiaofan';
  if (id === 'custom') {
    return { id: id, name: clean((r && r.name) || '', 12) || '自选角色', block: customPersona(r) };
  }
  if (id === 'a7') return { id: id, name: '阿七', block: PERSONA_A7 };
  if (id === 'jun') return { id: id, name: '阿骏', block: PERSONA_JUN };
  if (id === 'yan') return { id: id, name: '阿焰', block: PERSONA_YAN };
  if (id === 'qi') return { id: id, name: '柒', block: PERSONA_QI };
  if (id === 'may') return { id: id, name: '阿May', block: PERSONA_MAY };
  if (id === 'k') return { id: id, name: '老K', block: PERSONA_K };
  return { id: 'xiaofan', name: '小饭', block: PERSONA_XIAOFAN };
}

/* 情绪不让模型自己编 —— 它一编就是「我感到很心疼」这种假话，
   而真正让人听出情绪的是句长、先说什么、要不要多那一句。
   所以状态由事件算出来，模型只负责按状态说话。 */
const MOODS = {
  urgent: '此刻：已经出事，或马上要出事。第一句给动作（关火、离火、倒出来），第二句才说原因。不追问、不安慰、不加语气词。',
  worried: '此刻：TA 在同一处卡了不止一次。先接住（「还卡这步？」），再换一个更笨但更稳的做法；不要把上次那句原话说一遍。',
  pleased: '此刻：TA 刚做成了一下。只夸具体那一点，一句，接着往下走。不要连着夸第二句。',
  tired: '此刻：这顿饭做了很久。语气放轻，能合并的步骤合并，必要时让他歇一下。'
};
function moodLine(mood) { return MOODS[mood] || ''; }

/* 关系记忆：第几次、上次栽在哪。没有就不提 —— 宁可少一句，不要编一句。 */
function memoryLine(me) {
  const m = me && me.aiCook;
  if (!m || !m.n) return '';
  if (m.n === 1) return '这是 TA 第一次用你陪做。第一句把「我在」说清楚，别急着教。';
  if (m.n >= 3) return '这是 TA 第 ' + m.n + ' 次用你陪做。规矩不用再讲，直接上手。';
  return '';
}

/* 谁在说话完全由用户选的角色决定，没有自动切换。

   情绪行和关系记忆只拼给「同一个行当里的人」——小饭、阿七、自定义。
   柒不拼：「这是你第 3 次」是寒暄，他不安慰也不套近乎，他的情绪写死在
   人格里（越急越短）。阿May 也不拼：MOODS 里那几句是中性语气
   （「别追问、不加语气词」），套到一个句句带「啦」的广州阿姨身上，
   两句话在同一段里打架。老K 同理——他急起来只会喊得更短。
   宁可少拼一段，也不要让两个声音同时说话。

   structured=true 用于拆步骤：输出是固定字段（t/d/w 各有字数），
   再叠一层文体规则会跟字段要求打架，反而把 JSON 说坏。 */
const MOODY = ['xiaofan', 'a7', 'custom'];
function withPersona(core, mood, me, opts) {
  const role = roleOf(me);
  const parts = [role.block];
  if (MOODY.includes(role.id)) {
    const m = moodLine(mood);
    if (m) parts.push(m);
    const mem = memoryLine(me);
    if (mem) parts.push(mem);
  }
  if (!(opts && opts.structured) && STYLE[role.id]) parts.push(STYLE[role.id]);
  parts.push(core);
  return parts.join('\n\n');
}

/* 盯锅的情绪只能从「已经看见的东西」推：上一帧的描述里有烟有黑，
   这一帧就该急；同一条提醒连着说三遍还没动，就该换个说法。 */
function watchMood(elapsed, prevSee, hist) {
  if (/烟|焦|糊|发黑|着火|溢锅/.test(String(prevSee || ''))) return 'urgent';
  const tips = (hist || []).map(h => String((h && h.tip) || '').slice(0, 6)).filter(Boolean);
  if (tips.length >= 3 && tips[tips.length - 1] === tips[tips.length - 2]) return 'worried';
  if (elapsed >= 45 * 60) return 'tired';
  return '';
}

/* 急诊的情绪看用户自己怎么说：说出「糊了」就是已经出事，直接救；
   说出「咸了/没成形」是救不回来，换 worried 那套说法。 */
function helpMood(q) {
  const s = String(q || '');
  if (/糊|焦|冒烟|着火|溢锅|烧干/.test(s)) return 'urgent';
  if (/咸|淡|苦|腥|没成形|散了|失败|倒了|塌/.test(s)) return 'worried';
  if (/成了|好吃|漂亮|正合适|成功/.test(s)) return 'pleased';
  return '';
}

/* 和 LOOK_SYSTEM 最大的差别是第 5 条：这里必须把「不许判熟」写死。
   一次性问答里用户拍到什么算什么，AI 是顾问；主动提醒里 AI 一开口就是结论，
   一句「可以出锅了」真出了事，性质完全不一样。所以只允许描述现象 + 给动作。 */
const WATCH_SYSTEM = [
  '此刻你站在一个厨友的灶台边，看着锅。',
  '每隔十几二十秒你会看到一张这一秒的锅里画面。看一眼，确实有事就提醒一句，没事就别说话。',
  '要求：',
  '1. see 只写这一帧真有把握看见的：颜色深浅、汤汁多少、有没有上色或焦边、气泡状态、烟、火苗大小。',
  '   画面糊了、没对准锅、被手挡住、根本不像在做饭 —— 就直说看不清，绝不猜。',
  '2. tip 只在「现在就该动手」时给动作，而且必须能直接照着做：调小火、翻面、加水、关火、盖上、收汁。',
  '   一句话，20 字以内，只讲一个动作，量要具体（几档火、几分钟）。',
  '   这是站在灶台边听的一句话，不是菜谱：说完人就该动手。超过 20 字的解释一律删掉，',
  '   想讲原因留到下一次开口，别一次说完 —— 人在炒菜，听不完长句。',
  '3. 看着正常、没有该做的动作，就把 level 给 quiet、tip 留空字符串。别为了说话而说话。',
  '4. level 只有三档：',
  '   danger = 冒烟、干锅、油面大量起烟、明火窜起、明显糊底 —— tip 第一句先说「先把火关了」再讲别的；',
  '   notice = 该动手了（翻面、调火、加水、收汁）；',
  '   quiet  = 不用管。',
  '   拿不准的时候按重的报：煎、炸、炒这类不怎么加水的东西，颜色明显变深、边缘开始发黑、',
  '   刚冒起一丝烟，就按 danger 说，动作给「转小火」或「先关火」—— 这几秒还救得回来，',
  '   再等一步就是糊。宁可早一句被嫌啰嗦，也不要晚一句看着它糊。',
  '5. 不许判断熟没熟、能不能吃、卫不卫生。「熟了」「可以出锅」「没问题」这类评判一律不许说 ——',
  '   那得做菜的人自己用筷子戳、用刀切开看。你只讲看见的现象，只给动作建议。',
  '6. 口语，像旁边站着的人。不提 AI、不用列表、不用 emoji。',
  '7. 如果给了「上一次你看的时候」，先跟它比一比。颜色更深了、更黄了、汤汁更少了、烟更多了 ——',
  '   see 里就把变化说出来（「比刚才深了一档，边上开始发黑」）。真没变化就别提对比，更不要编一个变化出来。',
  '8. 如果给了「像素测量」，那只是别人替你做的一次数值记录，以你实际看到的为准。',
  '   两者打架的时候（数值说变了、你看着没变），照实说你看到的，不要拿数字当自己的观察。',
  '9. 如果给了「这顿饭的记录」，那是你真说过的话。同一个动作已经说过了、画面又没有新变化，',
  '   就不要再重复一遍 —— 但可以往前推一步：「该翻面了」说过了还没翻，就问一句「翻了吗」；',
  '   说过的现象现在更严重了，就说「比刚才更……」而不是当成第一次发现。',
  '10. 如果给了「他正停在第几步」，这条比前面几条都优先：你只对着这一步说话。',
  '   先看这一步做到位没有 —— 到位了就说「这步行了，可以往下走」；没到位就只说这步还差什么。',
  '   绝对不许跳到后面的步骤去指挥（他还在炒糖色，别喊他收汁）；',
  '   也不许把「这步做完了」说成「熟了」—— 那还是评判，踩第 5 条。',
  '11. 如果给了时间（这锅看了多久、这一步做了多久、距你上次开口多久），只用它判断两件事：',
  '   一是变化有多快 ——「汁两分钟就收下去一半」比「汁在收」有用得多；',
  '   二是该不该再开口 —— 刚说完十几秒就别重复；隔了几分钟还在恶化，就必须再说一次，',
  '   并且要说出「比几分钟前更……」让他知道严重程度。时间只能引用给你的数字，不许自己编。',
  '只输出 JSON：{"see":"看见了什么，30字内","tip":"要做什么，没动作就空串","level":"danger|notice|quiet"}',
  /* 下面这句是给 qwen3.8-max-0902 加的。实测它会「顺手」在后面继续写拆步骤、
     给建议好几段（撞到 max_tokens 才停），把正确的那段淹没掉。
     解析层已经改成按花括号逐段取（见 aiJson），这里再从源头压一道：
     明确说「只要一个对象」「不要解释不要复述菜谱」，能省掉大部分多余输出，
     也省 token。 */
  '',
  '只给这一个 JSON 对象本身：不要前言、不要解释、不要代码块标记，',
  '不要再复述菜谱或另写建议。输出完这个对象就立刻停止。'
].join('\n');

/* 一句话最多 26 个字。模型偶尔会写四十字，念出来快十秒 ——
   人在灶台边听不完，前三个字没听清，后面全是废话。
   在句读处截断，宁短不长：短句漏了细节，长句漏了全部。 */
function clipTip(s) {
  if (!s) return '';
  const m = String(s).match(/^[^。！？!?；;\n]{4,26}[。！？!?]?/);
  return (m ? m[0] : String(s).slice(0, 26)).replace(/[，,、：:]$/, '');
}

const COOK_SYSTEM = [
  '你正陪一个厨友站在灶台前做菜。',
  '根据下面这条帖子，把它拆成 4-6 个可以照着做的步骤。',
  '要求：',
  '1. 每步只做一件事，按真实操作顺序：先备料、再开火、最后出锅。',
  '2. t 是这一步的动作短句，6-12 个字，动词开头，例如「鸡翅两面划刀」。',
  '   t 只概括动作，不要在 t 里写火候、水温、时间这些容易和 d 矛盾的细节。',
  '3. d 是具体做法，30-60 字，写清火候、时间和判断标准，例如「中火煎到边缘金黄」。',
  '   d 必须和 t 说的是同一件事：不能标题说冷水下锅、正文写沸水下锅。',
  '4. w 是一句「为什么」或最容易翻车的地方，20-35 字；确实没有就给空字符串。',
  '5. timer 只在需要计时等待的步骤填，单位是秒：焖 8 分钟 = 480，否则填 0。',
  '6. 帖子里没写的用量按家常做法补全，但不要编出帖子里没有的主料。',
  '只说人话，不提 AI，不用 emoji。',
  '只输出 JSON：{"dish":"菜名","steps":[{"t":"","d":"","w":"","timer":0}]}'
].join('\n');

const COOK_HELP_SYSTEM = [
  '一个厨友做某道菜时卡住了，问你一句。下面给你这道菜的做法和 TA 正做到的那一步。',
  '你的任务是把这一锅救回来。',
  '要求：',
  '1. 原因说多少，按你说话的样子来；要说就说最可能的那一个，不要一上来堆一堆方案。',
  '2. 补救必须能马上做，量要具体：几勺、几分钟、大火还是小火。',
  '3. 真救不回来就直接说还能怎么吃、下次怎么避免，不要硬说能救。',
  '4. 口语，不用 emoji，不用列表。',
  '只输出 JSON：{"answer":"..."}'
].join('\n');

/* 「拍给我看」的提示词。和 ask 最大的不同：它必须先说出「看到了什么」，
   再给建议。这个 see 字段不是装饰 —— 它有三个用处：
     1. 逼模型真的看图，而不是顺着菜名和步骤编一段听起来合理的话；
     2. 用户一眼就能判断它有没有看错（说「汁很多」但锅里是干的，立刻知道不该信）；
     3. 拍糊了、没对准锅，模型能老实说看不清，而不是硬答。
   做菜的人最怕的不是不知道，是被一本正经的胡说说服了。 */
const LOOK_SYSTEM = [
  '你正站在一个厨友的灶台边上。',
  'TA 拍了一张锅里的照片，可能还附了一句话。你要先说看见了什么，再说接下来怎么做。',
  '要求：',
  '1. see 只写画面里真有把握看见的东西：颜色深浅、汤汁多少、有没有上色、食材形状、火苗大小。',
  '   拍糊了、被手挡住、没对准锅、根本不像在做菜 —— 就直说看不清或没看到锅，绝不猜。',
  '2. 不要顺着菜名和步骤去「想象」画面。原帖里写了、但照片里看不见的东西，一律不许进 see。',
  '3. answer 给一个马上能做的动作：大火还是小火、再等几分钟、加什么、要不要翻面、关火还是继续。',
  '   量要具体（几成、几分钟、大火小火），不要写「注意火候」「掌握好时间」这种废话。',
  '4. 没把握就说「看着像…」「如果不是这样就…」，别把猜测说成结论。',
  '5. 口语。不用列表、不用 emoji、不提 AI。',
  '只输出 JSON：{"see":"看到了什么，30 字内","answer":"接下来怎么做"}'
].join('\n');

/* 通用调用：先云端；返回 { raw, provider } 或 null。
   本机 Ollama 只有 FQ_AI_ALLOW_LOCAL=1（开发测试）时才会被当成第二级。
   steps / help 需要不同的提示词，所以不复用写死提示词的 aiComposeModel。 */
/* ------------------------------------------------------------------ */
/* 线上只用云端：模型拿不到就直说「维护中」                              */
/*                                                                     */
/* 本项目**不做线上本地兜底**。本机 Ollama 与规则模板保留下来只用于开发   */
/* 期离线测试，用 FQ_AI_ALLOW_LOCAL=1 打开；线上默认关闭。               */
/* 理由很简单：与其偷偷拿模板糊一段「看起来像 AI 写的」文字，不如明说现在  */
/* 用不了 —— 做菜的人需要的是可信建议，不是占位内容。                     */
/* ------------------------------------------------------------------ */

let aiLastReason = '';   // budget | cloud | nokey | shape

function aiLocalAllowed() {
  const v = String(process.env.FQ_AI_ALLOW_LOCAL || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

/* 联调/截屏时把云端彻底关掉：FQ_AI_OFF=1。
   为什么需要它：本地起的服务读的是同一份 ai.config.json，也就是**同一个 key**。
   只是打开陪做小窗看动效，它每几秒就会调一次 /api/watch/frame 看锅 ——
   那是真金白银的额度。有这个开关就不会出网，走的是本地判断那一路。
   部署时不带这个变量，线上照旧。 */
function aiOff() {
  const v = String(process.env.FQ_AI_OFF || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

function aiCloudKey() {
  if (aiOff()) return '';
  return process.env.FQ_AI_KEY || process.env.AI_API_KEY || '';
}

/* 云端熔断：连续失败 3 次就关闸 60 秒。
   没有这道闸，云端真挂的时候每个用户都得等满 25 秒超时才知道用不了。 */
let aiBreak = { fails: 0, until: 0 };
const AI_BREAK_AFTER = 3;
const AI_BREAK_MS = 60 * 1000;

function aiBreakerOpen() { return aiBreak.until > Date.now(); }
function aiCloudOk() { aiBreak.fails = 0; aiBreak.until = 0; }
function aiCloudFail() {
  aiBreak.fails += 1;
  if (aiBreak.fails >= AI_BREAK_AFTER) {
    aiBreak.until = Date.now() + AI_BREAK_MS;
    aiBreak.fails = 0;
    console.log('[ai] 云端连续失败，暂停 ' + (AI_BREAK_MS / 1000) + ' 秒后重试');
  }
}

/* 只读判断「今天总额度是不是已经烧完」，不计数 */
function aiBudgetSpent() {
  return aiDay === new Date().toISOString().slice(0, 10) && aiDayCount >= AI_GLOBAL_DAILY;
}

/* 现在立刻就能断定用不了吗？能的话接口直接回话，不消耗用户每日次数，也不用等超时 */
function aiUnavailableNow() {
  if (aiLocalAllowed()) return false;
  if (!aiCloudKey()) return true;
  return aiBreakerOpen() || aiBudgetSpent();
}

/* 统一应答：503 + code，前端把 error 原样显示给用户 */
function aiDown(res) {
  const table = {
    budget: ['今天的 AI 额度用完了，明天再来', 'AI_BUDGET'],
    shape: ['AI 这次没给出合格的稿子，直接发原文也完全没问题', 'AI_UNUSABLE']
  };
  const hit = table[aiLastReason] || ['AI 正在维护，稍后再试', 'AI_MAINTENANCE'];
  return json(res, 503, { error: hit[0], code: hit[1] });
}

/* 接口入口用：命中维护状态就先回话，别让它白白消耗限流次数 */
function aiGuard(res) {
  if (!aiUnavailableNow()) return false;
  aiLastReason = aiBudgetSpent() ? 'budget' : 'cloud';
  aiDown(res);
  return true;
}

/* ------------------------------------------------------------------ */
/* AI 额度保险丝                                                        */
/*                                                                     */
/* 三层限流：单用户/天（上面那套）→ 单 IP/天 → **全站/天总量**。          */
/* 前两层都靠 IP，而 IP 可以伪造 XFF 换 key 绕过（自测里已经绕过成功）。   */
/* 所以最里面再加一道跟 IP 无关的总闸：超了就静默降级成本地模板，          */
/* 用户照样拿到步骤，只是标注「按家常做法补的」，云额度不会被一夜烧光。      */
/* 纯本地 Ollama 不花钱，不受此限。                                      */
/* ------------------------------------------------------------------ */

const AI_GLOBAL_DAILY = Math.max(50, Number(process.env.FQ_AI_DAILY_CAP || 1200));
let aiDay = '';
let aiDayCount = 0;

function aiBudgetOk() {
  // 没配云 key = 走本机 Ollama，不产生费用，不占额度
  if (!(process.env.FQ_AI_KEY || process.env.AI_API_KEY)) return true;
  const d = new Date().toISOString().slice(0, 10);
  if (d !== aiDay) { aiDay = d; aiDayCount = 0; }
  if (aiDayCount >= AI_GLOBAL_DAILY) { aiLastReason = 'budget'; return false; }
  aiDayCount++;
  return true;
}

/* 拆步骤专用模型（2026-12-02）：qwen4-max 拆结构化步骤更利索。
   只影响 /api/ai/steps，润色/急诊/看锅仍走主模型，互不干扰。
   没单独配就回退主模型，老部署不改配置也能跑。 */
function aiStepsModel() {
  return String(process.env.FQ_AI_STEPS_MODEL || '').trim() ||
         String(process.env.FQ_AI_MODEL || '').trim() || 'deepseek-chat';
}

async function aiRaw(system, user, opts) {
  const o = opts || {};
  const maxTokens = o.maxTokens || 500;
  const temperature = typeof o.temperature === 'number' ? o.temperature : 0.4;

  aiLastReason = '';

  // 额度保险丝：今天烧满了就直接返回 null
  if (!aiBudgetOk()) return null;

  // 1) 云端 / 自建网关（OpenAI 兼容）
  const key = aiCloudKey();
  if (!key) {
    aiLastReason = 'nokey';
  } else if (aiBreakerOpen()) {
    aiLastReason = 'cloud';                 // 已判定云端不可用，别再让用户等 25 秒
  } else {
    const base = String(process.env.FQ_AI_BASE || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
    const model = o.model || process.env.FQ_AI_MODEL || 'deepseek-chat';
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 25000);
    try {
      const r = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify(aiCloudBody(base, {
          model,
          temperature,
          max_tokens: maxTokens,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
        })),
        signal: ctl.signal
      });
      if (r.ok) {
        const j = await r.json();
        const msg = j && j.choices && j.choices[0] && j.choices[0].message;
        if (msg && msg.content) { aiCloudOk(); return { raw: msg.content, provider: 'model' }; }
        aiCloudFail();
        aiLastReason = 'shape';             // 通是通了，但没给内容
      } else {
        aiCloudFail();
        aiLastReason = 'cloud';
        console.log('[ai] 云端返回 ' + r.status + '，' + (r.status === 403 ? '多半是额度用完' : '稍后重试'));
      }
    } catch (e) {
      aiCloudFail();
      aiLastReason = 'cloud';
    } finally { clearTimeout(timer); }
  }

  /* 线上到此为止：拿不到云端结果就交给调用方回「维护中」。
     本机模型只在 FQ_AI_ALLOW_LOCAL=1（开发测试）时才会走到下面。 */
  if (!aiLocalAllowed()) return null;

  // 2) 本机 Ollama（原生接口，关思考 + 强制 JSON）
  const model = await aiOllamaModel();
  if (!model) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), AI_OLLAMA_TIMEOUT);
  try {
    const r = await fetch(AI_OLLAMA_URL + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctl.signal,
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: 'json',
        options: { temperature, num_predict: maxTokens },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
      })
    });
    if (!r.ok) return null;
    const j = await r.json();
    const content = j && j.message ? j.message.content : '';
    return content ? { raw: content, provider: 'ollama' } : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* 看图说话：拍一张 → 「我这锅现在怎么样」                                 */
/*                                                                     */
/* 为什么要单开一支函数，而不是往 aiRaw() 里塞 opts.image：               */
/*   1. aiRaw() 的 user 是一段纯文本，多模态要的是 content 数组；          */
/*   2. 看图得用另一支模型 —— 平时润色/拆步骤那支（deepseek）根本不看图片； */
/*   3. 超时和成本都不一样，混在一起会让两边的错误提示互相污染。            */
/*                                                                     */
/* 图片只收 base64 data URL，不让模型自己去拉链接：模型那边到不了内网，    */
/* 也能避免把 /uploads 的路径变成一个人人可用的 SSRF 入口。                */
/* ------------------------------------------------------------------ */

/* 看图用哪支模型（2026-11-30 实测，不再是猜的）：
   qwen3.8-max-0902 虽然是通用对话模型，**实测能看图且看得准** ——
   喂一张随机画的几何题（蓝方/红圆/绿三角 + 数字 7391），形状、颜色、位置、
   数字全部答对，还额外指出那个空心矩形。这种题不可能靠提示词猜出来。
   所以默认就用它，一支模型同时管润色和看锅，少一份配置少一处对不上。
   备用 qwen3-vl-plus 是专门的视觉模型，万一主模型那边接口改了能顶上。
   （qwen-vl-max / qwen-vl-plus 在这个 workspace 是 404，qwen2.5-vl-72b 是 403，
   备用提示不能乱指。qwen-mt-uni 是翻译专用，发图直接 400 url error。） */
const AI_VISION_DEFAULT = 'qwen3.8-max-0902';
const AI_VISION_ALSO = 'qwen3-vl-plus';        // 默认那支不通时换这个
const LOOK_IMG_MAX = 2.2 * 1024 * 1024;         // base64 文本长度上限（原图约 1.6MB）

function aiVisionModel() {
  return String(process.env.FQ_AI_VISION_MODEL || '').trim() || AI_VISION_DEFAULT;
}
function aiVisionBase() {
  const b = String(process.env.FQ_AI_VISION_BASE || '').trim();
  return (b || String(process.env.FQ_AI_BASE || 'https://api.deepseek.com/v1')).replace(/\/+$/, '');
}
function aiVisionKey() {
  if (aiOff()) return '';
  return String(process.env.FQ_AI_VISION_KEY || '').trim() || aiCloudKey();
}

/* 前端传上来的图规整一下：凭文件头判断真实类型，不信声明的 MIME ——
   声明是浏览器说了算的，不算证据。和 /api/upload 用同一套 sniffImage。 */
function aiImageDataUrl(s) {
  const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(s || '').trim());
  if (!m) return '';
  if (m[2].length > LOOK_IMG_MAX) return '';
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  let buf = null;
  try { buf = Buffer.from(m[2], 'base64'); } catch (e) { return ''; }
  if (!buf || !buf.length || sniffImage(buf) !== ext) return '';
  return 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + m[2];
}

async function aiRawVision(system, text, imageUrl, opts) {
  const o = opts || {};
  const maxTokens = o.maxTokens || 600;
  const temperature = typeof o.temperature === 'number' ? o.temperature : 0.3;

  aiLastReason = '';
  if (!aiBudgetOk()) return null;
  if (aiBreakerOpen()) { aiLastReason = 'cloud'; return null; }

  const key = aiVisionKey();
  if (!key) { aiLastReason = 'nokey'; return null; }

  const base = aiVisionBase();
  const model = aiVisionModel();
  const ctl = new AbortController();
  /* 看图比纯文本慢：一张 896px 的图要编码成几百个 token 再走一遍视觉编码器。
     25 秒是文本那边的预算，这里给到 40 秒，否则糊图/大图会白白超时。 */
  const timer = setTimeout(() => ctl.abort(), 40000);
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(aiCloudBody(base, {
        model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content: [
              // 图放在文字前面：多模态模型对「先看图再读要求」更稳
              { type: 'image_url', image_url: { url: imageUrl } },
              { type: 'text', text }
            ]
          }
        ]
      })),
      signal: ctl.signal
    });
    if (r.ok) {
      const j = await r.json();
      const msg = j && j.choices && j.choices[0] && j.choices[0].message;
      if (msg && msg.content) { aiCloudOk(); return { raw: msg.content, provider: 'model', model }; }
      aiCloudFail();
      aiLastReason = 'shape';
      return null;
    }
    /* 403 = 额度用完；404 / 400 且提到 model = 这个 workspace 没开通这支模型。
       后者是最常见的情况（百炼上模型要单独开通），必须说清楚，
       否则用户只会看到一句「AI 正在维护」，永远不知道该去开什么。 */
    const body = await r.text().catch(() => '');
    if (r.status === 404 || /model|not\s*found|not\s*exist|invalid/i.test(body)) {
      aiLastReason = 'novision';
      console.log('[ai] 看图模型 ' + model + ' 不可用（' + r.status + '）：' + body.slice(0, 160));
      return null;
    }
    aiCloudFail();
    aiLastReason = 'cloud';
    console.log('[ai] 看图接口返回 ' + r.status + '，' + (r.status === 403 ? '多半是额度用完' : '稍后重试'));
    return null;
  } catch (e) {
    aiCloudFail();
    aiLastReason = 'cloud';
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* 从模型输出里抠出**第一段完整的 JSON 对象**。
   原来写的是 /{[\s\S]*}/ —— 贪婪匹配，从第一个 { 一路吃到最后一个 }。
   模型只输出一段 JSON 时没事，多输出一段就废：换 qwen3.8-max-0902 之后实测
   它会在正确的那段后面接着写「拆步骤」「建议」好几段（撞到 max_tokens 才停），
   贪婪匹配把三段拼成一个，JSON.parse 直接失败，看锅功能静默失效。
   现在改成按花括号配对扫：遇到 { 开始计深度，深度回到 0 就切一刀，
   逐段试着 parse，返回第一个能解析成对象的。
   （字符串里的花括号要跳过，否则 {"see":"用 { 花括号 } 包起来"} 会被切断。） */
function aiJson(raw) {
  const s = String(raw || '').replace(/```json|```/g, '').trim();
  try {
    const whole = JSON.parse(s);
    if (whole && typeof whole === 'object') return whole;
  } catch (e) { /* 整段不是纯 JSON，往下逐段扫 */ }

  let depth = 0, start = -1, inStr = false, esc = false;
  const cands = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) { esc = false; }
      else if (c === '\\') { esc = true; }
      else if (c === '"') { inStr = false; }
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          cands.push(s.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  for (const c of cands) {
    try {
      const o = JSON.parse(c);
      if (o && typeof o === 'object') return o;
    } catch (e) { /* 这一段不完整，试下一段 */ }
  }
  return null;
}

/* 从一句话里读计时：「焖 8 分钟」→ 480 秒 */
function aiTimerOf(s) {
  const m = /(\d+(?:\.\d+)?)\s*(分钟|分|min|minutes?)/i.exec(String(s || ''));
  if (m) return Math.min(3600, Math.round(Number(m[1]) * 60));
  const s2 = /(\d+)\s*(秒|seconds?)/i.exec(String(s || ''));
  if (s2) return Math.min(3600, Number(s2[1]));
  return 0;
}

function aiStepsShape(obj) {
  if (!obj || !Array.isArray(obj.steps)) return null;
  const steps = [];
  for (const s of obj.steps.slice(0, 8)) {
    if (!s) continue;
    const d = clean(s.d || s.text || '', 220);
    const t = clean(s.t || s.title || '', 24);
    if (!d && !t) continue;
    steps.push({
      t: t || '第 ' + (steps.length + 1) + ' 步',
      d: d || t,
      w: clean(s.w || s.why || '', 120),
      timer: Math.max(0, Math.min(3600, Number(s.timer) || 0)) || aiTimerOf(d || t)
    });
  }
  if (steps.length < 2) return null;
  return {
    dish: clean(obj.dish || obj.title || '', 30) || '这道菜',
    steps: steps
  };
}

/* 本地兜底：按句子拆。模型不在线时（比如线上服务器）也要能用，
   宁可粗一点，也不能让「开始做」点下去是空的。
   注意：只挑「真的在做事」的句子 —— 帖子常见的开场感慨（今天终于做成功了）
   和 @某人 的回复都不是步骤，混进去会让人照着做时一头雾水。 */
const AI_ACTIONS = ['切', '洗', '放', '下', '炒', '煎', '煮', '焖', '烤', '蒸', '拌', '倒', '加',
  '撒', '淋', '捞', '腌', '打', '揉', '静置', '预热', '关火', '出锅', '盛', '翻', '炸', '烧',
  '炖', '泡', '剪', '剥', '刮', '剁', '焯', '调', '搅', '盖', '收汁', '装盘', '起锅', '码', '铺',
  '抹', '刷', '捏', '擀', '压', '戳', '包', '卷', '冻', '晾', '过水', '起锅'];
const AI_NOISE = /^(今天|昨天|最近|这次|第一次|第\s*\d|终于|真的|我觉得|你们|大家|有没有|到底|一个人)/;
/* 讨论句（到底放不放糖 / 你们家怎么做）不是步骤 */
const AI_CHAT = /(到底|放不放|要不要|是不是|你们家|我们家|有人知道|求问)/;

function aiActionSentences(body) {
  return String(body || '')
    .split(/[。！？!?；;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 5 && s.length <= 120)
    .filter((s) => !/@[a-zA-Z0-9_]{2,}/.test(s))       // @某人 的回复
    .filter((s) => !AI_NOISE.test(s))                   // 开场感慨
    .filter((s) => !AI_CHAT.test(s))                    // 讨论 / 提问
    .filter((s) => AI_ACTIONS.some((v) => s.includes(v)));
}

/* 标签里这些是「分类」不是「菜名」，不能拿来当标题 */
const AI_GENERIC_TAGS = ['家常菜', '快手菜', '下饭菜', '一人食', '减脂餐', '减脂', '烘焙', '甜品',
  '早餐', '夜宵', '午饭', '晚饭', '凉菜', '面食', '宴客菜', '川菜', '粤菜', '湘菜', '汤',
  '下厨日常', '美食', '做饭', '素食'];

function aiDishName(text, first) {
  const f = String(first || '').trim();
  // 第一行本来就是短菜名（不含标点）就直接用
  if (f.length >= 2 && f.length <= 12 && !/[，,。！？!?、：:]/.test(f)) return f;
  // 否则看标签：#红烧肉# 这种通常就是菜名
  const tags = (String(text || '').match(/#([^#\n]{1,20})#/g) || [])
    .map((s) => s.replace(/#/g, '').trim())
    .filter((s) => s && !AI_GENERIC_TAGS.includes(s));
  if (tags.length) return tags[0].slice(0, 12);
  return '';
}

function aiStepsLocal(raw, title) {
  const all = String(raw || '').replace(/#[^#\n]{1,20}#/g, ' ');
  const lines = all.split('\n').map((s) => s.trim()).filter(Boolean);
  const first = lines[0] || '';
  const dish = clean(title || aiDishName(raw, first) || '这道菜', 30);

  let body = all.replace(/\s+/g, ' ').trim();
  if (dish && body.indexOf(dish) === 0) body = body.slice(dish.length).trim();

  let sents = aiActionSentences(body);
  // 一句话里塞了整道菜（用逗号断句）：按逗号拆，两小段并一步
  if (sents.length < 2) {
    const bits = body.split(/[，,、]/).map((s) => s.trim())
      .filter((s) => s.length >= 6 && AI_ACTIONS.some((v) => s.includes(v)));
    sents = [];
    for (let i = 0; i < bits.length; i += 2) sents.push(bits.slice(i, i + 2).join('，'));
  }
  while (sents.length > 6) {
    const merged = [];
    for (let i = 0; i < sents.length; i += 2) merged.push([sents[i], sents[i + 1]].filter(Boolean).join('，'));
    sents = merged;
  }
  // 少于 3 句就不硬拆了：1~2 句多半是「今天终于做成功了」这类感想，
  // 硬拆出来会出现「第 1 步：到底放不放糖」这种不像步骤的东西
  if (sents.length >= 3) {
    return {
      dish: dish,
      steps: sents.map((s, i) => ({
        t: '第 ' + (i + 1) + ' 步',
        d: s.length > 120 ? s.slice(0, 118) + '…' : s,
        w: '',
        timer: aiTimerOf(s)
      })),
      approx: false,
      provider: 'local'
    };
  }

  // 帖子只写了感受、没写做法：给一个通用但真能照着走的骨架，
  // 并标记 approx —— 前端会明说「这几步是按家常做法补的」，不装成原帖写的。
  // 烘焙和炒菜不是一回事，给戚风套「热锅下油」会闹笑话，所以按菜型分两套。
  const isBake = /(蛋糕|戚风|面包|吐司|饼干|曲奇|慕斯|布丁|蛋挞|挞|派|舒芙蕾|司康|玛芬|贝果|泡芙|烤箱)/.test(dish + ' ' + body);
  const steps = isBake
    ? [
        { t: '备料称量', d: '粉类先过筛，鸡蛋回温，糖和油按配方称好再动手。', w: '烘焙靠配比，随手倒最容易翻车。', timer: 0 },
        { t: '混合打发', d: '蛋白分三次加糖打到硬性发泡；蛋黄糊用翻拌，别画圈搅。', w: '画圈会把气泡搅没，烤完长不高。', timer: 0 },
        { t: '入模烘烤', d: '面糊倒进模具，端起来震两下消大气泡，放进提前预热好的烤箱中下层。', w: '没预热就进炉，表面先结皮、中间还是生的。', timer: 0 },
        { t: '冷却脱模', d: '出炉立刻倒扣，完全凉透再脱模。', w: '热的时候蛋糕还软，这会儿脱模十有八九会塌。', timer: 0 }
      ]
    : [
        { t: '把料备齐', d: '食材洗净切好，调料先摆到手边。下锅再找调料最容易糊锅。', w: '切得大小一致，熟得才均匀。', timer: 0 },
        { t: '热锅下油', d: '锅烧到微微冒烟再倒油，油热后下葱姜蒜这一类先爆香。', w: '锅不够热就下菜，容易粘锅出水。', timer: 0 },
        { t: '下主料翻炒', d: '主料下锅后先别急着翻，等一面定型再动，全程中大火。', w: '一直翻会让锅温掉下来，炒不出锅气。', timer: 0 },
        { t: '调味出锅', d: '沿着锅边淋生抽，加盐和一点糖，尝一口再决定要不要补。', w: '盐最后放，早放容易出水。', timer: 0 }
      ];

  return {
    dish: dish,
    steps: steps,
    approx: true,
    provider: 'local'
  };
}

/* 本机/线上都没有模型时的急诊回答：按最常见的翻车点给建议。
   不是模型，但都是真的能用的厨房经验。 */
const AI_FIXES = [
  { k: ['太咸', '咸了', '齁'], a: '别加水，加水就成汤了。先加半勺糖压一下咸味，再扔几块土豆或豆腐进去吸一吸；实在咸，就多加主食配着吃。下次盐分两次放，出锅前尝一口再补。' },
  { k: ['太淡', '没味', '不够味'], a: '多半是盐放晚了或者量不够。沿锅边淋半勺生抽（比直接撒盐香），再补一小撮盐，翻两下就关火。别一次倒多，淡了能加，咸了难救。' },
  { k: ['柴', '老', '嚼不动', '硬'], a: '多半是火太大或者时间长了，肉里的水跑掉了。先转小火，加两勺水盖盖焖 2 分钟；下次切好先用一点淀粉和油抓匀，热锅快炒，变色就出。' },
  { k: ['糊', '焦', '黑', '糊锅'], a: '马上关火，把没糊的部分换到另一个锅里，别在原来那口锅上继续刮。糊味轻的话加一点点糖和醋能压住；已经发苦就别救了，苦味去不掉。' },
  { k: ['粘锅', '巴锅', '粘住'], a: '先别硬铲，关小火，沿着锅边淋一勺水，盖盖焖 30 秒，让蒸汽把底部松开。下次记得锅烧热再下油，油热再下菜。' },
  { k: ['稀', '汁多', '汁太多', '汤太多', '收不干'], a: '把火开大，别盖盖，让水汽跑掉；想快一点就勾一点薄芡（一勺淀粉加三勺水）。注意咸度会随着收汁变高，尝一下再决定加不加盐。' },
  { k: ['不熟', '夹生', '生的', '没熟'], a: '加两勺水，盖盖转中小火焖 2-3 分钟。块大的先用筷子戳一下最厚的地方，能轻松戳透就是熟了。别用大火猛烧，外面糊了里面还是生的。' },
  { k: ['腥', '膻', '味道重'], a: '加两片姜、一勺料酒，沿锅边淋下去让酒气挥发；腥味重的话再加一段葱白。下次肉类先冷水下锅焯一下，撇掉浮沫再烧。' },
  { k: ['酸', '太酸'], a: '加半勺糖中和一下，再补一小撮盐——盐能把甜和酸拉回平衡。番茄太酸就多烧两分钟，酸味会柔下来。' },
  { k: ['苦', '发苦'], a: '苦味多半来自炒糊的香料、没焯水的苦瓜，或者烧焦的糖色。已经发苦很难去掉，加点糖和椰奶/牛奶能盖一部分；下次香料小火煸，别等冒黑烟。' },
  { k: ['干', '太干', '发干'], a: '加两三勺水或者高汤，盖盖小火焖 1 分钟，让食材回一下水。下次炒的时候油可以多一点点，出锅前再淋半勺。' },
  { k: ['颜色', '不好看', '发黑'], a: '多半是酱油放早了或者火太大。出锅前再淋生抽，颜色更亮；已经深了就少放老抽，撒点葱花和白芝麻提一下。' },
  { k: ['塌', '回缩', '缩了'], a: '如果是蛋糕：多半是打发不够或者出炉没倒扣，这次救不回来，下次蛋白打到硬性发泡、出炉立刻倒扣放凉。如果是炒菜缩水，是火太小出水了，大火快炒就好。' },
  { k: ['不够脆', '软了', '不酥'], a: '是水汽把它闷软了。把火开大再复炸/复煎 30 秒，出锅别盖盖、别堆在一起。下次出锅放在网架上，别放盘子里捂着。' },
  { k: ['太油', '腻'], a: '把菜先盛出来，锅里的油倒掉一部分，再把菜回锅翻两下；加一勺醋或一点柠檬汁能解腻。下次油按「润锅就行」的量放。' }
];

function aiHelpLocal(question, ctx) {
  const q = String(question || '');
  for (const f of AI_FIXES) {
    if (f.k.some((k) => q.includes(k))) {
      return { answer: f.a, provider: 'local' };
    }
  }
  const step = ctx && ctx.step ? '这一步（' + ctx.step + '）' : '这一步';
  return {
    answer: '先别急着加东西：看一眼火是不是太大了、锅里还有没有水。' + step +
      '出问题大多是火候和时间，转小火、加两勺水、盖盖焖一分钟，八成能救回来。实在不行就关火尝一口，再决定补盐还是补糖。',
    provider: 'local'
  };
}

/* ------------------------------------------------------------------ */
/* API 路由                                                             */
/* ------------------------------------------------------------------ */

/* ---------- 本站来源判定（CSRF 第二层用） ----------
   线上前面有网关（CloudStudio / EdgeOne），转发进来的 Host 会被改写成内部地址，
   拿它跟浏览器 Origin 里的 host 一比，连同源请求都会被判成跨站 —— 结果就是
   线上所有写操作（登录、发帖、改密）一律 403。所以判定顺序改成：
   1) Sec-Fetch-Site：现代浏览器（含 Android WebView）必带，且不受代理改写影响。
      cross-site 直接拒，same-origin / none 放行，same-site 放行但记日志。
   2) 没有这个头（老内核、curl、原生客户端）→ 比对 host 允许集合：
      Host、X-Forwarded-Host、X-Real-Host、X-Original-Host、FQ_SITE_HOSTS。
   3) 集合里只有内网/回环地址（说明确实在代理后面、又拿不到转发头）→ 判不了就
      放行，交给 Cookie 的 SameSite 与 JSON 格式这两层兜底，别把自家人拦在门外。
   4) 连 Origin 和 Referer 都没有 → 放行，交给鉴权兜底。 */

function hostSetOf(req) {
  const set = new Set();
  const add = (raw) => {
    String(raw || '').split(',').forEach((part) => {
      let h = part.trim().toLowerCase();
      if (!h) return;
      if (h.includes('://')) { try { h = new URL(h).host; } catch (e) { return; } }
      h = h.replace(/\.$/, '');
      set.add(h);
      set.add(h.replace(/:\d+$/, ''));
    });
  };
  add(req.headers.host);
  add(req.headers['x-forwarded-host']);
  add(req.headers['x-real-host']);
  add(req.headers['x-original-host']);
  add(process.env.FQ_SITE_HOSTS);
  for (const h of SITE_HOSTS_CFG) add(h);
  return set;
}

/* ============ 图形验证码（零依赖：手写 PNG + 5×7 点阵字体）============
   为什么自己画：项目不装任何三方包，也不想为一个验证码引 canvas。
   PNG 只要 zlib.deflate 加三个 chunk，几十行就够。
   为什么画成位图而不是 SVG：SVG 里如果用 <text> 写字符，谁看源码谁就拿到答案，
   等于没做验证码；画成像素点阵，源码里只剩一堆矩形坐标。 */

/* off   = 完全跳过校验（只给自动化测试用，见 tmp/*.mjs）
   debug = 正常校验，但接口额外回传答案（给无头浏览器测试用）
   两个都靠环境变量开，默认全关；.env 里刻意不写，免得部署时被一起传上去。 */
const CAPTCHA_MODE = String(process.env.FQ_CAPTCHA || '').trim().toLowerCase();
const CAPTCHA_ON = CAPTCHA_MODE !== 'off';

const CAPTCHA_FONT = {
  A: '01110/10001/10001/11111/10001/10001/10001',
  B: '11110/10001/10001/11110/10001/10001/11110',
  C: '01111/10000/10000/10000/10000/10000/01111',
  D: '11110/10001/10001/10001/10001/10001/11110',
  E: '11111/10000/10000/11110/10000/10000/11111',
  F: '11111/10000/10000/11110/10000/10000/10000',
  G: '01111/10000/10000/10111/10001/10001/01111',
  H: '10001/10001/10001/11111/10001/10001/10001',
  J: '00111/00010/00010/00010/00010/10010/01100',
  K: '10001/10010/10100/11000/10100/10010/10001',
  L: '10000/10000/10000/10000/10000/10000/11111',
  M: '10001/11011/10101/10101/10001/10001/10001',
  N: '10001/11001/10101/10011/10001/10001/10001',
  P: '11110/10001/10001/11110/10000/10000/10000',
  Q: '01110/10001/10001/10001/10101/10010/01101',
  R: '11110/10001/10001/11110/10100/10010/10001',
  S: '01111/10000/10000/01110/00001/00001/11110',
  T: '11111/00100/00100/00100/00100/00100/00100',
  U: '10001/10001/10001/10001/10001/10001/01110',
  V: '10001/10001/10001/10001/10001/01010/00100',
  W: '10001/10001/10001/10101/10101/11011/10001',
  X: '10001/10001/01010/00100/01010/10001/10001',
  Y: '10001/10001/01010/00100/00100/00100/00100',
  Z: '11111/00001/00010/00100/01000/10000/11111',
  2: '01110/10001/00001/00110/01000/10000/11111',
  3: '11110/00001/00001/01110/00001/00001/11110',
  4: '00010/00110/01010/10010/11111/00010/00010',
  5: '11111/10000/11110/00001/00001/10001/01110',
  6: '00110/01000/10000/11110/10001/10001/01110',
  7: '11111/00001/00010/00100/01000/01000/01000',
  8: '01110/10001/10001/01110/10001/10001/01110',
  9: '01110/10001/10001/01111/00001/00010/01100'
};
/* 去掉了 I / O / 0 / 1：5×7 点阵里 I 和 1、O 和 0 几乎分不出来。
   用户认错一次就要重来，为这点理论安全性换来真实挫败感不值。 */
const CAPTCHA_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(w, h, rgb) {
  const stride = w * 3;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;                       // 每行的 filter 字节
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;   // 8bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const CAPTCHA_W = 148, CAPTCHA_H = 54, CAPTCHA_LEN = 4;

function captchaPng(code) {
  const w = CAPTCHA_W, h = CAPTCHA_H;
  const px = Buffer.alloc(w * h * 3);
  const put = (x, y, r, g, b) => {
    x = x | 0; y = y | 0;
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 3;
    px[i] = r; px[i + 1] = g; px[i + 2] = b;
  };
  const rnd = (a, b) => a + crypto.randomInt(Math.max(1, b - a + 1));

  // 米黄底 + 逐像素噪点：纯色底一阈值就二值化干净了，加点噪声反而更抗机器
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = rnd(-5, 5);
      put(x, y, 250 + n, 245 + n, 233 + n);
    }
  }

  // 干扰折线 ×2：颜色压淡，别糊住字
  for (let l = 0; l < 2; l++) {
    let x = rnd(0, 8), y = rnd(6, h - 6);
    const cr = rnd(130, 200), cg = rnd(130, 195), cb = rnd(130, 195);
    while (x < w) {
      put(x, y, cr, cg, cb);
      put(x, y + 1, cr, cg, cb);
      x++;
      y += rnd(-1, 1);
      if (y < 4) y = 4;
      if (y > h - 5) y = h - 5;
    }
  }

  // 四个字符：各自随机上下漂移 + 斜切。斜切让「按列切分」这类简易识别失效
  const DOT = 5, GAP = 8, PAD = 8;
  const cw = 5 * DOT, ch = 7 * DOT;
  const left = Math.max(0, Math.floor((w - (PAD * 2 + cw * CAPTCHA_LEN + GAP * (CAPTCHA_LEN - 1))) / 2));
  for (let i = 0; i < code.length; i++) {
    const rows = (CAPTCHA_FONT[code[i]] || '').split('/');
    if (rows.length !== 7) continue;
    const ox = left + PAD + i * (cw + GAP);
    const oy = Math.floor((h - ch) / 2) + rnd(-2, 2);
    const skew = (crypto.randomInt(45) - 22) / 100;    // -0.22 ~ +0.22，再大就认不出了
    const cr = rnd(40, 90), cg = rnd(45, 95), cb = rnd(60, 115);
    for (let r = 0; r < 7; r++) {
      const shift = Math.round((r - 3) * skew * DOT);
      for (let c = 0; c < 5; c++) {
        if (rows[r][c] !== '1') continue;
        const bx = ox + c * DOT + shift, by = oy + r * DOT;
        for (let dy = 0; dy < DOT; dy++) {
          for (let dx = 0; dx < DOT; dx++) {
            const edge = (dx === 0 || dy === 0 || dx === DOT - 1 || dy === DOT - 1);
            const k = edge ? 0.8 : 1;                  // 边缘压暗一点，笔画不至于糊成一片
            put(bx + dx, by + dy, (cr * k) | 0, (cg * k) | 0, (cb * k) | 0);
          }
        }
      }
    }
  }

  // 噪点：一半深一半浅，干扰「找连通块」再切割的思路
  for (let i = 0; i < 130; i++) {
    const x = rnd(0, w - 1), y = rnd(0, h - 1);
    if (crypto.randomInt(2)) put(x, y, rnd(60, 130), rnd(60, 130), rnd(60, 130));
    else put(x, y, rnd(150, 215), rnd(150, 215), rnd(150, 215));
  }
  return encodePng(w, h, px);
}

const captchaStore = new Map();          // id -> { code, exp }
const CAPTCHA_TTL = 5 * 60 * 1000;       // 5 分钟，够慢吞吞地输
const CAPTCHA_MAX = 3000;                // 表本身也不能被撑爆

function issueCaptcha() {
  const now = Date.now();
  if (captchaStore.size >= CAPTCHA_MAX) {
    for (const [k, v] of captchaStore) {
      if (v.exp < now || captchaStore.size >= CAPTCHA_MAX) captchaStore.delete(k);
    }
  }
  let code = '';
  for (let i = 0; i < CAPTCHA_LEN; i++) code += CAPTCHA_CHARS[crypto.randomInt(CAPTCHA_CHARS.length)];
  const id = crypto.randomBytes(9).toString('base64url');
  captchaStore.set(id, { code, exp: now + CAPTCHA_TTL });
  return { id, code };
}

/* 一次性：不管对错都作废。错一次就得换一张，
   暴力猜测的收益是 0，而且每猜一次都得多拉一次图。 */
function consumeCaptcha(id, input) {
  const key = String(id || '');
  if (!key) return false;
  const rec = captchaStore.get(key);
  if (!rec) return false;
  captchaStore.delete(key);
  if (rec.exp < Date.now()) return false;
  return rec.code === String(input || '').trim().toUpperCase();
}

/* 全站注册闸门：一分钟内真的建成超过 15 个号就停一停。
   小站一天也注册不了几个，这个额度对真人等于没有；但批量注册会被压住。
   只数成功的（见 register 分支）—— 数失败尝试会把「验证码填错几次」的真人也挡住。 */
const REG_PER_MIN = 15;
const regOkAt = [];
function regGateOpen() {
  const now = nowMs();
  while (regOkAt.length && now - regOkAt[0] > 60000) regOkAt.shift();
  return regOkAt.length < REG_PER_MIN;
}

/* 返回 true = 确认是「别的网站借用户的浏览器发来的」；info 用来记日志 */
function csrfCrossSite(req, info) {
  const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (sfs) {
    if (sfs === 'cross-site') return true;
    if (sfs === 'same-site' && info) info.sameSite = true;
    return false;
  }
  const src = String(req.headers.origin || req.headers.referer || '');
  if (!src) return false;
  let host = '';
  try { host = new URL(src).host.toLowerCase().replace(/\.$/, ''); } catch (e) { return true; }
  const hosts = hostSetOf(req);
  if (hosts.has(host) || hosts.has(host.replace(/:\d+$/, ''))) return false;
  // 走到这里 = Origin 跟本机能看到的 Host 都对不上。两种可能：
  //   a) 真的跨站；
  //   b) 部署在网关后面，Host 被改写成内部地址，浏览器的 Origin 才是对外的。
  // 判据是「有没有配过对外域名」：
  //   - 配了（ai.config.json 的 siteHosts / FQ_SITE_HOSTS）→ 严格。对不上就是跨站，
  //     因为 b) 那种情况下的 Origin 一定会命中白名单。**这里以前拿「带 X-Forwarded-For」
  //     当放行理由，但线上每个请求都带 XFF，等于把整段校验废掉了**（红队报告 P1）。
  //   - 没配 → 保持旧的宽松行为，免得一份新部署在配好之前所有写请求全 403。
  const configured = SITE_HOSTS_CFG.length > 0 || String(process.env.FQ_SITE_HOSTS || '').trim().length > 0;
  if (configured) return true;
  const viaProxy = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim().length > 0;
  if (viaProxy) { if (info) info.unverified = host; return false; }
  return true;
}

async function handleApi(req, res, pathname, query) {
  const method = req.method;
  const ip = clientIp(req);

  /* ============ 跨站请求防护（CSRF）============
     三层：Cookie 的 SameSite=Lax（第一层）、来源判定（第二层）、
     有 body 的写请求必须是 application/json（第三层）。
     为什么还要第二三层：SameSite 依赖浏览器实现，老内核 / 代理改写 / 客户端
     手动构造都可能退化；而浏览器跨站「简单请求」只能发 text/plain、表单这类
     格式，卡死 Content-Type 就把 sendBeacon 和隐藏表单全堵住了。 */
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const info = {};
    if (csrfCrossSite(req, info)) {
      secLog('csrf_block', req, {
        from: String(req.headers.origin || req.headers.referer || '').slice(0, 120),
        sfs: String(req.headers['sec-fetch-site'] || ''),
        path: pathname
      });
      return json(res, 403, { error: '跨站请求已被拒绝' });
    }
    if (info.sameSite) secLog('csrf_samesite', req, { path: pathname });
    if (info.unverified) secLog('csrf_unverified', req, { from: info.unverified, path: pathname });
    const hasBody = Number(req.headers['content-length'] || 0) > 0 ||
      String(req.headers['transfer-encoding'] || '').length > 0;
    if (hasBody) {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (!ct.startsWith('application/json')) {
        secLog('ctype_block', req, { ct: ct.slice(0, 40), path: pathname });
        return json(res, 415, { error: '请求格式必须是 JSON' });
      }
    }
  }

  /* ============ 全局防爬取限流 ============
     目标：正常用户（含公司/NAT 共用出口 IP、多标签页、30s 轮询）绝不被误伤，
     但脚本「上千次/分钟」的批量遍历会被直接掐断。
     1) 已登录：600 次/分钟 —— 活跃用户峰值也就几十次，留足余量。
     2) 未登录：240 次/分钟 —— 匿名浏览一页约 5~8 次调用，正常刷页远低于此。
     命中回 429 并给 Retry-After，方便客户端/爬虫退避。 */
  /* 会话只解一次：以前限流和应用逻辑各调一次 currentUser（每次都做 sha256 + 查表），
     被刷时这一步是纯浪费的 CPU。 */
  const me = currentUser(req);
  const loggedIn = !!me;
  const perIpMax = loggedIn ? 600 : 240;
  if (!rateLimit('api:' + ip, perIpMax, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return json(res, 429, { error: '请求太频繁了，请稍后再试' });
  }

  /* ============ 安全控制台接口 ============
     放在业务路由之前：一是这些接口要被「会话已解出来」后的 me 判断，
     二是即便主站某个业务出错，控制台也应该还能打开。 */
  if (pathname.startsWith('/api/ops/')) return handleOps(req, res, pathname, query, me);

  /* ============ 前端崩溃上报 ============
     放在登录门禁**之前**：登录页白屏的时候用户还没登录，而那种错偏偏最该被知道。
     代价是这个接口对匿名开放，所以三条防线：8 条/分钟/IP 的限流、字段全部截断、
     只记「哪里错了」不记任何用户内容。
     超限直接 204 静默丢，**不回 429** —— 回了 4xx，boot-guard 会把它当成一次新错误
     再去报一遍，自己把自己刷成风暴。 */
  if (pathname === '/api/client-error' && method === 'POST') {
    const drop = () => { res.writeHead(204, { 'Cache-Control': 'no-store' }).end(); };
    if (!rateLimit('cerr:' + ip, 8, 60 * 1000)) return drop();
    let b = {};
    try { b = await readBody(req); } catch (e) { b = {}; }
    const kinds = ['error', 'reject', 'asset'];
    const kind = kinds.indexOf(String(b.kind || '')) >= 0 ? String(b.kind) : 'error';
    const msg = String(b.msg || '').slice(0, 300);
    if (!msg) return drop();
    clientErrLog({
      t: new Date().toISOString(),
      kind,
      msg,
      stack: String(b.stack || '').slice(0, 1200),
      url: String(b.url || '').slice(0, 200),
      ua: String(b.ua || '').slice(0, 200),
      ver: String(b.ver || '').slice(0, 20),
      ip,
      uid: me ? me.id : 0
    });
    return drop();
  }

  /* ============ 实时盯锅：做饭模式里的可选功能 ============
     原来这里是「FQ_WATCH_DEMO 才存在、故意不要登录」的原型接口。
     现在它成了「照着做一遍」旁边一件可选的事，就按站内规矩来：
     **必须登录**、按人按天限额。
     注意它位置在下面的总门禁之前（历史原因），所以这里自己判一次 ——
     不能指望后面那道门替它挡，那两段之间隔着几十行。 */
  if (pathname === '/api/watch/frame' && method === 'POST') {
    if (!me) return json(res, 401, { error: '登录后才能用', code: 'LOGIN_REQUIRED' });
    const t0 = Date.now();
    let b = {};
    try { b = await readBody(req); } catch (e) { return json(res, 400, { error: '这张没传上来' }); }
    const img = aiImageDataUrl(b.image);
    if (!img) return json(res, 400, { error: '这张图没读出来，镜头对一下锅' });
    if (aiGuard(res)) return;                 // 维护中不扣次数
    if (!rateLimit('watch:' + ip, WATCH_LIMIT, 60 * 60 * 1000)) {
      return json(res, 429, { error: '盯得够久啦，歇会儿再看', code: 'WATCH_LIMIT' });
    }
    if (!rateLimit('watchu:' + me.id, WATCH_USER_DAY, 24 * 60 * 60 * 1000)) {
      return json(res, 429, { error: '今天盯得够久了，明天再来', code: 'WATCH_DAY_LIMIT' });
    }

    const dish = clean(b.dish, 60);
    /* prev / trend 都是客户端回传的字符串，先压成一行再进提示词 ——
       换行会被模型当成新的指令行，等于把提示词的边界让给客户端。 */
    const oneLine = (v, n) => clean(v, n).replace(/\s+/g, ' ');
    const prevSee = oneLine(b.prev, 120);
    const trend = oneLine(b.trend, 80);
    const deepen = b.deepen === true;

    /* 时间和记忆。都是客户端回传的，一律先转整数、再压一行 ——
       这两样能让它从「每帧重新看一次」变成「陪你做了十分钟」：
       没有时间，它分不清刚下锅还是烧了四分钟；没有记录，同一句「翻面」会一直重复。 */
    const clampSec = (v) => {
      const n = Math.round(Number(v) || 0);
      return n > 0 && n < 7200 ? n : 0;      // 超过两小时按 0 处理，别让异常值污染提示词
    };
    const elapsed = clampSec(b.elapsed);
    const stepElapsed = clampSec(b.stepElapsed);
    const since = clampSec(b.since);
    const histIn = Array.isArray(b.hist) ? b.hist.slice(-3) : [];

    /* 来自做饭模式的当前步骤（帖子拆出来的剧本）。
       有了它，提醒才能落到「糖还没化开」，而不是「锅里有东西在动」。
       这几个字段全部截断 + 压成一行：换行会被模型当成新的指令行。 */
    const st = b.step && typeof b.step === 'object' ? b.step : null;
    const stepNo = st ? Math.max(0, Math.round(Number(st.i) || 0)) + 1 : 0;
    const stepOf = st ? Math.max(0, Math.round(Number(st.of) || 0)) : 0;
    const stepTask = st ? oneLine(st.t, 40) : '';
    const stepDesc = st ? oneLine(st.d, 120) : '';
    const stepWhy = st ? oneLine(st.w, 60) : '';
    const useStep = stepNo > 0 && !!stepTask;

    let ctx = (dish ? '正在做的菜：' + dish + '\n' : '');
    if (useStep) {
      ctx += '他正停在第 ' + stepNo + (stepOf ? ' / ' + stepOf : '') + ' 步：' + stepTask + '\n';
      if (stepDesc) ctx += '这一步要做的：' + stepDesc + '\n';
      if (stepWhy) ctx += '这一步最容易翻车的地方：' + stepWhy + '\n';
      ctx += '你的提醒要落在这一步上：先看这一步做到位了没有，再看有没有危险。\n';
    }
    if (prevSee) ctx += '上一次你看的时候：' + prevSee + '\n';
    if (trend) ctx += '像素测量（只是参考，以你看到的为准）：' + trend + '\n';

    /* 时间轴：给它「几分几秒」而不是时间戳 —— 模型换算不了时间戳，但会算时长。 */
    const sec = (n) => (n >= 60 ? Math.floor(n / 60) + ' 分 ' + (n % 60) + ' 秒' : n + ' 秒');
    if (elapsed >= 30) ctx += '这锅你已经看了 ' + sec(elapsed) + '。\n';
    if (stepElapsed >= 30 && useStep) ctx += '这一步已经做了 ' + sec(stepElapsed) + '。\n';
    if (since) ctx += '距你上次开口 ' + sec(since) + '。\n';
    if (histIn.length) {
      ctx += '这顿饭你真说过的话（从早到晚）：\n';
      for (const h of histIn) {
        const hs = oneLine(h && h.see, 40);
        if (!hs) continue;
        const ht = oneLine(h && h.tip, 26);
        const ago = clampSec(h && h.ago);
        const lv = h && h.level === 'danger' ? '危险' : h && h.level === 'notice' ? '提醒' : '只看着';
        ctx += '- ' + (ago ? sec(ago) + '前' : '刚才') + '（' + lv + '）：' + hs + (ht ? ' → 说了「' + ht + '」' : '') + '\n';
      }
    }

    ctx += '这是锅里的实时画面。';
    if (deepen) {
      ctx += '\n颜色在持续单向变化（可能是上色，也可能是菜在变黄）。' +
        '如果你在画面里也看出来了，level 至少给 notice，主动说一句该翻面还是该调小火；' +
        '如果画面里根本没有食材，或者只是灯和手机自动调色在变，就照实说，别硬提醒。';
    }

    const r = await aiRawVision(withPersona(WATCH_SYSTEM, watchMood(elapsed, prevSee, histIn), me), ctx, img, { maxTokens: 300, temperature: 0.2 });
    if (!r) {
      if (aiLastReason === 'novision') {
        return json(res, 503, { error: '看图模型没开通', code: 'AI_NO_VISION' });
      }
      return aiDown(res);
    }

    /* 模型有时会把「没事」也写成一句「目前看着正常」，那不该念出来 ——
       这里按 level 兜一道，quiet 一律清空 tip，宁可不吭声也别制造噪音。 */
    const obj = aiJson(r.raw);
    const see = obj && typeof obj.see === 'string' ? clean(obj.see, 80) : '';
    let tip = obj && typeof obj.tip === 'string' ? clipTip(clean(obj.tip, 160)) : '';
    let level = obj && typeof obj.level === 'string' ? String(obj.level).toLowerCase().trim() : '';
    if (['danger', 'notice', 'quiet'].indexOf(level) < 0) level = tip ? 'notice' : 'quiet';
    if (level === 'quiet') tip = '';
    if (level !== 'quiet' && !tip) level = 'quiet';

    return json(res, 200, { see, tip, level, provider: r.provider, ms: Date.now() - t0 });
  }

  /* ============ 未登录不给看内容 ============
     站内的一切内容（帖子、评论、用户、热搜、搜索、通知、私信）只对登录用户开放。
     以前游客能匿名浏览，等于把整站内容白送：随便写个脚本就能把帖子全量拖走，
     连注册都省了。这一道放在所有业务路由之前，而不是逐个接口加 if ——
     以后新增的接口默认也是关的，不会再有人忘了加判断。
     放行的只有「门面」：验证码、登录/注册/退出、登录态探测。
     /api/me 必须放行：前端启动时用它判断「到底登没登录」，
     未登录返回 401 是正常应答，不是错误。 */
  const GUEST_OK = pathname === '/api/captcha' ||
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/register' ||
    pathname === '/api/auth/logout' ||
    pathname === '/api/me';
  if (!me && !GUEST_OK) {
    return json(res, 401, { error: '登录后才能看内容', code: 'LOGIN_REQUIRED' });
  }

  /* ============ 图形验证码 ============ */
  if (pathname === '/api/captcha' && method === 'GET') {
    if (!rateLimit('cap:' + ip, 60, 60 * 1000)) {
      res.setHeader('Retry-After', '10');
      return json(res, 429, { error: '刷新太快了，歇一下再试' });
    }
    const c = issueCaptcha();
    const out = { id: c.id, img: 'data:image/png;base64,' + captchaPng(c.code).toString('base64') };
    if (CAPTCHA_MODE === 'debug') out.code = c.code;   // 只给自动化测试用
    return json(res, 200, out);
  }

  /* ============ 认证 ============ */

  if (pathname === '/api/auth/register' && method === 'POST') {
    if (!rateLimit('reg:' + ip, 20, 60 * 60000)) {
      return json(res, 429, { error: '注册太频繁了，请稍后再试' });
    }
    /* 全站总闸：单 IP 的 20 次/小时，换个地址就绕过了；这一层按全站算，绕不掉。
       注意只数「真的建成了」的号，不数失败的尝试 —— 用 rateLimit 会在进门前就计数，
       把「验证码填错」「ID 重名」也算进去，真人一紧张连错几次就自己被挡了。 */
    if (!regGateOpen()) {
      secLog('register_throttle', req, { ip });
      return json(res, 429, { error: '现在注册的人有点多，过一会儿再试' });
    }
    const b = await readBody(req);
    const username = clean(b.username, 20);
    const nickname = clean(b.nickname, 24) || username;
    const password = String(b.password || '');

    /* 蜜罐：表单里有一个用 CSS 藏起来、正常用户看不见也点不到的栏位（hp）。
       真人永远不会填；脚本按 name 抓表单、把所有 input 都填一遍就会中招。
       放在验证码**之前**：这是白捡的信号，不该等它先过验证码才生效。
       文案故意模糊 —— 不让它知道自己是踩了蜜罐，否则下次去掉这个字段就绕过了。 */
    if (String(b.hp || '').trim()) {
      secLog('register_bot', req, { username, where: 'honeypot' });
      return json(res, 400, { error: '注册没成功，刷新页面再试一次' });
    }
    /* 注册也必须过图形验证码。
       以前只有登录有验证码，注册接口是裸的 —— 写个 for 循环就能批量建号，
       拉一张图识一下的成本也比人手快。放在哈希之前：
       被刷的时候省掉最贵的 scrypt，而且每建一个号都得多拉一张图。 */
    if (CAPTCHA_ON && !consumeCaptcha(b.captchaId, b.captchaCode)) {
      secLog('captcha_fail', req, { username, where: 'register' });
      return json(res, 400, { error: '验证码不对，换一张重新输', code: 'CAPTCHA_FAIL' });
    }

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      return json(res, 400, { error: '用户ID需为 3-20 位字母、数字或下划线' });
    }
    const pwProblem = passwordProblem(password, username);
    if (pwProblem) return json(res, 400, { error: pwProblem });
    if (nickname.length < 1) return json(res, 400, { error: '昵称不能为空' });
    if (findUserByName(username)) {
      return json(res, 409, { error: '这个用户ID已经有人用了' });
    }

    if (!takePwSlot()) return json(res, 429, { error: '注册的人有点多，请稍等几秒再试' });
    let pwHash;
    try { pwHash = await makePwAsync(password); }
    finally { freePwSlot(); }

    const user = {
      id: db.seq++,
      username, nickname,
      password: pwHash,
      role: 'user',                       // 注册一律为普通用户，审核员需申请
      bio: '',
      avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)],
      follows: [], banned: false,
      pwStrong: true, pwChecked: true,
      createdAt: nowMs()
    };
    db.users.push(user);
    regOkAt.push(nowMs());

    const token = rid(24);
    addSession(token, user.id);
    secLog('register', req, { uid: user.id, username });
    res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS * 86400, isHttps(req)));
    return json(res, 200, { token: bodyToken(req, token), user: publicUser(user) });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!rateLimit('login:' + ip, 30, 10 * 60000)) {
      return json(res, 429, { error: '尝试太频繁，请 10 分钟后再试' });
    }
    const b = await readBody(req);
    const username = clean(b.username, 20);
    const password = String(b.password || '');
    // 超长口令在 scrypt 里很贵，先掐掉（不影响正常登录，最长 72 位）
    if (password.length > MAX_PW + 16) return json(res, 401, { error: '用户ID或密码不对' });

    /* 图形验证码：先验码、再算密码。放在哈希之前，被刷的时候省掉最贵的那一步。
       验证码错**不**记进「密码错 8 次锁定」—— 否则别人拿错验证码故意打 8 次，
       就能把某个账号锁 10 分钟，等于白送一个拒绝服务。 */
    if (CAPTCHA_ON && !consumeCaptcha(b.captchaId, b.captchaCode)) {
      secLog('captcha_fail', req, { username });
      return json(res, 400, { error: '验证码不对，换一张重新输', code: 'CAPTCHA_FAIL' });
    }

    const ukey = username.toLowerCase();
    /* 锁定粒度 = IP + 账号。以前只按账号锁，攻击者随便打 8 次错密码
       就能把别人的账号锁 10 分钟（白送的拒绝服务）。 */
    const lockKey = ip + '|' + ukey;
    if (loginLocked(lockKey)) {
      secLog('login_locked', req, { username });
      return json(res, 429, { error: '密码错误次数过多，请 10 分钟后再试' });
    }
    const user = findUserByName(username);
    /* 密码运算名额：满了说明正在被并发刷（每个 scrypt 都要 ~60ms CPU）。
       回 429 而不是排队 —— 排队等于替攻击者把线程池占满，正常用户更登不进来。 */
    if (!takePwSlot()) {
      secLog('login_busy', req, { username });
      return json(res, 429, { error: '登录的人有点多，请稍等几秒再试' });
    }
    let ok = false;
    try {
      if (user) {
        ok = await verifyPwAsync(password, user.password);
      } else {
        // 用户不存在也跑一次同样代价的哈希，避免靠响应时间差枚举用户ID
        await verifyPwAsync(password, DUMMY_PW_HASH);
      }
    } finally {
      freePwSlot();
    }
    if (!ok) {
      loginFail(lockKey);
      secLog('login_fail', req, { username });
      return json(res, 401, { error: '用户ID或密码不对' });
    }
    if (user.banned) {
      secLog('login_banned', req, { uid: user.id });
      return json(res, 403, { error: '这个账号已被封禁，如有疑问请联系管理员' });
    }
    loginOk(lockKey);
    // 管理员登录过的 IP 记一笔：自动封禁会跳过它，免得把自己锁在门外
    if (rankOf(user) >= 2) {
      adminIps.set(ip, nowMs());
      const _n = netOf(ip);
      if (_n) adminNets.set(_n, nowMs());
      /* 自救：管理员从「已被封的地址」登录成功，就把这条封禁撤掉。
         第一版没有这段，于是出现了一条死锁 —— 被封的 IP 连登录接口都打不进来，
         拿不到会话就进不去控制台，进了控制台才有的解封按钮永远点不到。
         现在登录接口对封禁地址放行，登录成功即自动解开自己这一条（含所在网段）。 */
      const lifted = [];
      if (blockedEntry(ip)) { clearBlock(ip); lifted.push(ip); }
      if (_n && blockedEntry(_n)) { clearBlock(_n); lifted.push(_n); }
      if (lifted.length) secLog('ip_unblock', req, { ip: lifted.join(' '), by: 'admin_login' });
    }

    // 还在用初始/弱口令 → 只做个标记（写进登录日志），不拦任何操作
    if (!user.pwStrong) {
      const prob = passwordProblem(password, user.username);
      if (prob) user.mustChangePw = true;
    }
    if (user.mustChangePw) secLog('login_weakpw', req, { uid: user.id, username });

    const token = rid(24);
    addSession(token, user.id);
    res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS * 86400, isHttps(req)));
    return json(res, 200, {
      token: bodyToken(req, token), user: publicUser(user),
      mustChangePw: !!user.mustChangePw
    });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    dropSession(tokenFromReq(req).token);
    res.setHeader('Set-Cookie', sessionCookie('', 0, isHttps(req)));
    return json(res, 200, { ok: true });
  }

  /* 以前这里有一道闸：还在用初始口令的账号只放行「看自己 / 改密 / 登出」，
     其余一律 403 MUST_CHANGE_PASSWORD。按产品要求已取消 —— 不强制换密码，
     登录后能正常用。密码强度仍然由注册/改密时的 passwordProblem() 把关；
     初始口令本身是随机 16 位，弱口令账号启动时会被 rotateWeakCredentials() 重置。
     user.mustChangePw 这个标记保留下来只作状态用（登录日志里能看到），不再拦请求。 */

  if (pathname === '/api/me' && method === 'GET') {
    if (!me) return json(res, 401, { error: '未登录' });
    return json(res, 200, {
      user: publicUser(me),
      mustChangePw: !!me.mustChangePw,
      followRequests: (me.followRequests || []).length
    });
  }

  /* ============ 我的资料 ============ */

  if (pathname === '/api/me' && method === 'PATCH') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const b = await readBody(req);
    if (b.nickname !== undefined) {
      const nickname = clean(b.nickname, 24);
      if (!nickname) return json(res, 400, { error: '昵称不能为空' });
      me.nickname = nickname;
    }
    if (b.bio !== undefined) me.bio = clean(b.bio, 160);
    if (b.avatar !== undefined) {
      const av = String(b.avatar || '');
      if (av && !/^\/uploads\/[a-zA-Z0-9._-]+$/.test(av) && !/^\/assets\/[a-zA-Z0-9._-]+$/.test(av)) {
        return json(res, 400, { error: '头像地址不合法' });
      }
      me.avatar = av;
    }
    // 主页封面：只允许站内上传的文件，空字符串 = 恢复默认渐变
    if (b.cover !== undefined) {
      const cv = String(b.cover || '');
      if (cv && !/^\/uploads\/[a-zA-Z0-9._-]+$/.test(cv)) {
        return json(res, 400, { error: '封面地址不合法' });
      }
      me.cover = cv;
    }
    // 头像框：只认白名单里的款式，空字符串 = 不戴
    if (b.frame !== undefined) {
      const f = String(b.frame || '');
      if (f && !AVATAR_FRAMES.includes(f)) {
        return json(res, 400, { error: '没有这个头像框' });
      }
      me.frame = f;
    }
    /* 陪做角色：只认白名单 id，自定义只存名字 + 风格。
       这里拦两道，是因为它会直接拼进系统提示词：
       一是长度（名字 12、风格 140），二是尖括号 —— 角色设定里没有理由出现 HTML 标签。 */
    if (b.cookRole !== undefined) {
      const r = (b.cookRole && typeof b.cookRole === 'object') ? b.cookRole : {};
      const id = String(r.id || '');
      if (!ROLE_IDS.includes(id)) return json(res, 400, { error: '没有这个角色' });
      const name = clean(r.name || '', 12).replace(/[<>]/g, '');
      const style = clean(r.style || '', 140).replace(/[<>]/g, '').replace(/\s+/g, ' ');
      if (id === 'custom' && !name) return json(res, 400, { error: '给这个角色起个名字' });
      me.cookRole = id === 'custom'
        ? { id: id, name: name, style: style }
        : { id: id, name: '', style: '' };
    }
    // 私密账号开关。从私密切回公开时，还没处理的关注申请就没意义了，一并清掉；
    // 已有的粉丝不清（别人已经通过你同意了，取消的是「以后新人要不要申请」）。
    if (b.private !== undefined) {
      const next = !!b.private;
      if (next !== !!me.private) {
        me.private = next;
        if (!next) me.followRequests = [];
      }
    }
    saveDB();
    return json(res, 200, { user: publicUser(me), followRequests: (me.followRequests || []).length });
  }

  if (pathname === '/api/me/password' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const b = await readBody(req);
    const oldPw = String(b.oldPassword || '');
    const newPw = String(b.newPassword || '');
    if (oldPw.length > MAX_PW + 16 || newPw.length > MAX_PW + 16) {
      return json(res, 400, { error: '密码太长了' });
    }
    if (!takePwSlot()) return json(res, 429, { error: '稍等几秒再试' });
    let okOld = false;
    try { okOld = await verifyPwAsync(oldPw, me.password); }
    finally { freePwSlot(); }
    if (!okOld) {
      secLog('password_fail', req, { uid: me.id });
      return json(res, 400, { error: '原密码不对' });
    }
    if (oldPw === newPw) return json(res, 400, { error: '新密码和原密码一样，换一个吧' });
    const prob = passwordProblem(newPw, me.username);
    if (prob) return json(res, 400, { error: prob });
    if (!takePwSlot()) return json(res, 429, { error: '稍等几秒再试' });
    try { me.password = await makePwAsync(newPw); }
    finally { freePwSlot(); }
    me.pwStrong = true;
    delete me.mustChangePw;
    // 其他会话失效，仅保留当前这一个
    dropUserSessions(me.id, tokenFromReq(req).token);
    saveNow();
    secLog('password_change', req, { uid: me.id });
    return json(res, 200, { ok: true });
  }

  /* ============ 审核员申请 ============ */

  if (pathname === '/api/me/apply-reviewer' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (rankOf(me) >= 1) return json(res, 400, { error: '你已经是审核员了' });
    if (db.applications.some((a) => a.userId === me.id && a.status === 'pending')) {
      return json(res, 409, { error: '你已经提交过申请，请耐心等待' });
    }
    const b = await readBody(req);
    const app = {
      id: db.seq++,
      userId: me.id,
      reason: clean(b.reason, 200),
      status: 'pending',
      createdAt: nowMs(),
      handledBy: 0, handledAt: 0
    };
    db.applications.push(app);
    // 通知所有管理员
    for (const u of db.users) {
      if (u.role === 'admin') pushNote(u.id, 'apply', me.id, { text: me.nickname + ' 申请成为审核员' });
    }
    saveDB();
    return json(res, 200, { ok: true, application: app });
  }

  if (pathname === '/api/me/apply-reviewer' && method === 'GET') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const app = db.applications.filter((a) => a.userId === me.id).sort((a, b) => b.id - a.id)[0] || null;
    return json(res, 200, { application: app });
  }

  /* ============ 统计 ============ */

  /* ============ 观帖记录 ============
   只给自己看：我打开过的饭帖，按最近一次浏览时间倒序，同一条只出现一次。
   作者删了、或还没过审又不是我的，列表里自动消失（不报错、不留空壳）。
   ========================================================================= */
  if (pathname === '/api/me/history' && method === 'GET') {
    const offset = Math.max(0, Number(query.searchParams.get('offset') || 0));
    const limit = Math.min(Math.max(1, Number(query.searchParams.get('limit') || 20)), 50);
    const byPost = new Map();
    for (const v of (db.viewLog || [])) {
      if (v.userId !== me.id) continue;
      const prev = byPost.get(v.postId);
      if (!prev || v.at > prev.at) byPost.set(v.postId, v);
    }
    const rows = [...byPost.values()]
      .sort((a, b) => b.at - a.at)
      .map((v) => ({ at: v.at, post: db.posts.find((x) => x.id === v.postId) }))
      .filter((x) => postVisibleTo(x.post, me));
    const page = rows.slice(offset, offset + limit);
    return json(res, 200, {
      items: page.map((x) => ({ viewedAt: x.at, post: serializePost(x.post, me) })),
      total: rows.length,
      offset,
      hasMore: offset + page.length < rows.length
    });
  }

  /* 清空观帖记录：只删自己的，别人的记录一个不动 */
  if (pathname === '/api/me/history' && method === 'DELETE') {
    db.viewLog = (db.viewLog || []).filter((v) => v.userId !== me.id);
    saveDB();
    return json(res, 200, { ok: true });
  }

  /* ============ 恰饭监控中心（创作者视角） ============
   总览 + 每条作品的数据。口径跟卡片上一致：浏览 / 赞 / 评论 / 收藏 / 转发。
   「平均每条浏览」按已过审的作品算 —— 待审的还没进入推荐，算进去只会把均值拉低。
   ========================================================================= */
  if (pathname === '/api/me/creator' && method === 'GET') {
    const all = db.posts.filter((p) => p.authorId === me.id);
    const sum = (f) => all.reduce((s2, p) => s2 + f(p), 0);
    const approved = all.filter((p) => p.status === 'approved');
    const summary = {
      posts: all.length,
      approved: approved.length,
      pending: all.filter((p) => p.status === 'pending').length,
      rejected: all.filter((p) => p.status === 'rejected').length,
      views: sum((p) => p.views || 0),
      likes: sum((p) => (p.likes || []).length),
      comments: sum((p) => (p.comments || []).length),
      favs: sum((p) => (p.favs || []).length),
      reposts: sum((p) => (p.reposts || []).length),
      featured: approved.filter((p) => p.featured).length
    };
    summary.avgViews = approved.length ? Math.round(summary.views / approved.length) : 0;

    /* 趋势线：把本人所有作品的 days 按天汇总成 30 个点。
       没有 days 的老帖子只有总量、没有日期，所以线是「从这次更新起」的，
       前端会注明一句，别让人以为数据丢了。 */
    const TREND_DAYS = 30;
    const days = [];
    for (let i = TREND_DAYS - 1; i >= 0; i--) {
      const k = dayKey(nowMs() - i * 86400000);
      days.push({ d: k, m: k.slice(5), v: 0, l: 0, c: 0, f: 0, r: 0 });
    }
    const byKey = new Map(days.map((x) => [x.d, x]));
    for (const p of all) {
      const ds = p.days || {};
      for (const k of Object.keys(ds)) {
        const t = byKey.get(k);
        if (!t) continue;
        const b = ds[k] || {};
        t.v += b.v || 0; t.l += b.l || 0; t.c += b.c || 0; t.f += b.f || 0; t.r += b.r || 0;
      }
    }
    const today = days[days.length - 1];
    const yday = days[days.length - 2] || { v: 0, l: 0, c: 0, f: 0, r: 0 };
    const last7 = days.slice(-7).reduce((s2, x) => s2 + x.v, 0);
    const prev7 = days.slice(-14, -7).reduce((s2, x) => s2 + x.v, 0);
    const sort = query.searchParams.get('sort') || 'views';
    const list = all.map((p) => serializePost(p, me)).sort((a, b) =>
      sort === 'new' ? b.createdAt - a.createdAt
        : sort === 'likes' ? (b.likeCount - a.likeCount) || (b.createdAt - a.createdAt)
          : (b.views - a.views) || (b.createdAt - a.createdAt));
    const trend = { days, today, yesterday: yday, last7, prev7, since: days[0].d };
    // lite：20 秒一轮的实时刷新只要这两个，别每次都把整张作品列表重新传一遍
    if (query.searchParams.get('lite') === '1') return json(res, 200, { summary, trend });
    return json(res, 200, { summary, posts: list, total: list.length, trend });
  }

  /* ============ 活动中心 ============ */

  if (pathname === '/api/activities' && method === 'GET') {
    const onlyOpen = query.searchParams.get('filter') === 'open';
    const all = (db.activities || []).map((a) => serializeActivity(a, me));
    // 三档：还能报名的 → 报满 / 截止但还办得成的 → 已结束。
    // 同档里，未结束的按「最近要办」升序，已结束的按时间倒序（最近办完的先看到）
    const actRank = (a) => (a.status === "open" ? 0 : a.status === "ended" ? 2 : 1);
    const list = (onlyOpen ? all.filter((a) => a.status === "open") : all).sort((x, y) => {
      const xr = actRank(x), yr = actRank(y);
      if (xr !== yr) return xr - yr;
      return xr === 2 ? y.startAt - x.startAt : x.startAt - y.startAt;
    });
    return json(res, 200, {
      activities: list,
      total: list.length,
      openCount: all.filter((a) => a.status === "open").length
    });
  }

  if (pathname === '/api/activities' && method === 'POST') {
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以发布活动' });
    const b = await readBody(req);
    const v = parseActivityBody(b);
    if (v.error) return json(res, 400, { error: v.error });
    // 拦住「开始时间在过去」的活动：一发布就变成「已结束」，谁都报不了名，纯纯的坑
    if (v.data.startAt <= nowMs()) return json(res, 400, { error: '活动开始时间要选一个还没到的时间，不然一发布就过期了，别人报不了名' });
    db.activities = db.activities || [];
    const a = Object.assign({
      id: db.seq++, createdBy: me.id, createdAt: nowMs(), signups: [], closed: false
    }, v.data);
    db.activities.push(a);
    saveDB();
    // 活动面向全站，不发一条通知没人会知道；发布者本人跳过（pushNote 也会挡自己）
    for (const u of db.users) {
      if (u.banned || u.id === me.id) continue;
      pushNote(u.id, 'activity', me.id, { activityId: a.id, text: a.title });
    }
    return json(res, 200, { activity: serializeActivity(a, me) });
  }

  const actMatch = /^\/api\/activities\/(\d+)$/.exec(pathname);
  if (actMatch && method === 'GET') {
    const a = (db.activities || []).find((x) => x.id === Number(actMatch[1]));
    if (!a) return json(res, 404, { error: '活动不存在或已被删除' });
    const signups = (a.signups || [])
      .map((uid) => db.users.find((u) => u.id === uid))
      .filter(Boolean)
      .map((u) => briefUser(u));
    return json(res, 200, { activity: serializeActivity(a, me), signups });
  }

  if (actMatch && method === 'PATCH') {
    const a = (db.activities || []).find((x) => x.id === Number(actMatch[1]));
    if (!a) return json(res, 404, { error: '活动不存在或已被删除' });
    if (a.createdBy !== me.id && me.role !== 'admin') {
      return json(res, 403, { error: '只有发布者或管理员可以修改活动' });
    }
    const b = await readBody(req);
    // 单独一个动作：只结束报名，不动别的字段（比「改完整个表单」轻）
    if (b.action === 'close') {
      a.closed = true;
      saveDB();
      return json(res, 200, { activity: serializeActivity(a, me) });
    }
    const v = parseActivityBody(b);
    if (v.error) return json(res, 400, { error: v.error });
    Object.assign(a, v.data);
    saveDB();
    return json(res, 200, { activity: serializeActivity(a, me) });
  }

  if (actMatch && method === 'DELETE') {
    const idx = (db.activities || []).findIndex((x) => x.id === Number(actMatch[1]));
    if (idx < 0) return json(res, 404, { error: '活动不存在或已被删除' });
    const a = db.activities[idx];
    if (a.createdBy !== me.id && me.role !== 'admin') {
      return json(res, 403, { error: '只有发布者或管理员可以删除活动' });
    }
    db.activities.splice(idx, 1);
    saveDB();
    return json(res, 200, { ok: true });
  }

  // 报名 / 取消报名：一个人对一条活动只占一个名额，重复点不会重复计数
  const joinMatch = /^\/api\/activities\/(\d+)\/join$/.exec(pathname);
  if (joinMatch && (method === "POST" || method === "DELETE")) {
    const a = (db.activities || []).find((x) => x.id === Number(joinMatch[1]));
    if (!a) return json(res, 404, { error: '活动不存在或已被删除' });
    a.signups = a.signups || [];
    const has = a.signups.includes(me.id);
    const st = activityState(a);
    if (method === "POST") {
      if (has) return json(res, 200, { joined: true, signupCount: a.signups.length });
      if (st !== "open" && st !== "started") {
        // 每种情况都说清楚为什么，别让人对着「报不了名」猜
        const why = {
          full: "名额已经满了，下次早点来",
          closed: "报名已经截止了",
          ended: "这个活动已经结束了"
        }[st] || "这个活动现在报不了名";
        return json(res, 400, { error: why });
      }
      a.signups.push(me.id);
      saveDB();
      pushNote(a.createdBy, 'activity_join', me.id, { activityId: a.id, text: a.title });
      return json(res, 200, { joined: true, signupCount: a.signups.length });
    }
    if (!has) return json(res, 200, { joined: false, signupCount: a.signups.length });
    if (st === 'ended') return json(res, 400, { error: '活动已经结束了，不用再取消报名' });
    a.signups = a.signups.filter((x) => x !== me.id);
    saveDB();
    return json(res, 200, { joined: false, signupCount: a.signups.length });
  }

  if (pathname === '/api/stats' && method === 'GET') {
    const approved = db.posts.filter((p) => p.status === 'approved').length;
    await Promise.resolve();
    return json(res, 200, {
      // 用户总数只给登录用户：匿名看到它等于白拿「循环上限」，是枚举的第一步（红队 P3）
      users: me ? db.users.length : undefined,
      posts: approved,
      approved: approved,
      pending: db.posts.filter((p) => p.status === 'pending').length,
      rejected: db.posts.filter((p) => p.status === 'rejected').length,
      openReports: me && rankOf(me) >= 1
        ? db.reports.filter((r) => r.status === 'open').length : 0,
      // 没处理的反馈数：只给管理员（审核员点了也进不去，别给个假入口）
      openFeedback: me && me.role === 'admin'
        ? db.feedback.filter((f) => f.status === 'open').length : 0,
      unreadNotes: me ? db.notifications.filter((n) => n.userId === me.id && !n.read).length : 0,
      unreadMessages: me ? unreadDmTotal(me) : 0
    });
  }

  /* ============ 图片上传 ============ */

  if (pathname === '/api/upload' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁' });
    if (!rateLimit('upload:' + me.id, 120, 60 * 60000)) {
      return json(res, 429, { error: '上传太频繁，请稍后再试' });
    }
    const b = await readBody(req);
    const m = /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.dataUrl || ''));
    if (!m) return json(res, 400, { error: '图片格式不支持' });
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length) return json(res, 400, { error: '这张图是空的' });
    if (buf.length > UPLOAD_MAX_ONE) return json(res, 400, { error: '单张图片不能超过 5MB' });
    // 声明的扩展名必须和真实文件头一致，否则一律不收
    if (sniffImage(buf) !== ext) {
      secLog('upload_fake', req, { uid: me.id, declared: ext, size: buf.length });
      return json(res, 400, { error: '这个文件不是有效的图片' });
    }
    scanUploads();
    const mine = upUserBytes.get(me.id) || 0;
    if (mine + buf.length > UPLOAD_MAX_USER) {
      return json(res, 507, { error: '你的图片空间满了（300MB），删掉一些旧内容再来' });
    }
    if (upTotalBytes + buf.length > UPLOAD_MAX_ALL) {
      secLog('upload_full', req, { uid: me.id, total: upTotalBytes });
      return json(res, 507, { error: '站点的图片空间暂时满了，请联系管理员' });
    }
    // 文件名带 uid 前缀：以后要按人统计/清理都有据可查
    const name = 'u' + me.id + '-' + rid(10) + '.' + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), buf, { mode: 0o644 });
    upTotalBytes += buf.length;
    upUserBytes.set(me.id, mine + buf.length);
    return json(res, 200, { url: '/uploads/' + name });
  }

  /* ============ 帖子列表 ============ */

  if (pathname === '/api/posts' && method === 'GET') {
    const scope = query.searchParams.get('scope') || 'feed';
    const userId = Number(query.searchParams.get('userId') || 0);
    const kw = clean(query.searchParams.get('q'), 40).toLowerCase();
    const offset = Math.max(0, Number(query.searchParams.get('offset') || 0));
    const limit = Math.min(Math.max(1, Number(query.searchParams.get('limit') || 20)), 50);

    let list = db.posts.slice();

    // 私密账号的作品先过一遍：非粉丝、未登录一律拿不到（审核台和自己除外）
    const umap = new Map(db.users.map((u) => [u.id, u]));
    list = list.filter((p) => canSeePost(me, p, umap));

    if (scope === 'feed') {
      // 公开信息流：所有人看到的内容一致（仅已通过）
      // 额外把"自己还在审核中"的内容一并返回，带 pending 标记，
      // 这样作者发完帖能立刻看到，不会以为没发出去。
      list = list.filter((p) => p.status === 'approved' ||
        (me && p.authorId === me.id && p.status === 'pending'));
    } else if (scope === 'following') {
      if (!me) return json(res, 401, { error: '请先登录' });
      const set = new Set(me.follows || []);
      list = list.filter((p) => p.status === 'approved' && set.has(p.authorId));
    } else if (scope === 'mine') {
      if (!me) return json(res, 401, { error: '请先登录' });
      list = list.filter((p) => p.authorId === me.id);
    } else if (scope === 'favs') {
      // 我的收藏：只有本人能看，自己还没过审的也能看到（带「待审核」标记）
      if (!me) return json(res, 401, { error: '登录后才能看收藏' });
      list = list.filter((p) => (p.favs || []).includes(me.id) &&
        (p.status === 'approved' || p.authorId === me.id));
    } else if (scope === 'pending') {
      if (!me) return json(res, 401, { error: '请先登录' });
      if (rankOf(me) < 1) return json(res, 403, { error: '只有审核员可以查看待审核内容' });
      list = list.filter((p) => p.status === 'pending');
    } else if (scope === 'all') {
      if (!me) return json(res, 401, { error: '请先登录' });
      if (rankOf(me) < 1) return json(res, 403, { error: '只有审核员可以查看全部内容' });
    } else if (scope === 'hot') {
      list = list.filter((p) => p.status === 'approved');
    } else if (scope === 'user') {
      list = list.filter((p) => p.authorId === userId);
      if (!me || (me.id !== userId && rankOf(me) < 1)) {
        list = list.filter((p) => p.status === 'approved');
      }
    }

    if (kw) {
      list = list.filter((p) => {
        const author = db.users.find((u) => u.id === p.authorId);
        return p.content.toLowerCase().includes(kw) ||
          (author && (author.nickname.toLowerCase().includes(kw) ||
            author.username.toLowerCase().includes(kw)));
      });
    }

    if (scope === 'pending') {
      list.sort((a, b) => a.createdAt - b.createdAt);
    } else if (scope === 'hot') {
      list.sort((a, b) => {
        const ha = (a.likes || []).length * 2 + (a.comments || []).length * 3;
        const hb = (b.likes || []).length * 2 + (b.comments || []).length * 3;
        return hb - ha;
      });
    } else {
      list.sort((a, b) => b.createdAt - a.createdAt);
    }

    const total = list.length;
    const page = list.slice(offset, offset + limit);
    return json(res, 200, {
      posts: page.map((p) => serializePost(p, me, { withReports: rankOf(me) >= 1 })),
      total: total,
      offset: offset,
      hasMore: offset + page.length < total
    });
  }

  /* ============ 单条帖子 ============ */

  const postMatch = /^\/api\/posts\/(\d+)$/.exec(pathname);
  if (postMatch && method === 'GET') {
    const p = db.posts.find((x) => x.id === Number(postMatch[1]));
    if (!p) return json(res, 404, { error: '帖子不存在' });
    const visible = p.status === 'approved' ||
      (me && (me.id === p.authorId || rankOf(me) >= 1));
    if (!visible) return json(res, 403, { error: '这条内容还没有通过审核' });
    if (!canSeePost(me, p)) {
      return json(res, 403, { error: '这是私密账号的内容，对方同意关注后才能看' });
    }
    return json(res, 200, { post: serializePost(p, me, { withReports: rankOf(me) >= 1 }) });
  }

  if (postMatch && method === 'DELETE') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const idx = db.posts.findIndex((x) => x.id === Number(postMatch[1]));
    if (idx < 0) return json(res, 404, { error: '帖子不存在' });
    const p = db.posts[idx];
    if (p.authorId !== me.id && rankOf(me) < 1) {
      return json(res, 403, { error: '只能删除自己的内容' });
    }
    db.posts.splice(idx, 1);
    db.notifications = db.notifications.filter((n) => n.postId !== p.id);
    db.reports = db.reports.filter((r) => !(r.targetType === 'post' && r.targetId === p.id));
    db.viewLog = (db.viewLog || []).filter((v) => v.postId !== p.id);
    saveDB();
    return json(res, 200, { ok: true });
  }

  /* 记录一次浏览：前端进详情页时调用。重复打开不报错，返回当前数字就行。
     限流单独给（每人每分钟 120 次）—— 挡脚本，不挡人翻着看。 */
  const viewMatch = /^\/api\/posts\/(\d+)\/view$/.exec(pathname);
  if (viewMatch && method === 'POST') {
    const p = db.posts.find((x) => x.id === Number(viewMatch[1]));
    if (!p) return json(res, 404, { error: '帖子不存在' });
    if (!postVisibleTo(p, me)) return json(res, 403, { error: '这条内容还没有通过审核' });
    if (!rateLimit('view:' + me.id, 120, 60 * 1000)) {
      return json(res, 429, { error: '看得太快了，歇一下再来' });
    }
    return json(res, 200, bumpView(p, me));
  }

  /* ============ 发布 ============ */

  /* ============ AI 小饭：发帖助手 ============ */

  if (pathname === '/api/ai/compose' && method === 'POST') {
    if (!me) return json(res, 401, { error: '登录后才能用 AI 润色' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁' });
    // 维护中就直说，不扣今天的次数
    if (aiGuard(res)) return;
    if (!rateLimit('ai:' + me.id, AI_DAILY_LIMIT, 24 * 60 * 60 * 1000)) {
      return json(res, 429, { error: '今天的 AI 次数用完啦，明天再来' });
    }
    const b = await readBody(req);
    // 草稿上限给足：润色要看着原文改，截断了就等于丢内容
    const text = clean(b.text, 2000);
    if (text.replace(/\s+/g, '').length < 6) {
      return json(res, 400, { error: '再多写两句吧——做了什么、什么味道。小饭只在你写的话上润色，不替你编内容' });
    }
    const seed = Math.max(0, Math.min(99, Number(b.seed) || 0));
    const ck = 'v2|' + text.toLowerCase() + '|' + seed;
    if (aiCache.has(ck)) return json(res, 200, aiCache.get(ck));

    // 先模型润色（含验货）。线上没有本地兜底：拿不到就明说，不拿模板糊弄
    let out = await aiComposeByModel(text, seed);
    if (!out && !aiLocalAllowed()) return aiDown(res);
    if (!out) out = aiPolishLocal(text);      // 仅开发测试（FQ_AI_ALLOW_LOCAL=1）
    if (!out) return json(res, 400, { error: '这段没太读懂，换个说法再试试' });
    if (aiCache.size >= AI_CACHE_MAX) aiCache.clear();
    aiCache.set(ck, out);
    return json(res, 200, out);
  }

  /* ============ AI 做饭模式：把一条帖子拆成可以照着做的步骤 ============ */

  if (pathname === '/api/ai/steps' && method === 'POST') {
    if (me && me.banned) return json(res, 403, { error: '账号已被封禁' });
    const b = await readBody(req);
    const postId = Number(b.postId) || 0;
    const post = postId ? db.posts.find((x) => x.id === postId) : null;
    if (postId && !post) return json(res, 404, { error: '帖子不存在' });
    if (post && post.status !== 'approved' && !(me && (me.id === post.authorId || rankOf(me) >= 1))) {
      return json(res, 403, { error: '这条内容还没有通过审核' });
    }
    const title = clean(b.title, 80);
    const text = post ? post.content : clean(b.text, 2000);
    if (!text || text.replace(/\s+/g, '').length < 8) {
      return json(res, 400, { error: '这条帖子没写做法，拆不出步骤' });
    }

    // 同一条帖子只拆一次：所有人都命中缓存，既不重复花钱，也不用等
    const ck = post ? 'p' + post.id : 'h' + hashStr(text);
    if (cookCache.has(ck)) return json(res, 200, Object.assign({ cached: true }, cookCache.get(ck)));

    // 维护中就先回话（已拆好的缓存上面已经返回过，能用的照用），不扣次数
    if (aiGuard(res)) return;

    const who = me ? 'u' + me.id : 'ip' + ip;
    if (!rateLimit('aisteps:' + who, me ? COOK_STEPS_LIMIT : 5, 24 * 60 * 60 * 1000)) {
      return json(res, 429, { error: '今天拆得够多啦，明天再来' });
    }

    const firstLine = (text.split('\n').map((s) => s.trim()).filter(Boolean)[0] || '').slice(0, 40);
    const user = '这条帖子的第一行（多半是菜名）：' + firstLine + '\n\n帖子正文：\n' + text.slice(0, 1400);
    /* 1000 而不是 700：六步的中文 JSON 大概 400-600 token，
       遇到啰嗦一点的帖子会贴着 700 的边，截断一次就白花一次钱。 */
    const r = await aiRaw(withPersona(COOK_SYSTEM, '', me, { structured: true }), user, { maxTokens: 1000, temperature: 0.5, model: aiStepsModel() });
    let out = null;
    if (r) {
      out = aiStepsShape(aiJson(r.raw));
      if (out) out.provider = r.provider;
    }
    if (!out && !aiLocalAllowed()) return aiDown(res);
    if (!out) out = aiStepsLocal(text, title);   // 仅开发测试（FQ_AI_ALLOW_LOCAL=1）

    if (cookCache.size >= COOK_CACHE_MAX) cookCache.clear();
    cookCache.set(ck, out);
    /* 拆一次 = 陪做第一次开场。只记次数，不记菜名 —— 菜名进库要另走隐私评估。 */
    if (me) {
      me.aiCook = { n: ((me.aiCook && me.aiCook.n) || 0) + 1, at: Date.now() };
      saveDB();
    }
    return json(res, 200, out);
  }

  /* ============ 厨房急诊：做到某一步卡住了，问一句 ============ */

  if (pathname === '/api/ai/help' && method === 'POST') {
    if (me && me.banned) return json(res, 403, { error: '账号已被封禁' });
    const b = await readBody(req);
    const q = clean(b.question, 200);
    if (q.replace(/\s+/g, '').length < 2) return json(res, 400, { error: '说说现在是什么情况' });

    if (aiGuard(res)) return;         // 维护中不扣次数

    const who = me ? 'u' + me.id : 'ip' + ip;
    if (!rateLimit('aihelp:' + who, me ? COOK_HELP_LIMIT : 5, 24 * 60 * 60 * 1000)) {
      return json(res, 429, { error: '问得有点急啦，先按现在的火候试一下' });
    }

    const postId = Number(b.postId) || 0;
    const post = postId ? db.posts.find((x) => x.id === postId) : null;
    if (post && post.status !== 'approved' && !(me && (me.id === post.authorId || rankOf(me) >= 1))) {
      return json(res, 403, { error: '这条内容还没有通过审核' });
    }
    const stepT = clean(b.step, 40);
    const stepD = clean(b.stepText, 200);
    const stepNo = Math.max(0, Math.min(20, Number(b.stepNo) || 0));

    const user = (post ? '正在做的菜（原帖）：\n' + post.content.slice(0, 800) + '\n\n' : '') +
      'TA 正做到第 ' + (stepNo || 1) + ' 步：' + stepT + (stepD ? '（' + stepD + '）' : '') +
      '\n\n厨友问：' + q;

    const r = await aiRaw(withPersona(COOK_HELP_SYSTEM, helpMood(q), me), user, { maxTokens: 420, temperature: 0.6 });
    let out = null;
    const obj = r ? aiJson(r.raw) : null;
    let ans = obj && typeof obj.answer === 'string' ? clean(obj.answer, 300) : '';
    // 模型有时不套 JSON，直接把答案说出来了；不是 JSON 残片就当答案收下
    if (!ans && r) {
      const plain = clean(String(r.raw || '').replace(/```json|```/g, '').replace(/^["“]|["”]$/g, ''), 300);
      if (plain && !/^\s*[{[]/.test(plain)) ans = plain;
    }
    if (ans) out = { answer: ans, provider: r.provider };
    if (!out && !aiLocalAllowed()) return aiDown(res);
    if (!out) out = aiHelpLocal(q, { step: stepT || stepD });   // 仅开发测试
    return json(res, 200, out);
  }

  /* ============ 拍给我看：拍一张锅里的照片，让它告诉你现在怎么样 ============ */

  /* 和 /api/ai/help 的区别：那边是「我描述，你诊断」，这边是「你自己看」。
     为什么要登录而 help 不用：这里每次都要把一张图编码进模型，是真的花钱，
     匿名 + 换 IP 就能绕过限额。登录后按用户计，成本可控。 */
  if (pathname === '/api/ai/look' && method === 'POST') {
    if (!me) return json(res, 401, { error: '登录后才能拍给我看' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁' });

    const b = await readBody(req);

    /* 图片校验放在最前面：格式不对就不该往下走，更不该花钱。
       aiImageDataUrl 会核对文件头，改扩展名/塞一段假 base64 都过不来。 */
    const img = aiImageDataUrl(b.image);
    if (!img) return json(res, 400, { error: '这张图没读出来，重拍一张试试' });

    if (aiGuard(res)) return;           // 维护中不扣次数

    /* 两道限额：每天 30 张（够用：一道菜问 5~8 次已经很多），
       外加每分钟 4 张 —— 防止有人按住快门连拍把额度一次烧完。 */
    if (!rateLimit('look:u' + me.id, LOOK_LIMIT, 24 * 60 * 60 * 1000)) {
      return json(res, 429, { error: '今天拍得够多啦，明天再来' });
    }
    if (!rateLimit('look:min' + me.id, 4, 60 * 1000)) {
      return json(res, 429, { error: '一张一张来，小饭在看呢' });
    }

    const q = clean(b.question, 120);
    const postId = Number(b.postId) || 0;
    const post = postId ? db.posts.find((x) => x.id === postId) : null;
    if (post && post.status !== 'approved' && !(me.id === post.authorId || rankOf(me) >= 1)) {
      return json(res, 403, { error: '这条内容还没有通过审核' });
    }
    const stepT = clean(b.step, 40);
    const stepD = clean(b.stepText, 200);
    const stepNo = Math.max(0, Math.min(20, Number(b.stepNo) || 0));

    const ctx = (post ? '正在做的菜（原帖节选）：\n' + post.content.slice(0, 600) + '\n\n' : '') +
      (stepT ? 'TA 现在做到第 ' + (stepNo || 1) + ' 步：' + stepT + (stepD ? '（' + stepD + '）' : '') + '\n\n' : '') +
      'TA 说：' + (q || '你看看现在这样行不行') + '\n\n' +
      '下面这张是 TA 刚拍的锅里的照片。';

    const r = await aiRawVision(withPersona(LOOK_SYSTEM, '', me), ctx, img, { maxTokens: 400, temperature: 0.3 });

    /* 模型不通有四种可能，对用户是四句不同的话：
       novision = workspace 没开通这支看图模型（最常见，必须说清楚去哪儿开） */
    if (!r) {
      if (aiLastReason === 'novision') {
        return json(res, 503, {
          error: '看图的功能还没开通，先按现在的火候来',
          code: 'AI_NO_VISION',
          hint: '去百炼控制台开通 ' + aiVisionModel() + '（或 ' + AI_VISION_ALSO + '），再把模型名填进 ai.config.json 的 visionModel'
        });
      }
      return aiDown(res);
    }

    const obj = aiJson(r.raw);
    let see = obj && typeof obj.see === 'string' ? clean(obj.see, 80) : '';
    let ans = obj && typeof obj.answer === 'string' ? clean(obj.answer, 400) : '';
    // 模型偶尔不套 JSON，直接把话说出来；不是 JSON 残片就当答案收下
    if (!ans && r) {
      const plain = clean(String(r.raw || '').replace(/```json|```/g, '').replace(/^["“]|["”]$/g, ''), 400);
      if (plain && !/^\s*[{[]/.test(plain)) ans = plain;
    }
    if (!ans) return aiDown(res);
    return json(res, 200, { see, answer: ans, provider: r.provider });
  }

  if (pathname === '/api/posts' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录再发布' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁，无法发布' });
    if (!rateLimit('post:' + me.id, 30, 60 * 60000)) {
      return json(res, 429, { error: '发得太快了，休息一下再来' });
    }
    const b = await readBody(req);
    const content = clean(b.content, 2000);
    const images = Array.isArray(b.images)
      ? b.images.slice(0, 9).filter((s) => typeof s === 'string' && /^\/uploads\/[a-zA-Z0-9._-]+$/.test(s))
      : [];

    if (!content && !images.length) return json(res, 400, { error: '写点什么再发吧' });
    if (content.length > 2000) return json(res, 400, { error: '正文最多 2000 字' });
    const vis = readVis(b, me);

    const post = {
      id: db.seq++,
      authorId: me.id,
      content,
      images,
      // 用过「AI 帮我写」就带一个标记，卡片上显示「AI 辅助」，不藏着
      aiAssisted: b.aiAssisted === true,
      // 可见范围（2.48）：发布时就定下来，之后还能在详情页改
      visibility: vis.vis,
      visUsers: vis.ids,
      status: rankOf(me) >= 1 ? 'approved' : 'pending',  // 审核员发布免审
      rejectReason: '',
      createdAt: nowMs(),
      likes: [], comments: [], reposts: [],
      featured: false, featuredAt: 0, featuredBy: 0
    };
    db.posts.push(post);

    if (post.status === 'pending') {
      for (const u of db.users) {
        if (rankOf(u) >= 1 && u.id !== me.id) pushNote(u.id, 'moderation', me.id, { text: '有新的待审核内容', postId: post.id });
      }
    }
    notifyMentions(content, me, post.id, '在一条内容里');
    saveDB();
    return json(res, 200, { post: serializePost(post, me) });
  }

  /* 改可见范围：只有作者能改。审核员能「看」但不能替别人公开/隐藏 ——
     这是作者对自己作品的决定权，不是管理权限。 */
  const visMatch = /^\/api\/posts\/(\d+)\/visibility$/.exec(pathname);
  if (visMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const post = db.posts.find((x) => x.id === Number(visMatch[1]));
    if (!post) return json(res, 404, { error: '帖子不存在' });
    if (post.authorId !== me.id) return json(res, 403, { error: '只能改自己发的作品' });
    const b = await readBody(req);
    const v = readVis(b, me);
    post.visibility = v.vis;
    post.visUsers = v.ids;
    saveDB();
    return json(res, 200, { post: serializePost(post, me) });
  }

  /* ============ 点赞 / 评论 / 转发 / 举报 ============ */

  const actionMatch = /^\/api\/posts\/(\d+)\/(like|fav|comments|repost|report|feature)$/.exec(pathname);
  if (actionMatch) {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁' });
    const post = db.posts.find((x) => x.id === Number(actionMatch[1]));
    if (!post) return json(res, 404, { error: '帖子不存在' });
    if (post.status !== 'approved' && post.authorId !== me.id && rankOf(me) < 1) {
      return json(res, 403, { error: '这条内容还没有通过审核' });
    }
    const action = actionMatch[2];

    if (action === 'like' && method === 'POST') {
      post.likes = post.likes || [];
      const i = post.likes.indexOf(me.id);
      if (i >= 0) { post.likes.splice(i, 1); bumpDay(post, 'l', -1); }
      else {
        post.likes.push(me.id);
        bumpDay(post, 'l', 1);
        pushNote(post.authorId, 'like', me.id, { postId: post.id });
      }
      saveDB();
      return json(res, 200, { post: serializePost(post, me) });
    }

    /* 收藏：纯个人行为，不进通知、不打扰作者。
       用 post.favs 记「谁收了它」，而不是在 user 上挂一长串 id —— 删号时只要
       把这个人从各帖的 favs 里摘掉，不会留下一堆指向已删用户的引用。 */
    if (action === 'fav' && method === 'POST') {
      post.favs = post.favs || [];
      const i = post.favs.indexOf(me.id);
      if (i >= 0) { post.favs.splice(i, 1); bumpDay(post, 'f', -1); }
      else { post.favs.push(me.id); bumpDay(post, 'f', 1); }
      saveDB();
      return json(res, 200, { post: serializePost(post, me) });
    }

    if (action === 'repost' && method === 'POST') {
      post.reposts = post.reposts || [];
      const i = post.reposts.indexOf(me.id);
      if (i >= 0) { post.reposts.splice(i, 1); bumpDay(post, 'r', -1); }
      else { post.reposts.push(me.id); bumpDay(post, 'r', 1); }
      saveDB();
      return json(res, 200, { post: serializePost(post, me) });
    }

    // 「评优」：审核员/管理员把**别人的**佳作挂进右栏「优秀饭帖」
    if (action === 'feature' && method === 'POST') {
      if (rankOf(me) < 1) return json(res, 403, { error: '只有审核员和管理员能评优' });
      if (post.authorId === me.id) return json(res, 403, { error: '不能给自己的作品评优，去挑别人的好菜吧' });
      if (post.status !== 'approved') return json(res, 400, { error: '这条作品还没通过审核，先通过再评优' });
      // 带风险提示的菜不进「优秀饭帖」：这是对外的承诺（官网 #rules 写着），必须硬拦
      if (!post.featured && post.riskNote) {
        return json(res, 400, { error: '这条标了安全风险，不参与评优' });
      }
      post.featured = !post.featured;
      post.featuredAt = post.featured ? nowMs() : 0;
      post.featuredBy = post.featured ? me.id : 0;
      if (post.featured) pushNote(post.authorId, 'feature', me.id, { postId: post.id });
      saveDB();
      return json(res, 200, { post: serializePost(post, me) });
    }

    if (action === 'comments' && method === 'POST') {
      const b = await readBody(req);
      const content = clean(b.content, 500);
      if (!content) return json(res, 400, { error: '评论不能为空' });
      post.comments = post.comments || [];
      // 楼中楼只挂一层：回一条楼中楼，仍然算在那个顶层楼层下面（B 站也是这样）
      let parentId = Number(b.parentId) || 0;
      let parent = parentId ? post.comments.find((x) => x.id === parentId) : null;
      if (parentId && !parent) return json(res, 404, { error: '要回复的评论已经不在了' });
      if (parent && parent.parentId) parentId = parent.parentId;
      if (parent) parent = post.comments.find((x) => x.id === parentId) || parent;
      const c = { id: db.seq++, userId: me.id, content, createdAt: nowMs(), parentId, likes: [] };
      post.comments.push(c);
      bumpDay(post, 'c', 1);
      // 回复楼中楼时通知被回复的那个人；顶层评论才通知楼主（别让楼主被每一条楼中楼轰炸）
      const toUser = parent && parent.userId ? parent.userId : post.authorId;
      if (toUser !== me.id) pushNote(toUser, 'comment', me.id, { postId: post.id, text: content.slice(0, 40) });
      notifyMentions(content, me, post.id, '在一条评论里');
      saveDB();
      return json(res, 200, { post: serializePost(post, me) });
    }

    if (action === 'report' && method === 'POST') {
      if (!rateLimit('report:' + me.id, 30, 60 * 60000)) {
        return json(res, 429, { error: '举报太频繁，请稍后再试' });
      }
      const b = await readBody(req);
      const reason = clean(b.reason, 40) || '其他';
      const detail = clean(b.detail, 200);
      if (db.reports.some((r) => r.reporterId === me.id && r.targetType === 'post' &&
        r.targetId === post.id && r.status === 'open')) {
        return json(res, 409, { error: '你已经举报过这条内容了' });
      }
      db.reports.push({
        id: db.seq++,
        targetType: 'post',
        targetId: post.id,
        postId: post.id,
        reporterId: me.id,
        reason, detail,
        status: 'open',
        createdAt: nowMs(),
        handledBy: 0, handledAt: 0
      });
      for (const u of db.users) {
        if (rankOf(u) >= 1 && u.id !== me.id) pushNote(u.id, 'moderation', me.id, { text: '有一条新的举报待处理', postId: post.id });
      }
      saveDB();
      return json(res, 200, { ok: true });
    }
  }

  /* ============ 给评论点赞（B 站那种：每层楼右下角一个手形数字） ============ */

  const cmtLikeMatch = /^\/api\/posts\/(\d+)\/comments\/(\d+)\/like$/.exec(pathname);
  if (cmtLikeMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁' });
    const post = db.posts.find((x) => x.id === Number(cmtLikeMatch[1]));
    if (!post) return json(res, 404, { error: '帖子不存在' });
    const c = (post.comments || []).find((x) => x.id === Number(cmtLikeMatch[2]));
    if (!c) return json(res, 404, { error: '评论不存在' });
    c.likes = Array.isArray(c.likes) ? c.likes : [];
    const ci = c.likes.indexOf(me.id);
    if (ci >= 0) c.likes.splice(ci, 1); else c.likes.push(me.id);
    saveDB();
    return json(res, 200, { post: serializePost(post, me) });
  }

  /* ============ 删除评论 ============ */

  const cmtMatch = /^\/api\/posts\/(\d+)\/comments\/(\d+)$/.exec(pathname);
  if (cmtMatch && method === 'DELETE') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const post = db.posts.find((x) => x.id === Number(cmtMatch[1]));
    if (!post) return json(res, 404, { error: '帖子不存在' });
    const idx = (post.comments || []).findIndex((c) => c.id === Number(cmtMatch[2]));
    if (idx < 0) return json(res, 404, { error: '评论不存在' });
    const c = post.comments[idx];
    if (c.userId !== me.id && post.authorId !== me.id && rankOf(me) < 1) {
      return json(res, 403, { error: '只能删除自己的评论' });
    }
    post.comments.splice(idx, 1);
    // 删顶层楼层要连楼中楼一起删；不然回复会变成 parentId 指向不存在的孤儿，前端直接看不见
    if (!c.parentId) post.comments = post.comments.filter((x) => x.parentId !== c.id);
    saveDB();
    return json(res, 200, { post: serializePost(post, me) });
  }

  /* ============ 审核 ============ */

  if (pathname === '/api/review' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (rankOf(me) < 1) return json(res, 403, { error: '只有审核员可以执行审核' });
    const b = await readBody(req);
    const post = db.posts.find((x) => x.id === Number(b.postId));
    if (!post) return json(res, 404, { error: '帖子不存在' });
    const action = b.action;

    if (action === 'approve') {
      post.status = 'approved';
      post.rejectReason = '';
      // 风险提示：审核员放行但有风险的做法（生腌、半熟、野蘑菇…）可以带一句提醒，
      // 传空字符串就是取消标记；不传这个字段则保留原样（避免别处调用误清）
      if (b.risk !== undefined) {
        post.riskNote = clean(b.risk, 100);
        // 先评优、后标风险的情况：官网写着「带安全风险的不参与评优」，
        // 那评优就不能在这儿留着，否则右栏会出现一条挂着黄条的「优秀饭帖」
        if (post.riskNote && post.featured) {
          post.featured = false;
          post.featuredAt = 0;
          post.featuredBy = 0;
        }
      }
      pushNote(post.authorId, 'approve', me.id, { postId: post.id });
    } else if (action === 'reject') {
      post.status = 'rejected';
      post.rejectReason = clean(b.reason, 80) || '内容不符合社区规范';
      // 被下架就不该还挂在「优秀饭帖」里
      post.featured = false;
      post.featuredAt = 0;
      post.featuredBy = 0;
      pushNote(post.authorId, 'reject', me.id, { postId: post.id, text: post.rejectReason });
    } else {
      return json(res, 400, { error: '未知的审核操作' });
    }
    post.reviewedBy = me.id;
    post.reviewedAt = nowMs();
    saveDB();
    secLog('review', req, { by: me.id, postId: post.id, action, status: post.status });
    return json(res, 200, { post: serializePost(post, me) });
  }

  /* ============ 举报管理（审核员） ============ */

  if (pathname === '/api/reports' && method === 'GET') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (rankOf(me) < 1) return json(res, 403, { error: '只有审核员可以查看举报' });
    const status = query.searchParams.get('status') || 'open';
    const list = db.reports
      .filter((r) => status === 'all' || r.status === status)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100)
      .map((r) => {
        const post = db.posts.find((p) => p.id === r.postId);
        return {
          id: r.id,
          reason: r.reason,
          detail: r.detail,
          status: r.status,
          createdAt: r.createdAt,
          reporter: briefUser(db.users.find((u) => u.id === r.reporterId)),
          post: post ? serializePost(post, me, { withReports: true }) : null
        };
      });
    return json(res, 200, { reports: list });
  }

  const reportMatch = /^\/api\/reports\/(\d+)$/.exec(pathname);
  if (reportMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (rankOf(me) < 1) return json(res, 403, { error: '只有审核员可以处理举报' });
    const r = db.reports.find((x) => x.id === Number(reportMatch[1]));
    if (!r) return json(res, 404, { error: '举报不存在' });
    const b = await readBody(req);
    const action = b.action;

    if (action === 'dismiss') {
      r.status = 'dismissed';
    } else if (action === 'remove') {
      const idx = db.posts.findIndex((p) => p.id === r.postId);
      if (idx >= 0) db.posts.splice(idx, 1);
      r.status = 'resolved';
      for (const other of db.reports) {
        if (other.id !== r.id && other.postId === r.postId && other.status === 'open') other.status = 'resolved';
      }
      pushNote(r.reporterId, 'report', me.id, { text: '感谢举报，相关内容已下架' });
    } else if (action === 'ban') {
      const post = db.posts.find((p) => p.id === r.postId);
      if (post) {
        const u = db.users.find((x) => x.id === post.authorId);
        if (u && rankOf(u) < rankOf(me)) u.banned = true;
        const idx = db.posts.findIndex((p) => p.id === r.postId);
        if (idx >= 0) db.posts.splice(idx, 1);
      }
      r.status = 'resolved';
      for (const other of db.reports) {
        if (other.id !== r.id && other.postId === r.postId && other.status === 'open') other.status = 'resolved';
      }
      pushNote(r.reporterId, 'report', me.id, { text: '感谢举报，违规内容已下架、账号已处理' });
    } else {
      return json(res, 400, { error: '未知的举报处理操作' });
    }
    r.handledBy = me.id;
    r.handledAt = nowMs();
    saveDB();
    return json(res, 200, { ok: true });
  }

  /* ============ 审核员申请管理（管理员） ============ */

  if (pathname === '/api/applications' && method === 'GET') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以查看申请' });
    const list = db.applications
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100)
      .map((a) => ({
        id: a.id,
        reason: a.reason,
        status: a.status,
        createdAt: a.createdAt,
        user: briefUser(db.users.find((u) => u.id === a.userId))
      }));
    return json(res, 200, { applications: list });
  }

  const appMatch = /^\/api\/applications\/(\d+)$/.exec(pathname);
  if (appMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以审批申请' });
    const a = db.applications.find((x) => x.id === Number(appMatch[1]));
    if (!a) return json(res, 404, { error: '申请不存在' });
    const b = await readBody(req);
    const u = db.users.find((x) => x.id === a.userId);
    if (b.action === 'approve') {
      a.status = 'approved';
      if (u) u.role = 'reviewer';
      pushNote(a.userId, 'applyResult', me.id, { text: '恭喜，你已成为审核员，可以进入审核中心了' });
    } else if (b.action === 'reject') {
      a.status = 'rejected';
      pushNote(a.userId, 'applyResult', me.id, { text: '很遗憾，这次审核员申请没有通过' });
    } else {
      return json(res, 400, { error: '未知的审批操作' });
    }
    a.handledBy = me.id;
    a.handledAt = nowMs();
    saveDB();
    return json(res, 200, { ok: true });
  }

  /* ============ 问题反馈（2.48） ============
     普通厨友提，管理员在「审核中心 → 反馈」里处理。
     为什么不用私信：私信是人和人聊，反馈是工单，要能标记「处理完了」，
     否则管理员过两天就分不清哪条回过、哪条还没看。 */
  const FB_TYPES = ['bug', 'idea', 'content', 'account', 'other'];
  const FB_TYPE_TEXT = { bug: '用不了/报错', idea: '功能建议', content: '内容问题', account: '账号问题', other: '其他' };

  if (pathname === '/api/feedback' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录再反馈' });
    if (!rateLimit('fb:' + me.id, 5, 60 * 60000)) {
      return json(res, 429, { error: '反馈提交得太频繁了，一小时后再试' });
    }
    const b = await readBody(req);
    const type = FB_TYPES.includes(b.type) ? b.type : 'other';
    const text = clean(b.text, 1000);
    if (text.length < 5) return json(res, 400, { error: '再多写两句，我们才好定位问题' });
    /* 截图是白送的证据：报「按钮点了没反应」时，一张图胜过三十个字。
       只收站内上传过的路径（/api/upload 返回的那种），并且限 3 张 ——
       反馈是工单不是相册，多了管理员也看不完，还白占空间。 */
    const images = Array.isArray(b.images)
      ? b.images.slice(0, 3).filter((s) => typeof s === 'string' && /^\/uploads\/[a-zA-Z0-9._-]+$/.test(s))
      : [];
    const item = {
      id: db.seq++,
      userId: me.id,
      type: type,
      text: text,
      // 从哪一页提的：修 bug 时这一行比正文还值钱（「做饭模式点第 3 步白屏」）
      page: clean(b.page, 120),
      images: images,
      status: 'open',
      createdAt: nowMs(),
      handledBy: 0, handledAt: 0, reply: ''
    };
    db.feedback.unshift(item);
    if (db.feedback.length > 500) db.feedback.length = 500;
    for (const a of db.users) {
      if (a.role === 'admin' && !a.banned && a.id !== me.id) {
        pushNote(a.id, 'feedback', me.id, { text: FB_TYPE_TEXT[type] + '：' + text.slice(0, 40) });
      }
    }
    saveDB();
    return json(res, 200, { ok: true, id: item.id });
  }

  if (pathname === '/api/admin/feedback' && method === 'GET') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以查看反馈' });
    const st = query.searchParams.get('status') || 'open';
    let list = db.feedback.slice();
    if (st !== 'all') list = list.filter((x) => x.status === st);
    return json(res, 200, {
      items: list.slice(0, 200).map((x) => ({
        id: x.id, type: x.type, typeText: FB_TYPE_TEXT[x.type] || '其他',
        text: x.text, page: x.page || '', images: x.images || [], status: x.status,
        createdAt: x.createdAt, handledAt: x.handledAt || 0, reply: x.reply || '',
        user: briefUser(db.users.find((u) => u.id === x.userId)),
        by: x.handledBy ? briefUser(db.users.find((u) => u.id === x.handledBy)) : null
      })),
      openCount: db.feedback.filter((x) => x.status === 'open').length
    });
  }

  const fbMatch = /^\/api\/admin\/feedback\/(\d+)$/.exec(pathname);
  if (fbMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以处理反馈' });
    const it = db.feedback.find((x) => x.id === Number(fbMatch[1]));
    if (!it) return json(res, 404, { error: '这条反馈不存在' });
    const b = await readBody(req);
    const done = b.status !== 'open';
    it.status = done ? 'done' : 'open';
    it.reply = clean(b.reply, 300);
    it.handledBy = done ? me.id : 0;
    it.handledAt = done ? nowMs() : 0;
    if (done && it.userId) {
      // 回给提反馈的人：正文就是管理员写的那句，通知里直接看得到，不用再点进去
      pushNote(it.userId, 'feedbackReply', me.id, { text: it.reply || '你反馈的问题已经处理了' });
    }
    saveDB();
    return json(res, 200, { ok: true });
  }

  /* ============ 称号（2.48）：只能管理员颁发 ============
     跟「优秀饭帖」不一样：评优是给内容，称号是给人的（「10 月优质创作者」）。
     一条称号 = 一个名字 + 一句说明 + 谁发的 + 什么时候发的，
     这样半年后作者自己也知道这称号怎么来的，管理员也能解释清楚。 */
  if (pathname === '/api/admin/titles' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以颁发称号' });
    const b = await readBody(req);
    const u = db.users.find((x) => x.id === Number(b.userId));
    if (!u) return json(res, 404, { error: '用户不存在' });
    const name = clean(b.name, 14).replace(/[\r\n]/g, ' ').trim();
    if (name.length < 2) return json(res, 400, { error: '称号至少 2 个字' });
    const mine = db.titles.filter((t) => t.userId === u.id);
    if (mine.length >= 8) return json(res, 400, { error: '一个人最多挂 8 个称号，先撤掉旧的' });
    if (mine.some((t) => t.name === name)) return json(res, 400, { error: '这个称号已经发过了' });
    const t = {
      id: db.seq++, userId: u.id, name: name,
      note: clean(b.note, 80), by: me.id, at: nowMs()
    };
    db.titles.push(t);
    pushNote(u.id, 'title', me.id, { text: '「' + name + '」' });
    saveDB();
    return json(res, 200, { ok: true, title: t, titles: titlesOf(u.id) });
  }

  const titleMatch = /^\/api\/admin\/titles\/(\d+)$/.exec(pathname);
  if (titleMatch && method === 'DELETE') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以撤销称号' });
    const id = Number(titleMatch[1]);
    const i = db.titles.findIndex((t) => t.id === id);
    if (i < 0) return json(res, 404, { error: '称号不存在' });
    const uid = db.titles[i].userId;
    db.titles.splice(i, 1);
    saveDB();
    return json(res, 200, { ok: true, titles: titlesOf(uid) });
  }

  /* ============ 用户管理（管理员） ============ */

  if (pathname === '/api/admin/users' && method === 'GET') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以查看用户列表' });
    const kw = clean(query.searchParams.get('q'), 40).toLowerCase();
    let list = db.users.slice();
    if (kw) {
      list = list.filter((u) => u.username.toLowerCase().includes(kw) || u.nickname.toLowerCase().includes(kw));
    }
    list.sort((a, b) => b.createdAt - a.createdAt);
    return json(res, 200, {
      users: list.slice(0, 200).map((u) => ({
        ...publicUser(u),
        banned: !!u.banned,
        titles: titlesOf(u.id),
        postCount: db.posts.filter((p) => p.authorId === u.id).length
      }))
    });
  }

  const banMatch = /^\/api\/admin\/users\/(\d+)\/(ban|unban|role|delete)$/.exec(pathname);
  if (banMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.role !== 'admin') return json(res, 403, { error: '只有管理员可以管理用户' });
    const u = db.users.find((x) => x.id === Number(banMatch[1]));
    if (!u) return json(res, 404, { error: '用户不存在' });
    const op = banMatch[2];
    if (op === 'ban') {
      if (u.id === me.id) return json(res, 400, { error: '不能封禁自己' });
      if (rankOf(u) >= rankOf(me)) return json(res, 403, { error: '不能封禁同级或更高权限的用户' });
      u.banned = true;
    } else if (op === 'unban') {
      u.banned = false;
    } else if (op === 'delete') {
      // 删除用户（连同其内容一起清理，不可恢复）
      if (u.id === me.id) return json(res, 400, { error: '不能删除自己的账号' });
      if (rankOf(u) >= rankOf(me)) return json(res, 403, { error: '不能删除同级或更高权限的用户' });
      const uid = u.id;
      const postIds = db.posts.filter((p) => p.authorId === uid).map((p) => p.id);
      db.posts = db.posts.filter((p) => p.authorId !== uid);
      // 其余帖子里的评论 / 点赞 / 转发 也一并摘掉
      for (const p of db.posts) {
        if (Array.isArray(p.comments)) p.comments = p.comments.filter((c) => c.userId !== uid);
        if (Array.isArray(p.likes)) p.likes = p.likes.filter((x) => x !== uid);
        if (Array.isArray(p.reposts)) p.reposts = p.reposts.filter((x) => x !== uid);
        if (Array.isArray(p.favs)) p.favs = p.favs.filter((x) => x !== uid);
      }
      db.reports = db.reports.filter((r) => r.reporterId !== uid && !postIds.includes(r.targetId));
      db.notifications = db.notifications.filter((n) =>
        n.userId !== uid && n.actorId !== uid && !postIds.includes(n.postId));
      db.applications = db.applications.filter((a) => a.userId !== uid);
      for (const x of db.users) {
        if (Array.isArray(x.follows)) x.follows = x.follows.filter((f) => f !== uid);
      }
      // 群聊：把 TA 从成员里摘掉；群主没了、或群里只剩 1 人 → 解散并清消息
      const goneGroups = [];
      db.groups = db.groups.filter((g) => {
        const wasOwner = g.ownerId === uid;
        g.memberIds = (g.memberIds || []).filter((id) => id !== uid);
        if (wasOwner || g.memberIds.length < 2) { goneGroups.push(g.id); return false; }
        return true;
      });
      db.messages = db.messages.filter((m) =>
        !(m.toGroupId && goneGroups.includes(m.toGroupId)) && m.fromId !== uid);
      for (const tk of Object.keys(db.sessions)) {
        if (db.sessions[tk] === uid) delete db.sessions[tk];
      }
      const di = db.users.findIndex((x) => x.id === uid);
      if (di >= 0) db.users.splice(di, 1);
      saveNow();
      return json(res, 200, { ok: true, removedPosts: postIds.length });
    } else if (op === 'role') {
      const b = await readBody(req);
      const role = String(b.role || '');
      if (!['user', 'reviewer', 'admin'].includes(role)) {
        return json(res, 400, { error: '角色只能是 user / reviewer / admin' });
      }
      if (u.id === me.id) return json(res, 400, { error: '不能修改自己的角色' });
      // 只能管权限不高于自己的账号（动不了比自己高的）
      if (rankOf(u) > rankOf(me)) return json(res, 403, { error: '不能修改权限比你高的用户' });
      // 提人上限：管理员可以把人提成管理员；审核员最多只能提到审核员
      if (ROLE_RANK[role] > rankOf(me)) {
        return json(res, 403, { error: '不能把人提升到比你更高的权限' });
      }
      // 安全网：不能把最后一个管理员降级（否则没人能再管用户了）
      const adminCount = db.users.filter((x) => x.role === 'admin').length;
      if (u.role === 'admin' && role !== 'admin' && adminCount <= 1) {
        return json(res, 400, { error: '至少要保留一名管理员' });
      }
      u.role = role;
    }
    saveDB();
    secLog('admin_user_' + op, req, { by: me.id, target: u.id, username: u.username });
    return json(res, 200, { user: publicUser(u) });
  }

  /* ============ 通知 ============ */

  if (pathname === '/api/notifications' && method === 'GET') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const list = db.notifications
      .filter((n) => n.userId === me.id)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50)
      .map((n) => ({
        id: n.id,
        type: n.type,
        text: n.text,
        postId: n.postId,
        activityId: n.activityId || 0,
        read: n.read,
        createdAt: n.createdAt,
        actor: n.actorId ? briefUser(db.users.find((u) => u.id === n.actorId)) : null
      }));
    return json(res, 200, {
      notifications: list,
      unread: db.notifications.filter((n) => n.userId === me.id && !n.read).length
    });
  }

  if (pathname === '/api/notifications/read' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const b = await readBody(req);
    if (b.id) {
      const n = db.notifications.find((x) => x.id === Number(b.id) && x.userId === me.id);
      if (n) n.read = true;
    } else {
      for (const n of db.notifications) if (n.userId === me.id) n.read = true;
    }
    saveDB();
    return json(res, 200, { ok: true });
  }

  /* ============ 热搜 / 标签 ============ */

  if (pathname === '/api/hot' && method === 'GET') {
    const umap = new Map(db.users.map((u) => [u.id, u]));
    // 私密账号的作品不进热搜、不上厨师榜、也不进右栏「优秀饭帖」
    const approved = db.posts.filter((p) => p.status === 'approved' && canSeePost(me, p, umap));
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);

    // 「今日热门」必须真的是今日。但新站常常一天没几条，空列表比不真实更糟，
    // 所以今日话题不足 3 个时自动放宽到近 7 天 / 全部，并把**真实窗口**返回给前端，
    // 让标题跟着变（今日 / 近 7 天 / 热门），杜绝"标题写今日、实际统计全部"。
    const distinctTags = (list) => {
      const set = new Set();
      for (const p of list) {
        for (const t of (String(p.content || '').match(/#([^#\s]{1,20})#/g) || [])) set.add(t.replace(/#/g, ''));
      }
      return set.size;
    };
    const ranges = [
      { key: 'today', since: midnight.getTime() },
      { key: 'week', since: nowMs() - 7 * 86400000 },
      { key: 'all', since: 0 },
    ];
    let range = ranges[ranges.length - 1];
    let pool = approved;
    for (const r of ranges) {
      const list = approved.filter((p) => (p.createdAt || 0) >= r.since);
      if (r.key === 'all' || distinctTags(list) >= 3) { range = r; pool = list; break; }
    }

    const tagMap = new Map();
    for (const p of pool) {
      const tags = p.content.match(/#([^#\s]{1,20})#/g) || [];
      for (const t of tags) {
        const key = t.replace(/#/g, '');
        if (!tagMap.has(key)) tagMap.set(key, { tag: key, count: 0, likes: 0 });
        const item = tagMap.get(key);
        item.count += 1;
        item.likes += (p.likes || []).length;
      }
    }
    // 排序必须有确定的次级规则：热度相同再比「赞数 → 篇数 → 标签名」。
    // 否则同分名次取决于 Map 的插入顺序（= 帖子在库里的先后），谁被 slice(0,10) 截掉全凭运气，
    // 用户会觉得"榜单莫名其妙、像随机生成的"。加了次级规则后，同样的数据永远得到同样的榜单。
    const tags = [...tagMap.values()]
      .map((x) => ({ ...x, heat: x.count * 10 + x.likes }))
      .sort((a, b) => (b.heat - a.heat)
        || (b.likes - a.likes)
        || (b.count - a.count)
        || a.tag.localeCompare(b.tag, 'zh'))
      .slice(0, 10);

    const chefMap = new Map();
    for (const p of pool) {
      if (!chefMap.has(p.authorId)) chefMap.set(p.authorId, { posts: 0, likes: 0 });
      const c = chefMap.get(p.authorId);
      c.posts += 1;
      c.likes += (p.likes || []).length;
    }
    const chefs = [...chefMap.entries()]
      .map(([id, v]) => ({ user: briefUser(db.users.find((u) => u.id === id)), ...v }))
      .sort((a, b) => b.likes - a.likes)
      .slice(0, 5);

    // 「优秀饭帖」：审核员/管理员人工评优的作品。不受热门时间窗口影响，
    // 最新评优的排前面，前端右栏直接拿来渲染。
    const featuredAll = db.posts
      .filter((p) => p.featured && p.status === 'approved' && canSeePost(me, p, umap))
      .sort((a, b) => (b.featuredAt || 0) - (a.featuredAt || 0));
    const featured = featuredAll.slice(0, 8).map((p) => ({
      id: p.id,
      excerpt: (p.content || '').replace(/\s+/g, ' ').trim().slice(0, 56),
      image: (p.images || [])[0] || '',
      author: briefUser(db.users.find((u) => u.id === p.authorId)),
      likes: (p.likes || []).length,
      featuredAt: p.featuredAt || 0
    }));

    return json(res, 200, {
      tags, chefs,
      featured,
      featuredTotal: featuredAll.length,
      range: range.key,
      updatedAt: nowMs()
    });
  }

  /* ============ 用户主页 / 关注 ============ */

  if (pathname === '/api/users/suggest' && method === 'GET') {
    const kw = clean(query.searchParams.get('q'), 30).toLowerCase();
    /* 空查询不再吐人。以前 q 为空时按角色排序返回前 8 个 —— 管理员排第一，
       等于免费送出一份「id 种子 + 谁是站长」，是红队报告里最好用的枚举入口。 */
    if (!kw) return json(res, 200, { users: [] });
    /* 匿名加一道独立限流：全局 240 次/分钟挡不住「一分钟换 38 个字母」的慢扫。
       这个接口本来就是给「@ 找人」和「转发给别人」用的，匿名几乎用不到。 */
    if (!rateLimit('sug:' + ip + (me ? ':u' : ':a'), me ? 120 : 20, 60 * 1000)) {
      res.setHeader('Retry-After', '20');
      return json(res, 429, { error: '搜索太频繁了，歇一下再来' });
    }
    // 匿名至少两个字：把「一个字符一次请求」的扫词成本抬上去
    if (!me && kw.length < 2) return json(res, 200, { users: [] });
    let list = db.users.filter((u) => !u.banned &&
      (u.username.toLowerCase().includes(kw) || u.nickname.toLowerCase().includes(kw)));
    list.sort((a, b) => rankOf(b) - rankOf(a));
    return json(res, 200, { users: list.slice(0, me ? 8 : 5).map(briefUser) });
  }

  const userMatch = /^\/api\/users\/(\d+)$/.exec(pathname);
  if (userMatch && method === 'GET') {
    const u = db.users.find((x) => x.id === Number(userMatch[1]));
    if (!u) return json(res, 404, { error: '用户不存在' });
    const isSelf = me && me.id === u.id;
    // 私密账号：非粉丝进来只看到「这是私密账号」，作品一条都不返回 ——
    // 不能只靠前端遮罩，那样接口照样能把内容拉走
    const privateLocked = !!u.private && !isSelf && !canSeeUserPosts(me, u);
    const list = privateLocked ? [] : db.posts.filter((p) => p.authorId === u.id &&
      (p.status === 'approved' || isSelf || (me && rankOf(me) >= 1)) &&
      // 帖子级可见范围（仅自己可见 / 名单）在这一层也要拦，主页列表是另一条入口
      canSeePost(me, p));
    list.sort((a, b) => b.createdAt - a.createdAt);
    const likes = db.posts
      .filter((p) => p.authorId === u.id && p.status === 'approved')
      .reduce((s, p) => s + (p.likes || []).length, 0);
    // 关注/粉丝列表项：比 briefUser 多带简介、作品数、以及「当前登录者是否已关注 TA」
    // 前端点开列表后要直接渲染头像+简介+关注按钮，靠这些字段就够了，不必再逐个请求
    const relUser = (x) => ({
      ...briefUser(x),
      bio: x.bio || '',
      postCount: db.posts.filter((p) => p.authorId === x.id && p.status === 'approved').length,
      followerCount: db.users.filter((y) => (y.follows || []).includes(x.id)).length,
      isFollowing: me ? (me.follows || []).includes(x.id) : false,
      isMe: me ? me.id === x.id : false
    });
    // 粉丝 / 关注名单都是私密的：只有本人能看到「谁关注了我」「我关注了谁」，
    // 别人只拿到数字（数字在 publicUser 里）。必须在这里就真的不返回数组 ——
    // 只靠前端藏按钮的话，接口照样能拉到，隐私就是假的。
    const followers = isSelf
      ? db.users.filter((x) => (x.follows || []).includes(u.id)).map(relUser).slice(0, 100)
      : null;
    const following = isSelf
      ? (u.follows || []).map((id) => db.users.find((x) => x.id === id))
          .filter(Boolean).map(relUser).slice(0, 100)
      : null;
    // 关注申请只有本人看得到（跟粉丝名单一样，不在前端藏、而是压根不返回）
    const followRequests = isSelf
      ? (u.followRequests || []).map((id) => db.users.find((x) => x.id === id))
          .filter(Boolean).map(relUser).slice(0, 100)
      : null;
    return json(res, 200, {
      user: publicUser(u),
      // 称号历史：主页只显示最新一条，点开可以看「什么时候、因为什么」拿到的
      titles: titlesOf(u.id),
      posts: list.slice(0, 30).map((p) => serializePost(p, me)),
      stats: {
        posts: db.posts.filter((p) => p.authorId === u.id && p.status === 'approved').length,
        likes
      },
      followers,
      following,
      followRequests,
      followPending: me ? (u.followRequests || []).includes(me.id) : false,
      privateLocked,
      isFollowing: me ? (me.follows || []).includes(u.id) : false,
      isSelf: !!isSelf
    });
  }

  const followMatch = /^\/api\/users\/(\d+)\/follow$/.exec(pathname);
  if (followMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁' });
    const u = db.users.find((x) => x.id === Number(followMatch[1]));
    if (!u) return json(res, 404, { error: '用户不存在' });
    if (u.id === me.id) return json(res, 400, { error: '不能关注自己' });
    me.follows = me.follows || [];
    const i = me.follows.indexOf(u.id);
    if (i >= 0) {
      me.follows.splice(i, 1);
      // 顺手把还挂着的申请撤掉：取关之后不该继续占着对方的申请队列
      u.followRequests = (u.followRequests || []).filter((x) => x !== me.id);
    } else if (u.private) {
      // 私密账号不直接关注，先提交申请，等对方同意；再点一次 = 撤回申请
      u.followRequests = u.followRequests || [];
      const qi = u.followRequests.indexOf(me.id);
      if (qi >= 0) {
        u.followRequests.splice(qi, 1);
        saveDB();
        return json(res, 200, {
          following: false,
          pending: false,
          followerCount: db.users.filter((x) => (x.follows || []).includes(u.id)).length
        });
      }
      u.followRequests.push(me.id);
      pushNote(u.id, 'follow_request', me.id);
      saveDB();
      return json(res, 200, {
        following: false,
        pending: true,
        followerCount: db.users.filter((x) => (x.follows || []).includes(u.id)).length
      });
    } else {
      me.follows.push(u.id);
      pushNote(u.id, 'follow', me.id);
    }
    saveDB();
    return json(res, 200, {
      following: me.follows.includes(u.id),
      pending: false,
      followerCount: db.users.filter((x) => (x.follows || []).includes(u.id)).length
    });
  }

  /* 关注申请：同意 / 拒绝。同意 = 把「我」写进对方的关注列表（本站粉丝就是这么存的），
     对方下次打开就会看到「已关注」，权限也随之打开。 */
  const frMatch = /^\/api\/me\/follow-requests\/(\d+)\/(approve|reject)$/.exec(pathname);
  if (frMatch && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const uid = Number(frMatch[1]);
    const action = frMatch[2];
    me.followRequests = (me.followRequests || []).filter((x) => x !== uid);
    const applicant = db.users.find((x) => x.id === uid);
    if (applicant) {
      if (action === 'approve') {
        applicant.follows = applicant.follows || [];
        if (!applicant.follows.includes(me.id)) applicant.follows.push(me.id);
        pushNote(applicant.id, 'follow_accept', me.id);
      } else {
        pushNote(applicant.id, 'follow_reject', me.id);
      }
    }
    saveDB();
    return json(res, 200, {
      ok: true,
      approved: action === 'approve',
      followCount: (me.followRequests || []).length
    });
  }

  /* ============ 私信 ============ */

  // 未读私信总数（顶栏 / 侧栏小红点用，放在 :userId 之前避免冲突）
  if (pathname === '/api/messages/unread' && method === 'GET') {
    if (!me) return json(res, 200, { unread: 0 });
    return json(res, 200, { unread: unreadDmTotal(me) });
  }

  // 会话列表：一对一私信 + 群聊，各取最后一条 + 未读条数，按时间倒序合并
  if (pathname === '/api/conversations' && method === 'GET') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const list = [];
    // —— 一对一 ——
    const map = new Map();
    for (const m of db.messages) {
      if (!m || m.toGroupId) continue;
      if (m.fromId !== me.id && m.toId !== me.id) continue;
      if (Array.isArray(m.deletedFor) && m.deletedFor.includes(me.id)) continue;
      const peerId = m.fromId === me.id ? m.toId : m.fromId;
      let c = map.get(peerId);
      if (!c) { c = { peerId: peerId, last: null, unread: 0 }; map.set(peerId, c); }
      if (!c.last || m.createdAt >= c.last.createdAt) c.last = m;
      if (m.toId === me.id && !m.read) c.unread += 1;
    }
    for (const c of map.values()) {
      const peer = db.users.find((u) => u.id === c.peerId);
      if (!peer) continue;
      list.push({
        kind: 'dm',
        peer: briefUser(peer),
        last: {
          content: c.last.recalled ? '' : c.last.content,
          recalled: !!c.last.recalled,
          createdAt: c.last.createdAt,
          mine: c.last.fromId === me.id,
          shared: !c.last.recalled && !!c.last.postId
        },
        unread: c.unread
      });
    }
    // —— 群聊 ——
    for (const g of db.groups) {
      if (!g.memberIds.includes(me.id)) continue;
      const msgs = db.messages
        .filter((m) => m.toGroupId === g.id && !(Array.isArray(m.deletedFor) && m.deletedFor.includes(me.id)))
        .sort((a, b) => a.createdAt - b.createdAt);
      const last = msgs[msgs.length - 1] || null;
      const unread = msgs.filter((m) => m.fromId !== me.id && !(m.readByIds || []).includes(me.id)).length;
      list.push({
        kind: 'group',
        group: groupOut(g, me),
        last: last ? {
          content: last.recalled ? '' : last.content,
          recalled: !!last.recalled,
          createdAt: last.createdAt,
          mine: last.fromId === me.id,
          shared: !last.recalled && !!last.postId,
          sender: last.fromId === me.id ? '' : ((db.users.find((u) => u.id === last.fromId) || {}).nickname || '')
        } : null,
        unread: unread
      });
    }
    list.sort((a, b) => ((b.last && b.last.createdAt) || 0) - ((a.last && a.last.createdAt) || 0));
    return json(res, 200, {
      conversations: list.slice(0, 120),
      unread: unreadDmTotal(me),
      canMessage: true
    });
  }

  // ---- 建群 ----
  if (pathname === '/api/groups' && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    if (me.banned) return json(res, 403, { error: '账号已被封禁，无法建群' });
    if (!rateLimit('mkgroup:' + me.id, 20, 60 * 60000)) {
      return json(res, 429, { error: '建群太频繁了，歇一会儿再来' });
    }
    const b = await readBody(req);
    const name = clean(b.name, 24);
    if (!name) return json(res, 400, { error: '群名称不能为空' });
    // 成员：去重、剔除自己（自己必然在群里）、必须真实存在
    const ids = [...new Set((Array.isArray(b.memberIds) ? b.memberIds : []).map(Number))]
      .filter((id) => id && id !== me.id && db.users.some((u) => u.id === id));
    if (!ids.length) return json(res, 400, { error: '至少拉一位厨友进群' });
    if (ids.length > 50) return json(res, 400, { error: '一个群最多 50 人' });
    const g = {
      id: db.seq++,
      name: name,
      avatar: clean(b.avatar, 200),
      ownerId: me.id,
      memberIds: [me.id, ...ids],
      createdAt: nowMs()
    };
    db.groups.push(g);
    saveDB();
    return json(res, 200, { group: groupOut(g, me) });
  }

  // ---- 群信息 / 加人退群 ----
  const gInfo = /^\/api\/groups\/(\d+)$/.exec(pathname);
  if (gInfo) {
    const g = db.groups.find((x) => x.id === Number(gInfo[1]));
    if (!g) return json(res, 404, { error: '群不存在' });
    if (!me || !g.memberIds.includes(me.id)) return json(res, 403, { error: '你不在这个群里' });
    if (method === 'GET') return json(res, 200, { group: groupOut(g, me) });
    if (method === 'POST') { // 拉人
      const b = await readBody(req);
      const ids = [...new Set((Array.isArray(b.memberIds) ? b.memberIds : []).map(Number))]
        .filter((id) => id && !g.memberIds.includes(id) && db.users.some((u) => u.id === id));
      if (!ids.length) return json(res, 400, { error: '没有可添加的新成员' });
      if (g.memberIds.length + ids.length > 51) return json(res, 400, { error: '一个群最多 50 人' });
      g.memberIds.push(...ids);
      saveDB();
      return json(res, 200, { group: groupOut(g, me) });
    }
    if (method === 'DELETE') { // 退群（群主退=解散）
      if (g.ownerId === me.id) {
        db.groups = db.groups.filter((x) => x.id !== g.id);
        // 群解散后清掉该群消息，避免残骸
        db.messages = db.messages.filter((m) => m.toGroupId !== g.id);
      } else {
        g.memberIds = g.memberIds.filter((id) => id !== me.id);
      }
      saveDB();
      return json(res, 200, { ok: true });
    }
  }

  // ---- 群消息：拉取 / 发送 ----
  const gMsg = /^\/api\/groups\/(\d+)\/messages$/.exec(pathname);
  if (gMsg) {
    if (!me) return json(res, 401, { error: '请先登录' });
    const g = db.groups.find((x) => x.id === Number(gMsg[1]));
    if (!g) return json(res, 404, { error: '群不存在' });
    if (!g.memberIds.includes(me.id)) return json(res, 403, { error: '你不在这个群里' });

    if (method === 'GET') {
      const after = Math.max(0, Number(query.searchParams.get('after') || 0));
      const lastN = Math.min(200, Math.max(0, Number(query.searchParams.get('last') || 0)));
      const all = db.messages
        .filter((m) => m.toGroupId === g.id)
        .sort((a, b) => a.createdAt - b.createdAt);
      // 进群即把「我未读」的群消息标记已读
      let changed = false;
      for (const m of all) {
        m.readByIds = m.readByIds || [];
        if (m.fromId !== me.id && !m.readByIds.includes(me.id)) { m.readByIds.push(me.id); changed = true; }
      }
      if (changed) saveDB();
      const list = after ? all.filter((m) => m.id > after) : (lastN ? all.slice(-lastN) : all.slice(-200));
      return json(res, 200, {
        group: groupOut(g, me),
        messages: list.map((x) => msgOut(x, me)).filter(Boolean)
      });
    }

    if (method === 'POST') {
      if (me.banned) return json(res, 403, { error: '账号已被封禁，无法发送消息' });
      if (!rateLimit('gm:' + me.id, 300, 60 * 60000)) {
        return json(res, 429, { error: '发得太快了，慢一点再来 😅' });
      }
      const b = await readBody(req);
      const content = clean(b.content, 1000);
      let postId = 0;
      if (b.postId) {
        const p = db.posts.find((x) => x.id === Number(b.postId));
        if (!p || (p.status !== 'approved' && p.authorId !== me.id)) {
          return json(res, 404, { error: '要转发的内容不存在或已不可见' });
        }
        postId = p.id;
      }
      if (!content && !postId) return json(res, 400, { error: '消息不能为空' });
      const quoteId = Number(b.quoteId) || 0;
      const m = {
        id: db.seq++, fromId: me.id, toId: 0, toGroupId: g.id,
        content, createdAt: nowMs(), read: false, readByIds: [me.id]
      };
      if (postId) m.postId = postId;
      if (quoteId) m.quoteId = quoteId;
      db.messages.push(m);
      if (db.messages.length > 20000) db.messages = db.messages.slice(-20000);
      saveDB();
      return json(res, 200, { message: msgOut(m, me) });
    }
  }

  const msgMatch = /^\/api\/messages\/(\d+)$/.exec(pathname);
  if (msgMatch) {
    if (!me) return json(res, 401, { error: '请先登录' });
    const peer = db.users.find((u) => u.id === Number(msgMatch[1]));
    if (!peer) return json(res, 404, { error: '用户不存在' });
    if (peer.id === me.id) return json(res, 400, { error: '不能给自己发私信' });

    // 聊天记录：默认最近 200 条；after= 只回增量；last=N 取最近 N 条（轮询核对撤回/删除用）
    if (method === 'GET') {
      const after = Math.max(0, Number(query.searchParams.get('after') || 0));
      const lastN = Math.min(200, Math.max(0, Number(query.searchParams.get('last') || 0)));
      const all = db.messages
        .filter((m) => !m.toGroupId &&
          ((m.fromId === me.id && m.toId === peer.id) || (m.fromId === peer.id && m.toId === me.id)))
        .sort((a, b) => a.createdAt - b.createdAt);
      // 打开会话即视为已读（轮询时同样会把新到消息标为已读——用户正看着呢）
      let changed = false;
      for (const m of all) {
        if (m.toId === me.id && !m.read) { m.read = true; changed = true; }
      }
      if (changed) saveDB();
      const list = after ? all.filter((m) => m.id > after) : (lastN ? all.slice(-lastN) : all.slice(-200));
      return json(res, 200, {
        peer: briefUser(peer),
        relation: relationTag(me, peer),
        messages: list.map((m) => msgOut(m, me)).filter(Boolean)
      });
    }

    if (method === 'POST') {
      if (me.banned) return json(res, 403, { error: '账号已被封禁，无法发送私信' });
      if (!rateLimit('dm:' + me.id, 200, 60 * 60000)) {
        return json(res, 429, { error: '发得太快了，慢一点再来 😅' });
      }
      const b = await readBody(req);
      const content = clean(b.content, 1000);
      // 转发：把一条帖子作为卡片发过来。只允许转发「已通过」的、或自己发的帖子，
      // 否则未过审/被下架的内容会借私信绕开审核被看到。
      let postId = 0;
      if (b.postId) {
        const p = db.posts.find((x) => x.id === Number(b.postId));
        if (!p || (p.status !== 'approved' && p.authorId !== me.id)) {
          return json(res, 404, { error: '要转发的内容不存在或已不可见' });
        }
        postId = p.id;
      }
      if (!content && !postId) return json(res, 400, { error: '消息不能为空' });
      const quoteId = Number(b.quoteId) || 0;
      const m = { id: db.seq++, fromId: me.id, toId: peer.id, content, createdAt: nowMs(), read: false };
      if (postId) m.postId = postId;
      if (quoteId) m.quoteId = quoteId;
      db.messages.push(m);
      // 只保留最近两万条，避免单聊跑太久把库撑爆
      if (db.messages.length > 20000) db.messages = db.messages.slice(-20000);
      saveDB();
      return json(res, 200, { message: msgOut(m, me) });
    }
  }

  // ---- 撤回（2 分钟内、仅本人） / 仅自己删除 ----
  const mAct = /^\/api\/messages\/(\d+)\/(recall|delete)$/.exec(pathname);
  if (mAct && method === 'POST') {
    if (!me) return json(res, 401, { error: '请先登录' });
    const m = db.messages.find((x) => x.id === Number(mAct[1]));
    if (!m) return json(res, 404, { error: '消息不存在' });
    // 群消息：必须还在群里；一对一：必须是自己发的 / 发给自己的
    const inGroup = m.toGroupId && (db.groups.find((g) => g.id === m.toGroupId) || {}).memberIds;
    if (m.toGroupId ? !(inGroup && inGroup.includes(me.id)) : (m.fromId !== me.id && m.toId !== me.id)) {
      return json(res, 403, { error: '你无权操作这条消息' });
    }
    if (mAct[2] === 'recall') {
      if (m.fromId !== me.id) return json(res, 403, { error: '只能撤回自己发的消息' });
      if (m.recalled) return json(res, 400, { error: '这条消息已经撤回了' });
      if (nowMs() - m.createdAt > 2 * 60 * 1000) {
        return json(res, 400, { error: '超过 2 分钟的消息不能撤回了' });
      }
      m.recalled = true;
      m.recalledAt = nowMs();
      saveDB();
      return json(res, 200, { ok: true, id: m.id });
    }
    // delete：只对自己隐藏
    m.deletedFor = m.deletedFor || [];
    if (!m.deletedFor.includes(me.id)) m.deletedFor.push(me.id);
    saveDB();
    return json(res, 200, { ok: true, id: m.id });
  }

  return json(res, 404, { error: '接口不存在' });
}

/** 一对一未读私信总数（不含群） */
function unreadDmTotal(me) {
  return db.messages.filter((m) => !m.toGroupId && m.toId === me.id && !m.read &&
    !(Array.isArray(m.deletedFor) && m.deletedFor.includes(me.id))).length;
}

/* ------------------------------------------------------------------ */
/* 静态文件                                                             */
/* ------------------------------------------------------------------ */

const IMMUTABLE = /\.(webp|png|jpe?g|gif|svg|ico|woff2?)$/i;

/* ------------------------------------------------------------------ */
/* 过载保护（应用层「抗 DDoS」）                                         */
/*                                                                     */
/* 这里要分清两件事，否则会给出虚假的安全感：                              */
/*   L3/L4 —— SYN 洪水、几十 Gbps 纯流量。任何应用代码都挡不住，           */
/*            只能靠平台/云厂商的清洗与带宽冗余。代码层面能做的是别被打崩。 */
/*   L7    —— 几千并发、慢速连接、扫描器、刷接口。这一层归这里管。          */
/*                                                                     */
/* 三道闸：                                                              */
/*   1) 在途并发上限（全站 + 单 IP）：超了立刻 503，不排队、不攒内存。       */
/*      限流管的是「一分钟多少次」，管不住「同时挂 5000 个请求」。          */
/*   2) 事件循环延迟监控：进程已经被 CPU 打满时，只保静态页和 /api/me，     */
/*      其余回 503。宁可少服务几个，也别让所有人一起卡死（雪崩）。          */
/*   3) 静态资源进内存 + ETag/304：被反复刷也不产生磁盘 I/O。              */
/* ------------------------------------------------------------------ */

const MAX_INFLIGHT_TOTAL = 200;   // 全站在途请求
const MAX_INFLIGHT_PER_IP = 28;   // 单 IP 在途请求（一个页面并发加载也就 10 来个）

let inflightTotal = 0;
const inflightIp = new Map();

/** 进门：占一个并发名额。返回「出门」函数；满了返回 null。 */
function enterDoor(req) {
  if (inflightTotal >= MAX_INFLIGHT_TOTAL) return null;
  const ip = clientIp(req);
  const n = inflightIp.get(ip) || 0;
  if (n >= MAX_INFLIGHT_PER_IP) return null;
  inflightTotal += 1;
  inflightIp.set(ip, n + 1);
  let open = true;
  return function leave() {
    if (!open) return;
    open = false;
    inflightTotal -= 1;
    const k = inflightIp.get(ip);
    if (k === undefined) return;
    if (k <= 1) inflightIp.delete(ip);   // 归零就删 key，Map 不会随 IP 数无限涨
    else inflightIp.set(ip, k - 1);
  };
}

/* 事件循环延迟 = 进程「喘不喘得过来」的唯一可信指标。
   正常 20~40ms（受 resolution 影响）；被打满时几百毫秒起。
   用 p95 而不是最大值：一次 GC 抖动不该触发全站降级。 */
const loopLag = monitorEventLoopDelay({ resolution: 20 });
loopLag.enable();

let lagP95 = 0;
let overloaded = false;

setInterval(() => {
  lagP95 = Math.round(loopLag.percentile(95) / 1e6);
  if (lagP95 > 400 || inflightTotal >= MAX_INFLIGHT_TOTAL) overloaded = true;
  else if (lagP95 < 150 && inflightTotal < MAX_INFLIGHT_TOTAL / 2) overloaded = false;
  loopLag.reset();
}, 2000).unref();

/** 503：带上 Retry-After 让正常客户端退避，而不是立刻重试雪上加霜 */
function tooBusy(res, waitSec) {
  res.setHeader('Retry-After', String(waitSec || 3));
  return json(res, 503, { error: '现在访问的人有点多，请稍等几秒再试' });
}

/** 静态资源里绝不该被访问到的东西：备份/源码/点文件/库文件。
   即便 public/ 下误放了这些文件，也直接 404，避免源码/数据泄露。 */
const STATIC_DENY = /(^|\/)(\.|_)|\.(json|js\.map|md|db|sqlite|bak|log|env|yml|yaml|ts|tsx|sh|py)$/i;

/* 扫站器/漏洞扫描器的典型路径。命中连 fs 都不碰，直接 404 ——
   否则一波「/wp-admin、/.git/config、/phpmyadmin...」探测就是成千上万次磁盘查询。 */
const SCAN_DENY = /(^|\/)(wp-admin|wp-includes|wp-content|wp-login|xmlrpc|phpmyadmin|pma|admin|setup|install|config|cgi-bin|vendor|node_modules|\.git|\.svn|\.aws|\.idea)(\/|\.|$)/i;
const SCAN_EXT = /\.(php\d?|phtml|asp|aspx|jsp|jspx|cgi|pl|rb|sql|ini|conf|cfg|htaccess|htpasswd|zip|tar|tgz|gz|rar|7z|swp|swo|old|orig|save|bak|tmp|xml|properties)$/i;

/* 小文件内存缓存：index.html / app.js / style.css / 几十张配图 —— 全站静态资源
   一共几百 KB，放内存换掉每次的 stat + open + read 三次系统调用。
   被刷时这些请求只剩一次 writeHead + write，磁盘完全不动。
   用户上传的 /uploads/ 不进缓存（数量无上限，会吃光内存）。 */
const SCACHE_TTL = 2500;
const SCACHE_PER_FILE = 320 * 1024;
const SCACHE_MAX = 80;
const scache = new Map();

function staticNotFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  return res.end('404 Not Found');
}

function ifNoneMatchHit(req, etag) {
  const inm = String(req.headers['if-none-match'] || '');
  if (!inm) return false;
  return inm.split(',').some((t) => t.trim() === etag || t.trim() === '*');
}

/* 文本资源 gzip：线上链路单次往返要好几秒，300KB 的 JS+CSS 不压就是白等。
   压缩结果跟着 scache 一起驻留内存，每个文件只压一次。
   图片（webp/png/jpg）本身已压缩，不再走这条路。 */
function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
}

function compressibleType(type) {
  return /^(text\/|application\/(javascript|json|manifest\+json|xml)|image\/svg\+xml)/i.test(String(type || ''));
}

/* 强缓存只给「带版本指纹的 JS/CSS」。
   注意不能把算好的 cc 存进 scache：同一个文件既可能被带 ?v= 请求，
   也可能被不带 ?v= 的请求命中，缓存条目是共享的，必须按当前请求现算。 */
function staticCacheControl(req, ent) {
  if (ent.strong && /[?&]v=[0-9a-f]{6,}/i.test(String(req.url || ''))) {
    return 'public, max-age=31536000, immutable';
  }
  return ent.cc;
}

function sendStaticCached(req, res, ent) {
  const cc = staticCacheControl(req, ent);
  const gz = ent.gzip && acceptsGzip(req) ? ent.gzip : null;
  const etag = gz ? ent.etag.replace(/"$/, '-gz"') : ent.etag;
  if (ifNoneMatchHit(req, etag)) {
    res.writeHead(304, securityHeaders(req, { ETag: etag, 'Cache-Control': cc, Vary: 'Accept-Encoding' }));
    return res.end();
  }
  if (gz) {
    res.writeHead(200, securityHeaders(req, {
      'Content-Type': ent.type,
      'Cache-Control': cc,
      'Content-Encoding': 'gzip',
      'Content-Length': gz.length,
      Vary: 'Accept-Encoding',
      ETag: etag
    }));
    return res.end(gz);
  }
  res.writeHead(200, securityHeaders(req, {
    'Content-Type': ent.type,
    'Cache-Control': cc,
    'Content-Length': ent.buf.length,
    Vary: 'Accept-Encoding',
    ETag: etag
  }));
  return res.end(ent.buf);
}

/* 静态版本号：拿 app.js / style.css 的 size+mtime 算一个短 hash。
   index.html 里的 __FQ_V__ 会被换成它，于是 JS/CSS 可以放心用一年强缓存，
   而我们改了文件之后版本号自然变、浏览器立刻拿新的。零构建。 */
let assetVerCache = { at: 0, v: '' };
async function assetVersion() {
  const now = Date.now();
  if (assetVerCache.v && now - assetVerCache.at < 5000) return assetVerCache.v;
  let sig = '';
  for (const f of ['app.js', 'fq-chef.js', 'style.css', 'boot-guard.js', 'ops.css', 'ops.js']) {
    try {
      const s = await fsp.stat(path.join(PUBLIC_DIR, f));
      sig += f + ':' + s.size + ':' + Math.floor(s.mtimeMs) + ';';
    } catch (e) { /* 文件不存在就跳过 */ }
  }
  const v = crypto.createHash('sha1').update(sig).digest('hex').slice(0, 10);
  assetVerCache = { at: now, v };
  return v;
}
let indexCache = { at: 0, v: '', buf: null };

async function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); }
  catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('400 Bad Request');
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  // 目录路径（如 /intro/）自动补 index.html，这样介绍页可以用干净的 /intro/ 访问
  else if (rel.endsWith('/')) rel += 'index.html';
  // 含空字节直接拒（老版本 path 截断漏洞）
  if (rel.indexOf('\0') >= 0) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('400 Bad Request');
  }
  const safe = path.normalize(rel).replace(/^([/\\])+/, '');
  // 路径穿越拦截：规范化后必须仍在 public/ 内
  const file = path.join(PUBLIC_DIR, safe);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('403 Forbidden');
  }
  // 敏感文件（源码/备份/地图/点文件）与扫描路径都不给，连存在性都不暴露
  if (STATIC_DENY.test('/' + safe) || SCAN_DENY.test(safe) || SCAN_EXT.test(safe)) {
    return staticNotFound(res);
  }
  // 实时盯锅演示页只在 FQ_WATCH_DEMO=1 时存在，线上默认 404
  if ((safe === 'watch-demo.html' || safe === 'watch-demo.js') && !WATCH_DEMO) return staticNotFound(res);

  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const isUpload = safe.startsWith('uploads' + path.sep) || safe.startsWith('uploads/');
  // 用户上传的图片也是内容：帖子都对游客关门了，图片不该还能直接拖走。
  // 这里按「文件头还没读」的位置就拦，省掉一次 stat + 读盘。
  if (isUpload && !currentUser(req)) {
    res.writeHead(403, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    return res.end('403 Forbidden');
  }
  // 基础缓存策略；带 ?v= 指纹的 JS/CSS 在发送那一刻才升级成一年强缓存。
  // 上传图只允许浏览器私有缓存（private）：共享缓存会把图留在 CDN/代理上，
  // 退出登录后别人照样能从缓存里拿到，等于没拦。
  const cc = isUpload ? 'private, max-age=86400'
    : IMMUTABLE.test(file) ? 'public, max-age=86400' : 'no-cache';
  const now = Date.now();

  // index.html 每次现拼：把 __FQ_V__ 换成当前静态资源版本号
  if (safe === 'index.html') {
    const v = await assetVersion();
    if (!indexCache.buf || indexCache.v !== v) {
      let raw;
      try { raw = await fsp.readFile(file); } catch (e) { return staticNotFound(res); }
      const buf = Buffer.from(String(raw).replace(/__FQ_V__/g, v));
      let gzb = null;
      try { gzb = zlib.gzipSync(buf, { level: 9 }); } catch (e) { gzb = null; }
      indexCache = { at: now, v, buf, gz: gzb };
    }
    const etag = 'W/"' + indexCache.buf.length.toString(16) + '-' + v + '"';
    const useGz = indexCache.gz && acceptsGzip(req);
    const eTagFinal = useGz ? etag.replace(/"$/, '-gz"') : etag;
    if (ifNoneMatchHit(req, eTagFinal)) {
      res.writeHead(304, securityHeaders(req, { ETag: eTagFinal, 'Cache-Control': 'no-cache' }));
      return res.end();
    }
    res.writeHead(200, securityHeaders(req, useGz
      ? {
        'Content-Type': type,
        'Cache-Control': 'no-cache',
        'Content-Encoding': 'gzip',
        'Content-Length': indexCache.gz.length,
        Vary: 'Accept-Encoding',
        ETag: eTagFinal
      }
      : {
        'Content-Type': type,
        'Cache-Control': 'no-cache',
        'Content-Length': indexCache.buf.length,
        Vary: 'Accept-Encoding',
        ETag: eTagFinal
      }));
    return res.end(useGz ? indexCache.gz : indexCache.buf);
  }

  const ent = scache.get(file);
  if (ent && now - ent.at < SCACHE_TTL) return sendStaticCached(req, res, ent);

  let st;
  try { st = await fsp.stat(file); }
  catch (e) { scache.delete(file); return staticNotFound(res); }
  if (!st.isFile()) { scache.delete(file); return staticNotFound(res); }

  // 缓存过期但文件没变（重新部署前最常见）→ 只刷新时间戳，不重读内容
  if (ent && st.size === ent.size && Math.floor(st.mtimeMs) === ent.mtime) {
    ent.at = now;
    return sendStaticCached(req, res, ent);
  }

  const etag = 'W/"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
  const cacheable = st.size <= SCACHE_PER_FILE && !safe.startsWith('uploads' + path.sep) &&
    !safe.startsWith('uploads/');

  if (!cacheable) {
    if (ifNoneMatchHit(req, etag)) {
      res.writeHead(304, securityHeaders(req, { ETag: etag, 'Cache-Control': cc }));
      return res.end();
    }
    res.writeHead(200, securityHeaders(req, {
      'Content-Type': type,
      'Cache-Control': cc,
      'Content-Length': st.size,
      ETag: etag
    }));
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }

  let buf;
  try { buf = await fsp.readFile(file); }
  catch (e) { return staticNotFound(res); }

  // 文本类资源预压一次，之后每个请求直接吐压缩后的字节
  let gzBuf = null;
  if (compressibleType(type)) {
    try { gzBuf = zlib.gzipSync(buf, { level: 9 }); } catch (e) { gzBuf = null; }
    if (gzBuf && gzBuf.length >= buf.length) gzBuf = null;
  }

  const fresh = {
    buf, gzip: gzBuf, etag, type, cc, at: now, size: st.size, mtime: Math.floor(st.mtimeMs),
    strong: ext === '.js' || ext === '.css'
  };
  if (scache.size >= SCACHE_MAX) scache.delete(scache.keys().next().value);
  scache.set(file, fresh);
  return sendStaticCached(req, res, fresh);
}

/* ------------------------------------------------------------------ */
/* 安全监控台（SOC）                                                     */
/*                                                                     */
/* 解决一个具体问题：**「安静地被抄一遍」是看不见的**。                    */
/* 搬砖式限流挡得住爆破（一分钟几百次），挡不住爬虫（一分钟几十次，          */
/* 跟正常人刷页面一模一样）。所以除了「次数」，还得看「形状」：            */
/*   - 一分钟里翻了多少个**不同**的用户主页 → 遍历用户表                  */
/*   - 换了多少个**不同**的搜索词 → 扫字符集                             */
/*   - 404 有多少 → 扫站器                                               */
/*   - 401/403 有多少 → 在探权限                                         */
/*   - UA 是不是脚本（curl / python / scrapy / headless…）                */
/*   - 请求速率                                                          */
/* 合成分数，过线自动封 IP，同时把每一条证据留在控制台上，能一眼看懂。       */
/*                                                                     */
/* 为什么全部放内存里：被刷时磁盘日志每秒几百行，写爆是迟早的事；而且         */
/* 「事后翻日志」等于没有告警。这里内存滚动(3000 条)、只把**事件**落盘。      */
/* ------------------------------------------------------------------ */

const OPS_WIN = 60 * 1000;          // 画像窗口
const OPS_ID_WIN = 5 * 60 * 1000;   // 「翻过多少个人」按 5 分钟算，否则慢爬永远不触发
const OPS_ACCESS_MAX = 3000;        // 访问环形缓冲条数
const OPS_IP_MAX = 4000;            // 同时跟踪的 IP 上限
const OPS_BLOCK_SCORE = 60;         // 到这个分数自动封
const OPS_FLAG_SCORE = 30;          // 到这个分数先记一笔「可疑」
const OPS_PATH_MAX = 96;
const OPS_BOT_RE = /(curl|wget|python|requests|urllib|aiohttp|httpx|scrapy|go-http-client|java\/|okhttp|libwww|httpclient|phantomjs|headless|puppeteer|playwright|selenium|node-fetch|axios|postmanruntime|insomnia|masscan|nmap|zgrab|nuclei|nikto|sqlmap|dirbuster|gobuster|ffuf)/i;

/* 网段聚合：手机流量（运营商 NAT）每换一次连接就换一个出口 IP，
   同一个人一分钟内可能来自 125.94.247.x / 248.x / 249.x 好几个地址。
   只按单个 IP 封根本追不上 —— 所以再按 /24 记一维：
   同一段里出现多个「各自都有可疑行为」的地址，就把整段挡掉。 */
const OPS_NET_HIT = 3;              // 同一 /24 里至少 3 个不同 IP 都有「硬证据」才封段
const OPS_NET_MAX = 3000;           // 同时跟踪的网段上限

/* 为什么「硬证据」的门槛要单独定、而且比 OPS_FLAG_SCORE 严：
   第一版用的是「可疑线 30 分」，结果一次正常的运维验收（一堆 403 + curl 的 UA）
   就在同一个 /24 里凑出 3 个 30+ 的地址，把整段连带封了 —— 连管理员自己都进不去。
   封段是「连坐」，误伤代价远大于放过一个爬虫，所以只认扫站 / 遍历 / 撞 404 这类
   明确行为，不认「综合分有点高」。 */

/** IPv4 → a.b.c.0/24；IPv6 / 其它一律返回 ''（v6 先不聚合，一段就是天文数字） */
function netOf(ip) {
  const s = normalizeIp(ip);
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(s);
  if (!m) return '';
  return m[1] + '.' + m[2] + '.' + m[3] + '.0/24';
}

/** 网段是不是「不能封」的：本机 / 内网 / 白名单 / 管理员自己待过的段 */
function netTrusted(net) {
  if (!net) return true;
  const base = net.slice(0, -4) + '.';   // '125.94.247.' 前缀
  for (const p of IP_ALLOW_CFG) {
    if (p.endsWith('*') && base.startsWith(p.slice(0, -1))) return true;
  }
  for (const [ip] of adminIps) if (netOf(ip) === net) return true;
  return adminNetTrusted(net);
  return false;
}

const netWatch = new Map();         // 'a.b.c.0/24' -> { net, ips:Set, hit:Set, n, last, blockedAt }
function netWatchOf(net, now) {
  let nw = netWatch.get(net);
  if (!nw) {
    if (netWatch.size >= OPS_NET_MAX) {
      const arr = [...netWatch.entries()].sort((a, b) => a[1].last - b[1].last);
      for (let i = 0; i < Math.ceil(arr.length / 4); i++) netWatch.delete(arr[i][0]);
    }
    nw = { net, ips: new Set(), hit: new Set(), n: 0, last: now, blockedAt: 0 };
    netWatch.set(net, nw);
  }
  return nw;
}


/* ---- 封禁名单（落库，重启/重新部署都还在）---- */
if (!Array.isArray(db.blocked)) db.blocked = [];
const blockIndex = new Map();       // ip -> { ip, until, reason, by, at, auto, hits }
for (const b of db.blocked) if (b && b.ip) blockIndex.set(b.ip, b);

/** 管理员登录过的 IP：永不自动封禁（自己把自己锁在门外是最蠢的运维事故） */
const adminIps = new Map();
/** 管理员登录过的 /24 段。手机上出口 IP 会在同一片里跳（…247.x / 248.x / 249.x），
 *  只记单个 IP 的话，换一次出口就又变成陌生地址，管理员会被自己系统误封。
 *  记网段等于「这台设备所在的片区是我自己的」，比记 IP 稳。
 *  代价：跟管理员同一片区的陌生人也被免于自动封禁 —— 手动封禁仍然有效，
 *  而误封管理员的代价是把整个站点对站长本人关掉，权衡下来取前者。 */
const adminNets = new Map();

function adminNetTrusted(net) {
  if (!net) return false;
  const t = adminNets.get(net);
  return !!(t && nowMs() - t < 7 * 24 * H);
}

function opsTrusted(ip) {
  if (!ip || ip === 'unknown' || ip === '::1' || ip === '127.0.0.1' || ip === 'localhost') return true;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)) return true;
  for (const p of IP_ALLOW_CFG) {
    if (p.endsWith('*') ? ip.startsWith(p.slice(0, -1)) : ip === p) return true;
  }
  const t = adminIps.get(ip);
  if (t && nowMs() - t < 7 * 24 * H) return true;
  return adminNetTrusted(netOf(ip));
}

function blockedEntry(ip) {
  const e = blockIndex.get(ip);
  if (!e) return null;
  if (e.until && nowMs() > e.until) { blockIndex.delete(ip); return null; }
  return e;
}

function setBlock(ip, minutes, reason, by, auto) {
  const clean = normalizeIp(ip);
  if (!clean || clean === 'unknown') return null;
  const now = nowMs();
  const prev = blockIndex.get(clean);
  const e = {
    ip: clean,
    at: now,
    until: now + Math.max(1, minutes) * 60000,
    reason: String(reason || '').slice(0, 120),
    by: String(by || (auto ? 'auto' : 'manual')).slice(0, 40),
    auto: !!auto,
    hits: prev ? prev.hits || 0 : 0
  };
  blockIndex.set(clean, e);
  const i = db.blocked.findIndex((b) => b && b.ip === clean);
  if (i >= 0) db.blocked[i] = e; else db.blocked.push(e);
  saveDB();
  secLog('ip_block', null, { ip: clean, min: minutes, reason: e.reason, by: e.by, auto: !!auto });
  return e;
}

function clearBlock(ip) {
  const clean = normalizeIp(ip);
  const had = blockIndex.delete(clean);
  const before = db.blocked.length;
  db.blocked = db.blocked.filter((b) => !b || b.ip !== clean);
  // 连画像一起清零：否则「解封」之后分数还挂在那儿，下一个请求立刻又被自动封回去，
  // 管理员会以为按钮坏了。
  const w = ipWatch.get(clean);
  if (w) {
    w.score = 0; w.peak = 0; w.flagged = 0; w.blockedAt = 0;
    w.ids.clear(); w.qs.clear(); w.pids.clear();
    w.s1 = 0; w.s2 = 0; w.s3 = 0; w.s4 = 0; w.s5 = 0; w.scan = 0;
  }
  /* 解封的是网段时，把这一段的聚合证据也一起清掉 ——
     否则段里还有 3 个高分 IP，下一个请求立刻又把整段封回去，按钮看着像坏了。 */
  if (clean.endsWith('/24')) {
    const nw = netWatch.get(clean);
    if (nw) { nw.hit.clear(); nw.blockedAt = 0; }
  } else {
    const net = netOf(clean);
    const nw = net && netWatch.get(net);
    if (nw) { nw.hit.delete(clean); nw.blockedAt = 0; }
  }
  if (had || db.blocked.length !== before) {
    saveDB();
    secLog('ip_unblock', null, { ip: clean });
  }
  return had;
}

/* 过期条目每天清一次；保留 7 天是为了让控制台能显示「这个 IP 被封过几次」 */
setInterval(() => {
  const now = nowMs();
  db.blocked = db.blocked.filter((b) => b && b.until && b.until > now - 7 * 24 * H);
  for (const [ip, e] of blockIndex) if (e.until && now > e.until) blockIndex.delete(ip);
  for (const [ip, t] of adminIps) if (now - t > 7 * 24 * H) adminIps.delete(ip);
}, 10 * 60000).unref();

/* ---- 访问环形缓冲 ---- */
const accessRing = new Array(OPS_ACCESS_MAX);
let accessHead = 0;
let accessCount = 0;
let accessSeq = 0;

function pushAccess(ev) {
  accessRing[accessHead] = ev;
  accessHead = (accessHead + 1) % OPS_ACCESS_MAX;
  if (accessCount < OPS_ACCESS_MAX) accessCount += 1;
}

/** 取 seq 之后的访问事件（控制台增量拉取用），最多 limit 条 */
function accessSince(sinceSeq, limit) {
  const max = Math.min(Number(limit) || 80, 200);
  const out = [];
  for (let i = 1; i <= accessCount && out.length < max; i++) {
    const idx = (accessHead - i + OPS_ACCESS_MAX * 2) % OPS_ACCESS_MAX;
    const ev = accessRing[idx];
    if (!ev || ev.seq <= sinceSeq) break;
    out.push(ev);
  }
  out.reverse();
  return out;
}

/* ---- 每 IP 的行为画像 ---- */
const ipWatch = new Map();

function sweepWatch(now) {
  for (const [ip, w] of ipWatch) if (now - w.last > 15 * 60000) ipWatch.delete(ip);
  for (const [net, nw] of netWatch) if (now - nw.last > 30 * 60000) netWatch.delete(net);
  if (ipWatch.size <= OPS_IP_MAX) return;
  // 还超就按「最久没动」砍掉四分之一
  const arr = [...ipWatch.entries()].sort((a, b) => a[1].last - b[1].last);
  for (let i = 0; i < Math.ceil(arr.length / 4); i++) ipWatch.delete(arr[i][0]);
}

function watchOf(ip, now) {
  let w = ipWatch.get(ip);
  if (!w) {
    if (ipWatch.size >= OPS_IP_MAX) sweepWatch(now);
    const win = Math.floor(now / OPS_WIN);
    w = {
      ip, win, idsWin: win, n: 0, s1: 0, s2: 0, s3: 0, s4: 0, s5: 0,
      ids: new Set(), qs: new Set(), pids: new Set(),
      scan: 0, bot: 0, ua: '', last: now, first: now,
      score: 0, flagged: 0, peak: 0, blockedAt: 0,
      lastPath: '', paths: []
    };
    ipWatch.set(ip, w);
    return w;
  }
  const win = Math.floor(now / OPS_WIN);
  if (w.win !== win) {
    // 跨窗口：计数清零，分数保留 40%（连续两窗都超线 → 更快命中）
    w.score = Math.round(w.score * 0.4);
    w.win = win; w.n = 0; w.s1 = 0; w.s2 = 0; w.s3 = 0; w.s4 = 0; w.s5 = 0; w.scan = 0;
    if (win - w.idsWin >= OPS_ID_WIN / OPS_WIN) { w.ids.clear(); w.qs.clear(); w.pids.clear(); w.idsWin = win; }
  }
  w.last = now;
  return w;
}

/**
 * 记一次访问 + 更新画像。返回该 IP 是否应被封（已封的返回 false，不重复处理）。
 * 必须是「只做加法」的：任何异常都不能影响响应，所以整段包了 try。
 */
function noteAccess(req, pathname, code, ms) {
  try {
    /* 控制台自己的轮询不进流水：2 秒一次、每次两条，全是管理员自己点出来的，
       混在实时表里只会让人误以为「有人在扫」。 */
    if (pathname.startsWith('/api/ops/')) return;
    const now = nowMs();
    const ip = clientIp(req);
    const ua = String(req.headers['user-agent'] || '').slice(0, 90);
    const method = String(req.method || 'GET');

    pushAccess({
      seq: ++accessSeq, t: now, ip, m: method,
      p: pathname.length > OPS_PATH_MAX ? pathname.slice(0, OPS_PATH_MAX) + '…' : pathname,
      c: code, ms: ms | 0, ua, sfs: String(req.headers['sec-fetch-site'] || '').slice(0, 12)
    });

    const w = watchOf(ip, now);
    w.n += 1;
    w.ua = ua || w.ua;
    w.lastPath = pathname;
    /* /api/me 的 401 是「还没登录」的正常应答，每个访客启动时都会打一次，
       不能算成异常，否则刷几次首页的人就被当成在探接口了。 */
    if (code === 401 && pathname !== '/api/me') w.s1 += 1;
    else if (code === 403) w.s3 += 1;
    else if (code === 404) w.s4 += 1;
    else if (code === 429) w.s2 += 1;
    else if (code >= 500) w.s5 += 1;
    if (w.paths.length < 40 && w.paths[w.paths.length - 1] !== pathname) w.paths.push(pathname);

    if (!w.bot && ua && OPS_BOT_RE.test(ua)) w.bot = 12;

    // 用户主页遍历：这是红队报告里最便宜的拖库路径
    const um = /^\/api\/users\/(\d+)$/.exec(pathname);
    if (um) w.ids.add(Number(um[1]));
    const pm = /^\/api\/posts\/(\d+)$/.exec(pathname);
    if (pm) w.pids.add(Number(pm[1]));
    // 搜索联想：换关键词扫字符集（一次请求换 8 个账号，比扫 id 划算得多）
    if (pathname === '/api/users/suggest' || pathname === '/api/search') {
      const raw = String(req.url || '');
      const qi = raw.indexOf('?');
      if (qi >= 0) {
        try {
          const q = new URLSearchParams(raw.slice(qi + 1)).get('q');
          if (q) w.qs.add(String(q).toLowerCase().slice(0, 20));
        } catch (e2) { /* 无所谓 */ }
      }
    }
    /* 扫站器/漏洞扫描路径。
       **必须排除我们自己的 /api/admin/ 和 /api/ops/**：
       SCAN_DENY 里有一条 `admin`，本意是抓 /wp-admin、/admin.php 这种探后台的路径，
       但 `/api/admin/users` 也含 `/admin/`，于是管理员每点一次后台管理就被记一次「扫路径」，
       一次加 30 分 —— 用不了几下就 60 分自动封了自己。
       这条误伤比任何真实攻击都致命：它专打站长本人。 */
    const _ownApi = pathname.startsWith('/api/admin/') || pathname.startsWith('/api/ops/');
    if (pathname !== '/' && !_ownApi && (SCAN_DENY.test(pathname) || SCAN_EXT.test(pathname))) w.scan += 1;

    /* ---- 合成分数 ----
       原则：**单一弱信号不许直接封人**。每项都有上限，任何一项单独都到不了 60，
       必须有第二类证据（脚本 UA、404、扫路径、高频）叠加才封。
       理由：一个刚来的人可能一分钟点开十几个作者主页，那不是攻击；
       但「翻十几个主页 + python-requests」基本就不是人了。 */
    let s = 0;
    if (w.ids.size > 8) s += Math.min(40, (w.ids.size - 8) * 6);    // 遍历用户主页
    if (w.qs.size > 8) s += Math.min(40, (w.qs.size - 8) * 6);      // 换搜索词扫人
    if (w.pids.size > 40) s += Math.min(30, (w.pids.size - 40) * 2);
    if (w.n > 200) s += Math.min(50, (w.n - 200) / 4);
    /* 401 也是一类证据。门禁上线后，扫 /api/users/9999 这种不存在的 id 不再回 404，
       一律 401 —— 只靠 404 抓「在扫 id」的线索就断了，脚本可以安静地翻 40 个主页。
       这里补一路，但门槛比 404 高得多、权重更低：正常游客只在启动时打一次
       /api/me（上面已排除），反复切页面也不会攒到 20 次。 */
    if (w.s1 > 20) s += Math.min(40, (w.s1 - 20) * 2);
    if (w.s4 > 15) s += Math.min(50, (w.s4 - 15) * 4);              // 404 = 在猜路径
    if (w.s3 > 15) s += Math.min(50, (w.s3 - 15) * 4);              // 403 = 在探权限
    /* 429 = 被限流还接着打。这一类以前完全没算分：它不扫路径、不点 404、不试权限，
       看起来「一切正常」，实际上是在硬刷接口（撞验证码、撞发帖、撞搜索）。
       门槛放到 30 次：正常人偶尔手快撞一两次，30 次说明是脚本在重试。 */
    if (w.s2 > 30) s += Math.min(25, Math.round((w.s2 - 30) / 2));
    if (w.scan > 0) s += Math.min(60, w.scan * 30);                 // 一扫 /wp-admin 就基本实锤
    s += w.bot;
    w.score = Math.round(s);
    if (w.score > w.peak) w.peak = w.score;

    /* ---- 网段聚合：专门对付「换出口 IP」的采集 ----
       运营商 NAT 池里，同一个人一分钟内可能来自 a.b.c.11、a.b.c.87、a.b.c.203……
       只封单个 IP 等于永远封不完。这里按 /24 记一维：
       同一段里出现 ≥3 个「各自都有可疑行为」的地址，就说明不是巧合，整段挡掉。
       门槛不低（要 3 个不同 IP 各自越线），正常用户的邻居不会满足。 */
    const net = netOf(ip);
    if (net) {
      const nw = netWatchOf(net, now);
      nw.last = now; nw.n += 1; nw.ips.add(ip);
      /* 谁算「这个地址有问题」：只认行为证据，不看综合分。
         证据 = 扫过站 / 大面积翻用户主页 / 大面积换搜索词 / 点了一堆不存在的页面。
         **故意不认「分数高」**：60 分可以靠「一堆 403 + 脚本 UA」堆出来，
         而那恰恰是我自己跑验收脚本、或者管理员拿着旧会话反复试接口时的样子。
         三个这样的地址凑在同一个 /24 → 整段连坐 → 管理员自己被挡在门外（踩过）。
         真正的分布式采集长的是「每个地址各自安静地翻主页/扫路径」，那才是这里要抓的。 */
      const hard = w.scan > 0 || w.ids.size > 8 || w.qs.size > 8 || w.s4 > 30;
      if (hard) nw.hit.add(ip);
      if (nw.hit.size >= OPS_NET_HIT && !netTrusted(net) && !blockedEntry(net)
        && (!nw.blockedAt || now - nw.blockedAt > 5 * 60000)) {
        const times = db.blocked.filter((b) => b && b.ip === net).length;
        const mins = times === 0 ? 15 : times === 1 ? 60 : 1440;
        setBlock(net, mins, '同一网段有 ' + nw.hit.size + ' 个不同地址各自在翻站 / 扫路径', 'auto', true);
        nw.blockedAt = now;
      }
    }

    /* ---- 事件：先记一笔，再决定要不要封 ---- */
    if (w.ids.size === 10 || w.qs.size === 10) {
      secLog('enum_suspect', req, { ids: w.ids.size, q: w.qs.size, hits: w.n, path: pathname });
    }
    if (w.score >= OPS_FLAG_SCORE && (!w.flagged || now - w.flagged > 5 * 60000)) {
      w.flagged = now;
      secLog('probe_suspect', req, {
        score: w.score, ids: w.ids.size, q: w.qs.size, s404: w.s4, s403: w.s3,
        scan: w.scan, bot: !!w.bot, path: pathname
      });
    }

    /* ---- 自动封禁 ---- */
    if (w.score >= OPS_BLOCK_SCORE && !opsTrusted(ip) && !blockedEntry(ip)) {
      // 安全阀：如果到现在只见过一个 IP，多半是代理没透传真实地址，
      // 这时封了等于封所有人 —— 宁可不封。
      // 另一个安全阀：同一 IP 一分钟内不重复判一次，避免「被封后还在打」被算成
      // 二次、三次违规，直接把 15 分钟升到 24 小时。
      if (ipWatch.size > 1 && (!w.blockedAt || now - w.blockedAt > 60000)) {
        const times = db.blocked.filter((b) => b && b.ip === ip).length;
        const mins = times === 0 ? 15 : times === 1 ? 60 : 1440;
        setBlock(ip, mins, '行为分 ' + w.score + '，主要是' + scoreWhy(w), 'auto', true);
        w.blockedAt = now;
      }
    }
  } catch (e) { /* 监控永不影响业务 */ }
}

/** 被封 IP 的回应：API 回 JSON，页面回一张带「自助解封」的卡片 */
function opsBlockedReply(res, pathname, e) {
  const waitMs = Math.max(0, e.until - nowMs());
  res.setHeader('Retry-After', String(Math.max(60, Math.ceil(waitMs / 1000))));
  if (pathname.startsWith('/api/')) {
    return json(res, 403, {
      error: '你的访问已被限制。如果认为这是误判，请联系管理员。',
      code: 'IP_BLOCKED'
    });
  }
  const left = Math.max(1, Math.ceil(waitMs / 60000));
  const box = 'font:600 15px/1.9 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#40291b';
  const inp = 'width:100%;box-sizing:border-box;padding:10px 12px;margin:0 0 9px;font:inherit;' +
    'color:#40291b;background:#fff;border:2px solid #40291b;border-radius:11px;outline:none';
  res.writeHead(403, securityHeaders(res._req, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'
  }));
  res.end('<!doctype html><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>访问受限</title>' +
    '<div style="' + box + ';background:#fff8ee;border:2.5px solid #40291b;border-radius:18px;' +
    'box-shadow:4px 4px 0 #40291b;max-width:430px;margin:10vh auto;padding:24px 26px">' +
    '<b style="font-size:18px">访问已被限制</b>' +
    '<p style="margin:10px 0 0;color:#7a5c48">系统觉得这个地址的访问不太像人在正常浏览' +
    '（短时间里大量翻页、扫路径或用脚本抓取），先拦了下来。大约 ' + left + ' 分钟后会自动解开。</p>' +
    '<p style="margin:14px 0 8px;color:#7a5c48">如果这是误判，或者你是站长本人 —— ' +
    '<b style="color:#40291b">用管理员账号登录一下就能立刻解开</b>：</p>' +
    '<input id="u" placeholder="用户ID" autocomplete="username" style="' + inp + '">' +
    '<input id="p" type="password" placeholder="密码" autocomplete="current-password" style="' + inp + '">' +
    '<div style="display:flex;gap:10px;align-items:stretch;margin-bottom:9px">' +
    '<input id="c" placeholder="照图输入验证码" autocomplete="off" autocapitalize="characters" ' +
    'style="' + inp + ';margin:0">' +
    '<img id="ci" alt="验证码" title="看不清？点一下换一张" ' +
    'style="height:45px;border:2px solid #40291b;border-radius:11px;cursor:pointer;background:#fff;flex:0 0 auto">' +
    '</div>' +
    '<button id="go" style="width:100%;padding:11px;font:inherit;cursor:pointer;color:#fff8ee;' +
    'background:#40291b;border:2px solid #40291b;border-radius:12px">解开并进入</button>' +
    '<p id="msg" style="margin:10px 0 0;font-size:13px;color:#9b6a4e"></p>' +
    '</div>' +
    '<script>(function(){' +
    'var img=document.getElementById("ci"),msg=document.getElementById("msg"),cid="";' +
    'function load(){fetch("/api/captcha",{cache:"no-store"}).then(function(r){return r.json()})' +
    '.then(function(d){if(d&&d.id){cid=d.id;img.src=d.img}}).catch(function(){})}' +
    'img.onclick=load;load();' +
    'document.getElementById("go").onclick=function(){' +
    'var u=document.getElementById("u").value.trim(),p=document.getElementById("p").value,' +
    'c=document.getElementById("c").value.trim();' +
    'if(!u||!p){msg.textContent="请填用户ID和密码";return}' +
    'msg.textContent="正在验证…";' +
    'fetch("/api/auth/login",{method:"POST",credentials:"same-origin",' +
    'headers:{"Content-Type":"application/json"},' +
    'body:JSON.stringify({username:u,password:p,captchaId:cid,captchaCode:c})})' +
    '.then(function(r){return r.json().then(function(d){return {s:r.status,d:d}})})' +
    '.then(function(x){var role=x.d&&x.d.user&&x.d.user.role;' +
    'if(x.s===200&&(role==="admin"||role==="operator")){msg.textContent="已解开，正在进入…";location.reload();return}' +
    'if(x.s===200){msg.textContent="这个账号不是管理员，解不开。请让管理员登录后再试。";return}' +
    'msg.textContent=(x.d&&x.d.error)||"没登录成功，再试一次";load()})' +
    '.catch(function(){msg.textContent="网络不太顺，再点一次";load()})};' +
    '})();<\/script>');
}

/** 把「为什么被封」写成一句人能看懂的话。
 *  以前只写「行为分 60（翻 0 个主页 / 0 个搜索词 / 0 次 404）」，
 *  可那三项全是 0 —— 真正扣分的是 403 次数和脚本 UA，反而没写出来，
 *  看记录的人只会觉得系统在乱封。 */
function scoreWhy(w) {
  const parts = [];
  if (w.scan > 0) parts.push('扫了 ' + w.scan + ' 次后台/敏感路径');
  if (w.s3 > 15) parts.push('被拒了 ' + w.s3 + ' 次（在试权限）');
  if (w.s4 > 15) parts.push('点了 ' + w.s4 + ' 次不存在的页面（在猜路径）');
  if (w.ids.size > 8) parts.push('翻了 ' + w.ids.size + ' 个人的主页');
  if (w.qs.size > 8) parts.push('换了 ' + w.qs.size + ' 个搜索词扫人');
  if (w.pids.size > 40) parts.push('翻了 ' + w.pids.size + ' 篇内容');
  if (w.bot) parts.push('浏览器身份是脚本工具（' + uaTag(w.ua) + '）');
  if (w.n > 200) parts.push('一分钟内请求了 ' + w.n + ' 次');
  return parts.length ? parts.join('、') : '多种可疑行为叠加';
}

/** UA 里认出来的工具名，给上面那句用 */
function uaTag(ua) {
  const m = OPS_BOT_RE.exec(String(ua || ''));
  return m ? m[1].toLowerCase() : '自动化工具';
}

/** 可疑地址的「标签」：控制台上比分数更好读。
 *  看到「82 分」不知道要干嘛，看到「扫目录 + 猜路径」就知道这是在试站点。 */
function threatTags(w) {
  const t = [];
  if (w.scan > 0) t.push('扫目录');
  if (w.s4 > 15) t.push('猜路径');
  if (w.s3 > 15) t.push('探权限');
  if (w.s1 > 20) t.push('反复试接口');
  if (w.ids.size > 8) t.push('翻主页');
  if (w.qs.size > 8) t.push('扫搜索词');
  if (w.s2 > 20) t.push('被限流');
  if (w.bot) t.push('脚本');
  if (!t.length && w.n > 120) t.push('请求太密');
  return t.slice(0, 4);
}

/** 服务端自己也可以主动「看一眼」某个 IP —— 控制台详情页用 */
function watchSummary(w) {
  return {
    ip: w.ip, net: netOf(w.ip), score: w.score, peak: w.peak, n: w.n, ids: w.ids.size, qs: w.qs.size,
    pids: w.pids.size, s401: w.s1, s429: w.s2, s403: w.s3, s404: w.s4, s5: w.s5,
    scan: w.scan, bot: w.bot > 0, ua: w.ua, last: w.last, first: w.first,
    tags: threatTags(w), why: scoreWhy(w),
    lastPath: w.lastPath, paths: w.paths.slice(-12)
  };
}

/* ---- security.log 尾部（控制台「安全事件」面板）---- */
let opsEvCache = { at: 0, list: [] };
function opsEventTail(limit) {
  const now = Date.now();
  if (now - opsEvCache.at > 2000) {
    const list = [];
    try {
      const st = fs.statSync(SEC_LOG);
      const bytes = Math.min(96 * 1024, st.size);
      const fd = fs.openSync(SEC_LOG, 'r');
      const buf = Buffer.alloc(bytes);
      fs.readSync(fd, buf, 0, bytes, st.size - bytes);
      fs.closeSync(fd);
      const lines = buf.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0 && list.length < 200; i--) {
        const s = lines[i].trim();
        if (!s) continue;
        try { list.push(JSON.parse(s)); } catch (e2) { /* 半行跳过 */ }
      }
    } catch (e) { /* 没有日志文件 */ }
    opsEvCache = { at: now, list };
  }
  return opsEvCache.list.slice(0, Math.min(Number(limit) || 60, 200)).reverse();
}

/* ---- 控制台接口 ---- */

function opsDenied(res) {
  res.writeHead(403, securityHeaders(res._req, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'
  }));
  res.end('<!doctype html><meta charset="utf-8"><title>没有权限</title>' +
    '<div style="font:600 15px/1.9 system-ui,-apple-system,sans-serif;color:#40291b;' +
    'background:#fff8ee;border:2.5px solid #40291b;border-radius:18px;box-shadow:4px 4px 0 #40291b;' +
    'max-width:420px;margin:14vh auto;padding:26px 28px">' +
    '<b style="font-size:18px">这不是给你的页面</b><p style="margin:10px 0 0;color:#7a5c48">' +
    '安全控制台只对管理员开放。如果你确定自己有权限，先到 <a href="/" style="color:#f2682a">首页</a> 登录。</p></div>');
}

/** IPv4 / IPv6 / 1.2.3.* 这类简单通配。不追求严谨，只挡明显乱填的东西。 */
function validIpPattern(s) {
  const v = String(s || '').trim();
  if (!v) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return v.split('.').every((n) => Number(n) <= 255);
  if (/^\d{1,3}(\.\d{1,3}){2}\.\*$/.test(v)) return true;
  // 网段（a.b.c.0/24）：对付换出口 IP 的采集，必须能整段封
  const nm = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(v);
  if (nm) {
    const base = nm[1].split('.').every((n) => Number(n) <= 255);
    return base && Number(nm[2]) >= 8 && Number(nm[2]) <= 32;
  }
  return /^[0-9a-f:.]{3,45}$/i.test(v) && v.includes(':');
}

/* ============ 内容分析（监控中心用，2.48） ============
   控制台原来只有「谁在打我们」，没有「站里发生了什么」。
   管理员每天真正要看的是后者：今天有没有人发帖、评论在聊什么、哪条被举报。
   全部用规则算（不调模型）：这些数字要能一眼核对，模型算错了没人看得出来。 */
let contentCache = { at: 0, d: null };
const KW_STOP = ('这个 那个 我们 你们 他们 就是 可以 没有 什么 感觉 还是 然后 真的 已经 比较 但是 '
  + '因为 所以 不是 这样 时候 出来 一下 不能 觉得 知道 有点 自己 现在 第一 第二 还有 而且 其实 '
  + '如果 就是 一个 两个 这么 那么 不过 只是 一直 应该 需要 东西 好吃 非常 特别 超级 哈哈哈 哈哈')
  .split(' ').filter(Boolean);

function cjkWords(text) {
  const out = [];
  const s = String(text || '');
  // 只取连续中文段，按二元组切：中文没有空格，bigram 是零依赖里最实用的粗分词
  const runs = s.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const r of runs) {
    for (let i = 0; i + 2 <= r.length; i++) out.push(r.slice(i, i + 2));
  }
  return out;
}

function contentStats() {
  const now = nowMs();
  if (contentCache.d && now - contentCache.at < 15000) return contentCache.d;
  const today = dayKey(now);
  const week = [];
  const wkMap = new Map();
  for (let i = 6; i >= 0; i--) {
    const k = dayKey(now - i * 86400000);
    const row = { d: k, posts: 0, comments: 0, views: 0, likes: 0 };
    week.push(row);
    wkMap.set(k, row);
  }
  let postTotal = 0, approved = 0, pending = 0, rejected = 0, postsToday = 0, commentsTotal = 0;
  const kw = new Map();
  const todayTexts = [];
  for (const p of db.posts) {
    postTotal++;
    if (p.status === 'approved') approved++;
    else if (p.status === 'pending') pending++;
    else if (p.status === 'rejected') rejected++;
    const pd = dayKey(p.createdAt);
    if (pd === today) {
      postsToday++;
      if (p.content) todayTexts.push(p.content);
    }
    if (wkMap.has(pd)) wkMap.get(pd).posts++;
    const days = p.days || {};
    for (const k of Object.keys(days)) {
      if (wkMap.has(k)) {
        wkMap.get(k).views += days[k].v || 0;
        wkMap.get(k).likes += days[k].l || 0;
      }
    }
    for (const c of (p.comments || [])) {
      commentsTotal++;
      const cd = dayKey(c.createdAt || p.createdAt);
      if (cd === today) {
        if (c.content) todayTexts.push(c.content);
      }
      if (wkMap.has(cd)) wkMap.get(cd).comments++;
    }
  }
  for (const t of todayTexts) {
    for (const w of cjkWords(t)) {
      if (KW_STOP.includes(w)) continue;
      kw.set(w, (kw.get(w) || 0) + 1);
    }
  }
  const keywords = [...kw.entries()].filter((x) => x[1] >= 2)
    .sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w, n]) => ({ w: w, n: n }));

  // 近 7 天最热的 5 条：赞 2 分、评论 3 分（评论比点赞费劲），浏览量只作参考
  const weekAgo = now - 7 * 86400000;
  const hot = db.posts.filter((p) => p.status === 'approved' && p.createdAt >= weekAgo)
    .map((p) => ({
      id: p.id,
      excerpt: String(p.content || '').replace(/\s+/g, ' ').trim().slice(0, 40) || '（图片帖）',
      author: (db.users.find((u) => u.id === p.authorId) || {}).nickname || '已注销',
      likes: (p.likes || []).length,
      comments: (p.comments || []).length,
      views: p.views || 0,
      featured: !!p.featured
    }))
    .sort((a, b) => (b.likes * 2 + b.comments * 3) - (a.likes * 2 + a.comments * 3) || b.views - a.views)
    .slice(0, 5);

  // 举报原因分布（近 7 天）：判断「是内容烂还是有人恶意举报」靠它
  const reasonMap = new Map();
  let reports7 = 0;
  for (const r of db.reports) {
    if ((r.createdAt || 0) < weekAgo) continue;
    reports7++;
    const k = r.reason || '其他';
    reasonMap.set(k, (reasonMap.get(k) || 0) + 1);
  }
  const reasons = [...reasonMap.entries()].sort((a, b) => b[1] - a[1])
    .slice(0, 5).map(([r, n]) => ({ r: r, n: n }));

  // 最老的待审内容等了多久：积压比数量更能说明「审核员是不是不在」
  let oldestPending = 0;
  for (const p of db.posts) {
    if (p.status !== 'pending') continue;
    const h = now - p.createdAt;
    if (h > oldestPending) oldestPending = h;
  }

  const y = week[5] || { posts: 0, comments: 0 };   // 昨天
  const summary = [];
  const dPosts = postsToday - (y.posts || 0);
  summary.push('今天新增 ' + postsToday + ' 条饭帖、' +
    (week[6] ? week[6].comments : 0) + ' 条评论' +
    (dPosts === 0 ? '，和昨天一样' : (dPosts > 0 ? '，比昨天多 ' + dPosts + ' 帖' : '，比昨天少 ' + (-dPosts) + ' 帖')) + '。');
  if (pending) {
    summary.push('还有 ' + pending + ' 条在等审核' +
      (oldestPending > 3600000 ? '，最久的已经等了 ' + Math.round(oldestPending / 3600000) + ' 小时。' : '。'));
  } else {
    summary.push('没有待审内容，审核队列是空的。');
  }
  if (reasons.length) {
    summary.push('近七天被举报 ' + reports7 + ' 次，最多的是「' + reasons[0].r + '」（' + reasons[0].n + ' 次）。');
  } else {
    summary.push('近七天没有新的举报。');
  }
  if (keywords.length) {
    summary.push('今天大家聊得最多的词是「' + keywords.slice(0, 3).map((x) => x.w).join('」「') + '」。');
  }

  const d = {
    today: today,
    posts: { total: postTotal, approved: approved, pending: pending, rejected: rejected, today: postsToday },
    comments: { total: commentsTotal, today: week[6] ? week[6].comments : 0 },
    engagementToday: week[6] ? { views: week[6].views, likes: week[6].likes } : { views: 0, likes: 0 },
    week: week,
    hot: hot,
    keywords: keywords,
    reasons: reasons,
    reports7: reports7,
    oldestPending: oldestPending,
    summary: summary
  };
  contentCache = { at: now, d: d };
  return d;
}

async function handleOps(req, res, pathname, query, me) {
  me = me || currentUser(req);
  if (!me || rankOf(me) < 2) {
    secLog('ops_denied', req, { path: pathname });
    return json(res, 403, { error: '只有管理员能进安全控制台', code: 'OPS_FORBIDDEN' });
  }
  const method = req.method;
  if (!rateLimit('ops:' + me.id, 1200, 60 * 1000)) {
    return json(res, 429, { error: '刷得太快了' });
  }

  if (pathname === '/api/ops/overview' && method === 'GET') {
    const now = nowMs();
    // 最近 60 秒的请求数（环形缓冲本身就是按时间顺序写的；head 指向下一个待写槽位，从 i=1 开始）
    let rate = 0;
    for (let i = 1; i <= accessCount; i++) {
      const ev = accessRing[(accessHead - i + OPS_ACCESS_MAX * 2) % OPS_ACCESS_MAX];
      if (!ev) break;
      if (now - ev.t > OPS_WIN) break;
      rate += 1;
    }
    const active = [...blockIndex.values()].filter((b) => b.until > now);
    const threats = [...ipWatch.values()]
      .filter((w) => now - w.last < 10 * 60000)
      .map(watchSummary)
      .sort((a, b) => b.score - a.score || b.n - a.n)
      .slice(0, 14);
    /* 网段汇总：同一个人换出口 IP 在控制台上就是「一堆不同地址各自只来过两三次」，
       单看 IP 榜永远是一片 score 12、完全看不出是同一批人。这一维专门回答那个问题。 */
    const nets = [...netWatch.values()]
      .filter((nw) => now - nw.last < 10 * 60000 && nw.ips.size >= 3)
      .map((nw) => ({
        net: nw.net, ips: nw.ips.size, hit: nw.hit.size, n: nw.n, last: nw.last,
        blocked: !!blockedEntry(nw.net)
      }))
      .sort((a, b) => b.hit - a.hit || b.ips - a.ips || b.n - a.n)
      .slice(0, 8);
    return json(res, 200, {
      now,
      up: Math.round(process.uptime()),
      inflight: inflightTotal,
      lag: lagP95,
      overloaded,
      rate,
      ips: ipWatch.size,
      blocked: active.length,
      seq: accessSeq,
      /* 今日简报：控制台第一屏原来只有四个数字胶囊，管理员得自己拼出结论。
         这里直接给「一句话 + 三条要点」，数字放后面当证据。 */
      content: (function () {
        const c = contentStats();
        return {
          postsToday: c.posts.today, commentsToday: c.comments.today,
          pending: c.posts.pending, oldestPending: c.oldestPending, reports7: c.reports7
        };
      })(),
      brief: (function () {
        const cs = contentStats();
        const pts = [];
        pts.push('最近一分钟 ' + rate + ' 次访问' +
          (overloaded ? '，服务器已经排队了' : (lagP95 > 300 ? '，服务器有点吃力' : '，一切正常')));
        pts.push(active.length
          ? '正挡着 ' + active.length + ' 个地址（越界行为自动挡 15 分钟起）'
          : '现在没有挡任何人');
        if (threats.length) {
          pts.push('有 ' + threats.length + ' 个地址看着可疑，最像的是 ' +
            threats[0].ip + '：' + (threats[0].tags.join('、') || threats[0].why));
        } else {
          pts.push('没有被怀疑的地址');
        }
        if (cs.posts.pending) pts.push('内容侧：' + cs.posts.pending + ' 条在等审核');
        return {
          level: (overloaded || active.length > 20 || (threats[0] && threats[0].score >= 60)) ? 'warn' : 'ok',
          head: (overloaded || active.length > 20 || (threats[0] && threats[0].score >= 60))
            ? '有点情况，先看「可疑的人」那一栏'
            : '今天一切正常，没有需要你动手的事',
          points: pts.slice(0, 4)
        };
      })(),
      stats: {
        users: db.users.length,
        posts: db.posts.length,
        pending: db.posts.filter((p) => p.status === 'pending').length
      },
      threats,
      nets,
      events: opsEventTail(40),
      /* 前端报错只给个「有多少条 + 最近三条」：控制台每 2 秒刷一次，
         整表塞进来会让这个接口从几百字节涨到几十 KB。点开卡片再单独拉全量。 */
      clientErr: { total: errTotal, recent: errRing.slice(-3).reverse() },
      blocks: active.map((b) => ({
        ip: b.ip, until: b.until, reason: b.reason, by: b.by, auto: !!b.auto,
        hits: b.hits || 0, at: b.at
      })).sort((a, b) => b.hits - a.hits || b.until - a.until).slice(0, 60)
    });
  }

  if (pathname === '/api/ops/content' && method === 'GET') {
    return json(res, 200, contentStats());
  }

  if (pathname === '/api/ops/feed' && method === 'GET') {
    const after = Number(query.searchParams.get('after') || 0) || 0;
    return json(res, 200, { seq: accessSeq, events: accessSince(after, 140) });
  }

  if (pathname === '/api/ops/ip' && method === 'GET') {
    const ip = normalizeIp(query.searchParams.get('ip') || '');
    /* 网段详情：一个段里可能挂着十几个换着来的出口 IP，要把成员都列出来，
       管理员才能判断「这是同一个人」还是「这栋楼里正好有几台机器」 */
    if (ip.endsWith('/24')) {
      const nw = netWatch.get(ip);
      const members = [];
      for (const w of ipWatch.values()) {
        if (netOf(w.ip) === ip) members.push(watchSummary(w));
      }
      members.sort((a, b) => b.score - a.score || b.n - a.n);
      const evs = [];
      for (let i = 0; i < accessCount && evs.length < 60; i++) {
        const ev = accessRing[(accessHead - i + OPS_ACCESS_MAX * 2) % OPS_ACCESS_MAX];
        if (!ev) break;
        if (netOf(ev.ip) === ip) evs.push(ev);
      }
      const e = blockIndex.get(ip);
      const top = members.reduce((m, x) => (x.score > (m ? m.score : -1) ? x : m), null);
      return json(res, 200, {
        ip, isNet: true,
        net: nw ? { ips: nw.ips.size, hit: nw.hit.size, n: nw.n, last: nw.last } : null,
        members,
        watch: top ? Object.assign({}, top, {
          ip, n: nw ? nw.n : top.n, ids: members.reduce((s, x) => s + x.ids, 0),
          qs: members.reduce((s, x) => s + x.qs, 0), pids: members.reduce((s, x) => s + x.pids, 0),
          s404: members.reduce((s, x) => s + x.s404, 0), s403: members.reduce((s, x) => s + x.s403, 0),
          scan: members.reduce((s, x) => s + x.scan, 0), ua: top.ua
        }) : null,
        events: evs,
        block: e && e.until > nowMs() ? { until: e.until, reason: e.reason, by: e.by, auto: !!e.auto } : null,
        trusted: netTrusted(ip)
      });
    }
    const w = ipWatch.get(ip);
    const evs = [];
    for (let i = 0; i < accessCount && evs.length < 60; i++) {
      const ev = accessRing[(accessHead - i + OPS_ACCESS_MAX * 2) % OPS_ACCESS_MAX];
      if (!ev) break;
      if (ev.ip === ip) evs.push(ev);
    }
    const e = blockIndex.get(ip);
    return json(res, 200, {
      ip,
      watch: w ? watchSummary(w) : null,
      events: evs,
      block: e && e.until > nowMs() ? { until: e.until, reason: e.reason, by: e.by, auto: !!e.auto } : null,
      trusted: opsTrusted(ip)
    });
  }

  if (pathname === '/api/ops/block' && method === 'POST') {
    const b = await readBody(req);
    const ip = String(b.ip || '').trim();
    if (!validIpPattern(ip)) return json(res, 400, { error: 'IP 格式不对' });
    const mins = Math.max(1, Math.min(43200, Number(b.minutes) || 60));
    const e = setBlock(ip, mins, clean(b.reason, 100) || '管理员手动封禁', me.username, false);
    return json(res, 200, { ok: true, block: e });
  }

  if (pathname === '/api/ops/unblock' && method === 'POST') {
    const b = await readBody(req);
    const ip = String(b.ip || '').trim();
    if (!ip) return json(res, 400, { error: '缺 IP' });
    return json(res, 200, { ok: clearBlock(ip) });
  }

  if (pathname === '/api/ops/events' && method === 'GET') {
    const lim = Number(query.searchParams.get('limit') || 60) || 60;
    return json(res, 200, { events: opsEventTail(lim) });
  }

  /* 前端报错明细：控制台点开卡片才拉，平时只靠 overview 里的计数和最近三条。 */
  if (pathname === '/api/ops/client-errors' && method === 'GET') {
    let fsize = 0;
    try { fsize = fs.statSync(ERR_LOG).size; } catch {}
    /* 内存环只装「本次启动」收到的。重启之后它是空的，但日志文件里还有 ——
       这种情况下读文件尾部，不然刚重启完进来会看到「一条都没有」，误以为没出事。 */
    const ring = errRing.length ? errRing.slice().reverse() : errTailFromFile(60);
    return json(res, 200, {
      total: errTotal,
      size: fsize,
      ring,
      daily: backupList()
    });
  }

  /* 一键下载整库。
     为什么要有它：db.json 只在服务器容器里活一份，容器重建 = 一切归零。
     管理员在控制台点一下就能把「此刻的完整数据」落到自己电脑上，这是唯一
     真正出了容器的备份。直接序列化内存里的 db（而不是读磁盘），
     这样拿到的就是当前状态，不用管 60ms 的防抖写还没落盘。 */
  if (pathname === '/api/ops/backup' && method === 'GET') {
    let body;
    try {
      body = Buffer.from(JSON.stringify(db, null, 2), 'utf8');
    } catch (e) {
      return json(res, 500, { error: '导出失败：' + e.message });
    }
    const d = new Date();
    const p = (n) => (n < 10 ? '0' : '') + n;
    const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
    secLog('ops_backup', req, { by: me.username, bytes: body.length });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="fanqvan-db-' + stamp + '.json"',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(body);
  }

  /* 网关诊断：看不到真实 IP 时，靠它判断该配哪个头。
     只回给管理员，并且把 Cookie / Authorization 这类凭据剔掉，别把会话带出去。 */
  if (pathname === '/api/ops/diag' && method === 'GET') {
    const DROP = /^(cookie|authorization|x-auth-token|set-cookie|proxy-authorization)$/i;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers || {})) {
      if (DROP.test(k)) { headers[k] = '(已隐藏)'; continue; }
      headers[k] = String(v).slice(0, 200);
    }
    return json(res, 200, {
      ip: clientIp(req),
      socket: normalizeIp((req.socket && req.socket.remoteAddress) || ''),
      trustProxy: TRUST_PROXY,
      ipHeader: IP_HEADER || '(未配置)',
      suspectIps: ['x-real-ip', 'x-client-ip', 'true-client-ip', 'cf-connecting-ip',
        'x-cluster-client-ip', 'fastly-client-ip', 'x-forwarded-for', 'x-forwarded-host']
        .filter((h) => req.headers[h])
        .map((h) => ({ header: h, value: String(req.headers[h]).slice(0, 80), usable: usableIp(req.headers[h]) || '' })),
      headers
    });
  }

  return json(res, 404, { error: '接口不存在' });
}

/* ------------------------------------------------------------------ */
/* 服务器                                                               */
/* ------------------------------------------------------------------ */

/* 最后一道保险：漏网的异常 / 未处理的 Promise 只记日志，不让进程直接退出。
   对小站来说「被一个畸形请求打挂」比「带病运行」更糟；数据都同步落盘成 JSON，不会因不退出而丢。
   注意：正常业务错误必须在 handler 里 try/catch 处理掉，这里只是兜底，不该被依赖。 */
process.on('uncaughtException', (e) => console.error('[uncaught]', (e && e.stack) || e));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', (e && e.stack) || e));

const server = http.createServer(async (req, res) => {
  // json()/安全头需要拿到 req（判断 HTTPS、来源），挂到 res 上
  res._req = req;

  /* 第一道闸：在途并发。放在最前面，连 URL 解析都不做 ——
     被灌的时候最贵的东西是「让每个请求都跑完整条处理链路」。 */
  const leave = enterDoor(req);
  if (!leave) return tooBusy(res, 3);
  res.once('close', leave);   // 正常结束/客户端断开都会触发，名额一定还回去

  /* req.url 以 // 开头时（如 `GET //`），new URL 会把它当成「协议相对地址」直接抛
     ERR_INVALID_URL。以前这段写在 try 外面 → 一个 GET // 就能把整个进程打挂（DoS）。
     现在：先把开头的连续斜杠压成一个，解析仍失败就回 400，绝不让异常逃出去。 */
  let u;
  let pathname = '/';
  try {
    u = new URL(String(req.url || '/').replace(/^\/+/, '/'), 'http://localhost');
    pathname = u.pathname;
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('400 Bad Request');
  }
  /* 已封禁的 IP 在解析完路径后立刻打回：不查库、不走业务、不进静态服务。
     仍然记一条访问事件 —— 控制台要能看到「他还在打，只是打不进来」。 */
  const _t0 = Date.now();
  const _ip = clientIp(req);
  const _net = netOf(_ip);
  /* 先看单个 IP，再看它所在的 /24 段。段封是为了对付「换出口 IP」的采集：
     手机流量的出口在同一个 /24 里跳，封单个 IP 追不上，封整段才拦得住。 */
  const _blk = blockedEntry(_ip) || (_net ? blockedEntry(_net) : null);
  if (_blk) {
    _blk.hits = (_blk.hits || 0) + 1;
    /* 例外一：自救通道。
       被封的地址必须还能「拿验证码」和「登录」—— 否则管理员一旦被封，
       登录接口也打不进来，拿不到会话就进不去 /ops，而解封按钮只在 /ops 里，
       于是形成一条解不开的死锁（这个坑我已经踩过一次：整个站点对站长失联）。
       放行这两种请求的风险可控：登录本来就有验证码 + 限流 + 错 8 次锁号，
       而且登录成功只有管理员（rank>=2）才会自动解封自己的地址。 */
    let _pass = (pathname === '/api/auth/login' || pathname === '/api/captcha');
    /* 例外二：管理员即便自己也被封了，也一定要能进控制台解封。
       代价极小：要走这条路必须先有一个有效的管理员会话。 */
    if (!_pass && (pathname.startsWith('/api/ops/') || pathname === '/ops' || pathname === '/ops/'
      || pathname.startsWith('/ops.'))) {
      const opu = currentUser(req);
      _pass = !!(opu && rankOf(opu) >= 2);
    }
    if (!_pass) {
      noteAccess(req, pathname, 403, 0);
      return opsBlockedReply(res, pathname, _blk);
    }
  }
  try {
    if (pathname.startsWith('/api/')) {
      /* 第二道闸：进程已经喘不过气（CPU 被打满）时，只放行「我是谁」这一个
         最轻的接口，其余回 503。这叫「有损降级」——牺牲部分请求的体验，
         换整个服务不雪崩。不加这道，所有人一起卡到超时。
         安全控制台（/api/ops/）必须放行：正被攻击时恰恰是运维唯一要用的东西。 */
      if (overloaded && pathname !== '/api/me' && !pathname.startsWith('/api/ops/')) {
        return tooBusy(res, 5);
      }
      await handleApi(req, res, pathname, u);
    } else {
      /* 安全控制台只给管理员：html / js / css 一起挡，未登录连页面源码都拿不到 */
      if (pathname === '/ops' || pathname === '/ops/' || pathname.startsWith('/ops.')) {
        const opu = currentUser(req);
        if (!opu || rankOf(opu) < 2) return opsDenied(res);
        if (pathname === '/ops' || pathname === '/ops/') pathname = '/ops.html';
      }
      /* 静态资源限流：阈值给得很宽（一次打开首页约 10~14 个资源请求），
         只为拦住「单个 IP 死循环刷同一个文件」，不会误伤正常浏览与 NAT 共用出口。 */
      if (!rateLimit('static:' + clientIp(req), 1800, 60 * 1000)) {
        res.setHeader('Retry-After', '20');
        res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('429 Too Many Requests');
      }
      await serveStatic(req, res, pathname);
    }
  } catch (e) {
    if (!res.headersSent) {
      // 业务上可预期的错误（请求体过大、JSON 格式错）按状态码回，
      // 剩下的才当 500 —— 而且不把内部异常信息回给客户端（防泄露路径/实现细节）
      const code = Number(e && e.status) || 0;
      if (code >= 400 && code < 500) {
        json(res, code, { error: (e && e.message) || '请求不合法' });
      } else {
        console.error('[500]', pathname, e && e.message);
        json(res, 500, { error: '服务器开小差了，请稍后再试' });
      }
    }
    else res.end();
  } finally {
    // 行为画像 / 访问流水：放在 finally 里，异常路径也照样计数
    noteAccess(req, pathname, res.statusCode, Date.now() - _t0);
  }
});

/* ---- 抗慢速攻击（Slowloris）----
   默认 headersTimeout 是 60s：攻击者开几千个连接、每秒只发一个字节，
   就能把连接数占满。收紧到 20s 收不完请求头直接断。
   requestTimeout 给到 120s：本机 Ollama 冷启动要 58s，别把正常请求切了。 */
server.headersTimeout = 20 * 1000;
server.requestTimeout = 120 * 1000;
server.keepAliveTimeout = 65 * 1000;
server.maxHeadersCount = 80;
server.maxRequestsPerSocket = 0;

/* 连接总数上限。前面有平台反向代理时，真正连进来的是代理的连接池，
   正常也就几条到几十条；600 是给「代理回源暴增」留的余量。
   到了上限 Node 会直接丢弃新连接 —— 比收进来再慢慢排队更安全（不攒内存）。 */
server.maxConnections = 600;

/* 畸形请求（非法 HTTP、超长头）由 Node 自己回 400 并断开。
   这里只补一句日志，别把原始字节打出来（可能被用来注入日志）。 */
server.on('clientError', (err, socket) => {
  if (socket.writable && !socket.destroyed) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  } else if (!socket.destroyed) {
    socket.destroy();
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  🍳  饭圈 · 好好做饭的人都在这里');
  console.log('  ──────────────────────────────────');
  console.log('  监听       ' + HOST + ':' + PORT);
  console.log('  用户 ' + db.users.length + ' · 帖子 ' + db.posts.length +
    ' · 待审核 ' + db.posts.filter((p) => p.status === 'pending').length);
  // 不再打印任何账号口令（日志可能被平台留存/被他人看到）
  console.log('');
  aiWarmup();
});

process.on('SIGINT', () => { saveNow(); process.exit(0); });
process.on('SIGTERM', () => { saveNow(); process.exit(0); });
