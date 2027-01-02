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

  it('Boss 关（第 20 难白骨精）：isBoss/机制/单敌不复制；M3 起带 2 技 + undead 特性 + 三变阶段', () => {
    const result = buildEnemyUnits(20, 1, '基础');
    expect(result.isBoss).toBe(true);
    expect(result.bossName).toBe('白骨精');
    expect(result.mechanic?.name).toBe('三变解尸');
    expect(result.units).toHaveLength(1);
    expect(result.units.map((u) => u.name)).toEqual(['白骨精']);
    expect(result.units[0]!.traits).toEqual(['undead']);
    expect(Object.keys(result.skills)).toEqual(['enemy-20-0']);
    expect(result.skills['enemy-20-0']!.map((s) => s.name)).toEqual(['白骨爪', '怨气缠身']);
    expect(result.phases['enemy-20-0']!.map((p) => p.name)).toEqual(['二戏·老妇', '三戏·老翁', '解尸法']);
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

  it('sealed（金刚琢收兵）：武器攻击被拒且不消耗行动；非武器行动可继续并在行动后解除', () => {
    const s = battle();
    addStatus(s.party[1]!, { kind: 'sealed', turnsLeft: 1, magnitude: 0 });
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(s.party[1]!.statuses.some((x) => x.kind === 'sealed')).toBe(true);
    expect(s.actedPartyIds.has('wukong')).toBe(false); // 被拒绝的行动不消耗回合
    expect(s.enemies[0]!.hp).toBe(40); // 未出手
    expect(s.events.some((e) => e.text?.includes('兵器被收'))).toBe(true);
    // 改用防御（非武器）可行动，随后解除封禁
    resolvePartyAction(s, { kind: 'defend', actorId: 'wukong', targetId: null }, true);
    expect(s.party[1]!.statuses.some((x) => x.kind === 'sealed')).toBe(false);
    expect(s.actedPartyIds.has('wukong')).toBe(true);
  });
});

describe('issue #4 M3：38 妖类专属技能与 13 Boss 阶段', () => {
  const YOKAI = [
    '心魔', '老虎', '寅将军', '黑熊精', '黄风怪', '白骨精', '黄袍怪', '金角大王', '银角大王', '青狮精',
    '红孩儿', '小鼍龙', '虎力大仙', '鹿力大仙', '灵感大王', '青牛精', '如意真仙', '蝎子精', '六耳猕猴', '铁扇公主',
    '牛魔王', '九头虫', '树精', '黄眉怪', '红鳞大蟒', '赛太岁', '金毛犼', '蜘蛛精_红', '百眼魔君', '白象精',
    '大鹏金翅雕', '白鹿精', '金鼻白毛老鼠精', '豹子精', '黄狮精', '九灵元圣', '犀牛精', '玉兔精',
  ];
  // §7.4：非妖 21 人不强造技能（含凡人/仙佛/主角组剧情关）
  const NON_YOKAI = [
    '刘洪', '孙悟空', '白龙马', '金池长老', '猪八戒', '沙僧', '黎山老母', '镇元大仙', '百花羞', '观音菩萨',
    '文殊菩萨', '唐僧', '太上老君', '女儿国国王', '灭法国王', '郡侯', '寇员外', '接引佛祖', '阿傩尊者', '通天河老鼋', '唐太宗',
  ];
  const levels = enemiesConfig.levels as unknown as Record<string, EnemyLevelDef>;

  it('38 个妖/精/兽类敌将：每个作为主敌的关卡至少 1 个技能（核心 2–4 个），且全部妖类被覆盖', () => {
    expect(YOKAI).toHaveLength(38);
    for (const name of YOKAI) {
      const homeLevels = Object.entries(levels).filter(([, lv]) => lv.foe === name);
      expect(homeLevels.length, `妖类敌将 ${name} 应至少有一个主敌关卡`).toBeGreaterThan(0);
      const total = homeLevels.reduce((sum, [, lv]) => sum + (lv.skills?.length ?? 0), 0);
      expect(total, `妖类敌将 ${name} 至少 1 个专属技能`).toBeGreaterThanOrEqual(1);
    }
  });

  it('非妖 21 人不强造技能：主敌为非妖的关卡 skills 为空', () => {
    expect(NON_YOKAI).toHaveLength(21);
    // 现行敌方表第 35 难主敌为车迟国王（2027-01-01 由唐僧改为车迟国王），同为凡人非妖，按 §7.4 口径不加技能
    const effectiveNonYokai = [...NON_YOKAI, '车迟国王'];
    for (const [nan, lv] of Object.entries(levels)) {
      if (effectiveNonYokai.includes(lv.foe)) {
        expect(lv.skills ?? [], `第 ${nan} 难（${lv.foe}）不应配置技能`).toHaveLength(0);
      } else if (!YOKAI.includes(lv.foe)) {
        throw new Error(`第 ${nan} 难主敌 ${lv.foe} 既不在 38 妖类也不在 21 非妖名单`);
      }
    }
    // §7.4 名单中的唐僧当前不作为任何关卡主敌（收服关队伍不含被收服者）
    expect(Object.values(levels).some((lv) => lv.foe === '唐僧')).toBe(false);
  });

  it('羊力大仙不在敌方表：无主敌关卡、无技能引用其名（备料不入表）', () => {
    for (const lv of Object.values(levels)) {
      expect(lv.foe).not.toBe('羊力大仙');
      for (const skill of lv.skills ?? []) {
        expect(skill.name).not.toContain('羊力');
        expect(skill.name).not.toContain('冷龙');
      }
    }
  });

  it('每条技能字段合法：id 关内唯一、audit approved、原典两类 quote 非空、补全/原创明标', () => {
    const ORIGINS = ['原典明载', '原典行为', '游戏化补全', '游戏原创', '改编'];
    for (const [nan, lv] of Object.entries(levels)) {
      const ids = new Set<string>();
      for (const skill of lv.skills ?? []) {
        expect(skill.id, `第 ${nan} 难技能 ${skill.name} 缺 id`).toMatch(/^[a-z0-9-]+$/);
        expect(ids.has(skill.id!), `第 ${nan} 难技能 id 重复：${skill.id}`).toBe(false);
        ids.add(skill.id!);
        expect(skill.source.audit).toBe('approved');
        expect(ORIGINS, `第 ${nan} 难技能 ${skill.name} 缺 origin`).toContain(skill.source.origin);
        if (skill.source.origin === '原典明载' || skill.source.origin === '原典行为') {
          expect(skill.source.quote.trim(), `第 ${nan} 难技能 ${skill.name}（${skill.source.origin}）quote 必须非空`).not.toBe('');
        }
      }
    }
  });

  it('AI 参数约束：群体/状态/高倍率技能必带冷却或每场限次；捕获类限次 1–2、turns 1–2', () => {
    for (const [nan, lv] of Object.entries(levels)) {
      for (const skill of lv.skills ?? []) {
        const highImpact = skill.scope === 'all' || (skill.status !== null && skill.status !== undefined) || skill.power > 1.5;
        if (highImpact) {
          expect(
            skill.cooldownTurns !== undefined || skill.usesPerBattle !== undefined,
            `第 ${nan} 难技能 ${skill.name} 不允许无冷却/限次连发`,
          ).toBe(true);
        }
        if (skill.status === 'capture') {
          expect([1, 2], `第 ${nan} 难捕获技 ${skill.name} turns`).toContain(skill.turns);
          expect(skill.usesPerBattle, `第 ${nan} 难捕获技 ${skill.name} 每场限次`).toBeGreaterThanOrEqual(1);
          expect(skill.usesPerBattle!, `第 ${nan} 难捕获技 ${skill.name} 每场限次`).toBeLessThanOrEqual(2);
        }
      }
    }
    // 平衡上限：九口擒人 scope=all 但每场限 1 次、capture 仅 1 回合
    const jiukou = levels['73']!.skills.find((s) => s.name === '九口擒人')!;
    expect(jiukou.scope).toBe('all');
    expect(jiukou.usesPerBattle).toBe(1);
    expect(jiukou.turns).toBe(1);
  });

  it('相克口径：红孩儿三昧真火 fire+burn、烟 blind；黄风怪三昧神风 wind+群体+blind', () => {
    const zhenhuo = levels['30']!.skills.find((s) => s.name === '三昧真火')!;
    expect(zhenhuo.element).toBe('fire');
    expect(zhenhuo.status).toBe('burn');
    const yan = levels['30']!.skills.find((s) => s.name === '烈火浓烟')!;
    expect(yan.status).toBe('blind');
    const shenfeng = levels['13']!.skills.find((s) => s.name === '三昧神风')!;
    expect(shenfeng.element).toBe('wind');
    expect(shenfeng.scope).toBe('all');
    expect(shenfeng.status).toBe('blind');
    // 不做水系硬克火：全部技能中火系技能不被水系字段覆盖（无 water 技能的 status 写成对火特攻）
    for (const lv of Object.values(levels)) {
      for (const skill of lv.skills ?? []) {
        if (skill.element === 'water') expect(skill.description).not.toContain('克火');
      }
    }
  });

  it('13 个 Boss 机制全部有 mechanic.phases：阈值严格递减、含第 1 难心魔、致命留 1 血由引擎保证', () => {
    const BOSS_PHASE_NANS = [1, 13, 20, 30, 40, 46, 49, 54, 56, 60, 61, 62, 73];
    for (const nan of BOSS_PHASE_NANS) {
      const phases = levels[String(nan)]!.mechanic?.phases;
      expect(phases, `第 ${nan} 难缺 phases`).toBeTruthy();
      expect(phases!.length).toBeGreaterThan(0);
      let prev = 1;
      for (const phase of phases!) {
        expect(phase.thresholdPct).toBeLessThan(prev);
        expect(phase.thresholdPct).toBeGreaterThan(0);
        prev = phase.thresholdPct;
        expect(phase.name.trim()).not.toBe('');
        expect(phase.text.trim()).not.toBe('');
        const ids = new Set((levels[String(nan)]!.skills ?? []).map((s) => s.id));
        for (const id of phase.unlockSkillIds ?? []) expect(ids.has(id), `第 ${nan} 难 phase 引用未知技能 ${id}`).toBe(true);
      }
      // 引擎注入：phases 挂到阵容首位
      const built = buildEnemyUnits(nan, 1, '基础');
      expect(built.phases[`enemy-${nan}-0`], `第 ${nan} 难 phases 未注入`).toBeTruthy();
    }
    // 心魔：开场轻慢之障 + 妄念中段（phaseMin 1 技能存在）
    expect(levels['1']!.skills.map((s) => s.name)).toEqual(['轻慢之障', '妄念幻象']);
    expect(levels['1']!.skills[1]!.phaseMin).toBe(1);
  });

  it('既有 11 个敌技名称不变（表现矩阵按中文名引用）', () => {
    const names = new Set<string>();
    for (const lv of Object.values(levels)) for (const skill of lv.skills ?? []) names.add(skill.name);
    for (const legacy of ['三昧神风', '三昧真火', '金刚琢收兵', '分身棍法', '魔躯横扫', '人种袋', '紫金铃', '吞人', '卷鼻', '双翅席卷', '九口擒人']) {
      expect(names.has(legacy), `既有敌技 ${legacy} 被改名或删除`).toBe(true);
    }
  });

  it('敌方表现与数据一致：每条技能在 combat_presentation.enemySkills 有条目，target/statuses 语义吻合', async () => {
    const { default: presentation } = await import('../../../config/combat_presentation.json');
    const enemySkills = presentation.enemySkills as Record<string, { target?: string; statuses?: string[] }>;
    const STATUS_MAP: Record<string, string> = { sealed: 'seal', capture: 'captured', blind: 'debuff', poison: 'debuff' };
    const names = new Set<string>();
    for (const lv of Object.values(levels)) {
      for (const skill of lv.skills ?? []) {
        names.add(skill.name);
        const entry = enemySkills[skill.name];
        expect(entry, `enemySkills 缺少 ${skill.name}`).toBeTruthy();
        expect(entry!.target).toBe(skill.scope === 'all' ? 'all-enemies' : 'enemy');
        const expectedStatuses = skill.status ? [STATUS_MAP[skill.status] ?? skill.status] : [];
        expect(entry!.statuses ?? [], `enemySkills.${skill.name}.statuses 与 enemies.json 不符`).toEqual(expectedStatuses);
        // 控制类单体技 target 必须 enemy
        if (['stun', 'seal', 'captured'].includes((entry!.statuses ?? [])[0] ?? '') && skill.scope !== 'all') {
          expect(entry!.target).toBe('enemy');
        }
      }
    }
    expect(Object.keys(enemySkills).sort()).toEqual([...names].sort());
  });
});
