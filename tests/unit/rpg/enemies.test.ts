import { describe, expect, it } from 'vitest';
import { buildEnemyUnits, enemyCountForNan, enemyLineupForNan, getEnemyConfig } from '../../../src/domain/rpg/enemies';
import { validateEnemies } from '../../../src/services/configValidation';
import { assetLookup } from '../../../src/services/assetMap';
import { partyForNan } from '../../../src/domain/rpg/team';
import enemiesConfig from '../../../config/enemies.json';
import type { EnemyLevelDef } from '../../../src/config/gameConfig';
import { addStatus, applyEnemyStep, beginEnemyStep, createCombat, emptyMods, resolvePartyAction, statsForLevel, type CombatState, type UnitStats } from '../../../src/domain/rpg/combat';

const tang = {
  id: 'tang',
  name: '唐僧',
  portraitKey: '唐僧',
  isCore: true,
  base: { hp: 60, mp: 100, atk: 12, mag: 20, def: 8, mdef: 12, spd: 60 },
  growth: { hp: 8, mp: 8, atk: 2, mag: 3, def: 1, mdef: 1, spd: 0.1 },
  basicAction: { kind: 'physical' as const, power: 1 },
};
const wukong = {
  id: 'wukong',
  name: '孙悟空',
  portraitKey: '孙悟空',
  isCore: false,
  base: { hp: 100, mp: 60, atk: 30, mag: 8, def: 12, mdef: 8, spd: 100 },
  growth: { hp: 12, mp: 5, atk: 3, mag: 1, def: 1.5, mdef: 1, spd: 0.5 },
  basicAction: { kind: 'physical' as const, power: 1 },
};

function enemy(id: string, name: string, hp: number, atk: number, def: number): UnitStats {
  return {
    id,
    name,
    portraitKey: name,
    level: 1,
    maxHp: hp,
    hp,
    mp: 0,
    maxMp: 0,
    atk,
    mag: atk,
    def,
    mdef: def,
    spd: 90,
    isCore: false,
    isEnemy: true,
    statuses: [],
    mods: emptyMods(),
  };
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

  it('数量单源口径：简报与战斗一致（取本关不重复阵容 foes 长度）', () => {
    expect(enemyCountForNan(1)).toBe(1);
    expect(enemyCountForNan(16)).toBe(1);
    expect(enemyCountForNan(18)).toBe(3);
    expect(enemyCountForNan(20)).toBe(1);
    expect(enemyCountForNan(33)).toBe(3);
    expect(enemyCountForNan(60)).toBe(3);
    expect(enemyCountForNan(81)).toBe(1);
    expect(getEnemyConfig(20)?.foe).toBe('白骨精');
  });

  it('Boss 关（第 20 难白骨精）：isBoss/机制/单敌不复制（该关未配敌方技能）', () => {
    const result = buildEnemyUnits(20, 1, '基础');
    expect(result.isBoss).toBe(true);
    expect(result.bossName).toBe('白骨精');
    expect(result.mechanic?.name).toBe('三变解尸');
    expect(result.units).toHaveLength(1);
    expect(result.units.map((u) => u.name)).toEqual(['白骨精']);
    expect(Object.keys(result.skills)).toHaveLength(0);
  });

  it('已启用 Boss 技能注入战斗（第 60 难青狮精·吞人）；候选副本不注入', () => {
    const lion = buildEnemyUnits(60, 1, '基础');
    expect(lion.isBoss).toBe(true);
    expect(lion.bossName).toBe('青狮精');
    expect(lion.units.map((u) => u.name)).toEqual(['青狮精', '白象精', '大鹏金翅雕']);
    expect(Object.keys(lion.skills)).toEqual(['enemy-60-0']);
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
    expect(Object.values(result.skills)).toHaveLength(1);
    expect(result.skills['enemy-20-0']?.[0]?.name).toBe('三变解尸');
    const base = enemiesConfig.levels['20'].base as EnemyLevelDef['base'];
    expect(result.units[0]!.maxHp).toBe(Math.ceil(base.hp * 2));
    expect(result.units[0]!.atk).toBe(Math.ceil(base.atk * 2));
    expect(result.units[0]!.mag).toBe(Math.ceil((base.mag ?? base.atk) * 2));
    expect(result.units[0]!.def).toBe(Math.ceil(base.def * 2));
    expect(result.units[0]!.mdef).toBe(Math.ceil((base.mdef ?? base.def) * 2));
    expect(result.units[0]!.spd).toBe(90);
  });

  it('P1 派生默认：enemies.json 未配 mag/mdef/spd 时 mag=atk、mdef=def、spd=90', () => {
    const built = buildEnemyUnits(18, 7, '基础');
    expect(built.units).toHaveLength(3);
    for (const unit of built.units) {
      expect(unit.mag).toBe(unit.atk);
      expect(unit.mdef).toBe(unit.def);
      expect(unit.spd).toBe(Math.ceil(90 + 0.2 * 6));
      expect(unit.maxMp).toBe(0);
      expect(unit.kind).toBe('celestial');
      expect('hit' in unit).toBe(false);
    }
  });

  it('配置缺失回退程序化配平（不白屏）', () => {
    const result = buildEnemyUnits(99, 3, '基础', { levels: {} });
    expect(result.isBoss).toBe(false);
    expect(result.units).toHaveLength(3); // 99 % 3 === 0 → 3
    expect(result.units[0]!.name).toBe('劫主1');
  });

  it('81 关全量阵容审计：foes 与 count/foe 一致、同名不重复、立绘互不相同且不与当前我方重名', () => {
    const levels = enemiesConfig.levels as unknown as Record<string, EnemyLevelDef>;
    for (let nan = 1; nan <= 81; nan += 1) {
      const entry = levels[String(nan)]!;
      expect(Array.isArray(entry.foes), `第 ${nan} 难缺少 foes`).toBe(true);
      expect(entry.foes[0], `第 ${nan} 难 foes 首项应为主敌`).toBe(entry.foe);
      expect(entry.foes.length, `第 ${nan} 难 foes 数量应等于 count`).toBe(entry.count);
      expect(new Set(entry.foes).size, `第 ${nan} 难存在同名敌人：${entry.foes.join('/')}`).toBe(entry.foes.length);
      const partyNames = partyForNan(nan).map((member) => member.name);
      for (const name of entry.foes) {
        expect(partyNames, `第 ${nan} 难敌方与当前队伍重名：${name}`).not.toContain(name);
        expect(assetLookup.characterPath(name), `第 ${nan} 难敌方 ${name} 缺立绘`).toBeTruthy();
      }
      const canonical = entry.foes.map((name) => assetLookup.resolveCharacterAlias(name));
      expect(new Set(canonical).size, `第 ${nan} 难多个敌人共用同一角色立绘：${entry.foes.join('/')}`).toBe(entry.foes.length);
      const built = buildEnemyUnits(nan, 1, '基础');
      expect(built.units.map((unit) => unit.name), `第 ${nan} 难实际出场阵容`).toEqual(entry.foes);
      expect(new Set(built.units.map((unit) => unit.id)).size).toBe(built.units.length);
    }
  });

  it('多敌关卡使用本关不同角色（示例）且不再复制同名', () => {
    const expectLineup = (nan: number, names: string[]): void => {
      expect(enemyLineupForNan(nan)).toEqual(names);
      const built = buildEnemyUnits(nan, 1, '基础');
      expect(built.units.map((unit) => unit.name)).toEqual(names);
      expect(built.units.map((unit) => unit.portraitKey)).toEqual(names);
    };
    expectLineup(17, ['黎山老母', '观音菩萨']);
    expectLineup(18, ['镇元大仙', '清风', '明月']);
    expectLineup(20, ['白骨精']);
    expectLineup(33, ['虎力大仙', '鹿力大仙', '羊力大仙']);
    expectLineup(35, ['车迟国王']);
    expectLineup(60, ['青狮精', '白象精', '大鹏金翅雕']);
    expectLineup(66, ['金鼻白毛老鼠精']);
    expectLineup(79, ['阿傩尊者', '迦叶尊者']);
    // 同一角色每关只出现一次：旧式“黎山老母1/黎山老母2”“镇元大仙1/2/3”不再存在
    for (const nan of [17, 18, 20, 21, 30, 33, 45, 51, 60, 63, 75, 81]) {
      const names = buildEnemyUnits(nan, 1, '基础').units.map((unit) => unit.name);
      expect(names.some((name) => /\d$/.test(name)), `第 ${nan} 难出现编号副本：${names.join('/')}`).toBe(false);
    }
  });

  it('Boss/主敌技能只挂给阵容首位，不致同行其他角色冒用招牌技能', () => {
    const lion = buildEnemyUnits(60, 1, '基础');
    expect(lion.skills['enemy-60-0']?.[0]?.name).toBe('吞人');
    expect(lion.skills['enemy-60-1']).toBeUndefined();
    expect(lion.skills['enemy-60-2']).toBeUndefined();
    const bull = buildEnemyUnits(30, 1, '基础');
    expect(bull.units.map((u) => u.name)).toEqual(['红孩儿']);
    expect(Object.keys(bull.skills)).toEqual(['enemy-30-0']);
    expect(bull.skills['enemy-30-0']?.[0]?.name).toBe('三昧真火');
  });

  it('配置校验拦截重复敌人 / 数量不一致 / 首项不等于主敌', () => {
    const base = enemiesConfig.levels['18'] as EnemyLevelDef;
    const withLevel = (patch: Partial<EnemyLevelDef>) => ({
      version: 1,
      levels: { ...enemiesConfig.levels, '18': { ...base, ...patch } },
    });
    expect(() => validateEnemies(withLevel({ foes: ['镇元大仙', '镇元大仙', '明月'] }) as never)).toThrow(/重复敌人/);
    expect(() => validateEnemies(withLevel({ count: 2 }) as never)).toThrow(/数量/);
    expect(() => validateEnemies(withLevel({ foes: ['清风', '镇元大仙', '明月'] }) as never)).toThrow(/首项/);
  });

  it('旧配置缺失 foes 时回退为单个主敌，绝不按 count 复制同名', () => {
    const base = enemiesConfig.levels['18'] as EnemyLevelDef;
    const legacy = { levels: { '18': { ...base, count: 3, foes: undefined } } } as unknown as { levels: Record<string, EnemyLevelDef> };
    expect(enemyLineupForNan(18, legacy)).toEqual(['镇元大仙']);
    expect(enemyCountForNan(18, legacy)).toBe(1);
    const built = buildEnemyUnits(18, 1, '基础', legacy);
    expect(built.units.map((u) => u.name)).toEqual(['镇元大仙']);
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
    // 直伤（法术：敌 MAG 18 打唐僧 MDEF 12）round(18 × (1 − 12/142)) = 16（44）+ 回合末灼烧 5 点（39）
    expect(tangUnit.hp).toBe(39);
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
