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
import type {
  AchievementDef,
  AssetMapConfig,
  ProgressionRules,
  SkillDef,
} from '../config/gameConfig';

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
}
