import type { SystemEffectSpec } from '../config/gameConfig';

/**
 * 宝物主动/附加效果的展示文案（纯函数，不依赖 Phaser，便于单测与多处复用）。
 * 与 `src/domain/rpg/systems.ts` / `combat.ts` 的引擎语义保持一致：
 * - `burn` 的 `magnitude` 在现引擎中是每回合固定伤害（`tickStatuses` 取 `Math.ceil`），不是百分比；
 * - 其它 buff/debuff/control 的 `magnitude` 按百分比展示。
 */

const ELEMENT_NAMES: Record<string, string> = { fire: '火', water: '水', wind: '风' };

const STATUS_NAMES: Record<string, string> = {
  stun: '眩晕（无法行动）',
  shield: '护盾',
  attackUp: '攻击提升',
  defenseUp: '防御提升',
  burn: '灼烧',
  dodge: '闪避',
  sealed: '封印',
  attackDown: '攻击下降',
};

export function effectTargetLabel(spec: SystemEffectSpec): string {
  switch (spec.scope) {
    case 'all-enemies':
      return '敌方全体';
    case 'party':
      return '我方全体';
    case 'self':
      return '自身';
    case 'lowest':
      return '我方气血最低者';
    case 'target':
      return '单体敌人';
    default:
      break;
  }
  switch (spec.kind) {
    case 'buff':
    case 'guard':
    case 'heal':
    case 'revive':
    case 'purify':
      return '我方';
    case 'reveal':
      return '本场判定';
    case 'counter':
      return '自身';
    default:
      return '单体敌人';
  }
}

export function effectSummary(spec: SystemEffectSpec): string {
  const status = STATUS_NAMES[spec.status ?? ''] ?? spec.status ?? '';
  const parts: string[] = [];
  switch (spec.kind) {
    case 'damage': {
      if (spec.power !== undefined) parts.push(`造成 ${Math.round(spec.power * 100)}% 攻击伤害`);
      if (spec.hits !== undefined && spec.hits > 1) parts.push(`共 ${spec.hits} 段`);
      if (spec.ignoreDefPct !== undefined && spec.ignoreDefPct > 0) {
        parts.push(`无视 ${Math.round(spec.ignoreDefPct * 100)}% 防御`);
      }
      if (spec.element) parts.push(`${ELEMENT_NAMES[spec.element] ?? spec.element}系`);
      break;
    }
    case 'heal': {
      if (spec.healPct !== undefined) parts.push(`回复 ${Math.round(spec.healPct * 100)}% 最大气血`);
      else if (spec.power !== undefined) parts.push(`回复 ${Math.round(spec.power * 100)}% 气血`);
      else parts.push('回复气血');
      break;
    }
    case 'buff':
    case 'debuff':
    case 'control': {
      const word = spec.kind === 'buff' ? '增益' : spec.kind === 'debuff' ? '减益' : '控制';
      let text = `${word}：${status || '状态'}`;
      if (spec.status === 'burn') {
        // 灼烧在现引擎中按每回合固定伤害结算（combat.ts tickStatuses：ceil(magnitude)），
        // 不是百分比减益；配置 magnitude=12 表示每回合 12 点，不能显示成 1200%。
        if (spec.magnitude !== undefined) text += ` 每回合 ${Math.ceil(spec.magnitude)} 点伤害`;
      } else if (spec.magnitude !== undefined) {
        text += ` ${Math.round(spec.magnitude * 100)}%`;
      }
      if (spec.turns !== undefined) text += `，持续 ${spec.turns} 回合`;
      parts.push(text);
      break;
    }
    case 'guard': {
      parts.push('进入守护状态');
      if (spec.turns !== undefined) parts.push(`持续 ${spec.turns} 回合`);
      break;
    }
    case 'counter': {
      if (spec.power !== undefined) parts.push(`以 ${Math.round(spec.power * 100)}% 攻击反击`);
      else parts.push('反击');
      break;
    }
    case 'revive': {
      if (spec.healPct !== undefined) parts.push(`复活并回复 ${Math.round(spec.healPct * 100)}% 气血`);
      else parts.push('复活');
      break;
    }
    case 'purify':
      parts.push('净化异常状态');
      break;
    case 'reveal':
      parts.push('本场「识破」类判定必对');
      break;
    default:
      parts.push(String(spec.kind));
  }
  return parts.length > 0 ? parts.join(' · ') : '—';
}
