/**
 * E2E 预设存档工厂（第二阶段 v2.0.0）：
 * - 所有 v2 预设统一经 domain.normalizeSave 校验后返回，确保注入值与运行时口径一致；
 * - v1 原始档与坏档按原始形态导出（不经规范化），供迁移/宽容测试注入。
 * 注意：测试运行于 Playwright（Node ESM），依赖 JSON 配置的域模块须经 createRequire 加载
 * （ESM 直接 import 会因缺少 JSON import attribute 而失败）。
 */
import { createRequire } from 'node:module';
import type { SaveData } from '../../src/domain/progression';
import type { Difficulty } from '../../src/data/types';

const require = createRequire(import.meta.url);
const progression = require('../../src/domain/progression') as typeof import('../../src/domain/progression');

const DIFFICULTIES: readonly Difficulty[] = ['基础', '困难', '地狱'];

export function comboKey(nan: number, difficulty: Difficulty): string {
  return `${nan}:${difficulty}`;
}

export interface SequentialOptions {
  /** 前 N 难全部点亮「基础」（默认 10）。 */
  nanCount?: number;
  /** 终章卡已读（默认 false；满 81 重游档用 true）。 */
  finaleSeen?: boolean;
}

/** 顺序通关前 N 难（基础）的 v2 档：exp = N×30、灵石 N×2、无提示/原始全对记录齐全。 */
export function sequentialBasicSave(options: SequentialOptions = {}): SaveData {
  const { nanCount = 10, finaleSeen = false } = options;
  const cleared: Record<string, Difficulty[]> = {};
  const bestScores: Record<string, Partial<Record<Difficulty, number>>> = {};
  const noHintClears: string[] = [];
  const rawPerfects: string[] = [];
  for (let nan = 1; nan <= nanCount; nan += 1) {
    cleared[String(nan)] = ['基础'];
    bestScores[String(nan)] = { 基础: 10 };
    noHintClears.push(comboKey(nan, '基础'));
    rawPerfects.push(comboKey(nan, '基础'));
  }
  return progression.normalizeSave({
    schemaVersion: 2,
    exp: nanCount * 30,
    cleared,
    bestScores,
    skills: { 'guanyin-hint': 1 },
    equippedSkills: [],
    inventory: { lingshi: nanCount * 2, jingwen: 0 },
    noHintClears,
    rawPerfects,
    finaleSeen,
    updatedAt: '2026-12-30T00:00:00.000Z',
  });
}

export interface EquippedOptions {
  guanyinLevel?: number;
  headbandLevel?: number;
  equipped?: string[];
  lingshi?: number;
  jingwen?: number;
}

/** 第 1 难三档全通（exp 150 / Lv.2；地狱已通 → 护体解锁条件满足），技能/装备/资源可配（E2/F 共用）。 */
export function equippedSave(options: EquippedOptions = {}): SaveData {
  const {
    guanyinLevel = 1,
    headbandLevel = 1,
    equipped = ['guanyin-hint', 'headband-shield'],
    lingshi = 20,
    jingwen = 0,
  } = options;
  const skills: Record<string, number> = { 'guanyin-hint': guanyinLevel };
  if (headbandLevel > 0) skills['headband-shield'] = headbandLevel;
  return progression.normalizeSave({
    schemaVersion: 2,
    exp: 150,
    cleared: { '1': ['基础', '困难', '地狱'] },
    bestScores: { '1': { 基础: 10, 困难: 10, 地狱: 10 } },
    skills,
    equippedSkills: equipped,
    inventory: { lingshi, jingwen },
    noHintClears: DIFFICULTIES.map((difficulty) => comboKey(1, difficulty)),
    rawPerfects: DIFFICULTIES.map((difficulty) => comboKey(1, difficulty)),
    finaleSeen: false,
    updatedAt: '2026-12-30T00:00:00.000Z',
  });
}

/** 新档即装备「观音提示 Lv.1」（J 键盘流：困难提示 ≥1 次且其余进度为零）。 */
export function hintEquippedSave(): SaveData {
  return progression.normalizeSave({
    schemaVersion: 2,
    exp: 0,
    cleared: {},
    bestScores: {},
    skills: { 'guanyin-hint': 1 },
    equippedSkills: ['guanyin-hint'],
    inventory: { lingshi: 0, jingwen: 0 },
    noHintClears: [],
    rawPerfects: [],
    finaleSeen: false,
    updatedAt: '2026-12-30T00:00:00.000Z',
  });
}

/** G 重复通关档：第 1、2 难已点亮基础（第 2 难历史最佳 6.7 分、灵石 4、荣誉 5）。 */
export function repeatClearSave(): SaveData {
  return progression.normalizeSave({
    schemaVersion: 2,
    exp: 60,
    cleared: { '1': ['基础'], '2': ['基础'] },
    bestScores: { '1': { 基础: 10 }, '2': { 基础: 6.7 } },
    skills: { 'guanyin-hint': 1 },
    equippedSkills: [],
    inventory: { lingshi: 4, jingwen: 0 },
    noHintClears: ['1:基础'],
    rawPerfects: ['1:基础'],
    finaleSeen: false,
    updatedAt: '2026-12-30T00:00:00.000Z',
  });
}

/** v1 原始档（无 schemaVersion）：旧 360 分制、乱序第 5 难、旧字符串技能数组、旧 honor。 */
export const V1_LEGACY_RAW: Record<string, unknown> = {
  playerLevel: 30,
  exp: 360,
  unlockedNan: 3,
  cleared: { '1': ['基础'], '5': ['基础'] },
  perfect: [5],
  skills: ['观音提示'],
  honor: 5,
  inventory: { lingshi: 7 },
  bestScores: { '1': { 基础: 360 }, '5': { 基础: 360 } },
  updatedAt: '2025-01-01T00:00:00.000Z',
};

/** v1 原始档补齐 2–4 难后的形态：乱序第 5 难按前缀恢复生效。 */
export const V1_PATCHED_RAW: Record<string, unknown> = {
  ...V1_LEGACY_RAW,
  cleared: { '1': ['基础'], '2': ['基础'], '3': ['基础'], '4': ['基础'], '5': ['基础'] },
  bestScores: {
    '1': { 基础: 360 },
    '2': { 基础: 360 },
    '3': { 基础: 360 },
    '4': { 基础: 360 },
    '5': { 基础: 360 },
  },
};

/** 坏档：非法字段逐项丢弃（越界难号/负分/未知技能/负资源/坏组合键），仅保留有效进度。 */
export const GARBAGE_RAW: Record<string, unknown> = {
  schemaVersion: 2,
  exp: 'abc',
  cleared: { x: [], 99: ['基础'], 3: ['基础'], 1: ['基础'] },
  bestScores: { '3': { 基础: -5 }, '77': { 基础: 999 }, '1': { 基础: 'bad' } },
  skills: { unknown: 5, 'staff-strike': 'x' },
  equippedSkills: ['nope', 'staff-strike', 'staff-strike'],
  inventory: { lingshi: -3, jingwen: 'z' },
  noHintClears: ['bad', '5:基础'],
  rawPerfects: ['junk', '1:基础'],
  finaleSeen: 'yes',
  updatedAt: 42,
};
