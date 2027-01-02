/**
 * V2.4.1 战斗图标体系 · 纯元数据与纯函数（不依赖 Phaser）。
 *
 * 用途：
 * - 战斗内「技能 / 宝物 / 神通 / 道具」条目徽章的字形与色调（entryIcons.ts 绘制）；
 * - 行动按钮（攻击/技能/宝物/神通/道具/防御/逃跑）的键与标签；
 * - 状态徽章 / 状态飘字前缀的状态字、中文标签与近色。
 *
 * 约定：
 * - 字形一律为单个汉字（取意象，清晰可辨），未知条目回退 `name` 首字 + 按 kind 默认色调；
 * - 宝物优先使用真实序列帧（`treasure-<id>` 纹理，见 entryIcons.ts），本模块只给回退字形/色调；
 * - 色调只描述「色相家族」，具体明暗由 entryIcons.ts 按尺寸/背景派生；tone 与主题玄墨/描金/朱砂统一。
 */

export type EntryIconKind = 'skill' | 'artifact' | 'divine' | 'item' | 'attack' | 'defend' | 'flee';

export type IconTone = 'gold' | 'fire' | 'water' | 'wind' | 'jade' | 'violet' | 'steel' | 'rose' | 'azure';

export interface EntryIconSpec {
  kind: EntryIconKind;
  id?: string;
  name?: string;
  /** 显式覆盖字形（单字；多字时取首字）。 */
  glyph?: string;
  /** 显式覆盖色调。 */
  tone?: IconTone;
  /** 宝物稀有度（影响回退色调与真实序列帧描边）。 */
  rarity?: 'common' | 'fine' | 'rare' | 'epic' | 'legendary';
}

export interface EntryIconGlyphMeta {
  glyph: string;
  tone: IconTone;
}

export interface IconToneColors {
  /** Phaser Graphics 用主色（数值）。 */
  main: number;
  /** 亮色（描金/文字/高光，CSS）。 */
  css: string;
  /** 深色底（与玄墨混色用，CSS）。 */
  soft: string;
  /** 光晕/外发光色（CSS）。 */
  glow: string;
}

// ---------------------------------------------------------------------------
// 色调
// ---------------------------------------------------------------------------

/**
 * 九种色调（青金/火/水/风/玉/紫/钢/胭脂/天青）。
 * 主色刻意偏亮一档，保证叠在玄墨底（#06121f/#0a1a2a）上可读；soft 为同色相暗底。
 */
export const ICON_TONES: Record<IconTone, IconToneColors> = {
  gold: { main: 0xd4a017, css: '#ffd76b', soft: '#3a2c12', glow: '#ffd76b' },
  fire: { main: 0xe0642b, css: '#ff9a5c', soft: '#3a1a12', glow: '#ff8a3d' },
  water: { main: 0x3f8fbf, css: '#78c6f0', soft: '#122c3a', glow: '#6fb7ff' },
  wind: { main: 0x3fa789, css: '#8fe0c4', soft: '#12302a', glow: '#9fe8d2' },
  jade: { main: 0x2e8b72, css: '#7fe0bf', soft: '#10302a', glow: '#55b99f' },
  violet: { main: 0x8a63d9, css: '#c9a7ff', soft: '#231a3a', glow: '#c9a7ff' },
  steel: { main: 0x8b9bb0, css: '#d5deea', soft: '#1b2634', glow: '#b0c4de' },
  rose: { main: 0xc25a7a, css: '#ff9fbc', soft: '#361a24', glow: '#ff9fbc' },
  azure: { main: 0x4a8fd6, css: '#8fc4ff', soft: '#12283e', glow: '#8fc4ff' },
};

/** 色调 → 四色；未知色调回退描金，避免 UI 画出透明/非法颜色。 */
export function iconToneColors(tone: IconTone): IconToneColors {
  return (ICON_TONES as Record<string, IconToneColors | undefined>)[String(tone)] ?? ICON_TONES.gold;
}

// ---------------------------------------------------------------------------
// 条目字形映射（逐条；取技能/神通/道具意象）
// ---------------------------------------------------------------------------

/** 技能 20 条（与 config/skills_rpg.json 对齐）。 */
export const SKILL_ICON_GLYPHS: Record<string, EntryIconGlyphMeta> = {
  'jingubang-fa': { glyph: '棒', tone: 'gold' },
  'shenwai-shenfa': { glyph: '毛', tone: 'gold' },
  'qishier-bian': { glyph: '变', tone: 'violet' },
  'dingshen-fa': { glyph: '定', tone: 'gold' },
  'jiuchi-hengpa': { glyph: '耙', tone: 'gold' },
  'daoda-yipa': { glyph: '倒', tone: 'jade' },
  'sanshiliu-bian': { glyph: '罡', tone: 'azure' },
  jinguzhou: { glyph: '箍', tone: 'gold' },
  'duoxin-jing': { glyph: '经', tone: 'azure' },
  'duwang-zhenyan': { glyph: '度', tone: 'gold' },
  'jiasha-huti': { glyph: '袈', tone: 'gold' },
  'xiangyao-pibo': { glyph: '杖', tone: 'water' },
  'xiangyao-hengjiang': { glyph: '江', tone: 'water' },
  'juanlian-hufa': { glyph: '帘', tone: 'jade' },
  'hualong-huzhu': { glyph: '龙', tone: 'jade' },
  'yinzong-chongzhen': { glyph: '冲', tone: 'wind' },
  'gonge-feidao': { glyph: '刀', tone: 'rose' },
  'bishui-fa': { glyph: '水', tone: 'water' },
  'shuishe-dun': { glyph: '遁', tone: 'azure' },
  'longma-lingyao': { glyph: '药', tone: 'jade' },
};

/** 神通 9 条（与 config/divine_arts.json 对齐：2 主动 + 7 被动）。 */
export const DIVINE_ICON_GLYPHS: Record<string, EntryIconGlyphMeta> = {
  'fatian-xiangdi': { glyph: '法', tone: 'gold' },
  'santou-liubi': { glyph: '臂', tone: 'rose' },
  'bihuo-jue': { glyph: '火', tone: 'fire' },
  'bishui-jue': { glyph: '水', tone: 'water' },
  'tongtou-tiebi': { glyph: '铁', tone: 'steel' },
  'huoyan-jinjing': { glyph: '眼', tone: 'fire' },
  'jindou-yun': { glyph: '云', tone: 'azure' },
  'tianpeng-shuizhan': { glyph: '蓬', tone: 'water' },
  'liusha-shuijiang': { glyph: '将', tone: 'water' },
};

/** 道具 4 条（与 config/equipment.json 的 type=item 对齐）。 */
export const ITEM_ICON_GLYPHS: Record<string, EntryIconGlyphMeta> = {
  'jiuming-haomao': { glyph: '毛', tone: 'gold' },
  'dingfeng-dan': { glyph: '丹', tone: 'jade' },
  pantao: { glyph: '桃', tone: 'rose' },
  'renshen-guo': { glyph: '果', tone: 'jade' },
};

/** 按 kind 的默认回退字形（name 为空时使用）。 */
const KIND_DEFAULT_GLYPH: Record<EntryIconKind, string> = {
  skill: '技',
  artifact: '宝',
  divine: '通',
  item: '物',
  attack: '攻',
  defend: '守',
  flee: '逃',
};

/** 按 kind 的默认回退色调（未知 id 且未指定 tone 时使用）。 */
const KIND_DEFAULT_TONE: Record<EntryIconKind, IconTone> = {
  skill: 'gold',
  artifact: 'gold',
  divine: 'azure',
  item: 'jade',
  attack: 'gold',
  defend: 'azure',
  flee: 'steel',
};

const RARITY_TONES: Record<string, IconTone> = {
  common: 'steel',
  fine: 'jade',
  rare: 'azure',
  epic: 'violet',
  legendary: 'gold',
};

/** 稀有度 → 色调：common→steel、fine→jade、rare→azure、epic→violet、legendary→gold；未知/缺省→gold。 */
export function rarityTone(rarity?: string): IconTone {
  if (typeof rarity !== 'string') return 'gold';
  return RARITY_TONES[rarity.trim().toLowerCase()] ?? 'gold';
}

/** 取字符串首个可见字符（正确跳过代理对/空白）；无字符返回 ''。 */
function firstGlyph(raw: string | undefined): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return Array.from(trimmed)[0] ?? '';
}

/** 显式 glyph 规整为单字；非法/空白返回 ''。 */
function explicitGlyph(raw: string | undefined): string {
  return firstGlyph(raw);
}

function lookupTable(kind: EntryIconKind): Record<string, EntryIconGlyphMeta> | null {
  if (kind === 'skill') return SKILL_ICON_GLYPHS;
  if (kind === 'divine') return DIVINE_ICON_GLYPHS;
  if (kind === 'item') return ITEM_ICON_GLYPHS;
  return null;
}

/**
 * 条目 → { glyph, tone }：
 * 1. 显式 `spec.glyph` 优先（取首字）；显式 `spec.tone` 优先；
 * 2. 技能/神通/道具按 id 命中映射表；
 * 3. 未命中：`name` 首字 + 按 kind 默认 tone（技能 gold / 神通 azure / 道具 jade / 攻击 gold / 防御 azure / 逃跑 steel）；
 * 4. 宝物：`name` 首字 + `rarityTone(rarity)`（无稀有度回退 gold）；
 * 5. name 也为空：按 kind 的默认字（技/宝/通/物/攻/守/逃）。
 */
export function entryIconGlyph(spec: EntryIconSpec): EntryIconGlyphMeta {
  const kind: EntryIconKind = spec.kind;
  const table = lookupTable(kind);
  const known = table && typeof spec.id === 'string' ? table[spec.id] : undefined;
  const defaultTone: IconTone =
    kind === 'artifact' ? rarityTone(spec.rarity) : (known?.tone ?? KIND_DEFAULT_TONE[kind] ?? 'gold');
  const tone: IconTone = spec.tone ?? defaultTone;
  const glyph =
    explicitGlyph(spec.glyph) || known?.glyph || firstGlyph(spec.name) || KIND_DEFAULT_GLYPH[kind] || '宝';
  return { glyph, tone };
}

// ---------------------------------------------------------------------------
// 状态图标元数据（与领域状态/提示口径保持同字/近色）
// ---------------------------------------------------------------------------

export interface StatusIconMeta {
  /** 状态单字（火/定/护/盾/反/降/升/防/闪/封；未知「效」）。 */
  glyph: string;
  /** 中文标签（灼烧/定身/护法/护盾/反击/攻击下降/攻击提升/防御提升/闪避/封印）。 */
  label: string;
  /** Phaser 数值色。 */
  color: number;
  /** 同色 CSS。 */
  css: string;
  /** 所属色调。 */
  tone: IconTone;
}

/**
 * 13 种战斗状态：与领域 effectCues.statusDisplayMeta 同字/近色（本模块为唯一实现口径）。
 * 顺序：燃烧/控制/防护/增益/减益/闪避/封印。
 */
export const STATUS_ICON_META: Record<string, StatusIconMeta> = {
  burn: { glyph: '火', label: '灼烧', color: 0xff8a3d, css: '#ff8a3d', tone: 'fire' },
  stun: { glyph: '定', label: '定身', color: 0xffd76b, css: '#ffd76b', tone: 'gold' },
  guard: { glyph: '护', label: '护法', color: 0x55b99f, css: '#55b99f', tone: 'jade' },
  shield: { glyph: '盾', label: '护盾', color: 0x6fb7ff, css: '#6fb7ff', tone: 'azure' },
  counter: { glyph: '反', label: '反击', color: 0xffb347, css: '#ffb347', tone: 'gold' },
  attackDown: { glyph: '降', label: '攻击下降', color: 0xff7a7a, css: '#ff7a7a', tone: 'rose' },
  attackUp: { glyph: '升', label: '攻击提升', color: 0x7fe08f, css: '#7fe08f', tone: 'jade' },
  defenseUp: { glyph: '防', label: '防御提升', color: 0x6fb7ff, css: '#6fb7ff', tone: 'azure' },
  dodge: { glyph: '闪', label: '闪避', color: 0xc9a7ff, css: '#c9a7ff', tone: 'violet' },
  sealed: { glyph: '封', label: '封印', color: 0x9aa7b8, css: '#9aa7b8', tone: 'steel' },
  blind: { glyph: '盲', label: '失明', color: 0xb79cff, css: '#b79cff', tone: 'violet' },
  poison: { glyph: '毒', label: '中毒', color: 0x9be06f, css: '#9be06f', tone: 'jade' },
  capture: { glyph: '擒', label: '被擒', color: 0xffb347, css: '#ffb347', tone: 'gold' },
};

/** 未知状态回退：字形「效」、近色 #b0c4de、tone steel；label 回显原 kind。 */
const UNKNOWN_STATUS_COLOR = 0xb0c4de;
const UNKNOWN_STATUS_CSS = '#b0c4de';

/**
 * 非状态图标别名（V2.4.1 追加）：供「附加效果」提示卡 / 飘字前缀等复用状态图标渲染。
 * 这些 key **不是**战斗状态，不加入 STATUS_ICON_META / STATUS_ICON_KEYS（保持 10 项状态不变）。
 * - fire 火 / water 水 / wind 风：元素附加伤害；
 * - damage 伤 / heal 愈 / purify 净 / reveal 照 / other 效：效果类别。
 */
export const STATUS_ICON_ALIASES: Record<string, StatusIconMeta> = {
  fire: { glyph: '火', label: '火伤', color: 0xff8a3d, css: '#ff8a3d', tone: 'fire' },
  water: { glyph: '水', label: '水系', color: 0x6fc5ff, css: '#6fc5ff', tone: 'water' },
  wind: { glyph: '风', label: '风系', color: 0x8fe3b0, css: '#8fe3b0', tone: 'wind' },
  damage: { glyph: '伤', label: '伤害', color: 0xff7a6a, css: '#ff7a6a', tone: 'rose' },
  heal: { glyph: '愈', label: '治疗', color: 0x7fe08f, css: '#7fe08f', tone: 'jade' },
  purify: { glyph: '净', label: '净化', color: 0xa8ecff, css: '#a8ecff', tone: 'azure' },
  reveal: { glyph: '照', label: '识破', color: 0xffe7ae, css: '#ffe7ae', tone: 'gold' },
  other: { glyph: '效', label: '其他', color: 0xb0c4de, css: '#b0c4de', tone: 'steel' },
};

/**
 * 状态/图标 kind → { glyph, label, color, css, tone }：
 * 1. 10 种真实状态（STATUS_ICON_META）；
 * 2. 非状态图标别名（STATUS_ICON_ALIASES：fire/water/wind/damage/heal/purify/reveal/other）；
 * 3. 未知回退「效」+ 原 kind + #b0c4de（tone steel）。
 */
export function statusIconMeta(kind: string): StatusIconMeta {
  const found = (STATUS_ICON_META as Record<string, StatusIconMeta | undefined>)[String(kind)];
  if (found) return found;
  const alias = (STATUS_ICON_ALIASES as Record<string, StatusIconMeta | undefined>)[String(kind)];
  if (alias) return alias;
  return {
    glyph: '效',
    label: typeof kind === 'string' && kind.length > 0 ? kind : '效果',
    color: UNKNOWN_STATUS_COLOR,
    css: UNKNOWN_STATUS_CSS,
    tone: 'steel',
  };
}

/** 状态图标支持的已知 kind 列表（与 STATUS_ICON_META 键一致）。 */
export const STATUS_ICON_KEYS: readonly string[] = Object.keys(STATUS_ICON_META);

// ---------------------------------------------------------------------------
// 行动按钮键与标签
// ---------------------------------------------------------------------------

export type ActionIconKey = 'attack' | 'skill' | 'artifact' | 'divine' | 'item' | 'defend' | 'flee';

/** 行动菜单 7 键（固定顺序，与 CombatScene ACTIONS 一致）。 */
export const ACTION_ICON_KEYS: readonly ['attack', 'skill', 'artifact', 'divine', 'item', 'defend', 'flee'] = [
  'attack',
  'skill',
  'artifact',
  'divine',
  'item',
  'defend',
  'flee',
] as const;

/** 行动键 → 中文标签（与战斗行动菜单一致）。 */
export const ACTION_ICON_LABELS: Record<ActionIconKey, string> = {
  attack: '攻击',
  skill: '技能',
  artifact: '宝物',
  divine: '神通',
  item: '道具',
  defend: '防御',
  flee: '逃跑',
};
