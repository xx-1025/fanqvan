# 饭圈 · fanqvan

**一个会陪着把菜做完的美食社区。**

微博形态的美食社区 + 一个站在灶台边的 AI 陪做助手：把一条菜谱帖拆成能照着做的步骤、念给你听、你拍张照它看看火候、你走神的时候它替你盯着锅。

`Node 18+` · `零第三方依赖` · `约 2 万行手写代码` · `48 个接口` · `独立开发`

> **线上试用**：https://8810a05ca2994d829f9c56a36bea7c58.app.workbuddy.host/?sharecode=MDRLHJMI34
> 必须带 `?sharecode=`，裸域名会被网关拦成 403（平台行为，不是故障）。手机浏览器直接打开。

<table>
<tr>
<td align="center"><img src="docs/img/ui-1-feed.png" width="230"><br><sub>做饭模式：菜名、第几步、倒计时</sub></td>
<td align="center"><img src="docs/img/ui-2-steps.png" width="230"><br><sub>AI 把帖子拆成 3 步</sub></td>
<td align="center"><img src="docs/img/ui-3-moments.png" width="230"><br><sub>成品发进饭圈</sub></td>
</tr>
</table>

<sub>界面示意，实际以线上版本为准。</sub>

---

## 它想解决什么

新手做菜卡在三件事上：菜谱是给人「读」的，不是给人「照着做」的——步骤太粗、时间没概念、火候没人看着。
饭圈的做法是把这三件事拆开，每件交给一个具体的东西：

| 卡在哪 | 饭圈怎么接 |
|---|---|
| 菜谱看不懂、不知道从哪下手 | **AI 拆步骤**：任意一条帖子，一键拆成「打蛋 → 倒油 → 下锅」这种动作级步骤，带时间，一步一屏 |
| 手上有油，没空看手机 | **念给你听**：每一步有语音，手上忙的时候不用盯屏 |
| 不知道熟没熟、糊没糊 | **拍给我看 / 盯锅**：拍一张，它说看见什么；做饭模式里每几秒取一帧，替你盯颜色和烟 |

社区那一半是常规的：发帖、关注、点赞、评论、收藏、通知、私信、话题、活动、审核队列。但它不是装饰——**拆步骤的原料就是社区里的帖子**，没人发菜谱，助手就没东西可拆。

## 陪做这件事，我们做得多认真

AI 陪做在同类产品里通常是「一个聊天框 + 一句鼓励」。这里刻意反着做：**它有形象、有音色、有脾气，而且你看得见它在动。**

- **七个角色，各自独立**：小饭（后厨）、阿七（理发师）、阿骏（外卖骑手）、阿焰（焰术师）、柒（刺客）、阿May（广州阿姨）、老K（夜宵摊）。每个角色来自**另一个行当**，用自己那行的标准看你做饭——柒不教你炒糖色，他评价的是「你这个人行不行」。换角色是换整套：台词、音色、立绘、开场白。
- **角色会动**：小饭会转剪刀、阿骏是 121 帧透明序列动画（点一下播一遍 15 秒）、阿焰会放火。这些是逐帧抠像做的，不是 GIF 贴图。
- **情绪由服务端算，不让模型自己演**：用户说「糊了」→ 判 `urgent` → 第一句必须给动作、第二句才说原因。判错的情绪比没有情绪更出戏。
- **人格写成规则，不写形容词**。写「要温暖幽默」只会得到一个客服化的温暖。细节见 [docs/ai-persona.md](docs/ai-persona.md)。

## 技术上的几个选择

**零依赖不是洁癖，是这台机器的现实。** 整个后端只 `require` 了 Node 内置的 6 个模块（`http/fs/path/crypto/zlib/perf_hooks`），前端是原生 hash 路由 SPA，没有框架、没有构建步骤、没有 `node_modules`。`git clone` 完 `npm start` 就能跑，不下载任何东西。代价是所有轮子都要自己造——静态资源 gzip、ETag、限流桶、CSRF、原子写文件，都在这 7000 行里。

**数据就是一个 JSON 文件。** `data/db.json`，写入走「临时文件 + rename」保证原子性，另有一层内存缓存和定时落盘。12 个用户、几百条帖子这个量级，SQLite 都嫌重。

**AI 输出不走 SDK，走「花括号配对」。** 提示词写死「只输出一个对象」，解析时不用 `JSON.parse` 直接吞——新模型经常在正确 JSON 后面继续输出几段解释，`JSON.parse` 当场炸。改成逐段配对花括号取第一个完整对象，换模型不用改代码。

**看锅是图片帧，不是视频流。** 浏览器端每几秒从视频/摄像头抓一帧 base64 扔给视觉模型，服务端带情绪状态和上一次的判断，让它只说「变化」，不复读画面。视频流的带宽和端侧算力，手机端扛不住。

**安全和功能一样是手写的。** 所有站内接口统一走白名单门禁（只有登录/注册/图形验证码几个口子开着，**新接口默认就是关的**，不会漏写 `if (!me)`）；会话走 HttpOnly Cookie，写操作校验 Origin；限流按真实 IP，带用户枚举检测，触发就记进 `/ops` 安全台并可一键封 IP。我们还自己做了两轮红队自测，报告在 [docs/pentest-round2.md](docs/pentest-round2.md)。

## 跑起来

```bash
git clone git@github.com:xx-1025/fanqvan.git
cd fanqvan
npm start          # 等价于 node server.js，默认 3000 端口
```

打开 http://localhost:3000 。首次启动会自动生成 `data/db.json` 并灌入演示数据：4 个普通账号（老张头、小美厨房、美食猎人、林小厨，密码统一 `123456`）可以直接登录看效果；`admin` / `reviewer` 的口令随机生成、只在首次启动时打印一次（也可以用 `FQ_ADMIN_PASSWORD` 自己指定）。

想换端口 / 换库：

```bash
PORT=3210 FQ_DB=.tmp/dev.json npm start
```

**AI 功能默认不可用**，需要配一个兼容 OpenAI 协议的模型服务（本项目用阿里云百炼的通义千问）：

```bash
FQ_AI_BASE=https://.../compatible-mode/v1 \
FQ_AI_KEY=sk-xxx \
FQ_AI_MODEL=qwen3.8-max-0902 \
npm start
```

也可以写在 `ai.config.json` 或 `.env` 里（两者都不入库）。**没有 key 的时候社区功能全部正常，只是四个 AI 场景会提示未开通**——不会白屏、不会降级成假数据。

## 目录

```
server.js              后端全部逻辑：路由、鉴权、安全、AI 编排（约 7200 行）
public/
  index.html           只有 #app 一个容器 + 启动屏
  app.js               单文件 SPA（约 6900 行）：路由、渲染、交互
  style.css            全部样式（约 5800 行），含深色模式
  assets/              立绘、帧序列、头像框、音色
  intro/               项目介绍页
docs/
  architecture.md      技术框架 / 数据模型 / 接口清单 / UI 设计
  ai-persona.md        陪做人格的工程做法（为什么不能写形容词）
  proposal.md          项目申报内容
  security-hardening.md  安全加固说明
  pentest-round2.md    第二轮红队自测报告（问题均已修复）
  account-exposure.md  账号信息暴露自测报告
  direction.md         方向判断与后续路线（定位 / 收入结构 / 能力盘点 / 风险）
tools/                 抠图 / 帧序列 / 展板生成等一次性脚本
data/                  运行期数据（不入库，首次启动自动生成）
```

## 已知边界

- **单进程、单机、JSON 存储**：撑得住一个班/一个学校，撑不住十万用户。要上量得换数据库和拆服务，这版是有意不做。
- **AI 是云的**：断网就只剩社区。端侧小模型（ESP32 那一套）是下一步想试的方向，现在没做。
- **Android 端是 WebView 壳**：复用同一套前端，加离线包和版本一致性检查；APK 未入库（1.4MB/版，随部署上传）。
- **用户量一大就该换 `publicId`**：现在自增 id，枚举风险靠检测和封禁兜着，上百用户再重构。
- **没有开源许可证**：默认保留所有权利。要引用、复用或转载，请先联系作者。

## 关于这个仓库

独立开发：产品、设计、后端、前端、Android 端、部署与安全加固。设备和环境都是自己的，所以也顺手把开发过程的取舍写进了 `docs/`——包括做得不好的地方。

开发日志见 [CHANGELOG.md](CHANGELOG.md)（很长，按版本倒序）。

---

### English summary

**fanqvan** is a Weibo-style cooking community with an AI sous-chef that sits next to your stove. It turns any recipe post into step-by-step, hands-free instructions read aloud; you can photograph your pan and it tells you what it sees; in cooking mode it samples frames every few seconds to watch the heat for you.

Built with **zero third-party dependencies** — plain Node `http` + a single JSON file + a framework-free hash-router SPA (~20k lines, all hand-written). The AI layer talks to any OpenAI-compatible endpoint (we use Alibaba Cloud's Qwen) with hand-rolled request handling and a brace-matching JSON parser, because new models keep appending prose after valid JSON. Seven distinct chef personas, each with its own voice, sprite animation and personality rules.
