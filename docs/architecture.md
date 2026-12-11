# 饭圈 · 框架 / 功能逻辑 / UI 设计

> 一句话：**零依赖 Node 单进程 + 单个 JSON 文件 + 原生 hash 路由 SPA** 组成的美食社区，界面按微博的形态做。
> 本文所有数字都取自当前代码（2026-11-09，安卓包 1.8），不是规划值。

---

## 目录

1. [技术框架](#一技术框架)
2. [数据模型](#二数据模型)
3. [功能逻辑](#三功能逻辑)
4. [接口清单](#四接口清单)
5. [UI 设计](#五ui-设计)
6. [移动端与安卓 App](#六移动端与安卓-app)
7. [约束与取舍](#七约束与取舍)

---

## 一、技术框架

### 1.1 整体形态

| 项 | 选择 | 说明 |
|---|---|---|
| 服务端 | Node.js **单进程** `server.js`（5270 行） | 只 require 内置模块：`http` `fs` `path` `crypto` `zlib` `perf_hooks` |
| 第三方依赖 | **0 个** | 没有 express / koa / 数据库驱动 / 打包器 |
| 数据存储 | 单个 JSON 文件 `data/db.json` | 全量读进内存，读在内存、写落盘 |
| 前端 | 原生 JS SPA（`public/app.js`，4138 行） | 无框架、无虚拟 DOM、无构建步骤 |
| 样式 | 单个 `public/style.css`（3521 行） | CSS 变量做设计令牌，末尾追加皮肤段覆盖 |
| 入口 | `public/index.html`（30 行，只有一个 `#app`） | 首屏内联启动屏，app.js 渲染后自动消失 |
| 独立页面 | `public/ops.html|ops.js|ops.css` | 安全控制台，**不走 SPA** |
| 官网 | `public/intro/` | 介绍页，脚本必须外置（CSP 只允许 `'self'`） |

**为什么这么选**：整站能在任意装了 Node 18 的机器上 `node server.js` 就跑起来，部署时不用装依赖、不用构建、不用等 CI。代价是几万行手写代码，换来的是「改一行立刻生效」和「出问题一眼能看到是哪一行」。

### 1.2 目录结构

```
fanqvan/
├── server.js              # 全部后端：HTTP 入口、路由、鉴权、AI、安全
├── package.json           # 只有 name/version/scripts.start
├── ai.config.json         # 云端模型配置（含 key，.gitignore 排除）
├── CHANGELOG.md           # 按天记录改动
├── architecture.md         # 本文（技术框架与设计）
├── data/                  # 运行时数据（.gitignore 排除）
│   ├── db.json            # 主库
│   ├── security.log       # 安全日志（4MB 轮转）
│   └── password-reset.txt # 首次部署打印的初始口令（0600）
├── public/
│   ├── index.html         # SPA 外壳
│   ├── app.js             # 全部前端逻辑
│   ├── style.css          # 全部样式
│   ├── assets/            # 7 张图片：吉祥物 / 4 个头像 / 空状态 / 做饭
│   ├── uploads/           # 用户上传（.gitignore 排除）
│   ├── ops.{html,js,css}  # 安全控制台
│   └── intro/             # 官网介绍页
├── deploy/
│   └── cloudflare-worker-proxy.js  # 边缘缓存反代（就绪未启用）
└── .workbuddy/            # 项目私有（.gitignore 排除）
    ├── android/           # 安卓打包工具链与源码
    ├── memory/            # 项目记忆文档
    └── tmp/               # 临时脚本与截图
```

### 1.3 一次请求怎么走

```
TCP → enterDoor()            全站并发闸：总 200 / 单 IP 28，超了 503 + Retry-After
    → blockedEntry()         封禁检查（先查 IP 再查网段），命中回拦截页
    → securityHeaders()      CSP / XFO / nosniff / COOP / noindex
    → 静态 or /api
        ├─ 静态：SCAN_DENY 挡扫描路径 → 穿越检查 → scache 内存缓存
        │        → 文本类预压 gzip → ETag/304 或 immutable 强缓存
        └─ /api：handleApi()
              ├─ overloaded?      事件循环 p95 > 400ms 时只放行 /api/me
              ├─ 游客门禁          白名单外一律 401 LOGIN_REQUIRED
              ├─ /api/ops/*       控制台接口（管理员）
              └─ 业务路由         手写 if 串
    → finally noteAccess()   行为画像（记录访问形状）
```

### 1.4 前端渲染模型

- 全局单例 `state`，任何状态变化后调 `render()` **整块重绘 `#app`**。
- 重绘会打断输入，所以拆了局部的 `paint*()`：`paintSidebar()` / `paintThread()` / `paintConversations()` / `paintAi()` / `paintCook()` / `paintShareBody()` / `paintNotePanel()`。
- 草稿存在 `state.xxxDraft` 里，`render()` 会保留有 `id` 的 `INPUT`/`TEXTAREA` 的焦点与光标位置（`keepFocus`）。
- 路由：`#/name/:id?query`，`parseHash()` 解析，`go(hash)` 跳转；hash 不变时直接调 `router()`。

### 1.5 前端路由表

| hash | 视图函数 | 说明 |
|---|---|---|
| `#/` | `viewFeed` | 首页信息流；`?tab=following` 切关注流 |
| `#/hot` | `viewHot` | 热门（手机 tab 叫「发现」） |
| `#/search?q=` | `viewSearch` | 搜索结果 |
| `#/post/:id` | `viewPost` | 帖子详情 + 评论区 + 做饭模式入口 |
| `#/mine` | `viewMine` | 自己的主页 |
| `#/user/:id` | `viewUser` | 别人的主页 |
| `#/messages` / `#/messages/:id` | `viewMessages` | 私信列表 / 单个会话；`:id` 为 `g<数字>` 时是群聊 |
| `#/review` | `viewReview` | 审核中心（审核员及以上） |
| `#/edit` | `viewEdit` | 编辑资料 / 改密 / 申请审核员 |
| `#/login` | `viewLogin` | 登录 / 注册两个 tab |
| `#/notifications` | — | 不是页面，统一重定向回首页（通知是浮层） |

**路由守卫**（都在 `router()` 开头）：
- 未登录访问任何非 login 页 → `#/login?next=<原地址>`；登录成功后按 `next` 跳回。
- 已登录访问 `#/login` → 回首页。
- 非审核员进 `#/review` → 回首页。
- 换页时统一收掉浮层、通知面板、@补全、AI 面板、做饭全屏层、私信轮询。

---

## 二、数据模型

### 2.1 库结构

```js
db = {
  users: [], posts: [], notifications: [], reports: [], applications: [],
  messages: [], groups: [], sessions: {}, blocked: [],
  seq: 1,            // 全局自增 id（所有实体共用）
  createdAt: 0
}
```

**持久化**：`saveDB()` 有 60ms 防抖，写 `db.json.tmp` 再 `rename` 覆盖（原子替换，断电不会写坏半个文件）。`saveNow()` 给退出前用。

### 2.2 各实体字段

**user**
```js
{ id, username, nickname, password /* scrypt 哈希 */, role /* user|reviewer|admin */,
  bio, avatar, follows: [id...], banned: false, createdAt }
```

**post**
```js
{ id, authorId, content, images: ['/uploads/...'],
  aiAssisted: bool,                    // 用过 AI 润色
  status: 'pending'|'approved'|'rejected', rejectReason,
  createdAt, likes: [uid...], comments: [...], reposts: [...],
  featured: bool, featuredAt, featuredBy,
  reviewedBy, reviewedAt }
```

**comment**
```js
{ id, authorId, content, createdAt }
```

**notification**
```js
{ id, userId, type, actorId, postId, text, read, createdAt }
```

**message**（私信 + 群聊共用一张表）
```js
{ id, fromId, toId, content,
  toGroupId?,                          // 有值即群消息
  read, readByIds: [uid...],           // 群聊用这个算已读
  postId?,                             // 转发的是哪条帖子
  quoteId?,                            // 引用的是哪条消息
  recalled, recalledAt, deletedFor: [uid...] }
```

**group**
```js
{ id, name, avatar, ownerId, memberIds: [uid...], createdAt }
```

**report**
```js
{ id, reporterId, postId, reason, status: 'open'|'dismissed'|'resolved', createdAt }
```

**application**（审核员申请）
```js
{ id, userId, reason, status: 'pending'|'approved'|'rejected', createdAt, handledBy, handledAt }
```

**session**
```js
db.sessions[sha256(token)] = { uid, at, exp }   // 30 天；库里不存明文 token
```

**blocked**（封禁）
```js
{ ip, until, hits, auto, by, reason }
```

### 2.3 角色与权限

```js
const ROLE_RANK = { user: 0, reviewer: 1, admin: 2 };
rankOf(u) → -1（未登录）/ 0 / 1 / 2
```

| 能力 | user | reviewer | admin |
|---|:--:|:--:|:--:|
| 发帖 / 评论 / 点赞 / 关注 / 私信 | ✓ | ✓ | ✓ |
| 发帖免审 | | ✓ | ✓ |
| 审核 / 举报处理 / 申请审批 | | ✓ | ✓ |
| 看全部帖子（含待审 / 已驳回） | | ✓ | ✓ |
| 封人 / 改角色 / 删号 | | | ✓ |
| 安全控制台 `/ops` | | | ✓ |

---

## 三、功能逻辑

### 3.1 账号

**注册** `POST /api/auth/register`
1. 先过**图形验证码**（`consumeCaptcha` 一次性消费，错了也作废）——放在 scrypt 之前，省算力；
2. 查**蜜罐字段** `hp`，填了就 400「注册没成功，刷新页面再试一次」（文案不提蜜罐）；
3. 全站注册闸门 `regGateOpen()`：60 秒滑动窗口最多 15 个**真正建成**的号（验证码填错、ID 重名不算）；
4. 单 IP 20 次/小时；
5. 用户名 3~20 位字母数字下划线，昵称 1~20 字，口令只要求「非空 + 不在弱口令表」，上限 72 字节。

**登录** `POST /api/auth/login`
- 同样过验证码，校验放在 scrypt 之前且**不记失败次数**（防有人故意错验证码锁死别人的号）。
- 失败锁定 key 是 **`ip|username`**，只锁用户名会被人恶意打锁。
- 用户不存在时也拿一个假哈希跑一遍 scrypt，让「查无此人」和「密码错」耗时一致，堵住时间侧信道枚举。

**会话**
- Cookie `fq_token`，30 天，`HttpOnly`、`SameSite=Lax`、https 下 `Secure`。
- 库里只存 `sha256(token)`；旧库的明文键在 `currentUser()` 里就地迁移。
- 改密后 `dropUserSessions(uid, keepToken)` 踢掉其他设备。
- 鉴权只认 Cookie / `Authorization: Bearer` / `X-Auth-Token`，**禁 URL query 传 token**。

**改密** `POST /api/me/password`：原密码 + 新密码 + 再输一遍；不强制改密（只写一条 `login_weakpw` 日志）。

**忘了口令**（运维向）：`ai.config.json` 里写 `adminPassword` / `reviewerPassword`，或 `userPasswords: {账号: 口令}` → 启动时换哈希 + 踢会话 + **把该字段从文件删掉**（防止下次部署又重置一次把人踢下线）。

**初始口令**：建库那一刻生成——`admin` / `reviewer` 随机 16 位（可用 `FQ_ADMIN_PASSWORD` / `FQ_REVIEWER_PASSWORD` 指定），启动时打印一次并写 `data/password-reset.txt`（0600）。演示账号 `laozhang` 等仍是 `123456`。

### 3.2 发帖

`POST /api/posts`

- 限流 **30 条/小时/人**。
- 正文 ≤ 2000 字，图片 ≤ 9 张且必须是 `/uploads/<文件名>` 形式（不接受外链）。
- 正文和图片不能同时为空。
- **审核员及以上发帖免审**（直接 `approved`）；普通用户 `pending`，同时给所有审核员推 `moderation` 通知。
- 正文里的 `@用户名` 会解析成提醒（`notifyMentions`），正则 `/@([a-zA-Z0-9_]{3,20})/g`。
- 用过 AI 润色的帖子带 `aiAssisted: true`，卡片上显示「AI 辅助」标签，不藏着。

**图片上传** `POST /api/upload`
- 前端 `compressImage()` 先压到长边 1280 / JPEG 0.82；手机原图 3~8MB → 约 100~300KB。
- 后端 `sniffImage()` 核对**文件头**，不是真图片就 400（防改扩展名）。
- 单张 5MB、单人 300MB、全站 2GB。
- 落在 `public/uploads/`，文件名 `u<用户id>-<随机>.<ext>`。
- 部署是追加，不清线上图片。

### 3.3 信息流（scope）

`GET /api/posts?scope=&userId=&q=&offset=&limit=`

| scope | 谁能看 | 过滤规则 | 排序 |
|---|---|---|---|
| `feed` | 所有人 | 已通过 + **自己待审的也给自己看**（带 pending 标记，免得以为没发出去） | 时间倒序 |
| `following` | 登录 | 已通过 且作者在我的 `follows` 里 | 时间倒序 |
| `mine` | 登录 | 自己的全部（含待审、驳回） | 时间倒序 |
| `pending` | 审核员 | 全部待审 | **时间正序**（先到先审） |
| `all` | 审核员 | 全部 | 时间倒序 |
| `hot` | 登录 | 已通过 | `赞×2 + 评论×3` 倒序 |
| `user` | 登录 | 某人的；非本人且非审核员只看已通过 | 时间倒序 |

- `q` 同时匹配正文、作者昵称、作者用户名（都转小写）。
- 分页 `offset` + `limit`（最大 50，默认 20）。
- **搜索没有独立接口**，就是 `scope=feed&q=关键字`。

### 3.4 审核

`POST /api/review`（审核员及以上）

- `approve` → `status='approved'`、清空驳回理由、给作者推 `approve` 通知。
- `reject` → `status='rejected'` + 理由（≤80 字，默认「内容不符合社区规范」）、**顺手清掉评优**、推 `reject` 通知。
- 记 `reviewedBy` / `reviewedAt`，写 `secLog('review', ...)`。

### 3.5 互动

| 动作 | 接口 | 逻辑 |
|---|---|---|
| 点赞 | `POST /api/posts/:id/like` | toggle；作者收到 `like` 通知（自己赞自己不推） |
| 评论 | `POST /api/posts/:id/comments` | 正文必填；推 `comment` 通知；作者可删自己的评论，审核员可删任何评论 |
| 转发 | `POST /api/posts/:id/repost` | 只能转**已通过**的或自己的帖；`reposts` 数组记 uid |
| 举报 | `POST /api/posts/:id/report` | 写 `reports`，状态 `open` |
| 评优 | `POST /api/posts/:id/feature` | toggle；闸：审核员及以上、**不能自评**、只能评已通过的；驳回时自动清 |

**举报处理** `POST /api/reports/:id`（审核员及以上）
- `dismiss` → 忽略。
- `remove` → 删帖，同帖的其他 open 举报一起结案，通知举报人「已下架」。
- `ban` → 删帖 + 封作者（只能封 rank 比自己低的），通知举报人「已下架、账号已处理」。

### 3.6 关注

`POST /api/users/:id/follow` — toggle，写进对方的 `follows` 数组。

- **粉丝 / 关注名单是私密的**：`GET /api/users/:id` 对非本人把 `followers` / `following` 返回 `null`，只有数字。**这条在后端拦，不靠前端隐藏。**
- 关注了会推 `follow` 通知。

### 3.7 通知

`pushNote(userId, type, actorId, extra)` — 每人最多留 200 条，超了从尾部丢。

| type | 文案 | 触发 |
|---|---|---|
| `like` | 赞了你的内容 | 被点赞 |
| `comment` | 评论了你的内容 | 被评论 |
| `follow` | 关注了你 | 被关注 |
| `mention` | 在内容里提到了你 | `@我` |
| `approve` | 你的内容已通过审核 | 审核通过 |
| `reject` | 你的内容未通过审核 | 审核驳回 |
| `report` | 你举报的内容已被处理 | 举报有结果 |
| `apply` | 提交了审核员申请 | 有人申请审核员（发给管理员） |
| `applyResult` | 你的审核员申请有结果了 | 申请被审批 |
| `moderation` | 有需要审核员处理的内容 | 新待审帖（发给审核员） |

前端是顶栏铃铛 + 下拉浮层（不是独立页面），有未读数角标。

### 3.8 私信 / 群聊

**单聊**：`POST /api/messages/:peerId`，`GET /api/messages/:peerId?after=`。
**群聊**：`POST /api/groups` 建群，`POST /api/groups/:id` 拉人，`DELETE /api/groups/:id` 退群（群主退 = 解散），`GET|POST /api/groups/:id/messages`。
**会话列表**：`GET /api/conversations`，私聊和群聊混在一起，前端用 `kind` 区分（`dm` / `group`）。

细节：
- **已读**：私聊是 `read` 布尔；群聊是 `readByIds` 数组。打开会话时把对方发来的标记已读。
- **引用**：`quoteId` 指向被引用的消息，`quoteBarHtml()` 渲染引用条。
- **撤回**：`POST /api/messages/:id/recall`，落 `recalled` 标记，气泡显示「已撤回」。
- **删除**：`POST /api/messages/:id/delete`，是**只对自己隐藏**（写进 `deletedFor`），不删别人那边的记录。
- **转发帖子**：消息带 `postId`，气泡里渲染成小卡片。只能转已通过的或自己的帖。
- **轮询**：进会话后 `startMsgPoll()` 定时拉新消息，换页 `stopMsgPoll()`。

### 3.9 搜索

- **打字绝不跳路由**。`state.searchBox`（正在输入的）和 `state.keyword`（已提交的结果词）是两份状态，`router()` 只在进出搜索页时同步。
- `runSearch(kw)` 只换 `#search-results` / `#search-head` 两块，用 `history.replaceState` 改地址，`searchSeq` 丢弃后发先至的响应。
- 回车或点放大镜才真正进 `#/search?q=`。
- 输入法硬门槛：`compositionstart/end` 记 `imeComposing`，`keydown` 第一行 `if (imeBusy(e)) return`（含 `keyCode 229` 和 compositionend 后 100ms 缓冲）。不这样做，中文输入选词的回车会直接把半截词提交掉。

### 3.10 热榜

`GET /api/hot` — 两个榜：**热门话题**（从正文里的 `#话题#` 聚合）和**活跃厨友**。

- 热度 = `篇数×10 + 总赞数`。
- **窗口自适应**：默认只看今天；今天的话题不足 3 个就自动放宽到近 7 天，再不够就用全部，并把**真实窗口**返回给前端，标题跟着变（今日 / 近 7 天 / 热门）——杜绝「标题写今日、实际统计全部」。
- **排序必须有确定的次级规则**：热度相同再比赞数 → 篇数 → 标签名。否则同分名次取决于 Map 插入顺序（= 帖子在库里的先后），用户会觉得榜单像随机生成的。
- 取前 10。

### 3.11 AI 三件套

> 总原则：**线上只认云端模型，不降级**。云端不可用就 503 `AI_MAINTENANCE`「AI 正在维护，稍后再试」，不偷偷回落成本地模板。

**① 发帖润色** `POST /api/ai/compose`
- 30 次/24 小时/人，草稿 <6 字直接 400。
- **只润色，不创作**，三道闸：
  1. 系统提示词铁律：食材 / 用量 / 时间 / 火候 / 步骤 / 味道 / 地点 / 人物 / 评价一律不增删改，配三条 few-shot；
  2. `aiPolishCheck()` 逐项验货：数字带量词比对（**数值 1 不算**——「一点」「一碗」是冠词）、调料表双向查漏查多、原文没有否定而稿里有否定就拦；
  3. 违规点名退回重写一次，仍不合格 → `aiPolishLocal()` 只做排版（标点归一、去口头禅、叠词压缩、超 30 字逗号断句），**不加任何生成逻辑**。
- 面板可切「原文」对比，界面**不标模型来源**。

**② 做饭模式** `POST /api/ai/steps` → `{dish, steps, approx?}`
- 入口在详情页，正文 <20 字不出入口。
- 全屏独立层 `body > #cook-root`，`paintCook()` 局部重绘；换页必须显式 `closeCook()`。
- 按 `postId` 缓存，命中不计数；`prefetchCook()` 只给登录用户预取。
- 本地无法生成时用规则兜底：烘培类正则（蛋糕/戚风/面包/吐司/饼干/慕斯/布丁/蛋挞/派/舒芙蕾/司康/玛芬/贝果/泡芙/烤箱）走烘焙四步，否则炒菜四步，都标 `approx:true`，前端必须显示「按家常做法补的」。
- 计时用**绝对时间戳** `timerEnd`（不累加），`visibilitychange` 回前台重算；到点响铃 + toast + 震动。

**③ 厨房急诊** `POST /api/ai/help` → `{answer}`
- 快捷问句 + 自由提问，按菜谱上下文回答。

**④ 拍给我看** `POST /api/ai/look` → `{see, answer}`
- **登录才给用**（每张图都要编码进模型，匿名换 IP 就能绕过限额）。
- 30 张/天 + 每分钟 4 张。
- **必须用视觉模型**：拿纯文本模型顶，它会返回 200、`prompt_tokens: 9`、图根本没读，然后自己编——这是最坏的结果。
- `see` 字段是核心设计：逼模型先描述「看到了什么」再说「怎么办」。说不出 = 没看清，用户也能一眼识别它在瞎猜。
- 图片只收 base64 data URL（核文件头），不让模型拉外部链接——防 SSRF。

**限流三层**：单用户/天 → 单 IP/天（匿名 help/steps 只 5 次）→ 全站/天熔断（默认 1200）。
**熔断**：连续失败 3 次关闸 60 秒，期间秒回，不让每个用户都干等 25 秒超时。

### 3.12 游客门禁

**未登录看不到任何内容**，`handleApi()` 在 ops 之后、所有业务路由之前统一拦一道：

- 白名单只有 `/api/captcha`、`/api/auth/login|register|logout`、`/api/me`，其余 `/api/*` 一律 `401 { error:'登录后才能看内容', code:'LOGIN_REQUIRED' }`。
- **新加接口默认就是关的**——别再回到「每个接口自己写 `if (!me)`」，漏一个是必然的。
- `/api/me` 必须放行：前端启动用它判断登录态，未登录 401 是正常应答（**不带 code**）。
- `/uploads/*` 也是内容，未登录 403；图片缓存从 `public` 改成 `private`——共享缓存会把用户图留在 CDN 上，退出登录照样能取走。

### 3.13 安全控制台 `/ops`

独立页面，深色运维风，**给不搞技术的人看**：不出现行为分 / 事件循环 / UA / 状态码 / payload，顶部必给一句人话结论（一切正常 / 有 N 个可疑 / 已挡住 N 个 / 服务器吃力）。

- 接口 `/api/ops/{overview, feed, ip, block, unblock, events, diag}`，四层鉴权（页面 / 脚本 / 样式 / 接口全部要管理员）。
- **行为画像** `ipWatch`：每个 IP 记住访问形状（不同 id 数、不同查询词数、不同帖子数、404/403 次数、扫站命中、脚本 UA）。
- **每项分数都有上限，单一信号到不了 60**：扫站 ×30 到 60、404>15 到 50…… ≥30 记可疑、≥60 自动封（15 / 60 / 1440 分钟递增）。**不数「次数」只看「形状」**——爬虫一分钟几十次和正常人刷页面在次数上没区别。
- **网段维度**：手机流量出口会在同片 IP 段轮换，所以按 `/24` 聚合。同一段里 ≥3 个「有行为证据」的 IP 才封整段（默认 3 小时，文案里明说会连带邻居）。
- **安全阀**：管理员自己的 IP（及所在 `/24`）、本机、内网、白名单不自动封；画像里只有 1 个 IP 时不封（说明代理没透传真实地址）。
- **自救通道**：被封的 IP 连登录接口都打不进 → 拿不到会话 → 进不去 `/ops` → 解封按钮永远点不到 = 永久死锁。所以封禁分支里 `POST /api/auth/login` 和 `GET /api/captcha` 一律放行；管理员登录成功自动清掉自己和 `/24` 的封禁。
- **真实 IP**：网关转发形态是 `x-real-ip: 公网IP` + `x-forwarded-for: 公网IP, 内网, 内网`，真实地址在**第一段**。判据要同时满足「第一段是公网 + 末段是内网 + 有 x-real-ip 时与第一段一致」，否则攻击者自带一个 XFF 就能换 IP 绕限流、栽赃别人被封。
- 「网关诊断」按钮会把网关实际传的头吐出来（剔掉 Cookie / Authorization），换部署环境第一件事就是看这个。

### 3.14 过载保护

- `enterDoor()`：全站并发 200、单 IP 28，超了直接 503 + `Retry-After`，**不排队**。限流管「每分钟次数」，管不住「同时挂 5000 个连接」。
- `overloaded` 降级：事件循环 p95 > 400ms 时 `/api/` 只放行 `/api/me`；< 150ms 且并发减半才恢复（迟滞防抖，别用最大值判定——一次 GC 就误伤）。
- **密码运算必须异步**：`scryptSync` 独占事件循环约 60ms/次，几百个并发登录直接卡死。用 `verifyPwAsync` + 名额 6（满了回 429），同步版只留给启动期。

---

## 四、接口清单

> 所有接口默认**需要登录**（见 3.12 门禁），下表的「权限」列只写额外要求。

### 账号

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/captcha` | 游客 | 返回 `{id, img}`（data-URI PNG） |
| POST | `/api/auth/register` | 游客 | 注册（验证码 + 蜜罐 + 闸门） |
| POST | `/api/auth/login` | 游客 | 登录，下发 `fq_token` |
| POST | `/api/auth/logout` | 游客 | 清会话 |
| GET | `/api/me` | 游客 | 当前用户；未登录 401（不带 code） |
| PATCH | `/api/me` | 登录 | 改昵称 / 简介 / 头像 |
| POST | `/api/me/password` | 登录 | 改密 |
| GET/POST | `/api/me/apply-reviewer` | 登录 | 查最近一次申请 / 提交申请 |

### 内容

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/posts` | 登录 | 信息流，`scope` 见 3.3 |
| GET | `/api/posts/:id` | 登录 | 单帖详情 |
| POST | `/api/posts` | 登录 | 发帖 |
| DELETE | `/api/posts/:id` | 作者/审核员 | 删帖 |
| POST | `/api/posts/:id/like` | 登录 | 点赞 toggle |
| POST | `/api/posts/:id/comments` | 登录 | 评论 |
| DELETE | `/api/posts/:id/comments/:cid` | 作者/审核员 | 删评论 |
| POST | `/api/posts/:id/repost` | 登录 | 转发 |
| POST | `/api/posts/:id/report` | 登录 | 举报 |
| POST | `/api/posts/:id/feature` | 审核员 | 评优 toggle |
| POST | `/api/upload` | 登录 | 图片上传（base64） |
| GET | `/api/hot` | 登录 | 热榜 + 活跃厨友 |

### 用户

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/users/:id` | 登录 | 主页数据；非本人拿不到粉丝/关注名单 |
| POST | `/api/users/:id/follow` | 登录 | 关注 toggle |
| GET | `/api/users/suggest` | 登录 | @ 补全 / 找厨友 |
| GET | `/api/stats` | 登录 | 站点计数（匿名不返回用户数） |

### 消息

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/conversations` | 登录 | 会话列表（私聊 + 群聊） |
| GET | `/api/messages/unread` | 登录 | 未读数 |
| GET | `/api/messages/:peerId` | 登录 | 聊天记录，`after` 增量 |
| POST | `/api/messages/:peerId` | 登录 | 发私信 |
| POST | `/api/messages/:id/recall` | 发送者 | 撤回 |
| POST | `/api/messages/:id/delete` | 参与者 | 只对自己隐藏 |
| POST | `/api/groups` | 登录 | 建群 |
| GET/DELETE | `/api/groups/:id` | 成员 | 群信息 / 退群（群主退 = 解散） |
| POST | `/api/groups/:id` | 成员 | 拉人 |
| GET/POST | `/api/groups/:id/messages` | 成员 | 群消息 |

### 通知

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/notifications` | 登录 | 通知列表 |
| POST | `/api/notifications/read` | 登录 | 全部已读 |

### 管理

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/review` | 审核员 | 通过 / 驳回 |
| GET | `/api/reports` | 审核员 | 举报列表 |
| POST | `/api/reports/:id` | 审核员 | 忽略 / 下架 / 下架并封人 |
| GET | `/api/applications` | 审核员 | 审核员申请列表 |
| POST | `/api/applications/:id` | 管理员 | 批准 / 驳回申请 |
| GET | `/api/admin/users` | 管理员 | 用户列表（可搜） |
| POST | `/api/admin/users/:id/(ban\|unban\|role\|delete)` | 管理员 | 封 / 解封 / 改角色 / 删号（不能把自己降级，不能删最后一个管理员） |

### AI

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/ai/compose` | 登录 | 发帖润色（30 次/天） |
| POST | `/api/ai/steps` | 登录 | 做饭步骤 |
| POST | `/api/ai/help` | 登录 | 厨房急诊 |
| POST | `/api/ai/look` | 登录 | 看图（30 张/天） |

### 控制台（管理员，独立于 SPA）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/ops/overview` | 总览数字 |
| GET | `/api/ops/feed` | 实时访问流水 |
| GET | `/api/ops/ip?ip=` | 单个 IP / 网段详情 |
| POST | `/api/ops/block` / `/unblock` | 封 / 解封 |
| GET | `/api/ops/events` | 安全事件流 |
| GET | `/api/ops/diag` | 网关诊断（回显转发头） |

---

## 五、UI 设计

### 5.1 设计令牌（`style.css` 的 `:root`）

**颜色**
```css
--ink: #333333      正文          --brand: #ff8140   微博橙（主色）
--ink-2: #666666    次要文字      --brand-2: #f8622a  按下态
--ink-3: #939393    时间/计数     --brand-soft: #fff1e9 选中底
--paper: #ffffff    卡片          --red: #f5222d     未读/危险
--cream: #f7f7f7    次级底        --green: #52c41a   通过
--bg: #f2f2f2       画布          --ai: #6f5cd0      AI 相关
--line: #f0f0f0     分隔线        --line-2: #f7f7f7  更浅的分隔
```

**形状**
```css
--r: 8px     卡片圆角        --bw: 1px    描边
--r-sm: 6px  小控件          --sh: none   投影（微博不用硬投影）
--r-xs: 4px  图片            --pill: 999px  胶囊
```

**布局**
```css
--wrap: 1180px   容器最大宽度（改宽度只改这一个值）
```

> 所有形状变量从 Q 版（`--bw: 2.5px`、`--r: 22px`、硬投影 `3px 3px 0`）改过来，组件类名一个没改——所以私信、做饭、审核、登录全部自动跟着换皮。

### 5.2 桌面端布局

```
┌─────────────────────────────────────────────── 顶栏 56px ──────────────┐
│  logo(34)  搜索框(340)                        🔔私信 🔔通知 头像 退出  │
├──────── 180 ────────┬────────── 1fr ──────────┬─────── 280 ───────────┤
│  首页               │  关注 / 推荐 页签 44    │  热门话题              │
│  热门               │  ┌───────────────────┐  │  1  #红烧肉#   12.4万  │
│  关注               │  │ 发帖框            │  │  2  #家常菜#    9.8万  │
│  我的主页           │  └───────────────────┘  │  ...                  │
│  私信               │  ┌───────────────────┐  │  优秀饭帖              │
│  审核中心 ③         │  │ 卡片              │  │  ┌────┐ 番茄炒蛋      │
│  安全控制台         │  └───────────────────┘  │  └────┘ ♥ 128        │
│  [发布新菜]         │  ┌───────────────────┐  │  ...                  │
└─────────────────────┴───────────────────────┴───────────────────────┘
```

- 三栏 `180px | minmax(0,1fr) | 280px`，间距 16，页面 padding `16px 16px 40px`。
- 左栏 / 右栏 `position: sticky; top: 72px`；右栏自滚 `max-height: calc(100vh - 116px)` + `overscroll-behavior: contain`。
- **断点**：
  - `min-width: 761px and max-width: 1000px` → 两栏（收右栏）。**必须写 `min-width: 761px`**，否则会一起命中手机宽度，把单列改回 `180 + 剩余`，主栏只剩 200 出头。
  - `max-width: 760px` → 单列通铺 + 底部 tab。
  - `max-width: 1180px` → 私信会话列表收窄到 264，聊天区 730。

### 5.3 顶栏（56px）

| 元素 | 规格 |
|---|---|
| 高 | 56px（手机 48px），`rgba(255,255,255,.96)` + `backdrop-filter: blur(8px)` |
| logo | 34×34 圆角 10 的橙色渐变块 + 18px 粗体「饭圈」 |
| 搜索框 | 高 34、圆角 17、底色 `#f3f3f3`，聚焦变白 + 1px 橙色内阴影 |
| 铃铛 | 36×36 圆形按钮，hover 浅灰底，未读红点 15px |
| 头像胶囊 | 30px 头像 + 13px 昵称，hover 变橙 |

### 5.4 信息流卡片

```
┌─────────────────────────────────────────────┐
│ (44)  昵称                            ⋯     │  ← 举报在右上角小旗子
│       12 分钟前 · 已通过                    │
│ 正文 15.5px / 行高 1.72 / #333              │
│ ┌──┬──┐  图片 4px 缝，4 张自动 2×2，3 张三列 │
│ └──┴──┘                                     │
│ ─────────────────────────────────────────── │
│   ⇄ 转发      💬 评论      ♡ 赞            │
└─────────────────────────────────────────────┘
```

| 项 | 值 |
|---|---|
| 卡片 | 白底、圆角 8、`0 1px 2px rgba(0,0,0,.035)` 微投影、padding `14px 16px`、卡片间 10px |
| 头像 | 44×44 圆形，无描边（手机 40） |
| 昵称 | 15px / 600 / `#333`，hover 变橙 |
| 时间 | 12px / `#939393` |
| 正文 | 15.5px / 400 / 行高 1.72 |
| 话题 `#xx#` | `#ff8140`，hover 浅橙底 |
| @提到 | `#ff8140` |
| 图片 | 圆角 4、缝 4px、最大宽 460（桌面）、hover 透明度 94%、点击开灯箱 |
| 操作栏 | 灰色 13px 图标 + 数字，`space-between`，高 30，hover 浅灰底 |
| 点赞态 | 变红 `#ff5c5c` |
| 徽标 | 高 17、圆角 3、10.5px：待审 `#fff7e6/#d46b08`、通过 `#f6ffed/#389e0d`、驳回 `#fff1f0/#cf1322`、审核员 `#e6f4ff/#0958d9`、评优 `#fff1e9/#d4380d`、AI `#f2eeff/#5b48c0` |

### 5.5 发帖框

- 白卡片、无边框、正文 15.5px。
- 底部工具条：图片按钮 / `图片 0/9` chip / 字数 / AI 按钮 / 发布（橙色胶囊 36 高）。
- 桌面必须 `flex-wrap: nowrap` + 说明文字 `flex: 1 1 auto; min-width: 0`，否则「发布」被挤到第二行；手机上反而要隐藏两段说明文字。

### 5.6 个人主页（重点）

```
┌─────────────────────────────────────────┐
│██████████ 封面 148（橙金渐变 + 吉祥物水印）│
│ (76)  昵称                              │  ← 头像压在下沿，3px 白边
│       @username                         │
│  [编辑资料] [审核中心]                  │
│  简介文字 14px                          │
│  微博 128   关注 42   粉丝 1.2万   获赞 3.6万 │
│  2025 年 3 月加入                       │
├─────────────────────────────────────────┤
│  微博      相册                          │  ← 选中项下面一条 24px 橙线
└─────────────────────────────────────────┘
```

- 只有两个页签：**微博**（全部动态，本人的带审核状态）/ **相册**（把所有微博里的图摊成九宫格）。
- 切换页签只重画 `#profile-list`，**不重新拉接口**；状态在 `state.profileTab`。
- 换一个人看（或回自己主页）自动重置为「微博」，不会把上一个人的相册带过去。
- 按钮逻辑：陌生人 `已关注`（灰）/ `+ 关注`（橙）+ `私信`；本人 `编辑资料`（审核员多 `审核中心`），手机上多一个 `退出`（顶栏那个退出在手机上收起来了，否则挤）。
- 手机上按钮**单独占一行靠左排**——挤在同一行会把名字压成一字一行。

### 5.7 按钮

| 类 | 样式 |
|---|---|
| `.btn-primary` | 橙底白字、胶囊、36 高、14px / 500，hover `#f8622a` |
| `.btn-ghost` | 白底 1px `#e6e6e6` 边、胶囊、30 高、13px `#595959` |
| `.btn-follow` | 橙底白字胶囊 30 高；已关注变 `#f7f7f7` 灰底 |
| `.btn-follow.on` | 灰底 `#666`，hover 变红（暗示「取消」） |

### 5.8 图标与图片

- 全站**自绘内联 SVG**：`ICON_PATHS` 表 + `icon(name, cls)`，24×24、`stroke: currentColor`、`stroke-width: 2.3`。
- 界面**不用 emoji**（启动屏那个 🍳 是唯一的例外）。
- 7 张位图资源：`mascot.webp`（吉祥物）、`av-{egg,onigiri,ramen,tomato}.webp`（4 个头像）、`empty.webp`（空状态）、`cooking.webp`（做饭页）。

### 5.9 交互细节（踩过坑的）

- **卡片不是 `<a>`**：文档级 click 委托 → `tryOpenPost()`；`postIdAt()` 先 `closest('.post')` 再 `elementFromPoint` 兜底。`POST_SKIP` 里的元素（`a` / `button` / `[data-action]` / `[data-zoom]` / `.comment` / `.comments`）不触发跳转。
- **移动端点击**：卡片 hover 位移只能包在 `@media (hover:hover) and (pointer:fine)` 里。手机按下瞬间会触发 hover → 卡片挪 2px → WebView 判定点击落空（这就是「手机点帖子没反应」的元凶）。触摸反馈用 `:active { transform: scale(.994) }`。
- **弹窗锁滚动** `setModalLock()`：`html/body.modal-open` + 补 `body { padding-right }` 防抖动。
- **灯箱**：点图片开 `openLightbox(src, postId)`，里面有「看这条帖子的做法」按钮进详情。
- **横向溢出**：`input` 在 flex 行里必须 `min-width: 0`（默认 `min-width: auto` ≈ 209px 不收缩，会把旁边按钮顶出卡片）。
- **居中容器别用** `display: grid; place-items: center`——隐式轨道会按内容 `max-content` 撑大，子元素 `width: 100%` 跟着变宽（登录页曾因此 390 屏溢出 43px）。用 flex 或 `grid-template-columns: minmax(0, 1fr)`，并给卡片 `min-width: 0`。

---

## 六、移动端与安卓 App

### 6.1 手机端骨架

```
┌─────────────────────────── 48px 顶栏 ───────────────┐
│ logo  搜索框                          🔔消息 头像   │
├─────────────────────────────────────────────────────┤
│                    内容（通铺，无边距）               │
│  卡片之间 8px 灰缝（#f2f2f2 画布透出来）             │
├─────────────────────────────────────────────────────┤
│  首页    发现    ➕    消息    我        52px + 安全区 │
└─────────────────────────────────────────────────────┘
```

- 顶栏 48px；底部 tab 52px + `env(safe-area-inset-bottom)`。
- 五个 tab：首页 / 发现 / **发布（橙色圆形 +，34px）** / 消息（未读红点）/ 我。
- `.col-left` 和 `.col-right` 整块隐藏，导航全交给底部 tab；审核中心入口挪进「我」页。
- 卡片通铺：圆角 0、无投影，靠 8px 灰缝分块（贴近原生 App 的观感）。
- 主页封面 132、头像 68、页签 42。

### 6.2 键盘与视口（踩了三次的坑）

1. **`100dvh` 在键盘弹起时不缩**（布局视口不变，只有可见区变小）→ 用 `visualViewport.height` 才是真正看得见的高度。
2. `syncViewportVar()` 监听 `visualViewport` 的 resize/scroll + orientationchange，把高度写进 CSS 变量 `--fq-vh`。
3. **凡是「视口高 − 常数」的布局，常数就是未来的 bug**。聊天框上方那 190px 留白写死过一次，机型/系统字号/工具栏任一不同就偏高，输入框正好只露一半。现在 `syncMsgTop()` **直接量** `.msg-page` 的真实顶边写进 `--fq-msg-top`，`ResizeObserver` 盯住顶栏和导航尺寸变化后重测。
4. viewport meta 带 `interactive-widget=resizes-content`（安卓 Chrome 弹键盘缩布局视口）。
5. 输入框字号/行高写死（15px / 1.45）+ `text-size-adjust: 100%`，否则安卓「字体放大」会把字撑出 44 高的框。

### 6.3 安卓 App

| 项 | 值 |
|---|---|
| 形态 | WebView 壳 + **离线包**（`assets/www/` 是 `public/` 的副本） |
| 包名 / 版本 | `com.fanqvan.app` / versionCode 9、versionName 1.8 |
| 最低系统 | `minSdkVersion 16`（Android 4.1） |
| targetSdk | 34 |
| 签名 | v1 + v2 + v3，证书 `fanqvan.jks` |
| 打包 | `.workbuddy/android/build.sh`（aapt2 + javac + d8 + 自写 merge + 自写 Signer） |

**关键约束**：
- 页面 URL 仍是线上域名，所以 Cookie 和上传零改动——离线包只是把静态文件塞进包里，接口还是走网络。
- **改网页必须重打包**：App 加载的是包里的离线副本，不是线上文件。
- 安卓 11+ 对 `targetSdk ≥ 30` 的包要求 `resources.arsc` 不压缩且 4 字节对齐，不满足会以「应用与手机不兼容」拒装。`merge_apk.py` 手拼 zip 做对齐，`build.sh` 签名后复检。
- 内核低于 Chrome 70 时不再硬加载（会白屏），改显示原生提示页，给「去应用商店更新 Android System WebView」和「用浏览器打开」两个出口。
- 主题分两份：`res/values/styles.xml` 用 `Theme.Holo`（API 11+），`res/values-v21/styles.xml` 用 Material（5.0+）。只改 minSdk 不拆主题，4.4 上会 `Resources$NotFoundException` 直接崩。

---

## 七、约束与取舍

**有意为之的取舍**

| 取舍 | 理由 |
|---|---|
| JSON 文件而不是数据库 | 单机、数据量小（万级）、零运维；全量在内存里，读是 O(1) |
| 全量重绘而不是虚拟 DOM | 页面元素就几百个，重绘 < 16ms；换来代码少一个量级 |
| 手写 if 串而不是路由框架 | 接口 50 多个，一眼能搜到；缺点是新增要自己记得加门禁（已有统一门禁兜底） |
| 单进程而不是集群 | 状态全在内存（会话、限流表、画像、AI 缓存），多进程要引入共享存储 |
| 界面不用 emoji | 自绘 SVG 跨平台一致，不依赖系统字体 |

**已知限制**

- 单进程 = 单点。进程挂了整站不可用；`enterDoor` + `overloaded` 只是延缓，不是高可用。
- `db.json` 全量写盘，数据到几十万条会明显变慢。真到那一步要换 SQLite。
- 自增 `id` 可枚举（红队 P4，明确暂不做：用户上百再说）。
- 平台 CDN（EdgeOne）对静态资源从不缓存，每次回源；回源链路偶发 10~20 秒延迟，代码层已做到 gzip + 强缓存 + 关键路径并行，剩下的只能靠反代（`deploy/cloudflare-worker-proxy.js` 就绪未启用）。
- 注册接口仍会泄露「用户名是否已存在」（红队判定边际价值低，不做）。

**环境变量**

| 变量 | 作用 |
|---|---|
| `PORT` | 端口，默认 3000 |
| `FQ_DB` | 数据库路径，默认 `data/db.json`（测试用临时库） |
| `FQ_CAPTCHA` | `off` 跳过验证码 / `debug` 响应带答案（只给测试脚本） |
| `FQ_ADMIN_PASSWORD` / `FQ_REVIEWER_PASSWORD` | 首次建库时的初始口令 |
| `FQ_TRUST_PROXY` / `FQ_IP_HEADER` | 真实 IP 取值方式 |
| `FQ_SITE_HOSTS` | CSRF 允许的站点 host（逗号分隔） |
| `FQ_AI_*` | 模型 / key / base / 超时 / 日限额 / 是否允许本地 |

---

*文档随代码更新。改功能时顺手改这里，别让它变成小说。*
