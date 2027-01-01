import { describe, expect, it } from 'vitest';
import {
  getDivineArtEntries,
  getEquipmentEntries,
  getSkillEntries,
  getTreasureEntries,
} from '../../src/domain/rpg/systems';
import { entryEffectChips } from '../../src/ui/combatEffectChips';

/**
 * V2.4.1：系统菜单效果胶囊（纯函数）。
 * 主效果复用 effectSummary；附加效果与「附加效果」提示卡/战斗飘字同一映射（effectCues）。
 * 目的：让「火尖枪 = 140% 火伤 + 附加灼烧 12×2」这类组合在菜单里一眼可见，不再只埋在长描述中。
 */
describe('V2.4.1 系统菜单效果胶囊', () => {
  it('火尖枪：主效果（140% 火系）＋ 附加：灼烧（每回合 12 点 · 2 回合）', () => {
    const treasure = getTreasureEntries().find((t) => t.id === 'huojian-qiang')!;
    const chips = entryEffectChips(treasure);
    expect(chips.map((c) => c.key)).toEqual(['main', 'extra']);
    expect(chips[0]).toMatchObject({ key: 'main', tone: 'gold' });
    expect(chips[0]!.text.startsWith('主：')).toBe(true);
    expect(chips[0]!.text).toContain('140%');
    expect(chips[0]!.text).toContain('火');
    expect(chips[1]).toMatchObject({ key: 'extra', tone: 'fire', icon: 'burn' });
    expect(chips[1]!.text).toBe('附加：灼烧 · 每回合 12 点伤害 · 持续 2 回合');
  });

  it('蟠龙拐杖：附加护法；阴阳二气瓶：附加火伤（120% 火属性）', () => {
    const panlong = entryEffectChips(getTreasureEntries().find((t) => t.id === 'panlong-guaizhang')!);
    expect(panlong.map((c) => c.key)).toEqual(['main', 'extra']);
    expect(panlong[1]).toMatchObject({ tone: 'guard', icon: 'guard' });
    expect(panlong[1]!.text).toBe('附加：护法 · 替队友挡下攻击 · 持续 2 回合');

    const yinyang = entryEffectChips(getTreasureEntries().find((t) => t.id === 'yinyang-erqi-ping')!);
    expect(yinyang.map((c) => c.key)).toEqual(['main', 'extra']);
    expect(yinyang[1]).toMatchObject({ tone: 'fire', icon: 'fire' });
    expect(yinyang[1]!.text).toBe('附加：火伤 · 120% 火属性伤害');
    expect(yinyang[0]!.text).toContain('眩晕');
  });

  it('无附加效果的宝物只有主效果胶囊（金刚琢/七星剑）', () => {
    for (const id of ['jingang-zhuo', 'qixing-jian', 'bajiao-shan', 'zhaoyao-jing']) {
      const chips = entryEffectChips(getTreasureEntries().find((t) => t.id === id)!);
      expect(chips.length, id).toBe(1);
      expect(chips[0]!.key, id).toBe('main');
      expect(chips[0]!.text.startsWith('主：'), id).toBe(true);
    }
  });

  it('技能/神通同样生成胶囊：袈裟护体主护盾；法天象地主攻击提升＋附加护盾；七十二变主净化＋附加闪避', () => {
    const jiasha = entryEffectChips(getSkillEntries().find((s) => s.id === 'jiasha-huti')!);
    expect(jiasha.length).toBe(1);
    expect(jiasha[0]!.text).toContain('护盾');

    const fatian = entryEffectChips(getDivineArtEntries().find((d) => d.id === 'fatian-xiangdi')!);
    expect(fatian.map((c) => c.key)).toEqual(['main', 'extra']);
    expect(fatian[0]!.text).toContain('攻击提升');
    expect(fatian[1]!.text).toBe('附加：护盾 · 减伤 30% · 1 回合');
    expect(fatian[1]).toMatchObject({ tone: 'buff', icon: 'shield' });

    const qishier = entryEffectChips(getDivineArtEntries().find((d) => d.id === 'qishier-bian')!);
    expect(qishier.map((c) => c.key)).toEqual(['main', 'extra']);
    expect(qishier[1]!.text).toBe('附加：闪避 · 1 回合');
  });

  it('道具：有 active 效果才生成主胶囊；空对象/无效果返回空数组（不抛错）', () => {
    const items = getEquipmentEntries().filter((e) => e.type === 'item');
    for (const item of items) {
      const chips = entryEffectChips(item);
      if (item.active) {
        expect(chips.length, item.id).toBe(1);
        expect(chips[0]!.key).toBe('main');
      } else {
        expect(chips, item.id).toEqual([]);
      }
    }
    expect(entryEffectChips({})).toEqual([]);
    expect(entryEffectChips({ extraEffects: [] })).toEqual([]);
  });
});
