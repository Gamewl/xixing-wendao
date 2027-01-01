import { describe, expect, it } from 'vitest';
import treasuresConfig from '../../../config/treasures.json';
import divineArtsConfig from '../../../config/divine_arts.json';
import {
  buildExtraEffectCues,
  statusDisplayMeta,
  type ExtraEffectCueInput,
} from '../../../src/domain/rpg/effectCues';
import type { SystemEffectSpec } from '../../../src/config/gameConfig';

const TREASURES = treasuresConfig as unknown as {
  treasures: { id: string; name: string; extraEffects?: SystemEffectSpec[] }[];
};
const DIVINES = divineArtsConfig as unknown as {
  divineArts: { id: string; name: string; extraEffects?: SystemEffectSpec[] }[];
};

function treasureExtra(id: string): SystemEffectSpec[] | undefined {
  return TREASURES.treasures.find((t) => t.id === id)?.extraEffects;
}
function divineExtra(id: string): SystemEffectSpec[] | undefined {
  return DIVINES.divineArts.find((d) => d.id === id)?.extraEffects;
}

/** 仅取核心字段做精确断言（避免把 undefined 属性写成显式键）。 */
function core(cue: ExtraEffectCueInput): Omit<ExtraEffectCueInput, 'element' | 'popupText'> {
  const { element: _element, popupText: _popupText, ...rest } = cue;
  void _element;
  void _popupText;
  return rest;
}

describe('V2.4.1 附加效果 cue：真实配置映射', () => {
  it('火尖枪：extra burn(magnitude=12,turns=2) → 灼烧 / burn / fire / 每回合 12 点伤害 · 持续 2 回合 / 灼烧 12/回合 / enemy', () => {
    expect(treasureExtra('huojian-qiang')).toEqual([{ kind: 'debuff', status: 'burn', magnitude: 12, turns: 2 }]);
    const cues = buildExtraEffectCues(treasureExtra('huojian-qiang'));
    expect(cues).toEqual([
      {
        kind: 'status',
        status: 'burn',
        label: '灼烧',
        detail: '每回合 12 点伤害 · 持续 2 回合',
        icon: 'burn',
        tone: 'fire',
        target: 'enemy',
        popupText: '灼烧 12/回合',
      },
    ]);
  });

  it('蟠龙拐杖：extra guard(turns=2,scope=self) → 护法 / guard / guard / 替队友挡下攻击 · 持续 2 回合 / 护法 2 回合 / self', () => {
    expect(treasureExtra('panlong-guaizhang')).toEqual([{ kind: 'guard', turns: 2, scope: 'self' }]);
    expect(buildExtraEffectCues(treasureExtra('panlong-guaizhang'))).toEqual([
      {
        kind: 'status',
        status: 'guard',
        label: '护法',
        detail: '替队友挡下攻击 · 持续 2 回合',
        icon: 'guard',
        tone: 'guard',
        target: 'self',
        popupText: '护法 2 回合',
      },
    ]);
  });

  it('阴阳二气瓶：extra damage(power=1.2,element=fire) → 火伤 / fire / 120% 火属性伤害 / 无 popupText / enemy', () => {
    expect(treasureExtra('yinyang-erqi-ping')).toEqual([{ kind: 'damage', power: 1.2, element: 'fire' }]);
    const cues = buildExtraEffectCues(treasureExtra('yinyang-erqi-ping'));
    expect(cues).toEqual([
      {
        kind: 'damage',
        label: '火伤',
        detail: '120% 火属性伤害',
        icon: 'fire',
        tone: 'fire',
        target: 'enemy',
        element: 'fire',
      },
    ]);
    expect(cues[0]!.popupText).toBeUndefined();
  });

  it('神通：七十二变 extra dodge(self) / 法天象地 extra shield(self) / 三十六变 extra dodge(self)', () => {
    expect(divineExtra('qishier-bian')).toEqual([{ kind: 'buff', status: 'dodge', turns: 1, scope: 'self' }]);
    expect(buildExtraEffectCues(divineExtra('qishier-bian'))).toEqual([
      {
        kind: 'status',
        status: 'dodge',
        label: '闪避',
        detail: '1 回合',
        icon: 'dodge',
        tone: 'buff',
        target: 'self',
        popupText: '闪避 1 回合',
      },
    ]);

    expect(divineExtra('fatian-xiangdi')).toEqual([
      { kind: 'buff', status: 'shield', magnitude: 0.3, turns: 1, scope: 'self' },
    ]);
    expect(buildExtraEffectCues(divineExtra('fatian-xiangdi'))).toEqual([
      {
        kind: 'status',
        status: 'shield',
        label: '护盾',
        detail: '减伤 30% · 1 回合',
        icon: 'shield',
        tone: 'buff',
        target: 'self',
        popupText: '护盾 1 回合',
      },
    ]);

    expect(divineExtra('sanshiliu-bian')).toEqual([{ kind: 'buff', status: 'dodge', turns: 1, scope: 'self' }]);
    expect(buildExtraEffectCues(divineExtra('sanshiliu-bian'))).toEqual([
      {
        kind: 'status',
        status: 'dodge',
        label: '闪避',
        detail: '1 回合',
        icon: 'dodge',
        tone: 'buff',
        target: 'self',
        popupText: '闪避 1 回合',
      },
    ]);
  });

  it('无 extraEffects 的条目（紫金红葫芦等）→ 空数组；空/缺省/非数组稳健', () => {
    expect(treasureExtra('zijin-honghulu')).toBeUndefined();
    expect(buildExtraEffectCues(treasureExtra('zijin-honghulu'))).toEqual([]);
    expect(buildExtraEffectCues(undefined)).toEqual([]);
    expect(buildExtraEffectCues([])).toEqual([]);
    expect(buildExtraEffectCues(null as unknown as SystemEffectSpec[])).toEqual([]);
    expect(buildExtraEffectCues([null, undefined, { kind: 'debuff', status: 'burn', magnitude: 12, turns: 2 }] as unknown as SystemEffectSpec[])).toHaveLength(1);
  });

  it('保持 extraEffects 顺序（含 damage 与非伤害混合）', () => {
    const cues = buildExtraEffectCues([
      { kind: 'debuff', status: 'burn', magnitude: 6, turns: 1 },
      { kind: 'damage', power: 0.8, element: 'wind' },
      { kind: 'guard', turns: 2, scope: 'self' },
    ]);
    expect(cues.map((cue) => cue.label)).toEqual(['灼烧', '风伤', '护法']);
    expect(cues.map((cue) => cue.kind)).toEqual(['status', 'damage', 'status']);
    expect(cues[1]).toEqual({
      kind: 'damage',
      label: '风伤',
      detail: '80% 风属性伤害',
      icon: 'wind',
      tone: 'wind',
      target: 'enemy',
      element: 'wind',
    });
  });
});

describe('V2.4.1 附加效果 cue：buff/debuff/control 与其它效果文案', () => {
  const cueOf = (effect: Partial<SystemEffectSpec> & { kind: SystemEffectSpec['kind'] }): ExtraEffectCueInput => {
    const cues = buildExtraEffectCues([effect as SystemEffectSpec]);
    expect(cues).toHaveLength(1);
    return cues[0]!;
  };

  it('shield / dodge / attackUp / defenseUp / attackDown 文案与百分比（缺省 magnitude→30%，缺省 turns→1）', () => {
    expect(cueOf({ kind: 'buff', status: 'shield', magnitude: 0.3, turns: 1, scope: 'self' })).toEqual({
      kind: 'status', status: 'shield', label: '护盾', detail: '减伤 30% · 1 回合', icon: 'shield', tone: 'buff', target: 'self', popupText: '护盾 1 回合',
    });
    expect(cueOf({ kind: 'buff', status: 'shield', scope: 'party' })).toMatchObject({
      label: '护盾', detail: '减伤 30% · 1 回合', target: 'party', popupText: '护盾 1 回合',
    });
    expect(cueOf({ kind: 'buff', status: 'dodge', turns: 1, scope: 'self' })).toEqual({
      kind: 'status', status: 'dodge', label: '闪避', detail: '1 回合', icon: 'dodge', tone: 'buff', target: 'self', popupText: '闪避 1 回合',
    });
    expect(cueOf({ kind: 'buff', status: 'attackUp', magnitude: 0.3, turns: 2, scope: 'self' })).toEqual({
      kind: 'status', status: 'attackUp', label: '攻击提升', detail: '+30% · 2 回合', icon: 'attackUp', tone: 'buff', target: 'self', popupText: '攻击提升 2 回合',
    });
    expect(cueOf({ kind: 'buff', status: 'defenseUp', magnitude: 0.5, turns: 2, scope: 'self' })).toEqual({
      kind: 'status', status: 'defenseUp', label: '防御提升', detail: '+50% · 2 回合', icon: 'defenseUp', tone: 'buff', target: 'self', popupText: '防御提升 2 回合',
    });
    expect(cueOf({ kind: 'debuff', status: 'attackDown', magnitude: 0.5, turns: 2 })).toEqual({
      kind: 'status', status: 'attackDown', label: '攻击下降', detail: '−50% · 2 回合', icon: 'attackDown', tone: 'damage', target: 'enemy', popupText: '攻击下降 2 回合',
    });
    expect(cueOf({ kind: 'debuff', status: 'attackDown', magnitude: 0.5, turns: 2, scope: 'all-enemies' })).toMatchObject({
      target: 'all-enemies', detail: '−50% · 2 回合',
    });
  });

  it('stun / sealed / counter / purify / reveal / heal / revive', () => {
    expect(cueOf({ kind: 'control', status: 'stun', turns: 2 })).toEqual({
      kind: 'status', status: 'stun', label: '定身', detail: '2 回合无法行动', icon: 'stun', tone: 'control', target: 'enemy', popupText: '定身 2 回合',
    });
    expect(cueOf({ kind: 'control', status: 'stun', turns: 2, scope: 'all-enemies' })).toMatchObject({ target: 'all-enemies' });
    expect(cueOf({ kind: 'debuff', status: 'sealed', turns: 2 })).toEqual({
      kind: 'status', status: 'sealed', label: '封印', detail: '2 回合无法行动', icon: 'sealed', tone: 'control', target: 'enemy', popupText: '封印 2 回合',
    });
    expect(cueOf({ kind: 'counter', turns: 2, scope: 'self' })).toEqual({
      kind: 'status', status: 'counter', label: '反击', detail: '2 回合', icon: 'counter', tone: 'gold', target: 'self', popupText: '反击 2 回合',
    });
    expect(cueOf({ kind: 'purify', scope: 'target' })).toEqual({
      kind: 'other', label: '净化', detail: '净化异常状态', icon: 'purify', tone: 'buff', target: 'enemy', popupText: '净化',
    });
    expect(cueOf({ kind: 'reveal' })).toEqual({
      kind: 'other', label: '识破', detail: '本场「识破」类判定必对', icon: 'reveal', tone: 'gold', target: 'self', popupText: '识破',
    });
    expect(cueOf({ kind: 'heal', scope: 'party', power: 0.5 })).toEqual({
      kind: 'heal', label: '治疗', detail: '回复 50% 气血', icon: 'heal', tone: 'heal', target: 'party', popupText: '回复气血',
    });
    expect(cueOf({ kind: 'heal', healPct: 0.3, scope: 'lowest' })).toMatchObject({
      detail: '回复 30% 最大气血', target: 'lowest', popupText: '回复气血',
    });
    expect(cueOf({ kind: 'heal', scope: 'self' })).toMatchObject({ detail: '回复气血', target: 'self', icon: 'heal', tone: 'heal' });
    expect(cueOf({ kind: 'revive', healPct: 0.5 })).toEqual({
      kind: 'heal', label: '复活', detail: '复活并回复 50% 气血', icon: 'heal', tone: 'heal', target: 'party', popupText: '复活',
    });
  });

  it('target 推导：scope all-enemies/self/party/lowest 与 buff 默认 self、debuff/control 默认 enemy、guard 恒 self', () => {
    expect(cueOf({ kind: 'damage', power: 1, element: 'fire', scope: 'all-enemies' })).toMatchObject({ target: 'all-enemies' });
    expect(cueOf({ kind: 'damage', power: 1, scope: 'self' })).toMatchObject({ target: 'self', label: '附加伤害', icon: 'damage', tone: 'damage', detail: '100% 攻击伤害' });
    expect(cueOf({ kind: 'debuff', status: 'burn', magnitude: 12, turns: 2, scope: 'all-enemies' })).toMatchObject({ target: 'all-enemies' });
    expect(cueOf({ kind: 'debuff', status: 'burn', magnitude: 12, turns: 2, scope: 'target' })).toMatchObject({ target: 'enemy' });
    expect(cueOf({ kind: 'buff', status: 'shield', scope: 'party' })).toMatchObject({ target: 'party' });
    expect(cueOf({ kind: 'buff', status: 'shield' })).toMatchObject({ target: 'self' });
    expect(cueOf({ kind: 'guard', turns: 2, scope: 'party' })).toMatchObject({ target: 'self' });
    expect(cueOf({ kind: 'heal', scope: 'party' })).toMatchObject({ target: 'party' });
    expect(cueOf({ kind: 'control', status: 'stun' })).toMatchObject({ target: 'enemy' });
  });

  it('缺省/非法 magnitude、turns 与未知 status/kind 稳健（不抛错）', () => {
    // burn 缺省：magnitude→0.3 → Math.max(1, ceil(0.3))=1；turns→1。
    expect(cueOf({ kind: 'debuff', status: 'burn' })).toEqual({
      kind: 'status', status: 'burn', label: '灼烧', detail: '每回合 1 点伤害 · 持续 1 回合', icon: 'burn', tone: 'fire', target: 'enemy', popupText: '灼烧 1/回合',
    });
    // 非法数值回退默认（0.3 / 1）。
    expect(cueOf({ kind: 'debuff', status: 'burn', magnitude: Number.NaN, turns: Number.NaN })).toMatchObject({ detail: '每回合 1 点伤害 · 持续 1 回合' });
    expect(cueOf({ kind: 'buff', status: 'shield', magnitude: Number.POSITIVE_INFINITY, turns: -1 })).toMatchObject({ detail: '减伤 30% · -1 回合' });
    // 未知 status：仍生成 status cue（不崩溃），label 回显状态键，icon 回退 other。
    const unknown = cueOf({ kind: 'debuff', status: 'mystery', magnitude: 0.2, turns: 2 });
    expect(unknown).toMatchObject({ kind: 'status', status: 'mystery', label: 'mystery', detail: '2 回合', icon: 'other', tone: 'buff', target: 'enemy', popupText: 'mystery 2 回合' });
    // 缺 status 的 buff/debuff/control：稳健占位。
    expect(cueOf({ kind: 'debuff' })).toMatchObject({ kind: 'other', label: '附加效果', detail: '—', icon: 'other', tone: 'gold', target: 'enemy' });
    expect(cueOf({ kind: 'buff' })).toMatchObject({ kind: 'other', label: '附加效果', target: 'self' });
    // 未知 kind：稳健占位。
    expect(cueOf({ kind: 'mystery' as SystemEffectSpec['kind'], scope: 'all-enemies' })).toMatchObject({
      kind: 'other', label: '附加效果', detail: '—', icon: 'other', tone: 'gold', target: 'all-enemies',
    });
    // 伤害按 scope 默认 enemy；power 缺省按 100%。
    const plainDamage = buildExtraEffectCues([{ kind: 'damage' }]);
    expect(plainDamage).toEqual([
      { kind: 'damage', label: '附加伤害', detail: '100% 攻击伤害', icon: 'damage', tone: 'damage', target: 'enemy' },
    ]);
    // 水系附加伤害。
    expect(cueOf({ kind: 'damage', power: 1.5, element: 'water' })).toEqual({
      kind: 'damage', label: '水伤', detail: '150% 水属性伤害', icon: 'water', tone: 'water', target: 'enemy', element: 'water',
    });
  });
});

describe('V2.4.1 statusDisplayMeta：状态徽章元数据', () => {
  it('10 个状态：单字 glyph / 中文 label / CSS 颜色 / tone 与约定一致', () => {
    const table: [string, string, string, string, string][] = [
      ['burn', '火', '灼烧', '#ff8a3d', 'fire'],
      ['stun', '定', '定身', '#ffd76b', 'control'],
      ['guard', '护', '护法', '#55b99f', 'guard'],
      ['shield', '盾', '护盾', '#6fb7ff', 'buff'],
      ['counter', '反', '反击', '#ffb347', 'gold'],
      ['attackDown', '降', '攻击下降', '#ff7a7a', 'damage'],
      ['attackUp', '升', '攻击提升', '#7fe08f', 'buff'],
      ['defenseUp', '防', '防御提升', '#6fb7ff', 'buff'],
      ['dodge', '闪', '闪避', '#c9a7ff', 'buff'],
      ['sealed', '封', '封印', '#9aa7b8', 'control'],
    ];
    for (const [kind, glyph, label, color, tone] of table) {
      const meta = statusDisplayMeta(kind);
      expect(meta).toEqual({ glyph, label, color, tone });
      expect(Array.from(meta.glyph)).toHaveLength(1);
      expect(meta.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('未知/空状态稳健回退（不抛错，glyph 单字、颜色合法）', () => {
    const unknown = statusDisplayMeta('mystery');
    expect(unknown).toMatchObject({ glyph: '状', label: 'mystery', color: '#cfc8b8', tone: 'buff' });
    const empty = statusDisplayMeta('');
    expect(empty).toEqual({ glyph: '状', label: '状态', color: '#cfc8b8', tone: 'buff' });
    expect(statusDisplayMeta(undefined as unknown as string)).toEqual({ glyph: '状', label: '状态', color: '#cfc8b8', tone: 'buff' });
    expect(statusDisplayMeta(' burn ')).toEqual({ glyph: '火', label: '灼烧', color: '#ff8a3d', tone: 'fire' });
    expect(() => statusDisplayMeta('__proto__')).not.toThrow();
    expect(statusDisplayMeta('__proto__').glyph).toBe('状');
  });

  it('core() 辅助函数不改变 cue 字段（自检）', () => {
    const cue = buildExtraEffectCues(treasureExtra('huojian-qiang'))[0]!;
    expect(core(cue)).toEqual({
      kind: 'status', status: 'burn', label: '灼烧', detail: '每回合 12 点伤害 · 持续 2 回合', icon: 'burn', tone: 'fire', target: 'enemy',
    });
  });
});
