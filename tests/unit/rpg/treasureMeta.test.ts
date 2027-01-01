import { describe, expect, it } from 'vitest';
import type { TreasureDef, TreasureRarity, TreasureStats } from '../../../src/config/gameConfig';
import { TREASURES_CONFIG } from '../../../src/config/gameConfig';
import {
  formatTreasureStats,
  rarityColor,
  rarityLabel,
  starsForRarity,
  TREASURE_ACCENT_COLOR,
  TREASURE_LOADOUT_SLOTS,
  TREASURE_RARITY_META,
  TREASURE_RARITY_ORDER,
  TREASURE_STAT_CAP,
  TREASURE_STAT_ITEM_CAP,
  treasureAnchorSummary,
  treasureSourceLine,
} from '../../../src/domain/rpg/treasureMeta';

const DEFAULT_SOURCE = {
  originalOwner: '测试原主',
  originChapter: '第一回 测试来历',
  encounterChapter: '第二回 测试遭遇',
  edition: '测试底本',
  quote: '测试逐字原文',
  appearance: '测试外观',
  originalFunction: '测试原始功用',
  gameMechanism: '测试游戏机制',
  audit: 'approved' as const,
};

function treasure(overrides: Partial<TreasureDef> & { id: string; rarity: TreasureRarity }): TreasureDef {
  return {
    name: `宝物-${overrides.id}`,
    aliases: [`别名-${overrides.id}`],
    holder: 'party',
    usesPerBattle: 1,
    stats: { atkPct: 0.02, defPct: 0, hpPct: 0 },
    description: '测试描述',
    effect: { kind: 'damage', power: 1 },
    drop: { enabled: true, levels: [24, 25], enemyIds: ['金角大王', '银角大王'], weight: 100 },
    source: DEFAULT_SOURCE,
    ...overrides,
  };
}

const LEGACY = treasure({
  id: 'zhaoyao-jing',
  rarity: 'rare',
  legacy: true,
  effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' },
  drop: { enabled: false, levels: [], enemyIds: [], weight: 100 },
});

describe('宝物元数据：常量与稀有度', () => {
  it('冻结常量：3 槽、单件 0.08、三槽合计 0.20、朱砂点缀 #C41E3A', () => {
    expect(TREASURE_LOADOUT_SLOTS).toBe(3);
    expect(TREASURE_STAT_ITEM_CAP).toBe(0.08);
    expect(TREASURE_STAT_CAP).toBe(0.2);
    expect(TREASURE_ACCENT_COLOR).toBe('#C41E3A');
  });

  it('五档顺序、中文标签、星级、颜色/数值色与 hex 精确一致', () => {
    expect(TREASURE_RARITY_ORDER).toEqual(['common', 'fine', 'rare', 'epic', 'legendary']);
    const expected: { rarity: TreasureRarity; label: string; stars: number; color: string; colorHex: number }[] = [
      { rarity: 'common', label: '凡品', stars: 1, color: '#CFC8B8', colorHex: 0xcfc8b8 },
      { rarity: 'fine', label: '良品', stars: 2, color: '#58C29A', colorHex: 0x58c29a },
      { rarity: 'rare', label: '珍品', stars: 3, color: '#5B9BFF', colorHex: 0x5b9bff },
      { rarity: 'epic', label: '灵品', stars: 4, color: '#C08AFF', colorHex: 0xc08aff },
      { rarity: 'legendary', label: '极品', stars: 5, color: '#FFC857', colorHex: 0xffc857 },
    ];
    for (const row of expected) {
      const meta = TREASURE_RARITY_META[row.rarity];
      expect(meta.label).toBe(row.label);
      expect(meta.stars).toBe(row.stars);
      expect(meta.color).toBe(row.color);
      expect(meta.colorHex).toBe(row.colorHex);
      expect(meta.accent).toBe('#C41E3A');
      expect(meta.difficultyNote.trim().length).toBeGreaterThan(0);
      expect(meta.legendaryOnlyHell).toBe(row.rarity === 'legendary');
      // 颜色字符串与数值色必须指向同一颜色
      expect(`#${meta.colorHex.toString(16).padStart(6, '0').toUpperCase()}`).toBe(meta.color);
    }
  });

  it('难度说明与冻结权重表一致：基础不出灵品/极品、困难不出极品、极品仅地狱', () => {
    expect(TREASURE_RARITY_META.common.difficultyNote).not.toContain('地狱');
    expect(TREASURE_RARITY_META.epic.difficultyNote).toContain('困难');
    expect(TREASURE_RARITY_META.epic.difficultyNote).toContain('地狱');
    expect(TREASURE_RARITY_META.epic.difficultyNote).not.toContain('基础');
    expect(TREASURE_RARITY_META.legendary.difficultyNote).toBe('仅地狱可掉落');
    expect(TREASURE_RARITY_META.rare.difficultyNote).toContain('基础');
    expect(TREASURE_RARITY_META.fine.difficultyNote).toContain('基础');
  });

  it('starsForRarity / rarityLabel / rarityColor 覆盖五档', () => {
    expect(TREASURE_RARITY_ORDER.map((rarity) => starsForRarity(rarity))).toEqual([1, 2, 3, 4, 5]);
    expect(TREASURE_RARITY_ORDER.map((rarity) => rarityLabel(rarity))).toEqual([
      '凡品',
      '良品',
      '珍品',
      '灵品',
      '极品',
    ]);
    expect(TREASURE_RARITY_ORDER.map((rarity) => rarityColor(rarity))).toEqual([
      '#CFC8B8',
      '#58C29A',
      '#5B9BFF',
      '#C08AFF',
      '#FFC857',
    ]);
    // 运行时脏值兜底（不抛错、不返回非法颜色）
    expect(starsForRarity('mythic' as TreasureRarity)).toBe(1);
    expect(rarityLabel('mythic' as TreasureRarity)).toBe('mythic');
    expect(rarityColor('mythic' as TreasureRarity)).toBe('#CFC8B8');
  });
});

describe('宝物元数据：属性摘要 formatTreasureStats', () => {
  it('按「全队攻击 · 防御 · 气血」顺序输出，只列正属性（契约示例）', () => {
    const stats: TreasureStats = { atkPct: 0.06, defPct: 0.08, hpPct: 0 };
    expect(formatTreasureStats(stats)).toBe('全队攻击 +6% · 防御 +8%');
    expect(formatTreasureStats({ atkPct: 0.06, defPct: 0.08, hpPct: 0.1 })).toBe(
      '全队攻击 +6% · 防御 +8% · 气血 +10%',
    );
    expect(formatTreasureStats({ atkPct: 0, defPct: 0.08, hpPct: 0 })).toBe('全队防御 +8%');
    expect(formatTreasureStats({ atkPct: 0, defPct: 0, hpPct: 0.08 })).toBe('全队气血 +8%');
    expect(formatTreasureStats({ atkPct: 0.08, defPct: 0.08, hpPct: 0.08 })).toBe(
      '全队攻击 +8% · 防御 +8% · 气血 +8%',
    );
  });

  it('百分比最多两位小数、去尾零，避免 0.06*100 浮点尾数', () => {
    expect(formatTreasureStats({ atkPct: 0.045, defPct: 0, hpPct: 0 })).toBe('全队攻击 +4.5%');
    expect(formatTreasureStats({ atkPct: 0.005, defPct: 0.033, hpPct: 0 })).toBe('全队攻击 +0.5% · 防御 +3.3%');
    expect(formatTreasureStats({ atkPct: 0.08, defPct: 0.04, hpPct: 0.06 })).toBe(
      '全队攻击 +8% · 防御 +4% · 气血 +6%',
    );
  });

  it('全 0 / 缺字段回退为无加成文案（非法配置由校验拦截）', () => {
    expect(formatTreasureStats({ atkPct: 0, defPct: 0, hpPct: 0 })).toBe('无全队属性加成');
    expect(formatTreasureStats({} as TreasureStats)).toBe('无全队属性加成');
    expect(formatTreasureStats(undefined as unknown as TreasureStats)).toBe('无全队属性加成');
  });
});

describe('宝物元数据：来源行与锚点摘要', () => {
  it('treasureSourceLine：第 N 难 · 关卡名 · 敌人处获得', () => {
    const lotus = treasure({ id: 'zijin-honghulu', rarity: 'epic' });
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '金角大王')).toBe(
      '第 24 难 · 平顶山莲花洞 · 金角大王处获得',
    );
    const spear = treasure({
      id: 'heiying-qiang',
      rarity: 'common',
      drop: { enabled: true, levels: [11], enemyIds: ['黑熊精'], weight: 100 },
    });
    expect(treasureSourceLine(spear, '黑风山', '黑熊精')).toBe('第 11 难 · 黑风山 · 黑熊精处获得');
  });

  it('treasureSourceLine：levelName 可空则省略、foe 空则省略「处获得」、首难号取 drop.levels[0]', () => {
    const lotus = treasure({ id: 'qixing-jian', rarity: 'rare' });
    expect(treasureSourceLine(lotus, '', '金角大王')).toBe('第 24 难 · 金角大王处获得');
    expect(treasureSourceLine(lotus, '   ', ' 金角大王 ')).toBe('第 24 难 · 金角大王处获得');
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '')).toBe('第 24 难 · 平顶山莲花洞');
    expect(treasureSourceLine(lotus, '', '')).toBe('第 24 难');
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '金角大王')).not.toContain('25');
  });

  it('treasureSourceLine：levels 与 enemyIds 一一对应时按 foe 取实际作战难号（莲花洞 24/25、紫金铃 56/57）', () => {
    const lotus = treasure({ id: 'zijin-honghulu', rarity: 'epic' });
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '金角大王')).toBe('第 24 难 · 平顶山莲花洞 · 金角大王处获得');
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '银角大王')).toBe('第 25 难 · 平顶山莲花洞 · 银角大王处获得');
    const bell = treasure({
      id: 'zijin-ling',
      rarity: 'epic',
      drop: { enabled: true, levels: [56, 57], enemyIds: ['赛太岁', '金毛犼'], weight: 100 },
    });
    expect(treasureSourceLine(bell, '朱紫国', '赛太岁')).toBe('第 56 难 · 朱紫国 · 赛太岁处获得');
    expect(treasureSourceLine(bell, '朱紫国', '金毛犼')).toBe('第 57 难 · 朱紫国 · 金毛犼处获得');
    // 未知 foe 回退首个锚点
    expect(treasureSourceLine(bell, '朱紫国', '路人甲')).toBe('第 56 难 · 朱紫国 · 路人甲处获得');
  });

  it('treasureSourceLine：可选第 4 参 nan 优先（仅当 ∈ drop.levels），不传/不匹配时兼容回退', () => {
    // 单敌多难：随心铁杆兵 45/46 同为主敌六耳猕猴——传实际 nan 才正确；不传 nan 兼容回退首锚点 45。
    const staff = treasure({
      id: 'suixin-tieguan-bing',
      rarity: 'rare',
      drop: { enabled: true, levels: [45, 46], enemyIds: ['六耳猕猴'], weight: 100 },
    });
    expect(treasureSourceLine(staff, '真假美猴王', '六耳猕猴', 46)).toBe('第 46 难 · 真假美猴王 · 六耳猕猴处获得');
    expect(treasureSourceLine(staff, '真假美猴王', '六耳猕猴', 45)).toBe('第 45 难 · 真假美猴王 · 六耳猕猴处获得');
    // 不传 nan 的兼容回退（旧调用方行为）
    expect(treasureSourceLine(staff, '真假美猴王', '六耳猕猴')).toBe('第 45 难 · 真假美猴王 · 六耳猕猴处获得');
    // nan 不在锚点 / 非有限数 → 保留原有回退逻辑
    expect(treasureSourceLine(staff, '真假美猴王', '六耳猕猴', 47)).toBe('第 45 难 · 真假美猴王 · 六耳猕猴处获得');
    expect(treasureSourceLine(staff, '真假美猴王', '六耳猕猴', 0)).toBe('第 45 难 · 真假美猴王 · 六耳猕猴处获得');
    expect(treasureSourceLine(staff, '真假美猴王', '六耳猕猴', Number.NaN)).toBe(
      '第 45 难 · 真假美猴王 · 六耳猕猴处获得',
    );
    expect(treasureSourceLine(staff, '真假美猴王', '六耳猕猴', Number.POSITIVE_INFINITY)).toBe(
      '第 45 难 · 真假美猴王 · 六耳猕猴处获得',
    );
    expect(treasureSourceLine(staff, '', '', 46)).toBe('第 46 难');
    // nan 优先于 foe 映射：莲花洞金角大王但实际作战 25 难 → 25（而非 foe 映射的 24）
    const lotus = treasure({ id: 'zijin-honghulu', rarity: 'epic' });
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '金角大王', 25)).toBe(
      '第 25 难 · 平顶山莲花洞 · 金角大王处获得',
    );
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '金角大王')).toBe('第 24 难 · 平顶山莲花洞 · 金角大王处获得');
    // nan 不在锚点 → 继续按 foe 映射（银角 → 25）
    expect(treasureSourceLine(lotus, '平顶山莲花洞', '银角大王', 26)).toBe(
      '第 25 难 · 平顶山莲花洞 · 银角大王处获得',
    );
    // 无锚点旧版：nan 任何值都回退旧版珍藏
    expect(treasureSourceLine(LEGACY, '', '', 45)).toBe('旧版珍藏');
  });

  it('treasureSourceLine：旧版珍藏无锚点回退「旧版珍藏」，非旧版无锚点回退「来源不详」', () => {
    expect(treasureSourceLine(LEGACY, '', '')).toBe('旧版珍藏');
    expect(treasureSourceLine(LEGACY, '六耳猕猴劫', '六耳猕猴')).toBe('六耳猕猴劫 · 六耳猕猴处获得');
    const anchorless = treasure({
      id: 'no-anchor',
      rarity: 'common',
      drop: { enabled: true, levels: [], enemyIds: [], weight: 100 },
    });
    expect(treasureSourceLine(anchorless, '', '')).toBe('来源不详');
  });

  it('真实目录来源行：nan 优先修正 8 件/9 关单敌多难；24/25 与 57 难按 foe 映射；不传 nan 兼容回退；照妖镜回退「旧版珍藏」', () => {
    const real = TREASURES_CONFIG.treasures;
    const hulu = real.find((item) => item.id === 'zijin-honghulu')!;
    expect(treasureSourceLine(hulu, '平顶山莲花洞', '金角大王')).toBe('第 24 难 · 平顶山莲花洞 · 金角大王处获得');
    expect(treasureSourceLine(hulu, '平顶山莲花洞', '银角大王')).toBe('第 25 难 · 平顶山莲花洞 · 银角大王处获得');
    expect(treasureSourceLine(hulu, '平顶山莲花洞', '金角大王', 25)).toBe(
      '第 25 难 · 平顶山莲花洞 · 金角大王处获得',
    );
    const bell = real.find((item) => item.id === 'zijin-ling')!;
    expect(treasureSourceLine(bell, '朱紫国', '金毛犼')).toBe('第 57 难 · 朱紫国 · 金毛犼处获得');
    const mirror = real.find((item) => item.id === 'zhaoyao-jing')!;
    expect(treasureSourceLine(mirror, '', '')).toBe('旧版珍藏');
    expect(treasureSourceLine(mirror, '', '', 45)).toBe('旧版珍藏');
    expect(treasureAnchorSummary(mirror)).toBe('旧版珍藏');

    // 单敌多难的 8 件 / 9 个「非首锚点」关卡：传实际 nan 后显示正确难号；不传 nan 保留首锚点兼容回退。
    const cases: readonly [id: string, nan: number, levelName: string, foe: string][] = [
      ['jingang-zhuo', 40, '金兜山金兜洞', '青牛精'],
      ['bajiao-shan', 48, '火焰山', '铁扇公主'],
      ['renzhong-dai', 54, '小雷音寺', '黄眉怪'],
      ['jinnao', 54, '小雷音寺', '黄眉怪'],
      ['panlong-guaizhang', 64, '比丘国', '白鹿精'],
      ['suixin-tieguan-bing', 46, '真假美猴王', '六耳猕猴'],
      ['huojian-qiang', 30, '火云洞', '红孩儿'],
      ['jiuban-chitong-chui', 37, '通天河', '灵感大王'],
    ];
    for (const [id, nan, levelName, foe] of cases) {
      const item = real.find((treasureItem) => treasureItem.id === id)!;
      expect(item.drop.levels.includes(nan), `${id} 的 drop.levels 应包含 ${nan}`).toBe(true);
      expect(treasureSourceLine(item, levelName, foe, nan), `${id}@${nan} 传 nan`).toBe(
        `第 ${nan} 难 · ${levelName} · ${foe}处获得`,
      );
      // 不传 nan 的兼容回退：单敌多难 / 多难同敌 → 首锚点（旧调用方行为，会显示首锚点难号）
      expect(treasureSourceLine(item, levelName, foe), `${id} 不传 nan 回退`).toBe(
        `第 ${item.drop.levels[0]} 难 · ${levelName} · ${foe}处获得`,
      );
    }
    // 旧行为问题与修复范围示例：金刚琢 40 难不传 nan 会错显 39 难；传 nan=40 后正确。
    const zhuo = real.find((item) => item.id === 'jingang-zhuo')!;
    expect(treasureSourceLine(zhuo, '金兜山金兜洞', '青牛精')).toBe('第 39 难 · 金兜山金兜洞 · 青牛精处获得');
    expect(treasureSourceLine(zhuo, '金兜山金兜洞', '青牛精', 40)).toBe(
      '第 40 难 · 金兜山金兜洞 · 青牛精处获得',
    );
  });

  it('treasureAnchorSummary：多难多敌、单难单敌', () => {
    const lotus = treasure({ id: 'zijin-honghulu', rarity: 'epic' });
    expect(treasureAnchorSummary(lotus)).toBe('第 24、25 难 · 金角大王 / 银角大王');
    const spear = treasure({
      id: 'heiying-qiang',
      rarity: 'common',
      drop: { enabled: true, levels: [11], enemyIds: ['黑熊精'], weight: 100 },
    });
    expect(treasureAnchorSummary(spear)).toBe('第 11 难 · 黑熊精');
    const multiEnemy = treasure({
      id: 'zijin-ling',
      rarity: 'epic',
      drop: { enabled: true, levels: [56, 57], enemyIds: ['赛太岁', '金毛犼'], weight: 100 },
    });
    expect(treasureAnchorSummary(multiEnemy)).toBe('第 56、57 难 · 赛太岁 / 金毛犼');
  });

  it('treasureAnchorSummary：无锚点旧版回退「旧版珍藏」，非旧版回退「暂无来源锚点」', () => {
    expect(treasureAnchorSummary(LEGACY)).toBe('旧版珍藏');
    const anchorless = treasure({
      id: 'no-anchor',
      rarity: 'common',
      drop: { enabled: true, levels: [], enemyIds: [], weight: 100 },
    });
    expect(treasureAnchorSummary(anchorless)).toBe('暂无来源锚点');
  });
});
