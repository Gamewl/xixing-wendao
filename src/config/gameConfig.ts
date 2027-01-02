import projectConfig from '../../config/project.config.json';
import difficultyRules from '../../config/difficulty_rules.json';
import mapGroups from '../../config/map_groups.json';
import progressionRules from '../../config/progression_rules.json';
import skillsConfig from '../../config/skills.json';
import achievementsConfig from '../../config/achievements.json';
import assetMapConfig from '../../config/asset_map.json';
import combatRules from '../../config/combat_rules.json';
import partyConfig from '../../config/party.json';
import skillsRpgConfig from '../../config/skills_rpg.json';
import equipmentConfig from '../../config/equipment.json';
import treasuresConfig from '../../config/treasures.json';
import treasureDropRulesConfig from '../../config/treasure_drop_rules.json';
import divineArtsConfig from '../../config/divine_arts.json';
import enemiesConfig from '../../config/enemies.json';
import combatFormsConfig from '../../config/combat_forms.json';
import type { Difficulty } from '../data/types';

export interface DifficultyRule {
  count: number;
  hintFree: number;
  penalty: string;
  rewardMul: number;
  /** 首次点亮该难度时额外获得的灵石数（2/4/8）。 */
  lingshi: number;
}

export interface DifficultyMeta {
  /** 单字印记，用于难度徽章 */
  glyph: string;
  /** 题量与知识层次的展示说明 */
  description: string;
  /** 主强调色（同时用于三颗难度珠） */
  accent: number;
  /** 浅色底板 */
  pale: number;
}

export interface MapGroupMeta {
  from: number;
  to: number;
  ordinal: string;
  title: string;
}

export const GAME_TITLE = projectConfig.name;
export const GAME_VERSION = projectConfig.version;
export const GAME_WIDTH = projectConfig.designResolution.width;
export const GAME_HEIGHT = projectConfig.designResolution.height;
export const SAVE_KEY = projectConfig.saveKey;
export const SAVE_SCHEMA_VERSION = projectConfig.saveSchemaVersion;
export const TOTAL_LEVELS = 81;

/**
 * 第二阶段：81 难全部按顺序可玩。解锁前沿最大为第 81 难，
 * 第 81 难全部点亮后继续目标停留在第 81 难（重游），不会出现第 82 难。
 */
export const PLAYABLE_LIMIT = TOTAL_LEVELS;

/**
 * 等级上限 50。Lv.1–30 每 100 灵力一级；Lv.31–50 按 docs/08 §6.1 曲线递增，
 * 累计阈值 T(30+k)=2900+200k+25k(k+1)/2，Lv.50 累计 12150。
 */
export const EXP_PER_CLEAR_BASE = 30;
export const EXP_PER_LEVEL = 100;
export const MAX_LEVEL = 50;

/**
 * 每关满分 10 分；答错一题按比例扣分（每题分值 = 10 / 本关题数）。
 * 全对 10 分 = 5 星；3 星 = 6.0 分，为通关线。星级按 0.5 星向下取整显示，避免虚高。
 * 第二阶段：装备「紧箍咒护体」时，被护体抵消的答错不扣分；原始对错仍单独记录。
 */
export const MAX_SCORE_TENTHS = 100;
export const MAX_SCORE = 10;
export const MAX_STARS = 5;
export const PASS_STARS = 3;
export const PASS_SCORE_TENTHS = 60;

export const DIFFICULTY_ORDER: readonly Difficulty[] = ['基础', '困难', '地狱'];

export const DIFFICULTY_RULES: Record<Difficulty, DifficultyRule> = difficultyRules as Record<
  Difficulty,
  DifficultyRule
>;

export const DIFFICULTY_META: Record<Difficulty, DifficultyMeta> = {
  基础: {
    glyph: '初',
    description: '人物 · 情节 · 经典场面',
    accent: 0x3d9a80,
    pale: 0xcce8de,
  },
  困难: {
    glyph: '难',
    description: '细节 · 因果 · 原著辨析',
    accent: 0xd4a017,
    pale: 0xf6e1a8,
  },
  地狱: {
    glyph: '劫',
    description: '精读 · 整合 · 人物与主题',
    accent: 0xd94b3f,
    pale: 0xf5c8be,
  },
};

/** 据规范书第 3 章「八十一难结构」划分八程；舆图分区与关卡回目说明共用 config/map_groups.json。 */
export const MAP_GROUPS: readonly MapGroupMeta[] = mapGroups as MapGroupMeta[];

// ---------------------------------------------------------------------------
// 第二阶段新增配置（成长曲线 / 技能 / 成就 / 素材映射）
// ---------------------------------------------------------------------------

export interface ProgressionRules {
  version: number;
  maxLevel: number;
  tier1: { from: number; to: number; perLevel: number };
  tier2: { anchorLevel: number; anchorExp: number; linear: number; quadratic: number; steps: number };
  slots: { fromLevel: number; toLevel: number; count: number }[];
  freeHintBonusLevels: number[];
}

export interface ResourceCost {
  lingshi?: number;
  jingwen?: number;
}

export type SkillUnlockType = 'initial' | 'playerLevel' | 'honor' | 'codex' | 'hellClear' | 'anyPerfect';

export interface SkillDef {
  id: string;
  name: string;
  glyph: string;
  maxLevel: number;
  effect: string;
  unlock: { type: SkillUnlockType; value?: number };
  unlockCost: ResourceCost | null;
  upgrades: { toLevel: number; requireLevel: number; cost: ResourceCost }[];
}

export type AchievementConditionType =
  | 'litCountMin'
  | 'levelLit'
  | 'perfectCountMin'
  | 'hellClearMin'
  | 'noHintClearMin'
  | 'rawPerfectHellCount';

export interface AchievementDef {
  id: string;
  name: string;
  description: string;
  honor: number;
  condition: { type: AchievementConditionType; value: number };
}

export interface TitleDef {
  name: string;
  minHonor: number;
}

export interface AssetMapConfig {
  version: number;
  /** 别名可指向单个或一组角色名（如 金角银角 → [金角大王, 银角大王]）。 */
  characterAliases: Record<string, string | string[]>;
  characters: Record<string, string>;
  /** 变化形态参战立绘（key = combat_forms id，相对 assets/ 根）；缺失时回退常身立绘。 */
  formSprites?: Record<string, string>;
  scenes: Record<string, string>;
  icons: Record<string, string>;
  banners: Record<string, string>;
  menuBackground: string | null;
  /** 可选：独立像素特效素材覆盖（key = FxPreset.asset；缺省走程序化像素特效） */
  fx?: Record<string, string>;
  /**
   * 宝物动态立绘映射（issue #3 / V2.4）：key = 宝物 id；
   * sheet 为相对 assets/ 根的横向序列帧 PNG；帧数/尺寸/帧率由配置校验与构建期素材校验双重把关。
   */
  treasureAnimations?: Record<string, TreasureAnimationDef>;
}

export interface TreasureAnimationDef {
  /** 相对 assets/ 根的序列帧路径，如 treasures/jingang-zhuo_idle_10f.png */
  sheet: string;
  frameWidth: number;
  frameHeight: number;
  frames: number;
  fps: number;
  loop: boolean;
}

export const PROGRESSION_RULES = progressionRules as ProgressionRules;
export const SKILLS_CONFIG = skillsConfig as { version: number; skills: SkillDef[] };
export const ACHIEVEMENTS_CONFIG = achievementsConfig as {
  version: number;
  achievements: AchievementDef[];
  titles: TitleDef[];
};
export const ASSET_MAP_CONFIG = assetMapConfig as AssetMapConfig;

// ---------------------------------------------------------------------------
// v0.3.0 横屏回合制：战斗规则 / 队伍
// ---------------------------------------------------------------------------

export interface CombatRules {
  version: number;
  maxQi: number;
  qiGainCorrect: number;
  qiGainComboBonus: number;
  comboMultipliers: number[];
  skillFailQiFactor: number;
  skillComboBonusPerLayer: number;
  defenseReduction: number;
  perfectBlockCombo: number;
  defendDamageReduction: number;
  counterAttackFactor: number;
  /** 防御减伤常数：K(L) = defenseKBase + defenseKPerLevel × L */
  defenseKBase: number;
  defenseKPerLevel: number;
  /** 防御减伤上限（0–1） */
  maxMitigation: number;
  /** 破防比例上限（0–1） */
  ignoreDefCap: number;
  /** 答错遭反击：敌将 ATK × counterPower × (1 − r物) */
  counterPower: number;
  difficultyMultipliers: Record<Difficulty, number>;
  eval: {
    hpWeight: number;
    accuracyWeight: number;
    comboWeight: number;
    roundWeight: number;
    perfectAccuracy: number;
    maxBonusRounds: number;
  };
  expReward: { base: number; bossBonus: number; firstClearBonus: number };
  loot: { lingshiPerStar: number; jingwenPerPerfect: number };
}

export type CombatRole = 'mage' | 'striker' | 'guardian' | 'warden' | 'reserve';
export type FormationSlot = 'active' | 'reserve';

export interface PartyStatBlock {
  hp: number;
  mp: number;
  atk: number;
  mag: number;
  def: number;
  mdef: number;
  spd: number;
}

export interface BasicActionDef {
  kind: 'physical' | 'spell';
  label: string;
  power: number;
}

export interface PartyCharacterDef {
  id: string;
  name: string;
  joinNan: number;
  role: 'core' | 'fighter' | 'support';
  combatRole: CombatRole;
  formation: FormationSlot;
  portraitKey: string;
  source: { chapter: string; quote: string; audit: 'candidate' | 'approved' };
  base: PartyStatBlock;
  growth: PartyStatBlock;
  basicAction: BasicActionDef;
}

export const COMBAT_RULES = combatRules as CombatRules;
export const PARTY_CONFIG = partyConfig as { version: number; maxLevel: number; characters: PartyCharacterDef[] };

// ---------------------------------------------------------------------------
// v0.3.0 四大体系（技能 / 装备 / 法宝 / 神通）：每条强制 source 出处，
// audit=candidate 在审核前不生效（仅修行页展示），Boot 校验拦截无出处条目。
// ---------------------------------------------------------------------------

export type SystemAudit = 'candidate' | 'approved';

/** 考据分级（docs/31 §2）：原典两类要求 quote 非空；改编/补全/原创须在 description 写明依据。 */
export type SystemOrigin = '原典明载' | '原典行为' | '游戏化补全' | '游戏原创' | '改编';

export interface SystemSourceRef {
  chapter: string;
  quote: string;
  audit: SystemAudit;
  /** 技能系统（issue #4）起新条目必填；旧条目补录中，校验器按体系强制。 */
  origin?: SystemOrigin;
}

export type EffectKind =
  | 'damage'
  | 'heal'
  | 'buff'
  | 'debuff'
  | 'control'
  | 'guard'
  | 'counter'
  | 'revive'
  | 'purify'
  | 'reveal';

export type EffectScope = 'self' | 'target' | 'all-enemies' | 'party' | 'lowest';

export interface SystemEffectSpec {
  kind: EffectKind;
  /** damage：攻击倍率；heal：最大气血回复比例；counter：反击倍率 */
  power?: number;
  /** 连击次数（1–6） */
  hits?: number;
  /** 破防比例 0–1 */
  ignoreDefPct?: number;
  /** 伤害类型；缺省物理（法术技能按 MAG 结算） */
  damageType?: 'physical' | 'magic';
  /** buff/debuff/control 施加的状态 */
  status?: string;
  magnitude?: number;
  turns?: number;
  scope?: EffectScope;
  element?: 'fire' | 'water' | 'wind';
  /** revive：复活血量比例 0–1 */
  healPct?: number;
  /** buff 指定目标角色 id（如紧箍咒 → sun-wukong） */
  targetHolder?: string;
  /** 特攻限定：仅对带指定 trait 的敌人生效并乘以倍率（如度亡真言 → undead） */
  vsTrait?: { trait: string; powerMultiplier: number };
}

/** 技能册分组（docs/31 §3）；缺省视为「招式」。 */
export type SkillCategory = '招式' | '变化' | '口诵' | '分身' | '装备护持';

/** 显式目标类型；缺省按 effect.scope 推导。 */
export type SkillTarget =
  | 'single-enemy'
  | 'all-enemies'
  | 'random-enemy'
  | 'self'
  | 'single-ally'
  | 'all-allies'
  | 'lowest-ally'
  | 'none';

export interface SkillCloneSpec {
  /** 施放成功立即召唤的分身数 */
  count: number;
  /** 场上分身上限 */
  maxCount: number;
  /** 每个分身追加攻击的倍率 */
  power: number;
  /** 持续 N 个自己的行动（入形/施放当回合不扣） */
  durationOwnTurns: number;
}

export interface SkillRpgDef {
  id: string;
  name: string;
  holder: string;
  /** 气消耗（1–100） */
  cost: number;
  description: string;
  effect: SystemEffectSpec;
  /** 多效果依次执行；与旧 effect 并存时优先 effects（引擎波次接入） */
  effects?: SystemEffectSpec[];
  category?: SkillCategory;
  target?: SkillTarget;
  /** 冷却回合数（按行动者自己的行动回合计） */
  cooldownTurns?: number;
  /** 每场次数，答错不扣 */
  usesPerBattle?: number;
  /** 变化类专用：可选形态 id 列表（引用 combat_forms.json） */
  formChoices?: string[];
  /** 分身类专用（身外身法·毫毛化身） */
  clones?: SkillCloneSpec;
  source: SystemSourceRef;
}

export type EquipmentType = 'weapon' | 'armor' | 'trinket' | 'item';

export interface EquipmentPassive {
  atkFlat?: number;
  defFlat?: number;
  magFlat?: number;
  mdefFlat?: number;
  spdFlat?: number;
  mpFlat?: number;
  hpPct?: number;
  ignoreDefPct?: number;
  comboDamagePct?: number;
  dmgVsDemonPct?: number;
  /** P3 法力经济：每回合全队回蓝比例（九环锡杖 0.08） */
  mpRegenPct?: number;
  /** 旧共享气池回气（已迁移到 mpRegenPct，保留兼容字段但配置不再使用） */
  qiRegenPct?: number;
  deathSave?: boolean;
  deathSaveHealPct?: number;
  immuneTo?: string[];
  bindJinguzhou?: boolean;
}

export interface EquipmentDef {
  id: string;
  name: string;
  type: EquipmentType;
  holder: string;
  usesPerBattle?: number;
  description: string;
  passive?: EquipmentPassive;
  active?: SystemEffectSpec;
  source: SystemSourceRef;
}

export type TreasureRarity = 'common' | 'fine' | 'rare' | 'epic' | 'legendary';

export interface TreasureStats {
  /** 全队攻击加成（小数，0.04 = +4%） */
  atkPct: number;
  /** 全队防御加成（小数） */
  defPct: number;
  /** 全队最大气血加成（小数） */
  hpPct: number;
}

export interface TreasureDropDef {
  enabled: boolean;
  /** 难号白名单（1–81） */
  levels: number[];
  /** 必须覆盖 levels 中每一难在 enemies.json 的 foe */
  enemyIds: string[];
  /** 同稀有度内抽选权重（正整数） */
  weight: number;
}

/**
 * 宝物出处（issue #3）：来历回目与遭遇/使用回目分开记录，不再用单一 chapter。
 * 原文摘录必须逐字准确；原文无外观细写时 appearance 必须注明为合理艺术还原。
 */
export interface TreasureSourceDef {
  originalOwner: string;
  originChapter: string;
  encounterChapter: string;
  edition: string;
  quote: string;
  appearance: string;
  originalFunction: string;
  gameMechanism?: string;
  /** 考据只读字段：核对所用公开全文/版本链接与校勘说明（不参与运行逻辑） */
  sourceUrl?: string;
  sourceNote?: string;
  audit: SystemAudit;
}

export interface TreasureDef {
  id: string;
  name: string;
  aliases?: string[];
  rarity: TreasureRarity;
  holder: string;
  usesPerBattle: number;
  stats: TreasureStats;
  description: string;
  effect: SystemEffectSpec;
  /** 可选附加效果（复用现有 SystemEffectSpec 引擎；如火尖枪火伤+灼烧、蟠龙拐杖打击+自护） */
  extraEffects?: SystemEffectSpec[];
  drop: TreasureDropDef;
  /** 旧版珍藏（如照妖镜）：保留在目录与旧档资产中，但不进入掉落池 */
  legacy?: boolean;
  source: TreasureSourceDef;
}

export interface TreasureDropRules {
  version: number;
  /** 非首通时各难度的掉落概率 0–1 */
  dropChance: Record<Difficulty, number>;
  /** 各难度五档稀有度权重（每行合计 100） */
  rarityWeights: Record<Difficulty, Record<TreasureRarity, number>>;
  firstClearGuarantee: boolean;
  maxDropsPerVictory: number;
  notes?: string;
  note?: string;
}

export interface DivineArtDef {
  id: string;
  name: string;
  holder: string;
  mode: 'active' | 'passive';
  cost?: number;
  usesPerBattle?: number;
  description: string;
  effect?: SystemEffectSpec;
  extraEffects?: SystemEffectSpec[];
  passive?: {
    firstStrike?: boolean;
    seeThrough?: number;
    elementReduce?: Record<string, number>;
    /** 铜头铁臂：受物理（无元素）伤害减免比例 0–1 */
    physicalReduce?: number;
    /** 天蓬水战/流沙水将：水域战斗时持有者的攻防加成 */
    waterBattle?: { atkPct?: number; dmgTakenPct?: number };
  };
  source: SystemSourceRef;
}

export const SKILLS_RPG_CONFIG = skillsRpgConfig as { version: number; skills: SkillRpgDef[] };
export const EQUIPMENT_CONFIG = equipmentConfig as { version: number; equipment: EquipmentDef[] };
export const TREASURES_CONFIG = treasuresConfig as { version: number; treasures: TreasureDef[] };
export const TREASURE_DROP_RULES_CONFIG = treasureDropRulesConfig as TreasureDropRules;
export const DIVINE_ARTS_CONFIG = divineArtsConfig as { version: number; divineArts: DivineArtDef[] };

// ---------------------------------------------------------------------------
// v0.3.0 M3：81 难敌方与 Boss 配置（每条带 source；candidate 机制仅展示）
// ---------------------------------------------------------------------------

export interface EnemySkillDef {
  /** 技能 slug（表现矩阵签名音 sig-enemy-<id>；旧条目以技能名登记，后续波次补全） */
  id?: string;
  name: string;
  element?: 'fire' | 'water' | 'wind' | null;
  power: number;
  /** 可选伤害类型；缺省：有 element 视为法术，否则物理 */
  damageType?: 'physical' | 'magic';
  turns?: number;
  status?: string | null;
  magnitude?: number;
  /** 作用范围；缺省 single */
  scope?: 'single' | 'all';
  /** AI 抽取权重；缺省视为 1 */
  weight?: number;
  /** 冷却回合数（按敌方自己的行动回合计） */
  cooldownTurns?: number;
  /** 每场次数 */
  usesPerBattle?: number;
  /** 气血低于该比例（0–1）才可用 */
  hpBelowPct?: number;
  /** 气血高于该比例（0–1）才可用 */
  hpAbovePct?: number;
  /** 至少进入第几阶段才可用 */
  phaseMin?: number;
  description: string;
  source: SystemSourceRef;
}

/** Boss 阶段：气血阈值跨越时进入（每场每阈值一次），可解锁技能与调整攻防。 */
export interface EnemyPhaseDef {
  thresholdPct: number;
  name: string;
  text: string;
  atkPct?: number;
  dmgTakenPct?: number;
  unlockSkillIds?: string[];
  /** 伪装/假身/斗法阶段：可被火眼金睛或照妖镜识破，识破后该阶段不再提供攻防加成 */
  disguise?: boolean;
}

export interface EnemyLevelDef {
  foe: string;
  kind: 'demon' | 'boss' | 'celestial' | 'human' | 'beast' | 'dragon' | 'spirit';
  count: number;
  /** 本关实际出场的敌方阵容（首项为主敌 foe；同一关卡内角色名不可重复，长度须等于 count） */
  foes: string[];
  /** 主敌 Lv.1 基础属性；mag/mdef/spd 可选（P1 缺省派生 mag=atk、mdef=def、spd=90，P2 名册覆盖） */
  base: { hp: number; atk: number; def: number; mag?: number; mdef?: number; spd?: number };
  element: 'fire' | 'water' | 'wind' | null;
  weakness: string | null;
  mechanic: ({ name: string; description: string; breakBy: string } & { phases?: EnemyPhaseDef[] }) | null;
  /** 单位特性标签（如 undead：度亡真言特攻对象） */
  traits?: string[];
  skills: EnemySkillDef[];
  source: SystemSourceRef;
}

export const ENEMIES_CONFIG = enemiesConfig as { version: number; levels: Record<string, EnemyLevelDef> };

// ---------------------------------------------------------------------------
// 技能系统（issue #4）：变化形态定义（docs/31 §4）
// ---------------------------------------------------------------------------

export interface CombatFormDef {
  /** slug，如 wukong-sparrow */
  id: string;
  name: string;
  owner: 'sun-wukong' | 'zhu-bajie';
  /** 入形技能 id（qishier-bian / sanshiliu-bian） */
  viaSkill: string;
  /** 持续 N 个自己的行动（入形当回合不扣） */
  durationOwnTurns: number;
  statMods: { atkPct?: number; dmgTakenPct?: number; dodgeFirstHit?: boolean };
  basicAttack: { name: string; power: number; element?: 'fire' | 'water' | 'wind' };
  /** 1–2 个形态招式 */
  formSkills: { name: string; description: string; effect: SystemEffectSpec }[];
  limitations: {
    disabledSkillIds?: string[];
    disabledCategories?: SkillCategory[];
    /** 形态中禁用的主动神通（如三头六臂/法天象地等常身法相） */
    disabledDivineIds?: string[];
    allowDefend?: boolean;
  };
  source: SystemSourceRef;
  /** 表现矩阵条目 id（form-<id>） */
  presentation: { entryId: string };
}

export const COMBAT_FORMS_CONFIG = combatFormsConfig as { version: number; forms: CombatFormDef[] };
