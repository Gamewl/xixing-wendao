import { describe, expect, it } from 'vitest';
import { buildEnemyUnits, enemyCountForNan, getEnemyConfig } from '../../../src/domain/rpg/enemies';
import { validateEnemies } from '../../../src/services/configValidation';
import enemiesConfig from '../../../config/enemies.json';
import type { EnemyLevelDef } from '../../../src/config/gameConfig';
import { addStatus, applyEnemyStep, beginEnemyStep, createCombat, emptyMods, resolvePartyAction, statsForLevel, type CombatState, type UnitStats } from '../../../src/domain/rpg/combat';

const tang = { id: 'tang', name: '唐僧', portraitKey: '唐僧', isCore: true, base: { hp: 60, atk: 12, def: 8, hit: 92 }, growth: { hp: 8, atk: 2, def: 1, hit: 0.1 } };
const wukong = { id: 'wukong', name: '孙悟空', portraitKey: '孙悟空', isCore: false, base: { hp: 100, atk: 30, def: 12, hit: 95 }, growth: { hp: 12, atk: 3, def: 1.5, hit: 0.1 } };

function enemy(id: string, name: string, hp: number, atk: number, def: number): UnitStats {
  return { id, name, portraitKey: name, level: 1, maxHp: hp, hp, atk, def, hit: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods() };
}

function battle(): CombatState {
  return createCombat({
    nan: 20,
    difficulty: '基础',
    party: [statsForLevel(tang, 1), statsForLevel(wukong, 1)],
    enemies: [enemy('e1', '妖', 40, 18, 5)],
    rng: () => 0.5,
  });
}

describe('81 难敌方配置与生成', () => {
  it('真实配置通过 Boot 校验：81 关全覆盖、每条带出处、12 个 Boss 带机制', () => {
    expect(() => validateEnemies(enemiesConfig as never)).not.toThrow();
    const bossCount = Object.values(enemiesConfig.levels).filter((l) => l.kind === 'boss').length;
    expect(bossCount).toBe(12);
    for (const level of Object.values(enemiesConfig.levels)) {
      expect(level.source.chapter.trim().length).toBeGreaterThan(0);
      expect(level.source.audit).toBe('approved');
    }
  });

  it('无 chapter 条目被 Boot 拦截；缺失关卡被拦截', () => {
    const broken = {
      version: 1,
      levels: {
        ...enemiesConfig.levels,
        '1': { ...enemiesConfig.levels['1'], source: { chapter: '', quote: '', audit: 'candidate' } },
      },
    };
    expect(() => validateEnemies(broken as never)).toThrow(/原著出处/);
    const { ['81']: _omit, ...rest } = enemiesConfig.levels;
    const missing = { version: 1, levels: rest };
    expect(() => validateEnemies(missing as never)).toThrow(/覆盖 1–81/);
  });

  it('数量单源口径：简报与战斗一致（1–16 单敌 / 3 的倍数三敌 / 其余双敌）', () => {
    expect(enemyCountForNan(1)).toBe(1);
    expect(enemyCountForNan(16)).toBe(1);
    expect(enemyCountForNan(18)).toBe(3);
    expect(enemyCountForNan(20)).toBe(2);
    expect(enemyCountForNan(81)).toBe(3);
    expect(getEnemyConfig(20)?.foe).toBe('白骨精');
  });

  it('Boss 关（第 20 难白骨精）：isBoss/机制/双敌（该关未配敌方技能）', () => {
    const result = buildEnemyUnits(20, 1, '基础');
    expect(result.isBoss).toBe(true);
    expect(result.bossName).toBe('白骨精');
    expect(result.mechanic?.name).toBe('三变解尸');
    expect(result.units).toHaveLength(2);
    expect(result.units.every((u) => u.name.startsWith('白骨精'))).toBe(true);
    expect(Object.keys(result.skills)).toHaveLength(0);
  });

  it('已启用 Boss 技能注入战斗（第 60 难青狮精·吞人）；候选副本不注入', () => {
    const lion = buildEnemyUnits(60, 1, '基础');
    expect(lion.isBoss).toBe(true);
    expect(lion.bossName).toBe('青狮精');
    expect(Object.values(lion.skills)[0]?.[0]?.name).toBe('吞人');
    // 候选副本不注入
    const base60 = enemiesConfig.levels['60'] as EnemyLevelDef;
    const candidate = {
      levels: {
        '60': {
          ...base60,
          source: { ...base60.source, audit: 'candidate' as const },
          skills: base60.skills.map((s) => ({ ...s, source: { ...s.source, audit: 'candidate' as const } })),
        },
      },
    };
    expect(Object.keys(buildEnemyUnits(60, 1, '基础', candidate).skills)).toHaveLength(0);
  });

  it('审核后 Boss 技能注入；难度倍率缩放属性', () => {
    const base20 = enemiesConfig.levels['20'] as EnemyLevelDef;
    const approved: { levels: Record<string, EnemyLevelDef> } = {
      levels: {
        '20': {
          ...base20,
          source: { ...base20.source, audit: 'approved' as const },
          skills: [
            {
              name: '三变解尸',
              power: 0,
              status: 'stun',
              turns: 1,
              description: '测试',
              source: { chapter: '第二十七回', quote: '', audit: 'approved' as const },
            },
          ],
        },
      },
    };
    const result = buildEnemyUnits(20, 1, '地狱', approved);
    expect(Object.values(result.skills)).toHaveLength(2);
    const base = enemiesConfig.levels['20'].base;
    expect(result.units[0]!.maxHp).toBe(Math.ceil(base.hp * 2));
    expect(result.units[0]!.atk).toBe(Math.ceil(base.atk * 2));
  });

  it('配置缺失回退程序化配平（不白屏）', () => {
    const result = buildEnemyUnits(99, 3, '基础', { levels: {} });
    expect(result.isBoss).toBe(false);
    expect(result.units).toHaveLength(3); // 99 % 3 === 0 → 3
    expect(result.units[0]!.name).toBe('劫主1');
  });
});

describe('Boss 技能执行与封禁（引擎层）', () => {
  it('纯控制技能（人种袋/收兵）：不造成伤害但施加状态', () => {
    const s = battle();
    s.enemySkills['e1'] = [{ name: '人种袋', power: 0, status: 'stun', turns: 1 }];
    s.rng = () => 0;
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    expect(p.skill?.name).toBe('人种袋');
    applyEnemyStep(s, p, { correct: false, skipped: true });
    expect(s.party[0]!.hp).toBe(60); // 无伤害
    expect(s.party[0]!.statuses.some((x) => x.kind === 'stun')).toBe(true);
    // 被定身者轮到行动时跳过并消耗状态
    resolvePartyAction(s, { kind: 'attack', actorId: 'tang', targetId: 'e1' }, true);
    expect(s.party[0]!.statuses.some((x) => x.kind === 'stun')).toBe(false);
    expect(s.actedPartyIds.has('tang')).toBe(true);
    expect(s.enemies[0]!.hp).toBe(40); // 未出手
  });

  it('元素技能带灼烧：命中后挂 burn，回合末烧损气血', () => {
    const s = battle();
    s.enemySkills['e1'] = [{ name: '三昧真火', power: 1.0, element: 'fire', status: 'burn', magnitude: 5, turns: 2 }];
    s.rng = () => 0;
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    const tangUnit = s.party[0]!;
    // 直伤 ceil(60 × 0.12) = 8（52）+ 回合末灼烧 5 点（47）
    expect(tangUnit.hp).toBe(47);
    expect(tangUnit.statuses.some((x) => x.kind === 'burn')).toBe(true);
  });

  it('sealed（金刚琢收兵）：我方角色本轮跳过行动并消耗状态', () => {
    const s = battle();
    addStatus(s.party[1]!, { kind: 'sealed', turnsLeft: 1, magnitude: 0 });
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(s.party[1]!.statuses.some((x) => x.kind === 'sealed')).toBe(false);
    expect(s.actedPartyIds.has('wukong')).toBe(true); // 已让位
    expect(s.enemies[0]!.hp).toBe(40); // 未出手
    expect(s.events.some((e) => e.text?.includes('兵器被收'))).toBe(true);
  });
});
