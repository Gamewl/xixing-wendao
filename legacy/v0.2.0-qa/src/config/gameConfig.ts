import projectConfig from '../../config/project.config.json';
import difficultyRules from '../../config/difficulty_rules.json';
import mapGroups from '../../config/map_groups.json';
import progressionRules from '../../config/progression_rules.json';
import skillsConfig from '../../config/skills.json';
import achievementsConfig from '../../config/achievements.json';
import assetMapConfig from '../../config/asset_map.json';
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
    description: '剧情 · 人物 · 关卡辨识',
    accent: 0xd4a017,
    pale: 0xf6e1a8,
  },
  地狱: {
    glyph: '劫',
    description: '难号顺序 · 相邻难 · 分程定位',
    accent: 0xd94b3f,
    pale: 0xf5c8be,
  },
};

/** 据规范书第 3 章「八十一难结构」划分八程；舆图分区与衍生题生成共用 config/map_groups.json。 */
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
  scenes: Record<string, string>;
  icons: Record<string, string>;
  banners: Record<string, string>;
  menuBackground: string | null;
}

export const PROGRESSION_RULES = progressionRules as ProgressionRules;
export const SKILLS_CONFIG = skillsConfig as { version: number; skills: SkillDef[] };
export const ACHIEVEMENTS_CONFIG = achievementsConfig as {
  version: number;
  achievements: AchievementDef[];
  titles: TitleDef[];
};
export const ASSET_MAP_CONFIG = assetMapConfig as AssetMapConfig;
