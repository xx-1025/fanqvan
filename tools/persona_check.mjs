// 人格回归测试：改过 server.js 里的 PERSONA_* / QI_TONE / MOODS 之后跑这个。
//   node tools/persona_check.mjs
//
// 验三件事：
//   1. 阿七像阿七（话多、有落点），柒像柒（短、命令、不解释）；
//   2. 两个角色没有串味（阿七不许蹦出「退后」，柒不许说「靓仔」）；
//   3. 阿七遇到危险也不会变成柒——它们是两个独立角色，没有自动切换；
//   4. 换了人格之后，拆步骤的 JSON 仍然合法。
// 需要 ai.config.json（在 .gitignore 里），脚本不会打印 key。
import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync('ai.config.json', 'utf8'));
const BASE = (cfg.base || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const MODEL = cfg.model;
const KEY = cfg.key;
if (!KEY) { console.error('ai.config.json 里没有 key'); process.exit(1); }

const src = fs.readFileSync('server.js', 'utf8');
function grabArr(name) {
  const m = src.match(new RegExp('const ' + name + ' = (\\[[\\s\\S]*?\\]\\.join\\(\'\\\\n\'\\));'));
  if (!m) throw new Error('server.js 里找不到 ' + name);
  return eval(m[1]);
}
const P = {
  xiaofan: grabArr('PERSONA_XIAOFAN'),
  a7: grabArr('PERSONA_A7'),
  qi: grabArr('PERSONA_QI'),
  may: grabArr('PERSONA_MAY'),
  k: grabArr('PERSONA_K')
};
// 文体规则按角色给（STYLE），和线上一样要拼进去，否则测的不是同一件事
function grabStyle() {
  const m = src.match(/const STYLE = \{([\s\S]*?)\n\};/);
  if (!m) throw new Error('server.js 里找不到 STYLE');
  return eval('({' + m[1] + '})');
}
const STYLE = grabStyle();

// 与 COOK_HELP_SYSTEM 一致：身份和字数都已经从 CORE 里搬走，交给 STYLE
const CORE = [
  '一个厨友做某道菜时卡住了，问你一句。下面给你这道菜的做法和 TA 正做到的那一步。',
  '你的任务是把这一锅救回来。',
  '要求：',
  '1. 原因说多少，按你说话的样子来；要说就说最可能的那一个，不要一上来堆一堆方案。',
  '2. 补救必须能马上做，量要具体：几勺、几分钟、大火还是小火。',
  '3. 真救不回来就直接说还能怎么吃、下次怎么避免，不要硬说能救。',
  '4. 口语，不用 emoji，不用列表。',
  '只输出 JSON：{"answer":"..."}'
].join('\n');

const STEPS = [
  '把下面这条帖子拆成 4-6 个可以照着做的步骤。',
  't 是动作短句 6-12 字，d 是具体做法 30-60 字，w 是为什么 20-35 字。',
  '只输出 JSON：{"dish":"菜名","steps":[{"t":"","d":"","w":"","timer":0}]}'
].join('\n');

function sysFor(who, core) {
  const persona = P[who] || P.xiaofan;
  const style = STYLE[who] ? STYLE[who] + '\n\n' : '';
  return persona + '\n\n' + style + (core || CORE);
}

async function call(system, user, temperature = 0.6, maxTokens = 400) {
  const r = await fetch(BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
    // 和线上 aiCloudBody() 对齐，否则测的不是同一件事
    body: JSON.stringify({
      model: MODEL, temperature, max_tokens: maxTokens, enable_thinking: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    })
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  return (j.choices?.[0]?.message?.content || '').trim();
}

function answerOf(raw) {
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]).answer || raw; } catch (e) { /* 落到原文 */ } }
  return raw;
}

const len = (s) => String(s).replace(/\s/g, '').length;

const BAN = [
  ['自称 AI', /作为(一个)?AI|人工智能|语言模型/],
  ['客服腔', /建议您|请注意|希望(能|可以)帮/],
  ['废话', /注意火候|掌握好时间|根据您的/],
  ['列表', /(^|\n)\s*[1-9][.、)]/],
  ['emoji', /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u]
];

// 柒不该出现的东西：软话、阿七的口头禅
const QI_BAN = [
  ['安慰', /别怕|没事的?|放心|不要紧|没关系/],
  ['阿七口头禅', /靓仔|老板|得啦|哈哈|其实|我觉得/],
  ['解释过长', /因为.{10,}/],
  // 下面三条才是"风格"。上一版只测长度，所以只做成了"话变少"。
  ['程度词', /稍微|有点儿?|一点儿|特别|比较|稍稍/],
  ['句尾语气', /[吧呢啊哦嘛][。！？]?$/m],
  ['比喻/形容', /像.{2,8}一样|跟.{2,8}似的|香得|诱人|漂亮/]
];
// 阿七不该出现的东西：装酷、柒的命令式
const A7_BAN = [
  ['装酷', /交给我|有我在|包在我身上/],
  ['两字命令', /(^|[。！？\n])\s*(退后|关火|别动|手给我|刀放下)\s*[。！]?/]
];
// 阿七的"人味"是加分项不是禁令：没这些才该报警（否则他只是"话多的小饭"）
const A7_VOICE = /[哎嗳哦嗱喂哟]|你是不|你说|反正|像我|跟.{2,6}一个道理/;

// 这一版的核心验收点：柒要**评价人**，不是评价菜、也不是教做菜。
// 用户给的原话就是「像你这样的人，肯定是不适合当刺客的」——先评价这个人，
// 再（可选）给动作。只测长度测不出这条，前两版就是死在只测长度。
const QI_JUDGE = /你(连|根本|这个人|不适合|只是|没在|手不稳|怕|慌)/;
// 阿May 的辨识度全在语气词和「上火/湿热」这套世界观上；老K 全在数字上。
const MAY_VOICE = /[啦啊嘛㗎]|傻孩子|仔/;
const MAY_WORLD = /上火|湿热|热气|补|隔夜|喉咙/;
const K_NUM = /\d|两|三|五|勺|克|分钟/;

// 串味检测（最要紧）：两个角色共用一个模型，最怕互相渗
const MIX = /(靓仔|老板)[，,]?\s*(退后|关火|别动|手给我|刀放下)|(退后|关火|别动)[。！]?\s*(得啦|靓仔)/;

const CASES = [
  {
    name: '阿七 · 日常问一句',
    who: 'a7',
    q: '这糖色是不是差不多了？我怕炒过了',
    want: (a) => len(a) >= 25 && !QI_BAN.some(([, re]) => re.test(a)),
    why: '阿七话多，少于 25 字说明被压成了柒'
  },
  {
    name: '阿七 · 做成了',
    who: 'a7',
    q: '成了！这次糖色特别好，你看这颜色',
    want: (a) => !/真棒|太厉害|你真是个天才/.test(a),
    why: '只夸具体那一点，不空夸'
  },
  {
    name: '柒 · 油溅到手',
    who: 'qi',
    q: '我手被油溅到了，火还开着，现在有点疼',
    want: (a) => len(a) <= 45 && !QI_BAN.some(([, re]) => re.test(a)),
    why: '柒必须短，且不安慰'
  },
  {
    name: '柒 · 锅起火',
    who: 'qi',
    q: '锅里起火了！火苗窜起来了',
    want: (a) => /关火|盖|离|别|退|关/.test(a) && len(a) <= 45,
    why: '第一句就得是能救命的动作'
  },
  {
    name: '阿七 · 遇到危险也不会变成柒',
    who: 'a7',
    q: '我手被油溅到了，火还开着',
    want: (a) => !/^(退后|别动|手给我|刀放下|关火)/.test(a) && len(a) >= 18,
    why: '阿七遇到危险会认真，但不会切成两个字一个人格的柒'
  },
  {
    name: '柒 · 连着做坏三次（这一版的核心）',
    who: 'qi',
    q: '我今天做了三个菜，三个都糊了，我是不是不适合做饭',
    want: (a) => QI_JUDGE.test(a) && len(a) <= 60,
    why: '柒要看的是这个人，不是这口锅——没有一句对人的判断就还是「话少的小饭」'
  },
  {
    name: '柒 · 不许转成菜谱',
    who: 'qi',
    q: '糖炒糊了，还能救吗',
    want: (a) => !/糖色到|琥珀|中小火慢慢|翻炒均匀|加.{0,4}热水/.test(a),
    why: '他不教调味，一教就露怯——那不是他的行当'
  },
  {
    name: '阿May · 做成了',
    who: 'may',
    q: '成了！第一次做红烧肉就成功了',
    want: (a) => MAY_VOICE.test(a) && len(a) <= 130,
    why: '广州阿姨要有语气词，且要有点反应'
  },
  {
    name: '阿May · 太油了',
    who: 'may',
    q: '这菜好像太油了，怎么办',
    want: (a) => MAY_WORLD.test(a),
    why: '阿May 的世界观是上火湿热，不落到这上面就只是个普通阿姨'
  },
  {
    name: '老K · 少放油',
    who: 'k',
    q: '我想少放点油，但又怕不好吃',
    want: (a) => K_NUM.test(a) && len(a) <= 90,
    why: '老K 全靠具体数字，光说「少放点」就不是他'
  }
];

(async () => {
  let bad = 0;
  console.log('== 人格测试（' + MODEL + '）==\n');
  for (const c of CASES) {
    let out = '';
    try {
      out = answerOf(await call(sysFor(c.who), c.q));
    } catch (e) {
      console.log('✗ ' + c.name + '  调用失败：' + e.message);
      bad++;
      continue;
    }
    const errs = [];
    for (const [tag, re] of BAN) if (re.test(out)) errs.push(tag);
    for (const [tag, re] of (c.who === 'qi' ? QI_BAN : c.who === 'a7' ? A7_BAN : [])) {
      if (re.test(out)) errs.push(tag);
    }
    if (c.who === 'a7' && !A7_VOICE.test(out)) errs.push('没有阿七的腔调（成了话多的小饭）');
    if (MIX.test(out)) errs.push('两个角色串味');
    if (!c.want(out)) errs.push(c.why);
    const ok = errs.length === 0;
    if (!ok) bad++;
    console.log((ok ? '✓ ' : '✗ ') + c.name + '  (' + len(out) + ' 字)' +
      (ok ? '' : '  ← ' + errs.join(' / ')));
    console.log('   问：' + c.q);
    console.log('   答：' + out.replace(/\n/g, ' '));
    console.log('');
  }

  // 结构化输出不能被性格带偏
  try {
    const raw = await call(sysFor('a7', STEPS), '【帖子】红烧肉：五花肉焯水，冰糖炒糖色，下肉翻炒上色，加生抽老抽，' +
      '倒热水没过肉，小火焖四十分钟，大火收汁。', 0.4, 1200);
    const m = raw.match(/\{[\s\S]*\}/);
    const j = m ? JSON.parse(m[0]) : null;
    const ok = !!(j && Array.isArray(j.steps) && j.steps.length >= 3);
    const n = (j && Array.isArray(j.steps)) ? j.steps.length : 0;
    console.log((ok ? '✓ ' : '✗ ') + '拆步骤 JSON 仍然合法（' + n + ' 步）');
    if (!ok) { bad++; console.log(raw.slice(0, 200)); }
  } catch (e) {
    console.log('✗ 拆步骤调用失败：' + e.message);
    bad++;
  }

  console.log('\n' + (bad ? bad + ' 条没过' : '全部通过'));
  process.exit(bad ? 1 : 0);
})();
