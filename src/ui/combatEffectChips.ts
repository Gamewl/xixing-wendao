import type { SystemEffectSpec } from '../config/gameConfig';
import { buildExtraEffectCues } from '../domain/rpg/effectCues';
import { effectSummary } from './treasureEffectText';

/**
 * V2.4.1：系统菜单（宝物/技能/神通/道具）的效果胶囊文案。
 * - 主效果：复用既有 `effectSummary`（与题卷/图鉴同一文案口径）；
 * - 附加效果：来自 `extraEffects`，与「附加效果」提示卡/战斗飘字同一映射（effectCues），
 *   单独成胶囊高亮，不再只埋在长描述里。
 * 纯函数（不依赖 Phaser），可在 Node 单测中直接断言。
 */
export interface EntryEffectChip {
  key: 'main' | 'extra';
  text: string;
  tone: string;
  icon: string;
}

export function entryEffectChips(entry: {
  effect?: SystemEffectSpec;
  active?: SystemEffectSpec;
  extraEffects?: readonly SystemEffectSpec[] | null;
}): EntryEffectChip[] {
  const chips: EntryEffectChip[] = [];
  const main = entry.effect ?? entry.active;
  if (main) {
    chips.push({ key: 'main', text: `主：${effectSummary(main)}`, tone: 'gold', icon: 'main' });
  }
  for (const cue of buildExtraEffectCues(entry.extraEffects ?? undefined)) {
    chips.push({ key: 'extra', text: `附加：${cue.label} · ${cue.detail}`, tone: cue.tone, icon: cue.icon });
  }
  return chips;
}
