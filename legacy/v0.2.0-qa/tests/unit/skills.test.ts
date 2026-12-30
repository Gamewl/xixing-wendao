import { describe, expect, it } from 'vitest';
import {
  checkSkillUnlocked,
  equipSkill,
  freeHintBonusForLevel,
  getResource,
  getSkillDefs,
  getSkillLevel,
  getSkillStatus,
  hintCapacityFor,
  isSkillEquipped,
  purchaseSkill,
  slotsForLevel,
  unequipSkill,
  upgradeSkill,
} from '../../src/domain/skills';
import { applyVictory, createInitialSave, type SaveData } from '../../src/domain/progression';

function withSave(patch: Partial<SaveData>): SaveData {
  return { ...createInitialSave(), ...patch };
}

function clearHell(save: SaveData, nan: number): SaveData {
  return applyVictory(save, { nan, difficulty: '地狱', correctCount: 6, totalQuestions: 10 }).save;
}

describe('技能槽与免费提示等级奖励', () => {
  it('槽位：Lv.1–9 为 2 个，Lv.10 起 3 个（封顶内取配置最高）', () => {
    expect(slotsForLevel(1)).toBe(2);
    expect(slotsForLevel(9)).toBe(2);
    expect(slotsForLevel(10)).toBe(3);
    expect(slotsForLevel(30)).toBe(3);
    expect(slotsForLevel(50)).toBe(3);
  });

  it('免费提示等级奖励只在 Lv.10/20/30/40/50 各 +1（累计最多 5）', () => {
    expect(freeHintBonusForLevel(1)).toBe(0);
    expect(freeHintBonusForLevel(9)).toBe(0);
    expect(freeHintBonusForLevel(10)).toBe(1);
    expect(freeHintBonusForLevel(19)).toBe(1);
    expect(freeHintBonusForLevel(20)).toBe(2);
    expect(freeHintBonusForLevel(30)).toBe(3);
    expect(freeHintBonusForLevel(40)).toBe(4);
    expect(freeHintBonusForLevel(50)).toBe(5);
  });

  it('提示容量：基础 1 + 等级奖励 + 观音；困难/地狱只有观音（等级奖励不叠加）', () => {
    expect(hintCapacityFor('基础', 1, 0)).toBe(1);
    expect(hintCapacityFor('基础', 10, 0)).toBe(2);
    expect(hintCapacityFor('基础', 50, 0)).toBe(6);
    expect(hintCapacityFor('基础', 1, 2)).toBe(3);
    expect(hintCapacityFor('困难', 1, 0)).toBe(0);
    expect(hintCapacityFor('困难', 50, 0)).toBe(0);
    expect(hintCapacityFor('困难', 50, 2)).toBe(2);
    expect(hintCapacityFor('地狱', 1, 0)).toBe(0);
    expect(hintCapacityFor('地狱', 20, 3)).toBe(3);
  });
});

describe('技能解锁条件', () => {
  it('初始赠送观音提示 Lv.1；其余技能按条件解锁', () => {
    const initial = createInitialSave();
    expect(getSkillLevel(initial, 'guanyin-hint')).toBe(1);
    expect(getSkillLevel(initial, 'staff-strike')).toBe(0);
    expect(checkSkillUnlocked(initial, getSkillDefs().find((d) => d.id === 'guanyin-hint')!).unlocked).toBe(true);

    // 金箍棒：需行者 Lv.3（exp 200）
    const lv3 = withSave({ exp: 200, playerLevel: 3 });
    const staff = getSkillDefs().find((d) => d.id === 'staff-strike')!;
    expect(checkSkillUnlocked(initial, staff).unlocked).toBe(false);
    expect(checkSkillUnlocked(initial, staff).reason).toContain('Lv.3');
    expect(checkSkillUnlocked(lv3, staff).unlocked).toBe(true);

    // 火眼金睛：需荣誉 ≥20（点亮 2 难 + 第 1 难圆满 + 地狱初行 = 5+10+10）
    let honored = createInitialSave();
    honored = applyVictory(honored, { nan: 1, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
    honored = applyVictory(honored, { nan: 1, difficulty: '困难', correctCount: 5, totalQuestions: 5 }).save;
    honored = applyVictory(honored, { nan: 1, difficulty: '地狱', correctCount: 6, totalQuestions: 10 }).save;
    honored = applyVictory(honored, { nan: 2, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
    expect(honored.honor).toBeGreaterThanOrEqual(20);
    const eyes = getSkillDefs().find((d) => d.id === 'fiery-eyes')!;
    expect(checkSkillUnlocked(initial, eyes).unlocked).toBe(false);
    expect(checkSkillUnlocked(honored, eyes).unlocked).toBe(true);

    // 筋斗云：需图鉴 ≥10（点亮 10 难）
    let ten = createInitialSave();
    for (let nan = 1; nan <= 10; nan += 1) {
      ten = applyVictory(ten, { nan, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
    }
    const cloud = getSkillDefs().find((d) => d.id === 'somersault-cloud')!;
    expect(checkSkillUnlocked(initial, cloud).unlocked).toBe(false);
    expect(checkSkillUnlocked(ten, cloud).unlocked).toBe(true);

    // 紧箍咒护体：需至少通关 1 个地狱难度
    const hellSave = clearHell(createInitialSave(), 1);
    const shield = getSkillDefs().find((d) => d.id === 'headband-shield')!;
    expect(checkSkillUnlocked(initial, shield).unlocked).toBe(false);
    expect(checkSkillUnlocked(hellSave, shield).unlocked).toBe(true);

    // 芭蕉扇：需至少 1 关三档通关
    const fan = getSkillDefs().find((d) => d.id === 'banana-fan')!;
    expect(checkSkillUnlocked(initial, fan).unlocked).toBe(false);
    expect(checkSkillUnlocked(honored, fan).unlocked).toBe(true);
  });
});

describe('购买 / 升级 / 装备的原子性', () => {
  it('购买：条件满足且费用充足才扣费；已拥有/费用不足/等级不足均不扣', () => {
    const lv3 = withSave({ exp: 200, playerLevel: 3, inventory: { lingshi: 20, jingwen: 0 } });
    const poor = withSave({ exp: 200, playerLevel: 3, inventory: { lingshi: 19, jingwen: 0 } });

    const failPoor = purchaseSkill(poor, 'staff-strike');
    expect(failPoor.error).toContain('灵石不足');
    expect(getResource(failPoor.save, 'lingshi')).toBe(19);
    expect(getSkillLevel(failPoor.save, 'staff-strike')).toBe(0);

    const failLowLevel = purchaseSkill(createInitialSave(), 'staff-strike');
    expect(failLowLevel.error).toContain('Lv.3');
    expect(getSkillLevel(failLowLevel.save, 'staff-strike')).toBe(0);

    const ok = purchaseSkill(lv3, 'staff-strike');
    expect(ok.error).toBeNull();
    expect(getSkillLevel(ok.save, 'staff-strike')).toBe(1);
    expect(getResource(ok.save, 'lingshi')).toBe(0);

    const again = purchaseSkill(ok.save, 'staff-strike');
    expect(again.error).toContain('已拥有');
    expect(getResource(again.save, 'lingshi')).toBe(0);
  });

  it('升级：Lv2 需行者 Lv10、Lv3 需 Lv20；费用不足/满级不扣费', () => {
    const owned = withSave({
      exp: 100,
      playerLevel: 2,
      skills: { 'guanyin-hint': 1, 'staff-strike': 1 },
      inventory: { lingshi: 100, jingwen: 5 },
    });
    const tooLow = upgradeSkill(owned, 'staff-strike');
    expect(tooLow.error).toContain('Lv.10');
    expect(getSkillLevel(tooLow.save, 'staff-strike')).toBe(1);

    const lv10 = withSave({
      exp: 900,
      playerLevel: 10,
      skills: { 'guanyin-hint': 1, 'staff-strike': 1 },
      inventory: { lingshi: 100, jingwen: 5 },
    });
    const up2 = upgradeSkill(lv10, 'staff-strike');
    expect(up2.error).toBeNull();
    expect(getSkillLevel(up2.save, 'staff-strike')).toBe(2);
    expect(getResource(up2.save, 'lingshi')).toBe(70); // 100 - 30
    expect(getResource(up2.save, 'jingwen')).toBe(4); // 5 - 1

    const lv19 = withSave({
      exp: 1800,
      playerLevel: 19,
      skills: { 'guanyin-hint': 1, 'staff-strike': 2 },
      inventory: { lingshi: 100, jingwen: 5 },
    });
    const up3TooLow = upgradeSkill(lv19, 'staff-strike');
    expect(up3TooLow.error).toContain('Lv.20');

    const lv20 = withSave({
      exp: 1900,
      playerLevel: 20,
      skills: { 'guanyin-hint': 1, 'staff-strike': 2 },
      inventory: { lingshi: 59, jingwen: 5 },
    });
    const poorUp = upgradeSkill(lv20, 'staff-strike');
    expect(poorUp.error).toContain('不足');
    expect(getResource(poorUp.save, 'lingshi')).toBe(59);
    expect(getSkillLevel(poorUp.save, 'staff-strike')).toBe(2);

    const up3 = upgradeSkill(
      { ...lv20, inventory: { lingshi: 60, jingwen: 5 } },
      'staff-strike',
    );
    expect(up3.error).toBeNull();
    expect(getSkillLevel(up3.save, 'staff-strike')).toBe(3);
    expect(getResource(up3.save, 'lingshi')).toBe(0);

    const maxed = upgradeSkill(up3.save, 'staff-strike');
    expect(maxed.error).toContain('满级');
  });

  it('装备：必须已拥有、去重、槽位上限；卸下可恢复', () => {
    // 构造满足解锁条件的进度：Lv.3（staff）+ 第 1 难三档（banana/headband/fiery 需荣誉 25）
    let base = createInitialSave();
    base = applyVictory(base, { nan: 1, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
    base = applyVictory(base, { nan: 1, difficulty: '困难', correctCount: 5, totalQuestions: 5 }).save;
    base = applyVictory(base, { nan: 1, difficulty: '地狱', correctCount: 6, totalQuestions: 10 }).save;
    base = applyVictory(base, { nan: 2, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
    base = applyVictory(base, { nan: 3, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
    const owned = {
      ...base,
      skills: { 'guanyin-hint': 2, 'staff-strike': 1, 'fiery-eyes': 1 },
      inventory: { lingshi: 0, jingwen: 0 },
    };
    expect(owned.playerLevel).toBeGreaterThanOrEqual(3);
    expect(owned.honor).toBeGreaterThanOrEqual(20);
    expect(isSkillEquipped(owned, 'guanyin-hint')).toBe(false);

    const noOwn = equipSkill(owned, 'banana-fan');
    expect(noOwn.error).toContain('尚未拥有');

    const e1 = equipSkill(owned, 'guanyin-hint');
    expect(e1.error).toBeNull();
    expect(e1.save.equippedSkills).toEqual(['guanyin-hint']);
    expect(equipSkill(e1.save, 'guanyin-hint').error).toBeNull(); // 去重，无变化

    const e2 = equipSkill(e1.save, 'staff-strike');
    expect(e2.save.equippedSkills).toEqual(['guanyin-hint', 'staff-strike']);

    const e3 = equipSkill(e2.save, 'fiery-eyes'); // Lv.1 只有 2 槽
    expect(e3.error).toContain('技能槽已满');
    expect(e3.save.equippedSkills).toEqual(['guanyin-hint', 'staff-strike']);

    const off = unequipSkill(e2.save, 'staff-strike');
    expect(off.save.equippedSkills).toEqual(['guanyin-hint']);
    const e3b = equipSkill(off.save, 'fiery-eyes');
    expect(e3b.error).toBeNull();
    expect(e3b.save.equippedSkills).toEqual(['guanyin-hint', 'fiery-eyes']);
  });

  it('已拥有但未解锁的脏档技能不允许装备（保留等级但不生效）', () => {
    const dirty = withSave({
      exp: 0,
      playerLevel: 1,
      skills: { 'guanyin-hint': 1, 'staff-strike': 2 },
      inventory: { lingshi: 0, jingwen: 0 },
    });
    const result = equipSkill(dirty, 'staff-strike');
    expect(result.error).toContain('Lv.3');
    expect(result.save.equippedSkills).toEqual([]);
    expect(getSkillLevel(result.save, 'staff-strike')).toBe(2); // 等级保留
  });

  it('技能状态聚合：等级/解锁/可升级/费用/装备一览', () => {
    const initial = createInitialSave();
    const guanyin = getSkillStatus(initial, getSkillDefs().find((d) => d.id === 'guanyin-hint')!);
    expect(guanyin).toMatchObject({ level: 1, unlocked: true, canUpgrade: false, equipped: false });
    expect(guanyin.upgradeReason).toContain('Lv.10');

    const staff = getSkillStatus(initial, getSkillDefs().find((d) => d.id === 'staff-strike')!);
    expect(staff).toMatchObject({ level: 0, unlocked: false, canUpgrade: false });
    expect(staff.unlockCost).toEqual({ lingshi: 20, jingwen: 0 });
  });
});
