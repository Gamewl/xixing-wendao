/**
 * 被动触发归因类型（纯数据，不依赖 Phaser / 配置运行时）：
 * - 仅用于把「实际生效的被动」映射到表现层的 trigger；
 * - 不参与任何数值计算，不改变事件类型、事件数量或事件顺序；
 * - 具体触发时机由 CombatScene/animator 读取本模块产出的元数据后决定。
 */

/** 与 combat_presentation.json 的 trigger.on 口径一致。 */
export type PassiveTriggerOn =
  | 'firstStrike'
  | 'elementReduce'
  | 'seeThrough'
  | 'onHit'
  | 'passive'
  | 'deathSave';

/** 真实生效原因；see-through/jinguzhou-link 为后续规则工单预留，当前不会产生。 */
export type PassiveTriggerReason =
  | 'element-reduce'
  | 'element-immune'
  | 'combo-bonus'
  | 'qi-regen'
  | 'death-save'
  | 'see-through'
  | 'jinguzhou-link'
  /** 铜头铁臂：物理（无元素）伤害减免 */
  | 'physical-reduce'
  /** 天蓬水战/流沙水将：水域战斗攻防加成 */
  | 'water-battle';

export type PassiveGroup = 'equipment' | 'divine';

/** 被动 loadout 条目：每场只包含实际在场且 approved 的被动。 */
export interface PassiveLoadoutEntry {
  entryId: string;
  holderId: string;
  group: PassiveGroup;
}

/** 某个被动的数值来源（仅归因，不复制/重算规则）。 */
export interface PassiveSourceRef {
  entryId: string;
  value: number;
}

/**
 * 单个持有人的被动来源映射：
 * - 数值聚合规则仍由 combat.ts/systems.ts 负责，本结构只记录「谁贡献了哪个来源」；
 * - 同一元素可由多个被动叠到相同上限，elementReduce 会保留并列来源；
 * - 未生效的字段保持为空数组/空对象，不伪造归因。
 */
export interface PassiveSourceMap {
  atkFlat: PassiveSourceRef[];
  defFlat: PassiveSourceRef[];
  magFlat: PassiveSourceRef[];
  mdefFlat: PassiveSourceRef[];
  spdFlat: PassiveSourceRef[];
  mpFlat: PassiveSourceRef[];
  hpPct: PassiveSourceRef[];
  ignoreDefPct: PassiveSourceRef[];
  comboDamagePct: PassiveSourceRef[];
  dmgVsDemonPct: PassiveSourceRef[];
  qiRegenPct: PassiveSourceRef[];
  mpRegenPct: PassiveSourceRef[];
  /** 物理（无元素）伤害减免来源（铜头铁臂）。 */
  physicalReduce: PassiveSourceRef[];
  /** 水域战斗攻防加成来源（天蓬水战/流沙水将）；value 为 atkPct 与 dmgTakenPct 中较大者，仅作条目归因。 */
  waterBattle: PassiveSourceRef[];
  /** 元素 → 实际取得该减免上限的来源（当前为避火/避水）。 */
  elementReduce: Record<string, PassiveSourceRef[]>;
  /** 元素 → 提供该免疫的来源 entryId 列表（当前为定风丹）。 */
  immuneTo: Record<string, string[]>;
  /** 单值归因：与规则中「只取首个」/单来源语义一致。 */
  deathSave?: string;
  firstStrike?: string;
  seeThrough?: string;
  bindJinguzhou?: string;
}

/**
 * 可挂到 CombatEvent 上的被动归因（只加元数据，不新增事件）。
 * amount 约定：
 * - element-reduce：减免比例（如 0.5）；
 * - combo-bonus：连对伤害加成比例（如 0.15）；
 * - qi-regen：本次实际回复的气；
 * - death-save：本次实际回复的气血；
 * - element-immune：不设置（免疫不产生伤害量）。
 */
export interface PassiveTriggerRef {
  entryId: string;
  on: PassiveTriggerOn;
  holderId: string;
  reason: PassiveTriggerReason;
  element?: string;
  amount?: number;
}

/** 创建字段完整、彼此独立的空来源映射。 */
export function createEmptyPassiveSourceMap(): PassiveSourceMap {
  return {
    atkFlat: [],
    defFlat: [],
    magFlat: [],
    mdefFlat: [],
    spdFlat: [],
    mpFlat: [],
    hpPct: [],
    ignoreDefPct: [],
    comboDamagePct: [],
    dmgVsDemonPct: [],
    qiRegenPct: [],
    mpRegenPct: [],
    physicalReduce: [],
    waterBattle: [],
    elementReduce: {},
    immuneTo: {},
  };
}
