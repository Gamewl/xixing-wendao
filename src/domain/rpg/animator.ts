import type { ActionKind, CombatEvent } from './combat';

/**
 * 战斗演出规划（v0.3.0 M4，纯逻辑）：
 * - 输入战斗事件与动画配置，输出演出步骤序列（纯数据，可单测）；
 * - 场景层按步骤播放 tween/粒子，素材缺失或步骤未知时程序化兜底；
 * - 快速战斗开启时只保留关键提示（popup），其余步骤全部跳过。
 */

export interface AnimStepDef {
  kind: 'tween' | 'particles' | 'popup';
  motion: string;
  distance?: number;
  amplitude?: number;
  duration: number;
  yoyo?: boolean;
  flash?: string;
  count?: number;
  color?: string;
  scale?: number;
  alpha?: number;
  sfx: string | null;
}

export interface AnimConfig {
  version: number;
  actions: Partial<Record<ActionKind | 'defend' | 'flee', string>>;
  events: Partial<Record<CombatEvent['type'], string>>;
  steps: Record<string, AnimStepDef>;
  fastCombat: { skipAllSteps: boolean; keep: string[] };
}

export interface PlannedStep {
  /** 步骤名（对应 steps 定义） */
  step: string;
  targetId?: string;
  actorId?: string;
  /** 提示文字（popup 步骤） */
  text?: string;
  spec: AnimStepDef;
  eventType: CombatEvent['type'];
}

export function planEventStep(
  event: CombatEvent,
  config: AnimConfig,
): PlannedStep | null {
  const stepName = config.events[event.type];
  if (!stepName) return null;
  const spec = config.steps[stepName];
  if (!spec) return null;
  return {
    step: stepName,
    targetId: event.targetId,
    actorId: event.actorId,
    text: event.text,
    spec,
    eventType: event.type,
  };
}

/** 我方行动起手：按行动类型取对应演出步骤（答对后的命中/伤害事件另行规划）。 */
export function planActionStep(
  kind: ActionKind,
  actorId: string,
  config: AnimConfig,
): PlannedStep | null {
  const stepName = config.actions[kind];
  if (!stepName) return null;
  const spec = config.steps[stepName];
  if (!spec) return null;
  return { step: stepName, actorId, spec, eventType: 'action-start' };
}

export interface AnimatorState {
  queue: PlannedStep[];
  fastCombat: boolean;
}

export function createAnimator(fastCombat = false): AnimatorState {
  return { queue: [], fastCombat };
}

/** 将一批战斗事件规划为步骤并入队（快速战斗只保留 popup 提示）。 */
export function enqueueEventSteps(
  animator: AnimatorState,
  events: readonly CombatEvent[],
  config: AnimConfig,
): void {
  for (const event of events) {
    const planned = planEventStep(event, config);
    if (!planned) continue;
    if (animator.fastCombat && !config.fastCombat.keep.includes(planned.step)) continue;
    animator.queue.push(planned);
  }
}

export function enqueueActionStep(
  animator: AnimatorState,
  kind: ActionKind,
  actorId: string,
  config: AnimConfig,
): void {
  if (animator.fastCombat) return;
  const planned = planActionStep(kind, actorId, config);
  if (planned) animator.queue.push(planned);
}

export function drainQueue(animator: AnimatorState): PlannedStep[] {
  const steps = animator.queue;
  animator.queue = [];
  return steps;
}

/** 校验动画配置：actions/events 引用的步骤必须存在；step 参数合法。 */
export function validateAnimConfig(config: unknown, fail: (message: string) => never): void {
  if (!config || typeof config !== 'object') fail('anims 配置缺失');
  const raw = config as Partial<AnimConfig>;
  if (!raw.steps || typeof raw.steps !== 'object') fail('anims.steps 缺失');
  const referenced = new Set<string>([...Object.values(raw.actions ?? {}), ...Object.values(raw.events ?? {})]);
  for (const name of referenced) {
    if (!raw.steps[name]) fail(`anims 引用了未定义步骤：${name}`);
  }
  for (const [name, step] of Object.entries(raw.steps)) {
    if (!step || typeof step !== 'object') fail(`anims.steps.${name} 非法`);
    const s = step as Partial<AnimStepDef>;
    if (!['tween', 'particles', 'popup'].includes(s.kind ?? '')) fail(`anims.steps.${name}.kind 非法`);
    if (typeof s.motion !== 'string' || !s.motion) fail(`anims.steps.${name}.motion 非法`);
    if (typeof s.duration !== 'number' || s.duration <= 0 || s.duration > 3000) {
      fail(`anims.steps.${name}.duration 必须为 1–3000`);
    }
  }
  const fast = raw.fastCombat;
  if (!fast || typeof fast.skipAllSteps !== 'boolean' || !Array.isArray(fast.keep)) {
    fail('anims.fastCombat 非法');
  }
}
