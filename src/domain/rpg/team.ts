import { PARTY_CONFIG } from '../../config/gameConfig';
import type { PartyCharacterDef } from '../../config/gameConfig';
import { statsForLevel, type UnitStats } from './combat';
import { levelFromExp } from '../progression';

/**
 * 队伍与成长（v0.3.0）：
 * - 组队时间线：唐僧 1–7 难、孙悟空第 8 难、白龙马第 9 难、猪八戒第 12 难、沙僧第 16 难入队；
 * - 上阵 = 已入队角色（含支援位白龙马）；等级沿用既有灵力曲线（Lv.1–50）。
 */

export function getPartyCharacters(): readonly PartyCharacterDef[] {
  return PARTY_CONFIG.characters;
}

export function getPartyCharacter(id: string): PartyCharacterDef | undefined {
  return PARTY_CONFIG.characters.find((c) => c.id === id);
}

/**
 * 该难已入队角色（按入队顺序）。
 * 语义：joinNan = 该难「通关后」入队 —— 收服关（第 8 难收悟空、第 9 难白龙马、第 12 难八戒、第 16 难沙僧）
 * 战斗时本人尚不在队伍中（避免「打自己/收服者已在队」的剧情矛盾）。
 */
export function partyForNan(nan: number): PartyCharacterDef[] {
  return PARTY_CONFIG.characters
    .filter((c) => c.joinNan === 1 || nan > c.joinNan)
    .sort((a, b) => a.joinNan - b.joinNan);
}

/** 该难可出战名单（转化为战斗单位，统一队伍等级）。 */
export function partyUnitsForNan(nan: number, teamLevel: number): UnitStats[] {
  return partyForNan(nan).map((c) =>
    statsForLevel(
      {
        id: c.id,
        name: c.name,
        portraitKey: c.portraitKey,
        isCore: c.role === 'core',
        base: c.base,
        growth: c.growth,
        basicAction: c.basicAction,
        combatRole: c.combatRole,
      },
      teamLevel,
    ),
  );
}

/** 队伍等级由共享灵力池派生（沿用 Lv.1–50 曲线）。 */
export function teamLevelFromExp(exp: number): number {
  return levelFromExp(exp);
}
