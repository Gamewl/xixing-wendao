#!/usr/bin/env node
/**
 * 18 · 打斗表现矩阵生成器
 *
 * 读取并交叉校验：
 *   config/anims.json、config/combat_presentation.json、config/enemy_presentation.json、
 *   config/enemies.json、config/skills_rpg.json、config/treasures.json、config/divine_arts.json、
 *   config/equipment.json、config/combat_forms.json、config/audio_manifest.json
 * 以及共享类型 src/domain/rpg/presentationTypes.ts（用于解析 FX_SHAPES / REACTION_KINDS 等锁定枚举）。
 *
 * 用法：
 *   node scripts/build-combat-matrix.mjs          校验全部配置；通过后生成 docs/18_打斗表现矩阵.md
 *   node scripts/build-combat-matrix.mjs --check  仅校验，不写文件（退出码 0=通过，1=存在缺失/引用/唯一性错误）
 *
 * 设计口径：
 *   - 命中帧：我方 active 条目 = entry.windup.duration；普攻/角色动作 = anims.motions[motion].windup.duration；
 *     多段末段 = 首段 + (hits - 1) × staggerMs（缺省 90ms）。
 *   - 输出完全由配置决定，不含时间戳/随机数，重复运行结果逐字节一致。
 *   - 只写 docs/18_打斗表现矩阵.md；--check 模式下不写任何文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_ONLY = process.argv.includes('--check');
const OUT_FILE = path.join(ROOT, 'docs', '18_打斗表现矩阵.md');
const TYPES_FILE = path.join(ROOT, 'src', 'domain', 'rpg', 'presentationTypes.ts');

// ── 锁定口径（来自 docs/18 §2.2/§2.3/§3 与任务清单） ─────────────────────────
const EXPECTED_PARTY = ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing'];
const PARTY_ATK_PREFIX = { 'tang-sanzang': 'tang', 'sun-wukong': 'wukong', bailongma: 'bailongma', 'zhu-bajie': 'bajie', 'sha-wujing': 'shaseng' };
const PARTY_ACTIONS = ['defend', 'cast', 'hurt', 'guard', 'dodge', 'victory', 'down', 'revive'];
const PARTY_ACTION_LABELS = { defend: '防御', cast: '施法', hurt: '受击', guard: '格挡', dodge: '闪避', victory: '胜利', down: '倒地', revive: '复活' };
const ENEMY_ARCHETYPE_FALLBACK = ['human', 'demon', 'beast', 'dragon', 'bird', 'tree', 'insect', 'snake', 'undead', 'celestial', 'spirit'];
const REACTION_FALLBACK = ['hit', 'critical', 'partial-block', 'perfect-block', 'dodge', 'shield', 'heal', 'revive', 'burn', 'stun', 'seal', 'attackUp', 'attackDown', 'defenseUp', 'guard', 'counter', 'ko-enemy', 'ko-party', 'captured', 'miss', 'countered', 'immune', 'buff', 'debuff', 'reveal', 'purify', 'victory', 'defeat', 'fled'];
const ELEMENT_FALLBACK = ['gold', 'fire', 'water', 'wind', 'dark', 'wood', 'spirit', 'neutral'];
const THEME_FALLBACK = ['ink', 'river', 'forest', 'fire', 'wind', 'gold', 'cloud', 'spirit'];
const FX_SHAPE_FALLBACK = ['slash-arc', 'thrust-streak', 'sweep-arc', 'spin-ring', 'smash', 'impact-star', 'ring-pulse', 'flame', 'water-wave', 'wind-lines', 'gold-cloud', 'dark-mist', 'seal-ring', 'heal-plus', 'shield-bubble', 'revive-rays', 'stun-stars', 'burn-flames', 'roots', 'claw-rake', 'feather-burst', 'lightning', 'orbs', 'dissolve', 'lotus', 'eye', 'bell', 'bag', 'mirror', 'gourd', 'rope', 'fan', 'staff', 'rake', 'crescent', 'sigil', 'flash', 'dust', 'sparkle', 'aura', 'pillar', 'blade-storm', 'barrier'];
const TARGET_MODE_FALLBACK = ['enemy', 'all-enemies', 'self', 'party', 'lowest', 'ally', 'fallen', 'none'];

const OUR_SIG_IDS = ['jingubang-fa', 'shenwai-shenfa', 'qishier-bian', 'dingshen-fa', 'jiuchi-hengpa', 'daoda-yipa', 'sanshiliu-bian', 'jinguzhou', 'duoxin-jing', 'duwang-zhenyan', 'jiasha-huti', 'xiangyao-pibo', 'xiangyao-hengjiang', 'juanlian-hufa', 'hualong-huzhu', 'yinzong-chongzhen', 'gonge-feidao', 'bishui-fa', 'shuishe-dun', 'longma-lingyao', 'jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'yangzhi-yujingping', 'huangjin-sheng', 'zhaoyao-jing', 'zijin-ling', 'renzhong-dai', 'jinnao', 'qixing-jian', 'heiying-qiang', 'huojian-qiang', 'jiuban-chitong-chui', 'panlong-guaizhang', 'huntie-gun', 'yinyang-erqi-ping', 'daoyao-chu', 'suixin-tieguan-bing', 'fatian-xiangdi', 'santou-liubi', 'jiuming-haomao', 'pantao', 'renshen-guo'];
// 变化形态（issue #4 / docs/31 §4）：combat_forms.json 七形态，表现条目 id=form-<formId>，签名音 sig-form-<formId>。
const FORM_IDS = ['wukong-sparrow', 'wukong-fish', 'wukong-temple', 'wukong-bug', 'wukong-fake-ox', 'bajie-boar', 'bajie-rock'];
const ENEMY_SKILL_SLUGS = {
  三昧神风: 'sanmei-shenfeng',
  三昧真火: 'sanmei-zhenhuo',
  金刚琢收兵: 'jingang-zhuo',
  分身棍法: 'fenshen-gunfa',
  魔躯横扫: 'moqu-hengsao',
  人种袋: 'renzhong-dai',
  紫金铃: 'zijin-ling',
  吞人: 'tunren',
  卷鼻: 'juanbi',
  双翅席卷: 'shuangchi-xijuan',
  九口擒人: 'jiukou-qinren',
  轻慢之障: 'qingman-zhizhang',
  妄念幻象: 'wangnian-huanxiang',
  虎扑: 'hupu',
  虎噬: 'hushi',
  伏击: 'fuji',
  黑缨枪: 'heiying-qiang',
  化风遁: 'huafeng-dun',
  点钢叉: 'diangang-cha',
  白骨爪: 'baigu-zhua',
  怨气缠身: 'yuanqi-chanshen',
  黑眼定身法: 'heiyan-dingshenfa',
  蘸钢刀: 'zhangang-dao',
  羊脂玉净瓶: 'yangzhi-yujingping',
  七星剑: 'qixing-jian',
  老君芭蕉扇: 'laojun-bajiaoshan',
  紫金红葫芦: 'zijin-honghulu',
  移山倒海: 'yishan-daohai',
  钢刀: 'gang-dao',
  火尖枪: 'huojian-qiang',
  烈火浓烟: 'liehuo-nongyan',
  竹节钢鞭: 'zhujie-gangbian',
  黑水翻波: 'heishui-fanbo',
  五雷法: 'wulei-fa',
  云梯显圣: 'yunti-xiansheng',
  隔板猜枚: 'geban-caimei',
  九瓣赤铜锤: 'jiuban-chitongchui',
  寒风大雪: 'hanfeng-daxue',
  青牛冲撞: 'qingniu-chongzhuang',
  如意金钩: 'ruyi-jingou',
  落胎泉水击: 'luotai-quanshuiji',
  倒马毒桩: 'daoma-duzhuang',
  三股钢叉: 'sangu-gangcha',
  六耳聆音: 'liuer-lingyin',
  铁杆兵·乱棒: 'tiegan-luanbang',
  芭蕉扇·挥扇: 'bajiaoshan-huishan',
  青锋双剑: 'qingfeng-shuangjian',
  混铁棍: 'huntie-gun',
  白牛巨角: 'bainiu-jujiao',
  九头齐攻: 'jiutou-qigong',
  月牙铲: 'yueya-chan',
  木仙诗会: 'muxian-shihui',
  缠根: 'chan-gen',
  狼牙棒: 'langya-bang',
  金铙合罩: 'jinnao-hezhao',
  吞吸: 'tunxi',
  盘绞: 'panjiao',
  紫金铃·烟: 'zijinling-yan',
  紫金铃·沙: 'zijinling-sha',
  金毛犼扑击: 'jinmaohou-puji',
  丝绳缠缚: 'sisheng-chanfu',
  蛛网困敌: 'zhuwang-kundi',
  千眼金光: 'qianyan-jinguang',
  蜈蚣毒: 'wugong-du',
  长枪: 'changqiang',
  阴阳二气瓶: 'yinyang-erqiping',
  方天戟: 'fangtian-ji',
  蟠龙拐杖: 'panlong-guaizhang',
  寒光遁: 'hanguang-dun',
  双剑: 'shuang-jian',
  遗鞋计: 'yixie-ji',
  拿云手: 'nayun-shou',
  分瓣梅花计: 'fenban-meihuaji',
  四明铲: 'siming-chan',
  设会窃兵: 'shehui-qiebing',
  九灵圣爪: 'jiuling-shengzhao',
  三犀合击: 'sanxi-heji',
  假佛盗油: 'jafo-daoyou',
  捣药杵: 'daoyao-chu',
  假公主·抛绣球: 'jiagongzhu-paoxiuqiu',
};
const EXPECTED_ENEMY_SKILLS = Object.keys(ENEMY_SKILL_SLUGS);
const ENEMY_SKILL_COUNT = EXPECTED_ENEMY_SKILLS.length; // 80（既有 11 + issue #4 M3 新增 69）
const COMBAT_SFX_TOTAL = 20 + 11 + 43 + 7 + ENEMY_SKILL_COUNT + 25 + 4; // 190
const FORM_SFX_TOTAL = 19; // V2.4.4：收形 1 + 形态普攻 7 + 形态招式 11（与 combatSfx 分表）
const SIGIL_TOTAL = 43 + ENEMY_SKILL_COUNT + 7 + 12; // 142
const BURST_TOTAL = 43 + ENEMY_SKILL_COUNT + 7; // 130（我方 43 + 敌方 80 + 形态 7）
const COMBAT_SFX_UTILITY = ['combat2-cast', 'combat2-enemy-cast', 'combat2-whoosh', 'combat2-hit', 'combat2-hurt-ally', 'combat2-hurt-enemy', 'combat2-block', 'combat2-perfect-block', 'combat2-dodge', 'combat2-shield', 'combat2-heal', 'combat2-revive', 'combat2-burn', 'combat2-stun', 'combat2-seal', 'combat2-buff', 'combat2-debuff', 'combat2-guard', 'combat2-defend', 'combat2-counter', 'combat2-miss', 'combat2-death-enemy', 'combat2-death-ally', 'combat2-captured', 'combat2-boss-ult'];
const NEW_BOSS_ENTER_IDS = ['boss-honghai-er-enter', 'boss-huangmei-enter', 'boss-saitaisui-enter', 'boss-jiuling-enter'];
const EXPECTED_BOSSES = ['黄风怪', '白骨精', '红孩儿', '青牛精', '六耳猕猴', '牛魔王', '黄眉怪', '赛太岁', '青狮精', '白象精', '大鹏金翅雕', '九灵元圣'];
const BOSS_ARCHETYPES = { 黄风怪: 'beast', 白骨精: 'undead', 红孩儿: 'demon', 青牛精: 'beast', 六耳猕猴: 'beast', 牛魔王: 'beast', 黄眉怪: 'demon', 赛太岁: 'beast', 青狮精: 'beast', 白象精: 'beast', 大鹏金翅雕: 'bird', 九灵元圣: 'beast' };
const EXISTING_BOSS_ENTER = { 黄风怪: 'boss-huangfeng-enter', 白骨精: 'boss-baigu-enter', 青牛精: 'boss-qingniu-enter', 六耳猕猴: 'boss-liuer-enter', 牛魔王: 'boss-niumo-enter', 青狮精: 'boss-qingshi-enter', 白象精: 'boss-baixiang-enter', 大鹏金翅雕: 'boss-dapeng-enter' };
const NEW_BOSS_ENTER = { 红孩儿: 'boss-honghai-er-enter', 黄眉怪: 'boss-huangmei-enter', 赛太岁: 'boss-saitaisui-enter', 九灵元圣: 'boss-jiuling-enter' };
const EXPECTED_LEVEL_COUNT = 81;
const EXPECTED_ENTRY_GROUPS = [
  { group: 'skill', file: 'skills_rpg.json', total: 20, active: 20, passive: 0, arrayKey: 'skills' },
  { group: 'treasure', file: 'treasures.json', total: 18, active: 18, passive: 0, arrayKey: 'treasures' },
  { group: 'divine', file: 'divine_arts.json', total: 9, active: 2, passive: 7, arrayKey: 'divineArts' },
  { group: 'equipment', file: 'equipment.json', total: 14, active: 3, passive: 11, arrayKey: 'equipment' },
];
const GROUP_LABEL = { skill: '技能', treasure: '宝物', divine: '神通', equipment: '装备/道具', form: '形态', 'enemy-skill': '敌方技能' };
const EXPECTED_PASSIVE_TRIGGER = { 'jindou-yun': 'firstStrike', 'bihuo-jue': 'elementReduce', 'bishui-jue': 'elementReduce', 'tongtou-tiebi': 'physicalReduce', 'tianpeng-shuizhan': 'waterBattle', 'liusha-shuijiang': 'waterBattle', 'huoyan-jinjing': 'seeThrough', jingubang: 'onHit', 'jiuchi-dingpa': 'onHit', 'xiangyao-baozhang': 'onHit', 'jiuhuan-xizhang': 'passive', 'suozi-huangjinjia': 'passive', 'fengchi-zijinguan': 'passive', 'ousi-buyunlv': 'passive', 'zijin-boyu': 'passive', 'jinlan-jiasha': 'deathSave', 'jingu-er': 'passive', 'dingfeng-dan': 'elementReduce' };
const EXPECTED_ENEMY_TARGETS = {
  三昧神风: ['all-enemies'],
  三昧真火: ['enemy'],
  金刚琢收兵: ['enemy'],
  分身棍法: ['enemy'],
  魔躯横扫: ['all-enemies'],
  人种袋: ['all-enemies'],
  紫金铃: ['all-enemies'],
  吞人: ['enemy'],
  卷鼻: ['enemy'],
  双翅席卷: ['all-enemies'],
  九口擒人: ['all-enemies'],
  轻慢之障: ['enemy'],
  妄念幻象: ['enemy'],
  虎扑: ['enemy'],
  虎噬: ['enemy'],
  伏击: ['enemy'],
  黑缨枪: ['enemy'],
  化风遁: ['enemy'],
  点钢叉: ['enemy'],
  白骨爪: ['enemy'],
  怨气缠身: ['enemy'],
  黑眼定身法: ['enemy'],
  蘸钢刀: ['enemy'],
  羊脂玉净瓶: ['enemy'],
  七星剑: ['enemy'],
  老君芭蕉扇: ['all-enemies'],
  紫金红葫芦: ['enemy'],
  移山倒海: ['enemy'],
  钢刀: ['enemy'],
  火尖枪: ['enemy'],
  烈火浓烟: ['all-enemies'],
  竹节钢鞭: ['enemy'],
  黑水翻波: ['all-enemies'],
  五雷法: ['enemy'],
  云梯显圣: ['enemy'],
  隔板猜枚: ['enemy'],
  九瓣赤铜锤: ['enemy'],
  寒风大雪: ['all-enemies'],
  青牛冲撞: ['enemy'],
  如意金钩: ['enemy'],
  落胎泉水击: ['enemy'],
  倒马毒桩: ['enemy'],
  三股钢叉: ['enemy'],
  六耳聆音: ['enemy'],
  铁杆兵·乱棒: ['enemy'],
  芭蕉扇·挥扇: ['all-enemies'],
  青锋双剑: ['enemy'],
  混铁棍: ['enemy'],
  白牛巨角: ['enemy'],
  九头齐攻: ['all-enemies'],
  月牙铲: ['enemy'],
  木仙诗会: ['enemy'],
  缠根: ['enemy'],
  狼牙棒: ['enemy'],
  金铙合罩: ['enemy'],
  吞吸: ['enemy'],
  盘绞: ['enemy'],
  紫金铃·烟: ['enemy'],
  紫金铃·沙: ['all-enemies'],
  金毛犼扑击: ['enemy'],
  丝绳缠缚: ['enemy'],
  蛛网困敌: ['all-enemies'],
  千眼金光: ['all-enemies'],
  蜈蚣毒: ['enemy'],
  长枪: ['enemy'],
  阴阳二气瓶: ['enemy'],
  方天戟: ['enemy'],
  蟠龙拐杖: ['enemy'],
  寒光遁: ['enemy'],
  双剑: ['enemy'],
  遗鞋计: ['enemy'],
  拿云手: ['enemy'],
  分瓣梅花计: ['enemy'],
  四明铲: ['enemy'],
  设会窃兵: ['enemy'],
  九灵圣爪: ['enemy'],
  三犀合击: ['enemy'],
  假佛盗油: ['all-enemies'],
  捣药杵: ['enemy'],
  假公主·抛绣球: ['enemy'],
};
const REACTION_ALIASES = new Set(['hurt', 'guard', 'dodge', 'down', 'death', 'revive', 'cast', 'victory', 'attack', 'defend']);
const POPUP_KINDS = ['damage', 'heal', 'crit', 'miss', 'block', 'perfect', 'dodge', 'shield', 'revive', 'status'];
const CAMERA_KEYS = ['hit', 'crit', 'boss', 'guard'];
const REACTION_MEANING = {
  hit: '普通命中', critical: '暴击', 'partial-block': '部分格挡', 'perfect-block': '完美格挡', dodge: '闪避', shield: '护盾吸收', heal: '治疗', revive: '复活',
  burn: '灼烧持续伤害', stun: '眩晕 / 定身', seal: '封禁 / 收兵', attackUp: '攻击提升', attackDown: '攻击下降', defenseUp: '防御提升', guard: '守护 / 替队友挡伤',
  counter: '反击架势', 'ko-enemy': '敌方阵亡', 'ko-party': '我方倒地', captured: '被擒', miss: '未命中', countered: '遭反击', immune: '免疫', buff: '通用增益', debuff: '通用减益',
  reveal: '识破 / 显形', purify: '净化', victory: '战斗胜利', defeat: '战斗失败', fled: '撤退',
};

// ── 小工具 ───────────────────────────────────────────────────────────────────
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v);
const isHexColor = (v) => typeof v === 'string' && /^(0x|#)[0-9a-fA-F]{6}$/.test(v);
const esc = (v) => String(v ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
const row = (cells) => `| ${cells.map(esc).join(' | ')} |`;
const table = (headers, rows) => [row(headers), `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map(row)].join('\n');
const raw = (v) => (v === undefined || v === null || v === '' ? '—' : String(v));
const numText = (v, unit = '') => (isNum(v) ? `${v}${unit}` : '—');

function main() {
  const errors = [];
  const warnings = [];
  const fail = (message) => errors.push(message);
  const warn = (message) => warnings.push(message);

  const report = () => {
    if (warnings.length) {
      console.warn(`[提示] ${warnings.length} 项（不阻断生成）：`);
      for (const w of warnings) console.warn(`  - ${w}`);
    }
    if (errors.length) {
      console.error(`[失败] 校验未通过（${errors.length} 项）：`);
      for (const e of errors) console.error(`  - ${e}`);
    }
  };

  // ── 0. 读取配置与类型枚举 ─────────────────────────────────────────────────
  const FILES = [
    ['anims', 'anims.json'],
    ['combatPresentation', 'combat_presentation.json'],
    ['enemyPresentation', 'enemy_presentation.json'],
    ['enemies', 'enemies.json'],
    ['skillsRpg', 'skills_rpg.json'],
    ['treasures', 'treasures.json'],
    ['divineArts', 'divine_arts.json'],
    ['equipment', 'equipment.json'],
    ['combatForms', 'combat_forms.json'],
    ['audio', 'audio_manifest.json'],
  ];
  const data = {};
  for (const [key, file] of FILES) {
    const abs = path.join(ROOT, 'config', file);
    if (!fs.existsSync(abs)) {
      fail(`缺少配置文件 config/${file}`);
      continue;
    }
    try {
      data[key] = JSON.parse(fs.readFileSync(abs, 'utf8'));
    } catch (error) {
      fail(`config/${file} 不是合法 JSON：${error.message}`);
    }
  }
  if (errors.length) {
    report();
    process.exit(1);
  }

  // 解析 presentationTypes.ts 的锁定枚举；解析失败时回退到 spec 内置清单（提示）。
  let typesSrc = '';
  try {
    typesSrc = fs.readFileSync(TYPES_FILE, 'utf8');
  } catch {
    fail('缺少 src/domain/rpg/presentationTypes.ts（共享类型）');
  }
  const parseConstArray = (name) => {
    const m = typesSrc.match(new RegExp(`export const ${name}[^=]*=\\s*\\[([\\s\\S]*?)\\];`));
    return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
  };
  const parseTargetModes = () => {
    const m = typesSrc.match(/export type TargetMode\s*=\s*([\s\S]*?);/);
    return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
  };
  const pickList = (name, fallback, label) => {
    const parsed = parseConstArray(name);
    if (parsed && parsed.length) {
      if (parsed.length !== fallback.length) warn(`presentationTypes.ts 的 ${name} 数量（${parsed.length}）与 spec 锁定值（${fallback.length}）不同，按类型文件实际值校验`);
      return parsed;
    }
    warn(`无法从 presentationTypes.ts 解析 ${name}，回退到内置 ${label} 清单`);
    return [...fallback];
  };
  const SHAPES = pickList('FX_SHAPES', FX_SHAPE_FALLBACK, 'FX_SHAPES');
  const REACTIONS = pickList('REACTION_KINDS', REACTION_FALLBACK, 'REACTION_KINDS');
  const ELEMENTS = pickList('ELEMENT_KINDS', ELEMENT_FALLBACK, 'ELEMENT_KINDS');
  const ARCHETYPES = pickList('ENEMY_ARCHETYPES', ENEMY_ARCHETYPE_FALLBACK, 'ENEMY_ARCHETYPES');
  const THEMES = pickList('SCENE_THEMES', THEME_FALLBACK, 'SCENE_THEMES');
  const TARGET_MODES = parseTargetModes() || [...TARGET_MODE_FALLBACK];
  if (!parseTargetModes()) warn('无法从 presentationTypes.ts 解析 TargetMode，回退到内置目标口径');
  if (typesSrc) {
    if (!/statusTargets\?:/.test(typesSrc)) fail('presentationTypes.ts 缺少 EntryPresentationDef.statusTargets?:（最新 schema 未生效）');
    if (!/export type TargetMode\s*=\s*[\s\S]*?'fallen'/.test(typesSrc)) fail("presentationTypes.ts 的 TargetMode 缺少 'fallen'");
    if (!/interface ReactionDef\s*\{[\s\S]*?sfx2\?: string;/.test(typesSrc)) fail('presentationTypes.ts 的 ReactionDef 缺少 sfx2?: string');
    if (REACTIONS.length !== REACTION_FALLBACK.length) fail(`REACTION_KINDS 数量应为 ${REACTION_FALLBACK.length}，实际 ${REACTIONS.length}`);
    if (SHAPES.length !== FX_SHAPE_FALLBACK.length) fail(`FX_SHAPES 数量应为 ${FX_SHAPE_FALLBACK.length}，实际 ${SHAPES.length}`);
  }
  if (errors.length) {
    report();
    process.exit(1);
  }

  const a = data.anims;
  const cp = data.combatPresentation;
  const ep = data.enemyPresentation;
  const en = data.enemies;
  const audio = data.audio;

  if (a.version !== 2) {
    fail(`config/anims.json 应为 version 2（当前 ${raw(a.version)}）；请确认 anim-core 的 v2 动作配置已落盘`);
    report();
    process.exit(1);
  }
  if (cp.version !== 1) fail(`combat_presentation.version 应为 1（当前 ${raw(cp.version)}）`);
  if (ep.version !== 1) fail(`enemy_presentation.version 应为 1（当前 ${raw(ep.version)}）`);

  // ── 1. 音频清单：索引、锁定 ID、既有资产与落盘文件 ─────────────────────────
  const audioIndex = new Set();
  const spriteFrames = isRecord(audio.sprite?.frames) ? audio.sprite.frames : {};
  const bossSfxMap = isRecord(audio.sfx) ? audio.sfx : {};
  const combatSfx = isRecord(audio.combatSfx) ? audio.combatSfx : {};
  const formSfx = isRecord(audio.formSfx) ? audio.formSfx : {};
  for (const id of Object.keys(spriteFrames)) audioIndex.add(id);
  for (const id of Object.keys(bossSfxMap)) audioIndex.add(id);
  for (const id of Object.keys(combatSfx)) audioIndex.add(id);
  for (const id of Object.keys(formSfx)) audioIndex.add(id);
  if (!isRecord(audio.combatSfx)) fail('audio_manifest.json 缺少 combatSfx（audio-sfx 队友尚未落盘或字段名不符）');
  if (!isRecord(audio.combatLicense)) fail('audio_manifest.json 缺少 combatLicense');
  if (!isRecord(audio.formSfx)) fail('audio_manifest.json 缺少 formSfx');
  if (!isRecord(audio.formLicense)) fail('audio_manifest.json 缺少 formLicense');
  if (Object.keys(formSfx).length !== FORM_SFX_TOTAL) {
    fail(`audio_manifest.formSfx 应为 ${FORM_SFX_TOTAL} 条（当前 ${Object.keys(formSfx).length}）`);
  }

  const existingBgm = isRecord(audio.bgm) ? audio.bgm : {};
  if (Object.keys(existingBgm).length !== 9) (Object.keys(existingBgm).length < 9 ? fail : warn)(`audio_manifest.bgm 既有 9 首应保持不变（当前 ${Object.keys(existingBgm).length}）`);
  if (Object.keys(spriteFrames).length !== 38) (Object.keys(spriteFrames).length < 38 ? fail : warn)(`audio_manifest.sprite.frames 既有 38 帧应保持不变（当前 ${Object.keys(spriteFrames).length}）`);
  if (Object.keys(bossSfxMap).length !== 16) (Object.keys(bossSfxMap).length < 16 ? fail : warn)(`audio_manifest.sfx 既有 16 条 Boss 音效应保持不变（当前 ${Object.keys(bossSfxMap).length}）`);

  const combatSfxGroups = [
    { key: 'party-attack', label: '我方普攻（5 人 × 连对段位 1–4）', expect: 20, ids: EXPECTED_PARTY.flatMap((id) => [1, 2, 3, 4].map((t) => `atk-${PARTY_ATK_PREFIX[id]}-t${t}`)), file: 'audio/combat/<id>.wav' },
    { key: 'enemy-attack', label: '敌方普攻（11 种族）', expect: 11, ids: ARCHETYPES.map((x) => `atk-enemy-${x}`), file: 'audio/combat/<id>.wav' },
    { key: 'ally-signature', label: '我方招式签名（43 active）', expect: 43, ids: OUR_SIG_IDS.map((id) => `sig-${id}`), file: 'audio/combat/<id>.wav' },
    { key: 'form-signature', label: '变化形态签名（7）', expect: 7, ids: FORM_IDS.map((id) => `sig-form-${id}`), file: 'audio/combat/<id>.wav' },
    { key: 'enemy-signature', label: `敌方技能签名（${ENEMY_SKILL_COUNT}）`, expect: ENEMY_SKILL_COUNT, ids: Object.values(ENEMY_SKILL_SLUGS).map((slug) => `sig-enemy-${slug}`), file: 'audio/combat/<id>.wav' },
    { key: 'utility', label: '角色分工通用音', expect: 25, ids: [...COMBAT_SFX_UTILITY], file: 'audio/combat/<id>.wav' },
    { key: 'boss-enter', label: 'Boss 入场补充（其余 8 个用既有 boss-*-enter）', expect: 4, ids: [...NEW_BOSS_ENTER_IDS], file: 'audio/combat/<id>.wav' },
  ];
  const expectedCombatSfx = new Map();
  for (const g of combatSfxGroups) {
    if (g.ids.length !== g.expect) fail(`内置 combatSfx 分组「${g.label}」数量应为 ${g.expect}，实际 ${g.ids.length}`);
    for (const id of g.ids) {
      if (expectedCombatSfx.has(id)) fail(`内置 combatSfx 期望清单出现重复 ID：${id}`);
      expectedCombatSfx.set(id, g);
    }
  }
  if (expectedCombatSfx.size !== COMBAT_SFX_TOTAL) fail(`combatSfx 期望清单应为 ${COMBAT_SFX_TOTAL} 条，实际 ${expectedCombatSfx.size}`);
  const missingCombatSfx = [...expectedCombatSfx.keys()].filter((id) => !(id in combatSfx));
  if (missingCombatSfx.length) fail(`audio_manifest.combatSfx 缺少 ${missingCombatSfx.length} 条锁定 ID：${missingCombatSfx.join('、')}`);
  const extraCombatSfx = Object.keys(combatSfx).filter((id) => !expectedCombatSfx.has(id));
  if (extraCombatSfx.length) warn(`audio_manifest.combatSfx 出现清单外额外 ID（${extraCombatSfx.length}）：${extraCombatSfx.join('、')}`);
  const missingWav = [];
  for (const [id, meta] of Object.entries(combatSfx)) {
    if (!isRecord(meta)) {
      fail(`audio_manifest.combatSfx.${id} 应为对象`);
      continue;
    }
    if (!isStr(meta.name)) fail(`audio_manifest.combatSfx.${id}.name 缺失`);
    if (!isStr(meta.role)) fail(`audio_manifest.combatSfx.${id}.role 缺失`);
    if (!isStr(meta.wav)) {
      fail(`audio_manifest.combatSfx.${id}.wav 缺失`);
      continue;
    }
    if (!meta.wav.endsWith('.wav')) fail(`audio_manifest.combatSfx.${id}.wav 应为 .wav：${meta.wav}`);
    const wavAbs = path.join(ROOT, 'assets', meta.wav);
    if (!fs.existsSync(wavAbs)) missingWav.push(`${id} → assets/${meta.wav}`);
  }
  if (missingWav.length) fail(`combatSfx 有 ${missingWav.length} 个 WAV 未落盘：${missingWav.slice(0, 8).join('；')}${missingWav.length > 8 ? ' …' : ''}`);
  if (isRecord(audio.combatLicense)) {
    for (const k of ['status', 'source', 'note']) if (!isStr(audio.combatLicense[k])) fail(`audio_manifest.combatLicense.${k} 缺失`);
  }
  const formSfxMissingWav = [];
  for (const [id, meta] of Object.entries(formSfx)) {
    if (!isRecord(meta)) fail(`audio_manifest.formSfx.${id} 应为对象`);
    if (!isStr(meta.name)) fail(`audio_manifest.formSfx.${id}.name 缺失`);
    if (!isStr(meta.role)) fail(`audio_manifest.formSfx.${id}.role 缺失`);
    if (!isStr(meta.wav) || !meta.wav.endsWith('.wav')) fail(`audio_manifest.formSfx.${id}.wav 非法`);
    const wavAbs = path.join(ROOT, 'assets', meta.wav);
    if (!fs.existsSync(wavAbs)) formSfxMissingWav.push(`${id} → assets/${meta.wav}`);
  }
  if (formSfxMissingWav.length) fail(`formSfx 有 ${formSfxMissingWav.length} 个 WAV 未落盘：${formSfxMissingWav.join('；')}`);
  for (const k of ['status', 'source', 'note']) if (!isStr(audio.formLicense?.[k])) fail(`audio_manifest.formLicense.${k} 缺失`);
  const audioIdsOutsideForm = new Set([...Object.keys(spriteFrames), ...Object.keys(bossSfxMap), ...Object.keys(combatSfx)]);
  for (const id of Object.keys(formSfx)) {
    if (audioIdsOutsideForm.has(id)) fail(`formSfx 与既有音频 ID 冲突：${id}`);
  }

  // ── 2. 特效预检（anims.fx 与 combat_presentation.fx） ─────────────────────
  const missingFxIds = new Set();
  const missingSfxIds = new Set();
  const checkFxRef = (where, id) => {
    if (!isStr(id)) {
      fail(`${where} 的 FX 引用应为非空字符串`);
      return false;
    }
    if (!fxIndex.has(id)) {
      if (!missingFxIds.has(id)) {
        missingFxIds.add(id);
        fail(`FX 引用不存在：${id}（首见 ${where}）`);
      }
      return false;
    }
    return true;
  };
  const checkSfxRef = (where, id) => {
    if (!isStr(id)) {
      fail(`${where} 的 SFX 引用应为非空字符串`);
      return false;
    }
    if (!audioIndex.has(id)) {
      if (!missingSfxIds.has(id)) {
        missingSfxIds.add(id);
        fail(`SFX 引用不存在：${id}（首见 ${where}）`);
      }
      return false;
    }
    return true;
  };
  const validateFxPreset = (where, preset, { explicit = false } = {}) => {
    if (!isRecord(preset)) {
      fail(`${where} 缺失或不是对象`);
      return;
    }
    if (!SHAPES.includes(preset.shape)) fail(`${where}.shape 非法：${raw(preset.shape)}（不在 FX_SHAPES 43 种内）`);
    if (!isHexColor(preset.color)) fail(`${where}.color 非法：${raw(preset.color)}`);
    for (const k of ['color2', 'color3']) if (preset[k] !== undefined && !isHexColor(preset[k])) fail(`${where}.${k} 非法：${raw(preset[k])}`);
    if (preset.count !== undefined && (!isInt(preset.count) || preset.count < 1)) fail(`${where}.count 应为正整数`);
    for (const k of ['size', 'radius', 'duration']) if (preset[k] !== undefined && (!isNum(preset[k]) || preset[k] <= 0)) fail(`${where}.${k} 应为正数`);
    if (preset.pixel !== undefined && (!isInt(preset.pixel) || preset.pixel < 1)) fail(`${where}.pixel 应为正整数`);
    if (preset.delay !== undefined && (!isNum(preset.delay) || preset.delay < 0)) fail(`${where}.delay 应为非负数`);
    if (preset.blend !== undefined && !['ADD', 'SCREEN', 'NORMAL'].includes(preset.blend)) fail(`${where}.blend 非法：${raw(preset.blend)}`);
    if (preset.direction !== undefined && !['forward', 'back', 'up', 'down', 'out', 'in'].includes(preset.direction)) fail(`${where}.direction 非法：${raw(preset.direction)}`);
    if (preset.glyph !== undefined && !isStr(preset.glyph)) fail(`${where}.glyph 应为非空字符串`);
    if (preset.note !== undefined && !isStr(preset.note)) fail(`${where}.note 应为非空字符串`);
    if (preset.asset !== undefined && !isStr(preset.asset)) fail(`${where}.asset 应为非空字符串`);
    if (preset.shape === 'sigil' && !isStr(preset.glyph)) {
      if (explicit) fail(`${where} 为 sigil，必须配置 glyph（每招一字）`);
      else warn(`${where} 为 sigil 但未配置 glyph（既有共享特效，仅提示）`);
    }
  };

  const animsFx = isRecord(a.fx) ? a.fx : {};
  const cpFx = isRecord(cp.fx) ? cp.fx : {};
  if (!isRecord(a.fx) || Object.keys(animsFx).length === 0) fail('anims.fx 缺失或为空');
  if (!isRecord(cp.fx) || Object.keys(cpFx).length === 0) fail('combat_presentation.fx 缺失或为空');
  for (const [id, preset] of Object.entries(animsFx)) validateFxPreset(`anims.fx.${id}`, preset, { explicit: false });
  for (const [id, preset] of Object.entries(cpFx)) {
    if (!id.startsWith('fx-')) fail(`combat_presentation.fx 的 key 应以 fx- 开头：${id}`);
    validateFxPreset(`combat_presentation.fx.${id}`, preset, { explicit: true });
  }
  for (const id of Object.keys(cpFx)) {
    if (id in animsFx) fail(`combat_presentation.fx.${id} 与 anims.fx 重名（合并后冲突）`);
  }
  const fxIndex = new Map([...Object.entries(animsFx), ...Object.entries(cpFx)]);

  // ── 3. anims.json 校验 ─────────────────────────────────────────────────────
  const safeArea = isRecord(a.safeArea) ? a.safeArea : {};
  if (!isRecord(a.safeArea)) fail('anims.safeArea 缺失');
  for (const k of ['x', 'y', 'width', 'height']) if (!isNum(safeArea[k])) fail(`anims.safeArea.${k} 应为数字`);
  if (isNum(safeArea.width) && safeArea.width <= 0) fail('anims.safeArea.width 应为正数');
  if (isNum(safeArea.height) && safeArea.height <= 0) fail('anims.safeArea.height 应为正数');
  if (isNum(safeArea.x) && isNum(safeArea.width) && safeArea.x + safeArea.width > 1280) fail('anims.safeArea 超出 1280 画框宽度');
  if (isNum(safeArea.y) && isNum(safeArea.height) && safeArea.y + safeArea.height > 640) fail('anims.safeArea 侵入底部行动菜单区域（y+height 应 ≤ 640）');
  if (safeArea.x !== 72 || safeArea.y !== 132 || safeArea.width !== 1136 || safeArea.height !== 472) warn(`anims.safeArea 与 spec 约定 {x:72,y:132,width:1136,height:472} 不一致：${JSON.stringify(safeArea)}`);

  const cameraPresets = isRecord(a.camera?.presets) ? a.camera.presets : {};
  if (!isRecord(a.camera)) fail('anims.camera 缺失');
  if (!isNum(a.camera?.maxIntensity) || a.camera.maxIntensity <= 0 || a.camera.maxIntensity > 1) fail('anims.camera.maxIntensity 应在 (0, 1] 内');
  for (const key of CAMERA_KEYS) if (!cameraPresets[key]) fail(`anims.camera.presets 缺少 ${key}`);
  for (const [key, preset] of Object.entries(cameraPresets)) {
    if (!isRecord(preset)) {
      fail(`anims.camera.presets.${key} 应为对象`);
      continue;
    }
    if (!isNum(preset.duration) || preset.duration <= 0) fail(`anims.camera.presets.${key}.duration 应为正数`);
    if (!isNum(preset.intensity) || preset.intensity < 0) fail(`anims.camera.presets.${key}.intensity 应为非负数`);
  }
  const checkCameraRef = (where, camera) => {
    if (!isStr(camera)) {
      fail(`${where} 的 camera 引用应为非空字符串`);
      return false;
    }
    if (!cameraPresets[camera]) {
      fail(`${where} 引用了不存在的 camera preset：${camera}`);
      return false;
    }
    return true;
  };

  const motions = isRecord(a.motions) ? a.motions : {};
  if (!isRecord(a.motions) || Object.keys(motions).length === 0) fail('anims.motions 缺失或为空');
  for (const [id, motion] of Object.entries(motions)) {
    const where = `anims.motions.${id}`;
    if (!isRecord(motion)) {
      fail(`${where} 应为对象`);
      continue;
    }
    for (const phase of ['windup', 'strike', 'recover']) {
      const p = motion[phase];
      if (!isRecord(p)) {
        fail(`${where}.${phase} 缺失`);
        continue;
      }
      if (!isNum(p.duration) || p.duration <= 0) fail(`${where}.${phase}.duration 应为正数`);
      for (const k of ['advance', 'lift', 'lean', 'scale', 'alpha']) if (p[k] !== undefined && !isNum(p[k])) fail(`${where}.${phase}.${k} 应为数字`);
      if (p.ease !== undefined && !isStr(p.ease)) fail(`${where}.${phase}.ease 应为字符串`);
    }
    if (motion.afterimages !== undefined && (!isInt(motion.afterimages) || motion.afterimages < 0)) fail(`${where}.afterimages 应为非负整数`);
  }

  const validateIdle = (where, idle) => {
    if (!isRecord(idle)) {
      fail(`${where} 缺失`);
      return;
    }
    if (!isNum(idle.bob)) fail(`${where}.bob 应为数字`);
    if (!isNum(idle.period) || idle.period <= 0) fail(`${where}.period 应为正数`);
    for (const k of ['sway', 'delay']) if (idle[k] !== undefined && !isNum(idle[k])) fail(`${where}.${k} 应为数字`);
  };
  const validateActionProfile = (where, profile) => {
    if (!isRecord(profile)) {
      fail(`${where} 缺失或不是对象`);
      return;
    }
    if (!isStr(profile.motion)) fail(`${where}.motion 缺失`);
    else if (!motions[profile.motion]) fail(`${where}.motion 引用了不存在的动作关键帧：${profile.motion}`);
    if (!isStr(profile.fx)) fail(`${where}.fx 缺失`);
    else checkFxRef(`${where}.fx`, profile.fx);
    if (profile.fx2 !== undefined) checkFxRef(`${where}.fx2`, profile.fx2);
    if (!isStr(profile.sfx)) fail(`${where}.sfx 缺失`);
    else checkSfxRef(`${where}.sfx`, profile.sfx);
    if (profile.windupSfx !== undefined) checkSfxRef(`${where}.windupSfx`, profile.windupSfx);
    if (profile.camera !== undefined) checkCameraRef(`${where}.camera`, profile.camera);
    if (profile.label !== undefined && !isStr(profile.label)) fail(`${where}.label 应为非空字符串`);
  };

  const party = isRecord(a.actors?.party) ? a.actors.party : {};
  if (!isRecord(a.actors?.party)) fail('anims.actors.party 缺失');
  for (const id of EXPECTED_PARTY) if (!isRecord(party[id])) fail(`anims.actors.party 缺少角色 ${id}`);
  for (const id of Object.keys(party)) if (!EXPECTED_PARTY.includes(id)) warn(`anims.actors.party 出现预期外的角色 ${id}`);
  const partyMotionList = [];
  for (const id of EXPECTED_PARTY) {
    const actor = party[id];
    if (!isRecord(actor)) continue;
    const where = `anims.actors.party.${id}`;
    if (!isStr(actor.name)) fail(`${where}.name 缺失`);
    if (!isStr(actor.weapon)) fail(`${where}.weapon 缺失`);
    if (!isStr(actor.weaponSfx)) fail(`${where}.weaponSfx 缺失`);
    else checkSfxRef(`${where}.weaponSfx`, actor.weaponSfx);
    validateIdle(`${where}.idle`, actor.idle);
    const attacks = isRecord(actor.attacks) ? actor.attacks : {};
    if (!isRecord(actor.attacks)) fail(`${where}.attacks 缺失`);
    for (const t of ['1', '2', '3', '4']) {
      validateActionProfile(`${where}.attacks.${t}`, attacks[t]);
      if (isRecord(attacks[t]) && isStr(attacks[t].motion)) partyMotionList.push({ actor: id, action: `attack${t}`, motion: attacks[t].motion });
    }
    for (const action of PARTY_ACTIONS) {
      validateActionProfile(`${where}.${action}`, actor[action]);
      if (isRecord(actor[action]) && isStr(actor[action].motion)) partyMotionList.push({ actor: id, action, motion: actor[action].motion });
    }
  }
  const partyMotionCounts = new Map();
  for (const m of partyMotionList) partyMotionCounts.set(m.motion, (partyMotionCounts.get(m.motion) || 0) + 1);
  const partyMotionDup = [...partyMotionCounts.entries()].filter(([, n]) => n > 1);
  if (partyMotionDup.length) warn(`anims 我方动作 motion 存在复用（建议各自独立）：${partyMotionDup.map(([id, n]) => `${id}×${n}`).join('、')}`);

  const comboList = Array.isArray(a.comboTiers) ? a.comboTiers : [];
  if (!Array.isArray(a.comboTiers) || comboList.length !== 4) fail(`anims.comboTiers 应为 4 档（当前 ${comboList.length}）`);
  const comboTiers = new Map();
  comboList.forEach((tier, idx) => {
    const where = `anims.comboTiers[${idx}]`;
    if (!isRecord(tier)) {
      fail(`${where} 应为对象`);
      return;
    }
    if (tier.tier !== idx + 1) fail(`${where}.tier 应为 ${idx + 1}`);
    if (!isNum(tier.minCombo)) fail(`${where}.minCombo 应为数字`);
    if (!isStr(tier.label)) fail(`${where}.label 缺失`);
    if (!isNum(tier.intensity)) fail(`${where}.intensity 应为数字`);
    comboTiers.set(tier.tier, tier);
  });
  for (let i = 1; i < comboList.length; i++) {
    if (isNum(comboList[i]?.minCombo) && isNum(comboList[i - 1]?.minCombo) && comboList[i].minCombo <= comboList[i - 1].minCombo) fail(`anims.comboTiers[${i}].minCombo 应严格递增`);
  }

  const enemyArchetypes = isRecord(a.actors?.enemyArchetypes) ? a.actors.enemyArchetypes : {};
  if (!isRecord(a.actors?.enemyArchetypes)) fail('anims.actors.enemyArchetypes 缺失');
  for (const arch of ARCHETYPES) if (!isRecord(enemyArchetypes[arch])) fail(`anims.actors.enemyArchetypes 缺少种族模板 ${arch}`);
  for (const arch of Object.keys(enemyArchetypes)) if (!ARCHETYPES.includes(arch)) warn(`anims.actors.enemyArchetypes 出现预期外的种族 ${arch}`);
  const archetypeMotionList = [];
  for (const arch of ARCHETYPES) {
    const def = enemyArchetypes[arch];
    if (!isRecord(def)) continue;
    const where = `anims.actors.enemyArchetypes.${arch}`;
    if (!isStr(def.label)) fail(`${where}.label 缺失`);
    if (!isStr(def.body)) fail(`${where}.body 缺失`);
    if (!isHexColor(def.palette)) fail(`${where}.palette 非法：${raw(def.palette)}`);
    validateIdle(`${where}.idle`, def.idle);
    if (!Array.isArray(def.attacks) || def.attacks.length < 1) fail(`${where}.attacks 至少应有 1 个普攻变体`);
    else {
      if (def.attacks.length < 2) warn(`${where}.attacks 只有 1 个变体（spec 推荐 2 个）`);
      def.attacks.forEach((p, i) => {
        validateActionProfile(`${where}.attacks[${i}]`, p);
        if (isRecord(p) && isStr(p.motion)) archetypeMotionList.push({ arch, action: `attack${i}`, motion: p.motion });
      });
    }
    for (const action of ['cast', 'hurt', 'guard', 'dodge', 'death']) {
      validateActionProfile(`${where}.${action}`, def[action]);
      if (isRecord(def[action]) && isStr(def[action].motion)) archetypeMotionList.push({ arch, action, motion: def[action].motion });
    }
  }
  const archMotionCounts = new Map();
  for (const m of archetypeMotionList) archMotionCounts.set(m.motion, (archMotionCounts.get(m.motion) || 0) + 1);
  const archMotionDup = [...archMotionCounts.entries()].filter(([, n]) => n > 1);
  if (archMotionDup.length) warn(`anims 敌方种族模板 motion 存在复用：${archMotionDup.map(([id, n]) => `${id}×${n}`).join('、')}`);

  const fastCombat = isRecord(a.fastCombat) ? a.fastCombat : {};
  if (!isRecord(a.fastCombat)) fail('anims.fastCombat 缺失');
  if (typeof fastCombat.skipAllSteps !== 'boolean') fail('anims.fastCombat.skipAllSteps 应为布尔值');
  else if (fastCombat.skipAllSteps !== true) warn('anims.fastCombat.skipAllSteps 建议为 true');
  if (!Array.isArray(fastCombat.keepSfx)) fail('anims.fastCombat.keepSfx 应为数组');
  else fastCombat.keepSfx.forEach((id, i) => checkSfxRef(`anims.fastCombat.keepSfx[${i}]`, id));

  const degrade = isRecord(a.degrade) ? a.degrade : {};
  if (!isRecord(a.degrade)) fail('anims.degrade 缺失');
  const reduced = isRecord(degrade.reducedMotion) ? degrade.reducedMotion : null;
  const lowEnd = isRecord(degrade.lowEnd) ? degrade.lowEnd : null;
  if (!reduced) fail('anims.degrade.reducedMotion 缺失');
  else {
    if (!isNum(reduced.durationScale) || reduced.durationScale <= 0) fail('anims.degrade.reducedMotion.durationScale 应为正数');
    if (!isNum(reduced.minHitFrame) || reduced.minHitFrame < 0) fail('anims.degrade.reducedMotion.minHitFrame 应为非负数');
    for (const k of ['camera', 'ambient', 'keepFlash', 'keepPopup', 'keepSfx']) if (typeof reduced[k] !== 'boolean') fail(`anims.degrade.reducedMotion.${k} 应为布尔值`);
  }
  if (!lowEnd) fail('anims.degrade.lowEnd 缺失');
  else {
    if (!isInt(lowEnd.maxParticles) || lowEnd.maxParticles < 1) fail('anims.degrade.lowEnd.maxParticles 应为正整数');
    for (const k of ['camera', 'afterimages']) if (typeof lowEnd[k] !== 'boolean') fail(`anims.degrade.lowEnd.${k} 应为布尔值`);
    if (!isNum(lowEnd.ambientFactor) || lowEnd.ambientFactor < 0 || lowEnd.ambientFactor > 1) fail('anims.degrade.lowEnd.ambientFactor 应在 [0, 1] 内');
    if (!isNum(lowEnd.durationScale) || lowEnd.durationScale <= 0) fail('anims.degrade.lowEnd.durationScale 应为正数');
    const th = isRecord(lowEnd.thresholds) ? lowEnd.thresholds : null;
    if (!th) fail('anims.degrade.lowEnd.thresholds 缺失');
    else {
      if (!isNum(th.maxHardwareConcurrency) || th.maxHardwareConcurrency < 0) fail('anims.degrade.lowEnd.thresholds.maxHardwareConcurrency 非法');
      if (!isNum(th.maxDeviceMemory) || th.maxDeviceMemory < 0) fail('anims.degrade.lowEnd.thresholds.maxDeviceMemory 非法');
      if (typeof th.saveData !== 'boolean') fail('anims.degrade.lowEnd.thresholds.saveData 应为布尔值');
    }
  }

  const themes = isRecord(a.themes) ? a.themes : {};
  if (!isRecord(a.themes)) fail('anims.themes 缺失');
  for (const key of THEMES) {
    const theme = themes[key];
    const where = `anims.themes.${key}`;
    if (!isRecord(theme)) {
      fail(`${where} 缺失（8 主题必须全覆盖）`);
      continue;
    }
    if (!isStr(theme.label)) fail(`${where}.label 缺失`);
    if (!isHexColor(theme.mistTint)) fail(`${where}.mistTint 非法：${raw(theme.mistTint)}`);
    if (!isHexColor(theme.moteTint)) fail(`${where}.moteTint 非法：${raw(theme.moteTint)}`);
    if (theme.ambientFx !== undefined) checkFxRef(`${where}.ambientFx`, theme.ambientFx);
    if (theme.ambientCount !== undefined && (!isInt(theme.ambientCount) || theme.ambientCount < 1)) fail(`${where}.ambientCount 应为正整数`);
    if (theme.vignette !== undefined && !isHexColor(theme.vignette)) fail(`${where}.vignette 非法：${raw(theme.vignette)}`);
    if (theme.note !== undefined && !isStr(theme.note)) fail(`${where}.note 应为非空字符串`);
  }
  for (const key of Object.keys(themes)) if (!THEMES.includes(key)) warn(`anims.themes 出现预期外的主题 ${key}`);

  const reactions = isRecord(a.reactions) ? a.reactions : {};
  if (!isRecord(a.reactions)) fail('anims.reactions 缺失');
  for (const kind of REACTIONS) if (!isRecord(reactions[kind])) fail(`anims.reactions 缺少反应 ${kind}（须覆盖全部 ${REACTIONS.length} 个 ReactionKind）`);
  for (const kind of Object.keys(reactions)) if (!REACTIONS.includes(kind)) fail(`anims.reactions 出现未知反应类型：${kind}`);
  for (const kind of REACTIONS) {
    const r = reactions[kind];
    if (!isRecord(r)) continue;
    const where = `anims.reactions.${kind}`;
    if (r.motion !== undefined) {
      if (!isStr(r.motion)) fail(`${where}.motion 应为非空字符串`);
      else if (!REACTION_ALIASES.has(r.motion) && !motions[r.motion]) fail(`${where}.motion 既不是动作别名也不是 anims.motions 中的显式 motion：${r.motion}`);
    }
    if (r.fx !== undefined) checkFxRef(`${where}.fx`, r.fx);
    if (r.fx2 !== undefined) checkFxRef(`${where}.fx2`, r.fx2);
    if (r.sfx !== undefined) checkSfxRef(`${where}.sfx`, r.sfx);
    if (r.sfx2 !== undefined) checkSfxRef(`${where}.sfx2`, r.sfx2);
    if (r.camera !== undefined) checkCameraRef(`${where}.camera`, r.camera);
    if (r.flash !== undefined && !isHexColor(r.flash)) fail(`${where}.flash 非法：${raw(r.flash)}`);
    if (r.popup !== undefined && !POPUP_KINDS.includes(r.popup)) fail(`${where}.popup 非法：${raw(r.popup)}`);
    if (r.duration !== undefined && (!isNum(r.duration) || r.duration <= 0)) fail(`${where}.duration 应为正数`);
  }
  // ── 4. enemy_presentation.json 校验 ────────────────────────────────────────
  const epLevels = isRecord(ep.levels) ? ep.levels : {};
  if (!isRecord(ep.levels)) fail('enemy_presentation.levels 缺失');
  const expectedLevelKeys = Array.from({ length: EXPECTED_LEVEL_COUNT }, (_, i) => String(i + 1));
  for (const k of expectedLevelKeys) if (!isRecord(epLevels[k])) fail(`enemy_presentation.levels 缺少第 ${k} 难`);
  for (const k of Object.keys(epLevels)) if (!expectedLevelKeys.includes(k)) fail(`enemy_presentation.levels 出现越界关卡 key：${k}`);
  for (const k of expectedLevelKeys) {
    const lv = epLevels[k];
    if (!isRecord(lv)) continue;
    const where = `enemy_presentation.levels.${k}`;
    if (!ARCHETYPES.includes(lv.archetype)) fail(`${where}.archetype 非法：${raw(lv.archetype)}`);
    else if (!isRecord(enemyArchetypes[lv.archetype])) fail(`${where}.archetype 在 anims.actors.enemyArchetypes 中不存在：${lv.archetype}`);
    if (!THEMES.includes(lv.theme)) fail(`${where}.theme 非法：${raw(lv.theme)}`);
    else if (!isRecord(themes[lv.theme])) fail(`${where}.theme 在 anims.themes 中不存在：${lv.theme}`);
    if (!isInt(lv.attackVariant) || ![0, 1].includes(lv.attackVariant)) fail(`${where}.attackVariant 应为 0 或 1`);
    else if (isRecord(enemyArchetypes[lv.archetype])) {
      const variants = enemyArchetypes[lv.archetype].attacks;
      if (!Array.isArray(variants) || lv.attackVariant >= variants.length) fail(`${where}.attackVariant=${lv.attackVariant} 超出种族模板 ${lv.archetype} 的普攻变体数`);
    }
    if (!isNum(lv.scale) || lv.scale <= 0) fail(`${where}.scale 应为正数`);
    if (lv.note !== undefined && !isStr(lv.note)) fail(`${where}.note 应为非空字符串`);
  }
  for (const key of THEMES) {
    if (!Object.values(epLevels).some((v) => isRecord(v) && v.theme === key)) warn(`场景主题 ${key} 未被任何关卡使用`);
  }

  // ── 5. enemies.json 校验（关卡、Boss、敌方技能来源） ────────────────────────
  const enemyLevels = isRecord(en.levels) ? en.levels : {};
  if (!isRecord(en.levels)) fail('enemies.levels 缺失');
  for (const k of expectedLevelKeys) if (!isRecord(enemyLevels[k])) fail(`enemies.levels 缺少第 ${k} 难`);
  for (const k of Object.keys(enemyLevels)) if (!expectedLevelKeys.includes(k)) fail(`enemies.levels 出现越界关卡 key：${k}`);
  for (const k of expectedLevelKeys) {
    const lv = enemyLevels[k];
    if (!isRecord(lv)) continue;
    if (!isStr(lv.foe)) fail(`enemies.levels.${k}.foe 缺失`);
    if (!isStr(lv.kind)) fail(`enemies.levels.${k}.kind 缺失`);
    if (!isInt(lv.count) || lv.count < 1) fail(`enemies.levels.${k}.count 应为正整数`);
    if (!Array.isArray(lv.foes) || lv.foes.length < 1 || lv.foes.length > 4) fail(`enemies.levels.${k}.foes 应为 1–4 个角色名`);
    else {
      if (lv.foes.length !== lv.count) fail(`enemies.levels.${k}.foes 数量（${lv.foes.length}）应等于 count（${lv.count}）`);
      if (lv.foes[0] !== lv.foe) fail(`enemies.levels.${k}.foes 首项应等于主敌 foe「${lv.foe}」`);
      if (new Set(lv.foes).size !== lv.foes.length) fail(`enemies.levels.${k}.foes 存在重复敌人（同一角色每关只能出现一次）：${lv.foes.join(' / ')}`);
    }
    if (lv.skills !== undefined && !Array.isArray(lv.skills)) fail(`enemies.levels.${k}.skills 应为数组`);
  }
  const bossSourceLevels = expectedLevelKeys.map((k) => ({ key: k, lv: enemyLevels[k] })).filter((x) => isRecord(x.lv) && x.lv.kind === 'boss');
  if (bossSourceLevels.length !== 12) fail(`enemies.json 中 kind=boss 的关卡应为 12 个（当前 ${bossSourceLevels.length}）`);
  const bossByName = new Map();
  for (const item of bossSourceLevels) {
    if (!isStr(item.lv.foe)) continue;
    if (bossByName.has(item.lv.foe)) fail(`enemies.json 中 Boss「${item.lv.foe}」出现多个 kind=boss 关卡`);
    bossByName.set(item.lv.foe, item);
  }
  for (const name of EXPECTED_BOSSES) if (!bossByName.has(name)) fail(`enemies.json 缺少 Boss 关卡：${name}`);
  for (const name of bossByName.keys()) if (!EXPECTED_BOSSES.includes(name)) fail(`enemies.json 出现预期外 Boss：${name}`);

  const skillInfo = new Map();
  for (const k of expectedLevelKeys) {
    const lv = enemyLevels[k];
    if (!isRecord(lv) || !Array.isArray(lv.skills)) continue;
    for (const skill of lv.skills) {
      if (!isRecord(skill) || !isStr(skill.name)) {
        fail(`enemies.levels.${k}.skills 中存在缺少 name 的技能`);
        continue;
      }
      if (!skillInfo.has(skill.name)) skillInfo.set(skill.name, { names: [], levels: [], statuses: new Set(), descriptions: [], elements: new Set(), powers: [], statusRaw: [] });
      const info = skillInfo.get(skill.name);
      info.levels.push({ key: k, foe: lv.foe, kind: lv.kind });
      if (isStr(skill.description)) info.descriptions.push(skill.description);
      if (skill.element !== undefined) info.elements.add(skill.element);
      if (isNum(skill.power)) info.powers.push(skill.power);
      if (skill.status !== undefined && skill.status !== null) {
        info.statusRaw.push(skill.status);
        // 引擎状态 → 表现反应：sealed→seal；capture→captured；blind/poison→debuff（ReactionKind 无对应专类）
        const mapped = { sealed: 'seal', capture: 'captured', blind: 'debuff', poison: 'debuff' }[skill.status] ?? skill.status;
        info.statuses.add(mapped);
      }
    }
  }
  const derivedSkillNames = [...skillInfo.keys()];
  for (const name of EXPECTED_ENEMY_SKILLS) if (!skillInfo.has(name)) fail(`enemies.json 未出现锁定敌方技能：${name}`);
  for (const name of derivedSkillNames) if (!EXPECTED_ENEMY_SKILLS.includes(name)) fail(`enemies.json 出现预期外敌方技能：${name}`);
  if (derivedSkillNames.length !== ENEMY_SKILL_COUNT) fail(`enemies.json 敌方技能应为 ${ENEMY_SKILL_COUNT} 个（当前 ${derivedSkillNames.length}）`);
  // issue #4 M3：38 个妖/精/兽敌将全部配技能后，仅 12 个 Boss 关，不再要求每条技能都挂在 Boss 关；
  // 保留的语义是「每个 kind=boss 关卡必须至少有一个技能」（Boss 招牌技在 §8 逐 Boss 复核）。
  for (const item of bossSourceLevels) {
    if (!Array.isArray(item.lv.skills) || item.lv.skills.length === 0) fail(`Boss 关「${item.lv.foe}」（第 ${item.key} 难）未配置任何技能`);
  }

  // ── 6. combat_presentation.json：entries 61 条（active 43 / passive 18）────────
  const entries = isRecord(cp.entries) ? cp.entries : {};
  if (!isRecord(cp.entries)) fail('combat_presentation.entries 缺失');
  const sources = [];
  const sourceFiles = {
    skill: data.skillsRpg,
    treasure: data.treasures,
    divine: data.divineArts,
    equipment: data.equipment,
  };
  for (const g of EXPECTED_ENTRY_GROUPS) {
    const list = sourceFiles[g.group]?.[g.arrayKey];
    if (!Array.isArray(list)) {
      fail(`${g.file} 缺少 ${g.arrayKey} 数组`);
      continue;
    }
    if (list.length !== g.total) fail(`${g.file} 应为 ${g.total} 条（当前 ${list.length}）`);
    for (const item of list) {
      if (!isRecord(item) || !isStr(item.id) || !isStr(item.name)) {
        fail(`${g.file} 存在缺少 id/name 的条目`);
        continue;
      }
      let active;
      if (g.group === 'divine') {
        if (item.mode === 'active') active = true;
        else if (item.mode === 'passive') active = false;
        else {
          fail(`${g.file} 的 ${item.id} mode 非法：${raw(item.mode)}`);
          continue;
        }
      } else if (g.group === 'equipment') {
        if (item.active !== undefined && !isRecord(item.active)) {
          fail(`${g.file} 的 ${item.id}.active 应为对象`);
          continue;
        }
        active = Boolean(item.active);
      } else active = true;
      if (sources.some((s) => s.id === item.id)) fail(`四体系源配置出现重复 id：${item.id}`);
      sources.push({ id: item.id, name: item.name, group: g.group, file: g.file, active, source: item });
    }
  }
  for (const g of EXPECTED_ENTRY_GROUPS) {
    const inGroup = sources.filter((s) => s.group === g.group);
    const act = inGroup.filter((s) => s.active).length;
    const pas = inGroup.filter((s) => !s.active).length;
    if (inGroup.length === g.total && act !== g.active) fail(`${g.file} active 数应为 ${g.active}（当前 ${act}）`);
    if (inGroup.length === g.total && pas !== g.passive) fail(`${g.file} passive 数应为 ${g.passive}（当前 ${pas}）`);
  }
  const expectedSourceById = new Map(sources.map((s) => [s.id, s]));
  for (const s of sources) if (!isRecord(entries[s.id])) fail(`combat_presentation.entries 缺少条目：${s.id}（${s.name}）`);
  for (const id of Object.keys(entries)) if (!expectedSourceById.has(id)) fail(`combat_presentation.entries 出现源配置中不存在的条目：${id}`);
  if (Object.keys(entries).length !== 61) fail(`combat_presentation.entries 应为 61 条（当前 ${Object.keys(entries).length}）`);
  const activeSources = sources.filter((s) => s.active);
  const passiveSources = sources.filter((s) => !s.active);
  if (activeSources.length !== 43) fail(`四体系 active 应为 43 条（当前 ${activeSources.length}）`);
  if (passiveSources.length !== 18) fail(`四体系 passive 应为 18 条（当前 ${passiveSources.length}）`);

  // 由源配置推导状态与目标口径。
  const mapSourceStatus = (status) => (status === 'sealed' ? 'seal' : status);
  const effectsOf = (def) => {
    if (def.group === 'equipment') return def.source.active ? [def.source.active] : [];
    const list = [];
    if (isRecord(def.source.effect)) list.push(def.source.effect);
    // issue #4：SkillRpgDef.effects 多效果与 effect 并存（推导状态/目标时一并计入）
    if (Array.isArray(def.source.effects)) for (const e of def.source.effects) if (isRecord(e)) list.push(e);
    if (Array.isArray(def.source.extraEffects)) for (const e of def.source.extraEffects) if (isRecord(e)) list.push(e);
    return list;
  };
  const effectKind = (def) => {
    if (def.group === 'equipment') return def.source.active?.kind;
    return def.source.effect?.kind;
  };
  const statusesOfEffect = (eff) => {
    if (!isRecord(eff)) return [];
    if (['control', 'buff', 'debuff'].includes(eff.kind)) return eff.status ? [mapSourceStatus(eff.status)] : [];
    if (['counter', 'guard', 'reveal', 'purify', 'heal', 'revive'].includes(eff.kind)) return [eff.kind];
    return [];
  };
  const allowedTargetsForStatusEffect = (eff, def) => {
    if (!isRecord(eff)) return [...TARGET_MODES];
    if (eff.scope === 'all-enemies') return ['all-enemies'];
    if (eff.scope === 'party') return ['party'];
    if (eff.scope === 'self') return ['self'];
    if (eff.scope === 'lowest') return ['lowest'];
    if (eff.scope === 'target') {
      if (eff.targetHolder) return ['ally'];
      if (def?.group === 'skill' && def.source.target === 'single-ally') return ['ally'];
      return ['enemy'];
    }
    if (eff.kind === 'reveal') return ['enemy', 'all-enemies', 'self', 'party', 'ally'];
    // 护法类 guard 状态只挂在施法者自身（systems.ts）；拦截队友伤害由 combat.ts 查找带 guard 的队友并播 guard-intercept。
    if (eff.kind === 'guard') return ['self'];
    if (eff.kind === 'counter') return ['self'];
    if (eff.kind === 'heal') return ['self'];
    if (eff.kind === 'revive') return ['fallen'];
    if (eff.kind === 'purify') return ['enemy'];
    if (['control', 'debuff', 'damage'].includes(eff.kind)) return ['enemy'];
    if (eff.kind === 'buff') return ['self'];
    return [...TARGET_MODES];
  };
  const allowedPrimaryTargets = (def) => {
    const primary = def.group === 'equipment' ? def.source.active : def.source.effect;
    if (!isRecord(primary)) return null;
    const kind = primary.kind;
    if (kind === 'reveal') return ['enemy', 'all-enemies', 'self', 'party', 'ally'];
    if (primary.scope === 'all-enemies') return ['all-enemies'];
    if (primary.scope === 'party') return ['party'];
    if (primary.scope === 'self') return ['self'];
    if (primary.scope === 'lowest') return ['lowest'];
    if (primary.scope === 'target') return primary.targetHolder ? ['ally'] : ['enemy'];
    if (kind === 'guard') return ['self'];
    if (kind === 'counter') return ['self'];
    if (kind === 'heal') return ['self'];
    if (kind === 'revive') return ['fallen'];
    if (kind === 'purify') return ['enemy'];
    if (['control', 'debuff', 'damage'].includes(kind)) return ['enemy'];
    if (kind === 'buff') return ['self'];
    return null;
  };

  const validatePhase = (where, phase) => {
    if (!isRecord(phase)) {
      fail(`${where} 缺失或不是对象`);
      return;
    }
    if (phase.motion !== undefined) {
      if (!isStr(phase.motion)) fail(`${where}.motion 应为非空字符串`);
      else if (!motions[phase.motion]) fail(`${where}.motion 在 anims.motions 中不存在：${phase.motion}`);
    }
    if (phase.fx !== undefined) checkFxRef(`${where}.fx`, phase.fx);
    if (phase.fx2 !== undefined) checkFxRef(`${where}.fx2`, phase.fx2);
    if (phase.sfx !== undefined && !isStr(phase.sfx)) fail(`${where}.sfx 应为非空字符串`);
    if (phase.duration !== undefined && (!isNum(phase.duration) || phase.duration <= 0)) fail(`${where}.duration 应为正数`);
    if (phase.label !== undefined && !isStr(phase.label)) fail(`${where}.label 应为非空字符串`);
  };

  const activeMeta = []; // 渲染与统计用
  const passiveMeta = [];
  for (const def of sources) {
    const entry = entries[def.id];
    const where = `entries.${def.id}`;
    if (!isRecord(entry)) continue;
    if (entry.name !== def.name) fail(`${where}.name 应为源配置名称「${def.name}」，实际「${raw(entry.name)}」`);
    if (entry.group !== def.group) fail(`${where}.group 应为 ${def.group}，实际 ${raw(entry.group)}`);
    if (entry.active !== def.active) fail(`${where}.active 应为 ${def.active}，实际 ${raw(entry.active)}`);
    if (!ELEMENTS.includes(entry.element)) fail(`${where}.element 非法：${raw(entry.element)}`);
    if (entry.note !== undefined && !isStr(entry.note)) fail(`${where}.note 应为非空字符串`);
    if (!def.active) {
      if (entry.windup !== undefined || entry.burst !== undefined || entry.recover !== undefined) fail(`${where} 为 passive，不应包含 windup/burst/recover（被动只写 trigger）`);
      const trig = entry.trigger;
      if (!isRecord(trig)) {
        fail(`${where}.trigger 缺失（passive 必须给出 trigger）`);
      } else {
        if (!isStr(trig.on)) fail(`${where}.trigger.on 缺失`);
        else if (EXPECTED_PASSIVE_TRIGGER[def.id] && trig.on !== EXPECTED_PASSIVE_TRIGGER[def.id]) fail(`${where}.trigger.on 应为 ${EXPECTED_PASSIVE_TRIGGER[def.id]}（实际 ${trig.on}）`);
        if (!isStr(trig.fx)) fail(`${where}.trigger.fx 缺失`);
        else checkFxRef(`${where}.trigger.fx`, trig.fx);
        if (trig.fx2 !== undefined) checkFxRef(`${where}.trigger.fx2`, trig.fx2);
        if (!isStr(trig.sfx)) fail(`${where}.trigger.sfx 缺失`);
        else checkSfxRef(`${where}.trigger.sfx`, trig.sfx);
        if (trig.label !== undefined && !isStr(trig.label)) fail(`${where}.trigger.label 应为非空字符串`);
      }
      passiveMeta.push({ def, entry });
      continue;
    }

    // active：目标 / 状态 / 命中帧 / 三阶段
    if (!TARGET_MODES.includes(entry.target)) fail(`${where}.target 非法：${raw(entry.target)}`);
    if (!isRecord(entry.windup)) fail(`${where}.windup 缺失`);
    if (!isRecord(entry.burst)) fail(`${where}.burst 缺失`);
    if (!isRecord(entry.recover)) fail(`${where}.recover 缺失`);
    validatePhase(`${where}.windup`, entry.windup);
    validatePhase(`${where}.recover`, entry.recover);

    // 起手：我方固定 combat2-cast；windup fx 必须存在；命中帧 160–260ms
    if (isRecord(entry.windup)) {
      if (!isStr(entry.windup.fx)) fail(`${where}.windup.fx 缺失（我方 active 起手必须有共享起手特效）`);
      else checkFxRef(`${where}.windup.fx`, entry.windup.fx);
      if (entry.windup.sfx !== 'combat2-cast') fail(`${where}.windup.sfx 应为 combat2-cast（实际 ${raw(entry.windup.sfx)}）`);
      else checkSfxRef(`${where}.windup.sfx`, entry.windup.sfx);
      if (!isNum(entry.windup.duration)) fail(`${where}.windup.duration 缺失（命中帧取该值）`);
      else if (entry.windup.duration < 160 || entry.windup.duration > 260) fail(`${where}.windup.duration=${entry.windup.duration}ms 超出合理区间 160–260ms`);
    }
    if (isRecord(entry.recover)) {
      if (!isNum(entry.recover.duration)) fail(`${where}.recover.duration 缺失`);
      else if (entry.recover.duration < 160 || entry.recover.duration > 260) fail(`${where}.recover.duration=${entry.recover.duration}ms 超出合理区间 160–260ms`);
    }

    // 目标口径（按源效果推导）
    const primary = def.group === 'equipment' ? def.source.active : def.source.effect;
    const allowedPrimary = allowedPrimaryTargets(def);
    if (allowedPrimary && !allowedPrimary.includes(entry.target)) fail(`${where}.target=${raw(entry.target)} 与源效果不符（应为 ${allowedPrimary.join(' / ')}）`);
    if (isRecord(primary) && isStr(primary.targetHolder)) {
      if (entry.targetHolder !== primary.targetHolder) fail(`${where}.targetHolder 应为 ${primary.targetHolder}（实际 ${raw(entry.targetHolder)}）`);
    } else if (entry.targetHolder !== undefined) {
      fail(`${where}.targetHolder 不应出现（源效果无 targetHolder）`);
    }

    // 状态集合与每个状态的目标口径
    const expectedStatusMap = new Map();
    for (const eff of effectsOf(def)) for (const s of statusesOfEffect(eff)) expectedStatusMap.set(s, allowedTargetsForStatusEffect(eff, def));
    const actualStatuses = entry.statuses === undefined ? [] : entry.statuses;
    if (!Array.isArray(actualStatuses)) {
      fail(`${where}.statuses 应为数组`);
    } else {
      if (new Set(actualStatuses).size !== actualStatuses.length) fail(`${where}.statuses 存在重复项`);
      for (const s of actualStatuses) {
        if (!isStr(s)) fail(`${where}.statuses 含非字符串项`);
        else if (!REACTIONS.includes(s)) fail(`${where}.statuses 含非 ReactionKind：${s}（源配置 sealed 应映射为 seal）`);
      }
      const expectedSet = [...expectedStatusMap.keys()].sort();
      const actualSet = [...new Set(actualStatuses)].sort();
      if (JSON.stringify(expectedSet) !== JSON.stringify(actualSet)) fail(`${where}.statuses 与源效果不符：应为 [${expectedSet.join(', ')}]，实际 [${actualSet.join(', ')}]`);
    }
    if (entry.statusTargets !== undefined) {
      if (!isRecord(entry.statusTargets)) fail(`${where}.statusTargets 应为对象`);
      else {
        for (const [s, t] of Object.entries(entry.statusTargets)) {
          if (!actualStatuses.includes(s)) fail(`${where}.statusTargets 的 key「${s}」不在 statuses 中`);
          if (!TARGET_MODES.includes(t)) fail(`${where}.statusTargets.${s} 目标非法：${raw(t)}`);
        }
      }
    }
    if (Array.isArray(actualStatuses)) {
      for (const s of actualStatuses) {
        if (!expectedStatusMap.has(s)) continue;
        const effective = entry.statusTargets?.[s] ?? entry.target;
        const allowed = expectedStatusMap.get(s);
        if (!allowed.includes(effective)) fail(`${where} 状态 ${s} 的目标应为 ${allowed.join(' / ')}（可写 target 或 statusTargets.${s}），实际 ${raw(effective)}`);
      }
    }

    // hits 与源配置一致；控制/增益等非伤害条目不应写多段
    const sourceHits = isRecord(def.source.effect) && isInt(def.source.effect.hits) ? def.source.effect.hits : null;
    if (entry.hits !== undefined && (!isInt(entry.hits) || entry.hits < 1 || entry.hits > 9)) fail(`${where}.hits 应为 1–9 的整数`);
    if (sourceHits !== null) {
      if (entry.hits !== sourceHits) fail(`${where}.hits 应与源配置一致（${sourceHits}），实际 ${raw(entry.hits)}`);
    } else if (effectKind(def) !== 'damage' && entry.hits !== undefined) {
      fail(`${where}.hits 不应出现（非伤害条目，源配置无 hits）`);
    }

    // burst：专属 fx、唯一签名音、合法镜头与强度
    const b = isRecord(entry.burst) ? entry.burst : {};
    const expectedSig = `sig-${def.id}`;
    if (!isStr(b.fx)) fail(`${where}.burst.fx 缺失`);
    else if (!(b.fx in cpFx)) fail(`${where}.burst.fx 必须为 combat_presentation.fx 中的专属 preset：${b.fx}`);
    if (b.fx2 !== undefined) checkFxRef(`${where}.burst.fx2`, b.fx2);
    if (b.sfx !== expectedSig) fail(`${where}.burst.sfx 应为 ${expectedSig}（实际 ${raw(b.sfx)}）`);
    else checkSfxRef(`${where}.burst.sfx`, b.sfx);
    if (!isStr(b.camera)) fail(`${where}.burst.camera 缺失`);
    else if (!['hit', 'crit', 'boss', 'guard'].includes(b.camera)) fail(`${where}.burst.camera 应为 hit/crit/boss/guard（实际 ${b.camera}）`);
    else checkCameraRef(`${where}.burst.camera`, b.camera);
    if (!isNum(b.intensity) || b.intensity < 1.0 || b.intensity > 1.8) fail(`${where}.burst.intensity 应在 1.0–1.8（当前 ${raw(b.intensity)}）`);
    if (b.staggerMs !== undefined && (!isInt(b.staggerMs) || b.staggerMs < 40 || b.staggerMs > 200)) fail(`${where}.burst.staggerMs 应为 40–200 的整数`);
    if (b.label !== undefined && !isStr(b.label)) fail(`${where}.burst.label 应为非空字符串`);
    activeMeta.push({ def, entry });
  }

  // 我方 active 全局唯一性与锁定签名清单
  const ourBurstFx = activeMeta.map((m) => m.entry.burst?.fx).filter(isStr);
  const ourBurstFx2 = activeMeta.map((m) => m.entry.burst?.fx2).filter(isStr);
  const ourBurstSfx = activeMeta.map((m) => m.entry.burst?.sfx).filter(isStr);
  const ourSigExpected = OUR_SIG_IDS.map((id) => `sig-${id}`);
  if (ourBurstFx.length !== 43) fail(`我方 active 专属 burst.fx 应为 43 个（当前 ${ourBurstFx.length}）`);
  if (new Set(ourBurstFx).size !== ourBurstFx.length) fail(`我方 active 的 burst.fx 存在共用：${ourBurstFx.filter((x, i) => ourBurstFx.indexOf(x) !== i).join('、')}`);
  if (ourBurstSfx.length !== 43) fail(`我方 active 的 burst.sfx 应为 43 个（当前 ${ourBurstSfx.length}）`);
  if (new Set(ourBurstSfx).size !== ourBurstSfx.length) fail(`我方 active 的 burst.sfx 存在共用：${ourBurstSfx.filter((x, i) => ourBurstSfx.indexOf(x) !== i).join('、')}`);
  for (const sig of ourSigExpected) if (!ourBurstSfx.includes(sig)) fail(`缺少锁定签名音：${sig}`);
  for (const sig of ourBurstSfx) if (!ourSigExpected.includes(sig)) fail(`出现锁定清单外的签名音：${sig}`);

  // ── 6b. combat_presentation.forms：变化形态 7 条（issue #4，对应 combat_forms.json） ──
  const formDefs = isRecord(data.combatForms) && Array.isArray(data.combatForms.forms) ? data.combatForms.forms : [];
  if (formDefs.length !== 7) fail(`combat_forms.json 应为 7 个形态（当前 ${formDefs.length}）`);
  const formDefById = new Map(formDefs.filter(isRecord).map((form) => [form.id, form]));
  for (const id of FORM_IDS) if (!formDefById.has(id)) fail(`combat_forms.json 缺少锁定形态：${id}`);
  const formEntries = isRecord(cp.forms) ? cp.forms : {};
  if (!isRecord(cp.forms)) fail('combat_presentation.forms 缺失');
  for (const key of Object.keys(formEntries)) {
    if (!key.startsWith('form-') || !formDefById.has(key.slice(5))) fail(`combat_presentation.forms 出现未在 combat_forms.json 登记的条目：${key}`);
  }
  if (Object.keys(formEntries).length !== 7) fail(`combat_presentation.forms 应为 7 条（当前 ${Object.keys(formEntries).length}）`);
  const formMeta = [];
  for (const [formId, formDef] of formDefById) {
    const entryId = `form-${formId}`;
    const entry = formEntries[entryId];
    const where = `forms.${entryId}`;
    if (!isRecord(entry)) {
      fail(`combat_presentation.forms 缺少条目：${entryId}`);
      continue;
    }
    if (entry.name !== formDef.name) fail(`${where}.name 应为形态名「${formDef.name}」，实际「${raw(entry.name)}」`);
    if (entry.group !== 'form') fail(`${where}.group 应为 form，实际 ${raw(entry.group)}`);
    if (entry.active !== true) fail(`${where}.active 应为 true`);
    if (!ELEMENTS.includes(entry.element)) fail(`${where}.element 非法：${raw(entry.element)}`);
    if (entry.target !== 'self') fail(`${where}.target 应为 self（入形作用于自身），实际 ${raw(entry.target)}`);
    if (!isRecord(entry.windup)) fail(`${where}.windup 缺失`);
    if (!isRecord(entry.burst)) fail(`${where}.burst 缺失`);
    if (!isRecord(entry.recover)) fail(`${where}.recover 缺失`);
    validatePhase(`${where}.windup`, entry.windup);
    validatePhase(`${where}.recover`, entry.recover);
    if (isRecord(entry.windup)) {
      if (!isStr(entry.windup.fx)) fail(`${where}.windup.fx 缺失（形态起手必须有共享起手特效）`);
      else checkFxRef(`${where}.windup.fx`, entry.windup.fx);
      if (entry.windup.sfx !== 'combat2-cast') fail(`${where}.windup.sfx 应为 combat2-cast（实际 ${raw(entry.windup.sfx)}）`);
      else checkSfxRef(`${where}.windup.sfx`, entry.windup.sfx);
      if (!isNum(entry.windup.duration) || entry.windup.duration < 160 || entry.windup.duration > 260) {
        fail(`${where}.windup.duration=${raw(entry.windup.duration)}ms 超出合理区间 160–260ms`);
      }
    }
    if (isRecord(entry.recover)) {
      if (!isNum(entry.recover.duration) || entry.recover.duration < 160 || entry.recover.duration > 260) {
        fail(`${where}.recover.duration=${raw(entry.recover.duration)}ms 超出合理区间 160–260ms`);
      }
    }
    const b = isRecord(entry.burst) ? entry.burst : {};
    const expectedFormSig = `sig-form-${formId}`;
    if (!isStr(b.fx)) fail(`${where}.burst.fx 缺失`);
    else if (!(b.fx in cpFx)) fail(`${where}.burst.fx 必须为 combat_presentation.fx 中的专属 preset：${b.fx}`);
    if (!isStr(b.fx2)) fail(`${where}.burst.fx2 缺失（形态必须有 sigil 符印）`);
    else checkFxRef(`${where}.burst.fx2`, b.fx2);
    if (b.sfx !== expectedFormSig) fail(`${where}.burst.sfx 应为 ${expectedFormSig}（实际 ${raw(b.sfx)}）`);
    else checkSfxRef(`${where}.burst.sfx`, b.sfx);
    if (!isStr(b.camera)) fail(`${where}.burst.camera 缺失`);
    else if (!['hit', 'crit', 'boss', 'guard'].includes(b.camera)) fail(`${where}.burst.camera 应为 hit/crit/boss/guard（实际 ${b.camera}）`);
    else checkCameraRef(`${where}.burst.camera`, b.camera);
    if (!isNum(b.intensity) || b.intensity < 1.0 || b.intensity > 1.8) fail(`${where}.burst.intensity 应在 1.0–1.8（当前 ${raw(b.intensity)}）`);
    if (b.label !== undefined && !isStr(b.label)) fail(`${where}.burst.label 应为非空字符串`);
    if (entry.formBasicSfx !== `atk-form-${formId}`) fail(`${where}.formBasicSfx 应为 atk-form-${formId}（实际 ${raw(entry.formBasicSfx)}）`);
    if (entry.formRevertSfx !== 'form-revert') fail(`${where}.formRevertSfx 应为 form-revert（实际 ${raw(entry.formRevertSfx)}）`);
    const expectedSkillSfx = (Array.isArray(formDef.formSkills) ? formDef.formSkills : []).map((_, index) => `sig-formskill-${formId}-${index}`);
    if (!Array.isArray(entry.formSkillSfx) || entry.formSkillSfx.length !== expectedSkillSfx.length) {
      fail(`${where}.formSkillSfx 应与 formSkills 数量一致（期望 ${expectedSkillSfx.length} 条，实际 ${Array.isArray(entry.formSkillSfx) ? entry.formSkillSfx.length : raw(entry.formSkillSfx)}）`);
    } else {
      for (const [index, expectedSfx] of expectedSkillSfx.entries()) {
        if (entry.formSkillSfx[index] !== expectedSfx) {
          fail(`${where}.formSkillSfx[${index}] 应为 ${expectedSfx}（实际 ${raw(entry.formSkillSfx[index])}）`);
        }
      }
    }
    if (entry.note !== undefined && !isStr(entry.note)) fail(`${where}.note 应为非空字符串`);
    formMeta.push({ formId, formDef, entry });
  }
  const formBurstFx = formMeta.map((m) => m.entry.burst?.fx).filter(isStr);
  const formBurstFx2 = formMeta.map((m) => m.entry.burst?.fx2).filter(isStr);
  const formBurstSfx = formMeta.map((m) => m.entry.burst?.sfx).filter(isStr);
  const formBasicSfxList = formMeta.map((m) => m.entry.formBasicSfx).filter(isStr);
  const formSkillSfxList = formMeta.flatMap((m) => (Array.isArray(m.entry.formSkillSfx) ? m.entry.formSkillSfx : []));
  const formRevertSfxList = formMeta.map((m) => m.entry.formRevertSfx).filter(isStr);
  if (formBurstFx.length !== 7) fail(`形态专属 burst.fx 应为 7 个（当前 ${formBurstFx.length}）`);
  if (new Set(formBurstFx).size !== formBurstFx.length) fail(`形态的 burst.fx 存在共用：${formBurstFx.filter((x, i) => formBurstFx.indexOf(x) !== i).join('、')}`);
  if (new Set(formBurstSfx).size !== formBurstSfx.length) fail(`形态的 burst.sfx 存在共用：${formBurstSfx.filter((x, i) => formBurstSfx.indexOf(x) !== i).join('、')}`);
  const expectedFormSigs = FORM_IDS.map((id) => `sig-form-${id}`);
  for (const sig of expectedFormSigs) if (!formBurstSfx.includes(sig)) fail(`缺少形态锁定签名音：${sig}`);
  if (new Set(formBasicSfxList).size !== 7) fail(`形态普攻专用音应 7 个且唯一（当前 ${new Set(formBasicSfxList).size}）`);
  if (formSkillSfxList.length !== 11 || new Set(formSkillSfxList).size !== 11) fail(`形态招式专用音应 11 个且唯一（当前 ${formSkillSfxList.length} 条 / 唯一 ${new Set(formSkillSfxList).size}）`);
  if (formRevertSfxList.length !== 7 || formRevertSfxList.some((id) => id !== 'form-revert')) fail('7 个形态的收形复原音应统一为 form-revert');

  // ── 7. 敌方技能 80 条 ───────────────────────────────────────────────────────
  const enemySkills = isRecord(cp.enemySkills) ? cp.enemySkills : {};
  if (!isRecord(cp.enemySkills)) fail('combat_presentation.enemySkills 缺失');
  const expectedSkillNames = EXPECTED_ENEMY_SKILLS;
  for (const name of expectedSkillNames) if (!isRecord(enemySkills[name])) fail(`combat_presentation.enemySkills 缺少：${name}`);
  for (const name of Object.keys(enemySkills)) if (!expectedSkillNames.includes(name)) fail(`combat_presentation.enemySkills 出现预期外技能：${name}`);
  if (Object.keys(enemySkills).length !== ENEMY_SKILL_COUNT) fail(`combat_presentation.enemySkills 应为 ${ENEMY_SKILL_COUNT} 条（当前 ${Object.keys(enemySkills).length}）`);
  const enemyMeta = [];
  for (const name of expectedSkillNames) {
    const entry = enemySkills[name];
    const where = `enemySkills.${name}`;
    if (!isRecord(entry)) continue;
    const info = skillInfo.get(name);
    const slug = ENEMY_SKILL_SLUGS[name];
    if (entry.name !== name) fail(`${where}.name 应为 ${name}`);
    if (entry.group !== 'enemy-skill') fail(`${where}.group 应为 enemy-skill`);
    if (entry.active !== true) fail(`${where}.active 应为 true`);
    if (!ELEMENTS.includes(entry.element)) fail(`${where}.element 非法：${raw(entry.element)}`);
    if (!TARGET_MODES.includes(entry.target)) fail(`${where}.target 非法：${raw(entry.target)}`);
    const allowedTargets = EXPECTED_ENEMY_TARGETS[name] || [];
    if (!allowedTargets.includes(entry.target)) fail(`${where}.target=${raw(entry.target)} 不符合技能语义（允许：${allowedTargets.join(' / ')}）`);
    if (!isRecord(entry.windup)) fail(`${where}.windup 缺失`);
    if (!isRecord(entry.burst)) fail(`${where}.burst 缺失`);
    if (!isRecord(entry.recover)) fail(`${where}.recover 缺失`);
    validatePhase(`${where}.windup`, entry.windup);
    validatePhase(`${where}.recover`, entry.recover);
    if (isRecord(entry.windup)) {
      if (entry.windup.fx !== undefined) checkFxRef(`${where}.windup.fx`, entry.windup.fx);
      if (entry.windup.sfx !== 'combat2-enemy-cast') fail(`${where}.windup.sfx 应为 combat2-enemy-cast（实际 ${raw(entry.windup.sfx)}）`);
      else checkSfxRef(`${where}.windup.sfx`, entry.windup.sfx);
      if (!isNum(entry.windup.duration)) fail(`${where}.windup.duration 缺失`);
      else if (entry.windup.duration < 160 || entry.windup.duration > 260) fail(`${where}.windup.duration=${entry.windup.duration}ms 超出 160–260ms`);
    }
    if (isRecord(entry.recover)) {
      if (!isNum(entry.recover.duration)) fail(`${where}.recover.duration 缺失`);
      else if (entry.recover.duration < 160 || entry.recover.duration > 260) fail(`${where}.recover.duration=${entry.recover.duration}ms 超出 160–260ms`);
    }
    // 状态与源配置一致（sealed → seal）
    const expectedStatuses = info ? [...info.statuses].sort() : [];
    const actualStatuses = entry.statuses === undefined ? [] : entry.statuses;
    if (!Array.isArray(actualStatuses)) fail(`${where}.statuses 应为数组`);
    else {
      if (new Set(actualStatuses).size !== actualStatuses.length) fail(`${where}.statuses 存在重复项`);
      for (const s of actualStatuses) if (!REACTIONS.includes(s)) fail(`${where}.statuses 含非 ReactionKind：${s}`);
      if (JSON.stringify([...new Set(actualStatuses)].sort()) !== JSON.stringify(expectedStatuses)) fail(`${where}.statuses 与 enemies.json 不符：应为 [${expectedStatuses.join(', ')}]，实际 [${[...new Set(actualStatuses)].sort().join(', ')}]`);
    }
    // 控制类技能（stun/seal）必须打向我方单体 enemy
    if (actualStatuses.some((s) => s === 'stun' || s === 'seal') && entry.target !== 'enemy') fail(`${where} 为控制类技能，target 应为 enemy（实际 ${raw(entry.target)}）`);
    if (entry.statusTargets !== undefined) {
      if (!isRecord(entry.statusTargets)) fail(`${where}.statusTargets 应为对象`);
      else for (const [s, t] of Object.entries(entry.statusTargets)) {
        if (!Array.isArray(actualStatuses) || !actualStatuses.includes(s)) fail(`${where}.statusTargets 的 key「${s}」不在 statuses 中`);
        if (!TARGET_MODES.includes(t)) fail(`${where}.statusTargets.${s} 目标非法`);
      }
    }
    // hits：与描述语义对齐
    const desc = info?.descriptions?.join(' ') || '';
    if (entry.hits !== undefined && (!isInt(entry.hits) || entry.hits < 1 || entry.hits > 9)) fail(`${where}.hits 应为 1–9 的整数`);
    if (/双击/.test(desc) && entry.hits !== 2) fail(`${where}.hits 应为 2（描述为「双击」，实际 ${raw(entry.hits)}）`);
    if (/三连/.test(desc) && entry.hits !== 3) fail(`${where}.hits 应为 3（描述为「三连」，实际 ${raw(entry.hits)}）`);
    if (/多段/.test(desc) && entry.hits !== undefined && entry.hits < 2) fail(`${where}.hits 应为多段（≥2），实际 ${entry.hits}`);
    const sourcePower = info?.powers?.length ? Math.max(...info.powers) : 0;
    if (sourcePower === 0 && actualStatuses.length > 0 && entry.hits !== undefined) fail(`${where} 为纯控制技能（power=0），不应写 hits`);
    // 起手/爆发/收势
    const b = isRecord(entry.burst) ? entry.burst : {};
    const expectedEnemySig = `sig-enemy-${slug}`;
    if (!isStr(b.fx)) fail(`${where}.burst.fx 缺失`);
    else if (!(b.fx in cpFx)) fail(`${where}.burst.fx 必须为 combat_presentation.fx 中的专属 preset：${b.fx}`);
    if (b.fx2 !== undefined) checkFxRef(`${where}.burst.fx2`, b.fx2);
    if (b.sfx !== expectedEnemySig) fail(`${where}.burst.sfx 应为 ${expectedEnemySig}（实际 ${raw(b.sfx)}）`);
    else checkSfxRef(`${where}.burst.sfx`, b.sfx);
    if (!isStr(b.camera)) fail(`${where}.burst.camera 缺失`);
    else if (!['boss', 'crit'].includes(b.camera)) fail(`${where}.burst.camera 应为 boss 或 crit（实际 ${b.camera}）`);
    else checkCameraRef(`${where}.burst.camera`, b.camera);
    if (!isNum(b.intensity) || b.intensity < 1.0 || b.intensity > 1.8) fail(`${where}.burst.intensity 应在 1.0–1.8（当前 ${raw(b.intensity)}）`);
    if (b.staggerMs !== undefined && (!isInt(b.staggerMs) || b.staggerMs < 40 || b.staggerMs > 200)) fail(`${where}.burst.staggerMs 应为 40–200 的整数`);
    if (b.label !== undefined && !isStr(b.label)) fail(`${where}.burst.label 应为非空字符串`);
    if (entry.note !== undefined && !isStr(entry.note)) fail(`${where}.note 应为非空字符串`);
    enemyMeta.push({ name, entry, info });
  }
  const enemyBurstFx = enemyMeta.map((m) => m.entry.burst?.fx).filter(isStr);
  const enemyBurstFx2 = enemyMeta.map((m) => m.entry.burst?.fx2).filter(isStr);
  const enemyBurstSfx = enemyMeta.map((m) => m.entry.burst?.sfx).filter(isStr);
  const expectedEnemySigs = Object.values(ENEMY_SKILL_SLUGS).map((slug) => `sig-enemy-${slug}`);
  if (enemyBurstFx.length !== ENEMY_SKILL_COUNT) fail(`敌方技能专属 burst.fx 应为 ${ENEMY_SKILL_COUNT} 个（当前 ${enemyBurstFx.length}）`);
  if (new Set(enemyBurstFx).size !== enemyBurstFx.length) fail(`敌方技能的 burst.fx 存在共用：${enemyBurstFx.filter((x, i) => enemyBurstFx.indexOf(x) !== i).join('、')}`);
  if (new Set(enemyBurstSfx).size !== enemyBurstSfx.length) fail(`敌方技能的 burst.sfx 存在共用：${enemyBurstSfx.filter((x, i) => enemyBurstSfx.indexOf(x) !== i).join('、')}`);
  for (const sig of expectedEnemySigs) if (!enemyBurstSfx.includes(sig)) fail(`缺少敌方技能锁定签名音：${sig}`);
  for (const sig of enemyBurstSfx) if (!expectedEnemySigs.includes(sig)) fail(`出现锁定清单外的敌方签名音：${sig}`);

  // ── 8. Bosses 12 条 ────────────────────────────────────────────────────────
  const bosses = isRecord(cp.bosses) ? cp.bosses : {};
  if (!isRecord(cp.bosses)) fail('combat_presentation.bosses 缺失');
  for (const name of EXPECTED_BOSSES) if (!isRecord(bosses[name])) fail(`combat_presentation.bosses 缺少：${name}`);
  for (const name of Object.keys(bosses)) if (!EXPECTED_BOSSES.includes(name)) fail(`combat_presentation.bosses 出现预期外 Boss：${name}`);
  if (Object.keys(bosses).length !== 12) fail(`combat_presentation.bosses 应为 12 条（当前 ${Object.keys(bosses).length}）`);
  const bossLabelSet = new Set();
  for (const name of EXPECTED_BOSSES) {
    const boss = bosses[name];
    const where = `bosses.${name}`;
    if (!isRecord(boss)) continue;
    const levelInfo = bossByName.get(name);
    const levelKey = levelInfo?.key;
    if (boss.name !== name) fail(`${where}.name 应为 ${name}`);
    if (!ARCHETYPES.includes(boss.archetype)) fail(`${where}.archetype 非法：${raw(boss.archetype)}`);
    if (boss.archetype !== BOSS_ARCHETYPES[name]) fail(`${where}.archetype 应为 ${BOSS_ARCHETYPES[name]}（实际 ${raw(boss.archetype)}）`);
    if (levelKey && isRecord(epLevels[levelKey]) && epLevels[levelKey].archetype !== boss.archetype) fail(`${where}.archetype（${boss.archetype}）与 enemy_presentation.levels.${levelKey}（${epLevels[levelKey].archetype}）不一致`);
    if (boss.motion !== undefined) {
      if (!isStr(boss.motion)) fail(`${where}.motion 应为非空字符串`);
      else if (!motions[boss.motion]) fail(`${where}.motion 在 anims.motions 中不存在：${boss.motion}`);
    }
    if (!isStr(boss.fx)) fail(`${where}.fx 缺失`);
    else if (!(boss.fx in cpFx)) fail(`${where}.fx 必须为 combat_presentation.fx 中的专属入场 preset：${raw(boss.fx)}`);
    if (boss.fx2 !== undefined) {
      if (!isStr(boss.fx2)) fail(`${where}.fx2 应为非空字符串`);
      else if (!(boss.fx2 in cpFx)) fail(`${where}.fx2 必须为 combat_presentation.fx 中的专属符印 preset：${raw(boss.fx2)}`);
    }
    const expectedEnter = EXISTING_BOSS_ENTER[name] || NEW_BOSS_ENTER[name];
    if (boss.sfx !== expectedEnter) fail(`${where}.sfx 应为 ${expectedEnter}（实际 ${raw(boss.sfx)}）`);
    else checkSfxRef(`${where}.sfx`, boss.sfx);
    if (new Set(Object.values(EXISTING_BOSS_ENTER)).has(expectedEnter)) {
      if (boss.roarSfx !== expectedEnter.replace('-enter', '-roar')) fail(`${where}.roarSfx 应为 ${expectedEnter.replace('-enter', '-roar')}（既有专属咆哮，实际 ${raw(boss.roarSfx)}）`);
    } else if (boss.roarSfx !== 'enemy-boss-roar') {
      fail(`${where}.roarSfx 应为既有精灵帧 enemy-boss-roar（实际 ${raw(boss.roarSfx)}）`);
    }
    checkSfxRef(`${where}.roarSfx`, boss.roarSfx);
    if (!isNum(boss.roarAt) || boss.roarAt < 0) fail(`${where}.roarAt 应为非负数`);
    if (!isNum(boss.duration) || boss.duration < 600 || boss.duration > 2000) fail(`${where}.duration 应在 600–2000ms（当前 ${raw(boss.duration)}）`);
    if (isNum(boss.roarAt) && isNum(boss.duration) && boss.roarAt >= boss.duration) fail(`${where}.roarAt=${boss.roarAt} 应早于 duration=${boss.duration}`);
    if (boss.camera !== 'boss') fail(`${where}.camera 应为 boss（实际 ${raw(boss.camera)}）`);
    else checkCameraRef(`${where}.camera`, boss.camera);
    if (!isStr(boss.label)) fail(`${where}.label 缺失`);
    else {
      if (!boss.label.includes(name)) fail(`${where}.label 应包含 Boss 名「${name}」`);
      if (!boss.label.includes('·')) fail(`${where}.label 应为「称号 · 名」格式（缺少 ·）`);
      if (bossLabelSet.has(boss.label)) fail(`${where}.label 与其它 Boss 重复：${boss.label}`);
      bossLabelSet.add(boss.label);
    }
    if (levelKey && isRecord(enemyLevels[levelKey])) {
      const lv = enemyLevels[levelKey];
      for (const skill of lv.skills || []) if (isRecord(skill) && isStr(skill.name) && !(skill.name in enemySkills)) fail(`第 ${levelKey} 难 Boss「${name}」的技能「${skill.name}」不在 enemySkills 中`);
    }
  }
  // 专属 fx 全局唯一性（active burst + 敌方 burst + Boss 入场/符印）
  const bossFxList = [];
  const bossFx2List = [];
  for (const name of EXPECTED_BOSSES) {
    const b = bosses[name];
    if (isRecord(b)) {
      if (isStr(b.fx)) bossFxList.push(b.fx);
      if (isStr(b.fx2)) bossFx2List.push(b.fx2);
    }
  }
  const dedicatedOwners = new Map();
  const claimDedicated = (id, owner) => {
    if (!isStr(id)) return;
    if (!dedicatedOwners.has(id)) dedicatedOwners.set(id, []);
    dedicatedOwners.get(id).push(owner);
  };
  for (const { def, entry } of activeMeta) {
    claimDedicated(entry.burst?.fx, `entries.${def.id}.burst.fx`);
    claimDedicated(entry.burst?.fx2, `entries.${def.id}.burst.fx2`);
  }
  for (const { name, entry } of enemyMeta) {
    claimDedicated(entry.burst?.fx, `enemySkills.${name}.burst.fx`);
    claimDedicated(entry.burst?.fx2, `enemySkills.${name}.burst.fx2`);
  }
  for (const { formId, entry } of formMeta) {
    claimDedicated(entry.burst?.fx, `forms.form-${formId}.burst.fx`);
    claimDedicated(entry.burst?.fx2, `forms.form-${formId}.burst.fx2`);
  }
  for (const name of EXPECTED_BOSSES) {
    const b = bosses[name];
    if (!isRecord(b)) continue;
    claimDedicated(b.fx, `bosses.${name}.fx`);
    claimDedicated(b.fx2, `bosses.${name}.fx2`);
  }
  const dedicatedDup = [...dedicatedOwners.entries()].filter(([, owners]) => owners.length > 1);
  if (dedicatedDup.length) fail(`专属特效 ID 被共用：${dedicatedDup.map(([id, owners]) => `${id}（${owners.join('、')}）`).join('；')}`);
  const dedicatedSet = new Set(dedicatedOwners.keys());
  // 专属特效不得被起手/被动等共享字段复用
  for (const { def, entry } of activeMeta) {
    for (const [field, id] of [['windup.fx', entry.windup?.fx], ['recover.fx', entry.recover?.fx], ['recover.fx2', entry.recover?.fx2]]) {
      if (isStr(id) && dedicatedSet.has(id) && !(entry.burst && (id === entry.burst.fx || id === entry.burst.fx2))) fail(`entries.${def.id}.${field} 复用了专属特效 ${id}`);
    }
  }
  for (const { def, entry } of passiveMeta) {
    for (const [field, id] of [['trigger.fx', entry.trigger?.fx], ['trigger.fx2', entry.trigger?.fx2]]) {
      if (isStr(id) && dedicatedSet.has(id)) fail(`entries.${def.id}.${field} 复用了专属特效 ${id}（被动只能共享或使用自己的非专属 fx）`);
    }
  }
  for (const { name, entry } of enemyMeta) {
    for (const [field, id] of [['windup.fx', entry.windup?.fx], ['windup.fx2', entry.windup?.fx2], ['recover.fx', entry.recover?.fx], ['recover.fx2', entry.recover?.fx2]]) {
      if (isStr(id) && dedicatedSet.has(id) && !(entry.burst && (id === entry.burst.fx || id === entry.burst.fx2))) fail(`enemySkills.${name}.${field} 复用了专属特效 ${id}`);
    }
  }
  for (const { formId, entry } of formMeta) {
    for (const [field, id] of [['windup.fx', entry.windup?.fx], ['recover.fx', entry.recover?.fx], ['recover.fx2', entry.recover?.fx2]]) {
      if (isStr(id) && dedicatedSet.has(id) && !(entry.burst && (id === entry.burst.fx || id === entry.burst.fx2))) fail(`forms.form-${formId}.${field} 复用了专属特效 ${id}`);
    }
  }
  const sigilList = [...ourBurstFx2, ...enemyBurstFx2, ...formBurstFx2, ...bossFx2List];
  if (sigilList.length !== SIGIL_TOTAL) fail(`专属符印（fx2）应为 ${SIGIL_TOTAL} 个（我方 34 + 敌方 ${ENEMY_SKILL_COUNT} + 形态 7 + Boss 12，当前 ${sigilList.length}）`);
  if (new Set(sigilList).size !== sigilList.length) fail(`专属符印 fx2 存在共用：${sigilList.filter((x, i) => sigilList.indexOf(x) !== i).join('、')}`);
  for (const id of sigilList) {
    if (!isRecord(cpFx[id])) fail(`符印 preset 未定义于 combat_presentation.fx：${id}`);
    else if (cpFx[id].shape !== 'sigil') fail(`符印 preset ${id} 的 shape 应为 sigil（实际 ${cpFx[id].shape}）`);
  }
  const bossEnterSfxList = EXPECTED_BOSSES.map((n) => bosses[n]?.sfx).filter(isStr);
  if (new Set(bossEnterSfxList).size !== 12) fail(`Boss 入场 sfx 应 12 个且唯一（当前唯一 ${new Set(bossEnterSfxList).size}）`);
  for (const id of [...bossFxList, ...bossFx2List]) if (isStr(id) && !(id in cpFx)) fail(`Boss 专属 preset 未定义于 combat_presentation.fx：${id}`);
  for (const id of [...ourBurstFx, ...ourBurstFx2, ...enemyBurstFx, ...enemyBurstFx2, ...formBurstFx, ...formBurstFx2, ...bossFxList, ...bossFx2List]) {
    if (isStr(id) && id in animsFx && !(id in cpFx)) fail(`专属特效 ${id} 与 anims.fx 重名或未在 combat_presentation.fx 中定义`);
  }

  // ── 9. 全量引用收集与存在性校验（含 walker 兜底） ──────────────────────────
  const sfxRefs = new Map(); // id -> [where]
  const fxRefs = new Map();
  const SFX_KEYS = new Set(['sfx', 'sfx2', 'windupSfx', 'weaponSfx', 'roarSfx', 'formBasicSfx', 'formRevertSfx']);
  const SFX_ARRAY_KEYS = new Set(['formSkillSfx']);
  const FX_KEYS = new Set(['fx', 'fx2', 'ambientFx']);
  const collectRefs = (node, pathParts, sfxMap, fxMap) => {
    if (Array.isArray(node)) {
      node.forEach((v, i) => collectRefs(v, [...pathParts, `[${i}]`], sfxMap, fxMap));
      return;
    }
    if (!isRecord(node)) return;
    for (const [key, value] of Object.entries(node)) {
      const keyPath = [...pathParts, key];
      if (SFX_KEYS.has(key) && typeof value === 'string') {
        const where = keyPath.join('.');
        if (!sfxMap.has(value)) sfxMap.set(value, []);
        if (!sfxMap.get(value).includes(where)) sfxMap.get(value).push(where);
      } else if ((key === 'keepSfx' || SFX_ARRAY_KEYS.has(key)) && Array.isArray(value)) {
        value.forEach((id, i) => {
          if (typeof id !== 'string') return;
          const where = `${keyPath.join('.')}[${i}]`;
          if (!sfxMap.has(id)) sfxMap.set(id, []);
          if (!sfxMap.get(id).includes(where)) sfxMap.get(id).push(where);
        });
      } else if (FX_KEYS.has(key) && typeof value === 'string') {
        const where = keyPath.join('.');
        if (!fxMap.has(value)) fxMap.set(value, []);
        if (!fxMap.get(value).includes(where)) fxMap.get(value).push(where);
      } else {
        collectRefs(value, keyPath, sfxMap, fxMap);
      }
    }
  };
  collectRefs(a, ['anims'], sfxRefs, fxRefs);
  collectRefs(cp, ['combat_presentation'], sfxRefs, fxRefs);
  // walker 兜底：字段校验尚未覆盖的引用（keepSfx 等）也在此统一校验存在性；check* 内部按 id 去重报错。
  for (const [id, locs] of sfxRefs) checkSfxRef(locs[0], id);
  for (const [id, locs] of fxRefs) checkFxRef(locs[0], id);

  // ── 10. 汇总校验 ───────────────────────────────────────────────────────────
  if (errors.length) {
    report();
    process.exit(1);
  }

  // ── 11. 生成矩阵 ───────────────────────────────────────────────────────────
  const C = (v) => (v === undefined || v === null || v === '' ? '—' : `\`${v}\``);
  const fxCell = (id) => {
    if (!isStr(id)) return '—';
    const p = fxIndex.get(id);
    if (!p) return C(id);
    return `${C(id)}（${p.shape}${p.glyph ? `「${p.glyph}」` : ''}）`;
  };
  const fxCellPlain = (id) => (isStr(id) ? C(id) : '—');
  const sfxChain = (profile) => (isStr(profile.windupSfx) ? `${C(profile.windupSfx)} → ${C(profile.sfx)}` : C(profile.sfx));
  const hitFrameOf = (motionId) => {
    const m = motions[motionId];
    return isRecord(m) && isRecord(m.windup) && isNum(m.windup.duration) ? m.windup.duration : null;
  };
  const hitText = (motionId, prefix = '') => {
    const hf = hitFrameOf(motionId);
    return hf === null ? '—' : `${prefix}${hf}ms`;
  };
  const idleText = (idle) => `bob ${idle?.bob ?? '—'}px / ${idle?.period ?? '—'}ms${idle?.sway !== undefined ? `，sway ${idle.sway}` : ''}${idle?.delay !== undefined ? `，delay ${idle.delay}ms` : ''}`;
  const sourceDescription = (def) => {
    if (isStr(def.source?.description)) return def.source.description;
    if (isStr(def.source?.active?.description)) return def.source.active.description;
    return '—';
  };
  const statusCell = (entry) => {
    if (!entry.active) return '—（passive 无状态反应）';
    if (!Array.isArray(entry.statuses) || entry.statuses.length === 0) return '—（无附加状态）';
    return entry.statuses
      .map((s) => {
        const target = entry.statusTargets?.[s] ?? entry.target ?? '—';
        const r = reactions[s];
        const rText = isRecord(r)
          ? `动作 ${C(r.motion)}，fx ${fxCell(r.fx)}${r.fx2 !== undefined ? ` + ${fxCell(r.fx2)}` : ''}，sfx ${C(r.sfx)}${r.sfx2 !== undefined ? ` + ${C(r.sfx2)}` : ''}，popup ${C(r.popup)}`
          : '（anims.reactions 无定义）';
        return `${C(s)} → 目标 ${C(target)}；反应 ${rText}`;
      })
      .join('<br>');
  };
  const targetCell = (entry) => {
    if (!entry.active) return '—（被动触发，不指定目标）';
    let text = C(entry.target);
    if (entry.targetHolder) text += `（targetHolder：${C(entry.targetHolder)}）`;
    if (isRecord(entry.statusTargets)) {
      const pairs = Object.entries(entry.statusTargets).map(([s, t]) => `${s}→${t}`).join('、');
      if (pairs) text += `<br>statusTargets：${pairs}`;
    }
    return text;
  };
  const windupCell = (entry) => {
    if (!entry.active) {
      const trig = entry.trigger || {};
      return `trigger.on=${C(trig.on)}${trig.label ? `（${trig.label}）` : ''}<br>${fxCell(trig.fx)}${trig.fx2 !== undefined ? ` + ${fxCell(trig.fx2)}` : ''} · ${C(trig.sfx)}`;
    }
    const w = entry.windup || {};
    const motionPart = w.motion ? `motion ${C(w.motion)}` : '场景 cast 动作，windup.motion 未覆写';
    return `cast 起手（${motionPart}）<br>${fxCell(w.fx)} · ${C(w.sfx)} · ${raw(w.duration)}ms`;
  };
  const burstCell = (entry) => {
    if (!entry.active) return '—（passive 无 burst）';
    const b = entry.burst || {};
    const extras = [];
    if (b.staggerMs !== undefined) extras.push(`stagger ${b.staggerMs}ms`);
    if (b.label) extras.push(`label「${b.label}」`);
    return `${fxCell(b.fx)} + ${fxCell(b.fx2)}<br>${C(b.sfx)} · camera ${C(b.camera)} ×${raw(b.intensity)}${extras.length ? `<br>${extras.join(' · ')}` : ''}`;
  };
  const hitFrameCell = (entry) => {
    if (!entry.active) return '—';
    const w = entry.windup || {};
    if (!isNum(w.duration)) return '—';
    let text = `${w.duration}ms`;
    if (isInt(entry.hits) && entry.hits > 1) {
      text += `<br>表现配置 hits=${entry.hits}（预留语义；现行引擎按单段结算）`;
    }
    return text;
  };
  const recoverCell = (entry) => {
    if (!entry.active) return '—';
    const r = entry.recover || {};
    return `收势（${r.motion ? `motion ${C(r.motion)}` : '场景收势，recover.motion 未覆写'}）<br>duration ${raw(r.duration)}ms`;
  };

  // 统计
  const partyCount = EXPECTED_PARTY.filter((id) => isRecord(party[id])).length;
  const partyActionRows = partyCount * 13; // 待机 1 + 连对 4 + 防御/施法/受击/格挡/闪避/胜利/倒地/复活 8
  const enemyLevelRows = expectedLevelKeys.length;
  const themesCovered = THEMES.filter((t) => isRecord(themes[t])).length;
  const activeCount = activeSources.length;
  const passiveCount = passiveSources.length;
  const ourMotionUnique = partyMotionList.length - [...partyMotionCounts.values()].reduce((acc, n) => acc + (n - 1), 0);
  const animsFxCount = Object.keys(animsFx).length;
  const cpFxCount = Object.keys(cpFx).length;
  const dedicatedCount = dedicatedSet.size;
  const combatSfxCount = Object.keys(combatSfx).length;
  const wavCount = Object.entries(combatSfx).filter(([, m]) => isRecord(m) && isStr(m.wav) && fs.existsSync(path.join(ROOT, 'assets', m.wav))).length;
  // 确定性摘要：按锁定 ID 排序，逐条 WAV SHA-256 拼接后再取 SHA-256（与 generate-combat-sfx.mjs 输出口径一致）。
  const wavDigestRows = [];
  for (const id of expectedCombatSfx.keys()) {
    const meta = combatSfx[id];
    if (!isRecord(meta) || !isStr(meta.wav)) continue;
    const wavAbs = path.join(ROOT, 'assets', meta.wav);
    if (fs.existsSync(wavAbs)) wavDigestRows.push({ id, hash: createHash('sha256').update(fs.readFileSync(wavAbs)).digest('hex') });
  }
  wavDigestRows.sort((a, b) => a.id.localeCompare(b.id));
  const wavHashUnique = new Set(wavDigestRows.map((x) => x.hash)).size;
  const wavDigest = createHash('sha256').update(wavDigestRows.map((x) => `${x.id}:${x.hash}`).join('\n')).digest('hex');
  if (wavDigestRows.length !== COMBAT_SFX_TOTAL) fail(`combatSfx WAV 摘要基数应为 ${COMBAT_SFX_TOTAL}（当前 ${wavDigestRows.length}）`);
  if (wavHashUnique !== wavDigestRows.length) fail(`combatSfx WAV SHA-256 存在重复（唯一 ${wavHashUnique}/${wavDigestRows.length}）`);
  const combatSfxUsed = [...expectedCombatSfx.keys()].filter((id) => sfxRefs.has(id));
  const combatSfxUnused = [...expectedCombatSfx.keys()].filter((id) => !sfxRefs.has(id));
  // 运行时自动叠加口径（src/domain/rpg/animator.ts）：
  // 敌方技能爆发帧额外叠 extraHitSfx=['combat2-boss-ult']；hit/critical 等伤害类反应自动叠 combat2-hurt-ally / combat2-hurt-enemy。
  let runtimeAutoSfx = [];
  try {
    const animatorSrc = fs.readFileSync(path.join(ROOT, 'src', 'domain', 'rpg', 'animator.ts'), 'utf8');
    if (animatorSrc.includes("'combat2-boss-ult'")) runtimeAutoSfx = ['combat2-boss-ult'];
  } catch {
    runtimeAutoSfx = [];
  }
  const combatSfxAutoUsed = combatSfxUnused.filter((id) => runtimeAutoSfx.includes(id));
  const combatSfxReservedUnused = combatSfxUnused.filter((id) => !runtimeAutoSfx.includes(id));
  const combatSfxEffectiveUsed = combatSfxUsed.length + combatSfxAutoUsed.length;
  const formSfxIds = Object.keys(formSfx);
  const formSfxUsed = formSfxIds.filter((id) => sfxRefs.has(id));
  const formSfxUnused = formSfxIds.filter((id) => !sfxRefs.has(id));
  if (formSfxUsed.length !== FORM_SFX_TOTAL) {
    fail(`formSfx 配置直引应覆盖 ${FORM_SFX_TOTAL} 条（当前 ${formSfxUsed.length}）：未引用 ${formSfxUnused.join('、') || '（无）'}`);
  }
  const spriteUsed = Object.keys(spriteFrames).filter((id) => sfxRefs.has(id));
  const spriteUnused = Object.keys(spriteFrames).filter((id) => !sfxRefs.has(id));
  const bossSfxUsed = Object.keys(bossSfxMap).filter((id) => sfxRefs.has(id));
  const bossSfxUnused = Object.keys(bossSfxMap).filter((id) => !sfxRefs.has(id));

  const lines = [];
  const push = (...xs) => lines.push(...xs);
  push(
    '# 18 · 打斗表现矩阵',
    '',
    '> 本文件由 [`scripts/build-combat-matrix.mjs`](../scripts/build-combat-matrix.mjs) 从 `config/` 下 9 份配置确定性生成，**请勿手改**；改配置后重跑脚本即可。',
    '>',
    '> - 生成：`node scripts/build-combat-matrix.mjs`；仅校验：`node scripts/build-combat-matrix.mjs --check`（退出码 0=全部通过，1=缺失/引用/唯一性错误）。',
    `> - 配置版本：anims v${a.version} · combat_presentation v${cp.version} · enemy_presentation v${ep.version}；实效枚举：FX_SHAPES ${SHAPES.length} 种、motion ${Object.keys(motions).length} 个、anims.fx ${animsFxCount} 个、combat_presentation.fx ${cpFxCount} 个、ReactionKind ${REACTIONS.length} 种、场景主题 ${THEMES.length} 个。`,
    '> - 命中帧：我方 active 条目 = `entry.windup.duration`；我方普攻/角色动作 = `anims.motions[motion].windup.duration`。',
    '> - 配置口径说明：`target=all-enemies`、`hits>1` 仅存在于 `combat_presentation.enemySkills` 表现配置（按语义预留）；`enemies.json` 敌方技能以结构化 `scope`（single/all）、`weight`、`cooldownTurns`、`usesPerBattle`、气血/阶段条件表达 AI 参数。V2.4.2 战斗引擎支持单目标与 `scope=all` 群体一次结算，`hits>1` 多段仍仅为表现语义、未在敌方技能引擎实现（见 docs/19 §5.4）。',
    '> - 音效顺序：`windupSfx`（前摇）→ `sfx`（命中/主体）→ 目标反应；`reactions[kind].sfx2` 见 §7。运行时时间轴另会自动叠加：命中/暴击等伤害类反应叠阵营受击音 `combat2-hurt-ally` / `combat2-hurt-enemy`，敌方技能爆发帧叠 `combat2-boss-ult`（animator `extraHitSfx`）。',
    '> - 章节导航：§1 覆盖总览 · §2 我方 5 人动作 · §3 81 难敌人 · §4 四体系 61 条（宝物 18） · §5 敌方技能 · §6 Boss 入场 · §7 受击/状态反应 · §8 场景主题 · §9 音效素材 · §10 覆盖结论。',
    ''
  );

  // §1 覆盖总览
  push(
    '## 1. 覆盖总览',
    '',
    table(
      ['维度', '口径 / 期望', '实际', '校验'],
      [
        ['我方角色动作', '5 人 × 13 动作（待机 + 连对 1–4 + 防御/施法/受击/格挡/闪避/胜利/倒地/复活）', `${partyCount} 人 × 13 = ${partyActionRows} 行；除待机外 ${ourMotionUnique}/${partyMotionList.length} 个 motion 独立`, '✅'],
        ['81 难敌人', 'enemies.levels 1–81 逐关 + enemy_presentation 1–81 逐关', `${enemyLevelRows}/${EXPECTED_LEVEL_COUNT} 行；种族模板 ${Object.keys(enemyArchetypes).length}/11；主题 ${themesCovered}/8`, '✅'],
        ['Boss 入场', '12 个 kind=boss 敌方', `${Object.keys(bosses).length}/12；入场 sfx 唯一 ${new Set(bossEnterSfxList).size}/12；专属 fx ${bossFxList.length}+${bossFx2List.length}`, '✅'],
        ['四体系条目', 'skills 20 + treasures 18 + divine 9 + equipment 14 = 61（active 43 / passive 18；宝物 = 17 可掉落 + 旧版照妖镜）', `${sources.length}/61；active ${activeCount}；passive ${passiveCount}`, '✅'],
        ['属性 / CP / 资源（P1）', 'party v2 七维 + enemies base 六维；computeCombatPower 单一口径；技能 cost 气 / 道具 usesPerBattle', `§4.5 覆盖技能 ${data.skillsRpg.skills.length} + 装备/道具 ${data.equipment.equipment.length} + 宝物 ${data.treasures.treasures.length} + 神通 ${data.divineArts.divineArts.length} 条数值/资源字段`, '✅'],
        ['变化形态', 'combat_forms 7 形态（七十二变 5 + 三十六变 2）', `${formMeta.length}/7；签名音/专属 fx/sigil 唯一`, '✅'],
        ['敌方技能', `enemies.json 全部技能名 ${ENEMY_SKILL_COUNT} 条（38 妖类全覆盖）`, `${enemyMeta.length}/${ENEMY_SKILL_COUNT}；12 个 Boss 关全部有招牌技`, '✅'],
        ['受击 / 状态反应', 'REACTION_KINDS 29 种', `${REACTIONS.filter((k) => isRecord(reactions[k])).length}/${REACTIONS.length}`, '✅'],
        ['场景主题', 'ink / river / forest / fire / wind / gold / cloud / spirit', `${themesCovered}/8`, '✅'],
        ['专属特效', `active 43 × (burst.fx + sigil) + 形态 7 × 2 + 敌方 ${ENEMY_SKILL_COUNT} × 2 + Boss 12 × 2`, `${dedicatedCount} 个专属（含 sigil ${sigilList.length} 个），唯一性通过`, '✅'],
        ['共享 / 被动特效', '起手（元素 7 + 敌方 4） + passive 17', `${cpFxCount - dedicatedCount} 个（起手 ${cpFxCount - dedicatedCount - passiveMeta.length} + 被动 ${passiveMeta.length}）`, '✅'],
        ['combatSfx', `${COMBAT_SFX_TOTAL} 条锁定 ID（7 组）`, `${combatSfxCount}/${COMBAT_SFX_TOTAL} 在册（wav ${wavCount}/${COMBAT_SFX_TOTAL} 落盘）；配置直引 ${combatSfxUsed.length}/${COMBAT_SFX_TOTAL} + 运行时自动叠加 ${combatSfxAutoUsed.length}（${combatSfxAutoUsed.map(C).join('、') || '—'}）= ${combatSfxEffectiveUsed}/${COMBAT_SFX_TOTAL} 使用；保留未用 ${combatSfxReservedUnused.length}`, '✅'],
        ['既有音频资产', '9 BGM / 38 精灵帧 / 16 Boss 独立 sfx', `${Object.keys(existingBgm).length} / ${Object.keys(spriteFrames).length} / ${Object.keys(bossSfxMap).length}` , '✅'],
        ['引用完整性', '全部 fx / sfx / motion / camera 引用存在', `FX 引用 ${fxRefs.size} 个唯一 id / SFX 引用 ${sfxRefs.size} 个唯一 id，缺失 0`, '✅'],
      ].map((r) => [r[0], r[1], r[2], r[3]])
    ),
    ''
  );

  // §2 我方角色动作
  push('## 2. 我方 5 人动作矩阵', '', '### 2.1 角色与武器总览', '');
  const partyOverviewRows = [];
  for (const id of EXPECTED_PARTY) {
    const actor = party[id];
    const attacks = actor.attacks || {};
    const labels = ['1', '2', '3', '4'].map((t) => {
      const p = attacks[t] || {};
      return `${t} 档 ${p.label || '—'}（${C(p.motion)} / ${C(p.sfx)}）`;
    }).join('<br>');
    const actorMotions = [...['1', '2', '3', '4'].map((t) => attacks[t]?.motion), ...PARTY_ACTIONS.map((k) => actor[k]?.motion)].filter(isStr);
    const unique = actorMotions.filter((m, i) => actorMotions.indexOf(m) === i).length;
    partyOverviewRows.push([
      actor.name,
      C(id),
      actor.weapon,
      C(actor.weaponSfx),
      idleText(actor.idle),
      labels,
      `${unique}/${actorMotions.length} 独立`,
    ]);
  }
  push(table(['角色', 'id', '武器', 'weaponSfx', '待机（bob / period / sway / delay）', '连对 1–4 档动作要点（motion / sfx）', '动作 motion 独立性'], partyOverviewRows), '');
  push(`### 2.2 逐动作明细（${partyCount} 人 × 13 动作 = ${partyActionRows} 行）`, '');
  const partyDetailRows = [];
  for (const id of EXPECTED_PARTY) {
    const actor = party[id];
    const attacks = actor.attacks || {};
    const actorMotions = [...['1', '2', '3', '4'].map((t) => attacks[t]?.motion), ...PARTY_ACTIONS.map((k) => actor[k]?.motion)].filter(isStr);
    const motionCountsLocal = new Map();
    for (const m of actorMotions) motionCountsLocal.set(m, (motionCountsLocal.get(m) || 0) + 1);
    // 待机
    partyDetailRows.push([
      actor.name,
      '待机',
      `idle（${idleText(actor.idle)}）`,
      '—',
      '—',
      '—',
      `武器：${actor.weapon}（${C(actor.weaponSfx)}）；待机呼吸`,
    ]);
    for (const t of ['1', '2', '3', '4']) {
      const p = attacks[t] || {};
      const tier = comboTiers.get(Number(t)) || {};
      partyDetailRows.push([
        actor.name,
        `攻击 · 连对 ${t} 档（${tier.label ?? '—'}，minCombo ${raw(tier.minCombo)}，×${raw(tier.intensity)}）`,
        C(p.motion),
        hitText(p.motion),
        `${fxCell(p.fx)}${p.fx2 !== undefined ? `<br>+ ${fxCell(p.fx2)}` : ''}`,
        sfxChain(p),
        `武器：${actor.weapon}（${C(actor.weaponSfx)}）；${p.label || '—'}；本动作 motion ${motionCountsLocal.get(p.motion) === 1 ? '独立' : '与其他动作复用'}`,
      ]);
    }
    for (const action of PARTY_ACTIONS) {
      const p = actor[action] || {};
      partyDetailRows.push([
        actor.name,
        PARTY_ACTION_LABELS[action],
        C(p.motion),
        hitText(p.motion),
        `${fxCell(p.fx)}${p.fx2 !== undefined ? `<br>+ ${fxCell(p.fx2)}` : ''}`,
        sfxChain(p),
        `武器：${actor.weapon}（${C(actor.weaponSfx)}）；${p.label || '—'}；motion ${motionCountsLocal.get(p.motion) === 1 ? '独立' : '与其他动作复用'}`,
      ]);
    }
  }
  push(table(['角色', '动作', 'motion', '命中帧（windup.duration）', '特效（fx / fx2）', '音效（windupSfx → sfx）', '备注（武器与区分点）'], partyDetailRows), '');
  push(`> 说明：待机由 \`idle.bob/period/sway/delay\` 驱动（无独立命中帧）；其余动作命中帧取对应 motion 的 \`windup.duration\`。除待机外的 ${partyMotionList.length} 个动作 motion 全局不重复，武器/音色按人物区分（棒 combat-staff、钯 combat-rake、杖 combat-wand、锡杖 combat-crozier、龙马冲阵独立 fx 与音）。`, '');

  // §3 81 难敌人
  push('## 3. 81 难敌人逐关矩阵', '', '### 3.1 敌方 11 种族模板总览', '');
  const archRows = [];
  for (const arch of ARCHETYPES) {
    const def = enemyArchetypes[arch];
    const attacks = (def.attacks || []).map((p, i) => `v${i} ${C(p.motion)} / ${fxCellPlain(p.fx)} / ${C(p.sfx)}`).join('<br>');
    archRows.push([
      arch,
      def.label,
      def.body,
      C(def.palette),
      idleText(def.idle),
      attacks,
      `受击 ${C(def.hurt?.sfx)}；格挡 ${C(def.guard?.sfx)}；闪避 ${C(def.dodge?.sfx)}；阵亡 ${C(def.death?.sfx)}`,
    ]);
  }
  push(table(['种族 key', '模板名', '体型 body', '主色 palette', '待机参数', '普攻变体（attacks[i]：motion / fx / sfx）', '受击 / 应对 / 阵亡音效'], archRows), '');
  push('### 3.2 逐关明细（1–81 难，★ = Boss 关）', '');
  const levelRows = [];
  for (const key of expectedLevelKeys) {
    const lv = enemyLevels[key];
    const epLv = epLevels[key];
    const arch = enemyArchetypes[epLv.archetype];
    const variant = isInt(epLv.attackVariant) ? epLv.attackVariant : 0;
    const attack = arch.attacks?.[variant] || arch.attacks?.[0] || {};
    const theme = themes[epLv.theme] || {};
    const remarkParts = [];
    if (epLv.note) remarkParts.push(epLv.note);
    if (lv.kind === 'boss') remarkParts.push('Boss（入场与招牌技能见 §6）');
    if (Array.isArray(lv.skills) && lv.skills.length) remarkParts.push(`技能：${lv.skills.map((s) => s.name).join('、')}`);
    if (isRecord(lv.mechanic) && isStr(lv.mechanic.name)) remarkParts.push(`机制：${lv.mechanic.name}`);
    levelRows.push([
      `${key}${lv.kind === 'boss' ? ' ★' : ''}`,
      Array.isArray(lv.foes) && lv.foes.length ? lv.foes.join(' / ') : lv.foe,
      lv.kind,
      raw(lv.count),
      `${epLv.archetype}（${arch.label}）`,
      `${epLv.theme}（${theme.label ?? '—'}）`,
      `v${variant} · ×${raw(epLv.scale)}`,
      `${C(attack.motion)}（命中 ${hitText(attack.motion)}）<br>${fxCell(attack.fx)}${attack.fx2 !== undefined ? ` + ${fxCell(attack.fx2)}` : ''}<br>${sfxChain(attack)}`,
      `${C(arch.hurt?.motion)}<br>${fxCell(arch.hurt?.fx)}<br>${C(arch.hurt?.sfx)}`,
      `格挡 ${C(arch.guard?.motion)} · ${fxCellPlain(arch.guard?.fx)} · ${C(arch.guard?.sfx)}<br>闪避 ${C(arch.dodge?.motion)} · ${fxCellPlain(arch.dodge?.fx)} · ${C(arch.dodge?.sfx)}`,
      `${C(arch.death?.motion)}<br>${fxCell(arch.death?.fx)}<br>${C(arch.death?.sfx)}`,
      remarkParts.join('；') || '—',
    ]);
  }
  push(table(['难号', '敌人', 'kind', '数量', '种族模板', '场景主题', 'attackVariant / scale', '普通攻击（motion / fx / sfx / 命中帧）', '受击（motion / fx / sfx）', '应对（格挡 / 闪避）', '阵亡（motion / fx / sfx）', '备注'], levelRows), '');
  push('> 说明：`attackVariant` 取 `anims.actors.enemyArchetypes[archetype].attacks[variant]`；受击/格挡/闪避/阵亡取对应种族模板的 `hurt/guard/dodge/death`。敌方各族 `attacks` 均有 2 个变体（v0/v1），81 关全部有有效映射。`敌人` 列为该关实际出场的 `enemies.json.levels.<难>.foes` 阵容（首项为主敌 `foe`，`数量=阵容长度`）；同一角色在单关内只出现一次，多敌关卡由本关其他角色组成，若本关没有足够的其他角色则只保留实际存在的角色（不复制同名敌人）。', '');

  // §4 四体系 61 条（宝物 18）
  push('## 4. 四体系 61 条技能 / 宝物 / 神通 / 装备表现矩阵', '', '### 4.1 分组统计', '');
  const groupStatRows = [];
  const allActiveDurations = { windup: [], recover: [], intensity: [] };
  for (const g of EXPECTED_ENTRY_GROUPS) {
    const list = sources.filter((s) => s.group === g.group);
    const act = list.filter((s) => s.active).map((s) => entries[s.id]).filter(isRecord);
    const windups = act.map((e) => e.windup?.duration).filter(isNum);
    const recovers = act.map((e) => e.recover?.duration).filter(isNum);
    const intensities = act.map((e) => e.burst?.intensity).filter(isNum);
    allActiveDurations.windup.push(...windups);
    allActiveDurations.recover.push(...recovers);
    allActiveDurations.intensity.push(...intensities);
    const range = (arr, unit = 'ms') => (arr.length ? `${Math.min(...arr)}–${Math.max(...arr)}${unit}` : '—');
    groupStatRows.push([
      GROUP_LABEL[g.group],
      C(g.file),
      list.length,
      act.length,
      list.length - act.length,
      act.length,
      act.length,
      range(windups),
      range(recovers),
      range(intensities, ''),
    ]);
  }
  const allRange = (arr, unit = 'ms') => (arr.length ? `${Math.min(...arr)}–${Math.max(...arr)}${unit}` : '—');
  groupStatRows.push([
    '**合计**', '4 份源配置', sources.length, activeCount, passiveCount, activeCount, activeCount, allRange(allActiveDurations.windup), allRange(allActiveDurations.recover), allRange(allActiveDurations.intensity, ''),
  ]);
  push(table(['体系', '源文件', '条目', 'active', 'passive', '专属 burst.fx', '专属 sigil', 'windup 时长', 'recover 时长', 'intensity 区间'], groupStatRows), '');
  push('### 4.2 逐条明细（61 条：active 43 + passive 18）', '');
  const entryRows = [];
  for (const def of sources) {
    const entry = entries[def.id];
    const remark = isStr(entry.note) ? entry.note : sourceDescription(def);
    entryRows.push([
      C(def.id),
      entry.name,
      entry.group,
      entry.active ? 'active' : 'passive',
      entry.element,
      targetCell(entry),
      windupCell(entry),
      burstCell(entry),
      hitFrameCell(entry),
      recoverCell(entry),
      statusCell(entry),
      remark,
    ]);
  }
  push(table(['id', '名称', 'group', '类型', '元素', '目标', 'windup / 触发', 'burst', '命中帧', 'recover', '状态 → 反应（目标）', '备注'], entryRows), '');
  push(`> 说明：共 ${entryRows.length} 行 = active ${activeCount} + passive ${passiveCount}（技能 20、宝物 18、神通 9、装备/道具 14）。所有 active 条目均有 windup/burst/recover；windup ${allRange(allActiveDurations.windup)}、recover ${allRange(allActiveDurations.recover)}，均在规范 160–260ms 内；intensity ${allRange(allActiveDurations.intensity, '')}，在 1.0–1.8 内；burst.sfx 为唯一 \`sig-<entryId>\`，burst.fx 为专属 preset，不在其它条目/Boss 间共用。issue #4：fenshen-tuxi 删除并入 shenwai-shenfa；bihuo-bishui 拆为 bihuo-jue / bishui-jue；qishier-bian / sanshiliu-bian / dingshen-fa / jinguzhou / shenwai-shenfa 自神通迁入技能；新增 7 主动技能 + 3 被动。`, '');
  push('> 被动 trigger 运行时口径（V2.3 定稿 + issue #4 + V2.4 + issue #5 P1）：18 条均已在表现矩阵登记（每场首次触发/展示一次，label/fx/sfx 来自 `combat_presentation.entries.<id>.trigger`）；规则侧触发与数值接线详见 docs/31 与单元测试。原有宝物/装备被动（神珍显威、九环聚气、袈裟免死等）保持 V2.4 口径；**issue #5 P1 起以下装备被动已接入规则数值**（属性/CP/伤害公式真实生效）：九齿钉钯（破防 ignoreDefPct 15%）、降妖宝杖（对妖/妖王增伤 dmgVsDemonPct 15%）、锁子黄金甲（defFlat +6）、凤翅紫金冠（hpPct +12%）、藕丝步云履（spdFlat +6，命中属性已删除）、九环锡杖（magFlat +6 + mpRegenPct 8%，过渡期按回气结算）、紫金钵盂（mpFlat +20）。', '');
  push('### 4.3 变化形态 7 条（issue #4 · combat_forms.json）', '');
  const formRows = [];
  for (const { formId, formDef, entry } of formMeta) {
    formRows.push([
      C(formId),
      formDef.name,
      formDef.owner === 'sun-wukong' ? '孙悟空' : '猪八戒',
      C(formDef.viaSkill),
      `${raw(formDef.durationOwnTurns)} 行动`,
      entry.element,
      windupCell({ ...entry, active: true }),
      burstCell(entry),
      recoverCell(entry),
      isStr(entry.note) ? entry.note : '—',
    ]);
  }
  push(table(['形态 id', '名称', '持有者', '入形技能', '持续', '元素', 'windup', 'burst', 'recover', '备注'], formRows), '');
  push('> 说明：形态条目 `group=form`、`id=form-<formId>`、`target=self`，与四体系 active 同享三段结构与专属 `burst.fx` + sigil 符印；签名音 `sig-form-<formId>` 全局唯一。形态机制（入形/替换/收法/属性修正）由引擎接入，见 docs/31。', '');

  // §4.3 宝物 18 件逐条映射（V2.4 / issue #3）
  push('### 4.4 宝物 18 件逐条映射（含旧版珍藏照妖镜）', '');
  const RARITY_LABELS = { common: '凡品', fine: '良品', rare: '珍品', epic: '灵品', legendary: '极品' };
  const allSigilCount = [...Object.values(animsFx), ...Object.values(cpFx)].filter((preset) => preset.shape === 'sigil').length;
  const treasureMeta = sources.filter((s) => s.group === 'treasure');
  const treasureRows = [];
  const droppableRarityCounts = {};
  let legacyTreasureCount = 0;
  const proceduralBurstNames = [];
  for (const def of treasureMeta) {
    const entry = entries[def.id] || {};
    const t = def.source || {};
    const legacy = t.legacy === true;
    if (legacy) legacyTreasureCount += 1;
    const rarityLabel = t.rarity ? `${RARITY_LABELS[t.rarity] ?? t.rarity}（${t.rarity}）` : '—';
    if (!legacy && t.rarity) droppableRarityCounts[t.rarity] = (droppableRarityCounts[t.rarity] || 0) + 1;
    const drop = isRecord(t.drop) ? t.drop : {};
    const anchor = legacy
      ? '旧版珍藏 · 不可掉落（旧档保留，可携带使用）'
      : Array.isArray(drop.levels) && drop.levels.length
        ? `第 ${drop.levels.join('、')} 难 · ${Array.isArray(drop.enemyIds) ? drop.enemyIds.join(' / ') : '—'}`
        : '—';
    const b = isRecord(entry.burst) ? entry.burst : {};
    const fx = cpFx[b.fx] || {};
    const w = entry.windup || {};
    const r = entry.recover || {};
    const statusList = Array.isArray(entry.statuses) ? entry.statuses : [];
    const statusText = statusList.length
      ? statusList.map((s) => `${s}→${entry.statusTargets?.[s] ?? entry.target}`).join('、')
      : '—（无附加状态）';
    const targetText = `${C(entry.target)}<br>statuses：${statusText}${entry.hits !== undefined ? `<br>hits=${entry.hits}` : ''}`;
    const motionText = `cast 起手 ${raw(w.duration)}ms → 爆发（camera ${C(b.camera)} ×${raw(b.intensity)}）→ 收势 ${raw(r.duration)}ms`;
    const fxSource = isStr(fx.asset) ? `独立 PNG（${C(fx.asset)}，\`asset_map.fx\` 映射）` : '程序化像素（无外部图、不设 asset）';
    if (!isStr(fx.asset)) proceduralBurstNames.push(`${def.name} ${C(b.fx)}（${fx.shape ?? '—'}）`);
    const note = isStr(entry.note) ? entry.note : sourceDescription(def);
    treasureRows.push([
      C(def.id),
      def.name,
      rarityLabel,
      anchor,
      b.label ? `「${b.label}」` : '—',
      targetText,
      motionText,
      `${fxCell(b.fx)}${isStr(fx.note) ? `<br>${fx.note}` : ''}`,
      fxSource,
      fxCell(b.fx2),
      C(b.sfx),
      note,
    ]);
  }
  push(table(['id', '名称', '稀有度', '获取口径（锚点 / 旧版）', '招式 label', '目标 / 状态 / hits', '动作与时长（windup → burst → recover）', '专属 burst.fx', '特效来源', 'fx2（符印 sigil）', '签名音', '说明'], treasureRows), '');
  const droppableRarityText = Object.entries(droppableRarityCounts).map(([rarity, n]) => `${RARITY_LABELS[rarity] ?? rarity} ${n}`).join(' / ') || '—';
  push(`> 说明：宝物 ${treasureMeta.length} 件 = ${treasureMeta.length - legacyTreasureCount} 件可掉落（${droppableRarityText}）+ ${legacyTreasureCount} 件旧版珍藏（zhaoyao-jing 照妖镜，legacy、不入掉落池，但保留表现条目、专属特效/签名音与 attackDown 效果——自 V2.4 最终修订起由未接线的 reveal 改为已实现的「敌方全体攻击下降 35%、持续 2 回合」，旧档仍可携带使用）。旧 ${treasureMeta.length - proceduralBurstNames.length} 件的专属 burst.fx 沿用 #1 已交付的独立 PNG 特效（\`asset\`=自身 ID）；**V2.4 新增 ${proceduralBurstNames.length} 件宝物的专属 burst.fx 为程序化像素特效（复用 #1 的 43 种 \`FX_SHAPES\` 程序化回退，不设 asset、不新增外部图，\`asset_map.fx\` 保持 170 项）**：${proceduralBurstNames.join('、')}。${proceduralBurstNames.length} 个新 sigil 与既有 ${allSigilCount - proceduralBurstNames.length} 个 sigil（合计 ${allSigilCount} 个）一样保持程序化（仅 glyph/配色区分）；每件宝物的 \`burst.fx\`、\`fx2\`、签名音 \`sig-<id>\` 逐条唯一；9 条新宝物条目的 windup/recover 在既有宝物 180–240ms / 200–250ms 风格上错开为 170–245ms / 190–255ms（轻刺 170/190、中段 185–225ms、重击 235–245ms、极品收势 255ms），camera/intensity 与稀有度、定位相称（凡品偏 hit、珍品/重击偏 crit、极品偏 boss、护身招架用 guard），label 与 37 条 active 条目均不重复。`, '');

  // §4.5 四体系数值 / 资源字段（issue #5 P1 属性公式）
  push('### 4.5 四体系数值 / 资源字段（issue #5 P1 属性公式）', '');
  push('> 属性与战力口径：`config/party.json` v2 七维 `{hp,mp,atk,mag,def,mdef,spd}`（`hit` 已删除）；`config/enemies.json` 关卡 `base` 为 `{hp,atk,def,mag,mdef,spd}`（mag/mdef 缺省派生）；战力统一走 `src/domain/rpg/power.ts` `computeCombatPower`：`CP = round(3×(ATK+MAG)) + round(EHP) + SPD + round(0.3×MP)`（`total` = 已舍入分项之和；`EHP = HP×0.5×(1/(1−r物)+1/(1−r法))`，`r = min(0.75, DEF/(DEF+K(L)))`，`K(L)=120+10L`）。战斗伤害同源：`ATK/MAG × power × 连对/技能连对加成 × (1+增伤) × (1−r)`；反击 `敌 ATK_eff × 0.6 × (1−r物)`；装备/被动在 `systems.prepareParty` 叠加到面板/mods。', '');
  const resourceSummaryRows = [
    ['技能', C('skills_rpg.json'), data.skillsRpg.skills.length, '`cost`（共享气，1–100）；`effect`/`effects`（多效果波次）+ `category`/`target`/`cooldownTurns`/`usesPerBattle`/`formChoices`/`clones`（issue #4）；答错按 `skillFailQiFactor=0.2` 折耗气、不生效不遭反击；MP/前摇（issue #5 P3）暂未配置', 'P1 平衡模拟已入模（伤害/多段/破防/护盾/护法/反击/治疗）'],
    ['宝物', C('treasures.json'), data.treasures.treasures.length, '`usesPerBattle`（每场次数）+ `effect`/`extraEffects`（战斗系统执行）；不含属性面板字段', '未入平衡模拟（需携带/拥有/次数假设）'],
    ['神通', C('divine_arts.json'), data.divineArts.divineArts.length, '`mode` active/passive；主动 `cost`（气）+ `usesPerBattle` + `effect`；被动 `firstStrike`/`seeThrough`/`elementReduce`/`physicalReduce`/`waterBattle`', '未入平衡模拟'],
    ['装备/道具', C('equipment.json'), data.equipment.equipment.length, '`passive` 常驻聚合（atkFlat/magFlat/defFlat/mdefFlat/spdFlat/mpFlat/hpPct/ignoreDefPct/comboDamagePct/dmgVsDemonPct/qiRegenPct/mpRegenPct/deathSave/deathSaveHealPct/immuneTo/bindJinguzhou）；`active` 道具 `usesPerBattle`', '被动已入模；主动道具未入模'],
  ];
  push(table(['体系', '源文件', '条目', '数值 / 资源字段（P1 现状）', '平衡模拟建模范围'], resourceSummaryRows), '');
  push(`#### 4.5.1 技能数值 / 资源字段（${data.skillsRpg.skills.length} 条）`, '');
  const skillFieldRows = data.skillsRpg.skills.map((s) => {
    const e = isRecord(s.effect) ? s.effect : {};
    const effectsCount = Array.isArray(s.effects) && s.effects.length > 0 ? s.effects.length : 1;
    return [
      C(s.id),
      s.name,
      C(s.holder),
      raw(s.cost),
      raw(s.category ?? '招式'),
      raw(s.target),
      raw(s.cooldownTurns),
      raw(s.usesPerBattle),
      effectsCount > 1 ? `${raw(e.kind)}×${effectsCount} 波次` : raw(e.kind),
      raw(e.power),
      raw(e.hits ?? 1),
      raw(e.ignoreDefPct ?? 0),
      raw(e.element),
      raw(e.status),
      raw(e.magnitude),
      raw(e.turns),
      raw(e.scope),
      isStr(s.description) ? s.description : '—',
    ];
  });
  push(table(['id', '名称', 'holder', 'cost（气）', 'category', 'target', '冷却', '次数', 'kind', 'power', 'hits', 'ignoreDefPct', 'element', 'status', 'magnitude', 'turns', 'scope', '说明'], skillFieldRows), '');
  push(`#### 4.5.2 装备 / 道具被动与主动字段（${data.equipment.equipment.length} 条）`, '');
  const equipmentFieldRows = data.equipment.equipment.map((item) => {
    const passive = isRecord(item.passive) ? item.passive : {};
    const passiveText = Object.entries(passive)
      .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : String(v)}`)
      .join(' ') || '—';
    const active = isRecord(item.active) ? item.active : null;
    const activeText = active
      ? Object.entries(active).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('/') : String(v)}`).join(' ')
      : '—';
    return [
      C(item.id),
      item.name,
      C(item.type),
      C(item.holder),
      item.usesPerBattle !== undefined ? item.usesPerBattle : '—',
      passiveText,
      activeText,
      isStr(item.description) ? item.description : '—',
    ];
  });
  push(table(['id', '名称', 'type', 'holder', 'usesPerBattle', 'passive 字段', 'active 字段', '说明'], equipmentFieldRows), '');

  // §5 敌方技能
  push(`## 5. 敌方技能矩阵（${ENEMY_SKILL_COUNT} 条）`, '');
  const enemyRows = [];
  for (const { name, entry, info } of enemyMeta) {
    const slug = ENEMY_SKILL_SLUGS[name];
    const owners = (info?.levels || []).map((l) => `${l.foe}（第 ${l.key} 难${l.kind === 'boss' ? '·Boss' : ''}）`).join('、');
    const desc = isStr(entry.note) ? entry.note : (info?.descriptions?.[0] || '—');
    enemyRows.push([
      name,
      C(slug),
      owners,
      entry.element,
      targetCell(entry),
      entry.hits !== undefined ? entry.hits : '—',
      windupCell({ ...entry, active: true }),
      burstCell(entry),
      hitFrameCell(entry),
      recoverCell(entry),
      statusCell(entry),
      desc,
    ]);
  }
  push(table(['技能名', 'slug', '施放者（关号）', '元素', '目标', 'hits', 'windup', 'burst', '命中帧', 'recover', '状态 → 反应（目标）', '备注'], enemyRows), '');
  push('> 说明：issue #4 M3 起敌方技能扩至 80 条（38 个妖/精/兽敌将全覆盖）。`target`/`hits` 是 `combat_presentation.enemySkills` 的表现配置语义（`enemy` = 打向我方单体、`all-enemies` = 指向我方全体）；`enemies.json` 以 `scope` 表达单体/群体，引擎按 scope 结算（群体技一次防守判定作用于全体存活我方）。控制类（`stun`/`seal`）统一 `target=enemy`；捕获类单体技 `target=enemy`，群体捕获（人种袋/九口擒人）`target=all-enemies`。`windup.sfx` 统一 `combat2-enemy-cast`，`burst.sfx` 为唯一 `sig-enemy-<slug>`。源配置状态映射到反应：`sealed`→`seal`、`capture`→`captured`、`blind`/`poison`→`debuff`（ReactionKind 无专类）。', '');

  // §6 Boss 入场
  push('## 6. Boss 入场演出与招牌技能（12 条）', '');
  const bossRows = [];
  for (const name of EXPECTED_BOSSES) {
    const b = bosses[name];
    const info = bossByName.get(name);
    const lv = info?.lv || {};
    const skills = Array.isArray(lv.skills) && lv.skills.length ? lv.skills.map((s) => s.name).join('、') : '—（无主动技能）';
    const mech = isRecord(lv.mechanic) ? lv.mechanic : {};
    const mechText = mech.name ? `${mech.name}${mech.breakBy ? `；破法/弱点：${mech.breakBy}` : ''}` : (lv.weakness ? `弱点：${lv.weakness}` : '—');
    bossRows.push([
      b.name,
      info?.key ? `${info.key} 难` : '—',
      C(b.archetype),
      fxCell(b.fx),
      fxCell(b.fx2),
      C(b.sfx),
      C(b.roarSfx),
      `${raw(b.roarAt)}ms`,
      C(b.camera),
      b.label,
      `${raw(b.duration)}ms`,
      skills,
      mechText,
    ]);
  }
  push(table(['Boss', '关卡', 'archetype', '入场 fx', 'fx2（符印）', '入场 sfx', 'roarSfx', 'roarAt', 'camera', 'label', 'duration', '招牌技能', '机制 / 破法'], bossRows), '');
  push('> 说明：8 个既有 Boss 沿用 `boss-<slug>-enter` + `boss-<slug>-roar`（黄风怪/白骨精/青牛精/六耳猕猴/牛魔王/青狮精/白象精/大鹏金翅雕）；4 个新增 Boss（红孩儿/黄眉怪/赛太岁/九灵元圣）用新增 `boss-*-enter` 与既有精灵帧 `enemy-boss-roar`。Boss 入场 `motion` 均未覆写（由场景沿用对应种族动作），`camera` 统一 `boss`，`label` 为有辨识度的「称号 · 名」。', '');

  // §7 反应
  push('## 7. 受击 / 状态反应矩阵（29 种 ReactionKind）', '');
  const reactionRows = REACTIONS.map((kind, index) => {
    const r = reactions[kind] || {};
    return [
      index + 1,
      kind,
      REACTION_MEANING[kind] || '—',
      r.motion !== undefined ? `${C(r.motion)}${REACTION_ALIASES.has(r.motion) ? '（动作别名）' : ''}` : '—',
      r.fx !== undefined ? fxCell(r.fx) : '—',
      r.fx2 !== undefined ? fxCell(r.fx2) : '—',
      C(r.sfx),
      C(r.sfx2),
      C(r.camera),
      C(r.flash),
      C(r.popup),
      r.duration !== undefined ? `${r.duration}ms` : '—',
    ];
  });
  push(table(['#', 'ReactionKind', '语义', 'motion', 'fx', 'fx2', 'sfx', 'sfx2', 'camera', 'flash', 'popup', 'duration'], reactionRows), '');
  push('> 说明：`motion` 可为动作别名（`hurt`/`guard`/`dodge`/`down`/`death`/`revive`/`cast`/`victory`/`attack`/`defend`，由场景映射到角色对应动作）或 `anims.motions` 显式 motion id（如短动作 `react-heal`/`react-burn`）；`miss` 不叠加独立动作，沿攻击者挥空收招 + 落空特效/飘字表现。`sfx2` 为第二层音效（如命中冲击 + 暴击音）；`flash` 为闪白/染色，`popup` 为飘字类型（`damage|heal|crit|miss|block|perfect|dodge|shield|revive|status`）。`hit`/`critical` 等伤害类反应还会叠加阵营受击音（`combat2-hurt-ally` / `combat2-hurt-enemy`）；阵亡类使用 `combat2-death-ally` / `combat2-death-enemy`。', '');

  // §8 场景主题
  push('## 8. 场景主题矩阵（8 主题 × 关卡 × 环境层参数）', '');
  const themeRows = THEMES.map((key) => {
    const t = themes[key] || {};
    const levelList = expectedLevelKeys.filter((k) => epLevels[k]?.theme === key);
    const levelText = levelList.length
      ? levelList.map((k) => `${k}${enemyLevels[k]?.kind === 'boss' ? '★' : ''}`).join('、')
      : '—';
    return [
      C(key),
      t.label || '—',
      levelText,
      levelList.length,
      C(t.mistTint),
      C(t.moteTint),
      t.ambientFx !== undefined ? fxCell(t.ambientFx) : '—',
      raw(t.ambientCount),
      t.vignette !== undefined ? C(t.vignette) : '—',
      t.note || '—',
    ];
  });
  push(table(['主题 key', '名称', '关卡（难号，★=Boss）', '关卡数', '雾带 mistTint', '微尘 moteTint', '环境层 ambientFx', 'ambientCount', '暗角 vignette', '备注'], themeRows), '');
  push(`> 说明：低端机按 \`degrade.lowEnd.ambientFactor=${raw(lowEnd?.ambientFactor)}\` 减量、关闭镜头（camera=${raw(lowEnd?.camera)}），粒子上限 \`maxParticles=${raw(lowEnd?.maxParticles)}\`；减弱动效关闭环境层（ambient=${raw(reduced?.ambient)}）、时长缩放 ×${raw(reduced?.durationScale)}。81 关主题全部命中 8 主题之一。`, '');

  // §9 音效素材清单
  push('## 9. 音效素材清单', '', '### 9.1 combatSfx 分组统计与授权', '');
  const lic = audio.combatLicense || {};
  push(`- **授权（combatLicense）**：status = ${lic.status ?? '—'}；source = ${C(lic.source ?? '—')}；note = ${lic.note ?? '—'}。`, `- **存放约定**：\`assets/audio/combat/<id>.wav\`（22050Hz 单声道 16-bit 原创程序化合成；无外部采样/无第三方版权素材）。`, '');
  push(`- **确定性摘要**：${wavDigestRows.length} 条 WAV 的逐条 SHA-256 按 ID 排序拼接后的全体 SHA-256 = ${C(wavDigest)}（${wavHashUnique}/${wavDigestRows.length} 两两不同；与 \`node scripts/generate-combat-sfx.mjs\` 打印的「全体摘要」逐字一致；重复生成逐字节一致、幂等）。`, '');
  const groupStatAudioRows = [];
  for (const g of combatSfxGroups) {
    const metas = g.ids.map((id) => combatSfx[id]).filter(isRecord);
    const roles = new Map();
    for (const m of metas) roles.set(m.role, (roles.get(m.role) || 0) + 1);
    const roleText = [...roles.entries()].map(([r, n]) => `${r} ×${n}`).join('、') || '—';
    const files = [...new Set(metas.map((m) => path.dirname(m.wav)))].join('、') || '—';
    const first = g.ids[0];
    const last = g.ids[g.ids.length - 1];
    groupStatAudioRows.push([
      g.label,
      `${metas.length}/${g.expect}`,
      roleText,
      `${C(first)} … ${C(last)}`,
      `${files}/<id>.wav`,
      lic.status ?? '—',
    ]);
  }
  const extras = extraCombatSfx.length
    ? [ [ '清单外额外 ID', `${extraCombatSfx.length}`, [...new Set(extraCombatSfx.map((id) => combatSfx[id]?.role).filter(isStr))].join('、') || '—', extraCombatSfx.map(C).join('、'), '—', lic.status ?? '—'] ]
    : [];
  push(table(['组', '数量（在册/期望）', 'role 分布', 'ID 范围（首 … 末，完整清单见 9.2）', '文件名', '授权'], [...groupStatAudioRows, ...extras]), '');
  push(`### 9.2 combatSfx 逐条清单（${COMBAT_SFX_TOTAL} 条）`, '');
  const audioRows = [];
  let audioNo = 0;
  for (const g of combatSfxGroups) {
    for (const id of g.ids) {
      const meta = combatSfx[id];
      if (!isRecord(meta)) continue;
      audioNo += 1;
      audioRows.push([
        audioNo,
        g.label,
        C(id),
        meta.name,
        meta.role,
        C(meta.wav),
        lic.status ?? '—',
      ]);
    }
  }
  for (const id of extraCombatSfx) {
    const meta = combatSfx[id];
    if (!isRecord(meta)) continue;
    audioNo += 1;
    audioRows.push([audioNo, '清单外额外 ID', C(id), meta.name, meta.role, C(meta.wav), lic.status ?? '—']);
  }
  push(table(['#', '组', 'ID', '名称', 'role', '文件（相对 assets/）', '授权'], audioRows), '');
  push('### 9.3 既有 sprite 帧引用（38 帧）', '');
  push(`- 既有 \`sprite.frames\` 共 ${Object.keys(spriteFrames).length} 帧；本分支映射/动作配置引用 ${spriteUsed.length} 帧：${spriteUsed.map(C).join('、')}。`);
  push(`- 未引用（保留可用，供旧场景/兜底）：${spriteUnused.length} 帧 —— ${spriteUnused.map(C).join('、') || '（无）'}。`, '');
  const spriteRefRows = [];
  for (const id of Object.keys(spriteFrames)) {
    if (!sfxRefs.has(id)) continue;
    const frame = spriteFrames[id] || {};
    const locs = sfxRefs.get(id) || [];
    spriteRefRows.push([C(id), `${raw(frame.start)}–${raw(frame.end)}ms`, locs.length, locs.map((l) => C(l)).join('<br>')]);
  }
  push(table(['sprite 帧', '帧区间（start–end）', '引用处数', '引用位置（配置路径）'], spriteRefRows), '');
  push('### 9.4 既有 Boss 独立 sfx 引用（16 条）', '');
  const bossSfxRows = [];
  for (const id of Object.keys(bossSfxMap)) {
    const meta = bossSfxMap[id] || {};
    const locs = sfxRefs.get(id) || [];
    const role = id.endsWith('-enter') ? 'Boss 入场' : id.endsWith('-roar') ? 'Boss 咆哮' : 'Boss 专用';
    bossSfxRows.push([C(id), meta.name || '—', role, `${locs.length}/1${locs.length ? '' : '（未引用）'}`, locs.map((l) => C(l)).join('<br>') || '—']);
  }
  push(table(['SFX ID', '名称', '用途', '引用', '引用位置'], bossSfxRows), '');
  push('### 9.5 引用覆盖（配置直引 + 运行时自动叠加）', '');
  const autoText = combatSfxAutoUsed.length
    ? `${combatSfxAutoUsed.map(C).join('、')}（animator 对所有敌方技能在爆发帧额外叠 \`combat2-boss-ult\`）`
    : '（无）';
  push(`- combatSfx：在册 ${combatSfxCount} 条。配置直接引用 ${combatSfxUsed.length} 条；其余 ${combatSfxUnused.length} 条由运行时自动叠加：${autoText}。此外，命中/暴击等伤害类反应由时间轴自动叠加阵营受击音 \`combat2-hurt-ally\` / \`combat2-hurt-enemy\`（这两个 ID 同时已由角色 hurt 配置直接引用）。合计 **${combatSfxUsed.length}（配置直引）+ ${combatSfxAutoUsed.length}（运行时自动）= ${combatSfxEffectiveUsed}/${COMBAT_SFX_TOTAL} 使用**；保留未用 ${combatSfxReservedUnused.length} 条${combatSfxReservedUnused.length ? `：${combatSfxReservedUnused.map(C).join('、')}` : '（无）'}。`);
  push(`- 既有 sprite 帧：${spriteUsed.length}/${Object.keys(spriteFrames).length} 被引用；既有 Boss 独立 sfx：${bossSfxUsed.length}/${Object.keys(bossSfxMap).length} 被引用${bossSfxUnused.length ? `，未引用：${bossSfxUnused.map(C).join('、')}` : ''}。`);
  push(`- BGM：既有 ${Object.keys(existingBgm).length} 首未改动（Boss 关保留「妖王临世」BGM；BGM 配置不在本次矩阵映射范围）。`, '');
  push(`> 说明：\`combatSfx\` 的配置直引只出现在 \`atk-*\`（普攻）、\`sig-*\`（招式/形态/敌方签名）、\`combat2-*\`（分工通用，其中 \`combat2-boss-ult\` 仅由运行时时间轴叠加）与 4 个新增 \`boss-*-enter\`；既有 \`boss-*-enter\`/\`boss-*-roar\` 与精灵帧（如 \`enemy-see-through\`、\`enemy-boss-roar\`、武器音 \`combat-staff\` 等）继续按原 ID 引用。验收统计口径：**配置直引 ${combatSfxUsed.length}/${combatSfxCount} + 运行时自动叠加 ${combatSfxAutoUsed.length}（combat2-boss-ult）= ${combatSfxEffectiveUsed}/${combatSfxCount} 使用${combatSfxReservedUnused.length ? '' : '，无保留未用项'}**。`, '');
  push('### 9.6 变化形态专用音效 formSfx（19 条，V2.4.4）', '');
  const formLic = audio.formLicense || {};
  push(`- **授权（formLicense）**：status = ${formLic.status ?? '—'}；source = ${C(formLic.source ?? '—')}；note = ${formLic.note ?? '—'}。`, `- **存放约定**：\`assets/audio/forms/<id>.wav\`（44.1kHz 立体声 16-bit，豆包 AI 原创生成；与 190 条程序化 \`combatSfx\` 分表登记）。`, `- **覆盖**：${formSfxUsed.length}/${FORM_SFX_TOTAL} 由配置直引；未引用 ${formSfxUnused.length} 条${formSfxUnused.length ? `：${formSfxUnused.map(C).join('、')}` : '（无）'}。收形 1 条由 7 个形态的 \`formRevertSfx\` 引用；形态普攻 7 条、形态招式 11 条分别由 \`formBasicSfx\` / \`formSkillSfx\` 接线。`, '');
  const formAudioRows = formSfxIds.map((id, index) => {
    const meta = formSfx[id];
    const locs = sfxRefs.get(id) || [];
    return [index + 1, C(id), meta.name, meta.role, C(meta.wav), `${locs.length} 处`, locs.map((l) => C(l)).join('<br>') || '—'];
  });
  push(table(['#', 'ID', '名称', 'role', '文件（相对 assets/）', '引用处数', '引用位置（配置路径）'], formAudioRows), '');

  // §10 覆盖统计与无遗漏结论
  push('## 10. 覆盖统计与校验结论', '');
  const conclusionRows = [
    ['我方 5 人 × 13 动作', `${partyCount}/5 人，${partyActionRows}/65 行；除待机外 ${ourMotionUnique}/${partyMotionList.length} 个 motion 独立`, '✅'],
    ['81 难敌人', `${enemyLevelRows}/81 行；12 列均有实际值（难号/敌人/kind/数量/种族/主题/变体缩放/普攻/受击/应对/阵亡/备注）`, '✅'],
    ['12 Boss 入场', `${Object.keys(bosses).length}/12；入场 sfx 唯一 ${new Set(bossEnterSfxList).size}/12；label 唯一 ${bossLabelSet.size}/12`, '✅'],
    ['四体系 61 条', `${sources.length}/61（skill 20、treasure 18、divine 9、equipment 14）；active ${activeCount}/43、passive ${passiveCount}/18；宝物 18 = 17 可掉落 + 旧版照妖镜`, '✅'],
    ['变化形态 7 条', `${formMeta.length}/7；group=form、三段结构、签名音与专属 fx/sigil 唯一`, '✅'],
    [`敌方技能 ${ENEMY_SKILL_COUNT} 条`, `${enemyMeta.length}/${ENEMY_SKILL_COUNT}；签名 ${enemyBurstSfx.length}/${ENEMY_SKILL_COUNT} 唯一`, '✅'],
    ['29 种受击/状态反应', `${REACTIONS.filter((k) => isRecord(reactions[k])).length}/29；含 motion/fx/fx2/sfx/sfx2/camera/flash/popup 口径`, '✅'],
    ['8 大场景主题', `${themesCovered}/8；关卡归属 ${Object.values(epLevels).filter((v) => isRecord(v) && THEMES.includes(v.theme)).length}/81`, '✅'],
    ['专属唯一性', `burst.fx ${BURST_TOTAL}/${BURST_TOTAL}；burst.sfx ${BURST_TOTAL}/${BURST_TOTAL}；专属 fx（含形态/Boss 入场/符印）${dedicatedCount}/${dedicatedCount}；符印 ${sigilList.length}/${SIGIL_TOTAL}；Boss 入场音 12/12`, '✅'],
    ['引用完整性', `FX 引用 ${fxRefs.size} 个唯一 id / ${[...fxRefs.values()].reduce((n, l) => n + l.length, 0)} 处；SFX 引用 ${sfxRefs.size} 个唯一 id / ${[...sfxRefs.values()].reduce((n, l) => n + l.length, 0)} 处；缺失 0`, '✅'],
    ['枚举与形状', `FX_SHAPES ${SHAPES.length}/43 合法；camera ${CAMERA_KEYS.length}/4 预设在册；motion ${Object.keys(motions).length} 个全部可解析`, '✅'],
    ['音效清单', `combatSfx ${combatSfxCount}/${COMBAT_SFX_TOTAL} 在册、WAV ${wavCount}/${COMBAT_SFX_TOTAL} 落盘；配置直引 ${combatSfxUsed.length} + 运行时自动叠加 ${combatSfxAutoUsed.length}（${combatSfxAutoUsed.map(C).join('、') || '—'}）= ${combatSfxEffectiveUsed}/${COMBAT_SFX_TOTAL} 使用（保留未用 ${combatSfxReservedUnused.length}）；formSfx ${formSfxUsed.length}/${FORM_SFX_TOTAL} 配置直引；既有 BGM 9 / sprite 38 / Boss sfx 16 完整`, '✅'],
    ['缺失项', '（无）', '✅'],
  ];
  push(table(['校验项', '结果', '状态'], conclusionRows), '');
  push(
    '',
    `**结论：无遗漏。** 矩阵覆盖 **5 人**（${partyCount}/5）、**81 关**（${enemyLevelRows}/81）、**12 Boss**（${Object.keys(bosses).length}/12）、**61 条四体系条目**（${sources.length}/61：active ${activeCount} + passive ${passiveCount}，含宝物 ${treasureMeta.length} 件 = ${treasureMeta.length - legacyTreasureCount} 可掉落 + ${legacyTreasureCount} 旧版照妖镜）、**7 个变化形态**（${formMeta.length}/7）、**${ENEMY_SKILL_COUNT} 个敌方技能**（${enemyMeta.length}/${ENEMY_SKILL_COUNT}）、**29 种受击/状态反应**（${REACTIONS.filter((k) => isRecord(reactions[k])).length}/29）、**8 个场景主题**（${themesCovered}/8）与 **${COMBAT_SFX_TOTAL} 条 combatSfx**（配置直引 ${combatSfxUsed.length} + 运行时自动叠加 ${combatSfxAutoUsed.length} = ${combatSfxEffectiveUsed}/${COMBAT_SFX_TOTAL} 使用，保留未用 ${combatSfxReservedUnused.length}）；另有 **${FORM_SFX_TOTAL} 条变化形态专用 formSfx**（${formSfxUsed.length}/${FORM_SFX_TOTAL} 配置直引）；所有 \`burst.sfx\` 签名与 \`burst.fx\` 专属特效逐条唯一，全部 \`fx\` / \`sfx\` / \`motion\` / \`camera\` 引用均已解析。脚本自检通过（缺失 0、唯一性通过、覆盖完整），本文件由配置确定性生成。`,
    '',
    `> 复现：\`node scripts/build-combat-matrix.mjs --check\`（仅校验，退出码 0）；\`node scripts/build-combat-matrix.mjs\`（校验并重写本文件，内容逐字节一致）。`,
    ''
  );

  const markdown = `${lines.join('\n')}\n`;
  if (CHECK_ONLY) {
    console.log('[通过] 校验全部通过（--check，不写文件）');
    console.log(`  - 我方 ${partyCount} 人 / ${partyActionRows} 行动作；${enemyLevelRows} 难；${Object.keys(bosses).length} Boss；${sources.length} 条四体系（active ${activeCount} / passive ${passiveCount}）；${formMeta.length} 形态；${enemyMeta.length} 敌方技能；${REACTIONS.length} 反应；${themesCovered} 主题`);
    console.log(`  - 唯一性：burst.fx ${new Set(ourBurstFx).size + new Set(enemyBurstFx).size + new Set(formBurstFx).size}/${BURST_TOTAL}；burst.sfx ${new Set(ourBurstSfx).size + new Set(enemyBurstSfx).size + new Set(formBurstSfx).size}/${BURST_TOTAL}；专属 fx ${dedicatedCount}/${dedicatedCount}；sigil ${sigilList.length}/${SIGIL_TOTAL}`);
    console.log(`  - FX 引用 ${fxRefs.size} 个唯一 id；SFX 引用 ${sfxRefs.size} 个唯一 id；combatSfx ${combatSfxCount}/${COMBAT_SFX_TOTAL}（WAV ${wavCount}/${COMBAT_SFX_TOTAL} 落盘；配置直引 ${combatSfxUsed.length} + 运行时自动叠加 ${combatSfxAutoUsed.length} = ${combatSfxEffectiveUsed}/${COMBAT_SFX_TOTAL} 使用，保留未用 ${combatSfxReservedUnused.length}）`);
    if (warnings.length) {
      console.log(`  - 提示 ${warnings.length} 项（见上）`);
    }
    return;
  }
  fs.writeFileSync(OUT_FILE, markdown, 'utf8');
  const bytes = fs.statSync(OUT_FILE).size;
  const lineCount = markdown.split('\n').length - 1;
  console.log('[完成] 已生成 docs/18_打斗表现矩阵.md');
  console.log(`  - 文件：${lineCount} 行 / ${bytes} 字节（${(bytes / 1024).toFixed(1)} KB）`);
  console.log(`  - 覆盖：我方 ${partyCount} 人 / ${partyActionRows} 行动作；${enemyLevelRows} 难；${Object.keys(bosses).length} Boss；${sources.length} 条四体系（active ${activeCount} / passive ${passiveCount}）；${formMeta.length} 形态；${enemyMeta.length} 敌方技能；${REACTIONS.length} 反应；${themesCovered} 主题`);
  console.log(`  - 唯一性：burst.fx ${BURST_TOTAL}/${BURST_TOTAL}；burst.sfx ${BURST_TOTAL}/${BURST_TOTAL}；专属 fx ${dedicatedCount}/${dedicatedCount}；sigil ${sigilList.length}/${SIGIL_TOTAL}；Boss 入场音 12/12`);
  console.log(`  - 引用：FX ${fxRefs.size} 唯一 id；SFX 引用 ${sfxRefs.size} 唯一 id；combatSfx ${combatSfxCount}/${COMBAT_SFX_TOTAL}（WAV ${wavCount}/${COMBAT_SFX_TOTAL} 落盘；配置直引 ${combatSfxUsed.length} + 运行时自动叠加 ${combatSfxAutoUsed.length} = ${combatSfxEffectiveUsed}/${COMBAT_SFX_TOTAL} 使用，保留未用 ${combatSfxReservedUnused.length}）；缺失 0`);
  console.log(`  - 结论：无遗漏（5 人 / 81 关 / 12 Boss / 61 条 / 7 形态 / ${ENEMY_SKILL_COUNT} 技能 / 29 反应 / 8 主题）`);
  if (warnings.length) console.log(`  - 提示 ${warnings.length} 项（见上，不阻断）`);
}

try {
  main();
} catch (error) {
  console.error('[脚本异常]', error?.stack || error);
  process.exit(1);
}
