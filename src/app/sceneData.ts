import type { Difficulty } from '../data/types';

export interface ClearedInfo {
  nan: number;
  difficulty: Difficulty;
  /** 本局最终得分 0–10（一位小数） */
  score?: number;
  /** 本局最终星级 0–5（0.5 步进） */
  stars?: number;
  /** 本局是否首次点亮该难（此前该难尚无任何已达 ≥3★ 的难度） */
  levelJustLit?: boolean;
  /** 本局是否触发了第 81 难首次点亮（需要在舆图展示一次轻量终章卡） */
  finalePending?: boolean;
}

export interface WorldMapData {
  justCleared?: ClearedInfo;
}

export interface BattleData {
  nan: number;
  difficulty: Difficulty;
}

/** 横屏回合制战斗入场数据（v0.3.0）。 */
export interface CombatData {
  nan: number;
  difficulty: Difficulty;
}

/** 图鉴入场数据（V2.4）：默认八十一难；'treasures' 直接进入西游法宝录。 */
export interface CodexData {
  tab?: 'levels' | 'treasures';
}
