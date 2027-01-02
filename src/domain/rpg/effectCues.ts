import type { SystemEffectSpec } from '../../config/gameConfig';

/**
 * V2.4.1 附加效果演出 cue（纯函数/类型，不依赖 Phaser）：
 * - 把四体系条目的 `extraEffects`（宝物/技能/神通/道具的附加效果）翻译为可展示的演出 cue：
 *   图标键、主题色 tone、简洁 label、完整 detail、作用对象 target、可选反应飘字 popupText；
 * - 时间轴（animator.planPerformance）据此排「附加效果 · label」标签、状态反应飘字增强与附加伤害演出；
 * - 文案口径与 `src/ui/treasureEffectText.ts`、`docs` 保持一致（灼烧 magnitude 为每回合固定伤害，其余按百分比）。
 */

export type ExtraCueKind = 'status' | 'damage' | 'heal' | 'other';

/** 附加效果在时间轴/UI 中展示所需的全部信息（可序列化）。 */
export interface ExtraEffectCueInput {
  kind: ExtraCueKind;
  /** 状态类：SystemEffectSpec.status（burn/guard/stun/shield/…） */
  status?: string;
  /** 如 灼烧 / 护法 / 火伤 */
  label: string;
  /** 如 每回合 12 点伤害 · 持续 2 回合 */
  detail: string;
  /** 图标键：status kind（burn/guard/stun/shield…）或 'fire'/'water'/'wind'/'damage'/'heal'/'purify'/'reveal'/'other' */
  icon: string;
  /** 'fire'|'guard'|'gold'|'control'|'buff'|'damage'|'heal'|元素名 */
  tone: string;
  /** 作用对象（由 spec.scope 推导；默认按 kind 推导） */
  target: 'enemy' | 'all-enemies' | 'self' | 'party' | 'lowest';
  element?: string;
  /** 用于状态反应飘字增强（可省略） */
  popupText?: string;
}

type StatusMeta = { glyph: string; label: string; color: string; tone: string };

/** 状态徽章元数据：单字印章 glyph、中文 label、CSS 颜色、主题 tone。 */
const STATUS_META: Record<string, StatusMeta> = {
  burn: { glyph: '火', label: '灼烧', color: '#ff8a3d', tone: 'fire' },
  stun: { glyph: '定', label: '定身', color: '#ffd76b', tone: 'control' },
  guard: { glyph: '护', label: '护法', color: '#55b99f', tone: 'guard' },
  shield: { glyph: '盾', label: '护盾', color: '#6fb7ff', tone: 'buff' },
  counter: { glyph: '反', label: '反击', color: '#ffb347', tone: 'gold' },
  attackDown: { glyph: '降', label: '攻击下降', color: '#ff7a7a', tone: 'damage' },
  attackUp: { glyph: '升', label: '攻击提升', color: '#7fe08f', tone: 'buff' },
  defenseUp: { glyph: '防', label: '防御提升', color: '#6fb7ff', tone: 'buff' },
  dodge: { glyph: '闪', label: '闪避', color: '#c9a7ff', tone: 'buff' },
  sealed: { glyph: '封', label: '封印', color: '#9aa7b8', tone: 'control' },
  blind: { glyph: '盲', label: '失明', color: '#b79cff', tone: 'control' },
  poison: { glyph: '毒', label: '中毒', color: '#9be06f', tone: 'damage' },
  capture: { glyph: '擒', label: '被擒', color: '#ffb347', tone: 'control' },
};

const DEFAULT_STATUS_META: StatusMeta = { glyph: '状', label: '状态', color: '#cfc8b8', tone: 'buff' };

const ELEMENT_NAMES: Record<string, string> = { fire: '火', water: '水', wind: '风' };

/**
 * 状态显示元数据（供 UI 状态徽章/图例；未知状态稳健回退，不抛错）。
 * burn 的 glyph 为「火」（#ff8a3d）以示灼烧；其余见常量表。
 */
export function statusDisplayMeta(kind: string): { glyph: string; label: string; color: string; tone: string } {
  const key = typeof kind === 'string' ? kind.trim() : '';
  const meta = Object.prototype.hasOwnProperty.call(STATUS_META, key) ? STATUS_META[key] : undefined;
  if (meta) return { ...meta };
  return { ...DEFAULT_STATUS_META, label: key || DEFAULT_STATUS_META.label };
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 缺失 turns 时按引擎默认 1 回合展示；非法值回退 1。 */
function turnsOf(effect: SystemEffectSpec): number {
  return finiteNumber(effect.turns, 1);
}

/** 缺失 magnitude 时按引擎 makeStatus 默认 0.3 展示；非法值回退 0.3。 */
function magnitudeOf(effect: SystemEffectSpec): number {
  return finiteNumber(effect.magnitude, 0.3);
}

function percentOf(magnitude: number): number {
  return Math.round(magnitude * 100);
}

/**
 * 作用对象推导（与引擎实际落点一致）：
 * - all-enemies/self/party/lowest 显式 scope 直接对应；
 * - guard/counter/reveal 恒作用于自身（引擎只给 actor 加状态）；revive 作用于倒地队友（party）；
 * - buff/heal 无 scope 默认 self；debuff/control/damage/purify 无 scope 默认 enemy。
 */
function targetOf(effect: SystemEffectSpec): ExtraEffectCueInput['target'] {
  const scope = effect.scope;
  if (effect.kind === 'guard' || effect.kind === 'counter' || effect.kind === 'reveal') return 'self';
  if (effect.kind === 'revive') return 'party';
  if (scope === 'all-enemies') return 'all-enemies';
  if (scope === 'self') return 'self';
  if (scope === 'party') return 'party';
  if (scope === 'lowest') return 'lowest';
  if (effect.kind === 'buff' || effect.kind === 'heal') return 'self';
  return 'enemy';
}

/**
 * 将单条 SystemEffectSpec 映射为附加效果 cue；未知/缺字段也返回稳健占位（不抛错）。
 */
function cueForEffect(effect: SystemEffectSpec): ExtraEffectCueInput | null {
  if (!effect || typeof effect !== 'object') return null;
  const kind = effect.kind;
  const turns = turnsOf(effect);
  const magnitude = magnitudeOf(effect);
  const pct = percentOf(magnitude);
  const target = targetOf(effect);
  const element = typeof effect.element === 'string' && effect.element.trim() ? effect.element.trim() : undefined;

  switch (kind) {
    case 'damage': {
      const powerPct = Math.round(finiteNumber(effect.power, 1) * 100);
      const elementName = element
        ? Object.prototype.hasOwnProperty.call(ELEMENT_NAMES, element)
          ? ELEMENT_NAMES[element]!
          : element
        : '';
      const label = elementName ? `${elementName}伤` : '附加伤害';
      const detail = elementName ? `${powerPct}% ${elementName}属性伤害` : `${powerPct}% 攻击伤害`;
      return {
        kind: 'damage',
        label,
        detail,
        icon: element ?? 'damage',
        tone: element ?? 'damage',
        target,
        ...(element ? { element } : {}),
      };
    }
    case 'heal': {
      const healPctRaw = effect.healPct;
      const powerRaw = effect.power;
      let detail = '回复气血';
      if (typeof healPctRaw === 'number' && Number.isFinite(healPctRaw)) {
        detail = `回复 ${Math.round(healPctRaw * 100)}% 最大气血`;
      } else if (typeof powerRaw === 'number' && Number.isFinite(powerRaw)) {
        detail = `回复 ${Math.round(powerRaw * 100)}% 气血`;
      }
      return {
        kind: 'heal',
        label: '治疗',
        detail,
        icon: 'heal',
        tone: 'heal',
        target,
        popupText: '回复气血',
      };
    }
    case 'revive': {
      const healPct = finiteNumber(effect.healPct, 0.5);
      return {
        kind: 'heal',
        label: '复活',
        detail: `复活并回复 ${Math.round(healPct * 100)}% 气血`,
        icon: 'heal',
        tone: 'heal',
        target: 'party',
        popupText: '复活',
      };
    }
    case 'purify':
      return {
        kind: 'other',
        label: '净化',
        detail: '净化异常状态',
        icon: 'purify',
        tone: 'buff',
        target,
        popupText: '净化',
      };
    case 'reveal':
      return {
        kind: 'other',
        label: '识破',
        detail: '本场「识破」类判定必对',
        icon: 'reveal',
        tone: 'gold',
        target: 'self',
        popupText: '识破',
      };
    case 'guard':
      return {
        kind: 'status',
        status: 'guard',
        label: '护法',
        detail: `替队友挡下攻击 · 持续 ${turns} 回合`,
        icon: 'guard',
        tone: 'guard',
        target: 'self',
        popupText: `护法 ${turns} 回合`,
      };
    case 'counter':
      return {
        kind: 'status',
        status: 'counter',
        label: '反击',
        detail: `${turns} 回合`,
        icon: 'counter',
        tone: 'gold',
        target: 'self',
        popupText: `反击 ${turns} 回合`,
      };
    case 'buff':
    case 'debuff':
    case 'control': {
      const rawStatus = typeof effect.status === 'string' && effect.status.trim() ? effect.status.trim() : '';
      if (!rawStatus) {
        return { kind: 'other', label: '附加效果', detail: '—', icon: 'other', tone: 'gold', target };
      }
      switch (rawStatus) {
        case 'burn': {
          // 引擎 tickStatuses：每回合 Math.max(1, Math.ceil(magnitude)) 点固定伤害（不是百分比）。
          const burnAmount = Math.max(1, Math.ceil(magnitude));
          return {
            kind: 'status',
            status: 'burn',
            label: '灼烧',
            detail: `每回合 ${burnAmount} 点伤害 · 持续 ${turns} 回合`,
            icon: 'burn',
            tone: 'fire',
            target,
            popupText: `灼烧 ${burnAmount}/回合`,
          };
        }
        case 'guard':
          return {
            kind: 'status',
            status: 'guard',
            label: '护法',
            detail: `替队友挡下攻击 · 持续 ${turns} 回合`,
            icon: 'guard',
            tone: 'guard',
            target: 'self',
            popupText: `护法 ${turns} 回合`,
          };
        case 'shield':
          return {
            kind: 'status',
            status: 'shield',
            label: '护盾',
            detail: `减伤 ${pct}% · ${turns} 回合`,
            icon: 'shield',
            tone: 'buff',
            target,
            popupText: `护盾 ${turns} 回合`,
          };
        case 'dodge':
          return {
            kind: 'status',
            status: 'dodge',
            label: '闪避',
            detail: `${turns} 回合`,
            icon: 'dodge',
            tone: 'buff',
            target,
            popupText: `闪避 ${turns} 回合`,
          };
        case 'attackUp':
          return {
            kind: 'status',
            status: 'attackUp',
            label: '攻击提升',
            detail: `+${pct}% · ${turns} 回合`,
            icon: 'attackUp',
            tone: 'buff',
            target,
            popupText: `攻击提升 ${turns} 回合`,
          };
        case 'defenseUp':
          return {
            kind: 'status',
            status: 'defenseUp',
            label: '防御提升',
            detail: `+${pct}% · ${turns} 回合`,
            icon: 'defenseUp',
            tone: 'buff',
            target,
            popupText: `防御提升 ${turns} 回合`,
          };
        case 'attackDown':
          return {
            kind: 'status',
            status: 'attackDown',
            label: '攻击下降',
            detail: `−${pct}% · ${turns} 回合`,
            icon: 'attackDown',
            tone: 'damage',
            target,
            popupText: `攻击下降 ${turns} 回合`,
          };
        case 'stun':
          return {
            kind: 'status',
            status: 'stun',
            label: '定身',
            detail: `${turns} 回合无法行动`,
            icon: 'stun',
            tone: 'control',
            target,
            popupText: `定身 ${turns} 回合`,
          };
        case 'sealed':
          return {
            kind: 'status',
            status: 'sealed',
            label: '封印',
            detail: `${turns} 回合无法行动`,
            icon: 'sealed',
            tone: 'control',
            target,
            popupText: `封印 ${turns} 回合`,
          };
        case 'counter':
          return {
            kind: 'status',
            status: 'counter',
            label: '反击',
            detail: `${turns} 回合`,
            icon: 'counter',
            tone: 'gold',
            target: 'self',
            popupText: `反击 ${turns} 回合`,
          };
        default: {
          const meta = statusDisplayMeta(rawStatus);
          return {
            kind: 'status',
            status: rawStatus,
            label: meta.label,
            detail: `${turns} 回合`,
            icon: 'other',
            tone: meta.tone,
            target,
            popupText: `${meta.label} ${turns} 回合`,
          };
        }
      }
    }
    default:
      // 未知/未来扩展的效果类型：稳健占位，不抛错、不丢条目（保持与 extraEffects 顺序一致）。
      return {
        kind: 'other',
        label: '附加效果',
        detail: '—',
        icon: 'other',
        tone: 'gold',
        target,
        ...(element ? { element } : {}),
      };
  }
}

/**
 * 把条目 `extraEffects` 映射为附加效果 cue 列表（顺序与配置一致；空/缺省返回 []）。
 * - 真实配置：火尖枪 [burn→灼烧]、蟠龙拐杖 [guard→护法]、阴阳二气瓶 [damage fire→火伤]；
 *   神通 extra：七十二变/三十六变 [dodge→闪避]、法天象地 [shield→护盾]；
 * - 异常项（null/非对象）跳过；未知 kind/status 返回稳健占位。
 */
export function buildExtraEffectCues(extraEffects: readonly SystemEffectSpec[] | undefined): ExtraEffectCueInput[] {
  if (!Array.isArray(extraEffects) || extraEffects.length === 0) return [];
  const cues: ExtraEffectCueInput[] = [];
  for (const effect of extraEffects) {
    const cue = cueForEffect(effect);
    if (cue) cues.push(cue);
  }
  return cues;
}
