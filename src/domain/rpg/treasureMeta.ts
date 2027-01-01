import type { TreasureDef, TreasureRarity, TreasureStats } from '../../config/gameConfig';

/**
 * 宝物元数据（issue #3 / V2.4）：稀有度、颜色、星级、标签与展示文案。
 * 纯常量 + 纯格式化函数；不读存档、不参与战斗计算。
 * 数值口径与 `config/treasure_drop_rules.json` 的冻结表一致，由配置校验把关。
 */

/** 队伍级宝物栏槽位数（可空，满槽不替换）。 */
export const TREASURE_LOADOUT_SLOTS = 3;
/** 三槽合计后任一属性的上限（全队加成，小数）。 */
export const TREASURE_STAT_CAP = 0.2;
/** 单件宝物任一属性的上限（小数）。 */
export const TREASURE_STAT_ITEM_CAP = 0.08;

/** 朱砂点缀色：所有稀有度共用的印章/高光强调色。 */
export const TREASURE_ACCENT_COLOR = '#C41E3A';

/** 稀有度从低到高；掉落权重表、图鉴筛选与校验均按此顺序。 */
export const TREASURE_RARITY_ORDER: readonly TreasureRarity[] = [
  'common',
  'fine',
  'rare',
  'epic',
  'legendary',
] as const;

export interface TreasureRarityMeta {
  /** 中文档位名：凡品 / 良品 / 珍品 / 灵品 / 极品 */
  label: string;
  /** 星级 1–5 */
  stars: number;
  /** 主色（CSS 字符串） */
  color: string;
  /** 主色（Phaser 数值色） */
  colorHex: number;
  /** 朱砂点缀色（印章、描边高光） */
  accent: string;
  /** 可出现难度说明（与冻结掉落权重表一致） */
  difficultyNote: string;
  /** 是否仅地狱可掉落（极品专属） */
  legendaryOnlyHell: boolean;
}

/**
 * 五档稀有度元数据。
 * 颜色：common #CFC8B8 / fine #58C29A / rare #5B9BFF / epic #C08AFF / legendary #FFC857，
 * 朱砂点缀 #C41E3A。diffcultyNote 依据冻结权重表：
 * 基础 70/25/5（不出灵品、极品）、困难 20/45/30/5（不出极品）、地狱 10/35/40/15（不出凡品）。
 */
export const TREASURE_RARITY_META: Record<TreasureRarity, TreasureRarityMeta> = {
  common: {
    label: '凡品',
    stars: 1,
    color: '#CFC8B8',
    colorHex: 0xcfc8b8,
    accent: TREASURE_ACCENT_COLOR,
    difficultyNote: '基础 / 困难可掉落',
    legendaryOnlyHell: false,
  },
  fine: {
    label: '良品',
    stars: 2,
    color: '#58C29A',
    colorHex: 0x58c29a,
    accent: TREASURE_ACCENT_COLOR,
    difficultyNote: '基础 / 困难 / 地狱可掉落',
    legendaryOnlyHell: false,
  },
  rare: {
    label: '珍品',
    stars: 3,
    color: '#5B9BFF',
    colorHex: 0x5b9bff,
    accent: TREASURE_ACCENT_COLOR,
    difficultyNote: '基础 / 困难 / 地狱可掉落',
    legendaryOnlyHell: false,
  },
  epic: {
    label: '灵品',
    stars: 4,
    color: '#C08AFF',
    colorHex: 0xc08aff,
    accent: TREASURE_ACCENT_COLOR,
    difficultyNote: '困难 / 地狱可掉落',
    legendaryOnlyHell: false,
  },
  legendary: {
    label: '极品',
    stars: 5,
    color: '#FFC857',
    colorHex: 0xffc857,
    accent: TREASURE_ACCENT_COLOR,
    difficultyNote: '仅地狱可掉落',
    legendaryOnlyHell: true,
  },
};

function metaFor(rarity: TreasureRarity): TreasureRarityMeta | undefined {
  return (TREASURE_RARITY_META as Record<string, TreasureRarityMeta | undefined>)[String(rarity)];
}

/** 稀有度对应星级（凡品 1★ … 极品 5★）。未知档位按 1★ 兜底（配置校验会先拦截）。 */
export function starsForRarity(rarity: TreasureRarity): number {
  return metaFor(rarity)?.stars ?? 1;
}

/** 稀有度中文标签。未知档位原样回显（配置校验会先拦截）。 */
export function rarityLabel(rarity: TreasureRarity): string {
  return metaFor(rarity)?.label ?? String(rarity);
}

/** 稀有度主色（CSS）。未知档位回退到凡品色，避免 UI 画出透明/非法颜色。 */
export function rarityColor(rarity: TreasureRarity): string {
  return metaFor(rarity)?.color ?? TREASURE_RARITY_META.common.color;
}

/**
 * 百分比展示：最多两位小数，去掉多余尾零。
 * 0.06 → "6%"；0.045 → "4.5%"；0.08 → "8%"。
 */
function formatPct(value: number): string {
  const pct = Math.round(value * 100 * 100) / 100;
  return `${pct}%`;
}

const STAT_ROWS: readonly { key: keyof TreasureStats; label: string }[] = [
  { key: 'atkPct', label: '攻击' },
  { key: 'defPct', label: '防御' },
  { key: 'hpPct', label: '气血' },
];

/**
 * 宝物属性摘要，示例："全队攻击 +6% · 防御 +8% · 气血 +10%"。
 * 只列出大于 0 的属性；全为 0（非法配置，校验会拦截）时返回「无全队属性加成」。
 */
export function formatTreasureStats(stats: TreasureStats): string {
  const parts: string[] = [];
  for (const row of STAT_ROWS) {
    const value = typeof stats?.[row.key] === 'number' && Number.isFinite(stats[row.key]) ? stats[row.key] : 0;
    if (value > 0) parts.push(`${parts.length === 0 ? '全队' : ''}${row.label} +${formatPct(value)}`);
    else if (value < 0) parts.push(`${parts.length === 0 ? '全队' : ''}${row.label} ${formatPct(value)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : '无全队属性加成';
}

/**
 * 来源行（结算奖励卡 / 图鉴）："第 24 难 · 平顶山莲花洞 · 金角大王处获得"。
 * 「第 N 难」优先级：
 *   1. 可选第 4 参 `nan` 为有限数且 ∈ `drop.levels` → 使用实际作战难号（推荐结算卡传 `state.nan`；
 *      解决单敌多难如金刚琢 39/40、火尖枪 28/29/30 等不传 nan 时错显首锚点的问题）；
 *   2. 否则，当 `drop.levels` 与 `drop.enemyIds` 一一对应（如莲花洞 24/25 ↔ 金角/银角、
 *      紫金铃 56/57 ↔ 赛太岁/金毛犼）且传入的 foe 命中 enemyIds 时，取对应的那一难；
 *   3. 否则回退 `drop.levels[0]`（兼容旧调用）。
 * levelName 为空则省略；foe 为空省略「XX处获得」；旧版珍藏无任何锚点则回退「旧版珍藏」。
 */
export function treasureSourceLine(t: TreasureDef, levelName: string, foe: string, nan?: number): string {
  const parts: string[] = [];
  const levels = (Array.isArray(t?.drop?.levels) ? t.drop.levels : []).filter(
    (level): level is number => typeof level === 'number' && Number.isFinite(level),
  );
  const enemies = (Array.isArray(t?.drop?.enemyIds) ? t.drop.enemyIds : []).filter(
    (name): name is string => typeof name === 'string' && name.trim().length > 0,
  );
  const foeName = typeof foe === 'string' ? foe.trim() : '';
  let resolved: number | undefined;
  if (typeof nan === 'number' && Number.isFinite(nan) && levels.includes(nan)) {
    resolved = nan;
  } else if (foeName && levels.length === enemies.length && enemies.length > 0) {
    const matchedIndex = enemies.indexOf(foeName);
    if (matchedIndex >= 0) resolved = levels[matchedIndex];
  }
  if (resolved === undefined) resolved = levels[0];
  if (resolved !== undefined) parts.push(`第 ${resolved} 难`);
  const level = typeof levelName === 'string' ? levelName.trim() : '';
  if (level) parts.push(level);
  if (foeName) parts.push(`${foeName}处获得`);
  if (parts.length > 0) return parts.join(' · ');
  return t?.legacy ? '旧版珍藏' : '来源不详';
}

/**
 * 锚点摘要："第 24、25 难 · 金角大王 / 银角大王"。
 * 无锚点的旧版珍藏回退「旧版珍藏」，其余回退「暂无来源锚点」。
 */
export function treasureAnchorSummary(t: TreasureDef): string {
  const parts: string[] = [];
  const levels = Array.isArray(t?.drop?.levels)
    ? t.drop.levels.filter((nan) => typeof nan === 'number' && Number.isFinite(nan))
    : [];
  if (levels.length > 0) parts.push(`第 ${levels.join('、')} 难`);
  const enemies = Array.isArray(t?.drop?.enemyIds)
    ? t.drop.enemyIds.filter((name) => typeof name === 'string' && name.trim().length > 0)
    : [];
  if (enemies.length > 0) parts.push(enemies.join(' / '));
  if (parts.length > 0) return parts.join(' · ');
  return t?.legacy ? '旧版珍藏' : '暂无来源锚点';
}
