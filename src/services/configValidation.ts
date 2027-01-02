import {
  ACHIEVEMENTS_CONFIG,
  ASSET_MAP_CONFIG,
  DIFFICULTY_ORDER,
  DIFFICULTY_RULES,
  MAP_GROUPS,
  PROGRESSION_RULES,
  SKILLS_CONFIG,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import levelCharactersConfig from '../../config/level_characters.json';
import combatRulesConfig from '../../config/combat_rules.json';
import partyConfig from '../../config/party.json';
import type { CombatRules, PartyCharacterDef } from '../config/gameConfig';
import audioManifestConfig from '../../config/audio_manifest.json';
import type { CombatSfxEntry, CombatSfxRole } from './audio';
import skillsRpgConfig from '../../config/skills_rpg.json';
import equipmentConfig from '../../config/equipment.json';
import treasuresConfig from '../../config/treasures.json';
import divineArtsConfig from '../../config/divine_arts.json';
import enemiesConfig from '../../config/enemies.json';
import animsConfig from '../../config/anims.json';
import combatPresentationConfig from '../../config/combat_presentation.json';
import enemyPresentationConfig from '../../config/enemy_presentation.json';
import {
  validateAnimConfig,
  validateCombatPresentation,
  validateEnemyPresentation,
} from '../domain/rpg/animator';
import type {
  AchievementDef,
  AssetMapConfig,
  CombatFormDef,
  DivineArtDef,
  EnemyLevelDef,
  EquipmentDef,
  ProgressionRules,
  SkillDef,
  SkillRpgDef,
  SystemEffectSpec,
  TreasureDef,
} from '../config/gameConfig';
import { PARTY_CONFIG } from '../config/gameConfig';
import combatFormsConfig from '../../config/combat_forms.json';

/**
 * 新配置在启动时校验：结构、id 唯一、数值范围、引用完整性。
 * 任何异常都抛错进入 Boot 的可重试错误页，绝不带着未知技能/成就在对局中计算。
 * 校验函数接受注入参数，便于单测覆盖坏配置路径。
 */

const SLUG = /^[a-z0-9-]+$/;
const SKILL_UNLOCK_TYPES = ['initial', 'playerLevel', 'honor', 'codex', 'hellClear', 'anyPerfect'] as const;
const ACHIEVEMENT_CONDITIONS = [
  'litCountMin',
  'levelLit',
  'perfectCountMin',
  'hellClearMin',
  'noHintClearMin',
  'rawPerfectHellCount',
] as const;
const EFFECT_KINDS = ['damage', 'heal', 'buff', 'debuff', 'control', 'guard', 'counter', 'revive', 'purify', 'reveal'] as const;
const EFFECT_SCOPES = ['self', 'target', 'all-enemies', 'party', 'lowest'] as const;
const STATUS_KINDS = ['stun', 'shield', 'attackUp', 'defenseUp', 'burn', 'dodge', 'sealed', 'attackDown', 'counter', 'guard'] as const;
const PARTY_HOLDER_IDS = new Set<string>(['party', ...PARTY_CONFIG.characters.map((c) => c.id)]);
// 技能系统（issue #4 / docs/22 §2-§4）新增枚举与迁移守卫。
const SOURCE_ORIGINS = ['原典明载', '原典行为', '游戏化补全', '游戏原创', '改编'] as const;
const QUOTE_REQUIRED_ORIGINS = new Set<string>(['原典明载', '原典行为']);
const SKILL_CATEGORIES = ['招式', '变化', '口诵', '分身', '装备护持'] as const;
const SKILL_TARGETS = ['single-enemy', 'all-enemies', 'random-enemy', 'self', 'single-ally', 'all-allies', 'lowest-ally', 'none'] as const;
/** 已删除/合并的旧 id：任何体系配置中再出现即视为迁移遗漏。 */
const RETIRED_SYSTEM_IDS = ['fenshen-tuxi', 'bihuo-bishui'] as const;

function fail(message: string): never {
  throw new Error(`[配置] ${message}`);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export function validateProgressionRules(rules: ProgressionRules): void {
  if (!rules || typeof rules !== 'object') fail('progression_rules 缺失');
  if (!isPositiveInt(rules.maxLevel)) fail('progression_rules.maxLevel 必须为正整数');
  const { tier1, tier2, slots, freeHintBonusLevels } = rules;
  if (!tier1 || !tier2 || !Array.isArray(slots) || !Array.isArray(freeHintBonusLevels)) {
    fail('progression_rules 字段缺失');
  }
  if (!isPositiveInt(tier1.from) || !isPositiveInt(tier1.to) || tier1.from !== 1 || tier1.to < tier1.from) {
    fail('progression_rules.tier1 区间非法');
  }
  if (!isPositiveInt(tier2.anchorLevel) || !isPositiveInt(tier2.anchorExp) || !isPositiveInt(tier2.linear)) {
    fail('progression_rules.tier2 字段非法');
  }
  if (typeof tier2.quadratic !== 'number' || !Number.isInteger(tier2.quadratic) || tier2.quadratic < 0) {
    fail('progression_rules.tier2.quadratic 必须为非负整数');
  }
  if (!isPositiveInt(tier2.steps)) fail('progression_rules.tier2.steps 必须为正整数');
  if (tier2.anchorLevel !== tier1.to) fail('tier2.anchorLevel 必须等于 tier1.to');
  if (tier2.steps !== rules.maxLevel - tier2.anchorLevel) fail('tier2.steps 必须等于 maxLevel - anchorLevel');
  if (tier2.anchorExp !== tier1.perLevel * (tier1.to - 1)) fail('tier2.anchorExp 与 tier1 曲线不衔接');

  let cursor = tier1.from;
  for (const range of slots) {
    if (!range || !isPositiveInt(range.fromLevel) || !isPositiveInt(range.toLevel) || !isPositiveInt(range.count)) {
      fail('progression_rules.slots 区间非法');
    }
    if (range.fromLevel !== cursor || range.toLevel < range.fromLevel) fail('progression_rules.slots 区间不连续');
    cursor = range.toLevel + 1;
  }
  if (cursor !== rules.maxLevel + 1) fail('progression_rules.slots 未覆盖到 maxLevel');
  let previous = 0;
  for (const threshold of freeHintBonusLevels) {
    if (!isPositiveInt(threshold) || threshold <= previous || threshold > rules.maxLevel) {
      fail('progression_rules.freeHintBonusLevels 必须为递增且不超过 maxLevel 的正整数');
    }
    previous = threshold;
  }
}

export function validateSkills(skills: SkillDef[]): void {
  if (!Array.isArray(skills) || skills.length === 0) fail('skills 列表为空');
  const ids = new Set<string>();
  for (const skill of skills) {
    if (!skill || typeof skill.id !== 'string' || !SLUG.test(skill.id)) fail(`技能 id 非法：${String(skill?.id)}`);
    if (ids.has(skill.id)) fail(`技能 id 重复：${skill.id}`);
    ids.add(skill.id);
    if (typeof skill.name !== 'string' || !skill.name.trim()) fail(`技能 ${skill.id} 缺少名称`);
    if (typeof skill.glyph !== 'string' || !skill.glyph.trim()) fail(`技能 ${skill.id} 缺少印记字符`);
    if (typeof skill.effect !== 'string' || !skill.effect.trim()) fail(`技能 ${skill.id} 缺少效果说明`);
    if (!isPositiveInt(skill.maxLevel)) fail(`技能 ${skill.id} maxLevel 非法`);
    if (!skill.unlock || !SKILL_UNLOCK_TYPES.includes(skill.unlock.type as (typeof SKILL_UNLOCK_TYPES)[number])) {
      fail(`技能 ${skill.id} 解锁类型非法`);
    }
    if (skill.unlock.type !== 'initial' && !isPositiveInt(skill.unlock.value)) {
      fail(`技能 ${skill.id} 解锁条件缺少正整数 value`);
    }
    const validateCost = (cost: unknown, where: string): void => {
      if (cost === null || cost === undefined) return;
      if (typeof cost !== 'object') fail(`技能 ${skill.id} ${where} 费用必须是对象`);
      const entries = cost as Record<string, unknown>;
      for (const key of Object.keys(entries)) {
        if (!isNonNegativeInt(entries[key])) fail(`技能 ${skill.id} ${where} 费用「${key}」非法`);
      }
    };
    validateCost(skill.unlockCost, '解锁费用');
    if (!Array.isArray(skill.upgrades)) fail(`技能 ${skill.id} upgrades 缺失`);
    let expectedLevel = 2;
    for (const upgrade of skill.upgrades) {
      if (!upgrade || upgrade.toLevel !== expectedLevel) fail(`技能 ${skill.id} 升级档位不连续（期望 Lv.${expectedLevel}）`);
      if (!isPositiveInt(upgrade.requireLevel)) fail(`技能 ${skill.id} Lv.${expectedLevel} 升级要求等级非法`);
      validateCost(upgrade.cost, `Lv.${expectedLevel} 升级费用`);
      expectedLevel += 1;
    }
    if (expectedLevel !== skill.maxLevel + 1) fail(`技能 ${skill.id} 升级档位与 maxLevel 不一致`);
  }
}

export function validateAchievements(defs: AchievementDef[], titles: { name: string; minHonor: number }[]): void {
  if (!Array.isArray(defs) || defs.length === 0) fail('achievements 列表为空');
  const ids = new Set<string>();
  let totalHonor = 0;
  for (const achievement of defs) {
    if (!achievement || typeof achievement.id !== 'string' || !SLUG.test(achievement.id)) {
      fail(`成就 id 非法：${String(achievement?.id)}`);
    }
    if (ids.has(achievement.id)) fail(`成就 id 重复：${achievement.id}`);
    ids.add(achievement.id);
    if (typeof achievement.name !== 'string' || !achievement.name.trim()) fail(`成就 ${achievement.id} 缺少名称`);
    if (!isNonNegativeInt(achievement.honor)) fail(`成就 ${achievement.id} 荣誉分非法`);
    totalHonor += achievement.honor;
    const condition = achievement.condition;
    if (!condition || !ACHIEVEMENT_CONDITIONS.includes(condition.type as (typeof ACHIEVEMENT_CONDITIONS)[number])) {
      fail(`成就 ${achievement.id} 条件类型非法`);
    }
    if (!isPositiveInt(condition.value)) fail(`成就 ${achievement.id} 条件值非法`);
    if (condition.value > TOTAL_LEVELS && (condition.type === 'levelLit' || condition.type === 'litCountMin' || condition.type === 'perfectCountMin' || condition.type === 'rawPerfectHellCount')) {
      fail(`成就 ${achievement.id} 条件值超过 81`);
    }
  }
  if (totalHonor !== 340) fail(`成就总荣誉应为 340（docs/08 §6.5），实际 ${totalHonor}`);
  if (!Array.isArray(titles) || titles.length === 0) fail('titles 列表为空');
  let previous = -1;
  for (const title of titles) {
    if (!title || typeof title.name !== 'string' || !title.name.trim()) fail('称号名称非法');
    if (!isNonNegativeInt(title.minHonor) || title.minHonor <= previous) fail('称号阈值必须递增');
    previous = title.minHonor;
  }
  if (titles[0]!.minHonor !== 0) fail('最低称号阈值必须为 0');
}

function validateStringMap(value: unknown, where: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`asset_map.${where} 必须是对象`);
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key !== 'string' || !key.trim()) fail(`asset_map.${where} 键非法`);
    if (typeof entry !== 'string' || !entry.trim()) fail(`asset_map.${where}.${key} 路径非法`);
    if (entry.startsWith('/') || entry.startsWith('\\') || entry.includes('..')) {
      fail(`asset_map.${where}.${key} 必须为相对路径`);
    }
  }
}

function validateAliases(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('asset_map.characterAliases 必须是对象');
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key !== 'string' || !key.trim()) fail('asset_map.characterAliases 键非法');
    const targets = Array.isArray(entry) ? entry : [entry];
    for (const target of targets) {
      if (typeof target !== 'string' || !target.trim()) {
        fail(`asset_map.characterAliases.${key} 必须为字符串或字符串数组`);
      }
    }
  }
}

export function validateAssetMap(config: AssetMapConfig): void {
  if (!config || typeof config !== 'object') fail('asset_map 缺失');
  if (!isPositiveInt(config.version)) fail('asset_map.version 非法');
  validateAliases(config.characterAliases);
  validateStringMap(config.characters, 'characters');
  validateStringMap(config.scenes, 'scenes');
  validateStringMap(config.icons, 'icons');
  validateStringMap(config.banners, 'banners');
  if (config.fx !== undefined) validateStringMap(config.fx, 'fx');
  if (config.menuBackground !== null && (typeof config.menuBackground !== 'string' || !config.menuBackground.trim())) {
    fail('asset_map.menuBackground 必须为 null 或相对路径');
  }
}

/** 逐关人物出场表：81 关全覆盖、cast 非空、foe 为 null 或非空字符串。 */
export function validateLevelCharacters(config: unknown): void {
  if (!config || typeof config !== 'object') fail('level_characters 缺失');
  const raw = config as { version?: unknown; levels?: unknown };
  if (!isPositiveInt(raw.version)) fail('level_characters.version 非法');
  if (!raw.levels || typeof raw.levels !== 'object' || Array.isArray(raw.levels)) {
    fail('level_characters.levels 必须是对象');
  }
  const levels = raw.levels as Record<string, unknown>;
  const keys = Object.keys(levels).map(Number).sort((a, b) => a - b);
  if (keys.length !== TOTAL_LEVELS) fail(`level_characters 必须覆盖 1–${TOTAL_LEVELS} 难`);
  for (let index = 0; index < keys.length; index += 1) {
    if (keys[index] !== index + 1) fail('level_characters.levels 的键必须是 1–81 连续难号');
  }
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    const entry = levels[String(nan)];
    if (!entry || typeof entry !== 'object') fail(`level_characters.levels.${nan} 非法`);
    const { cast, foe } = entry as { cast?: unknown; foe?: unknown };
    if (!Array.isArray(cast) || cast.length === 0) fail(`level_characters.levels.${nan}.cast 必须为非空数组`);
    for (const name of cast) {
      if (typeof name !== 'string' || !name.trim()) fail(`level_characters.levels.${nan}.cast 含非法名称`);
    }
    if (foe !== null && foe !== undefined && (typeof foe !== 'string' || !foe.trim())) {
      fail(`level_characters.levels.${nan}.foe 必须为 null 或非空字符串`);
    }
  }
}

/** 战斗规则：数值范围与结构合法。 */
export function validateCombatRules(config: CombatRules): void {
  if (!config || typeof config !== 'object') fail('combat_rules 缺失');
  if (!isPositiveInt(config.maxQi)) fail('combat_rules.maxQi 非法');
  if (!isPositiveInt(config.qiGainCorrect)) fail('combat_rules.qiGainCorrect 非法');
  if (!isNonNegativeInt(config.qiGainComboBonus)) fail('combat_rules.qiGainComboBonus 非法');
  if (!Array.isArray(config.comboMultipliers) || config.comboMultipliers.length < 4) {
    fail('combat_rules.comboMultipliers 至少 4 档');
  }
  let previous = 0;
  for (const tier of config.comboMultipliers) {
    if (typeof tier !== 'number' || tier <= previous) fail('combat_rules.comboMultipliers 必须递增');
    previous = tier;
  }
  for (const key of ['skillFailQiFactor', 'defenseReduction', 'defendDamageReduction'] as const) {
    const value = config[key];
    if (typeof value !== 'number' || value < 0 || value > 1) fail(`combat_rules.${key} 必须在 0–1`);
  }
  if (!isPositiveInt(config.perfectBlockCombo)) fail('combat_rules.perfectBlockCombo 非法');
  if (typeof config.counterAttackFactor !== 'number' || config.counterAttackFactor <= 0) {
    fail('combat_rules.counterAttackFactor 非法');
  }
  for (const key of ['enemyDamagePct', 'counterPct'] as const) {
    const value = config[key];
    if (typeof value !== 'number' || value <= 0 || value > 1) fail(`combat_rules.${key} 必须在 0–1`);
  }
  for (const difficulty of ['基础', '困难', '地狱'] as const) {
    const mult = config.difficultyMultipliers[difficulty];
    if (typeof mult !== 'number' || mult <= 0) fail(`combat_rules.difficultyMultipliers.${difficulty} 非法`);
  }
  const weights = config.eval;
  const sum = weights.hpWeight + weights.accuracyWeight + weights.comboWeight + weights.roundWeight;
  if (!weights || Math.abs(sum - 1) > 0.001) fail('combat_rules.eval 权重之和应为 1');
  if (!isPositiveInt(weights.maxBonusRounds)) fail('combat_rules.eval.maxBonusRounds 非法');
  for (const key of ['base', 'bossBonus', 'firstClearBonus'] as const) {
    if (!isNonNegativeInt(config.expReward[key])) fail(`combat_rules.expReward.${key} 非法`);
  }
  for (const key of ['lingshiPerStar', 'jingwenPerPerfect'] as const) {
    if (!isNonNegativeInt(config.loot[key])) fail(`combat_rules.loot.${key} 非法`);
  }
}

/** 队伍配置：id 唯一、入队难号合法、核心位存在、每条带出处（chapter 必填）。 */
export function validateParty(config: { version: number; maxLevel: number; characters: PartyCharacterDef[] }): void {
  if (!config || !Array.isArray(config.characters) || config.characters.length === 0) fail('party 配置缺失');
  if (!isPositiveInt(config.version)) fail('party.version 非法');
  const ids = new Set<string>();
  let hasCore = false;
  for (const character of config.characters) {
    if (!character || typeof character.id !== 'string' || !character.id.trim()) fail('party 角色 id 非法');
    if (ids.has(character.id)) fail(`party 角色 id 重复：${character.id}`);
    ids.add(character.id);
    if (!isPositiveInt(character.joinNan) || character.joinNan > 81) fail(`party.${character.id}.joinNan 非法`);
    if (character.role === 'core') hasCore = true;
    if (!character.source || typeof character.source.chapter !== 'string' || !character.source.chapter.trim()) {
      fail(`party.${character.id} 缺少原著出处 source.chapter`);
    }
    for (const key of ['hp', 'atk', 'def', 'hit'] as const) {
      if (typeof character.base[key] !== 'number' || character.base[key] <= 0) fail(`party.${character.id}.base.${key} 非法`);
    }
    for (const key of ['hp', 'atk', 'def', 'hit'] as const) {
      if (typeof character.growth[key] !== 'number' || character.growth[key] < 0) fail(`party.${character.id}.growth.${key} 非法`);
    }
  }
  if (!hasCore) fail('party 必须包含 core 角色（唐僧）');
}

/** combatSfx.role 允许集合；与 audio.ts 的 CombatSfxRole 绑定，任一侧增删角色都会在编译期暴露。 */
const COMBAT_SFX_ROLE_LIST: readonly CombatSfxRole[] = [
  'attack',
  'signature',
  'cast',
  'hit',
  'hurt',
  'block',
  'perfect-block',
  'dodge',
  'shield',
  'heal',
  'revive',
  'dot',
  'status',
  'buff',
  'debuff',
  'guard',
  'defend',
  'counter',
  'miss',
  'death',
  'captured',
  'boss',
  'whoosh',
];
const COMBAT_SFX_ROLES: ReadonlySet<string> = new Set(COMBAT_SFX_ROLE_LIST);

/**
 * 音频清单：结构合法、id 唯一、帧区间有效、路径相对；
 * combatSfx（issue #1 战斗音效）每条必须有 name/role/wav：wav 非空、不含 ".."、以 .wav 结尾，
 * role 必须在允许集合内；combatLicense 必须存在且如实标注（原创/来源/无外部采样）。
 * 既有 bgm / sprite / sfx 校验保持不变。
 */
export function validateAudioManifest(config: unknown): void {
  if (!config || typeof config !== 'object') fail('audio_manifest 缺失');
  const raw = config as {
    version?: unknown;
    bgm?: unknown;
    sprite?: unknown;
    sfx?: unknown;
    combatSfx?: unknown;
    combatLicense?: unknown;
  };
  if (!isPositiveInt(raw.version)) fail('audio_manifest.version 非法');
  if (!raw.bgm || typeof raw.bgm !== 'object') fail('audio_manifest.bgm 缺失');
  const bgmIds = new Set<string>();
  for (const [id, entry] of Object.entries(raw.bgm as Record<string, unknown>)) {
    const e = entry as { ogg?: unknown; mp3?: unknown } | null;
    if (!e || typeof e.ogg !== 'string' || !e.ogg.trim() || e.ogg.includes('..')) {
      fail(`audio_manifest.bgm.${id} 路径非法`);
    }
    if (typeof e.mp3 !== 'string' || e.mp3.includes('..')) fail(`audio_manifest.bgm.${id}.mp3 非法`);
    bgmIds.add(id);
  }
  if (raw.sprite && typeof raw.sprite === 'object') {
    const sprite = raw.sprite as { frames?: unknown };
    if (sprite.frames && typeof sprite.frames === 'object') {
      for (const [id, frame] of Object.entries(sprite.frames as Record<string, unknown>)) {
        const f = frame as { start?: unknown; end?: unknown } | null;
        if (!f || !isNonNegativeInt(f.start) || !isPositiveInt(f.end) || (f.end as number) <= (f.start as number)) {
          fail(`audio_manifest.sprite.frames.${id} 区间非法`);
        }
      }
    }
  }
  if (raw.sfx && typeof raw.sfx === 'object') {
    for (const [id, entry] of Object.entries(raw.sfx as Record<string, unknown>)) {
      const e = entry as { ogg?: unknown } | null;
      if (!e || typeof e.ogg !== 'string' || !e.ogg.trim() || e.ogg.includes('..')) {
        fail(`audio_manifest.sfx.${id} 路径非法`);
      }
    }
  }
  // 战斗音效（issue #1）：99 条程序化原创 wav；独立文件，路径相对、不可越界。
  if (!raw.combatSfx || typeof raw.combatSfx !== 'object' || Array.isArray(raw.combatSfx)) {
    fail('audio_manifest.combatSfx 缺失');
  }
  const combatSfx = raw.combatSfx as Record<string, unknown>;
  if (Object.keys(combatSfx).length === 0) fail('audio_manifest.combatSfx 为空');
  for (const [id, entry] of Object.entries(combatSfx)) {
    const e = entry as Partial<CombatSfxEntry> | null;
    if (!e || typeof e !== 'object' || Array.isArray(e)) fail(`audio_manifest.combatSfx.${id} 非法`);
    if (typeof e.name !== 'string' || !e.name.trim()) fail(`audio_manifest.combatSfx.${id}.name 非法`);
    if (typeof e.role !== 'string' || !COMBAT_SFX_ROLES.has(e.role)) {
      fail(`audio_manifest.combatSfx.${id}.role 非法：${String(e.role)}`);
    }
    if (typeof e.wav !== 'string' || !e.wav.trim() || e.wav.includes('..') || !e.wav.endsWith('.wav')) {
      fail(`audio_manifest.combatSfx.${id}.wav 非法`);
    }
    for (const field of ['ogg', 'mp3'] as const) {
      const value = e[field];
      if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.includes('..'))) {
        fail(`audio_manifest.combatSfx.${id}.${field} 非法`);
      }
    }
    if (e.license !== undefined && (typeof e.license !== 'string' || !e.license.trim())) {
      fail(`audio_manifest.combatSfx.${id}.license 非法`);
    }
  }
  const combatLicense = raw.combatLicense as Partial<Record<'status' | 'source' | 'note', unknown>> | null;
  if (!combatLicense || typeof combatLicense !== 'object' || Array.isArray(combatLicense)) {
    fail('audio_manifest.combatLicense 缺失');
  }
  for (const field of ['status', 'source', 'note'] as const) {
    const value = combatLicense[field];
    if (typeof value !== 'string' || !value.trim()) fail(`audio_manifest.combatLicense.${field} 非法`);
  }
  void bgmIds;
}

// ---------------------------------------------------------------------------
// 四大体系（v0.3.0）：每条强制 source.chapter；audit=candidate 审核前不生效
// ---------------------------------------------------------------------------

interface SystemSourceCarrier {
  id: string;
  name?: string;
  source?: { chapter?: unknown; quote?: unknown; audit?: unknown; origin?: unknown };
}

function validateSystemEntry(entry: SystemSourceCarrier, where: string, options: { requireOrigin?: boolean } = {}): void {
  if (!entry || typeof entry.id !== 'string' || !SLUG.test(entry.id)) fail(`${where} id 非法：${String(entry?.id)}`);
  if (RETIRED_SYSTEM_IDS.includes(entry.id as (typeof RETIRED_SYSTEM_IDS)[number])) {
    fail(`${where}.${entry.id} 为已删除/合并的旧 id（见 docs/22 §11 迁移表），不得再出现`);
  }
  if (!entry.source || typeof entry.source.chapter !== 'string' || !entry.source.chapter.trim()) {
    fail(`${where}.${entry.id} 缺少原著出处 source.chapter（无原文依据不进游戏）`);
  }
  if (typeof entry.source.quote !== 'string') fail(`${where}.${entry.id} source.quote 必须为字符串（可为空）`);
  if (entry.source.audit !== 'candidate' && entry.source.audit !== 'approved') {
    fail(`${where}.${entry.id} source.audit 必须为 candidate 或 approved`);
  }
  const origin = entry.source.origin;
  if (origin === undefined) {
    if (options.requireOrigin) fail(`${where}.${entry.id} 缺少 source.origin（考据分级必填）`);
  } else {
    if (!SOURCE_ORIGINS.includes(origin as (typeof SOURCE_ORIGINS)[number])) {
      fail(`${where}.${entry.id} source.origin 非法：${String(origin)}`);
    }
    if (QUOTE_REQUIRED_ORIGINS.has(origin as string) && !(entry.source.quote as string).trim()) {
      fail(`${where}.${entry.id} origin 为「${String(origin)}」时 source.quote 必须非空`);
    }
  }
}

function validateHolder(holder: unknown, where: string): void {
  if (typeof holder !== 'string' || !PARTY_HOLDER_IDS.has(holder)) {
    fail(`${where} holder 必须是队伍角色 id 或 party`);
  }
}

export function validateSystemEffect(effect: SystemEffectSpec, where: string): void {
  if (!effect || !EFFECT_KINDS.includes(effect.kind as (typeof EFFECT_KINDS)[number])) {
    fail(`${where}.effect.kind 非法`);
  }
  if (effect.power !== undefined && (typeof effect.power !== 'number' || effect.power <= 0)) {
    fail(`${where}.effect.power 必须为正数`);
  }
  if (effect.hits !== undefined && (!isPositiveInt(effect.hits) || effect.hits > 6)) {
    fail(`${where}.effect.hits 必须为 1–6`);
  }
  if (effect.ignoreDefPct !== undefined && (typeof effect.ignoreDefPct !== 'number' || effect.ignoreDefPct < 0 || effect.ignoreDefPct > 1)) {
    fail(`${where}.effect.ignoreDefPct 必须在 0–1`);
  }
  if (effect.status !== undefined && !STATUS_KINDS.includes(effect.status as (typeof STATUS_KINDS)[number])) {
    fail(`${where}.effect.status 非法：${String(effect.status)}`);
  }
  if (effect.magnitude !== undefined && (typeof effect.magnitude !== 'number' || effect.magnitude < 0)) {
    fail(`${where}.effect.magnitude 非法`);
  }
  if (effect.turns !== undefined && !isPositiveInt(effect.turns)) fail(`${where}.effect.turns 非法`);
  if (effect.scope !== undefined && !EFFECT_SCOPES.includes(effect.scope as (typeof EFFECT_SCOPES)[number])) {
    fail(`${where}.effect.scope 非法`);
  }
  if (effect.element !== undefined && !['fire', 'water', 'wind'].includes(effect.element)) {
    fail(`${where}.effect.element 非法`);
  }
  if (effect.healPct !== undefined && (typeof effect.healPct !== 'number' || effect.healPct <= 0 || effect.healPct > 1)) {
    fail(`${where}.effect.healPct 必须在 0–1`);
  }
  if (effect.targetHolder !== undefined && !PARTY_HOLDER_IDS.has(effect.targetHolder)) {
    fail(`${where}.effect.targetHolder 非法`);
  }
}

export function validateSkillsRpg(
  config: { version: number; skills: SkillRpgDef[] },
  forms?: { version: number; forms: CombatFormDef[] },
): void {
  if (!config || !Array.isArray(config.skills) || config.skills.length === 0) fail('skills_rpg 配置缺失');
  if (!isPositiveInt(config.version)) fail('skills_rpg.version 非法');
  const ids = new Set<string>();
  const formIds = new Set((forms?.forms ?? []).map((form) => form.id));
  for (const skill of config.skills) {
    validateSystemEntry(skill, 'skills_rpg.skills', { requireOrigin: true });
    if (ids.has(skill.id)) fail(`skills_rpg.skills id 重复：${skill.id}`);
    ids.add(skill.id);
    if (typeof skill.name !== 'string' || !skill.name.trim()) fail(`skills_rpg.${skill.id} 缺少名称`);
    validateHolder(skill.holder, `skills_rpg.${skill.id}`);
    if (!isPositiveInt(skill.cost) || skill.cost > 100) fail(`skills_rpg.${skill.id}.cost 必须为 1–100`);
    if (typeof skill.description !== 'string' || !skill.description.trim()) fail(`skills_rpg.${skill.id} 缺少描述`);
    validateSystemEffect(skill.effect, `skills_rpg.${skill.id}`);
    if (skill.effects !== undefined) {
      if (!Array.isArray(skill.effects) || skill.effects.length === 0) fail(`skills_rpg.${skill.id}.effects 应为非空数组`);
      for (const [index, effect] of (skill.effects ?? []).entries()) {
        validateSystemEffect(effect, `skills_rpg.${skill.id}.effects[${index}]`);
      }
    }
    if (skill.category !== undefined && !SKILL_CATEGORIES.includes(skill.category)) {
      fail(`skills_rpg.${skill.id}.category 非法：${String(skill.category)}`);
    }
    if (skill.target !== undefined && !SKILL_TARGETS.includes(skill.target)) {
      fail(`skills_rpg.${skill.id}.target 非法：${String(skill.target)}`);
    }
    if (skill.cooldownTurns !== undefined && !isPositiveInt(skill.cooldownTurns)) {
      fail(`skills_rpg.${skill.id}.cooldownTurns 必须为正整数`);
    }
    if (skill.usesPerBattle !== undefined && !isPositiveInt(skill.usesPerBattle)) {
      fail(`skills_rpg.${skill.id}.usesPerBattle 必须为正整数`);
    }
    if (skill.formChoices !== undefined) {
      if (skill.category !== '变化') fail(`skills_rpg.${skill.id} formChoices 仅限「变化」类技能`);
      if (!Array.isArray(skill.formChoices) || skill.formChoices.length === 0) {
        fail(`skills_rpg.${skill.id}.formChoices 应为非空数组`);
      }
      for (const formId of skill.formChoices ?? []) {
        if (typeof formId !== 'string' || !SLUG.test(formId)) fail(`skills_rpg.${skill.id}.formChoices 含非法形态 id`);
        if (forms && !formIds.has(formId)) fail(`skills_rpg.${skill.id}.formChoices 引用了不存在的形态：${formId}`);
        const form = forms?.forms.find((candidate) => candidate.id === formId);
        if (form && form.owner !== skill.holder) {
          fail(`skills_rpg.${skill.id}.formChoices 形态 ${formId} 归属 ${form.owner}，与持有者 ${skill.holder} 不符`);
        }
      }
    }
    if (skill.clones !== undefined) {
      if (skill.category !== '分身') fail(`skills_rpg.${skill.id} clones 仅限「分身」类技能`);
      const clones = skill.clones;
      if (!isPositiveInt(clones.count)) fail(`skills_rpg.${skill.id}.clones.count 必须为正整数`);
      if (!isPositiveInt(clones.maxCount) || clones.maxCount < clones.count) {
        fail(`skills_rpg.${skill.id}.clones.maxCount 必须为不小于 count 的正整数`);
      }
      if (typeof clones.power !== 'number' || clones.power <= 0 || clones.power > 1) {
        fail(`skills_rpg.${skill.id}.clones.power 必须在 (0, 1]`);
      }
      if (!isPositiveInt(clones.durationOwnTurns)) fail(`skills_rpg.${skill.id}.clones.durationOwnTurns 必须为正整数`);
    }
  }
}

export function validateEquipment(config: { version: number; equipment: EquipmentDef[] }): void {
  if (!config || !Array.isArray(config.equipment) || config.equipment.length === 0) fail('equipment 配置缺失');
  if (!isPositiveInt(config.version)) fail('equipment.version 非法');
  const ids = new Set<string>();
  for (const item of config.equipment) {
    validateSystemEntry(item, 'equipment.equipment');
    if (ids.has(item.id)) fail(`equipment.equipment id 重复：${item.id}`);
    ids.add(item.id);
    if (!['weapon', 'armor', 'trinket', 'item'].includes(item.type)) fail(`equipment.${item.id}.type 非法`);
    validateHolder(item.holder, `equipment.${item.id}`);
    if (item.type === 'item') {
      if (!isPositiveInt(item.usesPerBattle ?? 0)) fail(`equipment.${item.id}.usesPerBattle 非法`);
      if (!item.active && !item.passive) fail(`equipment.${item.id}（item）缺少 active 或 passive 效果`);
    }
    const passive = item.passive;
    if (passive) {
      for (const key of ['ignoreDefPct', 'comboDamagePct', 'dmgVsDemonPct', 'qiRegenPct'] as const) {
        const value = passive[key];
        if (value !== undefined && (typeof value !== 'number' || value < 0 || value > 1)) {
          fail(`equipment.${item.id}.passive.${key} 必须在 0–1`);
        }
      }
      if (passive.deathSaveHealPct !== undefined && (typeof passive.deathSaveHealPct !== 'number' || passive.deathSaveHealPct <= 0 || passive.deathSaveHealPct > 1)) {
        fail(`equipment.${item.id}.passive.deathSaveHealPct 必须在 0–1`);
      }
    }
    if (item.active) validateSystemEffect(item.active, `equipment.${item.id}`);
  }
}

export function validateTreasures(config: { version: number; treasures: TreasureDef[] }): void {
  if (!config || !Array.isArray(config.treasures) || config.treasures.length === 0) fail('treasures 配置缺失');
  if (!isPositiveInt(config.version)) fail('treasures.version 非法');
  const ids = new Set<string>();
  for (const treasure of config.treasures) {
    validateSystemEntry(treasure, 'treasures.treasures');
    if (ids.has(treasure.id)) fail(`treasures.treasures id 重复：${treasure.id}`);
    ids.add(treasure.id);
    validateHolder(treasure.holder, `treasures.${treasure.id}`);
    if (!isPositiveInt(treasure.usesPerBattle)) fail(`treasures.${treasure.id}.usesPerBattle 非法`);
    if (!isPositiveInt(treasure.sourceNan) || treasure.sourceNan > 81) fail(`treasures.${treasure.id}.sourceNan 必须为 1–81`);
    if (typeof treasure.description !== 'string' || !treasure.description.trim()) fail(`treasures.${treasure.id} 缺少描述`);
    validateSystemEffect(treasure.effect, `treasures.${treasure.id}`);
  }
}

export function validateDivineArts(config: { version: number; divineArts: DivineArtDef[] }): void {
  if (!config || !Array.isArray(config.divineArts) || config.divineArts.length === 0) fail('divine_arts 配置缺失');
  if (!isPositiveInt(config.version)) fail('divine_arts.version 非法');
  const ids = new Set<string>();
  for (const art of config.divineArts) {
    validateSystemEntry(art, 'divine_arts.divineArts', { requireOrigin: true });
    if (ids.has(art.id)) fail(`divine_arts.divineArts id 重复：${art.id}`);
    ids.add(art.id);
    validateHolder(art.holder, `divine_arts.${art.id}`);
    if (art.mode !== 'active' && art.mode !== 'passive') fail(`divine_arts.${art.id}.mode 非法`);
    if (typeof art.description !== 'string' || !art.description.trim()) fail(`divine_arts.${art.id} 缺少描述`);
    if (art.mode === 'active') {
      if (!isPositiveInt(art.cost ?? 0) || (art.cost as number) > 100) fail(`divine_arts.${art.id}.cost 必须为 1–100`);
      if (!isPositiveInt(art.usesPerBattle ?? 0)) fail(`divine_arts.${art.id}.usesPerBattle 非法`);
      if (art.effect) validateSystemEffect(art.effect, `divine_arts.${art.id}`);
      for (const [index, extra] of (art.extraEffects ?? []).entries()) {
        validateSystemEffect(extra, `divine_arts.${art.id}.extraEffects[${index}]`);
      }
    }
    if (art.passive) {
      const passive = art.passive;
      if (passive.seeThrough !== undefined && !isPositiveInt(passive.seeThrough)) fail(`divine_arts.${art.id}.passive.seeThrough 非法`);
      for (const [element, reduce] of Object.entries(passive.elementReduce ?? {})) {
        if (!['fire', 'water', 'wind'].includes(element) || typeof reduce !== 'number' || reduce < 0 || reduce > 1) {
          fail(`divine_arts.${art.id}.passive.elementReduce.${element} 非法`);
        }
      }
      if (passive.physicalReduce !== undefined && (typeof passive.physicalReduce !== 'number' || passive.physicalReduce < 0 || passive.physicalReduce > 1)) {
        fail(`divine_arts.${art.id}.passive.physicalReduce 必须在 0–1`);
      }
      if (passive.waterBattle !== undefined) {
        const wb = passive.waterBattle;
        for (const key of ['atkPct', 'dmgTakenPct'] as const) {
          const value = wb[key];
          if (value !== undefined && (typeof value !== 'number' || value < 0 || value > 1)) {
            fail(`divine_arts.${art.id}.passive.waterBattle.${key} 必须在 0–1`);
          }
        }
        if (wb.atkPct === undefined && wb.dmgTakenPct === undefined) {
          fail(`divine_arts.${art.id}.passive.waterBattle 至少需要一项加成`);
        }
      }
    }
  }
}

/** 变化形态（docs/22 §4）：id 唯一、owner/viaSkill 与技能 formChoices 双向引用、数值范围与形态招式合法。 */
export function validateCombatForms(
  config: { version: number; forms: CombatFormDef[] },
  skills: { version: number; skills: SkillRpgDef[] },
): void {
  if (!config || !Array.isArray(config.forms) || config.forms.length === 0) fail('combat_forms 配置缺失');
  if (!isPositiveInt(config.version)) fail('combat_forms.version 非法');
  const skillIds = new Set(skills.skills.map((skill) => skill.id));
  const ids = new Set<string>();
  for (const form of config.forms) {
    validateSystemEntry(form, 'combat_forms.forms', { requireOrigin: true });
    if (ids.has(form.id)) fail(`combat_forms.forms id 重复：${form.id}`);
    ids.add(form.id);
    if (typeof form.name !== 'string' || !form.name.trim()) fail(`combat_forms.${form.id} 缺少名称`);
    if (form.owner !== 'sun-wukong' && form.owner !== 'zhu-bajie') fail(`combat_forms.${form.id}.owner 非法：${String(form.owner)}`);
    const viaSkill = skills.skills.find((skill) => skill.id === form.viaSkill);
    if (!viaSkill) fail(`combat_forms.${form.id}.viaSkill 引用了不存在的技能：${String(form.viaSkill)}`);
    else {
      if (viaSkill.category !== '变化') fail(`combat_forms.${form.id}.viaSkill ${viaSkill.id} 不是「变化」类技能`);
      if (!(viaSkill.formChoices ?? []).includes(form.id)) fail(`combat_forms.${form.id} 未列入 ${viaSkill.id}.formChoices`);
      if (viaSkill.holder !== form.owner) fail(`combat_forms.${form.id}.owner 与 ${viaSkill.id}.holder 不符`);
    }
    if (!isPositiveInt(form.durationOwnTurns)) fail(`combat_forms.${form.id}.durationOwnTurns 必须为正整数`);
    const statMods = form.statMods ?? {};
    for (const key of ['atkPct', 'dmgTakenPct'] as const) {
      const value = statMods[key];
      if (value !== undefined && (typeof value !== 'number' || value < 0 || value > 1)) {
        fail(`combat_forms.${form.id}.statMods.${key} 必须在 0–1`);
      }
    }
    if (statMods.dodgeFirstHit !== undefined && typeof statMods.dodgeFirstHit !== 'boolean') {
      fail(`combat_forms.${form.id}.statMods.dodgeFirstHit 应为布尔值`);
    }
    if (!form.basicAttack || typeof form.basicAttack.name !== 'string' || !form.basicAttack.name.trim()) {
      fail(`combat_forms.${form.id}.basicAttack.name 缺失`);
    }
    if (typeof form.basicAttack?.power !== 'number' || form.basicAttack.power <= 0) {
      fail(`combat_forms.${form.id}.basicAttack.power 必须为正数`);
    }
    if (form.basicAttack?.element !== undefined && !['fire', 'water', 'wind'].includes(form.basicAttack.element)) {
      fail(`combat_forms.${form.id}.basicAttack.element 非法`);
    }
    if (!Array.isArray(form.formSkills) || form.formSkills.length < 1 || form.formSkills.length > 2) {
      fail(`combat_forms.${form.id}.formSkills 应为 1–2 个形态招式`);
    }
    for (const [index, formSkill] of (form.formSkills ?? []).entries()) {
      if (typeof formSkill?.name !== 'string' || !formSkill.name.trim()) fail(`combat_forms.${form.id}.formSkills[${index}].name 缺失`);
      if (typeof formSkill?.description !== 'string' || !formSkill.description.trim()) {
        fail(`combat_forms.${form.id}.formSkills[${index}].description 缺失`);
      }
      validateSystemEffect(formSkill.effect, `combat_forms.${form.id}.formSkills[${index}]`);
    }
    const limitations = form.limitations ?? {};
    for (const skillId of limitations.disabledSkillIds ?? []) {
      if (typeof skillId !== 'string' || !skillIds.has(skillId)) {
        fail(`combat_forms.${form.id}.limitations.disabledSkillIds 引用了不存在的技能：${String(skillId)}`);
      }
    }
    for (const category of limitations.disabledCategories ?? []) {
      if (!SKILL_CATEGORIES.includes(category)) fail(`combat_forms.${form.id}.limitations.disabledCategories 非法：${String(category)}`);
    }
    if (limitations.allowDefend !== undefined && typeof limitations.allowDefend !== 'boolean') {
      fail(`combat_forms.${form.id}.limitations.allowDefend 应为布尔值`);
    }
    if (form.presentation?.entryId !== `form-${form.id}`) {
      fail(`combat_forms.${form.id}.presentation.entryId 应为 form-${form.id}`);
    }
  }
}

/** 81 难敌方配置：全覆盖、foe 非空、kind/count/base 合法、每条带出处；Boss 技能也带出处。 */
export function validateEnemies(config: { version: number; levels: Record<string, EnemyLevelDef> }): void {
  if (!config || !config.levels || typeof config.levels !== 'object') fail('enemies 配置缺失');
  if (!isPositiveInt(config.version)) fail('enemies.version 非法');
  const keys = Object.keys(config.levels).map(Number).sort((a, b) => a - b);
  if (keys.length !== TOTAL_LEVELS) fail(`enemies 必须覆盖 1–${TOTAL_LEVELS} 难`);
  for (let index = 0; index < keys.length; index += 1) {
    if (keys[index] !== index + 1) fail('enemies.levels 的键必须是 1–81 连续难号');
  }
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    const entry = config.levels[String(nan)];
    if (!entry) fail(`enemies.levels.${nan} 缺失`);
    if (typeof entry.foe !== 'string' || !entry.foe.trim()) fail(`enemies.${nan}.foe 非法`);
    if (!['demon', 'boss', 'celestial', 'human', 'beast', 'dragon', 'spirit'].includes(entry.kind)) {
      fail(`enemies.${nan}.kind 非法`);
    }
    if (!isPositiveInt(entry.count) || entry.count > 4) fail(`enemies.${nan}.count 必须为 1–4`);
    if (!Array.isArray(entry.foes) || entry.foes.length === 0) fail(`enemies.${nan}.foes 缺失`);
    else {
      if (entry.foes.length !== entry.count) {
        fail(`enemies.${nan}.foes 数量（${entry.foes.length}）必须等于 count（${entry.count}）`);
      }
      if (entry.foes[0] !== entry.foe) fail(`enemies.${nan}.foes 首项必须等于主敌 foe「${entry.foe}」`);
      const seen = new Set<string>();
      for (const [index, name] of entry.foes.entries()) {
        if (typeof name !== 'string' || !name.trim()) fail(`enemies.${nan}.foes[${index}] 非法`);
        const key = name.trim();
        if (seen.has(key)) fail(`enemies.${nan}.foes 出现重复敌人：${key}`);
        seen.add(key);
      }
    }
    for (const key of ['hp', 'atk', 'def', 'hit'] as const) {
      if (typeof entry.base?.[key] !== 'number' || entry.base[key] <= 0) fail(`enemies.${nan}.base.${key} 非法`);
    }
    if (entry.element !== null && !['fire', 'water', 'wind'].includes(entry.element)) {
      fail(`enemies.${nan}.element 非法`);
    }
    if (!entry.source || typeof entry.source.chapter !== 'string' || !entry.source.chapter.trim()) {
      fail(`enemies.${nan} 缺少原著出处 source.chapter`);
    }
    if (entry.source.audit !== 'candidate' && entry.source.audit !== 'approved') {
      fail(`enemies.${nan}.source.audit 必须为 candidate 或 approved`);
    }
    if (entry.traits !== undefined) {
      if (!Array.isArray(entry.traits)) fail(`enemies.${nan}.traits 应为字符串数组`);
      for (const trait of entry.traits ?? []) {
        if (typeof trait !== 'string' || !SLUG.test(trait)) fail(`enemies.${nan}.traits 含非法标签：${String(trait)}`);
      }
    }
    const skillIds = new Set<string>();
    for (const [index, skill] of (entry.skills ?? []).entries()) {
      if (!skill || typeof skill.name !== 'string' || !skill.name.trim()) fail(`enemies.${nan}.skills[${index}] 名称非法`);
      if (typeof skill.power !== 'number' || skill.power < 0) fail(`enemies.${nan}.skills[${index}].power 非法`);
      if (!skill.source || typeof skill.source.chapter !== 'string' || !skill.source.chapter.trim()) {
        fail(`enemies.${nan}.skills[${index}] 缺少原著出处 source.chapter`);
      }
      if (skill.id !== undefined) {
        if (typeof skill.id !== 'string' || !SLUG.test(skill.id)) fail(`enemies.${nan}.skills[${index}].id 应为 slug：${String(skill.id)}`);
        if (skillIds.has(skill.id)) fail(`enemies.${nan}.skills 出现重复 id：${skill.id}`);
        skillIds.add(skill.id);
      }
      if (skill.scope !== undefined && skill.scope !== 'single' && skill.scope !== 'all') {
        fail(`enemies.${nan}.skills[${index}].scope 非法：${String(skill.scope)}`);
      }
      if (skill.weight !== undefined && (typeof skill.weight !== 'number' || skill.weight < 0)) {
        fail(`enemies.${nan}.skills[${index}].weight 必须为非负数`);
      }
      if (skill.cooldownTurns !== undefined && !isPositiveInt(skill.cooldownTurns)) {
        fail(`enemies.${nan}.skills[${index}].cooldownTurns 必须为正整数`);
      }
      if (skill.usesPerBattle !== undefined && !isPositiveInt(skill.usesPerBattle)) {
        fail(`enemies.${nan}.skills[${index}].usesPerBattle 必须为正整数`);
      }
      for (const key of ['hpBelowPct', 'hpAbovePct'] as const) {
        const value = skill[key];
        if (value !== undefined && (typeof value !== 'number' || value < 0 || value > 1)) {
          fail(`enemies.${nan}.skills[${index}].${key} 必须在 0–1`);
        }
      }
      if (skill.hpBelowPct !== undefined && skill.hpAbovePct !== undefined && !(skill.hpBelowPct > skill.hpAbovePct)) {
        fail(`enemies.${nan}.skills[${index}] 的 hpBelowPct 必须大于 hpAbovePct`);
      }
      if (skill.phaseMin !== undefined && !isPositiveInt(skill.phaseMin)) {
        fail(`enemies.${nan}.skills[${index}].phaseMin 必须为正整数`);
      }
    }
    const phases = entry.mechanic?.phases;
    if (phases !== undefined) {
      if (!Array.isArray(phases) || phases.length === 0) fail(`enemies.${nan}.mechanic.phases 应为非空数组`);
      let previous = 1;
      for (const [index, phase] of (phases ?? []).entries()) {
        if (typeof phase.thresholdPct !== 'number' || phase.thresholdPct <= 0 || phase.thresholdPct >= 1) {
          fail(`enemies.${nan}.mechanic.phases[${index}].thresholdPct 必须在 (0, 1)`);
        }
        if (phase.thresholdPct >= previous) fail(`enemies.${nan}.mechanic.phases 的 thresholdPct 必须严格递减`);
        previous = phase.thresholdPct;
        if (typeof phase.name !== 'string' || !phase.name.trim()) fail(`enemies.${nan}.mechanic.phases[${index}].name 缺失`);
        if (typeof phase.text !== 'string' || !phase.text.trim()) fail(`enemies.${nan}.mechanic.phases[${index}].text 缺失`);
        for (const key of ['atkPct', 'dmgTakenPct'] as const) {
          const value = phase[key];
          if (value !== undefined && (typeof value !== 'number' || value < 0 || value > 1)) {
            fail(`enemies.${nan}.mechanic.phases[${index}].${key} 必须在 0–1`);
          }
        }
        for (const skillId of phase.unlockSkillIds ?? []) {
          if (typeof skillId !== 'string' || !skillIds.has(skillId)) {
            fail(`enemies.${nan}.mechanic.phases[${index}].unlockSkillIds 引用了本关不存在的技能 id：${String(skillId)}`);
          }
        }
      }
    }
  }
}

/** Boot 时调用：校验全部导入配置，抛错即进入可重试错误页。 */
export function validateGameConfigs(): void {
  // 题量与冻结契约：3/5/10、免费提示 1/0/0、灵石 2/4/8、灵力倍率 1/1.5/2.5。
  const counts = DIFFICULTY_ORDER.map((difficulty) => DIFFICULTY_RULES[difficulty].count);
  if (counts.join(',') !== '3,5,10') fail('difficulty_rules 题量必须为 3/5/10');
  const hintFrees = DIFFICULTY_ORDER.map((difficulty) => DIFFICULTY_RULES[difficulty].hintFree);
  if (hintFrees.join(',') !== '1,0,0') fail('difficulty_rules 免费提示必须为 1/0/0');
  const lingshis = DIFFICULTY_ORDER.map((difficulty) => DIFFICULTY_RULES[difficulty].lingshi);
  if (lingshis.join(',') !== '2,4,8') fail('difficulty_rules 灵石必须为 2/4/8');
  const rewardMuls = DIFFICULTY_ORDER.map((difficulty) => DIFFICULTY_RULES[difficulty].rewardMul);
  if (rewardMuls.join(',') !== '1,1.5,2.5') fail('difficulty_rules 灵力倍率必须为 1/1.5/2.5');

  if (!Array.isArray(MAP_GROUPS) || MAP_GROUPS.length !== 8) fail('map_groups 必须为 8 程');
  let cursor = 1;
  for (const group of MAP_GROUPS) {
    if (!group || group.from !== cursor || group.to < group.from) fail('map_groups 区间不连续');
    cursor = group.to + 1;
  }
  if (cursor !== TOTAL_LEVELS + 1) fail('map_groups 未覆盖 1–81');

  validateProgressionRules(PROGRESSION_RULES);
  validateSkills(SKILLS_CONFIG.skills);
  validateAchievements(ACHIEVEMENTS_CONFIG.achievements, ACHIEVEMENTS_CONFIG.titles);
  validateAssetMap(ASSET_MAP_CONFIG);
  validateLevelCharacters(levelCharactersConfig);
  validateCombatRules(combatRulesConfig as CombatRules);
  validateParty(partyConfig as { version: number; maxLevel: number; characters: PartyCharacterDef[] });
  validateAudioManifest(audioManifestConfig);
  validateCombatForms(
    combatFormsConfig as { version: number; forms: CombatFormDef[] },
    skillsRpgConfig as { version: number; skills: SkillRpgDef[] },
  );
  validateSkillsRpg(
    skillsRpgConfig as { version: number; skills: SkillRpgDef[] },
    combatFormsConfig as { version: number; forms: CombatFormDef[] },
  );
  validateEquipment(equipmentConfig as { version: number; equipment: EquipmentDef[] });
  validateTreasures(treasuresConfig as { version: number; treasures: TreasureDef[] });
  validateDivineArts(divineArtsConfig as { version: number; divineArts: DivineArtDef[] });
  validateEnemies(enemiesConfig as { version: number; levels: Record<string, EnemyLevelDef> });
  // 打斗表现体系（issue #1）：全部动作/特效/音效引用与 81 难 / 12 Boss / 41 条四体系 / 11 敌方技能覆盖校验。
  const audioManifest = audioManifestConfig as unknown as {
    sprite?: { frames?: Record<string, unknown> };
    sfx?: Record<string, unknown>;
    combatSfx?: Record<string, unknown>;
  };
  const knownSfx = new Set<string>([
    ...Object.keys(audioManifest.sprite?.frames ?? {}),
    ...Object.keys(audioManifest.sfx ?? {}),
    ...Object.keys(audioManifest.combatSfx ?? {}),
  ]);
  validateAnimConfig(animsConfig, fail, knownSfx);
  validateCombatPresentation(combatPresentationConfig, animsConfig, knownSfx, fail);
  validateEnemyPresentation(enemyPresentationConfig, enemiesConfig, animsConfig, fail);
}
