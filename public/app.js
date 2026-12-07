/* =========================================================
   饭圈 · 前端 SPA
   首页/关注/热门 · 发帖 · 互动 · 关注 · 通知 · 举报 · 审核中心 · 用户管理
   ========================================================= */

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

const AV_COLORS = ['#ff8140', '#ff5c39', '#f0a020', '#34c759', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6'];

const REPORT_REASONS = ['广告营销', '不实内容', '人身攻击', '抄袭搬运', '与美食无关', '其他'];

/* 驳回理由不让人自由发挥：口径统一了，作者收到的理由才一致，
   对外也说得清「什么会被驳回」。点一下填进输入框，还能接着补一句。 */
const REJECT_REASONS = ['广告引流', '抄袭搬运', '步骤没法照着做', '危险做法', '与美食无关', '人身攻击'];

/* 有风险的菜不一刀切删：审核员放行时可以挂一句提醒，详情页会显示成黄条。
   文案固定，别让每个人写一句——读者看到的应该是同一个口径。 */
const RISK_NOTE_TEXT = '这道菜有安全风险（生食 / 半熟 / 野采等），做之前先查清做法和风险；别做给小孩、孕妇和肠胃弱的人吃。';

const state = {
  me: null,
  token: '',
  route: { name: 'feed', id: '' },
  postFrom: '',          // 进详情页之前在哪，用来让「返回」回到原页面
  userFrom: '',          // 进别人主页之前在哪（信息流 / 热门 / 搜索），返回时回原页
  data: {},
  // 最近访问过的页（{hash,label}，新的在前）。问题反馈靠它说「问题出在哪一页」，
  // 见 TRAIL_SKIP 那段注释：绝不能记反馈页自己。
  pageTrail: [],
  fbPage: '',            // 反馈里手选的页面 hash，''=跟最新一页，'none'=不带
  fbText: '',            // 反馈正文草稿：切换「问题出在」时整页重绘也不丢字
  fbImages: [],          // 反馈里已经传好的截图（/uploads/...），最多 3 张
  fbUploading: 0,        // 正在传的张数，用来显示「x 张上传中」并挡住提前提交
  // 主页的页签：饭帖 / 相册 / 收藏（收藏只有自己主页有；切换只重画列表，不重新拉数据）
  profileTab: 'posts',
  draft: '',
  draftImages: [],
  upload: null,          // 正在上传时：{ done, total }，用来显示「上传中 x/y」
  uploadFailed: 0,       // 本批选图里没传成功的张数（坏图 / 格式不支持），用来明确告知
  // AI 小饭（发帖助手）：一次只在当前发布框里展开，不跨页保留
  ai: { open: false, loading: false, text: '', tags: [], err: '', n: 0, provider: '', slow: false, src: '', cmp: false },
  aiUsed: false,         // 本次草稿用过 AI，发布时带给后端打「AI 辅助」标
  // AI 维护中的静默期：后端回 AI_MAINTENANCE 后 60 秒内不再自动预拆/预请求，
  // 免得每点开一条帖子都白打一次接口、等一次失败
  aiDownUntil: 0,
  // 做饭模式：全屏覆盖层，挂在 body 下的 #cook-root，不参与 #app 重绘
  cook: {
    open: false, loading: false, err: '', postId: 0, dish: '', provider: '', approx: false,
    steps: [], i: 0, done: false,
    timerEnd: 0, timerSec: 0, timerDone: false, timerLeft: 0, timerPaused: false, timerLeft: 0, timerPaused: false,
    askOpen: false, asking: false, draftQ: '', answer: '', answerProvider: '', askErr: ''
  },
  keyword: '',            // 当前搜索结果对应的关键词（来自路由，或搜索页里边打边搜时同步过来）
  searchBox: '',          // 顶栏搜索框里正在输入的文字；和 keyword 分开，免得别处重绘时把打了一半的字清掉
  homeTab: 'feed',
  reviewTab: 'pending',
  creatorRange: 7,       // 监控中心趋势图的天数（7 / 30）
  actTab: 'all',         // 活动中心筛选：all / open（只看得上能报名的）
  actDraft: null,        // 发布/编辑活动的表单草稿；换页关弹窗时一起清掉
  actBusy: false,        // 报名 / 保存进行中，挡连点
  creatorMetric: 'v',    // 趋势图看哪个指标：浏览 / 点赞 / 评论 / 收藏
  reviewMode: 'posts',
  authTab: 'login',
  captcha: { id: '', img: '' },   // 登录验证码：{ id 给后端对账, img 是 data-URI 的 PNG 图 }
  cmtSort: 'hot',        // 评论区排序：hot 最热 / new 最新（B 站那两个页签）
  cmtOpen: {},           // 楼中楼展开到「全部」的楼层 id -> true
  replyTo: null,         // 正在回复哪条评论 { pid, cid }；为 null 就是发新评论
  gotoCmt: 0,            // 从信息流点「评论 N」进来时要滚到评论区的那条帖子 id
  cmtSending: false,     // 评论发送中，挡连点
  loading: false,
  list: { scope: 'feed', userId: 0, offset: 0, hasMore: false, total: 0, loadingMore: false },
  notes: [],
  notesLoaded: false,    // 通知列表是否已经拉过一次；没拉过就别写「还没有收到消息」
  noteOpen: false,
  modal: null,
  suggest: [],
  editAvatar: '',
  editFrame: '',         // 编辑资料页里选中的头像框（'' = 不戴），点一下即时保存
  msgDraft: '',
  msgQuote: null,        // 正在引用的消息 {id, content, nickname, mine} —— 发送时带 quoteId
  msgMenu: 0,            // 当前打开操作菜单的消息 id（长按/点「⋯」弹出：撤回/删除/引用）
  groupPick: [],         // 建群弹窗里已勾选的成员 id
  groupName: ''          // 建群弹窗里的群名称草稿
};

/* ---------------------- 深浅色 ----------------------
   三种状态：没存过（''）= 跟随系统；'light' / 'dark' = 用户手动选的。
   首帧由 CSS 的 @media (prefers-color-scheme: dark) 兜底，脚本只负责
   「手动选过」的那一路 —— 所以系统是深色时不会先白闪一下再变黑。 */
const THEME_KEY = 'fq_theme';
const THEME_COLOR = { light: '#ff8a3d', dark: '#111114' };

function savedTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : '';
  } catch (e) { return ''; }
}
function systemDark() {
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}
function currentTheme() {
  return savedTheme() || (systemDark() ? 'dark' : 'light');
}
function applyTheme(t) {
  const root = document.documentElement;
  if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t);
  else root.removeAttribute('data-theme');
  // 手机浏览器的状态栏 / 地址栏颜色跟着走，不然深色页面顶上是条白带
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLOR[t] || THEME_COLOR[currentTheme()]);
  // 安卓 App 里状态栏不听 theme-color（那是系统栏，由原生画），得显式告诉它一声；
  // 浏览器里没有 FQNative，这行静默跳过。
  try {
    const now = (t === 'light' || t === 'dark') ? t : currentTheme();
    if (window.FQNative && window.FQNative.setTheme) window.FQNative.setTheme(now);
  } catch (e) { /* 老内核/无桥接：忽略 */ }
}
function themeBtnHtml() {
  const dark = currentTheme() === 'dark';
  return '<button class="bell theme-btn" data-action="theme-toggle" title="' +
    (dark ? '切到浅色' : '切到深色') + '" aria-label="切换深浅色">' +
    icon(dark ? 'sun' : 'moon') + '</button>';
}
function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
  applyTheme(next);
  // 只换图标和提示，不整页 render —— 整页重绘会打断正在打的字
  const dark = next === 'dark';
  $$('.theme-btn').forEach((b) => {
    b.innerHTML = icon(dark ? 'sun' : 'moon');
    b.setAttribute('title', dark ? '切到浅色' : '切到深色');
  });
  toast(dark ? '深色模式已开' : '浅色模式已开', 'ok', 'check');
}

applyTheme(savedTheme());   // 脚本在 body 末尾，这行执行时 <html> 一定已存在

/* 跟随系统的时候，系统在深浅之间切：页面靠 CSS 的 @media 自己就变了，
   但 theme-color 和 App 的状态栏不会跟着动 —— 所以补一个监听。
   手动选过 light/dark 就不理系统（savedTheme() 有值）。 */
(function watchSystemTheme() {
  if (!window.matchMedia) return;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const on = () => { if (!savedTheme()) applyTheme(''); };
  if (mq.addEventListener) mq.addEventListener('change', on);
  else if (mq.addListener) mq.addListener(on);
})();

/* ---------------------- 基础工具 ---------------------- */

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function timeAgo(ts) {
  const d = Date.now() - Number(ts || 0);
  if (d < 0) return '刚刚';
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  if (d < 7 * 86400000) return Math.floor(d / 86400000) + ' 天前';
  const dt = new Date(Number(ts));
  return (dt.getMonth() + 1) + '月' + dt.getDate() + '日';
}

/* 浏览量这类数字：一万以下照实给，一万以上「1.2万」，一亿「1.0亿」。
   抖音那种口播式的「播放量 12.3w」就是这个意思 —— 位数太多反而看不清量级。 */
function fmtCnt(n) {
  n = Math.max(0, Math.round(Number(n) || 0));
  if (n < 10000) return String(n);
  if (n < 100000000) {
    const v = n / 10000;
    return (v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, '')) + '万';
  }
  return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
}

function richText(s) {
  let out = esc(s);
  out = out.replace(/#([^#\s]{1,20})#/g, '<span class="tag">#$1#</span>');
  out = out.replace(/(^|[\s(])@([a-zA-Z0-9_]{3,20})/g, '$1<span class="mention">@$2</span>');
  out = out.replace(/\n/g, '<br>');
  return out;
}

/* 私信用：HH:MM 与「今天 / 昨天 / M月D日」 */
function hhmm(ts) {
  const d = new Date(Number(ts) || 0);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function dayLabel(ts) {
  const d = new Date(Number(ts) || 0);
  const now = new Date();
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, now)) return '今天';
  const y = new Date(now.getTime() - 86400000);
  if (sameDay(d, y)) return '昨天';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

function avatarHtml(u, size) {
  // size 传 0 → 不输出内联宽高，交给 CSS 定（个人主页头像要按断点变 76/64，内联会压死媒体查询）
  if (size == null) size = 44;
  if (!u) u = { id: 0, nickname: '?' };
  const box = size ? 'width:' + size + 'px;height:' + size + 'px' : '';
  // 头像框：真图相框（public/frames/<key>.webp），key 只认纯小写，后端也是白名单。
  // 框层是绝对定位的伪元素，真实倍数 --fit = 1/洞占比（1.47~2.48），写在 style.css。
  // 这里只给「上限」--fsmax = 这个尺寸的容器物理上能放多大框（超了会被容器切边）：
  //   · ≤26px（搜索建议/分享卡片）1.45 —— 这两处一行只有 40 多高；
  //   · 27~50px（帖子头/私信列表/通知）1.75 —— 原来是 2.0：44px 头像会被罩到
  //     88px，框比人还抢眼（2026-11-12 用户反馈「发帖那里头像不美观」）；
  //   · >50px（编辑页大预览）2.6 —— 主页 size=0，由 style.css 给 2.15。
  // CSS 取 min(--fit, --fsmax)：装得下就完整露出整幅框；实在装不下才压内圈，
  // 但外轮廓不会被切（「装饰被裁一半」是图片生成阶段的问题，已修）。
  const frame = /^[a-z]{3,12}$/.test(u.frame || '') ? u.frame : '';
  const fs = size ? (size <= 26 ? 1.45 : size <= 50 ? 1.75 : 2.6) : 0;
  const fv = frame && fs ? '--fsmax:' + fs + ';' : '';
  const fc = frame ? ' pf-' + frame : '';
  if (u.avatar) {
    return '<span class="avatar' + fc + '" style="' + fv + box + '">' +
      '<img src="' + esc(u.avatar) + '" alt="" loading="lazy"></span>';
  }
  const c = AV_COLORS[Math.abs(Number(u.id) || 0) % AV_COLORS.length];
  const ch = String(u.nickname || '?').slice(0, 1);
  return '<span class="avatar txt' + fc + '" style="--av:' + c + ';' + fv + box +
    (size ? ';font-size:' + Math.round(size * 0.42) + 'px' : '') + '">' + esc(ch) + '</span>';
}

/* =========================================================
   图标系统 · 全部手绘
   ---------------------------------------------------------
   一律 24×24 viewBox、粗描边（2.3）、圆头圆角 —— 跟 Q 版「粗描边 + 大圆角」
   是同一套线条语言，所以放在卡片/按钮里不会打架。
   描边用 currentColor：父级改颜色（比如导航选中变白、点赞变红）图标自动跟。
   尺寸用 em，所以原有的 font-size 规则（.nav-icon 17px / .act .ico 14px…）
   不用改就能继续控制大小。
   ========================================================= */
const ICON_PATHS = {
  /* 导航 */
  home: '<path d="M3.6 10.4 12 3.6l8.4 6.8"/><path d="M5.7 9.2v9.4a1.7 1.7 0 0 0 1.7 1.7h9.2a1.7 1.7 0 0 0 1.7-1.7V9.2"/><path d="M9.9 20.3v-5.3h4.2v5.3"/>',
  fire: '<path d="M12 21.4c3.7 0 6.2-2.5 6.2-5.8 0-4.3-4.7-6.4-6.2-12.6-1.5 6.2-6.2 8.3-6.2 12.6 0 3.3 2.5 5.8 6.2 5.8Z"/><path d="M12 21.4c1.9 0 3.3-1.4 3.3-3.2 0-2.1-2.1-3.1-3.3-5.6-1.2 2.5-3.3 3.5-3.3 5.6 0 1.8 1.4 3.2 3.3 3.2Z"/>',
  users: '<circle cx="9.3" cy="8.6" r="3.3"/><path d="M3.4 19.9c0-3.1 2.6-5.2 5.9-5.2s5.9 2.1 5.9 5.2"/><circle cx="17.3" cy="9.8" r="2.5"/><path d="M17.2 14.9c2.1.3 3.5 1.9 3.6 5"/>',
  user: '<circle cx="12" cy="8.4" r="3.7"/><path d="M4.9 20.3c0-3.6 3.2-6.2 7.1-6.2s7.1 2.6 7.1 6.2"/>',
  chat: '<path d="M20.4 11.6c0 3.9-3.7 7.1-8.3 7.1-1 0-1.9-.1-2.8-.4l-4.9 1.8 1.4-3.4a6.7 6.7 0 0 1-2-5.1c0-3.9 3.7-7.1 8.3-7.1s8.3 3.2 8.3 7.1Z"/><circle cx="8.6" cy="11.6" r="1.15" fill="currentColor" stroke="none"/><circle cx="12" cy="11.6" r="1.15" fill="currentColor" stroke="none"/><circle cx="15.4" cy="11.6" r="1.15" fill="currentColor" stroke="none"/>',
  bell: '<path d="M12 3.4c-3.3 0-5.5 2.5-5.5 5.7 0 4.1-1.7 5.3-1.7 5.3h14.4s-1.7-1.2-1.7-5.3c0-3.2-2.2-5.7-5.5-5.7Z"/><path d="M9.9 17.6a2.1 2.1 0 0 0 4.2 0"/>',
  shield: '<path d="M12 3.2 5 6.1v5.7c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6.1L12 3.2Z"/><path d="M9.1 11.9l2.1 2.1 3.8-4.1"/>',
  back: '<path d="M14.8 4.8 7.6 12l7.2 7.2"/>',
  chev: '<path d="M9.6 4.8 16.8 12l-7.2 7.2"/>',
  search: '<circle cx="10.7" cy="10.7" r="6"/><path d="M15.1 15.1 20 20"/>',

  /* AI 小饭 */
  spark: '<path d="M11 3.6 12.7 8.9 18 10.6 12.7 12.3 11 17.6 9.3 12.3 4 10.6 9.3 8.9Z"/><path d="M17.8 14.6l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8Z"/>',
  volume: '<path d="M4.6 9.5h3.1l4.5-3.7v12.4l-4.5-3.7H4.6z"/><path d="M15.3 9.3a3.8 3.8 0 0 1 0 5.4"/><path d="M17.7 6.8a7.3 7.3 0 0 1 0 10.4"/>',

  /* 侧栏卡片 */
  chart: '<path d="M4 20.3h16"/><rect x="5.8" y="11.6" width="3.6" height="6.8" rx="1.3"/><rect x="10.2" y="7.4" width="3.6" height="11" rx="1.3"/><rect x="14.6" y="10" width="3.6" height="8.4" rx="1.3"/>',
  chef: '<path d="M8.4 5.3a3.7 3.7 0 0 1 7.2 0 3.4 3.4 0 0 1 2.7 3.3 3.3 3.3 0 0 1-2.3 3.1v1.6H8v-1.6a3.3 3.3 0 0 1-2.3-3.1 3.4 3.4 0 0 1 2.7-3.3Z"/><path d="M8 13.3h8v4H8z"/><path d="M6.6 20.9h10.8"/>',

  /* 发帖 / 编辑 */
  pen: '<path d="M4.2 20.3h15.6"/><path d="M15.7 4.4l4 4-9.9 9.9-3.5.9-.9-3.5 10.3-10.3Z"/><path d="M13.6 6.5l4 4"/>',
  pencil: '<path d="M16.5 4.5 19.5 7.5 8.7 18.3l-4 .8.8-4L16.5 4.5Z"/><path d="M14.3 6.7 17.3 9.7"/><path d="M4.7 15.1 8.9 19.3"/>',
  image: '<rect x="3.6" y="5.6" width="16.8" height="12.8" rx="2.6"/><circle cx="8.9" cy="10.4" r="1.7"/><path d="M4.2 16.6 9.2 12.4l3.2 2.7 2.9-2.3 4.5 3.8"/>',
  pan: '<circle cx="10.4" cy="13.6" r="6.6"/><path d="M15.3 8.7 20.6 3.4"/>',
  calendar: '<rect x="3.8" y="5.4" width="16.4" height="14.8" rx="2.4"/><path d="M3.8 10h16.4M8.2 3.4v3.6M15.8 3.4v3.6"/>',
  lock: '<rect x="4.9" y="10.2" width="14.2" height="10.2" rx="2.4"/><path d="M8.3 10.2V7.9a3.7 3.7 0 0 1 7.4 0v2.3"/><path d="M12 14.2v2.6"/>',
  clipboard: '<path d="M9 6.9h6a1.9 1.9 0 0 1 1.9 1.9v9.8a1.9 1.9 0 0 1-1.9 1.9H9a1.9 1.9 0 0 1-1.9-1.9V8.8A1.9 1.9 0 0 1 9 6.9Z"/><rect x="9.5" y="3.3" width="5" height="3.6" rx="1.3"/><path d="M9.8 13.4l1.9 1.9 3.4-3.7"/>',
  medal: '<circle cx="12" cy="15.2" r="4.9"/><path d="M8.4 10.9 6.2 3.4l3.3 1.4L12 2.2l2.5 2.6 3.3-1.4-2.2 7.5"/>',
  'medal-fill': '<circle cx="12" cy="15.2" r="4.9" fill="currentColor"/><path d="M8.4 10.9 6.2 3.4l3.3 1.4L12 2.2l2.5 2.6 3.3-1.4-2.2 7.5"/>',

  /* 互动 */
  repost: '<path d="M8.6 3.4 5.6 6.4 8.6 9.4"/><path d="M5.6 6.4h9.2a1.8 1.8 0 0 1 1.8 1.8v4.2"/><path d="M15.4 14.4 18.4 17.4 15.4 20.4"/><path d="M18.4 17.4H9.2a1.8 1.8 0 0 1-1.8-1.8V7.6"/>',
  comment: '<path d="M20.2 11.4c0 3.8-3.7 6.9-8.2 6.9-1 0-2-.2-2.9-.5l-4.8 1.8 1.4-3.4a6.5 6.5 0 0 1-2-4.8c0-3.8 3.7-6.9 8.3-6.9s8.2 3.1 8.2 6.9Z"/>',
  heart: '<path d="M12 20.4S3.5 15.2 3.5 9.5a4.7 4.7 0 0 1 4.7-4.7c1.6 0 3 .8 3.8 2.2a4.6 4.6 0 0 1 3.8-2.2 4.7 4.7 0 0 1 4.7 4.7c0 5.7-8.5 10.9-8.5 10.9Z"/>',
  'heart-fill': '<path d="M12 20.4S3.5 15.2 3.5 9.5a4.7 4.7 0 0 1 4.7-4.7c1.6 0 3 .8 3.8 2.2a4.6 4.6 0 0 1 3.8-2.2 4.7 4.7 0 0 1 4.7 4.7c0 5.7-8.5 10.9-8.5 10.9Z" fill="currentColor"/>',
  star: '<path d="M12 4.1l2.6 5.2 5.7.8-4.1 4 1 5.7-5.2-2.7-5.2 2.7 1-5.7-4.1-4 5.7-.8L12 4.1Z"/>',
  'star-fill': '<path d="M12 4.1l2.6 5.2 5.7.8-4.1 4 1 5.7-5.2-2.7-5.2 2.7 1-5.7-4.1-4 5.7-.8L12 4.1Z" fill="currentColor"/>',
  trash: '<path d="M4.8 6.9h14.4"/><path d="M9.5 6.9V5.3A1.5 1.5 0 0 1 11 3.8h2a1.5 1.5 0 0 1 1.5 1.5v1.6"/><path d="M6.7 6.9l.9 12.1a1.7 1.7 0 0 0 1.7 1.6h5.4a1.7 1.7 0 0 0 1.7-1.6l.9-12.1"/><path d="M10.4 11v5.6M13.6 11v5.6"/>',
  flag: '<path d="M6.1 20.7V4"/><path d="M6.1 5h10.7l-2 3.3 2 3.3H6.1"/>',
  /* 举报：感叹号（抖音举报键那一路视觉）。
     原来用一面小旗子，跟「收藏/评优」这些奖章类图标撞在一起，
     用户认不出这是「这里有问题」。圆圈里的感叹号没有歧义。 */
  alert: '<circle cx="12" cy="12" r="8.4"/><path d="M12 7.5v5.1"/><circle cx="12" cy="16.2" r="1.05" fill="currentColor" stroke="none"/>',
  sofa: '<path d="M4 12.4V9.2a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v3.2"/><path d="M2.9 12.4h18.2v4.4a2 2 0 0 1-2 2H4.9a2 2 0 0 1-2-2v-4.4Z"/><path d="M7.6 12.4v6.4M16.4 12.4v6.4"/>',
  wave: '<path d="M8.4 11.6V6.9a1.5 1.5 0 0 1 3 0"/><path d="M11.4 10.4V4.8a1.5 1.5 0 0 1 3 0v5.6"/><path d="M14.4 10.9V6.4a1.5 1.5 0 0 1 3 0v7.3c0 3.7-2.8 6.8-6.6 6.8-3.5 0-6.3-2.5-6.3-6.2V9.9a1.5 1.5 0 0 1 3 0v1.7"/>',

  /* 状态 */
  clock: '<circle cx="12" cy="12" r="8.3"/><path d="M12 7.4V12l3.2 2"/>',
  eye: '<path d="M2.4 12S5.9 5.6 12 5.6 21.6 12 21.6 12 18.1 18.4 12 18.4 2.4 12 2.4 12Z"/><circle cx="12" cy="12" r="2.9"/>',
  check: '<path d="M5 12.6 9.6 17.2 19 7.6"/>',
  cross: '<path d="M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6"/>',
  ban: '<circle cx="12" cy="12" r="8.2"/><path d="M6.3 6.3 17.7 17.7"/>',
  inbox: '<path d="M3.8 12.8 6.9 5.6h10.2l3.1 7.2v5.6a1.8 1.8 0 0 1-1.8 1.8H5.6a1.8 1.8 0 0 1-1.8-1.8v-5.6Z"/><path d="M3.8 12.8h4.9l1.2 2.5h4.2l1.2-2.5h4.9"/>',
  warn: '<path d="M12 4.4 20.9 19.7H3.1L12 4.4Z"/><path d="M12 10.2v4.2"/><circle cx="12" cy="17.4" r="1" fill="currentColor" stroke="none"/>',
  at: '<circle cx="12" cy="12" r="3.6"/><path d="M15.6 12v1.7a2.6 2.6 0 0 0 5.2 0V12a8.8 8.8 0 1 0-3.5 7"/>',
  moon: '<path d="M20.3 14.3A8.4 8.4 0 0 1 9.7 3.7 8.6 8.6 0 1 0 20.3 14.3Z"/>',
  sun: '<circle cx="12" cy="12" r="4.1"/><path d="M12 2.8v2.1M12 19.1v2.1M4.5 4.5l1.5 1.5M18 18l1.5 1.5M2.8 12h2.1M19.1 12h2.1M4.5 19.5 6 18M18 6l1.5-1.5"/>'
};

function icon(name, cls) {
  const p = ICON_PATHS[name];
  if (!p) return '';
  return '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true"' +
    ' fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">' +
    p + '</svg>';
}

/* Q 版食材插画素材（有填充、非图标笔触）。
   以前首页会飘三张（番茄 / 胡萝卜 / 煎蛋锅）当浮动装饰，现已去掉——
   这些食材现在只出现在整页背景墙纸里。素材留在这里备用。 */
const FOOD_ART = {
  tomato: '<circle cx="32" cy="37" r="20" fill="#ff6b6b" stroke="#40291b" stroke-width="3.2"/><path d="M32 18c-2.2-4.6-5.6-6.4-10.4-6.4 1 4.2 2.6 6.6 5.4 8.2" fill="#6fcf7f" stroke="#40291b" stroke-width="3" stroke-linejoin="round"/><path d="M32 18c2.2-4.6 5.6-6.4 10.4-6.4-1 4.2-2.6 6.6-5.4 8.2" fill="#6fcf7f" stroke="#40291b" stroke-width="3" stroke-linejoin="round"/><path d="M32 17.2v-5" stroke="#40291b" stroke-width="3.2" stroke-linecap="round"/>',
  carrot: '<path d="M31 22c1.6 0 3.4 1.4 3.4 3.4 0 3.4-4.4 9.4-8.6 15.4-2 2.8-3.4 4.6-4.8 4.6-2 0-3.6-1.6-3.6-3.4 0-1.4 1.2-3 3.6-5.6C26 32 27.6 26.8 28.4 24c.5-1.5 1.2-2 2.6-2Z" fill="#ff8a3d" stroke="#40291b" stroke-width="3.2" stroke-linejoin="round"/><path d="M31.6 21.6c-.6-3.2-.2-5.8 1.6-8.2M30.4 22.6c-2.6-2-4.2-4-4.8-6.8M34 24.6c2.6-1.4 4.4-3 5.4-5.6" fill="none" stroke="#6fcf7f" stroke-width="3" stroke-linecap="round"/><path d="M22.6 36.4l2.2 2.2M25.8 32.2l2.2 2.2" stroke="#40291b" stroke-width="2.6" stroke-linecap="round"/>',
  pan: '<circle cx="27" cy="35" r="17" fill="#7a5c48" stroke="#40291b" stroke-width="3.2"/><circle cx="27" cy="35" r="11.5" fill="#fff8ee" stroke="#40291b" stroke-width="3"/><circle cx="27" cy="35" r="5" fill="#ffd166" stroke="#40291b" stroke-width="3"/><path d="M42 20l7.6-7.6" stroke="#40291b" stroke-width="6" stroke-linecap="round"/><path d="M42 20l7.6-7.6" stroke="#a8896f" stroke-width="3" stroke-linecap="round"/>'
};

function foodArt(name, size) {
  const p = FOOD_ART[name];
  if (!p) return '';
  const s = size || 62;
  return '<svg class="food-art" viewBox="0 0 64 64" width="' + s + '" height="' + s + '" aria-hidden="true">' + p + '</svg>';
}

function roleBadge(u) {
  if (!u) return '';
  if (u.role === 'admin') return '<span class="badge badge-admin">管理员</span>';
  if (u.role === 'reviewer') return '<span class="badge badge-reviewer">审核员</span>';
  return '';
}

function statusBadge(st) {
  if (st === 'pending') return '<span class="badge badge-pending">' + icon('clock') + '待审核</span>';
  if (st === 'approved') return '<span class="badge badge-approved">' + icon('check') + '已通过</span>';
  if (st === 'rejected') return '<span class="badge badge-rejected">' + icon('cross') + '未通过</span>';
  return '';
}

// 带图标时用 innerHTML（文字仍然 esc 过），不带图标就走 textContent，行为不变
function toast(msg, type, ico) {
  const wrap = $('#toast-wrap');
  const el = document.createElement('div');
  el.className = 'toast' + (type ? ' ' + type : '');
  if (ico && ICON_PATHS[ico]) el.innerHTML = icon(ico) + '<span>' + esc(msg) + '</span>';
  else el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => {
    el.style.transition = '.25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    setTimeout(() => el.remove(), 250);
  }, 2200);
}

async function api(path, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  let res;
  try {
    res = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      credentials: 'same-origin',   // 会话走 Cookie，浏览器自动带上
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
  } catch (e) {
    // 网络层失败（断网 / 服务暂时起不来 / 被代理拦了）：跟「接口返回错误码」要分开，
    // 否则调用方会把「没连上」误当成「业务失败」，甚至误判成未登录。
    const ne = new Error('网络连接失败，请检查网络后重试');
    ne.network = true;
    throw ne;
  }
  let data = {};
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) {
    /* 403 且响应里连 error 字段都没有 —— 这不是应用返回的，是平台网关拦下的授权页。
       最常见的原因就是授权 cookie（__wb_rsc）没下来：安卓离线包把首页也喂了本地文件时，
       那条导航没上网，网关的 Set-Cookie 就永远发不出去，于是 App 里所有 /api/* 全 403，
       验证码第一个露馅（一直空白、点刷新还是空白）。
       客户端已在启动时补 cookie，这里只负责把话说清楚，别让用户只看到「请求失败 403」。 */
    if (res.status === 403 && !data.error) {
      const ge = new Error(nativeApp()
        ? '链接授权失效，把 App 完全退出后重新打开'
        : '链接授权失效，请从官网重新进入');
      ge.status = 403;
      ge.code = 'GATEWAY_DENIED';
      ge.gateway = true;
      throw ge;
    }
    const err = new Error(data.error || ('请求失败 ' + res.status));
    err.status = res.status;
    err.code = data.code || '';
    /* 会话过期（Cookie 到期 / 被踢下线 / 换了设备）：内存里还以为自己登着，
       接口已经全部 401。不收口的话，页面会停在满屏「加载失败」上，
       用户只能手动刷新。这里统一清登录态、回登录页，登录完回原来那一页。
       用 code 判断，避开 /api/me 探测登录态时的正常 401。 */
    if (res.status === 401 && data.code === 'LOGIN_REQUIRED' && state.me) {
      state.me = null;
      toast('登录状态已过期，重新登录一下', 'err');
      go('#/login?next=' + encodeURIComponent(location.hash || '#/'));
    }
    throw err;
  }
  return data;
}

/** 带重试的启动请求：只在「网络层失败」时重试（服务冷启动/抖动），
 *  401 这类明确的业务结果立刻返回，不浪费次数。 */
async function apiRetry(path, opts, tries, delayMs) {
  tries = tries || 4;
  delayMs = delayMs || 600;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await api(path, opts); }
    catch (e) {
      lastErr = e;
      if (!e.network) throw e;            // 业务错误（如 401）直接抛，不重试
      if (i < tries - 1) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw lastErr;
}

function isMod() { return !!state.me && (state.me.role === 'reviewer' || state.me.role === 'admin'); }
function isAdmin() { return !!state.me && state.me.role === 'admin'; }

/* ---------------------- 路由 ---------------------- */

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const qi = raw.indexOf('?');
  const pathPart = qi >= 0 ? raw.slice(0, qi) : raw;
  const search = qi >= 0 ? raw.slice(qi + 1) : '';
  const parts = pathPart.split('/').filter(Boolean);
  const q = new URLSearchParams(search);
  return { name: parts[0] || 'feed', id: parts[1] || '', q };
}

/* 后退标记：backPage() 主动回退时置位，router 看到它就不更新 postFrom / userFrom。
   否则「帖子 → 作者主页 → 返回」这一趟会把 postFrom 改写成主页，
   两页互相指向，返回键变成弹球（2.39 的 bug）。
   声明放在 go 之前：go 里要清它，避免某个 back 没触发 hashchange 时标志残留。 */
let popping = false;

function go(hash) {
  popping = false;
  if (location.hash === hash) router();
  else location.hash = hash;
}

/* 返回 = 真的走浏览器历史，不是再跳一个 hash。
   用 href 跳转会把「来源」变量一路改写：A→B 之后 B 的返回指向 A、A 的返回又指向 B，
   来回弹而且历史栈越来越长（实测 history.length 2→3→4→5→6→7）。
   history.back() 只退不写，天然不会成环。
   直接打开链接 / 刷新进来时栈里没有上一页，退到调用方给的兜底页。 */
function backPage(fallback) {
  if (history.length > 1) { popping = true; history.back(); return; }
  go(fallback || '#/');
}


function listRequest() {
  const r = state.route;
  if (r.name === 'mine') return { scope: 'mine' };
  if (r.name === 'user') return { scope: 'user', userId: Number(r.id) || 0 };
  if (r.name === 'search') return { scope: 'feed', q: state.keyword };
  if (r.name === 'hot') return { scope: 'hot' };
  return { scope: state.homeTab === 'following' ? 'following' : 'feed' };
}

async function loadList(append) {
  const req = listRequest();
  state.list.scope = req.scope;
  state.list.userId = req.userId || 0;
  const offset = append ? (state.data.posts || []).length : 0;
  let url = '/api/posts?scope=' + req.scope + '&offset=' + offset + '&limit=20';
  if (req.userId) url += '&userId=' + req.userId;
  if (req.q) url += '&q=' + encodeURIComponent(req.q);
  const d = await api(url);
  state.data.posts = append ? (state.data.posts || []).concat(d.posts) : d.posts;
  state.list.offset = offset + d.posts.length;
  state.list.hasMore = d.hasMore;
  state.list.total = d.total;
}

/* 进详情页就算一次浏览。抖音的口径是「进入播放」而不是「在信息流里露过脸」，
   所以这里只挂在 #/post 上；后端对「同一个人 + 同一条」做 30 分钟去重，
   刷新页面、点返回再进来都不会重复涨。
   故意不 await：数字晚半秒到不影响阅读，别为了它卡住首屏。 */
function countView(p) {
  if (!p || !p.id) return;
  api('/api/posts/' + p.id + '/view', { method: 'POST' })
    .then((d) => {
      if (!d || typeof d.views !== 'number') return;
      p.views = d.views;
      // 列表里同一条也跟着改，返回时不用重新拉一次
      (state.data.posts || []).forEach((x) => { if (x.id === p.id) x.views = d.views; });
      // 只改数字节点，不整页重绘 —— 重绘会把正在打的评论和滚动位置一起弄丢
      $('[data-views="' + p.id + '"]').forEach((el) => { el.textContent = fmtCnt(d.views); });
    })
    .catch(() => { /* 计数失败不该影响看帖 */ });
}

async function loadHistory(append) {
  const offset = append ? (state.data.history || []).length : 0;
  const d = await api('/api/me/history?offset=' + offset + '&limit=20');
  state.data.history = append ? (state.data.history || []).concat(d.items || []) : (d.items || []);
  state.data.historyTotal = d.total || 0;
  state.data.historyMore = !!d.hasMore;
}

async function loadCreator() {
  const sort = state.creatorSort || 'views';
  state.data.creator = await api('/api/me/creator?sort=' + encodeURIComponent(sort));
}

async function loadNotes() {
  if (!state.me) { state.notes = []; state.data.unread = 0; return; }
  try {
    const d = await api('/api/notifications');
    state.notes = d.notifications;
    state.data.unread = d.unread;
    state.notesLoaded = true;
  } catch (e) { /* ignore */ }
}

/* ---------------------- 私信 ---------------------- */

async function loadConversations() {
  if (!state.me) { state.data.conversations = []; return; }
  const d = await api('/api/conversations');
  state.data.conversations = d.conversations || [];
  state.data.unreadMsgs = d.unread || 0;
  updateMsgBadge();
}

// 只拉未读数（顶栏 / 侧栏小红点用；不必把整个会话列表拖下来）
async function loadUnreadMsgs() {
  if (!state.me) { state.data.unreadMsgs = 0; updateMsgBadge(); return; }
  try {
    const d = await api('/api/messages/unread');
    state.data.unreadMsgs = d.unread || 0;
  } catch (e) { /* ignore */ }
  updateMsgBadge();
}

async function openThreadLoad(threadId) {
  if (!threadId || !state.me) return;
  if (isGroupId(threadId)) {
    const gid = Number(String(threadId).slice(1)) || 0;
    const d = await api('/api/groups/' + gid + '/messages');
    state.data.thread = {
      kind: 'group',
      group: d.group,
      messages: d.messages || []
    };
  } else {
    const d = await api('/api/messages/' + threadId);
    state.data.thread = {
      kind: 'dm',
      peer: d.peer,
      relation: d.relation || '',
      messages: d.messages || []
    };
  }
  state.msgDraft = '';
  state.msgQuote = null;
  state.msgMenu = 0;
}

/* 会话 id 约定：群的会话 id 是字符串「g<群id>」，一对一就是纯数字（对方 userId）。
   用这个前缀把两种会话在同一套路由/列表里区分开。 */
function isGroupId(v) { return /^g\d+$/.test(String(v == null ? '' : v)); }
/* 当前登录用户是否在这个群里：优先用 memberIds，缺了就退回扫 members（后端两个字段都给了）。 */
function isInGroup(g) {
  if (!state.me || !g) return false;
  if (Array.isArray(g.memberIds)) return g.memberIds.includes(state.me.id);
  return Array.isArray(g.members) && g.members.some((u) => u.id === state.me.id);
}
function threadRouteId() {
  const raw = String(state.route.id || '');
  if (!raw) return '';
  if (isGroupId(raw)) return raw;
  const n = Number(raw) || 0;
  return n ? String(n) : '';
}

/* 右侧栏数据（热门话题 / 优秀饭帖）统一刷新。
   拉完只**局部替换那两张卡片**，不整页 render() —— 整页重绘会重建 DOM、
   打断正在输入的搜索框或发帖框，所以定时轮询必须走这条路。 */
async function refreshSidebar() {
  if (!state.me) return;   // 游客没有任何内容可看，不打这两个接口
  const [hot, stats] = await Promise.allSettled([api('/api/hot'), api('/api/stats')]);
  if (hot.status === 'fulfilled') state.data.hot = hot.value;
  if (stats.status === 'fulfilled') state.data.stats = stats.value;
  paintSidebar();
}

function paintSidebar() {
  const hb = $('#hot-box'); if (hb) hb.innerHTML = hotCardInner();
  const fb = $('#feat-box'); if (fb) fb.innerHTML = featuredCardInner();
}

let lastHash = '';

async function router() {
  const prevHash = lastHash;
  const hashNow = location.hash || '#/';
  lastHash = hashNow;
  const wasPop = popping;
  popping = false;
  state.route = parseHash();
  const r = state.route;
  /* 站内内容只对登录用户开放：没登录就先去登录页，并记住原来想去哪，
     登录完直接回到那一页（分享出去的帖子链接、收藏的私信都还能接上）。
     后端对游客一律 401，这里的作用只是把「一片空白的界面」换成明确的登录入口。 */
  if (!state.me && r.name !== 'login') {
    state.loading = false;
    go('#/login' + (hashNow === '#/' ? '' : '?next=' + encodeURIComponent(hashNow)));
    return;
  }
  /* 已经登录的人停在 #/login（刷新继承了上次的地址）就送回首页，
     没必要让登录着的人再看一遍登录框 */
  if (state.me && r.name === 'login') {
    state.loading = false;
    go('#/');
    return;
  }
  // 记住从哪进详情页，返回时回原页面（首页 / 热门 / 搜索 / 私信都各回各的）。
  // 后退（wasPop）时不要记 —— 退回来的那一页不是「来源」，记了会让两页互相指向。
  if (!wasPop) {
    if (r.name === 'post' && prevHash && !/^#\/post\//.test(prevHash)) state.postFrom = prevHash;
    // 别人主页同理：点作者头像进来的，返回要回原来那条信息流，而不是回首页
    if (r.name === 'user' && prevHash && !/^#\/user\//.test(prevHash)) state.userFrom = prevHash;
  }
  // 换页时收掉所有浮层（弹窗 / 通知面板 / @补全），避免盖在新页面上
  state.modal = null;
  state.noteOpen = false;
  state.replyTo = null;                  // 换页时收起「回复某条评论」的输入框
  // 做饭模式是全屏独立层，不跟着 #app 重绘走，换页必须显式关掉
  if (state.cook.open) closeCook();
  // AI 面板也跟着收：草稿留在 state.draft，换页不该挂着一个上一页生成的面板
  state.ai.open = false;
  hideSuggest();
  stopMsgPoll();
  stopCreatorPoll();   // 离开监控中心就停掉 20 秒一轮的实时刷新，别在后台白请求
  // #/notifications 不是独立页面（通知是浮层），统一回到首页
  if (r.name === 'notifications') { state.loading = false; go('#/'); return; }
  // 收藏已经是主页的第三个页签，旧链接 #/favs 一律转到那儿，别留两套入口
  if (r.name === 'favs') { state.loading = false; go('#/mine?tab=favs'); return; }
  /* 记住最近几页（2.48.1）：反馈要回答「问题出在哪一页」。
     ⚠️ 不能把反馈页自己记进来 —— 表单住在 #/edit，记了它，管理员看到的永远
     是「提交位置 #/edit」。所以 edit / login / review 三个入口页跳过。 */
  if (!TRAIL_SKIP[r.name]) {
    const item = { hash: hashNow, label: PAGE_NAME[r.name] || '页面' };
    const trail = (state.pageTrail || []).filter((x) => x.hash !== item.hash);
    trail.unshift(item);
    if (trail.length > 5) trail.length = 5;
    state.pageTrail = trail;
    state.fbPage = '';                 // 换页后默认跟最新那页，之前手选的不再沿用
  }
  state.loading = true;
  // 换一个人（或回自己主页）时回到「饭帖」页签，别把上一个人的「相册」带过去；
  // 「我的收藏」已经并进主页页签，`?tab=favs` 留给旧链接和外部跳转用
  if (r.name === 'user') state.profileTab = 'posts';
  if (r.name === 'mine') {
    const t = r.q.get('tab');
    state.profileTab = t === 'favs' ? 'favs' : (t === 'photos' ? 'photos' : 'posts');
  }
  // 搜索页的关键词来自 URL（顶部搜索框、热搜话题、分享链接都走这里）
  state.keyword = r.name === 'search' ? (r.q.get('q') || '') : '';
  // 顶栏输入框只在这两个场景回填：进搜索页带关键词、离开搜索页清空
  state.searchBox = r.name === 'search' ? state.keyword : '';
  // 首页/关注共用 feed 路由：没有 tab 参数就必须回到「推荐」，
  // 否则从 #/?tab=following 点「首页」会继续显示关注流
  if (r.name === 'feed') state.homeTab = r.q.get('tab') === 'following' ? 'following' : 'feed';
  render();

  try {
    if (r.name === 'feed' || r.name === 'hot' || r.name === 'mine' || r.name === 'user' || r.name === 'search') {
      if (r.name === 'mine' && !state.me) { state.loading = false; go('#/login'); return; }
      if (r.name === 'user' && r.id === 'me') { state.loading = false; go('#/mine'); return; }
      const jobs = [
        loadList(false),
        refreshSidebar()
      ];
      // 收藏是主页里的页签，进主页时顺手把收藏拉回来：
      // 页签上的数字要先有，切过去也不用再等一次请求
      if (r.name === 'mine') {
        jobs.push(api('/api/posts?scope=favs&limit=20').then((d) => {
          state.data.favs = d.posts || [];
          state.data.favTotal = d.total || 0;
        }));
        // 主页「关注申请」入口上的数字（私密账号才显示入口）
        jobs.push(api('/api/me').then((d) => { state.data.followReqCount = d.followRequests || 0; }));
      }
      if (r.name === 'user') {
        jobs.push(api('/api/users/' + encodeURIComponent(r.id)).then((d) => { state.data.profile = d; }));
      }
      await Promise.all(jobs);
    } else if (r.name === 'review') {
      if (!isMod()) { state.loading = false; go('#/'); return; }
      await refreshSidebar();
      await loadReview();
    } else if (r.name === 'messages') {
      if (!state.me) { state.loading = false; go('#/login'); return; }
      // 打开会话会顺带把对方发来的消息标记为已读，
      // 所以先拉聊天记录，再拉会话列表（列表里的未读数才是准的）
      const tid = r.id ? (isGroupId(r.id) ? r.id : String(Number(r.id) || 0)) : '';
      if (tid) await openThreadLoad(tid);
      await loadConversations();
      if (tid) startMsgPoll();
    } else if (r.name === 'post') {
      const d = await api('/api/posts/' + encodeURIComponent(r.id));
      state.data.post = d.post;
      prefetchCook(d.post);
      countView(d.post);
      if (state.gotoCmt === d.post.id) {
        // 从信息流点「评论 N」进来的：等这一帧画完再滚，不然 #cmt-sec 还不存在
        state.gotoCmt = 0;
        setTimeout(scrollToComments, 80);
      }
    } else if (r.name === 'history') {
      await loadHistory(false);
    } else if (r.name === 'requests') {
      if (!state.me) { state.loading = false; go('#/login'); return; }
      await loadFollowReqs();
    } else if (r.name === 'activity') {
      // #/activity 是列表，#/activity/12 是详情；id 不是数字就当列表，别去请求一个奇怪的地址
      if (r.id && /^\d+$/.test(r.id)) {
        const d = await api('/api/activities/' + r.id);
        state.data.activity = d.activity;
        state.data.actSignups = d.signups || [];
      } else {
        await loadActivities();
      }
    } else if (r.name === 'creator') {
      await loadCreator();
      startCreatorPoll();
    } else if (r.name === 'edit') {
      if (!state.me) { state.loading = false; go('#/login'); return; }
      state.editAvatar = state.me.avatar || '';
      state.editFrame = state.me.frame || '';
      // 隐私卡片上「关注申请」的待处理数字
      try {
        const dm = await api('/api/me');
        state.data.followReqCount = dm.followRequests || 0;
      } catch (e) { /* ignore */ }
      // 拉取最近一次审核员申请，决定显示「提交申请 / 等待审批 / 重新申请」
      state.data.myApp = null;
      if (state.me.role === 'user') {
        try {
          const d = await api('/api/me/apply-reviewer');
          state.data.myApp = d.application || null;
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) {
    toast(e.message, 'err');
  }

  state.loading = false;
  render();
  // 进聊天页从第一条开始读（自上而下）
  if (r.name === 'messages' && r.id) setTimeout(scrollThreadTop, 30);
}

async function loadReview() {
  if (state.reviewMode === 'posts') {
    const d = await api('/api/posts?scope=all&limit=50');
    let list = d.posts;
    if (state.reviewTab !== 'all') list = list.filter((p) => p.status === state.reviewTab);
    state.data.reviewPosts = list;
  } else if (state.reviewMode === 'reports') {
    const d = await api('/api/reports?status=open');
    state.data.reports = d.reports;
  } else if (state.reviewMode === 'apps') {
    const d = await api('/api/applications');
    state.data.apps = d.applications;
  } else if (state.reviewMode === 'users') {
    const d = await api('/api/admin/users' + (state.keyword ? '?q=' + encodeURIComponent(state.keyword) : ''));
    state.data.users = d.users;
  } else if (state.reviewMode === 'feedback') {
    const d = await api('/api/admin/feedback?status=' + (state.fbTab || 'open'));
    state.data.feedback = d.items;
    state.data.fbOpenTotal = d.openCount;
  }
}

/* ---------------------- 顶栏 / 侧栏 / 右栏 ---------------------- */

function noteItemHtml(n) {
  const actor = n.actor ? esc(n.actor.nickname) : '系统';
  const label = {
    like: '赞了你的内容', comment: '评论了你的内容', follow: '关注了你',
    mention: '在内容里提到了你', approve: '你的内容已通过审核',
    reject: '你的内容未通过审核', report: '你的举报已被处理',
    apply: '提交了审核员申请', applyResult: '你的审核员申请有结果了',
    moderation: '有需要你处理的内容',
    feature: '把你的作品选进了「优秀饭帖」',
    activity: '发布了新活动', activity_join: '报名了你的活动',
    follow_request: '申请关注你', follow_accept: '通过了你的关注申请',
    follow_reject: '拒绝了你的关注申请',
    feedback: '提交了问题反馈', feedbackReply: '你反馈的问题有回复了',
    title: '给你颁发了一个称号'
  }[n.type] || '有新消息';
  const ico = icon({
    like: 'heart-fill', comment: 'chat', follow: 'users', mention: 'at',
    approve: 'check', reject: 'ban', report: 'inbox', apply: 'clipboard',
    applyResult: 'medal', moderation: 'shield', feature: 'medal-fill',
    activity: 'calendar', activity_join: 'calendar',
    follow_request: 'users', follow_accept: 'check', follow_reject: 'ban',
    feedback: 'alert', feedbackReply: 'chat', title: 'medal-fill'
  }[n.type] || 'bell');
  // 活动类通知优先跳活动：点「报名了你的活动」却落在个人主页，等于没跳
  const href = n.activityId ? '#/activity/' + n.activityId
    : (n.postId ? '#/post/' + n.postId : (n.actor ? '#/user/' + n.actor.id : '#/'));
  return '<a class="note-item' + (n.read ? '' : ' unread') + '" href="' + href + '" data-action="note-open" data-id="' + n.id + '">' +
    '<span class="note-ico">' + ico + '</span>' +
    '<div class="note-body"><div class="note-txt"><b>' + actor + '</b> ' + label +
      (n.text ? '<span class="note-quote">' + esc(n.text) + '</span>' : '') + '</div>' +
      '<div class="note-time">' + timeAgo(n.createdAt) + '</div></div>' +
    (n.read ? '' : '<span class="note-dot"></span>') +
  '</a>';
}

/* 面板内层（head + 列表）。单独拆出来，是为了数据回来后只换这里，
   不重建 .note-panel 本身 —— 面板一旦重建，入场动画就会重播，看着就是「闪一下」。 */
function noteBody() {
  const unread = state.data.unread || 0;
  let items;
  if (!state.notes.length) {
    items = '<div class="note-empty">' + (state.notesLoaded ? '还没有收到消息' : '正在读取…') + '</div>';
  } else {
    items = state.notes.map(noteItemHtml).join('');
  }
  return '<div class="note-head"><b>消息通知</b>' +
      (unread ? '<button class="link-btn" data-action="note-read-all">全部已读</button>' : '') +
    '</div>' +
    '<div class="note-list">' + items + '</div>';
}

function notePanel() {
  return '<div class="note-panel' + (state.noteOpen ? ' open' : '') + '" id="note-panel">' + noteBody() + '</div>';
}

/* 只刷新面板内容，不动面板元素本身（动了就会重播动画） */
function paintNotes() {
  const p = $('#note-panel');
  if (!p) return;
  p.innerHTML = noteBody();
  p.classList.toggle('open', !!state.noteOpen);
}

/* 展开时播一次入场动画：元素一直在 DOM 里、只是 display:none，
   光切 class 不会触发 CSS 动画，所以要手动把 animation 重置一次。 */
function openNotePanel() {
  const p = $('#note-panel');
  if (!p) return;
  p.classList.add('open');
  p.style.animation = 'none';
  void p.offsetWidth;
  p.style.animation = '';
}

function closeNotePanel() {
  const p = $('#note-panel');
  if (p) p.classList.remove('open');
}

/* 手机端底部导航：首页 / 发现 / 发布 / 消息 / 我 —— 微博 App 的五个位置。
   桌面上这一条不显示（CSS 里 .tabbar 默认 display:none），左侧栏仍在。 */
function tabbar() {
  if (!state.me) return '';
  const cur = state.route.name;
  const msgUnread = state.data.unreadMsgs || 0;
  const unread = state.data.unread || 0;
  const dot = msgUnread || unread;
  const on = (cond) => (cond ? ' on' : '');
  return '<nav class="tabbar" aria-label="主导航">' +
    '<a class="tab' + on(cur === 'feed' && state.homeTab !== 'following') + '" href="#/">' +
      icon('home') + '<span>首页</span></a>' +
    '<a class="tab' + on(cur === 'hot' || cur === 'search') + '" href="#/hot">' +
      icon('fire') + '<span>发现</span></a>' +
    '<button class="tab-plus" data-action="new-post" aria-label="发布"><span>+</span></button>' +
    '<a class="tab' + on(cur === 'messages') + '" href="#/messages">' +
      icon('chat') + '<span>消息</span>' +
      (dot ? '<i class="tb-dot">' + (dot > 99 ? '99+' : dot) + '</i>' : '') + '</a>' +
    '<a class="tab' + on(cur === 'mine' || cur === 'user' || cur === 'edit') + '" href="#/mine">' +
      icon('user') + '<span>我</span></a>' +
  '</nav>';
}

function shell() {
  const me = state.me;
  const unread = state.data.unread || 0;
  const msgUnread = state.data.unreadMsgs || 0;
  return '' +
  '<header class="topbar"><div class="topbar-inner">' +
    '<a class="logo" href="#/">' +
      '<span class="logo-mark"><img src="/assets/mascot.webp" alt="饭圈"></span>' +
      '<span class="logo-text"><b>饭圈</b><em>好好做饭的人都在这里</em></span>' +
    '</a>' +
    '<div class="search"><button type="button" class="search-ico" data-action="search-submit" title="搜索" aria-label="搜索">' + icon('search') + '</button>' +
      '<input id="search-input" placeholder="搜菜谱、搜厨友…" autocomplete="off" enterkeyhint="search" value="' + esc(state.searchBox) + '"></div>' +
    '<div class="topbar-right">' +
      (me
        ? '<button class="bell msg-ico' + (msgUnread ? ' has' : '') + '" data-action="msg-open" title="私信">' + icon('chat') +
            (msgUnread ? '<span class="bell-dot">' + (msgUnread > 99 ? '99+' : msgUnread) + '</span>' : '') +
          '</button>' +
          '<button class="bell' + (unread ? ' has' : '') + '" data-action="note-toggle" title="消息">' + icon('bell') +
            (unread ? '<span class="bell-dot">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
          '</button>' +
          themeBtnHtml() +
          '<a class="user-chip" href="#/mine">' + avatarHtml(me, 0) + '<span>' + esc(me.nickname) + '</span></a>' +
          '<button class="btn-ghost" data-action="logout">退出</button>'
        : '<a class="btn-primary" href="#/login" style="height:36px">登录 / 注册</a>') +
    '</div>' +
    notePanel() +
  '</div></header>' + tabbar();
}

function sidebar() {
  const me = state.me;
  const cur = state.route.name;
  const pending = (state.data.stats && state.data.stats.pending) || 0;
  const openReports = (state.data.stats && state.data.stats.openReports) || 0;
  const modBadge = pending + openReports;
  const msgUnread = state.data.unreadMsgs || 0;

  // 「首页」和「关注」共用 feed 路由，靠 homeTab 区分选中态；
  // 不这样拆的话点「关注」内容变了、高亮却还停在「首页」
  const onFollowing = cur === 'feed' && state.homeTab === 'following';
  const item = (name, href, icon, label, badge, on) =>
    '<a class="nav-item' + ((on === undefined ? cur === name : on) ? ' active' : '') + '" href="' + href + '">' +
      '<span class="nav-icon">' + icon + '</span>' +
      '<span class="nav-label">' + label + '</span>' +
      (badge ? '<span class="nav-badge">' + badge + '</span>' : '') +
    '</a>';

  return '<aside class="col-left">' +
    '<nav class="side-nav">' +
      item('feed', '#/', icon('home'), '首页', '', cur === 'feed' && !onFollowing) +
      item('activity', '#/activity', icon('calendar'), '活动中心') +
      item('hot', '#/hot', icon('fire'), '热门') +
      (me ? item('following', '#/?tab=following', icon('users'), '关注', '', onFollowing) : '') +
      item('mine', '#/mine', icon('user'), '我的主页') +
      (me
        ? '<a class="nav-item' + (cur === 'messages' ? ' active' : '') + '" href="#/messages">' +
            '<span class="nav-icon">' + icon('chat') + '</span><span class="nav-label">私信</span>' +
            '<span class="nav-badge" id="nav-msg-badge"' + (msgUnread ? '' : ' style="display:none"') + '>' +
              (msgUnread > 99 ? '99+' : msgUnread) + '</span>' +
          '</a>'
        : '') +
      (isMod() ? item('review', '#/review', icon('shield'), '审核中心', modBadge || '') : '') +
      (isAdmin()
        ? '<a class="nav-item" href="/ops" target="_blank" rel="noopener">' +
            '<span class="nav-icon">' + icon('shield') + '</span>' +
            '<span class="nav-label">安全控制台</span></a>'
        : '') +
    '</nav>' +
    (me
      ? '<button class="btn-primary btn-block" data-action="new-post">发布新菜</button>'
      : '<a class="btn-primary btn-block" href="#/login">登录开始做饭</a>') +
    '<div class="side-note">' +
      (me
        ? '<p>' + icon('clipboard') + ' 你的内容会先进入<b>待审核</b>，通过后公开。</p>' +
          (isMod() ? '<p style="margin-top:6px">' + icon('shield') + ' 你是' + (isAdmin() ? '管理员' : '审核员') + '，发布内容免审核。</p>'
                   : '<p style="margin-top:6px">' + icon('clipboard') + ' 想帮忙把关？到<a href="#/edit" style="color:var(--brand-2);font-weight:800">我的资料</a>申请审核员。</p>')
        : '<p>' + icon('pan') + ' 登录后就能发帖、点赞、关注厨友。</p>') +
    '</div>' +
  '</aside>';
}

const HOT_RANGE_LABEL = { today: '今日热门话题', week: '近 7 天热门话题', all: '热门话题' };

// 热门话题卡片的内部 HTML。单独抽出来是为了定时刷新时**只换这张卡片**，
// 不整页重绘（整页重绘会打断正在输入的搜索框/发帖框，还会闪）。
// 标题严格按后端返回的真实统计窗口渲染，后端说几天就是几天，不写死"今日"。
function hotCardInner() {
  const hot = state.data.hot || { tags: [], chefs: [] };
  const tagsHtml = hot.tags.length
    ? hot.tags.map((t, i) =>
        '<a class="hot-item" href="#/search?q=' + encodeURIComponent(t.tag) + '"' +
          ' title="' + t.count + ' 篇作品参与 · 共 ' + t.likes + ' 个赞 ｜ 热度 ' + t.heat + ' = 篇数×10 + 赞数">' +
        '<span class="hot-rank">' + (i + 1) + '</span>' +
        '<span class="hot-name">#' + esc(t.tag) + '#</span>' +
        '<span class="hot-heat">' + t.heat + '</span></a>').join('')
    : '<div style="padding:8px;color:var(--ink-3);font-size:13px">还没有话题</div>';
  const upd = hot.updatedAt ? new Date(hot.updatedAt) : null;
  const updTxt = upd
    ? ('更新于 ' + String(upd.getHours()).padStart(2, '0') + ':' + String(upd.getMinutes()).padStart(2, '0') +
       ':' + String(upd.getSeconds()).padStart(2, '0'))
    : '尚未更新';
  return '<h3>' + icon('fire') + esc(HOT_RANGE_LABEL[hot.range] || '热门话题') +
    '<span title="' + esc(updTxt) + '">实时</span></h3>' +
    '<div class="side-list">' + tagsHtml + '</div>';
}

/* 优秀饭帖：审核员/管理员人工评优的作品（右栏第二张卡，占原「活跃厨友」的位置）。
   审核员看别人作品时点「评优」，这里就会出现 —— 是人工挑选，不是算法榜单。 */
function featuredCardInner() {
  const hot = state.data.hot || {};
  const list = hot.featured || [];
  if (!list.length) {
    return '<h3>' + icon('medal') + '优秀饭帖</h3>' +
      '<div class="side-list"><div class="feat-empty">' + icon('medal') +
        ' 还没有评优的作品<br>审核员可以把大家的佳作挂到这里</div></div>';
  }
  const items = list.map((f) =>
    '<a class="feat-item" href="#/post/' + f.id + '" title="' + esc(f.excerpt || '无正文') + '">' +
      (f.image
        ? '<img class="feat-thumb" src="' + esc(f.image) + '" loading="lazy" alt="">'
        : '<span class="feat-thumb feat-thumb-none">' + icon('medal') + '</span>') +
      '<span class="feat-main">' +
        '<span class="feat-text">' + esc(f.excerpt || '（只有图片，没写文字）') + '</span>' +
        '<span class="feat-meta">' + esc(f.author.nickname) + ' · ' + (f.likes || 0) + ' 赞</span>' +
      '</span>' +
    '</a>').join('');
  return '<h3>' + icon('medal') + '优秀饭帖' +
    '<span>' + (hot.featuredTotal || list.length) + ' 篇</span></h3>' +
    '<div class="side-list">' + items + '</div>';
}

function rightbar() {
  return '<aside class="col-right">' +
    '<div class="side-card" id="hot-box">' + hotCardInner() + '</div>' +
    '<div class="side-card" id="feat-box">' + featuredCardInner() + '</div>' +
  '</aside>';
}

/* ---------------------- 发帖框 ---------------------- */

// 发布栏里的「图片」计数 / 上传进度 / 失败提示。
// 目的：让用户随时知道「我实际挂了 N 张 / 9」——以前这里什么都不显示，
// 选了 9 张里有几张传失败时，只有一条 2 秒就消失的 toast，用户会以为全挂上了。
function imgChipHtml() {
  const n = state.draftImages.length;
  if (state.upload) {
    return '<span class="img-chip busy">' + icon('image') + '上传中 ' +
      state.upload.done + '/' + state.upload.total + '…</span>';
  }
  if (state.uploadFailed) {
    return '<span class="img-chip bad" title="部分图片格式不支持或已损坏，没能上传">' + icon('warn') +
      state.uploadFailed + ' 张没能上传</span>';
  }
  return '<span class="img-chip' + (n >= 9 ? ' full' : '') + '">' + icon('image') + '图片 ' + n + '/9</span>';
}

/* ---------------------- AI 小饭（发帖助手） ---------------------- */

// 发布栏里的入口。桌面上写全「AI 润色」，手机上只留「AI」，否则一行挤不下。
function aiBarBtn() {
  return '<button class="ai-btn" data-action="ai-open" title="把你写的话理顺，不改内容和食材">' +
    icon('spark') +
    '<span class="ai-full">AI 润色</span><span class="ai-short">AI</span>' +
    '</button>';
}

// 用了哪个模型（云端 / 本机 / 本地整理）属于内部实现，不给用户看。
function aiPanelHtml() {
  const a = state.ai;
  if (!a.open) return '';
  let body;
  if (a.loading) {
    body = '<div class="ai-loading"><span class="ai-dot"></span><span class="ai-dot"></span>' +
      '<span class="ai-dot"></span>' + (a.slow ? '第一次会慢一点，再等等…' : '小饭正在顺你的稿…') + '</div>';
  } else if (a.err) {
    body = '<div class="ai-err">' + esc(a.err) + '</div>' +
      '<div class="ai-act">' +
        '<button class="btn-ghost btn-sm" data-action="ai-generate">再试一次</button>' +
        '<button class="btn-ghost btn-sm" data-action="ai-close">收起</button>' +
      '</div>';
  } else if (a.text) {
    body = (a.cmp && a.src ? '<div class="ai-src"><span class="ai-src-tag">你写的</span>' + esc(a.src) + '</div>' : '') +
      '<div class="ai-preview">' + richText(a.text) + '</div>' +
      '<div class="ai-act">' +
        '<button class="btn-ghost btn-sm" data-action="ai-again">换一版</button>' +
        '<button class="btn-primary btn-sm" data-action="ai-use">用这版</button>' +
        '<button class="btn-ghost btn-sm" data-action="ai-close">收起</button>' +
      '</div>';
  } else {
    body = '<div class="ai-tip">先写几句你想说的——做了什么、什么味道、哪一步翻车了。' +
      '小饭只在你的话上做优化，食材、用量、做法一个字都不改；发出去之前，配比和火候你自己再核一遍。</div>' +
      '<div class="ai-act">' +
        '<button class="btn-primary btn-sm" data-action="ai-generate">帮我润色</button>' +
        '<button class="btn-ghost btn-sm" data-action="ai-close">收起</button>' +
      '</div>';
  }
  return '<div class="ai-box">' +
    '<div class="ai-head">' +
      '<span class="ai-name">' + icon('spark') + '小饭<span class="ai-ai"> AI</span></span>' +
      (a.text && a.src ? '<button class="ai-cmp-t" data-action="ai-cmp">' + (a.cmp ? '收起' : '原文') + '</button>' : '') +
      '<button class="ai-x" data-action="ai-close" title="收起">×</button>' +
    '</div>' + body + '</div>';
}

// 只重画这一块：整页 render 会把打字的光标位置弄丢
function paintAi() {
  const el = $('#ai-panel');
  if (el) el.innerHTML = aiPanelHtml();
}

function aiOpen() {
  if (!state.me) { go('#/login'); return; }
  state.ai.open = true;
  paintAi();
  const ta = $('#compose-text') || $('#composer-text');
  const text = (ta ? ta.value : state.draft || '').trim();
  // 已经写了东西就直接改，省一次点击；太短就留在提示上，别硬改
  if (text.length >= 6) doAiGenerate();
}

async function doAiGenerate(more) {
  if (state.ai.loading) return;
  const ta = $('#compose-text') || $('#composer-text');
  const text = (ta ? ta.value : state.draft || '').trim();
  if (text.length < 6) {
    state.ai.err = '';
    state.ai.text = '';
    state.ai.src = '';
    paintAi();
    toast('再多写两句——做了什么、什么味道，我才好在你写的话上改', 'err');
    return;
  }
  state.ai.open = true;
  state.ai.loading = true;
  state.ai.err = '';
  state.ai.slow = false;
  state.ai.src = text;
  state.ai.n = more ? (state.ai.n || 0) + 1 : 0;
  paintAi();
  // 本机模型冷启动要几十秒，5 秒还没回来就换一句提示，别让人以为卡死
  const slowTimer = setTimeout(() => {
    if (!state.ai.loading) return;
    state.ai.slow = true;
    paintAi();
  }, 5000);
  try {
    const d = await api('/api/ai/compose', { method: 'POST', body: { text, seed: state.ai.n } });
    state.ai.text = d.text || '';
    state.ai.tags = d.tags || [];
    state.ai.provider = d.provider || '';
    if (!state.ai.text) state.ai.err = '小饭卡住了，再试一次吧';
  } catch (e) {
    state.ai.err = e.message || 'AI 暂时想不出来，先手写吧';
    state.ai.text = '';
    state.ai.provider = '';
    aiMarkDown(e);
  }
  clearTimeout(slowTimer);
  state.ai.loading = false;
  state.ai.slow = false;
  paintAi();
}

function aiUse() {
  const t = state.ai.text;
  if (!t) return;
  const ta = $('#compose-text') || $('#composer-text');
  if (ta) ta.value = t;
  state.draft = t;
  state.aiUsed = true;
  state.ai.open = false;
  paintAi();
  const c = $('#composer-count');
  if (c) c.textContent = t.length + '/2000';
  if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  toast('已填入，你的原意都在，顺手就能发', 'ok', 'check');
}

function viewComposer() {
  // 发布弹窗打开时不再渲染这个内嵌输入框，避免两套输入框 / id 冲突
  if (state.modal && state.modal.type === 'compose') return '';
  if (!state.me) {
    return '<div class="card" style="padding:16px 20px;display:flex;align-items:center;gap:12px">' +
      '<span style="font-size:24px;color:var(--brand-2)">' + icon('pan') + '</span>' +
      '<div style="flex:1;color:var(--ink-2);font-size:14px">登录后就能发布你的菜谱和作品</div>' +
      '<a class="btn-primary" href="#/login" style="height:36px">立即登录</a></div>';
  }
  const thumbs = state.draftImages.map((u, i) =>
    '<div class="thumb"><img src="' + esc(u) + '" data-zoom="' + esc(u) + '">' +
    '<button data-action="rm-image" data-idx="' + i + '">×</button></div>').join('');

  return '<div class="card composer">' + avatarHtml(state.me, 44) +
    '<div class="composer-body">' +
      '<textarea id="composer-text" placeholder="今天做了什么好吃的？分享一下做法吧… 用 @ 可以提到厨友">' + esc(state.draft) + '</textarea>' +
      (thumbs ? '<div class="composer-images">' + thumbs + '</div>' : '') +
      '<div class="composer-bar">' +
        '<label class="file-label">' + icon('image') + '图片<input type="file" id="file-input" accept="image/*" multiple hidden></label>' +
        imgChipHtml() +
        aiBarBtn() +
        '<span class="hint">' + (isMod() ? '你是审核员，发布即公开' : '发布后进入审核队列，通过后公开') + '</span>' +
        '<span class="hint count" id="composer-count">' + (state.draft ? state.draft.length : 0) + '/2000</span>' +
        '<button class="btn-primary" data-action="publish" style="height:36px">发布</button>' +
      '</div>' +
      '<div id="ai-panel">' + aiPanelHtml() + '</div>' +
    '</div></div>';
}

/* ---------------------- 帖子卡片 ---------------------- */

/** 可见范围的固定文案：后端有同名表（POST_VIS_TEXT），改一处要同步另一处 */
function visText(v) {
  return ({
    public: '公开',
    exclude: '部分人不可见',
    include: '仅指定人可见',
    private: '仅自己可见'
  })[v || 'public'] || '公开';
}

/** 称号：管理员颁发，挂在昵称后面。空白就什么都不输出（不要占位、不要默认称号） */
function titleChip(t) {
  if (!t) return '';
  return '<span class="u-title" title="官方颁发的称号">' + esc(String(t)) + '</span>';
}

function imgsHtml(images) {
  const n = Math.min(images.length, 9);
  return '<div class="post-imgs n' + n + '">' +
    images.slice(0, 9).map((u) => '<img src="' + esc(u) + '" data-zoom="' + esc(u) + '" loading="lazy">').join('') +
    '</div>';
}

function postCard(p, opts) {
  opts = opts || {};
  // 评优入口只给审核员/管理员，且只能评别人的、已通过的作品（后端也会再拦一次）
  const canFeature = isMod() && !!state.me && p.status === 'approved' &&
    p.author && p.author.id !== state.me.id && !p.riskNote;
  const mine = !!state.me && !!p.author && p.author.id === state.me.id;
  const vis = p.visibility || 'public';
  return '<article class="post' + (opts.inDetail ? ' post-detail' : '') + '" data-post="' + p.id + '">' +
    avatarHtml(p.author, 44) +
    '<div class="post-body">' +
      '<div class="post-head">' +
        '<a class="post-name" href="#/user/' + p.author.id + '">' + esc(p.author.nickname) + '</a>' +
        roleBadge(p.author) +
        titleChip(p.author.title) +
        (p.aiAssisted ? '<span class="badge badge-ai">' + icon('spark') + 'AI 辅助</span>' : '') +
        (p.featured ? '<span class="badge badge-feat">' + icon('medal-fill') + '优秀</span>' : '') +
        '<span class="post-meta">' + timeAgo(p.createdAt) + '</span>' +
        // 可见范围不是公开时，作者自己必须一眼看到，否则会以为「发出去了没人理」
        (vis !== 'public'
          ? '<button class="vis-chip" data-action="vis-open" data-id="' + p.id + '"' +
            (mine ? '' : ' disabled') + ' title="' +
            (mine ? '改这条的可见范围' : '作者限制过可见范围') + '">' +
            icon('lock') + visText(vis) + '</button>' : '') +
        ((opts.showStatus || p.status !== 'approved') ? statusBadge(p.status) : '') +
        (p.reportCount ? '<span class="badge badge-pending">' + icon('alert') + p.reportCount + '</span>' : '') +
        (state.me && (!p.author || p.author.id !== state.me.id)
          ? '<button class="act-more" data-action="report" data-id="' + p.id + '" title="举报这条内容" aria-label="举报">' + icon('alert') + '</button>' : '') +
      '</div>' +
      (p.riskNote
        ? '<div class="risk-note">' + icon('warn') + '<span>' + esc(p.riskNote) + '</span></div>' : '') +
      (p.content ? '<div class="post-text">' + richText(p.content) + '</div>' : '') +
      (p.images && p.images.length ? imgsHtml(p.images) : '') +
      (p.status === 'rejected' && p.rejectReason
        ? '<div class="reject-note">未通过原因：' + esc(p.rejectReason) + '</div>' : '') +
      '<div class="post-bar">' +
        // 浏览量放最前面且不可点：它是数据，不是操作，别让用户以为点一下能看到详情
        '<span class="act act-num" title="浏览量：打开这条内容才算一次">' +
          '<span class="ico">' + icon('eye') + '</span>' +
          '<b data-views="' + p.id + '">' + fmtCnt(p.views || 0) + '</b>' +
        '</span>' +
        /* 手机上五个按钮挤成一行是排不开的（实测 320 屏只剩 277px）。
           所以文字都包进 .act-t，窄屏只留图标 + 数字（抖音/微博都是这个做法），
           数字本来就在，不需要再写「点赞」两个字。 */
        '<button class="act" data-action="share" data-id="' + p.id + '" title="转发给厨友">' +
          '<span class="ico">' + icon('repost') + '</span>' +
          '<span class="act-t">转发</span></button>' +
        '<button class="act" data-action="comment-toggle" data-id="' + p.id + '" title="看评论">' +
          '<span class="ico">' + icon('comment') + '</span>' +
          (p.commentCount
            ? '<span class="act-n">' + fmtCnt(p.commentCount) + '</span>'
            : '<span class="act-t">评论</span>') + '</button>' +
        '<button class="act ' + (p.faved ? 'on' : '') + '" data-action="fav" data-id="' + p.id + '"' +
          ' title="' + (p.faved ? '取消收藏' : '收藏这条饭帖，之后在自己主页的「收藏」里找') + '">' +
          '<span class="ico">' + icon(p.faved ? 'star-fill' : 'star') + '</span>' +
          (p.favCount
            ? '<span class="act-n">' + fmtCnt(p.favCount) + '</span>'
            : '<span class="act-t">收藏</span>') + '</button>' +
        '<button class="act ' + (p.liked ? 'on on-like' : '') + '" data-action="like" data-id="' + p.id + '" title="点赞">' +
          '<span class="ico">' + icon(p.liked ? 'heart-fill' : 'heart') + '</span>' +
          (p.likeCount
            ? '<span class="act-n">' + fmtCnt(p.likeCount) + '</span>'
            : '<span class="act-t">点赞</span>') + '</button>' +
        (canFeature
          ? '<button class="act ' + (p.featured ? 'on' : '') + '" data-action="feature" data-id="' + p.id + '"' +
            ' title="' + (p.featured ? '从「优秀饭帖」里撤下来' : '把这条作品挂进「优秀饭帖」') + '">' +
            '<span class="ico">' + icon(p.featured ? 'medal-fill' : 'medal') + '</span>' +
            '<span class="act-t">' + (p.featured ? '已评优' : '评优') + '</span></button>'
          : '') +
        (p.canDelete
          ? '<button class="act danger" data-action="delete" data-id="' + p.id + '" style="margin-left:auto" title="删除这条">' +
            '<span class="ico">' + icon('trash') + '</span><span class="act-t">删除</span></button>' : '') +
      '</div>' +
    '</div></article>';
}

/* ---------------------- 评论区（2.42 · B 站那套） ----------------------
   用户：「改成哔哩哔哩那种吧」。B 站的评论区不是弹层，而是跟着内容一起往下滚：
   一行「评论 N」+ 最热 / 最新，输入框在列表上方，楼中楼折在楼层里。
   好处是能边看帖边翻评论，也不会像弹层那样一盖就是大半屏、还得专门找个地方关掉。
   只有详情页有评论区；信息流里点「评论 N」= 跳到详情页并滚到这一块（B 站也是这么走的）。
   ⚠️ 点赞 / 回复 / 删除只重画 #cmt-sec，不整页 render ——
      整页重绘会把正在打的字冲掉，滚动位置也会跳。 */

function cmtSortKey(c, replyN) {
  // 最热：点赞为主、回复次之（B 站也是这个权重顺序），同分看谁更新
  return (c.likeCount || 0) * 3 + (replyN || 0) * 2;
}

/* 每一层楼有多少条楼中楼：算一次给排序和「共 N 条回复」共用 */
function cmtReplyCounts(p) {
  const m = {};
  for (const c of (p.comments || [])) {
    if (c.parentId) m[c.parentId] = (m[c.parentId] || 0) + 1;
  }
  return m;
}

function cmtKids(p, cid) {
  return (p.comments || [])
    .filter((c) => c.parentId === cid)
    .sort((a, b) => a.createdAt - b.createdAt);   // 楼中楼按时间正序，像对话
}

function cmtTopLevel(p, counts) {
  const tops = (p.comments || []).filter((c) => !c.parentId);
  if (state.cmtSort === 'hot') {
    tops.sort((a, b) => cmtSortKey(b, counts[b.id]) - cmtSortKey(a, counts[a.id]) || b.createdAt - a.createdAt);
  } else {
    tops.sort((a, b) => b.createdAt - a.createdAt);
  }
  return tops;
}

/* 一行评论。头像是单独画的（顶层 34、楼中楼 26），这里只出右边那列 */
function cmtRowHtml(p, c, opts) {
  opts = opts || {};
  const kid = !!opts.kid;
  const counts = opts.counts || {};
  const isAuthor = c.user && p.author && c.user.id === p.author.id;
  const replying = !!(state.replyTo && state.replyTo.pid === p.id && state.replyTo.cid === c.id);

  const like = '<button class="cmt-opt' + (c.liked ? ' on' : '') +
    '" data-action="cmt-like" data-pid="' + p.id + '" data-cid="' + c.id + '"' +
    ' title="' + (c.liked ? '取消点赞' : '点赞') + '">' +
    icon(c.liked ? 'heart-fill' : 'heart') +
    (c.likeCount ? '<em>' + c.likeCount + '</em>' : '') + '</button>';

  const meta = '<div class="cmt-meta"><span>' + timeAgo(c.createdAt) + '</span>' +
    like +
    '<button class="cmt-opt" data-action="cmt-reply" data-pid="' + p.id + '" data-cid="' + c.id + '">回复</button>' +
    (c.canDelete
      ? '<button class="cmt-opt del" data-action="cmt-del" data-pid="' + p.id + '" data-cid="' + c.id + '">删除</button>'
      : '') +
    '</div>';

  // 楼中楼：默认露两条，多的折成「共 N 条回复 ∨」。B 站就是这个折法
  let kidsHtml = '';
  if (!kid) {
    const list = cmtKids(p, c.id);
    if (list.length) {
      const openAll = !!state.cmtOpen[c.id];
      const shown = openAll ? list : list.slice(0, 2);
      kidsHtml = '<div class="cmt-kids">' +
        shown.map((k) => cmtRowHtml(p, k, { kid: true, pid: p.id })).join('') +
        (list.length > shown.length
          ? '<button class="cmt-more" data-action="cmt-more" data-pid="' + p.id + '" data-cid="' + c.id + '">' +
            '共 ' + list.length + ' 条回复' + icon('chev') + '</button>'
          : '') +
        '</div>';
    }
  }

  // 回复框就挂在这条评论下面（B 站也是点了「回复」就在楼下长出一个输入框）
  const editor = replying ? cmtEditorHtml(p, c) : '';

  return '<div class="cmt-item' + (kid ? ' kid' : '') + '">' +
    avatarHtml(c.user, kid ? 26 : 34) +
    '<div class="cmt-main">' +
      '<div class="cmt-name">' + esc(c.user.nickname) +
        (isAuthor ? '<i class="cmt-owner">作者</i>' : '') + '</div>' +
      '<div class="cmt-text">' + richText(c.content) + '</div>' +
      meta + kidsHtml + editor +
    '</div></div>';
}

/* 输入框：target 为空 = 发顶层评论；给了评论 = 回复它 */
function cmtEditorHtml(p, target) {
  if (!state.me) {
    return '<div class="cmt-editor guest">' + icon('lock') + '<span>登录后就能评论</span></div>';
  }
  const main = !target;
  const ph = main ? '发一条友善的评论…' : '回复 @' + target.user.nickname + '：';
  return '<div class="cmt-editor' + (main ? '' : ' inline') + '">' +
    avatarHtml(state.me, main ? 34 : 26) +
    '<input id="' + (main ? 'cmt-input' : 'cmt-reply-input') + '" maxlength="500" autocomplete="off" ' +
      'data-cid="' + (main ? 0 : target.id) + '" placeholder="' + esc(ph) + '">' +
    '<button class="cmt-pub" data-action="cmt-send" data-cid="' + (main ? 0 : target.id) + '">发布</button>' +
    (main ? '' : '<button class="cmt-cancel" data-action="cmt-reply-cancel">取消</button>') +
  '</div>';
}

function cmtSectionHtml(p) {
  const counts = cmtReplyCounts(p);
  const tops = cmtTopLevel(p, counts);
  const total = (p.comments || []).length;
  const sortBtn = (k, label) => '<button class="' + (state.cmtSort === k ? 'on' : '') +
    '" data-action="cmt-sort" data-sort="' + k + '">' + label + '</button>';
  const list = tops.length
    ? tops.map((c) => cmtRowHtml(p, c, { counts })).join('')
    : '<div class="cmt-empty">' + icon('sofa') + '<span>还没有人评论，来说第一句</span></div>';
  return '<div class="cmt-hd">' +
      '<b>评论 <em>' + total + '</em></b>' +
      '<div class="cmt-sort">' + sortBtn('hot', '最热') + sortBtn('new', '最新') + '</div>' +
    '</div>' +
    cmtEditorHtml(p) +
    '<div class="cmt-list" id="cmt-list">' + list + '</div>';
}

/* 只重画评论区。保留正在打的字 —— 点个赞不该把没发出去的评论冲掉 */
function paintComments() {
  const p = state.data.post;
  const sec = document.getElementById('cmt-sec');
  if (!p || !sec) return;
  const a = document.getElementById('cmt-input');
  const b = document.getElementById('cmt-reply-input');
  const da = a ? a.value : '';
  const db = b ? b.value : '';
  sec.innerHTML = cmtSectionHtml(p);
  if (da) { const i = document.getElementById('cmt-input'); if (i) i.value = da; }
  if (db) { const i = document.getElementById('cmt-reply-input'); if (i) i.value = db; }
}

function scrollToComments() {
  const sec = document.getElementById('cmt-sec');
  if (!sec) return;
  sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // 桌面顺手把光标放进输入框；手机不聚焦 —— 键盘一弹，刚滚到的位置就被顶上去了
  if (window.innerWidth >= 760) {
    const i = document.getElementById('cmt-input');
    if (i) i.focus({ preventScroll: true });
  }
}

/* 点「评论 N」：在详情页就滚过去，不在就跳过去再滚（B 站也是这个行为） */
function openComments(pid) {
  const id = Number(pid);
  if (!state.me) { go('#/login?next=' + encodeURIComponent('#/post/' + id)); return; }
  if (state.route.name === 'post' && state.data.post && state.data.post.id === id) {
    scrollToComments();
    return;
  }
  state.gotoCmt = id;
  go('#/post/' + id);
}

/* 评论增删后，把同一条帖子在各个列表里的那份数据一起改掉，
   否则回到信息流，「评论 12」还写着旧数字 */
function applyPostUpdate(post) {
  if (!post) return;
  const hit = (state.data.posts || []).find((x) => x.id === post.id);
  if (hit) Object.assign(hit, post);
  if (state.data.post && state.data.post.id === post.id) state.data.post = post;
  const rv = (state.data.reviewPosts || []).find((x) => x.id === post.id);
  if (rv) Object.assign(rv, post);
}

function postList(posts, opts) {
  opts = opts || {};
  if (!posts || !posts.length) {
    return '<div class="card empty">' +
      '<img src="/assets/empty.webp" alt="">' +
      '<div>' + (opts.emptyText || '这里还什么都没有') + '</div></div>';
  }
  const more = (state.list.hasMore && !opts.noMore)
    ? '<button class="btn-ghost load-more" data-action="load-more"' + (state.list.loadingMore ? ' disabled' : '') + '>' +
      (state.list.loadingMore ? '加载中…' : '加载更多（' + Math.max(0, state.list.total - posts.length) + '）') + '</button>'
    : '';
  return '<div class="post-list">' + posts.map((p) => postCard(p, opts)).join('') + more + '</div>';
}

function filterPosts() {
  let list = state.data.posts || [];
  const kw = state.keyword.toLowerCase();
  if (kw && state.route.name !== 'search') {
    list = list.filter((p) =>
      (p.content || '').toLowerCase().includes(kw) ||
      (p.author && p.author.nickname.toLowerCase().includes(kw)));
  }
  return list;
}

/* ---------------------- 各视图 ---------------------- */

function viewFeed() {
  const minePending = (state.me && state.homeTab === 'feed')
    ? (state.data.posts || []).filter((p) => p.author && p.author.id === state.me.id && p.status === 'pending').length
    : 0;
  const following = state.homeTab === 'following';
  // 顶部「首页 / 看看大家今天都做了什么好吃的」标题卡已删除：
  // 左侧（手机是横向）导航已经标明当前在哪一页，这块只占地方。
  // 「推荐 / 关注」切换同理，导航的「首页」「关注」就是入口。
  // 微博式的「关注 / 推荐」切换条，钉在信息流顶部
  const tabs = '<div class="feed-tabs">' +
      '<a class="' + (following ? 'on' : '') + '" href="#/?tab=following">关注</a>' +
      '<a class="' + (following ? '' : 'on') + '" href="#/">推荐</a>' +
    '</div>';
  return tabs + (minePending
      ? '<div class="card notice-pending">' + icon('clock') + ' 你有 <b>' + minePending + '</b> 条内容正在审核中 — 只有你自己能看到（带「待审核」标记），审核通过后所有人可见。</div>'
      : '') +
    // 「关注」流不显示发布框：那一屏是"看别人"的，放发布框反而让人以为没切过来
    (following ? '' : viewComposer()) +
    (following ? followingEmptyOrList() : postList(filterPosts(), {
      emptyText: '还没有通过的菜谱，快去发布第一条吧'
    }));
}

// 「关注」标签下的内容：有内容就正常列；空的时候给一个明确、能点走下一步的空状态
function followingEmptyOrList() {
  const posts = filterPosts();
  if (posts.length) return postList(posts);
  const emptyText = state.me
    ? '你关注的厨友还没发过新菜。去「热门」逛逛，找到合胃口的厨友关注一下，TA 的新菜就会出现在这里。'
    : '登录后就能在这里看到你关注的厨友动态。';
  return '<div class="card empty">' +
      '<img src="/assets/empty.webp" alt="">' +
      '<div>' + emptyText + '</div>' +
      (state.me
        ? '<a class="btn-primary" href="#/hot" style="display:inline-flex;align-items:center;height:40px;margin-top:14px">' + icon('fire') + '去热门找人关注</a>'
        : '<a class="btn-primary" href="#/login" style="display:inline-flex;align-items:center;height:40px;margin-top:14px">去登录</a>') +
    '</div>';
}

function viewHot() {
  return '<div class="card page-head"><div>' +
      '<h2>' + icon('fire') + '热门</h2><div class="sub">按互动热度排序，看看大家都在做什么</div></div></div>' +
    viewComposer() + postList(state.data.posts || []);
}

// 搜索结果页的标题区：关键词和「共找到 n 条」都在这儿，边打边搜时只换这块的 innerHTML
function searchHeadInner(kw) {
  return '<div>' +
      '<h2>' + icon('search') + (kw ? '搜索「' + esc(kw) + '」' : '搜索') + '</h2>' +
      '<div class="sub">' + (kw
        ? '共找到 ' + (state.list.total || 0) + ' 条相关内容'
        : '试试搜「红烧肉」「面条」，或者厨友的名字') + '</div>' +
    '</div>';
}

function searchBackBtn() {
  return '<a class="btn-ghost btn-sm" href="#/" style="display:inline-flex;align-items:center">返回首页</a>';
}

function searchEmptyText(kw) {
  return kw ? '没有找到「' + esc(kw) + '」相关的内容' : '输入关键词，菜谱和厨友都能搜';
}

function viewSearch() {
  const kw = state.keyword.trim();
  return '<div class="card page-head" id="search-head">' + searchHeadInner(kw) + searchBackBtn() + '</div>' +
    '<div id="search-results">' + postList(state.data.posts || [], { emptyText: searchEmptyText(kw) }) + '</div>';
}

/* 搜索页「边打边搜」：只重画结果区和标题，不碰路由、不重建输入框。
   以前是每 420ms 就 go('#/search?q=…')，路由换页会把整个 #app 重建一遍 ——
   打字比这个间隔快时，后打的字会被上一轮的旧快照覆盖，手机上键盘还会跟着收起来。 */
let searchSeq = 0;
async function runSearch(raw) {
  const kw = String(raw == null ? '' : raw).trim();
  const box = document.getElementById('search-results');
  if (!box) return;                       // 已经离开搜索页
  const seq = ++searchSeq;
  state.keyword = kw;                     // 「加载更多」用 keyword 拼参数
  state.list.loadingMore = false;

  // 清空了输入框：不跳走（跳走会把键盘收掉），只把结果区换成提示
  if (!kw) {
    state.data.posts = [];
    state.list.total = 0;
    state.list.hasMore = false;
    state.list.offset = 0;
    const h0 = document.getElementById('search-head');
    if (h0) h0.innerHTML = searchHeadInner('') + searchBackBtn();
    const b0 = document.getElementById('search-results');
    if (b0) {
      b0.classList.remove('searching');
      b0.innerHTML = postList([], { emptyText: searchEmptyText('') });
    }
    history.replaceState(null, '', '#/search');
    return;
  }

  box.classList.add('searching');
  try {
    const d = await api('/api/posts?scope=feed&offset=0&limit=20' +
      (kw ? '&q=' + encodeURIComponent(kw) : ''));
    if (seq !== searchSeq) return;        // 后发的请求先回来，丢弃旧结果
    state.data.posts = d.posts || [];
    state.list.total = d.total || 0;
    state.list.hasMore = d.hasMore;
    state.list.offset = (d.posts || []).length;
    state.list.scope = 'feed';
    state.list.userId = 0;
    const head = document.getElementById('search-head');
    if (head) head.innerHTML = searchHeadInner(kw) + searchBackBtn();
    const now = document.getElementById('search-results');
    if (now) {
      now.innerHTML = postList(state.data.posts, { emptyText: searchEmptyText(kw) });
      now.classList.remove('searching');
    }
    // 地址栏跟着走（刷新 / 分享能回到这次搜索），但用 replaceState 不走 router，避免整页重建
    history.replaceState(null, '', '#/search' + (kw ? '?q=' + encodeURIComponent(kw) : ''));
  } catch (e) {
    if (box) box.classList.remove('searching');
    toast(e.message, 'err');
  }
}

// 主页统计里的「粉丝 / 关注」：做成可点按钮，点开弹窗看具体是哪些人
function relStat(count, label, tab, ownerId) {
  return '<button type="button" class="stat-btn" data-action="relations" data-tab="' + tab +
    '" data-id="' + ownerId + '" title="看看' + label + '都有谁">' +
    '<b>' + count + '</b>' + label + '</button>';
}

// 粉丝名单是私密的：别人只能看到数字，看不到是谁 —— 所以这里是普通统计项，不是按钮。
// 不做成"点不动"的按钮（那看着像坏了），直接就没有可点的样子。
function plainStat(count, label, why) {
  return '<div title="' + esc(why) + '"><b>' + count + '</b>' + label + '</div>';
}

// 主页统计里的「待审核」：同样做成可点按钮，点开看具体是哪几条
function pendingStat(count) {
  return '<button type="button" class="stat-btn" data-action="pending-posts"' +
    ' title="看看哪些内容还在等审核">' +
    '<b>' + count + '</b>待审核</button>';
}

// 待审核弹窗里的一条：正文 + 图片缩略 + 提交时间
function pendingRowHtml(p) {
  const total = (p.images || []).length;
  const imgs = total
    ? '<div class="pend-imgs">' +
        p.images.slice(0, 4).map((u) =>
          '<img src="' + esc(u) + '" data-zoom="' + esc(u) + '" alt="">').join('') +
        (total > 4 ? '<span class="pend-more">+' + (total - 4) + '</span>' : '') +
      '</div>'
    : '';
  return '<div class="pend-row">' +
    (p.content ? '<div class="pend-text">' + richText(p.content) + '</div>' : '') +
    imgs +
    '<div class="pend-meta">' + icon('clock') + ' 提交于 ' + timeAgo(p.createdAt) + '</div>' +
  '</div>';
}

// 关注/粉丝弹窗里的一行：头像 + 昵称 + 简介 + 关注按钮
function relRowHtml(u) {
  const meta = u.bio
    ? '<div class="rel-bio">' + esc(u.bio) + '</div>'
    : '<div class="rel-bio muted">' + (u.postCount || 0) + ' 篇作品 · ' + (u.followerCount || 0) + ' 粉丝</div>';
  const act = u.isMe
    ? '<span class="rel-self">我</span>'
    : (state.me
      ? '<button type="button" class="btn-follow sm' + (u.isFollowing ? ' on' : '') +
        '" data-action="follow" data-id="' + u.id + '">' + (u.isFollowing ? '已关注' : '+ 关注') + '</button>'
      : '');
  return '<div class="rel-row">' +
    '<a class="rel-link" href="' + (u.isMe ? '#/mine' : '#/user/' + u.id) + '">' + avatarHtml(u, 46) +
      '<div class="rel-info">' +
        '<div class="rel-name">' + esc(u.nickname) + roleBadge(u) + '</div>' +
        '<div class="rel-sub">@' + esc(u.username) + '</div>' + meta +
      '</div></a>' + act +
  '</div>';
}

/* ---------- 主页的公共零件 ---------- */

// 微博式的两个页签：微博 / 相册
function profileTabBtn(key, label, count, cur) {
  return '<button type="button" data-action="profile-tab" data-tab="' + key + '"' +
    (cur === key ? ' class="on"' : '') + '>' + label +
    (count ? '<span class="cnt">' + count + '</span>' : '') + '</button>';
}

// 相册：把这个人所有微博里的图片摊平成九宫格
function photoGrid(posts) {
  const imgs = [];
  (posts || []).forEach((p) => (p.images || []).forEach((u) => {
    imgs.push('<img src="' + esc(u) + '" data-zoom="' + esc(u) + '" loading="lazy" alt="">');
  }));
  if (!imgs.length) return '<div class="photo-empty">还没有发过图片</div>';
  return '<div class="photo-grid">' + imgs.join('') + '</div>';
}

// 主页那块「封面 + 头像 + 名字 + 简介 + 数字 + 页签」由本人和他人两页共用，
// 只有按钮和部分数字的可见性不同，所以拼一份，避免两处各写一遍又慢慢长歪。
/* 关注按钮的三种状态：已关注 / 已申请（私密号，等对方同意）/ 可关注
   —— 私密号上写「+ 关注」会骗人：点下去并不会立刻关注成功，所以单独一个「申请关注」 */
function followBtnHtml(u, d, extraCls) {
  const pending = !!d.followPending;
  const on = !!d.isFollowing;
  let label = '+ 关注', cls = '';
  if (on) { label = '已关注'; cls = ' on'; }
  else if (pending) { label = '已申请'; cls = ' pending'; }
  else if (u.private) { label = '申请关注'; cls = ' req'; }
  return '<button class="btn-follow' + cls + (extraCls ? ' ' + extraCls : '') +
    '" data-action="follow" data-id="' + u.id + '">' + label + '</button>';
}

function profileHeadHtml(u, opts) {
  opts = opts || {};
  const want = state.profileTab;
  // 收藏是私人书签，只有自己主页才有这一栏；别人的主页即便状态残留也要落回饭帖
  const tab = want === 'photos' ? 'photos' : (want === 'favs' && opts.showFavs ? 'favs' : 'posts');
  const act = opts.act || '';
  // 自定义封面：只认站内上传的地址，别的一律回落到默认渐变
  const cv = (u && /^\/uploads\/[A-Za-z0-9._-]+$/.test(String(u.cover || ''))) ? u.cover : '';
  return '<div class="card profile-head">' +
      '<div class="profile-cover' + (cv ? ' has-img' : '') + '"' +
        (cv ? " style=\"background-image:url('" + cv + "')\"" : '') + '>' +
        /* 别人主页原来没有任何返回键，进了就只能靠浏览器后退 —— App 里更没处点。
           浮在封面左上角，压在图上的白胶囊，不跟主题走（封面图本身不随主题变）。 */
        (opts.back
          ? '<button type="button" class="cover-back" data-action="back-page" data-fallback="' +
            esc(state.userFrom || '#/') + '" title="返回" aria-label="返回">' +
            icon('back') + '</button>'
          : '') +
        (opts.coverAct || '') +
      '</div>' +
      '<div class="profile-info">' +
        // 头像 + 昵称包一层：手机上要当成「一组」做底部对齐（桌面 display:contents，布局不变）
        '<div class="profile-id">' + avatarHtml(u, 0) +
          '<div class="profile-name">' +
            // 昵称单独一层 .pn：h2 改 flex 后省略号要挂在文字上，徽标才不会被一起裁掉
            '<h2><span class="pn">' + esc(u.nickname) + '</span>' + roleBadge(u) +
              titleChip(u.title) +
              (u.private ? '<span class="pv-tag" title="私密账号：只有批准的粉丝能看到作品">' +
                icon('lock') + '私密</span>' : '') + '</h2>' +
            '<p>@' + esc(u.username) + '</p>' +
          '</div>' +
        '</div>' +
        (act ? '<div class="profile-act">' + act + '</div>' : '') +
      '</div>' +
      (u.bio ? '<div class="profile-bio">' + esc(u.bio) + '</div>' : '') +
      '<div class="profile-stats">' + (opts.stats || '') + '</div>' +
      (opts.joined ? '<div class="profile-joined">' + icon('calendar') + ' 加入于 ' + timeAgo(u.createdAt) + '</div>' : '') +
      // 数据类入口（监控中心 / 观帖记录）挂在页签上面：放在页签下面会被 sticky 的页签压住，
      // 也会把页签和列表之间的间距撑开
      (opts.tools || '') +
      '<div class="profile-tabs">' +
        profileTabBtn('posts', '饭帖', opts.postCount || 0, tab) +
        profileTabBtn('photos', '相册', opts.photoCount || 0, tab) +
        (opts.showFavs ? profileTabBtn('favs', '收藏', opts.favCount || 0, tab) : '') +
      '</div>' +
    '</div>';
}

function viewMine() {
  const me = state.me;
  if (!me) return '';
  const posts = state.data.posts || [];
  const approved = posts.filter((p) => p.status === 'approved');
  const likes = approved.reduce((s, p) => s + (p.likeCount || 0), 0);
  const photos = approved.filter((p) => p.images && p.images.length);
  const tab = state.profileTab === 'photos' ? 'photos'
    : (state.profileTab === 'favs' ? 'favs' : 'posts');

  const act = '<a class="btn-ghost btn-sm" href="#/edit">' + icon('pencil') + '编辑资料</a>' +
    (isMod() ? '<a class="btn-ghost btn-sm" href="#/review">' + icon('shield') + '审核中心</a>' : '') +
    // 手机上顶栏只留头像/消息，退出挪到这儿
    '<button class="btn-ghost btn-sm hide-desk" data-action="logout">退出</button>';

  const stats =
    '<div><b>' + approved.length + '</b>饭帖</div>' +
    relStat(me.followingCount || 0, '关注', 'following', me.id) +
    relStat(me.followerCount || 0, '粉丝', 'followers', me.id) +
    '<div><b>' + likes + '</b>获赞</div>' +
    (posts.filter((p) => p.status === 'pending').length
      ? pendingStat(posts.filter((p) => p.status === 'pending').length) : '');

  // 封面上不再挂「换封面 / 恢复默认」——那两个按钮搬到「编辑资料」里了，
  // 主页只留一张干净的图。
  return profileHeadHtml(me, {
      act: act, stats: stats, joined: true,
      postCount: posts.length, photoCount: photos.length,
      showFavs: true, favCount: state.data.favTotal || 0,
      // 数据类入口单独一排：塞进按钮区会把「编辑资料 / 审核中心 / 退出」挤成一团
      // 三个入口在手机上一行三等分，文案必须短：写「恰饭监控中心」会挤成省略号
      tools: '<div class="profile-tools' + (me.private ? ' four' : '') + '">' +
        '<a class="ptool" href="#/creator">' + icon('chart') + '监控中心</a>' +
        '<a class="ptool" href="#/history">' + icon('clock') + '观帖记录</a>' +
        '<a class="ptool" href="#/activity">' + icon('calendar') + '活动中心</a>' +
        (me.private
          ? '<a class="ptool" href="#/requests">' + icon('users') + '关注申请' +
            ((state.data.followReqCount || 0)
              ? '<i class="ptool-n">' + state.data.followReqCount + '</i>' : '') + '</a>'
          : '') +
      '</div>'
    }) +
    '<div id="profile-list">' +
      (tab === 'photos'
        ? photoGrid(photos)
        : tab === 'favs'
          ? postList(state.data.favs || [], {
              noMore: true,
              emptyText: '还没有收藏。看到喜欢的饭帖，点一下卡片下面的「收藏」就存到这儿了。'
            })
          : postList(posts, { showStatus: true, noMore: true, emptyText: '你还没有发布任何内容' })) +
    '</div>';
}

function viewUser() {
  const d = state.data.profile;
  if (!d) return '<div class="card empty">加载中…</div>';
  const u = d.user;
  const stats = d.stats || {};
  const posts = d.posts || [];
  const photos = posts.filter((p) => p.images && p.images.length);
  const tab = state.profileTab === 'photos' ? 'photos' : 'posts';

  const act = d.isSelf
    ? '<a class="btn-ghost btn-sm" href="#/edit">' + icon('pencil') + '编辑资料</a>'
    : (state.me
      ? followBtnHtml(u, d, '') +
        '<button class="btn-ghost btn-sm" data-action="msg-open" data-id="' + u.id + '">' +
          icon('chat') + '私信</button>'
      : '');

  // 粉丝 / 关注名单只有本人能看，非本人这两项只给数字（点不动的普通文字，不是灰按钮）
  const statsHtml =
    '<div><b>' + (stats.posts || 0) + '</b>饭帖</div>' +
    (d.isSelf
      ? relStat(u.followingCount || 0, '关注', 'following', u.id)
      : plainStat(u.followingCount || 0, '关注', 'TA 的关注名单不公开')) +
    (d.isSelf
      ? relStat(u.followerCount || 0, '粉丝', 'followers', u.id)
      : plainStat(u.followerCount || 0, '粉丝', 'TA 的粉丝名单不公开')) +
    (stats.likes ? '<div><b>' + stats.likes + '</b>获赞</div>' : '');

  return profileHeadHtml(u, {
      act: act, stats: statsHtml, joined: true,
      postCount: stats.posts || posts.length, photoCount: photos.length,
      back: true
    }) +
    '<div id="profile-list">' +
      (d.privateLocked
        ? '<div class="card empty pv-locked">' + icon('lock') +
          '<div><b>这是一个私密账号</b><br>关注并等对方同意之后，才能看到 TA 的饭帖。</div></div>'
        : tab === 'photos'
          ? photoGrid(photos)
          : postList(posts, { noMore: true, emptyText: 'TA 还没有公开的作品' })) +
    '</div>';
}

function viewPost() {
  const p = state.data.post;
  if (!p) return '<div class="card empty">加载中…</div>';
  const mine = !!state.me && p.author && p.author.id === state.me.id;
  return '<div class="card page-head" style="padding:14px 20px">' +
      '<button type="button" class="btn-ghost" data-action="back-page" data-fallback="' +
        esc(state.postFrom || '#/') + '">' + icon('back') + '返回</button>' +
      '<div class="sub">帖子详情</div>' +
    '</div>' +
    cookCtaHtml(p) + postCard(p, { showStatus: true, inDetail: true }) +
    /* 自己的帖子在详情页永远给一个「谁能看到」入口：
       卡片上的标签只在非公开时出现，公开的帖子就再也找不到改权限的地方了。 */
    (mine
      ? '<button type="button" class="vis-line" data-action="vis-open" data-id="' + p.id + '" style="margin-top:10px">' +
          icon('lock') + '<span>谁能看到这条：<b>' + visText(p.visibility) + '</b></span>' + icon('chev') +
        '</button>'
      : '') +
    // 评论区跟着内容一起往下滚（B 站）：一进来就看得见，不用再点开一个面板
    '<section class="card cmt-sec" id="cmt-sec">' + cmtSectionHtml(p) + '</section>';
}

/* -------- 关注申请（私密账号专用） -------- */

async function loadFollowReqs() {
  if (!state.me) return;
  const d = await api('/api/users/' + state.me.id);
  state.data.followReqs = d.followRequests || [];
  state.data.followReqCount = state.data.followReqs.length;
}

function viewRequests() {
  const list = state.data.followReqs || null;
  const head = '<div class="card page-head ph-act">' +
    '<a class="btn-ghost" href="#/mine">' + icon('back') + '返回</a>' +
    '<div class="sub">关注申请</div>' +
  '</div>';

  if (!list) return head + '<div class="card empty">加载中…</div>';
  if (!list.length) {
    return head + '<div class="card empty">' + icon('users') +
      '<div>还没有人申请关注你。<br>开着「私密账号」时，别人关注你都要先申请，申请会出现在这里。</div></div>';
  }
  const rows = list.map((u) =>
    '<div class="rel-row">' +
      '<a class="rel-link" href="#/user/' + u.id + '">' + avatarHtml(u, 44) +
        '<div class="rel-info">' +
          '<div class="rel-name">' + esc(u.nickname) + '</div>' +
          '<div class="rel-sub">@' + esc(u.username) + ' · ' + (u.postCount || 0) + ' 篇饭帖</div>' +
          '<div class="rel-bio' + (u.bio ? '' : ' muted') + '">' + esc(u.bio || '这个人还没写简介') + '</div>' +
        '</div>' +
      '</a>' +
      '<button class="btn-ghost btn-sm" data-action="fr-reject" data-id="' + u.id + '">拒绝</button>' +
      '<button class="btn-primary btn-sm" data-action="fr-approve" data-id="' + u.id + '">同意</button>' +
    '</div>').join('');
  return head +
    '<div class="card fr-note">' + icon('lock') +
      '<span>同意之后，对方就能看到你的全部饭帖，也会变成你的粉丝。</span></div>' +
    '<div class="card"><div class="rel-list">' + rows + '</div></div>';
}

/* -------- 观帖记录 -------- */

function viewHistory() {
  const items = state.data.history || [];
  const head = '<div class="card page-head ph-act">' +
      '<a class="btn-ghost" href="#/mine">' + icon('back') + '返回</a>' +
      '<div class="sub">观帖记录</div>' +
      (items.length
        ? '<button class="btn-ghost btn-sm page-head-act" data-action="history-clear">' +
          icon('trash') + '清空</button>'
        : '') +
    '</div>';

  if (!items.length) {
    return head + '<div class="card empty">' +
      '<img src="/assets/empty.webp" alt="">' +
      '<div>还没有看过饭帖。<br>点开任意一条内容，这里就会留下记录。</div></div>';
  }

  const rows = items.map((it) => {
    const p = it.post;
    const thumb = (p.images && p.images[0])
      ? '<img class="hist-thumb" src="' + esc(p.images[0]) + '" loading="lazy" alt="">'
      : '<span class="hist-thumb txt">' + icon('chef') + '</span>';
    const txt = (p.content || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return '<a class="hist-item" href="#/post/' + p.id + '">' + thumb +
        '<span class="hist-main">' +
          '<span class="hist-top"><b>' + esc(p.author.nickname) + '</b>' +
            '<span class="hist-t">' + timeAgo(it.viewedAt) + '看过</span></span>' +
          '<span class="hist-text">' + (txt ? esc(txt) : '（只有图片）') + '</span>' +
          '<span class="hist-meta">' +
            icon('eye') + fmtCnt(p.views || 0) +
            '<i>·</i>' + icon('heart') + fmtCnt(p.likeCount || 0) +
            '<i>·</i>' + icon('comment') + fmtCnt(p.commentCount || 0) +
          '</span>' +
        '</span></a>';
  }).join('');

  const more = state.data.historyMore
    ? '<button class="btn-ghost load-more" data-action="history-more">加载更多</button>'
    : '<div class="list-end">就这些了，一共看过 ' + fmtCnt(state.data.historyTotal || items.length) + ' 条</div>';

  return head + '<div class="card hist-list">' + rows + '</div>' + more;
}

/* -------- 恰饭监控中心 -------- */

function creatorStatCard(label, val, ico) {
  return '<div class="cv-card"><span class="cv-ico">' + icon(ico) + '</span>' +
    '<b>' + fmtCnt(val || 0) + '</b><span class="cv-lb">' + label + '</span></div>';
}

/* -------- 趋势线（抖音创作者中心那种折线 + 实时数字） --------
   为什么要按天记：总量只有一个数字，画不出线。后端每个帖子挂一份 days，
   接口汇总成 30 个点，这里按 7 / 30 天取尾部来画。
   SVG 用 viewBox 铺满容器（preserveAspectRatio="none"），线宽靠 vector-effect
   顶住不被拉伸；数据点用 HTML 叠在上面 —— 放 SVG 里的圆会被横向压成椭圆。 */

const CV_METRICS = [
  { k: 'v', label: '浏览', unit: '次浏览' },
  { k: 'l', label: '点赞', unit: '个赞' },
  { k: 'c', label: '评论', unit: '条评论' },
  { k: 'f', label: '收藏', unit: '次收藏' }
];

// 顶边留余量：37 画成 40 的顶，线不贴着上边框
function niceMax(v) {
  if (v <= 4) return 4;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / mag;
  const step = n <= 1 ? 1 : n <= 1.5 ? 1.5 : n <= 2 ? 2 : n <= 3 ? 3 : n <= 5 ? 5 : n <= 7 ? 7 : 10;
  return Math.round(step * mag);
}

// Catmull-Rom 转三次贝塞尔：折线拐角太硬，曲线更像「趋势」
function smoothPath(pts) {
  if (!pts.length) return '';
  if (pts.length === 1) return 'M' + pts[0][0].toFixed(1) + ',' + pts[0][1].toFixed(1);
  let d = 'M' + pts[0][0].toFixed(1) + ',' + pts[0][1].toFixed(1);
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const k = 0.18;
    const c1x = p1[0] + (p2[0] - p0[0]) * k;
    const c1y = p1[1] + (p2[1] - p0[1]) * k;
    const c2x = p2[0] - (p3[0] - p1[0]) * k;
    const c2y = p2[1] - (p3[1] - p1[1]) * k;
    d += ' C' + c1x.toFixed(1) + ',' + c1y.toFixed(1) + ' ' +
      c2x.toFixed(1) + ',' + c2y.toFixed(1) + ' ' + p2[0].toFixed(1) + ',' + p2[1].toFixed(1);
  }
  return d;
}

function creatorCardsHtml(s) {
  s = s || {};
  return '<div class="cv-cards" id="cv-cards">' +
      creatorStatCard('总浏览', s.views, 'eye') +
      creatorStatCard('平均每条', s.avgViews, 'chart') +
      creatorStatCard('总获赞', s.likes, 'heart') +
      creatorStatCard('总收藏', s.favs, 'star') +
      creatorStatCard('总评论', s.comments, 'comment') +
      creatorStatCard('总转发', s.reposts, 'repost') +
    '</div>';
}

// 「今天到现在」这一行：抖音的实时数据就是这个口径 —— 当天 0 点起算
function creatorLiveHtml(t, meta) {
  const today = (t && t.today) || {};
  const yday = (t && t.yesterday) || {};
  const k = meta.k;
  const v = today[k] || 0;
  const y = yday[k] || 0;
  /* 跟昨天比不按百分比：今天才过了一半，分子分母天然不等，傍晚看永远是 -60%，
     容易让人以为掉得厉害。直接给昨天的整天数，自己心里有数。 */
  let cmp = '';
  if (y > 0) {
    cmp = '<span class="cv-live-cmp down">昨日全天 ' + fmtCnt(y) + '</span>';
  } else if (v > 0) {
    cmp = '<span class="cv-live-cmp up">昨天还没有</span>';
  }
  return '<span class="cv-live-dot"></span>' +
    '今日 <b>' + fmtCnt(v) + '</b> ' + meta.unit + cmp;
}

function creatorTrendHtml(d) {
  const t = d.trend || { days: [] };
  const all = t.days || [];
  const range = state.creatorRange === 30 ? 30 : 7;
  const metric = state.creatorMetric || 'v';
  const meta = CV_METRICS.filter((m) => m.k === metric)[0] || CV_METRICS[0];
  const days = all.slice(-range);
  const vals = days.map((x) => x[meta.k] || 0);
  const n = vals.length;
  const maxVal = n ? Math.max.apply(null, vals) : 0;
  const yMax = niceMax(Math.max(1, maxVal));

  // 画布与留白（TOP 给曲线过冲留空间，BOT 留一格给面积收口）
  const W = 1000, H = 260, TOP = 22, BOT = 236;
  const pts = vals.map((v, i) => [
    n <= 1 ? W / 2 : 8 + (i * (W - 16)) / (n - 1),
    BOT - (v / yMax) * (BOT - TOP)
  ]);
  // 全是 0（新号 / 今天才开始记）就别画线了：贴着底边的一条橙线看着像「有数据」
  const line = maxVal > 0 ? smoothPath(pts) : '';
  const area = line
    ? line + ' L' + pts[pts.length - 1][0].toFixed(1) + ',' + BOT +
      ' L' + pts[0][0].toFixed(1) + ',' + BOT + ' Z'
    : '';
  const grid = [0, 1, 2].map((i) => {
    const y = TOP + ((BOT - TOP) * i) / 2;
    return '<line class="cv-gl" x1="0" y1="' + y.toFixed(1) + '" x2="' + W + '" y2="' + y.toFixed(1) + '" />';
  }).join('');

  // 今日那个点 + 峰值那个点：用 HTML 定位，SVG 里的圆会被拉成椭圆
  let dots = '';
  if (n > 1 && maxVal > 0) {
    const pk = vals.indexOf(maxVal);
    if (pk < n - 1) {
      dots += '<i class="cv-pt peak" style="left:' + (pts[pk][0] / W * 100).toFixed(2) +
        '%;top:' + (pts[pk][1] / H * 100).toFixed(2) + '%"></i>';
    }
  }
  if (n && maxVal > 0) {
    dots += '<i class="cv-pt now" style="left:' + (pts[n - 1][0] / W * 100).toFixed(2) +
      '%;top:' + (pts[n - 1][1] / H * 100).toFixed(2) + '%"></i>';
  }

  const peakTip = maxVal > 0
    ? '<span class="cv-peak">峰值 <b>' + fmtCnt(maxVal) + '</b></span>'
    : '';
  const emptyTip = maxVal > 0 ? '' :
    '<div class="cv-chart-empty">今天开始记，明天这里就有线了</div>';

  const xLabels = n
    ? '<div class="cv-chart-x">' +
        '<span>' + days[0].m + '</span>' +
        '<span>' + days[Math.floor((n - 1) / 2)].m + '</span>' +
        '<span>今天</span>' +
      '</div>'
    : '';

  // 老数据只有总数、没有日期：曲线是空的但总量不为 0，必须说明白，不然像数据丢了
  const trendSum = all.reduce((s2, x) => s2 + (x.v || 0), 0);
  const note = (trendSum === 0 && ((d.summary || {}).views || 0) > 0)
    ? '以前的浏览只记了总数，按天的曲线从今天开始记'
    : '按天统计（自然日），只保留最近 30 天';

  // 最近 7 天合计 + 环比前 7 天：抖音那张卡也是这么给结论的
  let weekRow = '';
  if (meta.k === 'v') {
    const l7 = t.last7 || 0, p7 = t.prev7 || 0;
    let pct = '';
    if (p7 > 0) {
      const g = Math.round(((l7 - p7) / p7) * 100);
      pct = '<span class="cv-live-cmp ' + (g >= 0 ? 'up' : 'down') + '">' +
        (g > 0 ? '+' : '') + g + '% 较前 7 天</span>';
    }
    weekRow = '<div class="cv-t-sum">最近 7 天合计 <b>' + fmtCnt(l7) + '</b> 次浏览' + pct + '</div>';
  }

  const rangeBtn = (v, label) => '<button class="cv-rbtn' + (range === v ? ' on' : '') +
    '" data-action="creator-range" data-id="' + v + '">' + label + '</button>';
  const metricChip = (m) => '<button class="cv-mchip' + (metric === m.k ? ' on' : '') +
    '" data-action="creator-metric" data-id="' + m.k + '">' + m.label + '</button>';

  return '<div id="cv-trend-wrap">' +
    '<div class="card cv-trend">' +
      '<div class="cv-t-head">' +
        '<div class="cv-t-title"><b>实时趋势</b>' +
          '<span>' + (range === 30 ? '近 30 天' : '近 7 天') + ' · ' + meta.label + '</span></div>' +
        '<div class="cv-range">' + rangeBtn(7, '7天') + rangeBtn(30, '30天') + '</div>' +
      '</div>' +
      '<div class="cv-live" id="cv-live">' + creatorLiveHtml(t, meta) + '</div>' +
      '<div class="cv-chart">' +
        '<svg class="cv-chart-svg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
          '<defs><linearGradient id="cvGrad" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="var(--brand)" stop-opacity="0.30" />' +
            '<stop offset="100%" stop-color="var(--brand)" stop-opacity="0" />' +
          '</linearGradient></defs>' +
          grid +
          '<path class="cv-area" d="' + area + '" fill="url(#cvGrad)" />' +
          '<path class="cv-line" d="' + line + '" fill="none" vector-effect="non-scaling-stroke" />' +
        '</svg>' +
        peakTip + dots + emptyTip +
      '</div>' +
      xLabels +
      '<div class="cv-metrics">' + CV_METRICS.map(metricChip).join('') + '</div>' +
      weekRow +
      '<div class="cv-t-note">' + note + '</div>' +
    '</div>' +
  '</div>';
}

// 只重画趋势卡：切天数 / 换指标 / 轮询都不整页重绘，滚动位置不会跳
function paintCreatorTrend() {
  const box = document.getElementById('cv-trend-wrap');
  if (!box || !state.data.creator) return;
  box.outerHTML = creatorTrendHtml(state.data.creator);
}

/* 实时刷新：20 秒一轮，只换趋势卡和总览卡的数字。
   页签在后台（document.hidden）时跳过，手机端不会白耗电。 */
let creatorTimer = null;
function stopCreatorPoll() { if (creatorTimer) { clearInterval(creatorTimer); creatorTimer = null; } }
async function pollCreator() {
  if (document.hidden || state.route.name !== 'creator') return;
  try {
    // lite=1：只要总览和趋势，作品列表不用每 20 秒重传一遍
    const d = await api('/api/me/creator?lite=1&sort=' + encodeURIComponent(state.creatorSort || 'views'));
    state.data.creator = Object.assign({}, state.data.creator, { summary: d.summary, trend: d.trend });
    paintCreatorTrend();
    const cards = document.getElementById('cv-cards');
    if (cards) cards.outerHTML = creatorCardsHtml(d.summary);
  } catch (e) { /* 这一轮没刷上就算了，下一轮再来 */ }
}
function startCreatorPoll() {
  stopCreatorPoll();
  creatorTimer = setInterval(pollCreator, 20000);
}

/* -------- 活动中心 --------
   管理员发布活动，登录用户浏览、报名。状态由后端按时间现算（报名中 / 名额已满 /
   报名已截止 / 进行中 / 已结束），前端只负责画，不在本地猜状态。
   时间戳一律毫秒：datetime-local 是「本地时间」，浏览器解析成绝对时刻再传，
   服务端不猜时区。） */

const ACT_TABS = [['all', '全部活动'], ['open', '报名中']];

function toLocalInput(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) +
    'T' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}

function actTimeText(ts) {
  if (!ts) return "待定";
  const d = new Date(ts);
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  const w = '日一二三四五六'[d.getDay()];
  // 跨年的活动必须带年份，不然「1月3日」分不清是今年还是明年
  const y = d.getFullYear() === new Date().getFullYear() ? "" : d.getFullYear() + "年";
  return y + (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + w + ' ' +
    p2(d.getHours()) + ':' + p2(d.getMinutes());
}

/* 起止同一天就只写一次日期：「11月14日 周六 02:03 至 06:03」。
   原来两段都带日期，390 宽下必然折行，第二行还会顶到图标下面。 */
function actRangeText(a) {
  if (!a.endAt) return actTimeText(a.startAt);
  const s1 = new Date(a.startAt), e1 = new Date(a.endAt);
  const sameDay = s1.getFullYear() === e1.getFullYear() &&
    s1.getMonth() === e1.getMonth() && s1.getDate() === e1.getDate();
  if (!sameDay) return actTimeText(a.startAt) + " 至 " + actTimeText(a.endAt);
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  return actTimeText(a.startAt) + ' 至 ' + p2(e1.getHours()) + ':' + p2(e1.getMinutes());
}

function actJoinBtn(a) {
  if (a.joined) {
    return '<button class="act-btn on" data-action="act-quit" data-id="' + a.id + '">' +
      icon('check') + ' 已报名</button>';
  }
  if (!a.canJoin) {
    return '<button class="act-btn off" disabled>' + esc(a.statusText || '已结束') + '</button>';
  }
  return '<button class="act-btn" data-action="act-join" data-id="' + a.id + '">我要参加</button>';
}

function actCardHtml(a) {
  const cover = a.cover
    ? '<img src="' + esc(a.cover) + '" alt="" loading="lazy">'
    : '<span class="act-ph">' + icon('calendar') + '</span>';
  return '<div class="act-card" data-action="act-open" data-id="' + a.id + '">' +
      '<div class="act-cover">' + cover +
        '<span class="act-badge s-' + a.status + '">' + esc(a.statusText) + '</span></div>' +
      '<div class="act-main">' +
        '<h3>' + esc(a.title) + '</h3>' +
        '<div class="act-meta">' + icon('calendar') + actTimeText(a.startAt) + '</div>' +
        (a.place ? '<div class="act-meta">' + icon('pan') + esc(a.place) + '</div>' : '') +
        '<div class="act-foot">' +
          '<span class="act-num">' + fmtCnt(a.signupCount) + ' 人想参加' +
            (a.capacity ? ' · 限 ' + a.capacity + ' 人' : '') + '</span>' +
          // 列表卡片只用来浏览、进详情；报名/退出必须进详情页自己点，卡片上不放报名按钮
          (a.joined ? '<span class="act-joined">' + icon('check') + ' 已报名</span>' : '') +
        '</div>' +
      '</div></div>';
}

function viewActivity() {
  const list = state.data.activities || [];
  const head = '<div class="card page-head ph-act">' +
      '<a class="btn-ghost" href="#/">' + icon('back') + '返回</a>' +
      '<div class="sub">活动中心</div>' +
      (isAdmin()
        ? '<button class="btn-primary btn-sm page-head-act" data-action="act-new">' +
          icon('pen') + '发布活动</button>'
        : '') +
    '</div>';

  const tabs = '<div class="act-tabs">' +
    ACT_TABS.map(([k, label]) =>
      '<button class="act-tab' + (state.actTab === k ? ' on' : '') + '" data-action="act-tab" data-id="' + k + '">' +
        label + (k === 'open' && state.data.activitiesOpen
          ? '<i>' + state.data.activitiesOpen + '</i>' : '') +
      '</button>').join('') +
    '</div>';

  if (!list.length) {
    return head + tabs +
      '<div class="card empty">' +
        '<img src="/assets/empty.webp" alt="">' +
        (isAdmin()
          ? '<div>还没有活动。<br>点右上角「发布活动」写一场试试。</div>'
          : '<div>现在还没有活动。<br>管理员发布后，这里就能报名。</div>') +
      '</div>';
  }

  return head + tabs + '<div class="act-list">' + list.map(actCardHtml).join('') + '</div>';
}

function viewActivityDetail() {
  const a = state.data.activity;
  if (!a) {
    return '<div class="card page-head ph-act">' +
        '<a class="btn-ghost" href="#/activity">' + icon('back') + '活动中心</a>' +
        '<div class="sub">活动详情</div></div>' +
      '<div class="card empty">这个活动不存在，或者已经被删除了。</div>';
  }
  const canEdit = a.mine || isAdmin();
  const head = '<div class="card page-head ph-act">' +
      '<a class="btn-ghost" href="#/activity">' + icon('back') + '活动中心</a>' +
      '<div class="sub">活动详情</div>' +
      (canEdit
        ? '<button class="btn-ghost btn-sm page-head-act" data-action="act-edit" data-id="' + a.id + '">' +
          icon('pencil') + '编辑</button>'
        : '') +
    '</div>';

  const cover = a.cover
    ? '<div class="ad-cover"><img src="' + esc(a.cover) + '" alt=""></div>'
    : '<div class="ad-cover ph">' + icon('calendar') + '</div>';

  const rows = [
    '<div class="ad-row"><span class="ad-k">' + icon('calendar') + '时间</span><span class="ad-v">' +
      actRangeText(a) + '</span></div>',
    a.place ? '<div class="ad-row"><span class="ad-k">' + icon('pan') + '地点</span>' +
      '<span class="ad-v">' + esc(a.place) + '</span></div>' : '',
    a.signupEnd ? '<div class="ad-row"><span class="ad-k">' + icon('clock') + '报名截止</span>' +
      '<span class="ad-v">' + actTimeText(a.signupEnd) + '</span></div>' : '',
    '<div class="ad-row"><span class="ad-k">' + icon('users') + '名额</span><span class="ad-v">' +
      (a.capacity ? a.capacity + ' 人' : '不限人数') +
      '（已报 ' + a.signupCount + '）</span></div>'
  ].join('');

  const signups = state.data.actSignups || [];
  const people = signups.length
    ? '<div class="ad-people">' + signups.map((u) =>
        '<a class="ad-person" href="#/user/' + u.id + '">' + avatarHtml(u, 36) +
        '<span>' + esc(u.nickname) + '</span></a>').join('') + '</div>'
    : '<div class="ad-nobody">还没有人报名，你可以是第一个。</div>';

  const adminRow = !canEdit ? "" :
    '<div class="ad-admin">' +
      (a.status !== 'ended'
        ? '<button class="btn-ghost btn-sm" data-action="act-stop" data-id="' + a.id + '">' +
          icon('lock') + '结束报名</button>'
        : '') +
      '<button class="btn-ghost btn-sm" data-action="act-del" data-id="' + a.id + '">' +
        icon('trash') + '删除活动</button>' +
    '</div>';

  return head +
    '<div class="card ad-card">' + cover +
      '<div class="ad-head"><h2>' + esc(a.title) + '</h2>' +
        '<span class="act-badge s-' + a.status + '">' + esc(a.statusText) + '</span></div>' +
      '<div class="ad-meta">' + rows + '</div>' +
      (a.body ? '<div class="ad-body">' + esc(a.body) + '</div>' : '') +
      adminRow +
    '</div>' +
    '<div class="card ad-sign">' +
      '<div class="ad-sign-head">已报名 <b>' + fmtCnt(a.signupCount) + '</b> 人</div>' +
      people +
    '</div>' +
    '<div class="ad-foot">' + actJoinBtn(a) + '</div>';
}

async function loadActivities() {
  const d = await api('/api/activities?filter=' + (state.actTab === 'open' ? 'open' : 'all'));
  state.data.activities = d.activities || [];
  state.data.activitiesTotal = d.total || 0;
  state.data.activitiesOpen = d.openCount || 0;
}

/* 报名、编辑、结束报名之后统一走这里：在详情页就重拉详情，在列表页就重拉列表。
   直接改本地对象容易漏字段（比如名额满了状态该跟着变），重拉最稳。 */
async function refreshActivityView() {
  if (state.route.name !== 'activity') return;
  if (state.route.id && /^\d+$/.test(state.route.id)) {
    const d = await api('/api/activities/' + state.route.id);
    state.data.activity = d.activity;
    state.data.actSignups = d.signups || [];
  } else {
    await loadActivities();
  }
  render();
}

function openActForm(a) {
  state.actDraft = a ? {
    id: a.id, title: a.title, start: a.startAt, end: a.endAt,
    signup: a.signupEnd, place: a.place, capacity: a.capacity,
    body: a.body, cover: a.cover
  } : { id: 0, title: '', start: 0, end: 0, signup: 0, place: '', capacity: 0, body: '', cover: '' };
  state.modal = { type: 'activity' };
  render();
}

async function saveActivity() {
  const d = state.actDraft || {};
  if (state.actBusy) return;
  const title = String(d.title || '').trim();
  if (title.length < 2) { toast('活动标题至少写 2 个字', 'err'); return; }
  if (!d.start) { toast('请先选活动开始时间', 'err'); return; }
  // 只在「新建」时拦过去时间（编辑老活动不拦，免得改个标题都被卡）；后端 POST 也拦，双保险
  if (!d.id && new Date(d.start).getTime() <= Date.now()) { toast('活动开始时间要选一个还没到的时间，不然一发布别人就报不了名', 'err'); return; }
  const payload = {
    title,
    startAt: new Date(d.start).getTime(),
    endAt: d.end ? new Date(d.end).getTime() : 0,
    signupEnd: d.signup ? new Date(d.signup).getTime() : 0,
    capacity: Number(d.capacity) || 0,
    place: d.place || '',
    body: d.body || '',
    cover: d.cover || ''
  };
  state.actBusy = true;
  try {
    if (d.id) await api("/api/activities/" + d.id, { method: "PATCH", body: payload });
    else await api("/api/activities", { method: "POST", body: payload });
    state.modal = null;
    state.actDraft = null;
    toast(d.id ? '活动已更新' : '活动已发布', 'ok', 'check');
    await refreshActivityView();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    state.actBusy = false;
  }
}

async function setActJoin(id, join) {
  if (state.actBusy) return;
  state.actBusy = true;
  try {
    await api("/api/activities/" + id + "/join", { method: join ? "POST" : "DELETE" });
    toast(join ? '报名成功，记得来' : '已取消报名', 'ok', join ? 'check' : 'cross');
    await refreshActivityView();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    state.actBusy = false;
  }
}

async function stopActivity(id) {
  if (!confirm('结束报名？活动会保留在列表里，但不再接受新的报名。')) return;
  try {
    await api("/api/activities/" + id, { method: "PATCH", body: { action: "close" } });
    await refreshActivityView();
    toast('已结束报名', 'ok', 'lock');
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function delActivity(id) {
  if (!confirm('删除这个活动？报名记录会一起消失，删了就找不回来。')) return;
  try {
    await api("/api/activities/" + id, { method: "DELETE" });
    toast('活动已删除', 'ok', 'trash');
    if (state.route.id) go('#/activity');
    else { await loadActivities(); render(); }
  } catch (e) {
    toast(e.message, 'err');
  }
}

function viewCreator() {
  const d = state.data.creator;
  if (!d) return '<div class="card empty">加载中…</div>';
  const s = d.summary || {};
  const posts = d.posts || [];
  const sort = state.creatorSort || 'views';
  const chip = (k, label) => '<button class="cv-chip' + (sort === k ? ' on' : '') +
    '" data-action="creator-sort" data-id="' + k + '">' + label + '</button>';

  const head = '<div class="card page-head">' +
      '<a class="btn-ghost" href="#/mine">' + icon('back') + '返回</a>' +
      '<div class="sub">恰饭监控中心</div>' +
    '</div>';

  const cards = creatorCardsHtml(s);
  const trend = creatorTrendHtml(d);

  const sub = '<div class="cv-sum">共 ' + (s.posts || 0) + ' 条作品 · 已通过 ' + (s.approved || 0) +
    (s.pending ? ' · 待审核 ' + s.pending : '') +
    (s.featured ? ' · 优秀 ' + s.featured : '') + '</div>';

  if (!posts.length) {
    return head + cards + trend + sub +
      '<div class="card empty"><img src="/assets/empty.webp" alt="">' +
      '<div>还没有作品。<br>发第一条饭帖，这里就会开始记数据。</div></div>';
  }

  const rows = posts.map((p) => {
    const thumb = (p.images && p.images[0])
      ? '<img class="cv-thumb" src="' + esc(p.images[0]) + '" loading="lazy" alt="">'
      : '<span class="cv-thumb txt">' + icon('chef') + '</span>';
    const txt = (p.content || '').replace(/\s+/g, ' ').trim().slice(0, 46);
    const st = p.status === 'approved' ? '' : statusBadge(p.status);
    return '<a class="cv-item" href="#/post/' + p.id + '">' + thumb +
        '<span class="cv-main">' +
          '<span class="cv-text">' + (txt ? esc(txt) : '（只有图片）') + '</span>' +
          '<span class="cv-time">' + timeAgo(p.createdAt) + st + '</span>' +
        '</span>' +
        '<span class="cv-nums">' +
          '<span><b>' + fmtCnt(p.views || 0) + '</b>浏览</span>' +
          '<span><b>' + fmtCnt(p.likeCount || 0) + '</b>赞</span>' +
          '<span><b>' + fmtCnt(p.commentCount || 0) + '</b>评</span>' +
          '<span><b>' + fmtCnt(p.favCount || 0) + '</b>藏</span>' +
        '</span></a>';
  }).join('');

  return head + cards + trend + sub +
    '<div class="cv-tools">' + chip('views', '按浏览') + chip('likes', '按点赞') + chip('new', '按最新') + '</div>' +
    '<div class="card cv-list">' + rows + '</div>';
}
/* -------- 做饭模式 / 厨房急诊 -------- */

/* 详情页底部的入口：正文太短（只有一句话）就不出现，免得拆出来全是空话 */
function cookCtaHtml(p) {
  if (!p || p.status !== 'approved') return '';
  if ((p.content || '').replace(/\s+/g, '').length < 20) return '';
  return '<div class="card cook-cta">' +
      '<div class="cook-cta-ico">' + icon('chef') + '</div>' +
      '<div class="cook-cta-main">' +
        '<b>照着做一遍</b>' +
        '<span>' + chefName() + '把这条帖子拆成几步，一步一屏，灶台边不用划来划去</span>' +
      '</div>' +
      '<button class="btn-primary cook-cta-btn" data-action="cook-open" data-id="' + p.id + '">开始做</button>' +
    '</div>';
}

function cookRoot() {
  let el = document.getElementById('cook-root');
  if (!el) {
    el = document.createElement('div');
    el.id = 'cook-root';
    document.body.appendChild(el);
  }
  return el;
}

function cookStep() {
  const c = state.cook;
  return c.steps[Math.min(c.i, c.steps.length - 1)] || null;
}

function cookHtml() {
  const c = state.cook;
  const total = c.steps.length;
  const s = cookStep();
  const head = '<div class="cook-top">' +
      '<button class="cook-x" data-action="cook-close" title="退出">' + icon('cross') + '</button>' +
      '<div class="cook-title">' +
        '<b>' + esc(c.dish || '这道菜') + '</b>' +
        '<span>' + (c.done ? '做完了' : (total ? '第 ' + (c.i + 1) + ' / ' + total + ' 步' : '准备中')) + '</span>' +
      '</div>' +
      '<button class="cook-read" data-action="cook-speak" title="朗读这一步"' +
        (c.loading || c.err || c.done || !total ? ' disabled' : '') + '>' + icon('volume') + '<span>读一遍</span></button>' +
      /* 小饭：另一个功能，不是一个更聪明的朗读键。
         开着的时候按钮变实心，用户一眼知道摄像头在跑。 */
      '<button class="cook-chef-btn' + (c.chefOn ? ' on' : '') + '" data-action="cook-chef"' +
        ' title="' + (c.chefOn ? chefName() + '正在看，点一下关掉' : '让' + chefName() + '看着锅做') + '">' +
        icon('chef') + '</button>' +
    '</div>' +
    '<div class="cook-prog"><i style="width:' +
      (c.done ? 100 : (total ? Math.round(((c.i + 1) / total) * 100) : 0)) + '%"></i></div>';

  let stage;
  if (c.loading) {
    stage = '<div class="cook-stage"><div class="cook-inner cook-center">' +
        '<div class="cook-ld">' + icon('spark') + '</div>' +
        '<h2>' + chefName() + '在拆步骤…</h2>' +
        '<p>第一次要十几秒，拆完就存在这条帖子上，以后谁打开都是秒开。</p>' +
      '</div></div>';
  } else if (c.err) {
    // 维护中别说「没拆出来」——那听起来像是这条帖子的问题，其实是服务不可用
    const down = /维护|额度/.test(c.err);
    stage = '<div class="cook-stage"><div class="cook-inner cook-center">' +
        '<h2>' + (down ? chefName() + '这会儿不在' : '没拆出来') + '</h2>' +
        '<p>' + esc(c.err) + '</p>' +
        '<button class="cook-btn main" data-action="cook-open" data-id="' + c.postId + '">再试一次</button>' +
      '</div></div>';
  } else if (c.done) {
    stage = '<div class="cook-stage"><div class="cook-inner cook-center cook-done">' +
        '<div class="cook-done-ico">' + icon('check') + '</div>' +
        '<h2>做好了</h2>' +
        '<p>' + esc(c.dish || '这道菜') + '，' + total + ' 步走完。拍张照，发出来让大家看看。</p>' +
        '<button class="cook-btn main" data-action="cook-newpost">' + icon('pen') + '发一条成品</button>' +
        '<button class="cook-btn ghost wide" data-action="cook-close">回到帖子</button>' +
      '</div></div>';
  } else if (s) {
    const timerOn = c.timerEnd || c.timerPaused || c.timerDone;
    // 手机上没有 hover，title 看不到，所以把用法写在按钮下面一行
    const timerWord = c.timerDone ? '再来一轮' : c.timerPaused ? '继续' : c.timerEnd ? '暂停' : '开始';
    const timer = s.timer
      ? '<div class="cook-timer-wrap">' +
          '<button class="cook-timer' + (c.timerPaused ? ' paused' : '') + (c.timerDone ? ' ring' : '') +
            '" data-action="cook-timer" data-sec="' + s.timer + '">' +
            icon('clock') + '<span id="cook-timer-txt">' + (timerOn ? cookTimerText() : '计时 ' + cookClock(s.timer)) + '</span>' +
          '</button>' +
          '<span class="cook-timer-hint" id="cook-timer-hint">点一下' + timerWord + ' · 连点两下重置</span>' +
        '</div>'
      : '';
    const ans = c.answer
      ? '<div class="cook-ans">' +
          '<div class="cook-ans-head">' + icon('spark') + '<b>' + chefName() + '说</b></div>' +
          '<p>' + esc(c.answer) + '</p>' +
          '<div class="cook-ans-note">是厨友经验，不是标准教程；按你家锅的火力微调。生食、半熟禽肉这类，别以它说的为准。</div>' +
        '</div>'
      : '';
    const ask = c.askOpen
      ? '<div class="cook-ask">' +
          '<div class="cook-ask-row">' +
            '<input id="ck-q" maxlength="120" placeholder="比如：汁收不干 / 肉有点柴" value="' + esc(c.draftQ) + '">' +
            '<button class="cook-send" data-action="cook-ask"' + (c.asking ? ' disabled' : '') + '>' +
              (c.asking ? '…' : '问') + '</button>' +
          '</div>' +
          '<div class="cook-chips">' +
            ['太咸', '糊锅', '肉柴', '汁多', '没熟'].map((t) =>
              '<button class="cook-chip" data-action="cook-quick" data-q="' + t + '">' + t + '</button>').join('') +
          '</div>' +
          (c.askErr ? '<div class="cook-err">' + esc(c.askErr) + '</div>' : '') +
        '</div>'
      : '<button class="cook-help-btn" data-action="cook-ask-open">' + icon('comment') + '这一步卡住了？问一句</button>';

    /* 拍给我看：和「问一句」是两条路。问一句要你自己描述，
       说的人在灶台前手忙脚乱，往往说不清；拍一张它自己看更省事。 */
    const lookAns = c.lookAnswer
      ? '<div class="cook-ans">' +
          '<div class="cook-ans-head">' + icon('spark') + '<b>' + chefName() + '看了照片</b></div>' +
          (c.lookSee ? '<div class="cook-see">' + esc(c.lookSee) + '</div>' : '') +
          '<p>' + esc(c.lookAnswer) + '</p>' +
          '<div class="cook-ans-note">它只看得见照片里的东西。熟没熟、能不能吃，还得你自己看一眼——筷子戳一下、拿刀切开确认中心。这只是参考，不能当食品安全依据。</div>' +
        '</div>'
      : '';
    const look = c.lookOpen
      ? '<div class="cook-look">' +
          (c.photo
            ? '<div class="cook-shot"><img src="' + c.photo + '" alt="你刚拍的照片">' +
                '<button class="cook-shot-x" data-action="cook-look-clear">换一张</button></div>' +
              '<div class="cook-ask-row">' +
                '<input id="ck-lq" maxlength="120" placeholder="想让它看什么？（不填也行）" value="' + esc(c.lookQ) + '">' +
                '<button class="cook-send" data-action="cook-look-go"' + (c.looking ? ' disabled' : '') + '>' +
                  (c.looking ? '…' : '看') + '</button>' +
              '</div>'
            : '<button class="cook-shot-add" data-action="cook-look-pick">' +
                icon('image') + '<span>拍一张 / 从相册选</span></button>') +
          (c.looking ? '<div class="cook-look-tip">' + chefName() + '在看照片…</div>' : '') +
          (c.lookErr ? '<div class="cook-err">' + esc(c.lookErr) + '</div>' : '') +
        '</div>'
      : '<button class="cook-help-btn" data-action="cook-look-open">' + icon('image') + '拍给我看</button>';

    stage = '<div class="cook-stage"><div class="cook-inner">' +
        '<div class="cook-num">第 ' + (c.i + 1) + ' 步</div>' +
        '<h1 class="cook-h">' + esc(s.t) + '</h1>' +
        (s.d && s.d !== s.t ? '<p class="cook-d">' + esc(s.d) + '</p>' : '') +
        (s.w ? '<div class="cook-why">' + icon('spark') + '<span>' + esc(s.w) + '</span></div>' : '') +
        timer + ask + look + ans + lookAns +
        (c.approx
          ? '<div class="cook-approx">' + icon('warn') + '原帖写得比较简略，这几步是按家常做法补的，细节以原帖为准</div>'
          : '') +
      '</div></div>';
  } else {
    stage = '<div class="cook-stage"><div class="cook-inner cook-center"><p>没有步骤</p></div></div>';
  }

  const foot = (c.loading || c.err || c.done || !total) ? '' :
    '<div class="cook-foot">' +
      '<button class="cook-btn ghost" data-action="cook-prev"' + (c.i === 0 ? ' disabled' : '') + '>上一步</button>' +
      '<button class="cook-btn main" data-action="cook-next">' +
        (c.i >= total - 1 ? '做好了' : '下一步') + '</button>' +
    '</div>';

  /* 第一次进来问一句。只在本次做饭里问一次：
     「先不用」之后不再弹，想开顶上那个厨师键随时能开 —— 所以不留遗憾。 */
  const intro = (!c.chefOn && !c.chefAsked && !c.loading && !c.err && !c.done && total)
    ? '<div class="cook-chef-intro">' +
        '<div class="cook-chef-in">' +
          '<div class="cook-chef-ico">' + icon('chef') + '</div>' +
          '<div class="cook-chef-txt">' +
            '<b>要不要让' + chefName() + '盯着锅？</b>' +
            '<span>开了它用摄像头看着锅里，该翻面、该关火会说一句。<b>只说不听</b>，不开麦克风。</span>' +
          '</div>' +
          '<div class="cook-chef-btns">' +
            '<button class="cook-chef-yes" data-action="cook-chef">开着</button>' +
            '<button class="cook-chef-no" data-action="cook-chef-skip">不用</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    : '';

  return '<div class="cook-ov" role="dialog" aria-modal="true">' +
      '<div class="cook-shell">' + head + intro + stage + foot + '</div>' +
    '</div>';
}

function cookClock(sec) {
  const s = Math.max(0, Math.round(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function cookTimerText() {
  const c = state.cook;
  if (c.timerPaused) return '已暂停 ' + cookClock(Math.max(0, c.timerLeft) / 1000);
  if (c.timerDone) return '时间到';
  const left = Math.max(0, Math.round((c.timerEnd - Date.now()) / 1000));
  return left > 0 ? '剩 ' + cookClock(left) : '时间到';
}

function paintCook() {
  const root = cookRoot();
  root.innerHTML = state.cook.open ? cookHtml() : '';
  document.documentElement.classList.toggle('cook-on', !!state.cook.open);
}

/* 到点提示音：不引音频文件，用 Web Audio 现搓三声「叮」。
   浏览器要求先有一次用户手势才能播，所以点「计时」时顺手解锁（cookAudioUnlock）。 */
let cookAC = null;
function cookAudioUnlock() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!cookAC) cookAC = new AC();
    if (cookAC.state === 'suspended') cookAC.resume();
  } catch (e) { cookAC = null; }
}
function cookBeep() {
  if (!cookAC) cookAudioUnlock();
  if (!cookAC) return;
  try {
    const t0 = cookAC.currentTime;
    for (let i = 0; i < 3; i++) {
      const o = cookAC.createOscillator();
      const g = cookAC.createGain();
      const t = t0 + i * 0.42;
      o.type = 'sine';
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g); g.connect(cookAC.destination);
      o.start(t); o.stop(t + 0.32);
    }
  } catch (e) { /* 播不了就算了，还有震动和文字 */ }
}

/* 只更新计时那一行，不重绘整屏（重绘会让输入框失焦）。
   剩余时间一律用 timerEnd - Date.now() 算，不靠累加：
   切后台时浏览器会把 setInterval 冻到几十秒一次，回到前台这一下就能校正；
   但「冻住的那段时间」到点也不会响，所以 visibilitychange 里要再拉一次。 */
let cookTick = 0;
function startCookTick() {
  stopCookTick();
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const el = document.getElementById('cook-timer-txt');
    if (!el || !state.cook.timerEnd) return;
    const left = state.cook.timerEnd - Date.now();
    el.textContent = left > 0 ? '剩 ' + cookClock(left / 1000) : '时间到';
    if (left <= 0) {
      stopped = true;          // 先立标志：立刻到点时不建 interval，否则会再响一遍
      stopCookTick();
      state.cook.timerDone = true;
      state.cook.timerEnd = 0;  // 到点就清掉时间戳，否则单击会被当成「正在计时」去暂停
      const btn = document.querySelector('.cook-timer');
      if (btn) btn.classList.add('ring');
      // 到点只改了按钮，提示行要跟着换，否则还停在「点一下暂停」
      const hint = document.getElementById('cook-timer-hint');
      if (hint) hint.textContent = '点一下再来一轮 · 连点两下重置';
      cookBeep();
      toast('时间到，看看锅里', 'ok', 'clock');
      try { if (navigator.vibrate) navigator.vibrate([260, 140, 260]); } catch (e) { /* 忽略 */ }
    }
  };
  tick();
  if (!stopped) cookTick = setInterval(tick, 500);
}
function stopCookTick() {
  if (cookTick) { clearInterval(cookTick); cookTick = 0; }
}

/* AI 维护中 / 额度用完：记一段时间，期间不再自动预请求。
   后端在维护状态下不扣每日次数，这里只是让用户少等几次失败。 */
function aiMarkDown(e) {
  const c = e && e.code;
  if (c === 'AI_MAINTENANCE' || c === 'AI_BUDGET' || c === 'AI_UNUSABLE') {
    state.aiDownUntil = Date.now() + 60000;
    return true;
  }
  return false;
}
function aiDownNow() {
  return Date.now() < (state.aiDownUntil || 0);
}

/* 同一条帖子只请求一次：预拆和「开始做」共用同一个 Promise，不会重复扣次数 */
const cookJobs = new Map();

function cookStepsRequest(postId) {
  const id = Number(postId) || 0;
  if (!id) return Promise.reject(new Error('没有这条帖子'));
  if (cookJobs.has(id)) return cookJobs.get(id);
  const job = api('/api/ai/steps', { method: 'POST', body: { postId: id } });
  cookJobs.set(id, job);
  // 失败就清掉，允许用户点「再试一次」
  job.catch(() => { if (cookJobs.get(id) === job) cookJobs.delete(id); });
  return job;
}

/* 详情页读完帖子的 1 秒后，后台偷偷把步骤拆好：
   用户点「开始做」时（本机模型要十几秒）大概率已经拆完了。
   只在登录时预拆 —— 匿名有每日次数限制，别提前耗掉。 */
function prefetchCook(p) {
  if (!state.me || !p || p.status !== 'approved') return;
  if ((p.content || '').replace(/\s+/g, '').length < 20) return;
  if (cookJobs.has(p.id)) return;
  if (aiDownNow()) return;                 // 刚判定过不可用，别再白试
  setTimeout(() => {
    if (aiDownNow()) return;
    cookStepsRequest(p.id).catch((e) => aiMarkDown(e));
  }, 1000);
}

async function openCook(postId) {
  const p = state.data.post && state.data.post.id === Number(postId) ? state.data.post : null;
  state.cook = {
    open: true, loading: true, err: '', postId: Number(postId) || 0,
    dish: (p && p.content ? String(p.content).split('\n')[0].slice(0, 24) : ''),
    provider: '', approx: false, steps: [], i: 0, done: false,
    timerEnd: 0, timerSec: 0, timerDone: false,
    /* 小饭陪着做：和「照着做一遍」并列的另一件事，默认关，用户自己选 */
    chefOn: false, chefAsked: false,
    askOpen: false, asking: false, draftQ: '', answer: '', answerProvider: '', askErr: '',
    // 拍给我看：photo 是压缩后的 data URL，一直留在 state 里（paintCook 会重绘整屏，
    // 放 DOM 里会被抹掉）；looking 期间按钮显示「在看…」
    photo: '', looking: false, lookQ: '', lookSee: '', lookAnswer: '', lookErr: '', lookOpen: false
  };
  paintCook();
  setModalLock(true);
  cookWakeOn();
  /* 用户从小窗上那个 × 关掉时，把顶部的按钮一起改回来（不重绘整屏） */
  try { if (window.FQChef) window.FQChef.onClose = function () { cookChefPaint(false); }; } catch (e) { /* 忽略 */ }

  try {
    const d = await cookStepsRequest(Number(postId) || 0);
    state.cook.steps = d.steps || [];
    state.cook.dish = d.dish || state.cook.dish;
    state.cook.provider = d.provider || '';
    state.cook.approx = !!d.approx;
    if (!state.cook.steps.length) state.cook.err = '这条帖子写得比较简略，拆不出步骤';
  } catch (e) {
    state.cook.err = e.message || chefName() + '这会儿不在，等会儿再试';
    aiMarkDown(e);
  }
  state.cook.loading = false;
  paintCook();
}

function closeCook() {
  if (!state.cook.open) return;
  /* 先收摄像头：这一步不停流，退出后系统状态栏的绿点会一直亮着 */
  try { if (window.FQChef) window.FQChef.close(); } catch (e) { /* 忽略 */ }
  stopCookTick();
  if (cookTapT) { clearTimeout(cookTapT); cookTapT = 0; }
  try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) { /* 忽略 */ }
  try { if (nativeApp()) nativeApp().stopSpeak(); } catch (e) { /* 忽略 */ }
  cookWakeOff();
  state.cook.open = false;
  state.cook.answer = '';
  state.cook.askOpen = false;
  paintCook();
  // 做饭模式关掉后，弹窗可能还开着，别把它的滚动锁一起解了
  setModalLock(!!state.modal);
}

/* Android 壳（APK）注入了 window.FQNative：WebView 里没有 speechSynthesis，
   Wake Lock 也不一定给，能借原生就借原生，纯浏览器照旧走 Web API。 */
function nativeApp() {
  return (window.FQNative && window.FQNative.platform) ? window.FQNative : null;
}

let cookWake = null;
async function cookWakeOn() {
  try {
    const app = nativeApp();
    if (app) { app.keepAwake(true); return; }
    if (!navigator.wakeLock || cookWake) return;
    cookWake = await navigator.wakeLock.request('screen');
    cookWake.addEventListener('release', () => { cookWake = null; });
  } catch (e) { cookWake = null; }
}
function cookWakeOff() {
  try { const app = nativeApp(); if (app) app.keepAwake(false); } catch (e) { /* 忽略 */ }
  try { if (cookWake) { cookWake.release(); cookWake = null; } } catch (e) { cookWake = null; }
}

function cookSpeak() {
  const s = cookStep();
  if (!s) return;
  /* 小饭可能正在说话。两个 TTS 抢音频焦点，结果是谁都听不清，
     所以点「读一遍」＝ 先让它闭嘴，再念这一屏。 */
  try { if (window.FQChef) window.FQChef.hush(); } catch (e) { /* 忽略 */ }
  try {
    const app = nativeApp();
    if (app) { app.speak(s.t + '。' + (s.d || '')); return; }
  } catch (e) { /* 落到下面的网页朗读 */ }
  if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
    toast('这个浏览器不支持朗读', 'err');
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const v = chefVoice();
    const u = new SpeechSynthesisUtterance(s.t + '。' + (s.d || ''));
    u.lang = 'zh-CN';
    u.rate = v.rate;
    u.pitch = v.pitch;
    window.speechSynthesis.speak(u);
  } catch (e) { toast('朗读没启动起来', 'err'); }
}

/* 陪做角色：只影响「谁在说话」。安全规则在服务端，用户改不到。
   每个角色是独立的一个人，选谁就是谁——没有「危险时自动变另一个人」这回事。

   音色也跟角色走（像导航语音包）：语速、音高各调一档。
   同一个 zh-CN 声音，柒把音高压到 0.62、语速 0.82，出来的就是另一个人在说话；
   阿May 抬到 1.28，是另一个。这是浏览器 TTS 能给的全部差异，够用。 */
const CHEF_VOICE = {
  xiaofan: { rate: 0.95, pitch: 0.95 },
  a7: { rate: 1.12, pitch: 1.12 },
  jun: { rate: 1.18, pitch: 1.06 },   // 阿骏：跑单的，快、利索
  yan: { rate: 0.96, pitch: 1.16 },   // 阿焰：小孩装师傅，慢半拍、音调高
  qi: { rate: 0.82, pitch: 0.62 },
  may: { rate: 1.0, pitch: 1.28 },
  k: { rate: 1.16, pitch: 0.8 },
  custom: { rate: 1.0, pitch: 1.0 }
};

/* 开场白是写死的台词，不调模型：这是这个人开口的第一句，必须一问就准，
   而且不该消耗一次请求。像导航语音包那句话，听一遍就知道是谁。 */
const CHEF_HELLO = {
  xiaofan: function (d) { return d ? d + '是吧，我看着火，有事我出声。' : '我看着火，有事我出声。'; },
  a7: function (d) { return d ? '哎，' + d + '啊？行，火我帮你看着，你忙你的。' : '哎，火我看着，你忙你的。'; },
  jun: function (d) { return d ? '单接了，' + d + '。火我盯着，你快点，凉了就废了。' : '单接了。火我盯着，你快点。'; },
  yan: function (d) { return d ? d + '。嗯。火我接着了，它要闹，我按住它。' : '火我接着了。你做你的，它要闹，我按住它。'; },
  qi: function (d) { return d ? '做' + d + '。我看着。' : '做吧。我看着。'; },
  may: function (d) { return d ? d + '啊？够唔够料啊。我看着啦，有事先讲。' : '我看着啦，唔好急。'; },
  k: function (d) { return d ? '做' + d + '。火我盯着，你稳住。' : '火我盯着，你稳住。'; },
  custom: function (d) { return d ? d + '是吧，我看着火。' : '我看着火。'; }
};

function chefRole() {
  const r = state.me && state.me.cookRole;
  if (r && r.id === 'custom' && r.name) return { id: 'custom', name: r.name };
  if (r && r.id === 'a7') return { id: 'a7', name: '阿七' };
  if (r && r.id === 'jun') return { id: 'jun', name: '阿骏' };
  if (r && r.id === 'yan') return { id: 'yan', name: '阿焰' };
  if (r && r.id === 'qi') return { id: 'qi', name: '柒' };
  if (r && r.id === 'may') return { id: 'may', name: '阿May' };
  if (r && r.id === 'k') return { id: 'k', name: '老K' };
  return { id: 'xiaofan', name: '小饭' };
}
function chefName() { return chefRole().name; }
function chefVoice() { return CHEF_VOICE[chefRole().id] || CHEF_VOICE.custom; }
function chefHello(dish) {
  const f = CHEF_HELLO[chefRole().id] || CHEF_HELLO.custom;
  return f(dish);
}
/* 有自己形象的角色：阿七（两层叠图，转剪刀）、阿骏（121 帧序列，点一下播一遍）。
   其余先借小饭的身子——声音已经换了，脸还没换，好过让灶台边没人。 */
function chefArt() {
  return roleArt(chefRole().id);
}

/* ---------------- 小饭 · 陪着做（可选功能） ----------------
   和「照着做一遍」是并列的两件事：步骤、计时、食谱归 cook 层，
   看和说归 fq-chef.js（它在 body 下另起一层，不受 paintCook 重绘影响）。
   这里只管三件事：什么时候开、开的时候带着第几步、关的时候同步按钮。 */
function cookStepPayload() {
  const c = state.cook;
  const s = cookStep();
  if (!s) return null;
  return { i: c.i, of: c.steps.length, t: s.t, d: s.d || '', w: s.w || '' };
}

/* 只动那个按钮，不重绘整屏 —— 重绘会让 video 之外的东西跟着闪 */
function cookChefPaint(on) {
  const c = state.cook;
  c.chefOn = !!on;
  const b = document.querySelector('.cook-chef-btn');
  if (!b) return;
  b.classList.toggle('on', c.chefOn);
  b.title = c.chefOn ? chefName() + '正在看，点一下关掉' : '让' + chefName() + '看着锅做';
}

async function cookChefToggle() {
  const c = state.cook;
  if (c.chefOn) { cookChefClose(false); return; }
  if (!window.FQChef) { toast('这个版本还没有' + chefName() + '，刷新一下再试', 'err'); return; }
  c.chefAsked = true;
  /* 名单先给：小窗一建起来就把换人条画好，别等用户想换时才发现是空的 */
  try { window.FQChef.setRoles(cookRoleChoices(), chefRole().id, cookPickRole); } catch (e) { /* 忽略 */ }
  try {
    await window.FQChef.open({
      dish: c.dish || '',
      step: cookStepPayload(),
      voice: chefVoice(),
      hello: chefHello,
      art: chefArt(),
      name: chefName()
    });
    /* 摄像头授权弹窗可能停很久。等回来时用户可能已经把做饭模式关了 ——
       那就别再留一个没人管的预览窗在后台耗电。 */
    if (!state.cook.open) { window.FQChef.close(); return; }
    cookChefPaint(true);
    /* 这里原来还有一条 toast「小饭看着了」。屏幕上已经有一句气泡了，
       再说一遍是重复，而且 toast 停在顶部会压住「读一遍」。 */
  } catch (e) {
    cookChefPaint(false);
    toast(e.message || '摄像头打不开', 'err');
  }
  /* 引导条只在「没问过」的时候出现，开完要走一次重绘让它收掉 */
  if (state.cook.open) paintCook();
}

function cookChefClose(silent) {
  try { if (window.FQChef) window.FQChef.close(); } catch (e) { /* 忽略 */ }
  cookChefPaint(false);
  if (!silent && state.cook.open) {
    paintCook();
    toast(chefName() + '不看了，步骤照旧。', 'ok');
  }
}

function cookChefSkip() {
  state.cook.chefAsked = true;
  paintCook();
}

function cookGo(i) {
  const c = state.cook;
  if (!c.steps.length) return;
  const n = Math.max(0, Math.min(c.steps.length - 1, i));
  c.i = n;
  c.answer = '';
  c.answerProvider = '';
  c.askErr = '';
  c.askOpen = false;
  c.draftQ = '';
  c.timerEnd = 0;
  c.timerSec = 0;
  c.timerDone = false;
  c.timerLeft = 0;
  c.timerPaused = false;
  if (cookTapT) { clearTimeout(cookTapT); cookTapT = 0; }
  stopCookTick();
  paintCook();
  const stage = document.querySelector('.cook-stage');
  if (stage) stage.scrollTop = 0;
  /* 翻步是「最该说一句」的时刻，画面也一定变了 —— 不用等像素比对，立刻看一眼。
     小窗没开就什么都不做，别替用户做主。 */
  try {
    if (window.FQChef && window.FQChef.isOpen()) window.FQChef.setStep(cookStepPayload());
  } catch (e) { /* 忽略 */ }
}

function cookNext() {
  const c = state.cook;
  if (c.i >= c.steps.length - 1) {
    c.done = true;
    /* 做完了就别再拍着了：这是别人家的厨房，任务结束还在取画面最招人烦，
       而且系统状态栏那个绿点会一直亮。 */
    cookChefClose(true);
    paintCook();
    return;
  }
  cookGo(c.i + 1);
}

function cookStartTimer(sec) {
  if (!sec) return;
  cookAudioUnlock();          // 点按钮是用户手势，顺手把提示音解锁
  const c = state.cook;
  c.timerSec = sec;
  c.timerEnd = Date.now() + sec * 1000;
  c.timerLeft = 0;
  c.timerPaused = false;
  c.timerDone = false;
  paintCook();
  startCookTick();
}

/* 计时按钮：点一下暂停/继续，连点两下重置。
   单击必须等 260ms 才能确认不是双击 —— 这点延迟换来「不用长按、也不会误触」。 */
function cookTimerPause() {
  const c = state.cook;
  const left = Math.max(0, c.timerEnd - Date.now());
  stopCookTick();
  c.timerLeft = left;
  c.timerEnd = 0;
  c.timerPaused = left > 0;
  paintCook();
}

function cookTimerResume() {
  const c = state.cook;
  c.timerEnd = Date.now() + Math.max(1000, c.timerLeft);
  c.timerLeft = 0;
  c.timerPaused = false;
  c.timerDone = false;
  paintCook();
  startCookTick();
}

function cookTimerToggle(sec) {
  const c = state.cook;
  if (!sec) return;
  if (c.timerPaused) { cookTimerResume(); toast('接着计时', 'ok', 'clock'); return; }
  if (c.timerEnd) { cookTimerPause(); toast('已暂停，再点一下继续', 'ok', 'clock'); return; }
  // 没开始、或者已经响过了：都算开新一轮
  const again = c.timerDone;
  cookStartTimer(sec);
  toast(again ? '新的一轮' : '开始计时 ' + cookClock(sec), 'ok', 'clock');
}

function cookTimerReset() {
  const c = state.cook;
  stopCookTick();
  c.timerEnd = 0;
  c.timerLeft = 0;
  c.timerPaused = false;
  c.timerDone = false;
  paintCook();
  toast('计时已重置', 'ok', 'clock');
}

let cookTapT = 0;
function cookTimerTap(sec) {
  if (!sec) return;
  if (cookTapT) { clearTimeout(cookTapT); cookTapT = 0; cookTimerReset(); return; }
  cookTapT = setTimeout(() => { cookTapT = 0; cookTimerToggle(sec); }, 260);
}

async function cookAsk(question) {
  const c = state.cook;
  const q = String(question || '').trim() || (($('#ck-q') || {}).value || '').trim();
  if (q.length < 2) { toast('说说现在什么情况', 'err'); return; }
  const s = cookStep();
  c.askOpen = true;
  c.asking = true;
  c.draftQ = q;
  c.answer = '';
  c.askErr = '';
  paintCook();
  try {
    const d = await api('/api/ai/help', {
      method: 'POST',
      body: {
        postId: c.postId,
        stepNo: c.i + 1,
        step: s ? s.t : '',
        stepText: s ? s.d : '',
        question: q
      }
    });
    c.answer = d.answer || '';
    c.answerProvider = d.provider || '';
    c.draftQ = '';
    if (!c.answer) c.askErr = chefName() + '没接上话，再问一次试试';
  } catch (e) {
    c.askErr = e.message || '这会儿问不上，先按现在的火候来';
    aiMarkDown(e);
  }
  c.asking = false;
  paintCook();
  /* 原来这里不滚，长回答会被压在底部按钮后面看不见（和拍照那条一样的问题） */
  cookScrollTo('.cook-ans');
}

/* 结果渲染在照片/输入框下面，而 .cook-stage 是个独立的滚动容器。
   不滚过去的话，用户拍完只看到照片和「看」按钮，会以为没反应 —— 明明已经答完了。
   用自己算 scrollTop 而不是 scrollIntoView：后者在嵌套滚动容器里会连外层一起滚。 */
function cookScrollTo(sel) {
  const stage = document.querySelector('.cook-stage');
  if (!stage) return;
  const list = document.querySelectorAll('.cook-stage ' + sel);
  if (!list.length) return;
  const el = list[list.length - 1];
  const st = stage.getBoundingClientRect();
  const et = el.getBoundingClientRect();
  const top = Math.max(0, stage.scrollTop + (et.top - st.top) - 10);
  try { stage.scrollTo({ top, behavior: 'smooth' }); } catch (e) { stage.scrollTop = top; }
}

/* 选图。input 必须临时建、建完就丢：paintCook() 是整屏重绘，
   把 file input 写进 HTML 里，一重绘选中的文件就没了。 */
function cookLookPick() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = 'image/*';
  inp.setAttribute('capture', 'environment');   // 手机上直接开后置摄像头
  inp.onchange = () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    if (!/^image\//.test(f.type || '')) { toast('只能发图片', 'err'); return; }
    cookLookShrink(f).then((url) => {
      if (!url) { toast('这张图没读出来，换一张试试', 'err'); return; }
      const c = state.cook;
      c.photo = url;
      c.lookAnswer = ''; c.lookSee = ''; c.lookErr = '';
      paintCook();
      cookScrollTo('.cook-shot');
    });
  };
  inp.click();
}

/* 上传前先在本地压到长边 896 的 JPEG。
   手机上原图 3~8MB，传上去 base64 还要再胖三分之一；而模型那边反正要缩到
   几百像素，多传的全是白花的流量和等待。压完一般 80~160KB，一秒内传完。 */
function cookLookShrink(file) {
  return new Promise((resolve) => {
    const src = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      try {
        const MAX = 896;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (!w || !h) { URL.revokeObjectURL(src); finish(''); return; }
        const k = Math.min(1, MAX / Math.max(w, h));
        w = Math.max(1, Math.round(w * k));
        h = Math.max(1, Math.round(h * k));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const g = cv.getContext('2d');
        g.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(src);
        finish(cv.toDataURL('image/jpeg', 0.72));
      } catch (e) {
        URL.revokeObjectURL(src);
        finish('');
      }
    };
    img.onerror = () => { URL.revokeObjectURL(src); resolve(''); };
    img.src = src;
  });
}

async function cookLookGo() {
  const c = state.cook;
  if (!c.photo) { toast('先拍一张', 'err'); return; }
  const q = (($('#ck-lq') || {}).value || '').trim();
  const s = cookStep();
  c.looking = true; c.lookErr = ''; c.lookAnswer = ''; c.lookSee = ''; c.lookQ = q;
  paintCook();
  try {
    const d = await api('/api/ai/look', {
      method: 'POST',
      body: {
        postId: c.postId,
        stepNo: c.i + 1,
        step: s ? s.t : '',
        stepText: s ? s.d : '',
        question: q,
        image: c.photo
      }
    });
    c.lookSee = d.see || '';
    c.lookAnswer = d.answer || '';
    if (!c.lookAnswer) c.lookErr = chefName() + '没看清，换个角度再拍一张';
  } catch (e) {
    c.lookErr = e.message || '这会儿看不上，先按现在的火候来';
    aiMarkDown(e);
  }
  c.looking = false;
  paintCook();
  cookScrollTo('.cook-ans');   // 答案在照片下面，滚过去才看得见
}

/* -------- 私信 -------- */

// 会话列表里的每一行（一对一 + 群聊共用一套外壳）
function conversationsHtml() {
  const convs = state.data.conversations || [];
  if (!convs.length) {
    return '<div class="msg-empty">还没有聊天记录<br>去厨友的主页点「私信」开始聊天吧</div>';
  }
  const cur = threadRouteId();
  return convs.map((c) => {
    const isGroup = c.kind === 'group';
    const obj = isGroup ? c.group : c.peer;
    const routeId = isGroup ? ('g' + c.group.id) : String(c.peer.id);
    const on = cur && routeId === cur;
    const last = c.last;
    let preview = '';
    if (!last) {
      preview = isGroup ? '<em>群聊已创建</em>' : '<em>还没有聊过</em>';
    } else if (last.recalled) {
      preview = '<em>' + (last.mine ? '你' : (isGroup ? (last.sender || 'TA') : '对方')) + '撤回了一条消息</em>';
    } else {
      const who = last.mine ? '我：' : (isGroup && last.sender ? last.sender + '：' : '');
      preview = who + (last.shared ? '［转发］一条内容' : esc(last.content || ''));
    }
    return '<a class="msg-conv' + (on ? ' on' : '') + '" href="#/messages/' + routeId + '">' +
      (isGroup ? groupAvatarHtml(c.group, 48) : avatarHtml(c.peer, 48)) +
      '<div class="msg-conv-main">' +
        '<div class="msg-conv-top"><span class="nm">' + esc(obj.nickname || obj.name) + '</span>' +
          (isGroup ? '<span class="msg-conv-tag">' + icon('users') + c.group.memberCount + '</span>' : '') +
          (last ? '<span class="tm">' + timeAgo(last.createdAt) + '</span>' : '') + '</div>' +
        '<div class="msg-conv-sub">' +
          '<span class="last">' + preview + '</span>' +
          (c.unread ? '<span class="msg-unread">' + (c.unread > 99 ? '99+' : c.unread) + '</span>' : '') +
        '</div>' +
      '</div></a>';
  }).join('');
}

// 群头像：有图用图，没有就画一个「多人」圆片（用品牌色底 + users 图标）
function groupAvatarHtml(g, size) {
  if (g.avatar) {
    return '<span class="avatar" style="width:' + size + 'px;height:' + size + 'px">' +
      '<img src="' + esc(g.avatar) + '" alt="" loading="lazy"></span>';
  }
  return '<span class="avatar avatar-group" style="width:' + size + 'px;height:' + size +
    'px;font-size:' + Math.round(size * 0.46) + 'px">' + icon('users') + '</span>';
}

// 私信气泡里的帖子卡片（转发过来的内容）；原帖被删时优雅降级
function shareCardHtml(m) {
  const s = m.post;
  if (!s) return '<div class="msg-share msg-share-gone">' + icon('trash') + ' 这条内容已不存在</div>';
  const img = s.image ? '<img class="msg-share-img" src="' + esc(s.image) + '" loading="lazy" alt="">' : '';
  const text = s.excerpt || (s.image ? '［图片］' : '（无正文）');
  return '<a class="msg-share" href="#/post/' + s.id + '">' +
    '<div class="msg-share-top">' + icon('repost') + ' 转发的内容</div>' +
    '<div class="msg-share-mid">' + img +
      '<div class="msg-share-text">' + esc(text) + '</div></div>' +
    '<div class="msg-share-author">' + avatarHtml(s.author, 20) + '<span>' + esc(s.author.nickname) + '</span></div>' +
  '</a>';
}

// 消息里带的「引用」块（点它滚到原消息）
function quoteBlockHtml(m) {
  const q = m.quote;
  if (!q) return '';
  const gone = q.gone ? ' quote-gone' : '';
  const who = q.mine ? '你' : (q.nickname || '');
  const text = q.content || '';
  return '<span class="quote' + gone + '" data-action="msg-quote-jump" data-id="' + q.id + '">' +
      '<b>' + esc(who ? who + '：' : '') + '</b>' + esc(text.slice(0, 70)) + '</span>';
}

// 撤回占位
function recalledHtml(m, t) {
  const who = m.mine ? '你' : (t && t.kind === 'group' ? ((m.from && m.from.nickname) || '群友') : (t && t.peer ? t.peer.nickname : 'TA'));
  return '<span class="msg-recalled">' + esc(who) + '撤回了一条消息</span>';
}

// 聊天窗口里的消息气泡（带日期分隔 / 引用 / 撤回 / 群成员头像与昵称）
/* ---------- 私信 · 对话页（2026-11-09 按抖音私信的结构重写） ----------
   骨架三段，都是定死的：标题栏 / 消息流 / 输入条。
   消息流外面多包一层 #msg-list，用 flex-end 把内容压到底部 —— 抖音、微信都这样，
   只有几条消息时不会飘在顶上留一大片空白。
   输入条是 flex:0 0 auto 的独立一行，textarea 按内容自己长高（1~4 行），
   消息再多也压不到它 —— 「聊天框显示不完整」这类问题跟消息多少彻底脱钩。 */
function stampLabel(ts) {
  const d = new Date(ts), now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (same(d, now)) return hm;
  const yd = new Date(now.getTime() - 86400000);
  if (same(d, yd)) return '昨天 ' + hm;
  if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
}

function threadBodyHtml() {
  const t = state.data.thread;
  if (!t || (!t.peer && !t.group)) return '';
  const msgs = t.messages || [];
  if (!msgs.length) {
    const who = t.kind === 'group' ? t.group.name : t.peer.nickname;
    return '<div class="msg-thread-empty">' + (t.kind === 'group' ? '群聊已建好' : '和 ' + esc(who) + ' 还没有聊过') +
      '<br>' + icon('wave') + ' 打个招呼吧</div>';
  }
  let out = '';
  let lastAt = 0;
  for (const m of msgs) {
    /* 时间条只在「第一条」和「距上一条超过 10 分钟」时画，抖音就是这种疏密，
       每条都挂时间会把屏幕变成日志。 */
    if (!lastAt || m.createdAt - lastAt > 10 * 60 * 1000) {
      out += '<div class="msg-stamp">' + stampLabel(m.createdAt) + '</div>';
    }
    lastAt = m.createdAt;
    // 撤回的：居中灰条占位，不画气泡
    if (m.recalled) {
      out += '<div class="msg-row recalled-row" data-mid="' + m.id + '">' + recalledHtml(m, t) + '</div>';
      continue;
    }
    const card = m.postId ? shareCardHtml(m) : '';
    const quote = m.quote ? quoteBlockHtml(m) : '';
    out += '<div class="msg-row ' + (m.mine ? 'mine' : 'their') + '" data-mid="' + m.id + '">' +
      avatarHtml(m.mine ? state.me : (t.kind === 'group' ? (m.from || { id: 0, nickname: '群友' }) : t.peer), 36) +
      '<div class="bubble-wrap">' +
        (t.kind === 'group' && !m.mine && m.from ? '<div class="bubble-name">' + esc(m.from.nickname) + '</div>' : '') +
        '<div class="bubble' + (card ? ' bubble-share' : '') + (quote ? ' has-quote' : '') + '" data-action="msg-menu" data-id="' + m.id + '">' +
          quote +
          (m.content ? richText(m.content) : '') +
          card +
        '</div>' +
        (state.msgMenu === m.id ? msgMenuHtml(m) : '') +
      '</div>' +
    '</div>';
  }
  return out;
}

function threadHtml() {
  const tid = threadRouteId();
  if (!tid) {
    return '<div class="msg-blank"><div class="msg-blank-ico">' + icon('chat') + '</div>' +
      '<p>选一个聊天，或者去厨友主页点「私信」开始</p></div>';
  }
  const t = state.data.thread;
  if (!t || (!t.peer && !t.group)) return '<div class="msg-blank"><p>加载中…</p></div>';

  let head;
  if (t.kind === 'group') {
    head = '<div class="msg-head">' +
        '<a class="msg-back" href="#/messages" title="返回">' + icon('back') + '</a>' +
        groupAvatarHtml(t.group, 32) +
        '<span class="msg-head-name">' + esc(t.group.name) +
          '<span class="msg-gcount">' + icon('users') + t.group.memberCount + ' 人</span></span>' +
        '<button class="msg-head-user" data-action="group-info">成员 ›</button>' +
      '</div>';
  } else {
    head = '<div class="msg-head">' +
        '<a class="msg-back" href="#/messages" title="返回">' + icon('back') + '</a>' +
        avatarHtml(t.peer, 32) +
        '<a class="msg-head-name" href="#/user/' + t.peer.id + '">' + esc(t.peer.nickname) + roleBadge(t.peer) + '</a>' +
        '<a class="msg-head-user" href="#/user/' + t.peer.id + '">主页 ›</a>' +
      '</div>';
  }
  const form = '<div class="msg-form" id="msg-form">' + quoteBarHtml() +
      '<div class="msg-form-row">' +
        '<textarea id="msg-input" rows="1" maxlength="1000" placeholder="发消息…" title="Enter 发送，Shift+Enter 换行">' + esc(state.msgDraft) + '</textarea>' +
        '<button class="msg-send' + (state.msgDraft ? ' on' : '') + '" data-action="msg-send" data-id="' + tid + '">发送</button>' +
      '</div>' +
    '</div>';
  return head + '<div class="msg-body" id="msg-body"><div class="msg-list" id="msg-list">' + threadBodyHtml() + '</div></div>' + form;
}

/* 输入框：按内容长高（1 行 → 最多 4 行），有字才点亮发送键。
   每次重绘后重挂一次（元素是新建的），监听器随元素一起销毁，不会累积。 */
function bindMsgInput() {
  const ta = $('#msg-input');
  if (!ta) return;
  const grow = function () {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 96) + 'px';
    const btn = $('.msg-send');
    if (btn) btn.classList.toggle('on', !!ta.value.trim());
  };
  ta.addEventListener('input', grow);
  /* 聚焦后把输入条顶到可见区最下面：安卓 WebView 里软键盘弹起时
     浏览器有时只滚半截，光标就贴在键盘边。scrollIntoView 兜这一下。 */
  ta.addEventListener('focus', function () {
    setTimeout(function () { ta.scrollIntoView({ block: 'nearest' }); }, 260);
  });
  grow();
}

// 点气泡弹出的操作菜单：引用 / 撤回 / 删除
// 撤回只对自己 2 分钟内的消息出现。服务端给 canRecall，本地再按时间补一枪 ——
// 页面停着不动时 canRecall 不会自己过期，不补判会出现「点了报超时」。
function msgMenuHtml(m) {
  const inTime = Date.now() - m.createdAt <= 2 * 60 * 1000 + 5000;
  const canRecall = !m.recalled && m.canRecall === true && inTime;
  return '<div class="msg-menu">' +
      '<button data-action="msg-quote" data-id="' + m.id + '">' + icon('comment') + '引用</button>' +
      (canRecall ? '<button data-action="msg-recall" data-id="' + m.id + '">' + icon('repost') + '撤回</button>' : '') +
      '<button class="danger" data-action="msg-delete" data-id="' + m.id + '">' + icon('trash') + '删除</button>' +
    '</div>';
}

// 正在引用某条消息时，输入框上方的小条
function quoteBarHtml() {
  const q = state.msgQuote;
  if (!q) return '';
  return '<div class="quote-bar">' + icon('comment') +
      '<span class="qb-text"><b>' + esc(q.mine ? '引用自己' : (q.nickname || 'TA')) + '：</b>' +
        esc((q.content || '').slice(0, 60)) + '</span>' +
      '<button class="qb-x" data-action="msg-quote-cancel" title="取消引用">' + icon('cross') + '</button>' +
    '</div>';
}


function viewMessages() {
  if (!state.me) return '';
  const tid = threadRouteId();
  const unread = state.data.unreadMsgs || 0;
  return '<div class="msg-page">' +
      '<div class="msg-side' + (tid ? ' hide-sm' : '') + '">' +
        '<div class="msg-side-head"><b>' + icon('chat') + ' 私信</b>' +
          '<button class="msg-newgroup" data-action="group-new" title="发起群聊">' + icon('users') + '发起群聊</button></div>' +
        '<div class="msg-convs">' + conversationsHtml() + '</div>' +
      '</div>' +
      '<div class="msg-main' + (tid ? '' : ' hide-sm') + '">' + threadHtml() + '</div>' +
    '</div>';
}

// 只重绘消息流（发送 / 收到新消息时用，避免整页重渲染打断输入）
function paintThread() {
  const list = $('#msg-list');
  const body = $('#msg-body');
  if (!list) return;
  /* 只有当用户本来就在底部附近时才自动滚到底 —— 翻历史记录时来一条新消息，
     不能把人从上面一把拽下来。 */
  const nearBottom = !body || (body.scrollHeight - body.scrollTop - body.clientHeight < 96);
  list.innerHTML = threadBodyHtml();
  if (nearBottom) scrollThread();
}
function paintConversations() {
  const box = $('.msg-convs');
  if (box) box.innerHTML = conversationsHtml();
}
function scrollThread() {
  const body = $('#msg-body');
  if (body) body.scrollTop = body.scrollHeight;
}
// 回到第一条（进会话时用：记录从上往下读）
function scrollThreadTop() {
  const body = $('#msg-body');
  if (body) body.scrollTop = 0;
}

let msgTimer = null;
function stopMsgPoll() { if (msgTimer) { clearInterval(msgTimer); msgTimer = null; } }
function msgApiBase(tid) {
  return isGroupId(tid) ? ('/api/groups/' + String(tid).slice(1) + '/messages') : ('/api/messages/' + tid);
}
function startMsgPoll() {
  stopMsgPoll();
  msgTimer = setInterval(async () => {
    if (document.hidden) return;
    if (state.route.name !== 'messages') { stopMsgPoll(); return; }
    const tid = threadRouteId();
    if (!tid || !state.data.thread) return;
    try {
      /* 拉最近 40 条做核对，而不是只拉 after 之后的新消息：
         撤回和「仅自己删除」改的是已有消息，只拉增量永远同步不到 —— 对方撤回了这边还看得见。 */
      const d = await api(msgApiBase(tid) + '?last=40');
      mergeThread(d.messages || []);
      loadConversations().then(paintConversations).catch(() => {});
    } catch (e) { /* ignore */ }
  }, 4000);
}

/* 把最新一页合并进本地：新消息追加、撤回/引用失效替换、对方删掉的移除 */
function mergeThread(fresh) {
  const t = state.data.thread;
  if (!t || !fresh.length) return;
  const msgs = t.messages || (t.messages = []);
  const at = new Map(msgs.map((m, i) => [m.id, i]));
  let changed = false;
  const minFresh = fresh[0].id;
  for (const m of fresh) {
    const i = at.get(m.id);
    if (i === undefined) { msgs.push(m); changed = true; continue; }
    const old = msgs[i];
    if (old.recalled !== m.recalled || old.content !== m.content ||
        !!(old.quote && old.quote.gone) !== !!(m.quote && m.quote.gone)) {
      msgs[i] = Object.assign(old, m);
      changed = true;
    }
  }
  // 这一页里已经不返回的，是对自己删除了
  const keepIds = new Set(fresh.map((m) => m.id));
  const kept = msgs.filter((m) => m.id < minFresh || keepIds.has(m.id));
  if (kept.length !== msgs.length) { t.messages = kept; changed = true; }
  if (changed) paintThread();
}

async function sendMessage(tid) {
  const el = $('#msg-input');
  const content = (el ? el.value : state.msgDraft || '').trim();
  if (!content) return;
  const quoteId = state.msgQuote ? state.msgQuote.id : 0;
  state.msgDraft = '';
  if (el) el.value = '';
  try {
    const body = { content };
    if (quoteId) body.quoteId = quoteId;
    const d = await api(msgApiBase(tid), { method: 'POST', body });
    if (state.data.thread && threadRouteId() === String(tid)) {
      state.data.thread.messages = (state.data.thread.messages || []).concat([d.message]);
      state.msgQuote = null;
      render();  // 清掉引用条 + 重绘消息区
      scrollThread();
    }
    await loadConversations();
    paintConversations();
  } catch (e) {
    toast(e.message, 'err');
    state.msgDraft = content;
    if (el) el.value = content;
  }
}

/* 长按 / 点气泡弹出的操作：撤回、删除、引用 */
async function recallMessage(id) {
  try {
    await api('/api/messages/' + id + '/recall', { method: 'POST' });
    state.msgMenu = 0;
    const msgs = (state.data.thread && state.data.thread.messages) || [];
    const m = msgs.find((x) => x.id === id);
    if (m) { m.recalled = true; m.content = ''; m.postId = 0; }
    paintThread();
    toast('已撤回', 'ok', 'check');
    loadConversations().then(paintConversations).catch(() => {});
  } catch (e) { toast(e.message, 'err'); }
}
async function deleteMessage(id) {
  try {
    await api('/api/messages/' + id + '/delete', { method: 'POST' });
    state.msgMenu = 0;
    const t = state.data.thread;
    if (t) t.messages = (t.messages || []).filter((x) => x.id !== id);
    paintThread();
    toast('已删除', 'ok', 'trash');
    loadConversations().then(paintConversations).catch(() => {});
  } catch (e) { toast(e.message, 'err'); }
}
function startQuote(id) {
  const msgs = (state.data.thread && state.data.thread.messages) || [];
  const m = msgs.find((x) => x.id === id);
  if (!m) return;
  state.msgQuote = {
    id: m.id,
    content: m.postId ? '［转发］一条内容' : (m.content || ''),
    nickname: m.mine ? '' : ((m.from && m.from.nickname) || (state.data.thread.peer && state.data.thread.peer.nickname) || ''),
    mine: !!m.mine
  };
  state.msgMenu = 0;
  render();
  const el = $('#msg-input'); if (el) el.focus();
}
function quoteJump(id) {
  const row = document.querySelector('.msg-row[data-mid="' + id + '"]');
  if (!row) { toast('原消息不在这段记录里', 'err'); return; }
  row.classList.add('flash');
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  setTimeout(() => row.classList.remove('flash'), 1200);
}

/* -------- 建群 -------- */
function openGroupModal() {
  state.modal = { type: 'group' };
  state.groupPick = [];
  state.groupName = '';
  state.data.groupCands = null;
  render();
  const el = $('#group-name'); if (el) el.focus();
  // 候选名单异步补上（拉完只重绘弹窗里的列表，避免打断输入）
  loadGroupCandidates().then((list) => {
    state.data.groupCands = list;
    if (state.modal && state.modal.type === 'group') {
      const nm = $('#group-name'); if (nm) state.groupName = nm.value;
      render();
      const back = $('#group-name'); if (back) { back.focus(); back.setSelectionRange(back.value.length, back.value.length); }
    }
  }).catch(() => { state.data.groupCands = []; if (state.modal && state.modal.type === 'group') render(); });
}
async function leaveGroup(id) {
  const gid = String(id).replace(/^g/, '');
  const g = (state.data.thread && state.data.thread.group) || state.modal.group || {};
  const isOwner = state.me && g.ownerId === state.me.id;
  if (!confirm(isOwner ? '解散这个群？群聊记录会一起清掉。' : '退出这个群？')) return;
  try {
    await api('/api/groups/' + gid, { method: 'DELETE' });
    state.modal = null;
    toast(isOwner ? '群已解散' : '已退出群聊', 'ok', 'check');
    await loadConversations();
    go('#/messages');
  } catch (e) { toast(e.message, 'err'); }
}
async function loadGroupCandidates() {
  // 拉「最近聊过的人 + 我关注的人」当候选，去重
  const out = [];
  const seen = new Set();
  const push = (u) => { if (u && u.id && !seen.has(u.id) && (!state.me || u.id !== state.me.id)) { seen.add(u.id); out.push(u); } };
  try {
    const d = await api('/api/conversations');
    (d.conversations || []).forEach((c) => { if (c.kind === 'dm') push(c.peer); });
  } catch (e) { /* ignore */ }
  try {
    const me = state.me;
    const ids = (me && me.following) || [];
    for (const id of ids.slice(0, 30)) {
      try { const u = await api('/api/users/' + id); push(u.user || u); } catch (e) { }
    }
  } catch (e) { /* ignore */ }
  return out;
}
async function createGroup() {
  const name = (($('#group-name') || {}).value || state.groupName || '').trim();
  if (!name) { toast('给群起个名字吧', 'err'); return; }
  if (!state.groupPick.length) { toast('至少拉一位厨友进群', 'err'); return; }
  try {
    const d = await api('/api/groups', { method: 'POST', body: { name, memberIds: state.groupPick } });
    state.modal = null;
    await loadConversations();
    toast('群聊已创建', 'ok', 'users');
    go('#/messages/g' + d.group.id);
  } catch (e) { toast(e.message, 'err'); }
}

/* -------- 审核中心 -------- */

function viewReview() {
  const mode = state.reviewMode;
  const stats = state.data.stats || {};

  const modes = [['posts', '内容审核'], ['reports', '举报处理']];
  // 反馈是「用户找管理员」，审核员管不了（要能回复），所以只给管理员
  if (isAdmin()) { modes.push(['apps', '审核员申请'], ['users', '用户管理'], ['feedback', '问题反馈']); }
  const fbOpen = stats.openFeedback || 0;
  const modeTabs = '<div class="review-modes">' + modes.map(([k, l]) =>
    '<button class="rm-tab' + (mode === k ? ' on' : '') + '" data-action="review-mode" data-tab="' + k + '">' + l +
    (k === 'reports' && stats.openReports ? '<span class="rm-badge">' + stats.openReports + '</span>' : '') +
    (k === 'feedback' && fbOpen ? '<span class="rm-badge">' + fbOpen + '</span>' : '') +
    '</button>').join('') + '</div>';

  const head = '<div class="card" style="overflow:hidden">' +
      '<div class="page-head" style="padding:16px 20px 12px">' +
        '<div><h2>' + icon('shield') + '审核中心</h2>' +
        '<div class="sub">待处理 ' + (stats.pending || 0) + ' 条 · 已通过 ' + (stats.approved || 0) +
        ' 条 · 已驳回 ' + (stats.rejected || 0) + ' 条</div></div>' +
      '</div>' + modeTabs +
    '</div>';

  if (mode === 'posts') return head + reviewPosts();
  if (mode === 'reports') return head + reviewReports();
  if (mode === 'apps') return head + reviewApps();
  if (mode === 'feedback') return head + reviewFeedback();
  return head + reviewUsers();
}

/* 问题反馈列表（管理员）：左边是用户说的话，右边是处理动作。
   一次只处理一条，回一句就够 —— 反馈不需要工单系统那一套。 */
/* 反馈里那条「提交位置」：新记录是「帖子详情 #/post/12」，老记录是裸 hash。
   有 hash 就做成链接 —— 管理员点一下直接跳到出事那页，比照着文字找强。
   （POST_SKIP 里有 a，点它不会触发「打开帖子」的卡片点击。） */
function fbPageText(page) {
  if (!page) return '';
  const i = page.indexOf(' #/');
  if (i < 0) return esc(page);
  const label = page.slice(0, i);
  const hash = page.slice(i + 1);
  return esc(label) + ' <a class="fb-page-a" href="' + esc(hash) + '">' + esc(hash) + '</a>';
}

function reviewFeedback() {
  const tab = state.fbTab || 'open';
  const list = state.data.feedback || [];
  const tabBtn = (k, l) =>
    '<button class="' + (tab === k ? 'on' : '') + '" data-action="fb-tab" data-tab="' + k + '">' + l + '</button>';
  const rows = list.length
    ? list.map((f) => {
        const done = f.status === 'done';
        return '<div class="fb-row' + (done ? ' done' : '') + '">' +
          '<div class="fb-row-head">' +
            '<span class="fb-kind">' + esc(f.typeText) + '</span>' +
            '<a class="fb-user" href="#/user/' + f.user.id + '">' + esc(f.user.nickname) + '</a>' +
            '<span class="post-meta">' + timeAgo(f.createdAt) + '</span>' +
            (done ? '<span class="badge badge-approved">' + icon('check') + '已处理</span>' : '') +
          '</div>' +
          '<div class="fb-row-body">' + esc(f.text) + '</div>' +
          ((f.images || []).length
            ? '<div class="fb-row-imgs">' + f.images.map((u) =>
                '<img src="' + esc(u) + '" data-zoom="' + esc(u) + '" loading="lazy" alt="反馈截图">').join('') +
              '</div>'
            : '') +
          (f.page ? '<div class="fb-row-page">' + icon('eye') + '提交位置 ' + fbPageText(f.page) + '</div>' : '') +
          (done && f.reply ? '<div class="fb-row-reply">' + icon('chat') + '你回的：' + esc(f.reply) + '</div>' : '') +
          (done
            ? '<div class="fb-row-act"><button class="btn-sm btn-ghost2" data-action="fb-reopen" data-id="' + f.id + '">重新打开</button></div>'
            : '<div class="fb-row-act">' +
                '<input class="fb-reply" data-reply-for="' + f.id + '" maxlength="300" placeholder="回一句（会发给 TA，可不填）">' +
                '<button class="btn-sm btn-approve" data-action="fb-done" data-id="' + f.id + '">' + icon('check') + '处理完</button>' +
              '</div>') +
        '</div>';
      }).join('')
    : '<div class="card empty"><img src="/assets/empty.webp" alt=""><div>' +
      (tab === 'open' ? '没有待处理的反馈，干净。' : '还没有处理过的反馈') + '</div></div>';
  return '<div class="card review-tabs">' + tabBtn('open', '待处理') + tabBtn('done', '已处理') + '</div>' + rows;
}

function reviewPosts() {
  const tab = state.reviewTab;
  const list = state.data.reviewPosts || [];
  const tabBtn = (key, label) =>
    '<button class="' + (tab === key ? 'on' : '') + '" data-action="review-tab" data-tab="' + key + '">' + label + '</button>';

  const items = list.length
    ? list.map((p) => {
        const showActions = p.status === 'pending' || p.status === 'approved';
        // 评优就在审核台上下手：审核员一天要过几十条，让他为了「评优」再回首页翻一遍不现实。
        // 规则和首页那颗按钮、以及后端完全一致：已通过 + 别人的 + 没标风险。
        const canFeat = p.status === 'approved' && p.author.id !== state.me.id && !p.riskNote;
        return '<div class="rv-box">' +
          '<div class="post-head">' + avatarHtml(p.author, 34) +
            '<a class="post-name" href="#/user/' + p.author.id + '">' + esc(p.author.nickname) + '</a>' +
            '<span class="post-meta">' + timeAgo(p.createdAt) + '</span>' +
            statusBadge(p.status) +
          '</div>' +
          (p.content ? '<div class="post-text">' + richText(p.content) + '</div>' : '') +
          (p.images && p.images.length ? imgsHtml(p.images) : '') +
          (p.status === 'rejected' && p.rejectReason
            ? '<div class="reject-note">驳回理由：' + esc(p.rejectReason) + '</div>' : '') +
          (showActions
            ? '<div class="rv-reasons">' + REJECT_REASONS.map((r) =>
                '<button type="button" class="rv-chip" data-action="reject-reason" data-id="' + p.id +
                '" data-r="' + esc(r) + '">' + esc(r) + '</button>').join('') +
              '</div>' +
              '<div class="rv-actions">' +
                '<input class="rv-reason" data-reason-for="' + p.id + '" placeholder="补充一句（可选）" maxlength="60">' +
                '<span class="spacer"></span>' +
                (canFeat
                  ? '<button class="btn-sm btn-feat' + (p.featured ? ' on' : '') + '" data-action="feature" data-id="' + p.id + '"' +
                      ' title="' + (p.featured ? '从「优秀饭帖」里撤下来' : '把这条作品挂进「优秀饭帖」') + '">' +
                      icon(p.featured ? 'medal-fill' : 'medal') + (p.featured ? '已评优' : '评优') + '</button>'
                  : (p.status === 'approved' && p.riskNote
                      ? '<span class="rv-nofeat" title="标了安全风险的作品不进「优秀饭帖」，这是对外承诺">' +
                          icon('warn') + '不参与评优</span>'
                      : '')) +
                (p.status === 'pending' || p.status === 'approved'
                  ? '<label class="rv-risk" title="生腌、半熟、野采这类：放行但挂一句风险提醒">' +
                      '<input type="checkbox" data-risk-for="' + p.id + '"' + (p.riskNote ? ' checked' : '') + '>' +
                      '<span>标风险</span></label>'
                  : '') +
                (p.status === 'pending'
                  ? '<button class="btn-sm btn-approve" data-action="approve" data-id="' + p.id + '">' + icon('check') + '通过</button>'
                  : '') +
                '<button class="btn-sm btn-reject" data-action="reject" data-id="' + p.id + '">' + icon('cross') + ' ' +
                  (p.status === 'pending' ? '驳回' : '下架') + '</button>' +
              '</div>'
            : '') +
        '</div>';
      }).join('')
    : '<div class="card empty"><img src="/assets/empty.webp" alt=""><div>' +
      (tab === 'pending' ? '审核队列是空的，辛苦了！' : '这里还没有内容') + '</div></div>';

  return '<div class="card" style="overflow:hidden">' +
      '<div class="review-tabs">' +
        tabBtn('pending', '待审核') + tabBtn('approved', '已通过') + tabBtn('rejected', '已驳回') +
      '</div>' +
    '</div>' + items;
}

function reviewReports() {
  const list = state.data.reports || [];
  if (!list.length) {
    return '<div class="card empty"><img src="/assets/empty.webp" alt=""><div>没有待处理的举报，辛苦了！</div></div>';
  }
  return list.map((r) => '<div class="rv-box">' +
    '<div class="rv-rep-head">' + icon('flag') + '<b>' + esc(r.reason) + '</b>' +
      (r.detail ? '<span class="rep-detail">' + esc(r.detail) + '</span>' : '') +
      '<span class="post-meta">由 ' + esc(r.reporter.nickname) + ' 举报 · ' + timeAgo(r.createdAt) + '</span></div>' +
    (r.post
      ? '<div class="rep-post">' + avatarHtml(r.post.author, 30) +
          '<div><b>' + esc(r.post.author.nickname) + '</b>' +
          (r.post.content ? '<div class="post-text" style="margin-top:4px">' + richText(r.post.content) + '</div>' : '') +
          (r.post.images && r.post.images.length ? imgsHtml(r.post.images) : '') + '</div></div>'
      : '<div class="reject-note">原内容已被删除</div>') +
    '<div class="rv-actions"><span class="spacer"></span>' +
      '<button class="btn-sm btn-ghost2" data-action="rep-dismiss" data-id="' + r.id + '">忽略举报</button>' +
      '<button class="btn-sm btn-reject" data-action="rep-remove" data-id="' + r.id + '">仅下架内容</button>' +
      '<button class="btn-sm btn-reject" data-action="rep-ban" data-id="' + r.id + '">下架并封禁作者</button>' +
    '</div></div>').join('');
}

function reviewApps() {
  const list = state.data.apps || [];
  if (!list.length) {
    return '<div class="card empty"><img src="/assets/empty.webp" alt=""><div>还没有审核员申请</div></div>';
  }
  return list.map((a) => '<div class="rv-box">' +
    '<div class="post-head">' + avatarHtml(a.user, 34) +
      '<a class="post-name" href="#/user/' + a.user.id + '">' + esc(a.user.nickname) + '</a>' +
      '<span class="post-meta">@' + esc(a.user.username) + ' · ' + timeAgo(a.createdAt) + '</span>' +
      (a.status === 'pending' ? '<span class="badge badge-pending">待审批</span>'
        : a.status === 'approved' ? '<span class="badge badge-approved">已通过</span>'
        : '<span class="badge badge-rejected">已拒绝</span>') +
    '</div>' +
    (a.reason ? '<div class="post-text">申请理由：' + richText(a.reason) + '</div>' : '') +
    (a.status === 'pending'
      ? '<div class="rv-actions"><span class="spacer"></span>' +
          '<button class="btn-sm btn-approve" data-action="app-approve" data-id="' + a.id + '">' + icon('check') + '通过</button>' +
          '<button class="btn-sm btn-reject" data-action="app-reject" data-id="' + a.id + '">' + icon('cross') + '拒绝</button>' +
        '</div>' : '') +
  '</div>').join('');
}

function reviewUsers() {
  const list = state.data.users || [];
  const rows = list.map((u) => '<div class="u-row">' +
    avatarHtml(u, 38) +
    // 称号在这张表里下面单独一行（带撤销叉），名字后面不再重复挂一次
    '<div class="u-info"><div class="u-name">' + esc(u.nickname) + roleBadge(u) +
      (u.banned ? '<span class="badge badge-rejected">已封禁</span>' : '') + '</div>' +
      '<div class="u-sub">@' + esc(u.username) + ' · ' + (u.postCount || 0) + ' 篇 · 加入于 ' + timeAgo(u.createdAt) + '</div>' +
      ((u.titles || []).length
        ? '<div class="u-titles">' + u.titles.map((t) =>
            '<span class="u-title-sm">' + esc(t.name) +
            '<button data-action="title-del" data-id="' + t.id + '" title="撤销这个称号" aria-label="撤销">×</button>' +
            '</span>').join('') + '</div>'
        : '') +
      '</div>' +
    '<div class="u-act">' +
      (u.id === state.me.id ? '<span class="u-self">你自己</span>' :
        // 称号的入口放在封禁旁边：都是「对这个人的处置」，管理员不用另找地方
        '<button class="btn-sm btn-ghost2" data-action="title-open" data-id="' + u.id + '"' +
          ' data-n="' + esc(u.nickname) + '" title="给 TA 发一个称号">' + icon('medal') + '称号</button>' +
        (u.banned
          ? '<button class="btn-sm btn-ghost2" data-action="user-unban" data-id="' + u.id + '">解封</button>'
          : '<button class="btn-sm btn-reject" data-action="user-ban" data-id="' + u.id + '">封禁</button>') +
        // 角色按钮：只有管理员能改角色。普通人→「设为管理员」，审核员→「设为管理员」，
        // 管理员→「取消管理员」。比上一级低的人不显示降级，避免误操作。
        (isAdmin() && u.id !== state.me.id
          ? (u.role === 'admin'
            ? '<button class="btn-sm btn-ghost2" data-action="user-unadmin" data-id="' + u.id + '">取消管理员</button>'
            : '<button class="btn-sm btn-admin-role" data-action="user-admin" data-id="' + u.id + '">设为管理员</button>')
          : '') +
        (u.role === 'admin' ? '' :
          u.role === 'reviewer'
            ? '<button class="btn-sm btn-ghost2" data-action="user-demote" data-id="' + u.id + '">取消审核员</button>'
            : '<button class="btn-sm btn-approve" data-action="user-promote" data-id="' + u.id + '">设为审核员</button>') +
        (u.role === 'admin' ? '' :
          '<button class="btn-sm btn-ghost2 u-del" data-action="user-delete" data-id="' + u.id + '">删除</button>')) +
    '</div></div>').join('');
  return '<div class="card" style="overflow:hidden">' +
      '<div class="u-search"><input id="user-search" placeholder="搜索用户名 / 昵称" value="' + esc(state.keyword) + '"></div>' +
      /* 称号的说明书放在表格顶上：按钮只有「称号」两个字，管理员第一次看到不知道是干什么的。
         这段话解释了三件事：怎么发、发给谁、发错了怎么撤。 */
      '<div class="u-hint">' + icon('medal') +
        '<span>给谁发称号（比如「10 月优质创作者」）：点 TA 那一行右侧的<b>「称号」</b>，填个名字就行。' +
        '只有管理员能发，一人最多 8 个，昵称后面只显示最新的一个；发错了点名字下面的 <b>×</b> 就能撤销。</span></div>' +
    '</div>' +
    (rows || '<div class="card empty"><img src="/assets/empty.webp" alt=""><div>没有找到用户</div></div>');
}

/* -------- 资料编辑 -------- */

/* 头像框清单：key 与 server.js 的 AVATAR_FRAMES、style.css 的 .avatar.pf-* 三处必须一致。
   放模块级 —— 编辑页要拿它铺选项，paintFrameUi 还要按 key 反查中文名（收起时显示「当前：xx」）。 */
const FRAMES = [
  ['', '不戴'],
  ['halloween', '万圣南瓜车'], ['phoenix', '凤舞祥云'], ['koi', '锦鲤龙门'],
  ['magpie', '喜鹊登梅'], ['lion', '醒狮纳福'], ['lantern', '花灯初上'],
  ['eaves', '屋檐灯火'], ['wreath', '圣诞松环'], ['mooncake', '中秋月团'],
  ['jade', '青玉祥云'], ['gate', '朱漆牌坊'], ['osmanthus', '桂月流光'],
  ['lanterns', '红笼高挂'], ['clouds', '祥云灯笼'], ['feast', '元宵灯坊'],
  ['xmas', '圣诞星愿'], ['crown', '金冠明珠']
];
const frameLabel = (k) => (FRAMES.find(([x]) => x === (k || '')) || ['', '不戴'])[1];

/* 私密账号那块卡片：单独一个函数，切换开关时只重画这一块，
   免得整页 render() 把用户刚填的昵称、简介冲掉 */
function privacyCardHtml() {
  const me = state.me || {};
  const n = state.data.followReqCount || 0;
  return '<div class="card edit-card" id="pv-card">' +
    '<div class="sw-row">' +
      '<div class="sw-txt">' +
        '<b>私密账号</b>' +
        '<p class="edit-hint">打开后只有你批准的粉丝能看到你发的饭帖。别人点关注会先发申请，' +
          '你同意了才成为粉丝；已经关注你的人不受影响。你在审核台的待审内容、评优照常。</p>' +
      '</div>' +
      '<label class="sw-switch" title="' + (me.private ? '点一下切回公开' : '点一下设为私密') + '">' +
        '<input type="checkbox" data-action="toggle-private"' + (me.private ? ' checked' : '') + '><i></i>' +
      '</label>' +
    '</div>' +
    (me.private
      ? '<a class="sw-link" href="#/requests">' + icon('users') + '关注申请' +
        '<em' + (n ? '' : ' class="zero"') + '>' + n + '</em>' + icon('chev') + '</a>'
      : '') +
  '</div>';
}

/* ---------------- 编辑资料 ----------------
   2.40：从「七张卡片直接铺在页面上」改成「一屏功能列表 + 点进去改一项」。
   用户原话：「应该改成像显示一整个功能列表，然后用户再根据选择打开对应的功能」。
   列表右侧直接给当前值（头像缩略图 / 框名 / 昵称 / 已设置…），
   不用点进去才知道现在是什么。子页只有一个主题，也没有理由再折叠。 */

const EDIT_ITEMS = {
  avatar:   ['头像', 'user', '换一张'],
  frame:    ['头像框', 'star', '给头像加个框'],
  profile:  ['昵称和简介', 'pencil', '别人看到的样子'],
  cover:    ['主页封面', 'image', '主页最上面那张图'],
  cookrole: ['陪做角色', 'spark', '谁在灶台边陪你做'],
  privacy:  ['隐私', 'users', '私密账号与关注申请'],
  password: ['修改密码', 'lock', '换一个登录口令'],
  feedback: ['问题反馈', 'alert', '用不了 / 有建议，跟管理员说'],
  reviewer: ['成为审核员', 'medal', '帮忙把关社区内容']
};

/* 只认站内上传的封面地址，别的一律当没设置（和主页那边同一套判断） */
function coverSrc() {
  const c = String((state.me && state.me.cover) || '');
  return /^\/uploads\/[A-Za-z0-9._-]+$/.test(c) ? c : '';
}

function editMenuRow(key, value, thumb) {
  const it = EDIT_ITEMS[key];
  return '<a class="em-row" href="#/edit/' + key + '">' +
    '<span class="em-ico">' + icon(it[1]) + '</span>' +
    '<span class="em-txt"><b>' + it[0] + '</b><span>' + it[2] + '</span></span>' +
    (thumb ? '<span class="em-thumb">' + thumb + '</span>' : '') +
    (value ? '<span class="em-val">' + value + '</span>' : '') +
    icon('chev') +
  '</a>';
}

function viewEditMenu() {
  const me = state.me;
  const app = state.data.myApp;
  const rev = me.role !== 'user' ? ''
    : (app ? (app.status === 'pending' ? '审核中' : '未通过') : '未申请');
  return '<div class="card page-head" style="padding:14px 20px">' +
      '<a class="btn-ghost" href="#/mine">' + icon('back') + '返回</a><div class="sub">编辑资料</div></div>' +
    '<div class="card edit-card edit-menu">' +
      '<h3>' + icon('user') + '资料</h3>' +
      editMenuRow('avatar', '', avatarHtml({ id: me.id, nickname: me.nickname, avatar: state.editAvatar }, 38)) +
      editMenuRow('frame', state.editFrame ? '已选' : '不戴') +
      editMenuRow('profile', esc(me.nickname)) +
      editMenuRow('cover', coverSrc() ? '已设置' : '默认插画') +
    '</div>' +
    '<div class="card edit-card edit-menu">' +
      '<h3>' + icon('spark') + '陪做</h3>' +
      editMenuRow('cookrole', chefName()) +
    '</div>' +
    '<div class="card edit-card edit-menu">' +
      '<h3>' + icon('lock') + '账号</h3>' +
      editMenuRow('privacy', me.private ? '私密' : '公开') +
      editMenuRow('password', '') +
      editMenuRow('feedback', '') +
      (rev ? editMenuRow('reviewer', rev) : '') +
    '</div>' +
    (isAdmin()
      ? '<div class="card edit-card edit-menu">' +
        '<h3>' + icon('shield') + '管理</h3>' +
        '<a class="em-row" href="/ops" target="_blank" rel="noopener">' +
          '<span class="em-ico">' + icon('shield') + '</span>' +
          '<span class="em-txt"><b>安全控制台</b><span>看谁在爬站、一键封 IP</span></span>' +
          icon('chev') + '</a>' +
        '</div>'
      : '');
}

function editSubHead(title) {
  return '<div class="card page-head" style="padding:14px 20px">' +
    '<a class="btn-ghost" href="#/edit">' + icon('back') + '返回</a>' +
    '<div class="sub">' + title + '</div></div>';
}

function avatarCardHtml() {
  const me = state.me;
  const avChoices = ['/assets/av-onigiri.webp', '/assets/av-tomato.webp', '/assets/av-egg.webp', '/assets/av-ramen.webp'];
  const avRow = avChoices.map((x) =>
    '<button class="av-opt' + (state.editAvatar === x ? ' on' : '') + '" data-action="pick-avatar" data-av="' + x + '">' +
    '<img src="' + x + '" alt=""></button>').join('');
  return '<div class="card edit-card">' +
    '<div class="edit-avatar-row">' +
      '<div class="edit-avatar">' + avatarHtml({ id: me.id, nickname: me.nickname, avatar: state.editAvatar, frame: state.editFrame }, 72) + '</div>' +
      '<div class="av-picks">' + avRow +
        '<label class="av-opt upload"><input type="file" id="avatar-input" accept="image/*" hidden>＋<span>上传</span></label>' +
      '</div>' +
    '</div>' +
    '<p class="av-tip">' + icon('check') + ' 点一下立即保存，不用再点保存按钮</p>' +
  '</div>';
}

/* 子页只有「挑框」一件事，不再折叠：进来就是网格。
   用户 2026-11-25：「头像框取名暂不显示名字」——名字还没定稿，先只给图。
   网格里一堆「花环/星星/节日」反而要读字才能选，看图更快。 */
function frameCardHtml() {
  const me = state.me;
  return '<div class="card edit-card">' +
    '<p class="edit-hint">点一款立即换上，帖子和私信里都会显示。</p>' +
    '<div class="frame-opts">' +
      FRAMES.map(([k]) => k === ''
        ? '<button class="frame-opt none' + (state.editFrame === '' ? ' on' : '') +
          '" data-action="pick-frame" data-frame="" aria-label="不戴头像框"><span class="frame-none">无</span></button>'
        : '<button class="frame-opt' + (state.editFrame === k ? ' on' : '') +
          '" data-action="pick-frame" data-frame="' + k + '" aria-label="换这款头像框">' +
          avatarHtml({ id: me.id, nickname: me.nickname, avatar: state.editAvatar, frame: k }, 40) +
          '</button>').join('') +
    '</div>' +
  '</div>';
}

/* 七个角色 + 自定义。文案只留这一份 ——
   编辑资料里的卡片、做饭模式小窗的换人条都从这里取。
   加一个人只改这里 + server.js 的 PERSONA/ROLE_IDS，别在第二个地方再抄一遍名字。 */
const COOK_ROLES = [
  ['xiaofan', '小饭', '默认',
    '后厨干过几年。爱报数（三成油温、再两分钟），不哄人，救场先给动作。'],
  ['a7', '阿七', '理发师',
    '岛上开理发店。看什么都是手感，什么都能拿剪头发打比方，逗完你一定给个动作。'],
  ['jun', '阿骏', '外卖骑手',
    '一天跑几十单。不管炒糖色，只看出餐快不快、打包稳不稳、送到还热不热。点一下他会动。'],
  ['yan', '阿焰', '焰术师',
    '一辈子只跟火打交道。看你做饭不看菜，只看那团火听不听话——火贼了、火虚了，他先怪火。点一下他会放火。'],
  ['qi', '柒', '刺客',
    '不管你做什么菜，管你这个人行不行。「像你这样的人，不适合拿刀。」'],
  ['may', '阿May', '广州阿姨',
    '什么都归到上火、湿热、够不够补。管得宽，把你当自家小孩。'],
  ['k', '老K', '健身教练',
    '先看蛋白，再看油，最后才看味道。省下的不是油，是明天的体重。'],
  ['custom', '自己写一个', '自定义',
    '起个名字，写一句他是谁、怎么说话。安全规则不会跟着改。']
];

/* 换人条里没有立绘的角色用这个字当头像 —— 取名字首字会得到「阿」，
   七个人里四个叫阿，等于没区分。 */
const ROLE_SHORT = { xiaofan: '饭', a7: '七', jun: '骏', yan: '焰', qi: '柒', may: 'May', k: 'K', custom: '我' };

/* 有自己形象的只有这两个，其余先借小饭的身子 */
function roleArt(id) { return id === 'a7' || id === 'jun' || id === 'yan' ? id : ''; }

/* 给小窗换人条：只传它要的三样（id / 名字 / 用哪套头图）。
   它在自己的 ART 表里按 art 取图，这边不拼 URL，版本号不会两边漂。 */
/* 小窗条子里一卡只有 46px 宽，「自己写一个」五个字挤不下也看不清 ——
   卡上只给两个字的称呼，点进编辑资料才是全名。 */
const DECK_NAME = { custom: '自定' };

function cookRoleChoices() {
  const list = COOK_ROLES.map(function (c) {
    return { id: c[0], name: DECK_NAME[c[0]] || c[1], short: ROLE_SHORT[c[0]] || '', art: roleArt(c[0]) };
  });
  /* 正用着自定义角色时补一个进条子 —— 不补的话七个人里没有一个亮着，
     用户会以为「当前没人」，其实是他在用自己写的那个。 */
  const cur = chefRole();
  if (cur.id === 'custom') {
    list.unshift({ id: 'custom', name: cur.name, short: ROLE_SHORT.custom, art: '' });
  }
  return list;
}

/* 小窗里选完人：先落库，再当场换脸换声音。
   落库失败要把选中态滚回去 —— 不然条子和资料页说的不是同一个人，
   下次开窗又变回来，用户只会觉得「这东西记不住事」。 */
async function cookPickRole(id) {
  if (!id || id === chefRole().id) return;
  const ok = await saveCookRole({ id });
  if (!window.FQChef) return;
  window.FQChef.setRoles(cookRoleChoices(), chefRole().id, cookPickRole);
  if (!ok) return;
  if (window.FQChef.isOpen()) {
    window.FQChef.setRole({
      voice: chefVoice(), hello: chefHello, art: chefArt(), name: chefName()
    });
  }
  if (state.cook) cookChefPaint(state.cook.chefOn);
}

/* 陪做角色选择。点一下立即存，不再点「保存」——
   选角色是个一秒钟的动作，多一步确认反而像表单。
   只有「自定义」要填字，才需要一次保存。

   每个角色都来自**另一个行当**，用自己的标准看你做饭。
   不是「同一个厨子换语气」，那样只会得到六个话一样多的人。 */
function cookRoleCardHtml() {
  const cur = chefRole();
  const r = (state.me && state.me.cookRole) || {};
  const saved = r.id === 'custom';
  const cards = COOK_ROLES;
  return '<div class="card edit-card">' +
    '<p class="edit-hint">选谁在灶台边陪你做。他们不是同一个厨子换四种语气，' +
      '是四个不同行当的人，用各自的标准看你这一锅。只改说法，不改「看不清就说看不清」这些规矩。</p>' +
    '<div class="role-opts">' +
      cards.map(function (c) {
        return '<button class="role-opt' + (cur.id === c[0] ? ' on' : '') + '"' +
          ' data-action="pick-role" data-role="' + c[0] + '">' +
          '<span class="role-top"><b>' + c[1] + '</b><em>' + c[2] + '</em></span>' +
          '<span class="role-desc">' + c[3] + '</span>' +
        '</button>';
      }).join('') +
    '</div>' +
    '<div class="role-custom"' + (saved ? '' : ' hidden') + ' id="role-custom">' +
      '<div class="field"><label>叫他什么</label>' +
        '<input id="role-name" maxlength="12" placeholder="例：巷口老陈" value="' +
          esc(saved ? (r.name || '') : '') + '"></div>' +
      '<div class="field"><label>他是谁、怎么说话</label>' +
        '<textarea id="role-style" maxlength="140" placeholder="例：巷口面馆的老板，五十多岁，说话慢，' +
          '爱说「急什么，火还没到」，看不得人糟蹋食材。">' +
          esc(saved ? (r.style || '') : '') + '</textarea></div>' +
      '<button class="btn-primary" data-action="save-role-custom">保存这个角色</button>' +
    '</div>' +
  '</div>';
}

function profileCardHtml() {
  const me = state.me;
  return '<div class="card edit-card">' +
    '<div class="field"><label>昵称</label><input id="edit-nickname" value="' + esc(me.nickname) + '" maxlength="24"></div>' +
    '<div class="field"><label>简介</label><textarea id="edit-bio" maxlength="160" placeholder="介绍一下你的拿手菜…">' + esc(me.bio || '') + '</textarea></div>' +
    '<button class="btn-primary" data-action="save-profile">保存</button>' +
  '</div>';
}

function coverCardHtml() {
  const cover = coverSrc();
  return '<div class="card edit-card">' +
    '<p class="edit-hint">选一张图铺在主页最上面。不设就用默认的那幅插画。</p>' +
    '<div class="profile-cover edit-cover' + (cover ? ' has-img' : '') + '"' +
      (cover ? " style=\"background-image:url('" + cover + "')\"" : '') + '>' +
      '<div class="cover-act">' +
        '<button class="cover-btn" data-action="cover-pick">' + icon('image') + (cover ? '换封面' : '设置封面') + '</button>' +
        '<button class="cover-btn plain" data-action="cover-reset">恢复默认</button>' +
      '</div>' +
    '</div>' +
    '<input type="file" id="cover-input" accept="image/*" hidden>' +
  '</div>';
}

/* 问题反馈（2.48）：工单式，不是私信。
   为什么单独做一页：私信是「找一个人聊天」，用户不知道发给谁；
   反馈需要「选类型 + 说清在哪一页出问题 + 能标记处理完」。 */
const FB_TYPES = [
  ['bug', '用不了 / 报错'],
  ['idea', '功能建议'],
  ['content', '内容有问题'],
  ['account', '账号问题'],
  ['other', '其他']
];

/* 「当前页面」不能取 location.hash —— 反馈表单自己就住在 #/edit 里，
   直接报 hash 的话管理员看到的永远是「提交位置 #/edit」，等于什么都没说。
   所以路由每换一页就往 pageTrail 里记一条（编辑/登录/审核这些入口页不记），
   提交时取最近的那一条；用户还能在表单里改选（问题是十分钟前在别的帖子上碰到的）。 */
const TRAIL_SKIP = { edit: 1, login: 1, review: 1 };
const PAGE_NAME = {
  feed: '首页', post: '帖子详情', mine: '我的主页', user: 'TA 的主页',
  messages: '私信', hot: '热门', search: '搜索', activity: '活动中心',
  history: '浏览历史', requests: '我的申请', creator: '监控中心'
};

function fbPagePick() {
  const trail = state.pageTrail || [];
  if (state.fbPage === 'none') return null;            // 用户明确选了「不带」
  const h = state.fbPage || (trail[0] && trail[0].hash);
  return trail.find((x) => x.hash === h) || null;
}

function fbPageRowHtml() {
  const trail = (state.pageTrail || []).slice(0, 4);
  if (!trail.length) return '';
  const pick = fbPagePick();
  return '<div class="fb-page-pick">' +
      '<span class="fb-page-lb">问题出在</span>' +
      trail.map((x) => '<button class="fb-pg' + (pick && pick.hash === x.hash ? ' on' : '') +
        '" data-action="fb-page" data-h="' + esc(x.hash) + '">' + esc(x.label) + '</button>').join('') +
      '<button class="fb-pg' + (state.fbPage === 'none' ? ' on' : '') +
        '" data-action="fb-page" data-h="none">不带</button>' +
    '</div>' +
    '<div class="fb-page-hash"' + (pick ? '' : ' style="display:none"') + '>' +
      (pick ? esc(pick.label + ' ' + pick.hash) : '') + '</div>';
}

function fbImagesHtml() {
  const imgs = state.fbImages || [];
  const upN = state.fbUploading || 0;
  const full = imgs.length + upN >= 3;
  return '<div class="fb-imgs">' +
    imgs.map((u, i) =>
      '<div class="fb-thumb">' +
        '<img src="' + esc(u) + '" data-zoom="' + esc(u) + '" alt="截图">' +
        '<button data-action="fb-img-del" data-i="' + i + '" aria-label="删掉这张">×</button>' +
      '</div>').join('') +
    (upN ? '<div class="fb-thumb fb-thumb-busy"><span>' + upN + ' 张上传中…</span></div>' : '') +
    (full ? '' :
      '<label class="fb-add">' + icon('image') + '<span>加截图</span>' +
        '<input type="file" id="fb-file" accept="image/*" multiple hidden></label>') +
  '</div>';
}

function feedbackCardHtml() {
  const t = state.fbType || 'bug';
  return '<div class="card edit-card">' +
    '<p class="edit-hint">用不了的地方、觉得该加的功能，都可以写在这里。' +
      '管理员会在「审核中心 → 问题反馈」看到，处理完会给你回一条消息。</p>' +
    '<div class="fb-types" id="fb-types">' +
      FB_TYPES.map(([k, label]) =>
        '<button class="fb-type' + (k === t ? ' on' : '') + '" data-action="fb-type" data-t="' + k + '">' +
        label + '</button>').join('') +
    '</div>' +
    '<textarea id="fb-text" maxlength="1000" class="fb-text" ' +
      'placeholder="说清三件事就够了：你在做什么、期望是什么、实际发生了什么。">' + esc(state.fbText || '') + '</textarea>' +
    fbImagesHtml() +
    fbPageRowHtml() +
    '<div class="fb-foot">' +
      '<span class="edit-hint">截图最多 3 张；会把你从哪一页点进来的告诉管理员，只是方便定位，不改任何内容。</span>' +
      '<button class="btn-primary" data-action="fb-send">提交反馈</button>' +
    '</div>' +
  '</div>';
}

/* 选完图就传，传完进 state.fbImages。传一张刷一次 —— 用户要看着进度走，
   而不是点完提交等三秒才告诉你「有一张失败了」。 */
async function addFbImages(files) {
  const list = Array.prototype.slice.call(files || []);
  if (!list.length) return;
  const room = 3 - (state.fbImages || []).length - (state.fbUploading || 0);
  if (room <= 0) { toast('最多 3 张，先删掉一张再加', 'err'); return; }
  const take = list.slice(0, room);
  if (list.length > room) toast('最多 3 张，先传前 ' + room + ' 张', 'err');
  state.fbUploading = (state.fbUploading || 0) + take.length;
  render();
  for (const f of take) {
    try {
      if (!/^image\//.test(f.type || '')) throw new Error('选一张图片吧');
      const url = await uploadImage(f);
      state.fbImages.push(url);
    } catch (e) { toast(e.message, 'err'); }
    state.fbUploading = Math.max(0, (state.fbUploading || 1) - 1);
    render();
  }
}

function passwordCardHtml() {
  return '<div class="card edit-card">' +
    '<div class="field"><label>原密码</label><input id="pw-old" type="password" autocomplete="current-password" placeholder="当前密码"></div>' +
    '<div class="field"><label>新密码</label><input id="pw-new" type="password" autocomplete="new-password" placeholder="自己想一个，长度不限"></div>' +
    '<div class="field"><label>再输一遍新密码</label><input id="pw-new2" type="password" autocomplete="new-password" placeholder="确认新密码，两次要一样"></div>' +
    '<button class="btn-primary" data-action="change-password">更新密码</button>' +
  '</div>';
}

function reviewerCardHtml() {
  const me = state.me;
  const app = state.data.myApp;
  if (me.role !== 'user') {
    return '<div class="card edit-card"><p class="edit-hint">你已经是' +
      (me.role === 'admin' ? '管理员' : '审核员') + '，不需要再申请。</p></div>';
  }
  const form = '<textarea id="apply-reason" placeholder="简单说说你为什么想当审核员（可选）" maxlength="200"></textarea>' +
    '<button class="btn-primary" data-action="apply-reviewer">' + (app ? '重新提交申请' : '提交申请') + '</button>';
  if (app && app.status === 'pending') {
    return '<div class="card edit-card">' +
      '<p class="edit-hint">你的申请正在等待管理员审批，结果会通过消息通知你。</p>' +
      (app.reason ? '<div class="app-reason">申请理由：' + esc(app.reason) + '</div>' : '') +
      '<div style="margin-top:10px">' + statusBadge('pending') + '</div></div>';
  }
  return '<div class="card edit-card">' +
    '<p class="edit-hint">审核员负责把关社区内容。' +
      (app ? '上次申请未通过，可以再提交一次。' : '提交后由管理员审批，结果会通过消息通知你。') + '</p>' +
    form + '</div>';
}

function viewEdit() {
  const me = state.me;
  if (!me) return '';
  const sub = String(state.route.id || '');
  if (!sub || !EDIT_ITEMS[sub]) return viewEditMenu();
  let body = '';
  if (sub === 'avatar') body = avatarCardHtml();
  else if (sub === 'frame') body = frameCardHtml();
  else if (sub === 'profile') body = profileCardHtml();
  else if (sub === 'cover') body = coverCardHtml();
  else if (sub === 'cookrole') body = cookRoleCardHtml();
  else if (sub === 'privacy') body = privacyCardHtml();
  else if (sub === 'password') body = passwordCardHtml();
  else if (sub === 'feedback') body = feedbackCardHtml();
  else if (sub === 'reviewer') body = reviewerCardHtml();
  return editSubHead(EDIT_ITEMS[sub][0]) + body;
}

/* -------- 登录注册 -------- */

/* 验证码：进登录页自动拉一张；拉失败就留着占位，点图重试。
   刷新时只改 <img> 的 src，不整页重绘 —— 重绘会把用户已经打好的账号密码清空。 */
async function loadCaptcha(silent) {
  try {
    const d = await api('/api/captcha');
    if (!d || !d.id) return;
    state.captcha = { id: d.id, img: d.img };
    const img = $('#cap-img');
    if (img) img.src = d.img;
    const hint = $('#cap-hint');
    if (hint) { hint.className = 'field-hint'; hint.textContent = '不区分大小写 · 看不清就点图片换一张'; }
  } catch (e) {
    /* 提示不留白：取不到图的时候要写清是「网关卡了授权」，不是「这张图坏了」。
       原来只弹一句 toast，静默重试时连 toast 都没有，界面上就是一块空白。 */
    const hint = $('#cap-hint');
    if (hint) {
      hint.className = 'field-hint bad';
      hint.textContent = (e && e.gateway)
        ? (nativeApp() ? '图片没取到：把 App 完全退出后重新打开' : '图片没取到：链接授权失效，请从官网进入')
        : '图片没取到，点图片再试一次';
    }
    if (!silent) toast(e && e.gateway ? e.message : '验证码没刷出来，点图片再试一次', 'err');
  }
}

function ensureCaptcha() {
  if (!state.captcha.img) loadCaptcha(true);
}

function viewLogin() {
  const isLogin = state.authTab === 'login';
  return '<div class="auth-page"><div class="auth-box">' +
      '<div class="brand"><div class="logo-mark"><img src="/assets/mascot.webp" alt="饭圈"></div><h1>饭圈</h1><p>好好做饭的人都在这里</p></div>' +
      '<div class="tabs">' +
        '<button class="' + (isLogin ? 'on' : '') + '" data-action="auth-tab" data-tab="login">登录</button>' +
        '<button class="' + (!isLogin ? 'on' : '') + '" data-action="auth-tab" data-tab="register">注册</button>' +
      '</div>' +
      '<div id="auth-err"></div>' +
      '<form id="auth-form" autocomplete="on">' +
        '<div class="field"><label>用户ID</label>' +
          '<input name="username" placeholder="字母 / 数字 / 下划线，3-20 位" autocomplete="username"></div>' +
        (!isLogin
          ? '<div class="field"><label>昵称</label><input name="nickname" placeholder="大家怎么称呼你"></div>' : '') +
        '<div class="field"><label>密码</label>' +
          '<input name="password" type="password" placeholder="' + (isLogin ? '你的密码' : '自己想一个，长度不限') + '" autocomplete="' + (isLogin ? 'current-password' : 'new-password') + '"></div>' +
        (!isLogin
          ? '<div class="field"><label>确认密码</label>' +
            '<input name="confirm" type="password" placeholder="再输入一次密码" autocomplete="new-password">' +
            '<div class="field-hint" id="pw-match" aria-live="polite"></div></div>'
          : '') +
        /* 验证码：登录和注册都要。以前只有登录有，注册接口是裸的 ——
           脚本写个循环就能批量建号，拉图识别也比人手快。 */
        '<div class="field"><label>验证码</label>' +
          '<div class="cap-row">' +
            '<input name="captcha" id="cap-code" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="看图输入">' +
            '<img id="cap-img" class="cap-img" alt="验证码" title="看不清？点一下换一张" data-action="reload-captcha" src="' + esc(state.captcha.img) + '">' +
          '</div>' +
          '<div class="field-hint" id="cap-hint">不区分大小写 · 看不清就点图片换一张</div></div>' +
        /* 蜜罐：真人看不见也点不到（CSS 挪出屏幕 + tabindex=-1 + aria-hidden）。
           按 name 抓表单、把所有 input 都填一遍的脚本会填进来。 */
        '<div class="hp-trap" aria-hidden="true">' +
          '<input name="hp" tabindex="-1" autocomplete="off" placeholder="留空">' +
        '</div>' +
        '<button class="btn-primary btn-block" type="submit" style="margin-top:18px;height:44px">' +
          (isLogin ? '登录' : '注册并进入饭圈') + '</button>' +
      '</form>' +
      (isLogin
        ? '<div class="auth-tip">登录后就能看到全部饭帖、发帖、点赞、关注厨友。</div>'
        : '<div class="auth-tip">注册后即为普通厨友，可浏览全部内容、发帖、点赞、关注。<br>想当审核员？在「我的资料」里提交申请，由管理员审批。</div>') +
      '<div class="auth-locked">饭圈的内容只对登录的厨友开放</div>' +
    '</div>' +
    '<img class="auth-deco" src="/assets/cooking.webp" alt="">' +
  '</div>';
}

/* 骨架屏：按页面给不同形状（用户 2026-11-25：「每个地方的骨架屏应该也不同吧」）。
   以前不分页面，统一个「头像 + 两行字」的块，进主页、进详情、进私信看到的是同一个东西，
   切完还得再跳一下变成真的版式 —— 比空白更晃眼。
   现在只做「和真实版式同构」的几档，不追求像素级，够让眼睛知道要去哪就行。
   首屏不经过这里：#boot 一直盖到第一版内容画完（见 hideBoot）。 */
function skLine(w, mt) {
  return '<div class="sk-line" style="width:' + w + '%;' + (mt ? 'margin-top:' + mt + 'px' : '') + '"></div>';
}
function skPostCard(withImg) {
  return '<div class="card sk-card"><div class="skeleton">' +
      '<div class="sk-avatar"></div>' +
      '<div style="flex:1">' +
        skLine(24) + skLine(86, 12) + skLine(62, 8) +
        (withImg ? '<div class="sk-block" style="height:112px;margin-top:12px"></div>' : '') +
        '<div class="sk-line" style="width:52%;margin-top:14px;height:12px"></div>' +
      '</div></div></div>';
}
function skeletonFor(name) {
  if (name === 'post') {
    // 顶部那条「返回 / 帖子详情」也要占位，否则数据回来时整块往下跳一格
    return '<div class="card sk-card" style="padding:15px 20px"><div class="sk-line" style="width:24%"></div></div>' +
      '<div class="card sk-card"><div class="skeleton">' +
        '<div class="sk-avatar"></div>' +
        '<div style="flex:1">' + skLine(30) + skLine(94, 12) + skLine(88, 8) + skLine(56, 8) +
          '<div class="sk-block" style="height:180px;margin-top:14px"></div></div>' +
      '</div></div>' + skPostCard(false);
  }
  if (name === 'mine' || name === 'user') {
    return '<div class="card sk-card" style="padding:0;overflow:hidden">' +
        '<div class="sk-block" style="height:132px;border-radius:0"></div>' +
        '<div style="padding:0 20px 18px;margin-top:-26px">' +
          '<div class="sk-line" style="width:76px;height:76px;border-radius:50%"></div>' +
          skLine(30, 12) + skLine(18, 8) + skLine(64, 14) +
        '</div></div>' + skPostCard(true);
  }
  if (name === 'messages') {
    var rows = '';
    for (var i = 0; i < 5; i++) {
      rows += '<div class="skeleton" style="align-items:center">' +
        '<div class="sk-avatar" style="width:40px;height:40px"></div>' +
        '<div style="flex:1">' + skLine(28 + (i % 3) * 8) + skLine(66, 10) + '</div></div>';
    }
    return '<div class="card sk-card">' + rows + '</div>';
  }
  if (name === 'review' || name === 'creator' || name === 'history' ||
      name === 'activity' || name === 'requests' || name === 'edit') {
    var list = '';
    for (var j = 0; j < 4; j++) {
      list += '<div class="skeleton"><div style="flex:1">' +
        skLine(34 + (j % 2) * 12) + skLine(72, 10) + '</div></div>';
    }
    return '<div class="card sk-card">' + list + '</div>';
  }
  return skPostCard(true) + skPostCard(false);
}

function viewMain() {
  /* 切页时按目标页面给同构的骨架（见 skeletonFor）。
     首屏不会看到它：#boot 盖着，直到第一版内容渲染完才撤。 */
  if (state.loading && state.route.name !== 'login') return skeletonFor(state.route.name);
  switch (state.route.name) {
    case 'hot': return viewHot();
    case 'mine': return viewMine();
    case 'user': return viewUser();
    case 'review': return viewReview();
    case 'post': return viewPost();
    case 'history': return viewHistory();
    case 'activity': return state.route.id && /^\d+$/.test(state.route.id) ? viewActivityDetail() : viewActivity();
    case 'requests': return viewRequests();
    case 'creator': return viewCreator();
    case 'messages': return viewMessages();
    case 'edit': return viewEdit();
    case 'search': return viewSearch();
    default: return viewFeed();
  }
}

/* -------- 弹窗 -------- */

function modalHtml() {
  const m = state.modal;
  if (!m) return '';
  if (m.type === 'compose') {
    const thumbs = state.draftImages.map((u, i) =>
      '<div class="thumb"><img src="' + esc(u) + '" data-zoom="' + esc(u) + '">' +
      '<button data-action="rm-image" data-idx="' + i + '">×</button></div>').join('');
    return '<div class="modal-mask">' +
      '<div class="modal modal-compose">' +
        '<h3>' + icon('pen') + '发布新菜</h3>' +
        '<p class="modal-sub">' + (isMod()
          ? '你是审核员，发布后立即公开。'
          : '发布后会进入审核队列，通过后所有人可见。<b>你自己现在就能在首页看到它</b>（带「待审核」标记）。') + '</p>' +
        '<textarea id="compose-text" maxlength="2000" placeholder="今天做了什么好吃的？说说食材和做法吧… 用 @ 可以提到厨友">' + esc(state.draft) + '</textarea>' +
        (thumbs ? '<div class="composer-images">' + thumbs + '</div>' : '') +
        /* 可见范围（2.48）：发之前就能定，不用发完再回头改 */
        '<button type="button" class="vis-line" data-action="vis-open" data-id="0">' +
          icon('lock') + '<span>谁能看到：<b>' + visText((state.composeVis || {}).v) + '</b></span>' + icon('chev') +
        '</button>' +
        '<div class="modal-act compose-act">' +
          '<label class="file-label">' + icon('image') + '图片<input type="file" id="file-input" accept="image/*" multiple hidden></label>' +
          imgChipHtml() +
          aiBarBtn() +
          '<span class="hint count" id="composer-count">' + (state.draft ? state.draft.length : 0) + '/2000</span>' +
          '<span class="grow"></span>' +
          '<button class="btn-ghost" data-action="modal-close">取消</button>' +
          '<button class="btn-primary" data-action="publish">发布</button>' +
        '</div>' +
        '<div id="ai-panel">' + aiPanelHtml() + '</div>' +
      '</div></div>';
  }
  if (m.type === 'activity') {
    const d = state.actDraft || {};
    const preview = d.cover
      ? '<img src="' + esc(d.cover) + '" alt="">'
      : '<span class="af-ph">' + icon('image') + '不选就用默认图案</span>';
    return '<div class="modal-mask">' +
      '<div class="modal modal-actform">' +
        '<h3>' + icon('calendar') + (d.id ? '编辑活动' : '发布活动') + '</h3>' +
        '<p class="modal-sub">发布后会通知所有厨友；想参加的人在活动页点「我要参加」。</p>' +
        '<div class="af-form">' +
          '<label class="af-field"><span>活动标题</span>' +
            '<input id="af-title" maxlength="40" value="' + esc(d.title || '') + '" placeholder="比如：周六下午一起做提拉米苏">' +
          '</label>' +
          '<div class="af-2">' +
            '<label class="af-field"><span>开始时间</span>' +
              '<input id="af-start" type="datetime-local" value="' + esc(toLocalInput(d.start)) + '">' +
            '</label>' +
            '<label class="af-field"><span>结束时间（可选）</span>' +
              '<input id="af-end" type="datetime-local" value="' + esc(toLocalInput(d.end)) + '">' +
            '</label>' +
          '</div>' +
          '<div class="af-2">' +
            '<label class="af-field"><span>报名截止（可选）</span>' +
              '<input id="af-signup" type="datetime-local" value="' + esc(toLocalInput(d.signup)) + '">' +
            '</label>' +
            '<label class="af-field"><span>名额（0 = 不限）</span>' +
              '<input id="af-cap" type="number" min="0" max="9999" value="' + Number(d.capacity || 0) + '">' +
            '</label>' +
          '</div>' +
          '<label class="af-field"><span>地点</span>' +
            '<input id="af-place" maxlength="60" value="' + esc(d.place || '') + '" placeholder="线上 / 城市 + 具体地址">' +
          '</label>' +
          '<label class="af-field"><span>活动说明</span>' +
            '<textarea id="af-body" maxlength="2000" placeholder="做什么、要带什么、怎么找到大家…">' + esc(d.body || '') + '</textarea>' +
          '</label>' +
          '<div class="af-cover" id="af-cover">' + preview +
            '<label class="af-cover-btn">' + icon('image') + (d.cover ? '换一张' : '选封面') +
              '<input type="file" id="af-cover-input" accept="image/*" hidden></label>' +
            (d.cover ? '<button class="link-btn" data-action="act-cover-clear">去掉封面</button>' : '') +
          '</div>' +
        '</div>' +
        '<div class="modal-act">' +
          '<button class="btn-ghost" data-action="modal-close">取消</button>' +
          '<button class="btn-primary" data-action="act-save"' + (state.actBusy ? ' disabled' : '') + '>' +
            (d.id ? '保存' : '发布') + '</button>' +
        '</div>' +
      '</div></div>';
  }

  if (m.type === 'share') {
    return '<div class="modal-mask">' +
      '<div class="modal modal-share">' +
        '<h3>' + icon('repost') + '转发给谁</h3>' +
        '<p class="modal-sub">选一位厨友，这条内容会以卡片形式发到你们的私信里。</p>' +
        '<div class="share-search">' +
          '<span class="share-search-ico">' + icon('search') + '</span>' +
          '<input id="share-search" placeholder="搜索昵称 / @用户名" autocomplete="off">' +
        '</div>' +
        '<div class="share-body" id="share-body">' + sharePanelBodyHtml() + '</div>' +
        '<div class="modal-act"><button class="btn-ghost" data-action="modal-close">取消</button></div>' +
      '</div></div>';
  }
  if (m.type === 'group') {
    const cands = state.data.groupCands;
    let body;
    if (cands === undefined || cands === null) {
      body = '<div class="rel-empty">加载候选厨友…</div>';
    } else if (!cands.length) {
      body = '<div class="rel-empty">' + icon('users') + ' 还没有可拉的人。<br>先去和厨友聊几句，或关注几个人吧</div>';
    } else {
      body = cands.map((u) => {
        const on = state.groupPick.includes(u.id);
        return '<button class="gp-row' + (on ? ' on' : '') + '" data-action="group-toggle" data-id="' + u.id + '">' +
            avatarHtml(u, 38) +
            '<span class="gp-name">' + esc(u.nickname) + '</span>' +
            '<span class="gp-check">' + (on ? icon('check') : '') + '</span>' +
          '</button>';
      }).join('');
    }
    return '<div class="modal-mask">' +
      '<div class="modal modal-group">' +
        '<h3>' + icon('users') + '发起群聊</h3>' +
        '<p class="modal-sub">起个群名，勾选要拉进来的厨友（至少一位）。</p>' +
        '<input class="group-name-input" id="group-name" maxlength="24" placeholder="给群起个名字，比如「深夜食堂」" value="' + esc(state.groupName) + '">' +
        '<div class="gp-head">选择成员' + (state.groupPick.length ? ' · 已选 ' + state.groupPick.length : '') + '</div>' +
        '<div class="gp-list">' + body + '</div>' +
        '<div class="modal-act">' +
          '<button class="btn-ghost" data-action="modal-close">取消</button>' +
          '<button class="btn-primary" data-action="group-create">创建群聊</button>' +
        '</div>' +
      '</div></div>';
  }
  if (m.type === 'group-info') {
    const g = m.group || (state.data.thread && state.data.thread.group) || {};
    const members = g.members || [];
    const isOwner = state.me && g.ownerId === state.me.id;
    return '<div class="modal-mask">' +
      '<div class="modal modal-group">' +
        '<h3>' + icon('users') + esc(g.name || '群聊') +
          '<span class="rel-count">' + (g.memberCount || members.length) + ' 人</span></h3>' +
        '<p class="modal-sub">' + (isOwner ? '你是群主。' : '群聊成员如下。') + '</p>' +
        '<div class="gp-list">' + members.map((u) =>
          '<div class="gp-row static">' + avatarHtml(u, 38) +
            '<span class="gp-name">' + esc(u.nickname) +
              (state.me && u.id === state.me.id ? '<span class="gp-me">我</span>' : '') +
              (g.ownerId === u.id ? '<span class="gp-owner">群主</span>' : '') + '</span>' +
          '</div>').join('') + '</div>' +
        '<div class="modal-act">' +
          '<button class="btn-ghost" data-action="modal-close">关闭</button>' +
          (isInGroup(g) ?
            '<button class="btn-ghost2" data-action="group-leave" data-id="' + g.id + '">' +
              (isOwner ? '解散群聊' : '退出群聊') + '</button>' : '') +
        '</div>' +
      '</div></div>';
  }
  if (m.type === 'report') {
    const opts = REPORT_REASONS.map((r, i) =>
      '<label class="rep-opt"><input type="radio" name="rep-reason" value="' + esc(r) + '"' + (i === 0 ? ' checked' : '') + '><span>' + esc(r) + '</span></label>').join('');
    return '<div class="modal-mask">' +
      '<div class="modal">' +
        '<h3>' + icon('alert') + '举报这条内容</h3>' +
        '<p class="modal-sub">请选择举报原因，我们会尽快处理。</p>' +
        '<div class="rep-opts">' + opts + '</div>' +
        '<textarea id="rep-detail" placeholder="补充说明（可选）" maxlength="200"></textarea>' +
        '<div class="modal-act">' +
          '<button class="btn-ghost" data-action="modal-close">取消</button>' +
          '<button class="btn-primary" data-action="report-submit" data-id="' + m.postId + '">提交举报</button>' +
        '</div>' +
      '</div></div>';
  }
  if (m.type === 'vis') {
    return '<div class="modal-mask">' +
      '<div class="modal modal-vis">' +
        '<h3>' + icon('lock') + '谁能看到这条</h3>' +
        '<p class="modal-sub">发出去之后随时能改。改范围不会通知任何人。</p>' +
        '<div id="vis-box">' + visBoxHtml() + '</div>' +
        '<div class="modal-act">' +
          '<button class="btn-ghost" data-action="modal-close">取消</button>' +
          '<button class="btn-primary" data-action="vis-save">保存</button>' +
        '</div>' +
      '</div></div>';
  }
  if (m.type === 'title') {
    const t = state.title || {};
    return '<div class="modal-mask">' +
      '<div class="modal">' +
        '<h3>' + icon('medal') + '给「' + esc(t.nickname || '') + '」发称号</h3>' +
        '<p class="modal-sub">发完就挂在 TA 的昵称后面，帖子和主页都能看到，TA 也会收到一条通知。' +
          '一个人最多 8 个，界面上只显示最新的一个；发错了在用户管理里点名字下面的 × 撤销。</p>' +
        '<div class="field"><label>称号名字</label>' +
          '<input id="tt-name" maxlength="14" placeholder="例如：10 月优质创作者"></div>' +
        '<div class="field"><label>说明（可选）</label>' +
          '<input id="tt-note" maxlength="80" placeholder="例如：十月发了 12 篇原创菜谱"></div>' +
        '<div class="modal-act">' +
          '<button class="btn-ghost" data-action="modal-close">取消</button>' +
          '<button class="btn-primary" data-action="title-send">颁发</button>' +
        '</div>' +
      '</div></div>';
  }
  if (m.type === 'relations') {
    const rel = state.data.relations || {};
    const list = m.tab === 'followers' ? (rel.followers || []) : (rel.following || []);
    let body;
    if (m.loading) {
      body = '<div class="rel-empty">加载中…</div>';
    } else if (!list.length) {
      body = '<div class="rel-empty">' + (m.tab === 'followers'
        ? icon('pan') + ' 还没有粉丝。多发几道好菜，自然会有人关注你'
        : icon('search') + ' 还没有关注任何人。去「热门」逛逛，找到合胃口的厨友') + '</div>';
    } else {
      body = list.map(relRowHtml).join('');
    }
    // 名单对非本人是不可见的：那一格渲染成一句说明文字，而不是点不动的按钮
    const tabBtn = (key, label, n) => rel.isSelf
      ? '<button class="feed-tab' + (m.tab === key ? ' on' : '') + '" data-action="rel-tab" data-tab="' + key + '">' + label + ' ' + n + '</button>'
      : '<span class="rel-locked" title="' + label + '名单只有本人能看到">' + label + ' ' + n + ' · 仅本人可见</span>';
    return '<div class="modal-mask">' +
      '<div class="modal modal-relations">' +
        '<h3>' + icon(m.tab === 'followers' ? 'users' : 'heart-fill') + (m.tab === 'followers' ? '粉丝' : '关注') +
          (rel.nickname ? '<span class="rel-count">' + esc(rel.nickname) + '</span>' : '') + '</h3>' +
        '<div class="feed-tabs rel-tabs">' +
          tabBtn('followers', '粉丝', rel.followerCount || 0) +
          tabBtn('following', '关注', rel.followingCount || 0) +
        '</div>' +
        '<div class="rel-list">' + body + '</div>' +
        '<div class="modal-act"><button class="btn-ghost" data-action="modal-close">关闭</button></div>' +
      '</div></div>';
  }
  if (m.type === 'pending') {
    const list = state.data.pending || [];
    let body;
    if (m.loading) {
      body = '<div class="rel-empty">加载中…</div>';
    } else if (!list.length) {
      body = '<div class="rel-empty">' + icon('check') + ' 太好了，目前没有待审核的内容<br>发布新菜后如果进入审核队列，会出现在这里。</div>';
    } else {
      body = list.map(pendingRowHtml).join('');
    }
    return '<div class="modal-mask">' +
      '<div class="modal modal-relations modal-pending">' +
        '<h3>' + icon('clock') + '待审核<span class="rel-count">' + list.length + ' 条</span></h3>' +
        '<p class="modal-sub">这些内容正在等审核员过目，通过后所有人可见。<br>' +
          '现在只有你能看到它们，别人看不到。</p>' +
        '<div class="rel-list">' + body + '</div>' +
        '<div class="modal-act"><button class="btn-ghost" data-action="modal-close">关闭</button></div>' +
      '</div></div>';
  }
  return '';
}

// 弹窗打开时锁住页面滚动：滚轮只作用于弹窗内部，不再带动背后的首页。
// 顺带补上滚动条消失的那点宽度，避免页面内容左右抖一下。
function setModalLock(on) {
  const root = document.documentElement;
  const body = document.body;
  if (on) {
    if (!root.classList.contains('modal-open')) {
      const sbw = window.innerWidth - root.clientWidth;
      if (sbw > 0) body.style.paddingRight = sbw + 'px';
    }
    root.classList.add('modal-open');
    body.classList.add('modal-open');
  } else {
    root.classList.remove('modal-open');
    body.classList.remove('modal-open');
    body.style.paddingRight = '';
  }
}

function render() {
  const app = $('#app');
  // 重渲染会重建 DOM，先记住当前输入框的焦点与光标位置，渲染后恢复
  // 否则在搜索框/发布框里打字到一半，焦点会突然跳走
  const act = document.activeElement;
  const keepId = (act && act.id && (act.tagName === 'INPUT' || act.tagName === 'TEXTAREA')) ? act.id : '';
  const keepSel = (keepId && typeof act.selectionStart === 'number') ? [act.selectionStart, act.selectionEnd] : null;

  if (state.route.name === 'login') {
    app.innerHTML = viewLogin();
    ensureCaptcha();
  } else {
    // 私信页用更宽的布局变体：三栏时聊天区只剩 ~230px，气泡一长就折成好几行。
    // 聊天时右栏（热门话题/优秀饭帖）也用不上，一并收起来换横向空间。
    const wide = state.route.name === 'messages';
    app.innerHTML =
      shell() + '<div class="layout' + (wide ? ' layout-msg' : '') + '">' + sidebar() +
      '<div class="col-main">' + viewMain() + '</div>' + (wide ? '' : rightbar()) + '</div>' +
      modalHtml();
  }

  // 手机端私信按抖音的逻辑：点开某个人 = 整屏对话页（顶栏、底部 tab 都收起）。
  // 这里只负责挂标记，具体收起哪些、高度怎么算都在 style.css 的手机端私信段里。
  document.body.classList.toggle('msg-thread',
    state.route.name === 'messages' && !!threadRouteId());

  // 有弹窗时锁住背后的页面滚动（登录页不渲染弹窗，排除掉）
  setModalLock((!!state.modal || !!state.cook.open) && state.route.name !== 'login');

  if (keepId) {
    const el = document.getElementById(keepId);
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
      el.focus();
      if (keepSel && el.type !== 'file' && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(keepSel[0], keepSel[1]); } catch (e) { /* ignore */ }
      }
    }
  }

  // 私信页的高度要按「聊天框上方实际占了多少」算（见 syncMsgTop）
  syncMsgTop();
  watchMsgTop();
  // 对话页：输入框长高 + 从第一条开始显示（自上而下读）
  if (state.route.name === 'messages' && threadRouteId()) {
    bindMsgInput();
    scrollThreadTop();
    /* 首帧量到的 scrollHeight 可能还不准，补两枪保证真的停在顶部 */
    requestAnimationFrame(scrollThreadTop);
    setTimeout(scrollThreadTop, 200);
  }
}

/* ---------------------- 交互 ---------------------- */

// 打开"发布新菜"弹窗（顶栏、侧栏、任何页面的发帖入口都走这里）
function openComposer() {
  if (!state.me) { go('#/login'); return; }
  if (state.modal && state.modal.type === 'compose') {
    const ta = $('#compose-text');
    if (ta) ta.focus();
    return;
  }
  state.modal = { type: 'compose' };
  render();
  setTimeout(() => {
    const ta = $('#compose-text');
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }, 80);
}

async function doPublish() {
  const ta = $('#compose-text') || $('#composer-text');
  const content = (ta ? ta.value : (state.draft || '')).trim();
  // 图片还在上传就别发：否则只会把「已经传完的那几张」发出去，
  // 用户以为 9 张都挂了，实际只存下 6 张 —— 正是这条 bug 的来源。
  if (state.upload) {
    toast('图片还在上传（' + state.upload.done + '/' + state.upload.total + '），传完再发', 'err');
    return;
  }
  if (!content && !state.draftImages.length) { toast('写点什么再发吧', 'err'); return; }
  // 关掉 @ 补全，避免挡住
  hideSuggest();
  const btn = $('[data-action="publish"]');
  if (btn) { btn.disabled = true; btn.textContent = '发布中…'; }
  try {
    const cv = state.composeVis || { v: 'public', users: [] };
    const d = await api('/api/posts', {
      method: 'POST',
      body: {
        content, images: state.draftImages, aiAssisted: state.aiUsed,
        visibility: cv.v || 'public',
        visUsers: (cv.users || []).map((x) => x.id)
      }
    });
    const pending = d.post.status !== 'approved';
    state.draft = '';
    state.draftImages = [];
    state.uploadFailed = 0;
    state.aiUsed = false;
    state.composeVis = { v: 'public', users: [] };
    state.ai = { open: false, loading: false, text: '', tags: [], err: '', n: 0 };
    state.modal = null;
    toast(pending
      ? '发布成功，正在审核中，你自己可见，通过后所有人可见'
      : '发布成功，已公开', 'ok', 'check');
    // 跳到"我的主页"，让作者立刻看到刚发布的这条
    if (state.route.name === 'mine') { state.loading = true; render(); await router(); }
    else go('#/mine');
  } catch (e) {
    toast(e.message, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '发布'; }
  }
}

function compressImage(file, maxSide) {
  maxSide = maxSide || 1280;
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        // 长边一起限制：以前只限宽，一张超长的截图缩放后仍可能撑到 5MB 以上，
        // 会被后端以「单张不能超过 5MB」拒掉，用户看到的就是"少了几张"。
        const scale = Math.min(1, maxSide / img.width, maxSide / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => reject(new Error('图片读取失败'));
      img.src = fr.result;
    };
    fr.onerror = () => reject(new Error('文件读取失败'));
    fr.readAsDataURL(file);
  });
}

async function uploadImage(file) {
  const dataUrl = await compressImage(file);
  const r = await api('/api/upload', { method: 'POST', body: { dataUrl } });
  return r.url;
}

/* 主页封面：选一张图上传后写进 /api/me，空字符串 = 恢复默认渐变。
   入口只在「编辑资料」里，改完就地刷预览，不整页 render() ——
   否则用户正填着的昵称、简介会被一起清空。 */
function paintCover(box, url) {
  if (!box) return;
  box.classList.remove('busy');
  if (url) {
    box.classList.add('has-img');
    box.style.backgroundImage = "url('" + url + "')";
  } else {
    box.classList.remove('has-img');
    box.style.backgroundImage = '';
  }
  const pick = box.querySelector('[data-action="cover-pick"]');
  if (pick) pick.innerHTML = icon('image') + (url ? '换封面' : '设置封面');
}
async function pickCover(file) {
  const box = $('.edit-cover');
  if (box) box.classList.add('busy');
  try {
    const url = await uploadImage(file);
    const d = await api('/api/me', { method: 'PATCH', body: { cover: url } });
    state.me.cover = d.user.cover;
    paintCover(box, d.user.cover);
    toast('封面换好了', 'ok', 'check');
  } catch (e) {
    if (box) box.classList.remove('busy');
    toast(e.message, 'err');
  }
}
async function resetCover() {
  if (!state.me.cover) { toast('现在用的就是默认封面', 'ok', 'check'); return; }
  const box = $('.edit-cover');
  try {
    const d = await api('/api/me', { method: 'PATCH', body: { cover: '' } });
    state.me.cover = d.user.cover;
    paintCover(box, '');
    toast('已恢复默认封面', 'ok');
  } catch (e) { toast(e.message, 'err'); }
}

async function onFiles(files) {
  const room = 9 - state.draftImages.length;
  if (room <= 0) { toast('最多 9 张图片，先删掉几张再选', 'err'); return; }
  const all = Array.from(files);
  const isImg = all.filter((f) => /^image\//.test(f.type));
  let failed = all.length - isImg.length;      // 混进来的非图片文件，也算失败，别让它悄悄消失
  const picked = isImg.slice(0, room);
  const overflow = isImg.length - picked.length;  // 超出 9 张的部分
  if (!picked.length) { toast('这些不是图片文件，换几张试试', 'err'); return; }

  state.uploadFailed = 0;
  state.upload = { done: 0, total: picked.length };
  render();
  let heic = 0;
  for (const f of picked) {
    try { state.draftImages.push(await uploadImage(f)); }
    catch (e) {
      failed += 1;                             // 坏图 / HEIC / 超过 5MB，逐张记下来
      if (/^image\/hei[cf]$/i.test(f.type || '')) heic += 1;
    }
    state.upload.done += 1;
    render();                                  // 缩略图和「上传中 x/9」实时往上走
  }
  state.upload = null;
  state.uploadFailed = failed;
  render();

  // 给明确原因，而不是只闪一条 2 秒就消失的提示
  if (failed) {
    toast(heic
      ? '有 ' + heic + ' 张是 iPhone 的 HEIC 格式，浏览器解不开 —— 先在相册里导出成 JPG 再传'
      : failed + ' 张图片没能上传（格式不支持或已损坏），已跳过', 'err');
  }
  if (overflow > 0) toast('每个作品最多 9 张，多出来的 ' + overflow + ' 张没加上', 'err');

  const ta = $('#compose-text') || $('#composer-text');
  if (ta) { ta.focus(); }
}

async function toggleLike(id, btn) {
  try {
    const d = await api('/api/posts/' + id + '/like', { method: 'POST' });
    btn.classList.toggle('on', d.post.liked);
    btn.classList.toggle('on-like', d.post.liked);
    btn.innerHTML = '<span class="ico">' + icon(d.post.liked ? 'heart-fill' : 'heart') + '</span>' +
      (d.post.likeCount || '点赞');
    const local = (state.data.posts || []).find((p) => p.id === Number(id));
    if (local) { local.liked = d.post.liked; local.likeCount = d.post.likeCount; }
    if (state.data.post && state.data.post.id === Number(id)) {
      state.data.post.liked = d.post.liked;
      state.data.post.likeCount = d.post.likeCount;
    }
  } catch (e) { toast(e.message, 'err'); }
}

/* -------- 收藏 -------- */

/* 收藏是「私人书签」：不通知作者、不在别人主页显示给谁看过，
   只有本人能在「我的收藏」里翻到。所以这里只改自己的界面状态。 */
async function toggleFav(id, btn) {
  if (btn.dataset.busy) return;
  btn.dataset.busy = '1';
  try {
    const d = await api('/api/posts/' + id + '/fav', { method: 'POST' });
    const on = !!d.post.faved;
    btn.classList.toggle('on', on);
    btn.title = on ? '取消收藏' : '收藏这条饭帖，之后在自己主页的「收藏」里找';
    btn.innerHTML = '<span class="ico">' + icon(on ? 'star-fill' : 'star') + '</span>' +
      (d.post.favCount || '收藏');
    const local = (state.data.posts || []).find((p) => p.id === Number(id));
    if (local) { local.faved = on; local.favCount = d.post.favCount; }
    const inFavs = (state.data.favs || []).find((p) => p.id === Number(id));
    if (inFavs) { inFavs.faved = on; inFavs.favCount = d.post.favCount; }
    if (state.data.post && state.data.post.id === Number(id)) {
      state.data.post.faved = on;
      state.data.post.favCount = d.post.favCount;
    }
    // 主页「收藏」页签上的数字跟着变，别收藏完还显示旧数
    state.data.favTotal = Math.max(0, (state.data.favTotal || 0) + (on ? 1 : -1));
    toast(on ? '已收藏，在自己主页的「收藏」里能看到' : '已取消收藏', 'ok', on ? 'star-fill' : 'star');
    // 在收藏页签里取消收藏 → 这条要从列表里消失，不能只换个图标留着
    if (!on && state.data.favs) {
      state.data.favs = state.data.favs.filter((p) => p.id !== Number(id));
    }
    if (state.route.name === 'mine' && state.profileTab === 'favs') render();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    delete btn.dataset.busy;
  }
}

/* -------- 优秀饭帖（审核员/管理员给别人的作品评优） -------- */

// 评优后帖子头部那个「优秀」徽标要跟着变，但整页 render() 会打断输入框，
// 所以只动这一张卡片的 DOM。
function paintFeaturedBadge(id, on) {
  const head = document.querySelector('.post[data-post="' + id + '"] .post-head');
  if (!head) return;
  const old = head.querySelector('.badge-feat');
  if (on && !old) {
    const span = document.createElement('span');
    span.className = 'badge badge-feat';
    span.innerHTML = icon('medal-fill') + '优秀';
    head.insertBefore(span, head.querySelector('.post-meta'));
  } else if (!on && old) {
    old.remove();
  }
}

async function toggleFeature(id, btn) {
  if (btn.dataset.busy) return;      // 用 data 标记而不是 disabled，避免出现"灰色像坏了"的按钮
  btn.dataset.busy = '1';
  try {
    const d = await api('/api/posts/' + id + '/feature', { method: 'POST' });
    const on = !!d.post.featured;
    btn.classList.toggle('on', on);
    btn.innerHTML = '<span class="ico">' + icon(on ? 'medal-fill' : 'medal') + '</span>' + (on ? '已评优' : '评优');
    btn.title = on ? '从「优秀饭帖」里撤下来' : '把这条作品挂进「优秀饭帖」';
    paintFeaturedBadge(id, on);
    const local = (state.data.posts || []).find((p) => p.id === Number(id));
    if (local) local.featured = on;
    // 审核台自己那一条也要记住，否则待会儿切 tab 回来又变回「评优」
    const rv = (state.data.reviewPosts || []).find((p) => p.id === Number(id));
    if (rv) rv.featured = on;
    if (state.data.post && state.data.post.id === Number(id)) state.data.post.featured = on;
    toast(on ? '已挂进「优秀饭帖」' : '已从「优秀饭帖」撤下', 'ok', 'medal');
    refreshSidebar();                // 右栏那张卡立刻更新，不用手动刷新
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    delete btn.dataset.busy;
  }
}

/* -------- 转发给私信 -------- */

// 转发面板里的一行「选谁」：整行可点，右侧给个「发送」小标，避免看着像不能点
function shareRowHtml(u, postId) {
  return '<button class="share-item" data-action="share-to" data-id="' + u.id + '" data-pid="' + postId + '">' +
    avatarHtml(u, 40) +
    '<span class="share-item-main">' +
      '<span class="share-item-nm">' + esc(u.nickname) + roleBadge(u) + '</span>' +
      '<span class="share-item-sub">@' + esc(u.username) + '</span>' +
    '</span>' +
    '<span class="share-item-go">发送</span>' +
  '</button>';
}

// 转发面板主体：没输入时列「最近聊过」，有输入时列搜索结果
function sharePanelBodyHtml() {
  const m = state.modal || {};
  const q = (m.q || '').trim();
  if (q && !m.users) return '<div class="rel-empty">搜索中…</div>';
  // 去掉自己：搜索会把自己也搜出来，点「发送」只会收到「不能给自己发私信」
  const list = (q ? (m.users || []) : (state.data.conversations || []).map((c) => c.peer))
    .filter((u) => u && (!state.me || u.id !== state.me.id));
  if (!list.length) {
    return '<div class="rel-empty">' + (q
      ? icon('search') + ' 没找到这位厨友，换个昵称或 @用户名试试'
      : icon('chat') + ' 还没和谁聊过<br>直接搜索昵称或 @用户名找人吧') + '</div>';
  }
  const sec = q ? '' : '<div class="share-sec">' + icon('chat') + ' 最近聊过</div>';
  return sec + '<div class="share-list">' + list.map((u) => shareRowHtml(u, m.postId)).join('') + '</div>';
}
function paintShareBody() {
  const box = $('#share-body');
  if (box) box.innerHTML = sharePanelBodyHtml();
}

// 打开「转发给谁」面板
async function openShare(postId) {
  if (!state.me) { go('#/login'); return; }
  state.modal = { type: 'share', postId: Number(postId), q: '', users: null };
  render();
  /* 「最近聊过」每次打开都重拉一次。
     以前只在「一次都没加载过」时才拉 —— 于是刚和新人聊完再点转发，列表里
     还是上一次的旧名单，看着就像「选人不准」。回来只重画面板主体，
     不整页重绘，输入框里的字和焦点都不受影响。 */
  try { await loadConversations(); } catch (e) { /* 拉不到就用空列表，搜索照样能用 */ }
  if (state.modal && state.modal.type === 'share') paintShareBody();
}

// 把帖子转发给某个厨友（本质是发一条带 postId 的私信）
let shareBusy = false;   // 连点两下不能发两条（按钮没有 disabled 态，只能自己挡）
async function shareTo(postId, peerId) {
  if (!state.me) { go('#/login'); return; }
  if (shareBusy) return;
  const m = state.modal || {};
  const pool = (m.users && m.users.length ? m.users : (state.data.conversations || []).map((c) => c.peer));
  const u = pool.find((x) => x.id === Number(peerId));
  const name = u ? u.nickname : '对方';
  shareBusy = true;
  try {
    const d = await api('/api/messages/' + peerId, { method: 'POST', body: { postId: Number(postId) } });
    state.modal = null;
    // 恰好正在和这个人聊天的话，直接把卡片接进当前会话，不用等轮询
    if (state.data.thread && state.data.thread.peer && state.data.thread.peer.id === Number(peerId)) {
      state.data.thread.messages = (state.data.thread.messages || []).concat([d.message]);
      paintThread();
    }
    loadConversations().then(paintConversations).catch(() => {});
    render();
    toast('已转发给 ' + name, 'ok', 'check');
  } catch (e) { toast(e.message, 'err'); }
  finally { shareBusy = false; }
}

async function submitComment(pid, parentId) {
  if (state.cmtSending) return;
  const pidN = Number(pid) || (state.data.post && state.data.post.id) || 0;
  // ⚠️ data-cid 是字符串："0" 也是真值。不先转数字，主输入框（data-cid="0"）
  //    会被当成「在回复」，去找根本不存在（或属于别人）的回复框 —— 复现过：
  //    回复框开着时点主「发布」，回复内容会变成一条顶层评论。
  const par = Number(parentId) || 0;
  const input = document.getElementById(par ? 'cmt-reply-input' : 'cmt-input');
  const content = input ? input.value.trim() : '';
  if (!content) { toast(par ? '回复不能为空' : '评论不能为空', 'err'); return; }
  state.cmtSending = true;
  try {
    const d = await api('/api/posts/' + pidN + '/comments', {
      method: 'POST', body: { content, parentId: par }
    });
    if (input) input.value = '';
    applyPostUpdate(d.post);
    // 刚回完的那一楼展开，用户能马上看到自己那句
    if (par) { state.cmtOpen[par] = true; state.replyTo = null; }
    if (!par) state.cmtSort = 'new';   // 自己刚发的要在最上面：切到「最新」才看得见
    render();                                // 操作条上的「评论 N」也要跟着变
    if (!par && input) {                     // 发完继续打，不抢滚动
      if (window.innerWidth >= 760) {
        const i2 = document.getElementById('cmt-input');
        if (i2) i2.focus({ preventScroll: true });
      }
    }
  } catch (e) { toast(e.message, 'err'); }
  finally { state.cmtSending = false; }
}

/* 给评论点赞：只刷评论区。整页 render 会让楼层顺序、滚动位置全重排 */
async function toggleCommentLike(pid, cid) {
  try {
    const d = await api('/api/posts/' + pid + '/comments/' + cid + '/like', { method: 'POST' });
    applyPostUpdate(d.post);
    paintComments();
  } catch (e) { toast(e.message, 'err'); }
}

async function deleteComment(pid, cid) {
  if (!confirm('删除这条评论？')) return;
  try {
    const d = await api('/api/posts/' + pid + '/comments/' + cid, { method: 'DELETE' });
    applyPostUpdate(d.post);
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function doDelete(id) {
  if (!confirm('确定删除这条内容吗？删除后不可恢复。')) return;
  try {
    await api('/api/posts/' + id, { method: 'DELETE' });
    state.data.posts = (state.data.posts || []).filter((p) => p.id !== Number(id));
    toast('已删除', 'ok');
    router();
  } catch (e) { toast(e.message, 'err'); }
}

async function submitReport(postId) {
  const sel = $('input[name="rep-reason"]:checked');
  const reason = sel ? sel.value : '其他';
  const detailEl = $('#rep-detail');
  const detail = detailEl ? detailEl.value.trim() : '';
  try {
    await api('/api/posts/' + postId + '/report', { method: 'POST', body: { reason, detail } });
    state.modal = null;
    render();
    toast('举报已提交，感谢你的反馈', 'ok', 'check');
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------- 问题反馈 ---------- */
async function submitFeedback() {
  const ta = $('#fb-text');
  const text = (ta ? ta.value : (state.fbText || '')).trim();
  if (state.fbUploading) { toast('截图还在传，等一秒再提交', 'err'); return; }
  if (text.length < 5) { toast('再多写两句，我们才好定位问题', 'err'); return; }
  const btn = $('[data-action="fb-send"]');
  if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
  try {
    // 带上「问题出在哪一页」：修 bug 时「帖子详情 /post/12」这种信息比正文还值钱。
    // 取的是 pageTrail 里最近一页，不是 location.hash —— 反馈表单自己也在 #/edit 下。
    const pg = fbPagePick();
    await api('/api/feedback', {
      method: 'POST',
      body: {
        type: state.fbType || 'bug',
        text: text,
        page: pg ? pg.label + ' ' + pg.hash : '',
        images: state.fbImages || []
      }
    });
    if (ta) ta.value = '';
    state.fbText = '';
    state.fbImages = [];
    state.fbType = 'bug';
    state.fbPage = '';
    toast('收到了，管理员处理完会给你回消息', 'ok', 'check');
    render();
  } catch (e) {
    toast(e.message, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '提交反馈'; }
  }
}

async function handleFeedback(fid, status, el) {
  const replyEl = $('[data-reply-for="' + fid + '"]');
  const reply = replyEl ? replyEl.value.trim() : '';
  const btn = el || null;
  if (btn) btn.disabled = true;
  try {
    await api('/api/admin/feedback/' + fid, { method: 'POST', body: { status: status, reply: reply } });
    toast(status === 'done' ? '已标记处理完，对方会收到通知' : '已重新打开', 'ok', 'check');
    await loadReview();
    render();
  } catch (e) {
    toast(e.message, 'err');
    if (btn) btn.disabled = false;
  }
}

/* ---------- 可见范围 ----------
   抖音那套「作品浏览权限」：公开 / 谁不可见 / 只谁可见 / 私密。
   选人用 @ 搜索（复用 /api/users/suggest），不自己造通讯录。 */
function openVis(postId) {
  // 详情页里的那份是最新的（可能刚改过），优先用它
  const detail = state.data.post && state.data.post.id === postId ? state.data.post : null;
  const p = postId
    ? (detail || (state.data.posts || []).find((x) => x.id === postId) || {})
    : {};
  const cv = postId ? (p.visibility || 'public') : ((state.composeVis && state.composeVis.v) || 'public');
  const cu = postId ? (p.visUsers || []) : ((state.composeVis && state.composeVis.users) || []);
  state.vis = {
    postId: postId || 0,
    v: cv,
    users: (cu || []).map((x) => (typeof x === 'object' ? { id: x.id, nickname: x.nickname || '' } : { id: x, nickname: '' })),
    q: '', res: null
  };
  state.modal = { type: 'vis' };
  render();
}

function visBoxHtml() {
  const v = state.vis.v;
  const need = v === 'exclude' || v === 'include';
  const opts = [
    ['public', '公开', '所有人都能看到'],
    ['exclude', '谁不可见', '除了选中的几个人，其他人都能看到'],
    ['include', '只谁可见', '只有选中的几个人能看到'],
    ['private', '私密', '只有你自己能看到']
  ];
  return '<div class="vis-opts">' +
      opts.map(([k, label, desc]) =>
        '<button class="vis-opt' + (k === v ? ' on' : '') + '" data-action="vis-set" data-v="' + k + '">' +
          '<b>' + label + '</b><span>' + desc + '</span>' +
        '</button>').join('') +
    '</div>' +
    (need
      ? '<div class="vis-pick">' +
          '<div id="vis-people">' + visPeopleHtml() + '</div>' +
          '<input id="vis-search" class="vis-search" autocomplete="off" spellcheck="false"' +
            ' placeholder="搜昵称或用户ID，点一下加进来">' +
          '<div id="vis-res"></div>' +
        '</div>'
      : '');
}

function visPeopleHtml() {
  const list = state.vis.users || [];
  if (!list.length) {
    return '<div class="vis-empty">' +
      (state.vis.v === 'include' ? '还没选人 —— 现在这条只有你自己能看到。' : '还没选人 —— 现在等于公开。') +
      '</div>';
  }
  return '<div class="vis-chips">' + list.map((u) =>
    '<span class="vis-chip-u">' + esc(u.nickname || ('用户' + u.id)) +
      '<button data-action="vis-del" data-id="' + u.id + '" aria-label="移除">×</button></span>').join('') + '</div>';
}

function visResHtml() {
  const r = state.vis.res;
  if (r === null) return '';
  if (!r.length) return '<div class="vis-empty">没找到这个人</div>';
  const have = new Set((state.vis.users || []).map((x) => x.id));
  return '<div class="vis-res">' + r.map((u) =>
    '<button class="vis-res-row' + (have.has(u.id) ? ' on' : '') + '" data-action="vis-add"' +
      ' data-id="' + u.id + '" data-n="' + esc(u.nickname) + '"' + (have.has(u.id) ? ' disabled' : '') + '>' +
      '<b>' + esc(u.nickname) + '</b><span>@' + esc(u.username) + '</span>' +
      (have.has(u.id) ? '<i>已加入</i>' : '') +
    '</button>').join('') + '</div>';
}

/** 换可见范围类型时整块重画（哪种类型要显示选人区是结构变化）。
 *  这时输入框还没聚焦，重画不会丢焦点；选人时用 paintVisPeople() 那套局部刷。 */
function paintVis() { render(); }

/** 只重画「已选的人 + 搜索结果」，不整块重绘：输入框要保持焦点，否则搜一个人焦点就丢了 */
function paintVisPeople() {
  const ppl = document.getElementById('vis-people');
  if (ppl) ppl.innerHTML = visPeopleHtml();
  const res = document.getElementById('vis-res');
  if (res) res.innerHTML = visResHtml();
}

async function saveVis() {
  const v = state.vis.v;
  const ids = (state.vis.users || []).map((x) => x.id);
  const btn = $('[data-action="vis-save"]');
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  try {
    if (state.vis.postId) {
      const d = await api('/api/posts/' + state.vis.postId + '/visibility', {
        method: 'POST', body: { visibility: v, visUsers: ids }
      });
      if (state.data.post && state.data.post.id === state.vis.postId) state.data.post = d.post;
      state.data.posts = (state.data.posts || []).map((p) => (p.id === state.vis.postId ? d.post : p));
      state.modal = null;
      render();
      toast('可见范围已更新', 'ok', 'check');
    } else {
      state.composeVis = { v: v, users: state.vis.users };
      state.modal = { type: 'compose' };
      render();
    }
  } catch (e) {
    toast(e.message, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '保存'; }
  }
}

/* ---------- 称号（管理员） ---------- */
function openTitle(uid, nickname) {
  state.title = { uid: uid, nickname: nickname || '', name: '', note: '' };
  state.modal = { type: 'title' };
  render();
}

async function sendTitle() {
  const nameEl = $('#tt-name');
  const noteEl = $('#tt-note');
  const name = nameEl ? nameEl.value.trim() : '';
  if (name.length < 2) { toast('称号至少 2 个字', 'err'); return; }
  try {
    await api('/api/admin/titles', {
      method: 'POST',
      body: { userId: state.title.uid, name: name, note: noteEl ? noteEl.value.trim() : '' }
    });
    state.modal = null;
    toast('称号已颁发，对方会收到通知', 'ok', 'medal');
    await loadReview();
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function delTitle(id) {
  try {
    await api('/api/admin/titles/' + id, { method: 'DELETE' });
    toast('已撤销', 'ok', 'check');
    await loadReview();
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function doReview(id, action) {
  const reasonEl = $('[data-reason-for="' + id + '"]');
  const reason = reasonEl ? reasonEl.value.trim() : '';
  // 「标风险」只在通过时有意义：勾了就用固定文案，不勾表示取消标记
  const riskEl = $('[data-risk-for="' + id + '"]');
  const risk = riskEl && riskEl.checked ? RISK_NOTE_TEXT : '';
  if (action === 'reject' && !reason && state.reviewTab === 'pending') {
    if (!confirm('不填理由直接驳回？')) return;
  }
  try {
    await api('/api/review', { method: 'POST', body: { postId: Number(id), action, reason, risk } });
    toast(action === 'approve' ? '已通过，内容已公开' : '已处理', 'ok', 'check');
    await loadReview();
    await refreshSidebar();
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function handleReport(id, action) {
  const label = { dismiss: '忽略这条举报？', remove: '仅下架内容？', ban: '下架内容并封禁作者？' }[action] || '确认？';
  if (!confirm(label)) return;
  try {
    await api('/api/reports/' + id, { method: 'POST', body: { action } });
    toast('已处理', 'ok');
    await loadReview();
    await refreshSidebar();
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function handleApp(id, action) {
  try {
    await api('/api/applications/' + id, { method: 'POST', body: { action } });
    toast(action === 'approve' ? '已通过，TA 现在是审核员了' : '已拒绝', 'ok');
    await loadReview();
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function adminUser(id, op) {
  const label = {
    ban: '封禁这个用户？',
    unban: '解封这个用户？',
    promote: '设为审核员？',
    demote: '取消审核员身份？',
    admin: '设为管理员？\n\n管理员拥有全部权限：审核内容、管理用户、给别人设权限。请谨慎授予。',
    unadmin: '取消管理员身份？\n\nTA 将降为审核员。',
    delete: '永久删除这个用户？\n\nTA 发过的所有内容、评论、点赞记录都会被一并清除，无法恢复。'
  }[op];
  if (!confirm(label)) return;
  // 成功后的提示文案：每个操作都要有明确反馈（此前封禁点了没提示，像没生效）
  const doneText = {
    ban: '已封禁该用户', unban: '已解封',
    promote: '已设为审核员', demote: '已取消审核员',
    admin: '已设为管理员', unadmin: '已取消管理员身份'
  }[op];
  try {
    // 后端只认 /role（带 body.role），promote/demote/admin/unadmin 是前端语义，这里做映射
    let path = '/api/admin/users/' + id + '/' + op;
    let body;
    if (op === 'promote') { path = '/api/admin/users/' + id + '/role'; body = { role: 'reviewer' }; }
    else if (op === 'demote') { path = '/api/admin/users/' + id + '/role'; body = { role: 'user' }; }
    else if (op === 'admin') { path = '/api/admin/users/' + id + '/role'; body = { role: 'admin' }; }
    else if (op === 'unadmin') { path = '/api/admin/users/' + id + '/role'; body = { role: 'reviewer' }; }
    const d = await api(path, { method: 'POST', body });
    toast(op === 'delete' ? ('已删除该用户' + (d.removedPosts ? '及其 ' + d.removedPosts + ' 篇内容' : ''))
      : (doneText || '已更新'), 'ok', 'check');
    await loadReview();
    render();
  } catch (e) { toast(e.message, 'err'); }
}

// 打开「粉丝 / 关注」弹窗。每次打开都重新拉一次，保证名单是最新的
async function openRelations(tab, ownerId) {
  tab = tab === 'following' ? 'following' : 'followers';
  ownerId = Number(ownerId) || (state.me ? state.me.id : 0);
  if (!ownerId) return;
  // 粉丝 / 关注名单都只有本人能看：非本人直接拦掉。（后端也不会返回数组，这里只是别让人白等一下）
  if (!state.me || state.me.id !== ownerId) {
    toast((tab === 'following' ? '关注' : '粉丝') + '名单只有本人能看');
    return;
  }
  state.modal = { type: 'relations', tab: tab, ownerId: ownerId, loading: true };
  render();
  try {
    const d = await api('/api/users/' + ownerId);
    state.data.relations = {
      ownerId: d.user.id,
      nickname: d.user.nickname,
      isSelf: !!d.isSelf,
      followers: d.followers || [],
      following: d.following || [],
      followerCount: d.user.followerCount || 0,
      followingCount: d.user.followingCount || 0
    };
    state.modal = { type: 'relations', tab: tab, ownerId: d.user.id };
  } catch (e) {
    state.modal = null;
    toast(e.message, 'err');
  }
  render();
}

// 点开「待审核」：每次重新拉一遍自己的内容，过滤出还在队列里的
async function openPending() {
  if (!state.me) return;
  state.modal = { type: 'pending', loading: true };
  render();
  try {
    const d = await api('/api/posts?scope=mine&limit=50');
    state.data.pending = (d.posts || []).filter((p) => p.status === 'pending');
    state.modal = { type: 'pending' };
  } catch (e) {
    state.modal = null;
    toast(e.message, 'err');
  }
  render();
}

async function toggleFollow(id, btn) {
  const wasPending = btn ? btn.classList.contains('pending') : false;
  const wasFollowing = btn ? btn.classList.contains('on') : false;
  try {
    const d = await api('/api/users/' + id + '/follow', { method: 'POST' });
    const prof = state.data.profile && state.data.profile.user.id === Number(id) ? state.data.profile : null;
    const isPrivate = prof ? !!prof.user.private : false;
    if (btn) {
      btn.classList.toggle('on', d.following);
      btn.classList.toggle('pending', !!d.pending);
      btn.textContent = d.following ? '已关注' : (d.pending ? '已申请' : (isPrivate ? '申请关注' : '+ 关注'));
    }
    if (prof) {
      prof.isFollowing = d.following;
      prof.followPending = !!d.pending;
      prof.user.followerCount = d.followerCount;
    }
    // 同步自己的「关注」计数，避免回到我的主页时数字是旧的
    if (state.me && wasFollowing !== !!d.following) {
      state.me.followingCount = Math.max(0, (state.me.followingCount || 0) + (d.following ? 1 : -1));
    }
    if (d.pending) toast('已发送关注申请，等对方同意', 'ok', 'check');
    else if (wasPending) toast('已撤回申请', '', '');
    else toast(d.following ? '已关注' : '已取消关注', '', d.following ? 'check' : '');
    // 名单弹窗开着：重新拉一次，让列表成员和按钮状态都跟上
    // （在「关注」页签里取关某人，TA 应当从名单里消失）
    if (state.modal && state.modal.type === 'relations') {
      await openRelations(state.modal.tab, state.modal.ownerId);
    }
    // 私密号申请完，按钮状态变了，主页统计也要跟上（粉丝数在批准前不变，这里只是别留旧值）
    if (prof && state.route.name === 'user') render();
  } catch (e) { toast(e.message, 'err'); }
}

async function saveProfile() {
  const nickname = ($('#edit-nickname') || {}).value || '';
  const bio = ($('#edit-bio') || {}).value || '';
  try {
    const d = await api('/api/me', { method: 'PATCH', body: { nickname: nickname.trim(), bio: bio.trim(), avatar: state.editAvatar } });
    state.me = d.user;
    toast('资料已保存', 'ok', 'check');
    go('#/edit');   // 回列表：一眼看到昵称已经更新
  } catch (e) { toast(e.message, 'err'); }
}

/* 头像单独保存：选中内置头像或上传完成就立刻写库，不必再往下找「保存资料」。
   之前头像只是暂存在 state.editAvatar 里，得再点一次保存才生效，
   用户看着像「换头像没有保存键」。昵称简介仍走 saveProfile（会带上当前头像，重复提交无害）。 */
async function saveAvatar(url) {
  if (!url) return;
  try {
    const d = await api('/api/me', { method: 'PATCH', body: { avatar: url } });
    if (d && d.user) state.me = d.user;
    state.editAvatar = url;
    toast('头像已保存', 'ok', 'check');
  } catch (e) { toast(e.message, 'err'); }
  /* 只重画头像相关的两块：整页 render 会把用户填了一半的昵称、简介冲掉 */
  paintAvatarUi();
}

/* 换头像后：大头像、4 个预设的选中态、头像框选项里的小预览，三处都要跟着变 */
function paintAvatarUi() {
  if (!state.me) return;
  state.editAvatar = state.me.avatar || state.editAvatar;
  document.querySelectorAll('.av-opt[data-av]').forEach((b) => {
    b.classList.toggle('on', (b.getAttribute('data-av') || '') === state.editAvatar);
  });
  const box = document.querySelector('.edit-avatar');
  if (box) {
    box.innerHTML = avatarHtml(
      { id: state.me.id, nickname: state.me.nickname, avatar: state.editAvatar, frame: state.editFrame }, 72);
  }
  document.querySelectorAll('.frame-opt[data-frame]').forEach((b) => {
    b.innerHTML = avatarHtml(
      { id: state.me.id, nickname: state.me.nickname, avatar: state.editAvatar, frame: b.getAttribute('data-frame') }, 40);
  });
}


/* 头像框也是选完即存：框只是装饰，不值得再让用户去找「保存资料」 */
function paintFrameUi() {
  const f = state.editFrame || '';
  document.querySelectorAll('.frame-opt').forEach((b) => {
    b.classList.toggle('on', (b.getAttribute('data-frame') || '') === f);
  });
  const box = document.querySelector('.edit-avatar');
  if (box && state.me) {
    box.innerHTML = avatarHtml(
      { id: state.me.id, nickname: state.me.nickname, avatar: state.editAvatar, frame: f }, 72);
  }
  const nm = document.querySelector('#fr-name');
  if (nm) nm.textContent = frameLabel(f);
}

/* 换角色只重画「谁被选中」和自定义框，不整页 render：
   整页换 innerHTML 会把刚填的名字清掉，也是老问题「点一下闪一下」的来源。 */
function paintRoleUi() {
  const cur = chefRole();
  document.querySelectorAll('.role-opt').forEach(function (b) {
    b.classList.toggle('on', b.getAttribute('data-role') === cur.id);
  });
  const box = document.getElementById('role-custom');
  if (box) box.hidden = cur.id !== 'custom';
}

async function saveCookRole(role) {
  try {
    const d = await api('/api/me', { method: 'PATCH', body: { cookRole: role } });
    if (d && d.user) state.me = d.user;
    paintRoleUi();
    toast('以后就让' + chefName() + '陪你做', 'ok', 'check');
    return true;
  } catch (e) {
    toast(e.message, 'err');
    return false;
  }
}

async function saveFrame(frame) {
  try {
    const d = await api('/api/me', { method: 'PATCH', body: { frame } });
    if (d && d.user) state.me = d.user;
    state.editFrame = frame;
    paintFrameUi();
    toast(frame ? '头像框已换上' : '头像框已去掉', 'ok', 'check');
  } catch (e) {
    state.editFrame = (state.me && state.me.frame) || '';
    paintFrameUi();
    toast(e.message, 'err');
  }
}

async function changePassword() {
  const oldPassword = ($('#pw-old') || {}).value || '';
  const newPassword = ($('#pw-new') || {}).value || '';
  const again = ($('#pw-new2') || {}).value || '';
  // 长度不再设门槛（2026-10-30 放宽），本地只拦「空的」和「两次不一致」
  if (!newPassword) { toast('新密码不能为空', 'err'); return; }
  if (newPassword !== again) {
    toast('两次输的新密码不一样，再对一遍', 'err');
    const c = $('#pw-new2');
    if (c) { c.focus(); c.select(); }
    return;
  }
  if (newPassword === oldPassword) { toast('新密码和原密码一样，换一个吧', 'err'); return; }
  try {
    await api('/api/me/password', { method: 'POST', body: { oldPassword, newPassword } });
    const o = $('#pw-old'), n = $('#pw-new'), c = $('#pw-new2');
    if (o) o.value = '';
    if (n) n.value = '';
    if (c) c.value = '';
    toast('密码已更新，其他设备需要重新登录', 'ok', 'check');
    render();
  } catch (e) { toast(e.message, 'err'); }
}

async function applyReviewer() {
  const el = $('#apply-reason');
  const reason = el ? el.value.trim() : '';
  try {
    await api('/api/me/apply-reviewer', { method: 'POST', body: { reason } });
    toast('申请已提交，等待管理员审批', 'ok', 'medal');
    go('#/edit');   // 回列表，状态变成「审核中」
  } catch (e) { toast(e.message, 'err'); }
}

async function doLogout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
  state.token = '';
  state.me = null;
  state.notes = [];
  state.data.unread = 0;
  state.data.unreadMsgs = 0;
  state.data.conversations = [];
  state.data.thread = null;
  state.msgDraft = '';
  /* 「最近几页」是上一个人看过的页面，换账号后不能接着用：
     一是没用（反馈不该顺手上报别人的浏览路径），二是那些 hash 对他可能是看不见的帖子。 */
  state.pageTrail = [];
  state.fbPage = '';
  state.fbText = '';
  state.fbImages = [];
  state.fbUploading = 0;
  stopMsgPoll();
  localStorage.removeItem('fq_token');
  toast('已退出登录');
  go('#/');
}

/* 注册时实时比对两次密码，边输边给反馈（不用等到点提交才知道不一致） */
function checkPwMatch(form) {
  const hint = $('#pw-match');
  if (!hint || !form) return;
  const pwEl = form.querySelector('input[name=password]');
  const cfEl = form.querySelector('input[name=confirm]');
  if (!pwEl || !cfEl) return;
  const b = cfEl.value;
  if (!b) {                                   // 还没开始输确认密码，不打扰
    hint.textContent = '';
    hint.className = 'field-hint';
    cfEl.classList.remove('ok', 'bad');
    return;
  }
  const ok = pwEl.value === b;
  hint.innerHTML = ok ? icon('check') + ' 两次输入一致' : icon('cross') + ' 两次输入的密码不一样';
  hint.className = 'field-hint ' + (ok ? 'ok' : 'bad');
  cfEl.classList.toggle('ok', ok);
  cfEl.classList.toggle('bad', !ok);
}

async function onAuthSubmit(form) {
  const isLogin = state.authTab === 'login';
  const fd = new FormData(form);
  const username = String(fd.get('username') || '').trim();
  const password = String(fd.get('password') || '');
  const nickname = String(fd.get('nickname') || '').trim();
  const confirmPw = String(fd.get('confirm') || '');
  const captchaCode = String(fd.get('captcha') || '').trim();
  const honeypot = String(fd.get('hp') || '').trim();
  const errBox = $('#auth-err');
  errBox.innerHTML = '';

  // 登录和注册都必须先过图形验证码：先本地拦一道，省得白跑一次接口还把图作废
  if (!captchaCode) {
    errBox.innerHTML = '<div class="form-err">请照着图片填一下验证码</div>';
    const el = form.querySelector('input[name=captcha]');
    if (el) el.focus();
    return;
  }

  // 注册必须两次输入一致：先本地拦一道，给出明确原因，别让用户白提交一次
  if (!isLogin) {
    const fail = !username ? '请填写用户ID'
      : !password ? '请填写密码'
      : !confirmPw ? '请再输入一次密码进行确认'
      : confirmPw !== password ? '两次输入的密码不一致，请重新输入'
      : '';
    if (fail) {
      errBox.innerHTML = '<div class="form-err">' + esc(fail) + '</div>';
      checkPwMatch(form);
      const focusEl = form.querySelector('input[name=confirm]');
      if (confirmPw !== password && focusEl) focusEl.focus();
      return;
    }
  }

  try {
    const d = isLogin
      ? await api('/api/auth/login', { method: 'POST', body: { username, password, captchaId: state.captcha.id, captchaCode } })
      : await api('/api/auth/register', { method: 'POST', body: { username, nickname, password, captchaId: state.captcha.id, captchaCode, hp: honeypot } });
    state.me = d.user;
    state.captcha = { id: '', img: '' };   // 下次进登录页重新拉图
    localStorage.removeItem('fq_token');
    toast((isLogin ? '欢迎回来，' : '欢迎加入饭圈，') + d.user.nickname, 'ok', 'check');
    state.loading = true;
    render();
    await loadNotes();
    await loadUnreadMsgs();
    /* 是被拦下来才来登录的，就回原来想去的那一页（分享出去的帖子链接、
       收藏的私信都还能接上）；直接进站的就回首页。
       next 只认站内 hash，而且不能指回登录页，免得登完又弹回来。 */
    const next = (state.route.q && state.route.q.get('next')) || '';
    go(/^#\/(?!login\b)/.test(next) ? next : '#/');
  } catch (e) {
    errBox.innerHTML = '<div class="form-err">' + esc(e.message) + '</div>';
    /* 验证码是一次性的：不管这次是「码错」「密码错」还是「ID 重名」，那张图都已经作废了，
       必须换一张，否则用户再点一次只会一直失败、还以为是密码记错了。 */
    const el = form.querySelector('input[name=captcha]');
    if (el) { el.value = ''; el.focus(); }
    loadCaptcha(true);
  }
}

function openLightbox(src, postId) {
  const el = document.createElement('div');
  el.className = 'lightbox';
  el.innerHTML = '<img src="' + esc(src) + '">';
  el.addEventListener('click', () => el.remove());
  // 手机上图片几乎占满卡片，点图片很自然会被当成「看这条帖子」。
  // 大图页给个出口，别让人只能关掉再看一遍列表。
  if (postId && state.route.name !== 'post') {
    const b = document.createElement('button');
    b.className = 'lb-open';
    b.type = 'button';
    b.innerHTML = '看这条帖子的做法' + icon('back');
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      el.remove();
      go('#/post/' + postId);
    });
    el.appendChild(b);
  }
  document.body.appendChild(el);
}

/* -------- @提及自动补全 -------- */

let suggestEl = null;
function hideSuggest() { if (suggestEl) { suggestEl.remove(); suggestEl = null; } }

async function maybeSuggest(ta) {
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, pos);
  const m = /@([a-zA-Z0-9_]{0,20})$/.exec(before);
  if (!m) { hideSuggest(); return; }
  let list = [];
  try {
    const d = await api('/api/users/suggest?q=' + encodeURIComponent(m[1]));
    list = d.users || [];
  } catch (e) { list = []; }
  if (ta.selectionStart !== pos || !/@([a-zA-Z0-9_]{0,20})$/.test(ta.value.slice(0, ta.selectionStart))) return;
  if (!list.length) { hideSuggest(); return; }
  const rect = ta.getBoundingClientRect();
  if (!suggestEl) { suggestEl = document.createElement('div'); suggestEl.className = 'suggest-box'; document.body.appendChild(suggestEl); }
  suggestEl.style.left = (rect.left + 12) + 'px';
  suggestEl.style.top = (rect.bottom + 6) + 'px';
  suggestEl.innerHTML = list.map((u) =>
    '<div class="sg-item" data-name="' + esc(u.username) + '">' + avatarHtml(u, 26) +
    '<span>' + esc(u.nickname) + '</span><em>@' + esc(u.username) + '</em></div>').join('');
  suggestEl.querySelectorAll('.sg-item').forEach((el) => {
    el.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      const name = el.getAttribute('data-name');
      const p = ta.selectionStart;
      const b = ta.value.slice(0, p).replace(/@([a-zA-Z0-9_]{0,20})$/, '@' + name + ' ');
      ta.value = b + ta.value.slice(p);
      state.draft = ta.value;
      hideSuggest();
      ta.focus();
    });
  });
}

/* ---------------------- 事件绑定 ---------------------- */

/* 帖子卡片的「点开看详情」抽成一个函数：
   除了拿 e.target 的祖先，还允许用坐标再兜一次底。
   真机上偶尔会出现 click 的 target 落在卡片外（滚动惯性、悬停位移、
   WebView 的点击补偿），有坐标兜底就不会白点一下。 */
let lastPostOpen = { id: '', at: 0 };

function postIdAt(target, x, y) {
  let card = target && target.closest ? target.closest('.post') : null;
  if (!card && typeof x === 'number' && typeof y === 'number') {
    const el = document.elementFromPoint(x, y);
    card = el && el.closest ? el.closest('.post') : null;
  }
  return card ? card.getAttribute('data-post') : '';
}

// 这些位置上的点击归各自的功能（按钮 / 链接 / 输入 / 评论 / 举报），不该跳详情
const POST_SKIP = 'a, button, input, textarea, select, label, [data-action], [data-zoom], .msg-share';

function tryOpenPost(target, x, y) {
  if (!target || !target.closest) return false;
  if (state.route.name === 'post') return false;
  if (target.closest(POST_SKIP)) return false;
  const pid = postIdAt(target, x, y);
  if (!pid) return false;
  lastPostOpen = { id: pid, at: Date.now() };
  go('#/post/' + pid);
  return true;
}

/* 触摸兜底：手机上有几种情况 click 压根不派发 ——
   滚动惯性刚停就点、手指抬起的瞬间页面还在回弹、
   或者点击目标在 touchend 时被浏览器判成了「滚动」。
   这里对「几乎没动、按得不久」的轻点补一次开详情，
   但会等 320ms 看 click 是否已经处理过，避免点按钮时被卡片抢走。 */
let tapStart = null;

document.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse') { tapStart = null; return; }
  tapStart = { x: e.clientX, y: e.clientY, t: Date.now(), sy: window.scrollY, target: e.target };
}, true);

document.addEventListener('pointerup', (e) => {
  const st = tapStart;
  tapStart = null;
  if (!st || e.pointerType === 'mouse') return;
  if (state.modal || state.cook.open) return;
  if (state.route.name === 'post') return;
  if (Math.abs(e.clientX - st.x) > 10 || Math.abs(e.clientY - st.y) > 10) return;  // 划了一下
  if (Date.now() - st.t > 700) return;                                            // 长按
  if (Math.abs(window.scrollY - st.sy) > 2) return;                               // 页面滚了
  if (!st.target || !st.target.closest || st.target.closest(POST_SKIP)) return;
  const pid = postIdAt(st.target, st.x, st.y);
  if (!pid) return;
  setTimeout(() => {
    // click 正常派发的话这里已经进详情了（或者是页面自己换了路由）
    if (location.hash === '#/post/' + pid) return;
    if (lastPostOpen.id === pid && Date.now() - lastPostOpen.at < 1200) return;
    if (state.route.name === 'post' || state.modal) return;
    lastPostOpen = { id: pid, at: Date.now() };
    go('#/post/' + pid);
  }, 320);
}, true);

document.addEventListener('click', (e) => {
  const zoomEl = e.target.closest('[data-zoom]');
  if (zoomEl) {
    const zc = zoomEl.closest('.post');
    openLightbox(zoomEl.getAttribute('data-zoom'), zc ? zc.getAttribute('data-post') : '');
    return;
  }

  // 点击空白关闭通知面板
  if (!e.target.closest('#note-panel') && !e.target.closest('[data-action="note-toggle"]')) {
    if (state.noteOpen) { state.noteOpen = false; closeNotePanel(); }
  }
  if (!e.target.closest('.suggest-box')) hideSuggest();

  // 点弹窗「遮罩空白处」才关闭；点弹窗内部（输入框、选项、正文）一律不关
  if (state.modal && e.target.classList && e.target.classList.contains('modal-mask')) {
    state.modal = null; render(); return;
  }

  const el = e.target.closest('[data-action]');
  if (!el) {
    // 点帖子（正文、图片外的空白、头像都算）进详情页；按钮/链接/评论区不跳
    tryOpenPost(e.target, e.clientX, e.clientY);
    return;
  }
  const action = el.getAttribute('data-action');
  const id = el.getAttribute('data-id');

  switch (action) {
    case 'logout': doLogout(); break;
    case 'publish': doPublish(); break;
    case 'ai-open': aiOpen(); break;
    case 'ai-generate': doAiGenerate(false); break;
    case 'ai-again': doAiGenerate(true); break;
    case 'ai-use': aiUse(); break;
    case 'ai-cmp': state.ai.cmp = !state.ai.cmp; paintAi(); break;
    case 'ai-close': {
      state.ai.open = false;
      state.ai.err = '';
      paintAi();
      break;
    }
    case 'cook-open': openCook(id); break;
    case 'cook-close': closeCook(); break;
    case 'cook-next': cookNext(); break;
    case 'cook-prev': cookGo(state.cook.i - 1); break;
    case 'cook-timer': cookTimerTap(Number(el.getAttribute('data-sec')) || 0); break;
    case 'cook-speak': cookSpeak(); break;
    case 'cook-chef': cookChefToggle(); break;
    case 'cook-chef-skip': cookChefSkip(); break;
    case 'cook-ask-open': {
      state.cook.askOpen = true;
      state.cook.askErr = '';
      paintCook();
      const q = $('#ck-q');
      if (q) q.focus();
      break;
    }
    case 'cook-ask': cookAsk(''); break;
    case 'cook-quick': cookAsk(el.getAttribute('data-q')); break;
    case 'cook-look-open': {
      state.cook.lookOpen = true;
      state.cook.lookErr = '';
      state.cook.lookAnswer = '';
      state.cook.lookSee = '';
      paintCook();
      cookScrollTo('.cook-look');
      break;
    }
    case 'cook-look-pick': cookLookPick(); break;
    case 'cook-look-clear': {
      state.cook.photo = '';
      state.cook.lookAnswer = '';
      state.cook.lookSee = '';
      state.cook.lookErr = '';
      paintCook();
      break;
    }
    case 'cook-look-go': cookLookGo(); break;
    case 'cook-newpost': {
      closeCook();
      if (!state.me) { go('#/login'); return; }
      openComposer();
      break;
    }
    case 'new-post': {
      if (!state.me) { go('#/login'); return; }
      openComposer();
      break;
    }
    case 'like': toggleLike(id, el); break;
    case 'fav': toggleFav(id, el); break;
    case 'feature': toggleFeature(id, el); break;
    case 'share': openShare(id); break;
    case 'share-to': shareTo(el.getAttribute('data-pid'), id); break;
    case 'comment-toggle': openComments(id); break;
    case 'cmt-sort': {
      const s2 = el.getAttribute('data-sort');
      if (s2 === state.cmtSort) break;
      state.cmtSort = s2;
      paintComments();
      break;
    }
    case 'cmt-send': submitComment(state.data.post ? state.data.post.id : id, el.getAttribute('data-cid')); break;
    case 'cmt-like': toggleCommentLike(el.getAttribute('data-pid'), el.getAttribute('data-cid')); break;
    case 'cmt-reply': {
      state.replyTo = { pid: Number(el.getAttribute('data-pid')), cid: Number(el.getAttribute('data-cid')) };
      paintComments();
      const ri = document.getElementById('cmt-reply-input');
      if (ri) ri.focus();
      break;
    }
    case 'cmt-reply-cancel': {
      state.replyTo = null;
      paintComments();
      break;
    }
    case 'cmt-more': {
      state.cmtOpen[el.getAttribute('data-cid')] = true;
      paintComments();
      break;
    }
    case 'cmt-del': deleteComment(el.getAttribute('data-pid'), el.getAttribute('data-cid')); break;
    case 'delete': doDelete(id); break;
    case 'report': state.modal = { type: 'report', postId: Number(id) }; render(); break;
    case 'report-submit': submitReport(id); break;
    /* ---- 问题反馈 ---- */
    case 'fb-type': {
      const t = el.getAttribute('data-t');
      state.fbType = t;
      // 只换选中态，不整页重绘 —— 重绘会把用户已经写好的正文清掉
      Array.prototype.forEach.call(document.querySelectorAll('.fb-type'), (b) => {
        b.classList.toggle('on', b === el);
      });
      break;
    }
    case 'fb-send': submitFeedback(); break;
    /* 改选「问题出在哪一页」：只动选中态，不整页重绘 —— 重绘会把已经写好的正文清掉 */
    case 'fb-page': {
      state.fbPage = el.getAttribute('data-h');
      Array.prototype.forEach.call(document.querySelectorAll('.fb-pg'), (b) => {
        b.classList.toggle('on', b === el);
      });
      const line = document.querySelector('.fb-page-hash');
      const pg = fbPagePick();
      if (line) {
        line.style.display = pg ? '' : 'none';
        line.textContent = pg ? pg.label + ' ' + pg.hash : '';
      }
      break;
    }
    /* 删掉一张截图：整页 render 也行 —— 正文在 state.fbText 里，回来还是那些字 */
    case 'fb-img-del': {
      const i = Number(el.getAttribute('data-i'));
      if (state.fbImages && i >= 0) {
        state.fbImages.splice(i, 1);
        render();
      }
      break;
    }
    case 'fb-done': handleFeedback(id, 'done', el); break;
    case 'fb-reopen': handleFeedback(id, 'open', el); break;
    /* ---- 可见范围 ---- */
    case 'vis-open': openVis(Number(id)); break;
    case 'vis-set': {
      const v = el.getAttribute('data-v');
      state.vis.v = v;
      state.vis.q = '';
      state.vis.res = null;
      paintVis();
      break;
    }
    case 'vis-add': {
      const uid = Number(id);
      if (!uid || state.vis.users.some((x) => x.id === uid)) break;
      state.vis.users.push({ id: uid, nickname: el.getAttribute('data-n') || '' });
      state.vis.q = '';
      state.vis.res = null;
      paintVis();
      break;
    }
    case 'vis-del': {
      const uid = Number(id);
      state.vis.users = state.vis.users.filter((x) => x.id !== uid);
      paintVis();
      break;
    }
    case 'vis-save': saveVis(); break;
    /* ---- 称号（管理员） ---- */
    case 'title-open': openTitle(Number(id), el.getAttribute('data-n') || ''); break;
    case 'title-send': sendTitle(); break;
    case 'title-del': delTitle(Number(id)); break;
    case 'modal-close': {
      // 从发帖框点进「可见范围」的，取消要退回发帖框，不能把整张草稿关掉
      const was = state.modal && state.modal.type;
      const back = was === 'vis' && state.vis && !state.vis.postId;
      state.modal = back ? { type: 'compose' } : null;
      state.ai.open = false;
      render();
      break;
    }
    case 'approve': doReview(id, 'approve'); break;
    case 'reject-reason': {
      // 点预设理由 = 把理由填进输入框，人还能接着补一句；不上抛、不提交
      const reasonFor = el.getAttribute('data-id');
      const reasonTxt = el.getAttribute('data-r') || '';
      const reasonInput = $('[data-reason-for="' + reasonFor + '"]');
      if (reasonInput) reasonInput.value = reasonTxt;
      const chipBox = el.parentNode;
      if (chipBox) {
        Array.prototype.forEach.call(chipBox.querySelectorAll('.rv-chip'), function (c) {
          c.classList.toggle('on', c === el);
        });
      }
      break;
    }
    case 'reject': doReview(id, 'reject'); break;
    case 'rep-dismiss': handleReport(id, 'dismiss'); break;
    case 'rep-remove': handleReport(id, 'remove'); break;
    case 'rep-ban': handleReport(id, 'ban'); break;
    case 'app-approve': handleApp(id, 'approve'); break;
    case 'app-reject': handleApp(id, 'reject'); break;
    case 'user-ban': adminUser(id, 'ban'); break;
    case 'user-unban': adminUser(id, 'unban'); break;
    case 'user-promote': adminUser(id, 'promote'); break;
    case 'user-demote': adminUser(id, 'demote'); break;
    case 'user-admin': adminUser(id, 'admin'); break;
    case 'user-unadmin': adminUser(id, 'unadmin'); break;
    case 'user-delete': adminUser(id, 'delete'); break;
    case 'follow': toggleFollow(id, el); break;
    case 'toggle-private': {
      const on = !!el.checked;
      el.disabled = true;
      api('/api/me', { method: 'PATCH', body: { private: on } })
        .then((d) => {
          state.me = d.user;
          state.data.followReqCount = d.followRequests || 0;
          // 只换这一块卡片：整页重绘会把用户刚填的昵称、简介冲掉
          const card = $('#pv-card');
          if (card) card.outerHTML = privacyCardHtml();
          toast(on
            ? '已设为私密账号，之后关注你都要先申请'
            : '已切回公开，所有人都能看到你的饭帖', 'ok', on ? 'lock' : 'check');
        })
        .catch((e) => { el.checked = !on; toast(e.message, 'err'); });
      break;
    }
    case 'fr-approve':
    case 'fr-reject': {
      const act = el.getAttribute('data-action') === 'fr-approve' ? 'approve' : 'reject';
      el.disabled = true;
      api('/api/me/follow-requests/' + id + '/' + act, { method: 'POST' })
        .then(() => loadFollowReqs())
        .then(() => {
          render();
          toast(act === 'approve' ? '已同意，对方现在能看到你的饭帖' : '已拒绝',
            act === 'approve' ? 'ok' : '');
        })
        .catch((e) => { el.disabled = false; toast(e.message, 'err'); });
      break;
    }
    case 'cover-pick': {
      const inp = $('#cover-input');
      if (inp) inp.click();
      break;
    }
    case 'cover-reset': resetCover(); break;
    case 'profile-tab': {
      const t = el.getAttribute('data-tab');
      const next = t === 'photos' ? 'photos' : (t === 'favs' ? 'favs' : 'posts');
      if (state.profileTab === next) break;
      state.profileTab = next;
      // 地址栏跟着走但不触发路由重载：刷新还停在这个页签，从详情返回也能回到原页签
      if (state.route.name === 'mine') {
        try {
          history.replaceState(null, '',
            next === 'posts' ? '#/mine' : '#/mine?tab=' + next);
        } catch (e) { /* 个别环境不让改，忽略即可，功能不受影响 */ }
      }
      render();
      break;
    }
    case 'relations': openRelations(el.getAttribute('data-tab'), id); break;
    case 'pending-posts': openPending(); break;
    case 'msg-open': {
      if (!state.me) { go('#/login'); return; }
      go(id ? '#/messages/' + id : '#/messages');
      break;
    }
    case 'msg-send': sendMessage(id); break;
    case 'msg-menu': {
      const mid = Number(id);
      state.msgMenu = state.msgMenu === mid ? 0 : mid;
      paintThread();
      break;
    }
    case 'msg-recall': recallMessage(Number(id)); break;
    case 'msg-delete': deleteMessage(Number(id)); break;
    case 'msg-quote': startQuote(Number(id)); break;
    case 'msg-quote-cancel': state.msgQuote = null; render(); break;
    case 'msg-quote-jump': quoteJump(Number(id)); break;
    case 'group-new': openGroupModal(); break;
    case 'group-toggle': {
      const uid = Number(id);
      const i = state.groupPick.indexOf(uid);
      if (i >= 0) state.groupPick.splice(i, 1); else state.groupPick.push(uid);
      // 记录输入框里的群名，重绘不丢
      const el = $('#group-name'); if (el) state.groupName = el.value;
      render();
      const back = $('#group-name'); if (back) back.focus();
      break;
    }
    case 'group-create': createGroup(); break;
    case 'group-info': {
      const g = (state.data.thread && state.data.thread.group) || null;
      if (g) { state.modal = { type: 'group-info', group: g }; render(); }
      break;
    }
    case 'group-leave': leaveGroup(id); break;
    case 'rel-tab': {
      if (state.modal && state.modal.type === 'relations') {
        state.modal.tab = el.getAttribute('data-tab');
        render();
      }
      break;
    }
    case 'save-profile': saveProfile(); break;
    case 'theme-toggle': toggleTheme(); break;
    case 'change-password': changePassword(); break;
    case 'apply-reviewer': applyReviewer(); break;
    case 'pick-avatar': {
      state.editAvatar = el.getAttribute('data-av');
      paintAvatarUi();     // 局部刷新：整页 render 会把用户填了一半的昵称/简介清掉
      saveAvatar(state.editAvatar);
      break;
    }
    case 'pick-role': {
      const id = el.getAttribute('data-role');
      if (id === 'custom') {
        /* 先展开表单，不落库：没名字存不进去，落库会被后端 400 挡回来，
           用户看到的就是「点了没反应还弹个错」。 */
        document.querySelectorAll('.role-opt').forEach(function (b) {
          b.classList.toggle('on', b.getAttribute('data-role') === 'custom');
        });
        const box = document.getElementById('role-custom');
        if (box) box.hidden = false;
        const inp = document.getElementById('role-name');
        if (inp) { inp.focus(); inp.select(); }
        break;
      }
      if (id === chefRole().id) break;
      saveCookRole({ id: id });
      break;
    }
    case 'save-role-custom': {
      const nameEl = document.getElementById('role-name');
      const styleEl = document.getElementById('role-style');
      const name = nameEl ? nameEl.value.trim() : '';
      if (!name) { toast('先给这个角色起个名字', 'err'); if (nameEl) nameEl.focus(); break; }
      saveCookRole({ id: 'custom', name: name, style: styleEl ? styleEl.value.trim() : '' });
      break;
    }
    case 'pick-frame': {
      const f = el.getAttribute('data-frame') || '';
      if (f === (state.editFrame || '')) break;
      state.editFrame = f;
      paintFrameUi();      // 只重画选择态和「当前：xx」：整页 render 会多闪一次
      saveFrame(f);
      break;
    }
    case 'back-page': {
      backPage(el.getAttribute('data-fallback') || '#/');
      break;
    }
    case 'review-mode': {
      state.reviewMode = el.getAttribute('data-tab');
      state.loading = true; render();
      loadReview().then(() => { state.loading = false; render(); })
        .catch((err) => { state.loading = false; render(); toast(err.message, 'err'); });
      break;
    }
    case 'fb-tab': {
      if (state.fbTab === el.getAttribute('data-tab')) break;
      state.fbTab = el.getAttribute('data-tab');
      state.loading = true; render();
      loadReview().then(() => { state.loading = false; render(); })
        .catch((err) => { state.loading = false; render(); toast(err.message, 'err'); });
      break;
    }
    case 'review-tab': {
      state.reviewTab = el.getAttribute('data-tab');
      state.loading = true; render();
      loadReview().then(() => { state.loading = false; render(); })
        .catch((err) => { state.loading = false; render(); toast(err.message, 'err'); });
      break;
    }
    case 'home-tab': {
      const tab = el.getAttribute('data-tab');
      state.homeTab = tab;
      // 让 URL 与当前 Tab 保持一致：分享链接、刷新后回到同一个流
      const feedLike = !['hot', 'mine', 'user', 'post', 'search', 'review', 'edit', 'login'].includes(state.route.name);
      if (feedLike) {
        history.replaceState(null, '', tab === 'following' ? '#/?tab=following' : '#/');
        state.route = parseHash();
      }
      state.loading = true; render();
      loadList(false).then(() => { state.loading = false; render(); })
        .catch((err) => { state.loading = false; render(); toast(err.message, 'err'); });
      break;
    }
    case 'search-submit': {
      // 点放大镜 = 提交搜索。在搜索页当场刷结果，在别的页面才跳过去
      const box = $('#search-input');
      const val = (box ? box.value : '').trim();
      if (!val) { if (box) box.focus(); break; }
      clearTimeout(window.__st);
      if (state.route.name === 'search') {
        runSearch(val);
        if (box) box.focus();
      } else {
        go('#/search?q=' + encodeURIComponent(val));
      }
      break;
    }
    case 'history-more': {
      if (state.data.historyLoading) return;
      state.data.historyLoading = true;
      loadHistory(true).then(() => { state.data.historyLoading = false; render(); })
        .catch((err) => { state.data.historyLoading = false; toast(err.message, 'err'); });
      break;
    }
    case 'history-clear': {
      if (!confirm('清空观帖记录？只影响你自己的这份列表，作品本身不受影响。')) return;
      api('/api/me/history', { method: 'DELETE' })
        .then(() => {
          state.data.history = [];
          state.data.historyTotal = 0;
          state.data.historyMore = false;
          render();
          toast('观帖记录已清空', 'ok', 'trash');
        })
        .catch((err) => toast(err.message, 'err'));
      break;
    }
    case 'act-tab': {
      const t = id === 'open' ? 'open' : 'all';
      if (state.actTab === t) break;
      state.actTab = t;
      loadActivities().then(() => render()).catch((err) => toast(err.message, 'err'));
      break;
    }
    case 'act-open': go('#/activity/' + Number(id)); break;
    case 'act-new': openActForm(null); break;
    case 'act-edit': openActForm(state.data.activity || null); break;
    case 'act-save': saveActivity(); break;
    case 'act-join': setActJoin(Number(id), true); break;
    case 'act-quit': setActJoin(Number(id), false); break;
    case 'act-stop': stopActivity(Number(id)); break;
    case 'act-del': delActivity(Number(id)); break;
    case 'act-cover-clear': {
      if (state.actDraft) { state.actDraft.cover = ''; render(); }
      break;
    }

    case 'creator-sort': {
      if (state.creatorSort === id) return;
      state.creatorSort = id;
      loadCreator().then(() => render()).catch((err) => toast(err.message, 'err'));
      break;
    }
    // 趋势图换天数 / 换指标：纯本地切换，不重新请求（30 天数据接口已经一次性给全）
    case 'creator-range': {
      const r = Number(id) === 30 ? 30 : 7;
      if (state.creatorRange === r) return;
      state.creatorRange = r;
      paintCreatorTrend();
      break;
    }
    case 'creator-metric': {
      if (state.creatorMetric === id) return;
      state.creatorMetric = id;
      paintCreatorTrend();
      break;
    }
    case 'load-more': {
      if (state.list.loadingMore) return;
      state.list.loadingMore = true;
      render();
      loadList(true).then(() => { state.list.loadingMore = false; render(); })
        .catch((err) => { state.list.loadingMore = false; render(); toast(err.message, 'err'); });
      break;
    }
    case 'note-toggle': {
      state.noteOpen = !state.noteOpen;
      if (state.noteOpen) {
        // 先展开（用现有数据，通常早就在内存里了），数据回来只换内层 ——
        // 原来这里整页 render()，会把顶栏、列表、图片全部重画一遍，用户看到的就是「闪一下」
        openNotePanel();
        loadNotes().then(() => { paintNotes(); updateBell(); }).catch(() => {});
      } else {
        closeNotePanel();
      }
      break;
    }
    case 'note-read-all': {
      api('/api/notifications/read', { method: 'POST', body: {} })
        .then(() => loadNotes())
        .then(() => { paintNotes(); updateBell(); })
        .catch(() => {});
      break;
    }
    case 'note-open': {
      // 直接收起面板即可（不要整页重渲染，否则会打断这条 <a> 的跳转）
      state.noteOpen = false;
      const panel = $('#note-panel');
      if (panel) panel.classList.remove('open');
      api('/api/notifications/read', { method: 'POST', body: { id: Number(id) } })
        .then(() => loadNotes()).then(() => { updateBell(); })
        .catch(() => {});
      break;
    }
    case 'auth-tab': {
      state.authTab = el.getAttribute('data-tab');
      render();
      break;
    }
    case 'reload-captcha': {
      const img = $('#cap-img');
      if (img) img.classList.add('cap-loading');
      const input = $('#cap-code');
      if (input) input.value = '';
      loadCaptcha(false).then(() => {
        const i2 = $('#cap-img');
        if (i2) i2.classList.remove('cap-loading');
        const c2 = $('#cap-code');
        if (c2) c2.focus();
      });
      break;
    }
    case 'rm-image': {
      state.draftImages.splice(Number(el.getAttribute('data-idx')), 1);
      state.uploadFailed = 0;   // 手动删图后，那条「N 张没能上传」的提示就过时了
      render();
      break;
    }
    default: break;
  }
});

document.addEventListener('change', (e) => {
  // 活动封面上传：传完重绘整个面板（缩略图 / 按钮文案 / 草稿都从 state 回来）
  if (e.target.id === 'af-cover-input') {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const box = $('#af-cover');
    if (box) box.classList.add('busy');
    uploadImage(f).then((url) => {
      if (state.actDraft) state.actDraft.cover = url;
      render();
    }).catch((err) => { toast(err.message, 'err'); });
    return;
  }
  if (e.target.id === 'file-input') { onFiles(e.target.files); e.target.value = ''; }
  // 问题反馈的截图：选完就传，传一张刷一次进度
  if (e.target.id === 'fb-file') { addFbImages(e.target.files); e.target.value = ''; return; }
  if (e.target.id === 'avatar-input') {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const row = e.target.closest('.av-picks');
    if (row) row.classList.add('busy');
    uploadImage(f).then((url) => { if (row) row.classList.remove('busy'); saveAvatar(url); })
      .catch((err) => { if (row) row.classList.remove('busy'); toast(err.message, 'err'); });
    e.target.value = '';
  }
  if (e.target.id === 'cover-input') {
    const f = e.target.files && e.target.files[0];
    if (f && /^image\//.test(f.type)) pickCover(f);
    else if (f) toast('选一张图片吧', 'err');
    e.target.value = '';
  }
  if (e.target.id === 'user-search') {
    state.keyword = e.target.value.trim();
    clearTimeout(window.__ust);
    window.__ust = setTimeout(() => { loadReview().then(render).catch(() => {}); }, 260);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'composer-text' || e.target.id === 'compose-text') {
    state.draft = e.target.value;
    // 清空了就说明这段不要了，「AI 辅助」的标记也跟着撤掉
    if (!e.target.value.trim()) state.aiUsed = false;
    const c = $('#composer-count');
    if (c) c.textContent = e.target.value.length + '/2000';
    maybeSuggest(e.target);
    return;
  }
  if (e.target.id === 'search-input') {
    const val = e.target.value;
    state.searchBox = val;          // 别处重绘时按这个回填，正在打的字不会丢
    clearTimeout(window.__st);
    // 拼音还挂在候选框里（输入框里是 hongshao 这种字母）时先不搜，
    // 等 compositionend 拿到真正的汉字再搜，免得按一串拼音去查
    if (e.isComposing || imeComposing) return;
    // 只在搜索页里「边打边搜」，而且只重画结果区：
    // 在别的页面打字不跳转，按回车（或点放大镜）才进搜索页。
    if (state.route.name === 'search') {
      window.__st = setTimeout(() => runSearch(val), 320);
    }
    return;
  }
  // 问题反馈正文：记住草稿，改选「问题出在哪一页」时重绘不丢字
  if (e.target.id === 'fb-text') {
    state.fbText = e.target.value;
    return;
  }
  // 私信输入框：记住草稿，整页重渲染时不丢字
  if (e.target.id === 'msg-input') {
    state.msgDraft = e.target.value;
    return;
  }
  // 建群弹窗的群名：记住草稿，勾选成员重绘时别把名字清掉
  if (e.target.id === 'group-name') {
    state.groupName = e.target.value;
    return;
  }
  // 转发面板的搜索框：去 /api/users/suggest 找人，只重画面板主体（不整页重绘，输入焦点不丢）
  if (e.target.id === 'share-search') {
    const val = e.target.value.trim();
    if (state.modal && state.modal.type === 'share') {
      state.modal.q = val;
      state.modal.users = null;
      clearTimeout(window.__sht);
      if (!val) { paintShareBody(); return; }
      window.__sht = setTimeout(async () => {
        try {
          const d = await api('/api/users/suggest?q=' + encodeURIComponent(val));
          if (state.modal && state.modal.type === 'share' && (state.modal.q || '') === val) {
            state.modal.users = d.users || [];
            paintShareBody();
          }
        } catch (err) { /* ignore */ }
      }, 260);
    }
    return;
  }
  // 可见范围里搜人：复用 @ 补全那套接口，只重画结果区（输入框不重绘，焦点不丢）
  if (e.target.id === 'vis-search') {
    const val = e.target.value.trim();
    if (!state.vis) return;
    state.vis.q = val;
    state.vis.res = null;
    clearTimeout(window.__vst);
    if (!val) { paintVisPeople(); return; }
    window.__vst = setTimeout(async () => {
      try {
        const d = await api('/api/users/suggest?q=' + encodeURIComponent(val));
        if (state.modal && state.modal.type === 'vis' && (state.vis.q || '') === val) {
          state.vis.res = (d.users || []).filter((u) => !state.me || u.id !== state.me.id);
          paintVisPeople();
        }
      } catch (err) { /* 搜不到就算了，别打断选人 */ }
    }, 260);
    return;
  }
  // 活动表单：只记草稿、不整页重绘 —— 日期框一边调一边重绘会丢焦点，
  // 而且用户填了一半的说明会被清掉
  if (state.actDraft && e.target.id && e.target.id.indexOf('af-') === 0) {
    const map = {
      'af-title': 'title', 'af-start': 'start', 'af-end': 'end',
      'af-signup': 'signup', 'af-place': 'place', 'af-cap': 'capacity', 'af-body': 'body'
    };
    const k = map[e.target.id];
    if (k) state.actDraft[k] = e.target.value;
    return;
  }

  // 登录/注册表单：实时比对「密码 / 确认密码」
  if (e.target.closest('#auth-form')) checkPwMatch(e.target.form);
});

/* 输入法正在拼字时，回车/空格是「选字」，不是「提交」。
   Chrome 选字那一下也会派发 keydown（isComposing=true），原来的回车直接搜
   就会在拼音还没变成汉字时跳走。有些输入法的 Enter 在 compositionend 之后
   才补发，所以结束后再留 100ms 缓冲。 */
let imeComposing = false;
let imeEndAt = 0;
document.addEventListener('compositionstart', () => { imeComposing = true; }, true);
document.addEventListener('compositionend', (e) => {
  imeComposing = false;
  imeEndAt = Date.now();
  if (e.target.id === 'search-input') {
    state.searchBox = e.target.value;
    if (state.route.name === 'search') {
      clearTimeout(window.__st);
      runSearch(e.target.value);      // 汉字落定，这才真正开始搜
    }
  }
}, true);
function imeBusy(e) {
  if (e.isComposing || e.keyCode === 229 || imeComposing) return true;
  return Date.now() - imeEndAt < 100;
}

document.addEventListener('keydown', (e) => {
  if (imeBusy(e)) return;             // 正在选字：按键交给输入法
  if (e.key === 'Escape') {
    // 做饭模式在最上层：先关它，别顺手把背后的页面弹窗也关了
    if (state.cook.open) { closeCook(); return; }
    if (state.replyTo) { state.replyTo = null; paintComments(); return; }
    hideSuggest();
    if (state.modal) { state.modal = null; render(); }
    if (state.noteOpen) { state.noteOpen = false; render(); }
    return;
  }
  // 做饭模式：左右方向键翻步；急诊输入框里 Enter 直接问
  if (state.cook.open && !state.cook.loading && !state.cook.done) {
    if (e.key === 'ArrowRight') { cookNext(); return; }
    if (e.key === 'ArrowLeft') { cookGo(state.cook.i - 1); return; }
    if (e.key === 'Enter' && e.target.id === 'ck-q') {
      e.preventDefault();
      cookAsk('');
      return;
    }
  }
  if (e.key === 'Enter' && !e.shiftKey && (e.target.id === 'cmt-input' || e.target.id === 'cmt-reply-input')) {
    e.preventDefault();
    submitComment(state.data.post ? state.data.post.id : 0, e.target.getAttribute('data-cid'));
    return;
  }
  // 私信 / 群聊：Enter 发送，Shift+Enter 换行
  if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'msg-input') {
    e.preventDefault();
    sendMessage(threadRouteId());
    return;
  }
  // 建群弹窗：群名输入框里 Enter 直接建群
  if (e.key === 'Enter' && e.target.id === 'group-name') {
    e.preventDefault();
    state.groupName = e.target.value;
    createGroup();
    return;
  }
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.target.id === 'composer-text' || e.target.id === 'compose-text')) {
    e.preventDefault();
    doPublish();
  }
  if (e.key === 'Enter' && e.target.id === 'search-input') {
    e.preventDefault();
    const val = e.target.value.trim();
    clearTimeout(window.__st);
    if (!val) return;
    // 已经在搜索页就当场刷结果（不重建输入框）；在别的页面才跳过去
    if (state.route.name === 'search') runSearch(val);
    else go('#/search?q=' + encodeURIComponent(val));
    return;
  }
});

document.addEventListener('submit', (e) => {
  if (e.target.id === 'auth-form') { e.preventDefault(); onAuthSubmit(e.target); }
});

// 滚轮落在转发面板的空白处（标题 / 搜索框 / 底部按钮）时，也把滚动转给名单，
// 免得「看着在面板上滚，却什么都没动」。名单区域内则交给浏览器原生滚动。
document.addEventListener('wheel', (e) => {
  if (!state.modal || state.modal.type !== 'share') return;
  const panel = document.querySelector('.modal-share');
  const box = document.querySelector('#share-body');
  if (!panel || !box) return;
  if (!panel.contains(e.target)) return;   // 面板外：页面已锁，什么都不用做
  if (box.contains(e.target)) return;      // 名单自己会滚，不抢
  if (box.scrollHeight <= box.clientHeight) return; // 没有可滚内容就算了
  const before = box.scrollTop;
  box.scrollTop = before + e.deltaY;
  if (box.scrollTop !== before) e.preventDefault();
}, { passive: false });

window.addEventListener('hashchange', router);

window.addEventListener('resize', hideSuggest);
window.addEventListener('scroll', hideSuggest, true);

/* 手机可视区高度跟随：软键盘弹起、地址栏 / 工具栏伸缩时，布局视口不变，只有
   visualViewport 知道「现在真正看得见多高」。私信页高度靠它算，否则输入框会被
   键盘或底部工具栏切掉一半。写成一个 CSS 变量，样式里直接 calc 用。 */
function syncViewportVar() {
  const vv = window.visualViewport;
  const h = Math.round((vv && vv.height) || window.innerHeight || 0);
  if (h > 0 && h !== _lastVh) {
    _lastVh = h;
    document.documentElement.style.setProperty('--fq-vh', h + 'px');
  }
}
let _lastVh = 0;

/* 私信页高度 = 看得见的高度 − 聊天框上方的真实留白。
   那个留白（顶栏 + 横向导航 + 页面 padding）以前是写死一个 190 去减的，
   机型字号、浏览器工具栏、App WebView 只要有一个不一样，算出来就偏高，
   整个聊天框顶到屏幕外 —— 表现就是「点开一个人，底部输入框只剩一半」。
   这里直接量 .msg-page 的顶边写进 --fq-msg-top，样式里减它，不再靠猜。
   页面已经往下滚时不量：那时顶边会跟着滚上去，量出来偏小会把框拉高。 */
function syncMsgTop() {
  const root = document.documentElement;
  const el = document.querySelector('.msg-page');
  if (!el) { root.style.removeProperty('--fq-msg-top'); return; }
  if (window.scrollY > 2) return;
  const top = Math.round(el.getBoundingClientRect().top);
  if (!(top > 40 && top < 2000)) return;   // 还没排版好（或明显异常）就别写
  if (top === _lastMsgTop) return;
  _lastMsgTop = top;
  root.style.setProperty('--fq-msg-top', top + 'px');
}
let _lastMsgTop = 0;

/* 顶栏 / 横向导航的高度会在排版稳定后才最终定下来（字体、图片、系统字号、
   地址栏伸缩都会影响），只在 resize 时量一次容易量到中间态 —— 量小了照样会
   把输入框推出屏幕。这里直接盯住这两个元素，尺寸一变就重新量。 */
let _msgTopRO = null;
function watchMsgTop() {
  if (typeof ResizeObserver !== 'function') return;   // 老内核没有，靠 resize 兜底
  const bar = document.querySelector('.topbar');
  const nav = document.querySelector('.side-nav');
  if (_msgTopRO) { _msgTopRO.disconnect(); _msgTopRO = null; }
  if (!bar && !nav) return;
  _msgTopRO = new ResizeObserver(() => syncMsgTop());
  if (bar) _msgTopRO.observe(bar);
  if (nav) _msgTopRO.observe(nav);
}

function syncLayout() {
  syncViewportVar();
  syncMsgTop();
  requestAnimationFrame(() => { syncViewportVar(); syncMsgTop(); });
}

syncViewportVar();
syncMsgTop();
window.addEventListener('resize', syncLayout);
window.addEventListener('orientationchange', syncLayout);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncLayout);
  window.visualViewport.addEventListener('scroll', syncViewportVar);
}
// 字体加载完行高会变、横向导航可能高几像素，再量一遍
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => syncLayout()).catch(() => { });
}
// 键盘弹起后输入框要留在可见区里（容器刚收缩时高度可能还没稳定，等一帧再滚）
document.addEventListener('focusin', (e) => {
  if (e.target && e.target.id === 'msg-input') {
    setTimeout(() => {
      syncViewportVar();
      const form = document.querySelector('.msg-form');
      if (form) form.scrollIntoView({ block: 'nearest' });
    }, 260);
  }
});

/* ---------------------- 启动 ---------------------- */

/* 启动帘：#boot 在 index.html 里，是 #app 的兄弟节点，所以 render() 重绘首页时
   不会把它顺手清掉。首屏数据真渲染完了才撤帘 —— 撤太快会露出中间那张骨架屏，
   就是用户说的「进去先有个加载页，好奇怪」。 */
function hideBoot(startedAt) {
  const boot = document.getElementById('boot');
  if (!boot || boot.classList.contains('out')) return;
  // 两拍动画一共 1.6s（图标单独展示 → 缩进盘子转圈 + 「正在装盘…」）：
  // 少于 1.7s 就撤帘，第二拍根本来不及看见，用户会觉得"闪了一下就没了"
  const wait = Math.max(0, 1700 - (Date.now() - (startedAt || Date.now())));
  setTimeout(() => {
    boot.classList.add('out');
    setTimeout(() => { if (boot.parentNode) boot.parentNode.removeChild(boot); }, 420);
  }, wait);
}

(async function boot() {
  const bootStart = Date.now();
  // 兜底：不管哪一步卡死，8 秒后都撤帘，不能把用户永远关在启动动画里
  setTimeout(() => hideBoot(0), 8000);
  localStorage.removeItem('fq_token');   // 旧版本遗留，会话已改为 Cookie
  // 先判断登录态，再决定后续。这里的重试很重要：
  //   线上服务会冷启动 / 偶发抖动，只发一次请求时，第一次失败就把用户
  //   当成「未登录」（看不到自己的数据），而且没有任何提示 —— 这正是
  //   「网页打不开 / 显示未登录」的根因。所以：网络错重试，401 才算真未登录。
  try {
    const d = await apiRetry('/api/me', null, 4, 700);
    state.me = d.user;
    state.data.bootErr = '';
  } catch (e) {
    if (e.network) {
      // 连不上后端：不要把用户显示成「未登录」，而是明确告诉他"没连上，点重试"
      state.me = null;
      state.data.bootErr = e.message;
    } else {
      // 401 等明确的业务结果 = 真的没登录，属正常情况，静默处理
      state.me = null;
      state.data.bootErr = '';
    }
  }
  if (state.data.bootErr) {
    // 显示一个明确的错误态，而不是一个"看起来正常但空空如也"的首页
    renderBootError();
    return;
  }
  await loadNotes();
  await loadUnreadMsgs();
  await router();
  hideBoot(bootStart);            // 首屏已经画好了，这时候撤帘用户直接看到内容
  setInterval(() => {
    if (!state.me) return;
    loadNotes().then(() => { if (state.data.unread) updateBell(); });
    loadUnreadMsgs();
  }, 30000);

  // 右侧栏标着「实时」，就必须真的在刷新 —— 否则那两个字是骗人的。
  // 每 30 秒拉一次；后台标签页不拉（省流量），页面重新可见时立刻补一次。
  setInterval(() => {
    if (document.hidden || state.route.name === 'login') return;
    refreshSidebar();
  }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (state.route.name !== 'login') refreshSidebar();
    // 回到前台：计时按时间戳重算一次（后台 interval 被冻住了），
    // 屏幕常亮在切后台时会被系统释放，也要重新申请
    if (state.cook.open) {
      if (state.cook.timerEnd && !state.cook.timerDone) startCookTick();
      cookWakeOn();
    }
  });
})();

/** 启动时连不上后端 → 显示错误页 + 「重试」按钮（重试即重新跑一遍 boot 逻辑） */
function renderBootError() {
  const app = $('#app');
  if (!app) return;
  app.innerHTML = '<div class="boot-error card">' +
      '<div class="boot-error-ico">' + icon('warn') + '</div>' +
      '<h2>暂时连不上服务器</h2>' +
      '<p>' + esc(state.data.bootErr || '网络开小差了') + '</p>' +
      '<p class="boot-error-tip">已经帮你重试了好几次。稍等一下再点下面的按钮试试。</p>' +
      '<button class="btn-primary" id="boot-retry" style="height:42px">重新加载</button>' +
    '</div>';
  const btn = $('#boot-retry');
  if (btn) btn.onclick = () => { state.data.bootErr = ''; app.innerHTML = ''; location.reload(); };
  hideBoot(0);                   // 错误页也是"首屏"，启动帘得让开
}

function updateBell() {
  const bell = $('[data-action="note-toggle"]');
  if (!bell) return;
  const unread = state.data.unread || 0;
  bell.classList.toggle('has', !!unread);
  let dot = bell.querySelector('.bell-dot');
  if (unread) {
    if (!dot) { dot = document.createElement('span'); dot.className = 'bell-dot'; bell.appendChild(dot); }
    dot.textContent = unread > 99 ? '99+' : unread;
  } else if (dot) dot.remove();
}

// 顶栏私信图标 + 侧栏「私信」小红点
function updateMsgBadge() {
  const n = state.data.unreadMsgs || 0;
  const btn = $('[data-action="msg-open"]');
  if (btn) {
    btn.classList.toggle('has', !!n);
    let dot = btn.querySelector('.bell-dot');
    if (n) {
      if (!dot) { dot = document.createElement('span'); dot.className = 'bell-dot'; btn.appendChild(dot); }
      dot.textContent = n > 99 ? '99+' : n;
    } else if (dot) dot.remove();
  }
  const nb = document.getElementById('nav-msg-badge');
  if (nb) {
    nb.textContent = n > 99 ? '99+' : n;
    nb.style.display = n ? '' : 'none';
  }
}
