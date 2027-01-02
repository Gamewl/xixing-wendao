import { describe, expect, it } from 'vitest';
import {
  ACTION_ICON_KEYS,
  ACTION_ICON_LABELS,
  DIVINE_ICON_GLYPHS,
  ICON_TONES,
  ITEM_ICON_GLYPHS,
  SKILL_ICON_GLYPHS,
  STATUS_ICON_ALIASES,
  STATUS_ICON_KEYS,
  STATUS_ICON_META,
  entryIconGlyph,
  iconToneColors,
  rarityTone,
  statusIconMeta,
} from '../../src/ui/entryIconMeta';
import type { IconTone } from '../../src/ui/entryIconMeta';

/** 技能 20 条：id → [字, 色调]（与 config/skills_rpg.json 对齐）。 */
const SKILL_EXPECTED: [string, string, IconTone][] = [
  ['jingubang-fa', '棒', 'gold'],
  ['shenwai-shenfa', '毛', 'gold'],
  ['qishier-bian', '变', 'violet'],
  ['dingshen-fa', '定', 'gold'],
  ['jiuchi-hengpa', '耙', 'gold'],
  ['daoda-yipa', '倒', 'jade'],
  ['sanshiliu-bian', '罡', 'azure'],
  ['jinguzhou', '箍', 'gold'],
  ['duoxin-jing', '经', 'azure'],
  ['duwang-zhenyan', '度', 'gold'],
  ['jiasha-huti', '袈', 'gold'],
  ['xiangyao-pibo', '杖', 'water'],
  ['xiangyao-hengjiang', '江', 'water'],
  ['juanlian-hufa', '帘', 'jade'],
  ['hualong-huzhu', '龙', 'jade'],
  ['yinzong-chongzhen', '冲', 'wind'],
  ['gonge-feidao', '刀', 'rose'],
  ['bishui-fa', '水', 'water'],
  ['shuishe-dun', '遁', 'azure'],
  ['longma-lingyao', '药', 'jade'],
];

/** 神通 9 条（2 主动 + 7 被动）。 */
const DIVINE_EXPECTED: [string, string, IconTone][] = [
  ['fatian-xiangdi', '法', 'gold'],
  ['santou-liubi', '臂', 'rose'],
  ['bihuo-jue', '火', 'fire'],
  ['bishui-jue', '水', 'water'],
  ['tongtou-tiebi', '铁', 'steel'],
  ['huoyan-jinjing', '眼', 'fire'],
  ['jindou-yun', '云', 'azure'],
  ['tianpeng-shuizhan', '蓬', 'water'],
  ['liusha-shuijiang', '将', 'water'],
];

/** 道具 4 条。 */
const ITEM_EXPECTED: [string, string, IconTone][] = [
  ['jiuming-haomao', '毛', 'gold'],
  ['dingfeng-dan', '丹', 'jade'],
  ['pantao', '桃', 'rose'],
  ['renshen-guo', '果', 'jade'],
];

/** 状态 13 种：[kind, 字, 标签, css]。 */
const STATUS_EXPECTED: [string, string, string, string][] = [
  ['burn', '火', '灼烧', '#ff8a3d'],
  ['stun', '定', '定身', '#ffd76b'],
  ['guard', '护', '护法', '#55b99f'],
  ['shield', '盾', '护盾', '#6fb7ff'],
  ['counter', '反', '反击', '#ffb347'],
  ['attackDown', '降', '攻击下降', '#ff7a7a'],
  ['attackUp', '升', '攻击提升', '#7fe08f'],
  ['defenseUp', '防', '防御提升', '#6fb7ff'],
  ['dodge', '闪', '闪避', '#c9a7ff'],
  ['sealed', '封', '封印', '#9aa7b8'],
  ['blind', '盲', '失明', '#b79cff'],
  ['poison', '毒', '中毒', '#9be06f'],
  ['capture', '擒', '被擒', '#ffb347'],
];

const ALL_TONES: IconTone[] = ['gold', 'fire', 'water', 'wind', 'jade', 'violet', 'steel', 'rose', 'azure'];

describe('V2.4.1 战斗图标元数据 · entryIconMeta', () => {
  it('技能 20 条 glyph/tone 逐条映射正确（含映射表本身）', () => {
    expect(Object.keys(SKILL_ICON_GLYPHS)).toHaveLength(20);
    for (const [id, glyph, tone] of SKILL_EXPECTED) {
      expect(SKILL_ICON_GLYPHS[id], `缺少技能 ${id}`).toEqual({ glyph, tone });
      // 显式给 name 也不应干扰已知 id 的映射。
      expect(entryIconGlyph({ kind: 'skill', id, name: '不应采用的名字' })).toEqual({ glyph, tone });
    }
  });

  it('神通 9 条 glyph/tone 逐条映射正确（含映射表本身）', () => {
    expect(Object.keys(DIVINE_ICON_GLYPHS)).toHaveLength(9);
    for (const [id, glyph, tone] of DIVINE_EXPECTED) {
      expect(DIVINE_ICON_GLYPHS[id], `缺少神通 ${id}`).toEqual({ glyph, tone });
      expect(entryIconGlyph({ kind: 'divine', id, name: '不应采用的名字' })).toEqual({ glyph, tone });
    }
  });

  it('道具 4 条 glyph/tone 逐条映射正确（含映射表本身）', () => {
    expect(Object.keys(ITEM_ICON_GLYPHS)).toHaveLength(4);
    for (const [id, glyph, tone] of ITEM_EXPECTED) {
      expect(ITEM_ICON_GLYPHS[id], `缺少道具 ${id}`).toEqual({ glyph, tone });
      expect(entryIconGlyph({ kind: 'item', id, name: '不应采用的名字' })).toEqual({ glyph, tone });
    }
  });

  it('未知技能/神通/道具：回退 name 首字 + 按 kind 默认色调', () => {
    expect(entryIconGlyph({ kind: 'skill', id: 'unknown-skill', name: '新招式' })).toEqual({ glyph: '新', tone: 'gold' });
    expect(entryIconGlyph({ kind: 'divine', id: 'unknown-divine', name: '新神通' })).toEqual({
      glyph: '新',
      tone: 'azure',
    });
    expect(entryIconGlyph({ kind: 'item', id: 'unknown-item', name: '新道具' })).toEqual({ glyph: '新', tone: 'jade' });
    // 空白 name / 缺省 name → 按 kind 的默认字。
    expect(entryIconGlyph({ kind: 'skill', id: 'unknown' })).toEqual({ glyph: '技', tone: 'gold' });
    expect(entryIconGlyph({ kind: 'skill', id: 'unknown', name: '   ' })).toEqual({ glyph: '技', tone: 'gold' });
    expect(entryIconGlyph({ kind: 'divine', name: '' })).toEqual({ glyph: '通', tone: 'azure' });
    expect(entryIconGlyph({ kind: 'item' })).toEqual({ glyph: '物', tone: 'jade' });
  });

  it('name 首字取 Unicode 首字符（含全角/多字节），显式 glyph/tone 优先覆盖', () => {
    expect(entryIconGlyph({ kind: 'skill', id: 'x', name: '「回风」' })).toEqual({ glyph: '「', tone: 'gold' });
    expect(entryIconGlyph({ kind: 'divine', id: 'x', name: '叱咤' })).toEqual({ glyph: '叱', tone: 'azure' });
    expect(entryIconGlyph({ kind: 'skill', id: 'jingubang-fa', glyph: '金', tone: 'fire' })).toEqual({
      glyph: '金',
      tone: 'fire',
    });
    // 显式 glyph 多字时只取首字；显式 tone 优先于 rarity 推导。
    expect(entryIconGlyph({ kind: 'item', id: 'pantao', glyph: '仙桃' })).toEqual({ glyph: '仙', tone: 'rose' });
    expect(entryIconGlyph({ kind: 'artifact', id: 'a', name: '宝', rarity: 'common', tone: 'violet' })).toEqual({
      glyph: '宝',
      tone: 'violet',
    });
  });

  it('宝物回退：name 首字 + rarityTone(rarity)；无稀有度回退 gold', () => {
    expect(entryIconGlyph({ kind: 'artifact', id: 'x', name: '紫金红葫芦', rarity: 'legendary' })).toEqual({
      glyph: '紫',
      tone: 'gold',
    });
    expect(entryIconGlyph({ kind: 'artifact', id: 'x', name: '紫金红葫芦', rarity: 'epic' })).toEqual({
      glyph: '紫',
      tone: 'violet',
    });
    expect(entryIconGlyph({ kind: 'artifact', id: 'x', name: '照妖镜', rarity: 'rare' })).toEqual({
      glyph: '照',
      tone: 'azure',
    });
    expect(entryIconGlyph({ kind: 'artifact', id: 'x', name: '幌金绳', rarity: 'fine' })).toEqual({
      glyph: '幌',
      tone: 'jade',
    });
    expect(entryIconGlyph({ kind: 'artifact', id: 'x', name: '黑缨枪', rarity: 'common' })).toEqual({
      glyph: '黑',
      tone: 'steel',
    });
    expect(entryIconGlyph({ kind: 'artifact', id: 'x', name: '无名宝' })).toEqual({ glyph: '无', tone: 'gold' });
    expect(entryIconGlyph({ kind: 'artifact', id: 'x' })).toEqual({ glyph: '宝', tone: 'gold' });
  });

  it('rarityTone 五档映射 + 未知/缺省回退 gold', () => {
    expect(rarityTone('common')).toBe('steel');
    expect(rarityTone('fine')).toBe('jade');
    expect(rarityTone('rare')).toBe('azure');
    expect(rarityTone('epic')).toBe('violet');
    expect(rarityTone('legendary')).toBe('gold');
    // 大小写/空白宽松处理；未知/缺省回退 gold。
    expect(rarityTone(' LEGENDARY ')).toBe('gold');
    expect(rarityTone('epic')).toBe('violet');
    expect(rarityTone(undefined)).toBe('gold');
    expect(rarityTone('mythic')).toBe('gold');
  });

  it('行动按钮 7 键顺序与中文标签固定', () => {
    expect(ACTION_ICON_KEYS).toEqual(['attack', 'skill', 'artifact', 'divine', 'item', 'defend', 'flee']);
    expect(ACTION_ICON_KEYS).toHaveLength(7);
    expect(ACTION_ICON_LABELS).toEqual({
      attack: '攻击',
      skill: '技能',
      artifact: '宝物',
      divine: '神通',
      item: '道具',
      defend: '防御',
      flee: '逃跑',
    });
  });

  it('行动类 kind 的 entryIconGlyph 回退：默认字 + 按 kind 默认色调', () => {
    expect(entryIconGlyph({ kind: 'attack' })).toEqual({ glyph: '攻', tone: 'gold' });
    expect(entryIconGlyph({ kind: 'defend' })).toEqual({ glyph: '守', tone: 'azure' });
    expect(entryIconGlyph({ kind: 'flee' })).toEqual({ glyph: '逃', tone: 'steel' });
    expect(entryIconGlyph({ kind: 'attack', name: '劈' })).toEqual({ glyph: '劈', tone: 'gold' });
  });

  it('iconToneColors：九种色调齐备且四色字段合法（main 数值、css/soft/glow 为 #rrggbb）', () => {
    expect(Object.keys(ICON_TONES)).toEqual(ALL_TONES);
    for (const tone of ALL_TONES) {
      const colors = iconToneColors(tone);
      expect(Number.isInteger(colors.main), `${tone}.main 应为整数数值色`).toBe(true);
      expect(colors.main).toBeGreaterThanOrEqual(0);
      expect(colors.main).toBeLessThanOrEqual(0xffffff);
      for (const key of ['css', 'soft', 'glow'] as const) {
        expect(colors[key], `${tone}.${key} 应为 #rrggbb`).toMatch(/^#[0-9a-f]{6}$/i);
      }
      expect(colors.soft, `${tone}.soft 应为暗底（亮度低于主色 css）`).not.toBe(colors.css);
    }
    // 未知色调回退金，不返回 undefined/非法色。
    expect(iconToneColors('bogus' as IconTone)).toEqual(ICON_TONES.gold);
    // 返回同一引用（只读数据，避免调用方修改产生副作用）。
    expect(iconToneColors('gold')).toBe(ICON_TONES.gold);
  });

  it('STATUS_ICON_META 与 statusIconMeta：13 种状态的字/标签/色/tone 一致', () => {
    expect(STATUS_ICON_KEYS).toEqual(STATUS_EXPECTED.map(([kind]) => kind));
    expect(Object.keys(STATUS_ICON_META)).toHaveLength(13);
    for (const [kind, glyph, label, css] of STATUS_EXPECTED) {
      const meta = statusIconMeta(kind);
      expect(meta, `缺少状态 ${kind}`).toBe(STATUS_ICON_META[kind]);
      expect(meta.glyph).toBe(glyph);
      expect(meta.label).toBe(label);
      expect(meta.css).toBe(css);
      expect(meta.color).toBe(Number.parseInt(css.slice(1), 16));
      expect(ALL_TONES).toContain(meta.tone);
    }
  });

  it('未知状态回退：效 / 原 kind / #b0c4de / steel', () => {
    expect(statusIconMeta('unknown-status')).toEqual({
      glyph: '效',
      label: 'unknown-status',
      color: 0xb0c4de,
      css: '#b0c4de',
      tone: 'steel',
    });
    expect(statusIconMeta('')).toMatchObject({ glyph: '效', color: 0xb0c4de, css: '#b0c4de', tone: 'steel' });
    // 不污染已知状态；每次返回新对象。
    const first = statusIconMeta('unknown-x');
    first.label = 'mutated';
    expect(statusIconMeta('unknown-x').label).toBe('unknown-x');
    expect(STATUS_ICON_META.burn.glyph).toBe('火');
  });

  it('非状态图标别名（V2.4.1 追加）：fire/water/wind/damage/heal/purify/reveal/other 字/色/tone', () => {
    const expected: [string, string, string, string][] = [
      ['fire', '火', '#ff8a3d', 'fire'],
      ['water', '水', '#6fc5ff', 'water'],
      ['wind', '风', '#8fe3b0', 'wind'],
      ['damage', '伤', '#ff7a6a', 'rose'],
      ['heal', '愈', '#7fe08f', 'jade'],
      ['purify', '净', '#a8ecff', 'azure'],
      ['reveal', '照', '#ffe7ae', 'gold'],
      ['other', '效', '#b0c4de', 'steel'],
    ];
    expect(Object.keys(STATUS_ICON_ALIASES)).toEqual(expected.map(([key]) => key));
    for (const [key, glyph, css, tone] of expected) {
      const meta = statusIconMeta(key);
      expect(meta, `缺少别名 ${key}`).toBe(STATUS_ICON_ALIASES[key]);
      expect(meta.glyph).toBe(glyph);
      expect(meta.css).toBe(css);
      expect(meta.color).toBe(Number.parseInt(css.slice(1), 16));
      expect(meta.tone).toBe(tone);
      expect(meta.label.length).toBeGreaterThan(0);
    }
    // 别名不污染真实状态清单：STATUS_ICON_META / STATUS_ICON_KEYS 仍为 13 项。
    expect(STATUS_ICON_KEYS).toHaveLength(13);
    expect(Object.keys(STATUS_ICON_META)).toHaveLength(13);
    for (const [key] of expected) {
      expect(STATUS_ICON_META[key], `别名 ${key} 不应写入 STATUS_ICON_META`).toBeUndefined();
      expect(STATUS_ICON_KEYS).not.toContain(key);
    }
    // 真实状态优先于别名（burn 仍是「火 / 灼烧」，而非别名 fire）。
    expect(statusIconMeta('burn')).toBe(STATUS_ICON_META.burn);
    expect(statusIconMeta('burn').label).toBe('灼烧');
    // 未知 key 仍回退「效」+ 原 kind。
    expect(statusIconMeta('unknown-status').glyph).toBe('效');
    expect(statusIconMeta('unknown-status').label).toBe('unknown-status');
  });

  it('模块纯函数无 Phaser/DOM 依赖（可在 Node 直接执行）', () => {
    // 若模块顶层 import 了 Phaser 或访问 window/document，这里会直接抛错。
    expect(() => entryIconGlyph({ kind: 'skill', id: 'jingubang-fa' })).not.toThrow();
    expect(() => statusIconMeta('burn')).not.toThrow();
    expect(typeof window).toBe('undefined');
  });
});
