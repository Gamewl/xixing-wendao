import { describe, expect, it } from 'vitest';
import {
  createAnimator,
  drainQueue,
  enqueueActionStep,
  enqueueEventSteps,
  planActionStep,
  planEventStep,
  validateAnimConfig,
  type AnimConfig,
} from '../../../src/domain/rpg/animator';
import type { CombatEvent } from '../../../src/domain/rpg/combat';
import animsConfig from '../../../config/anims.json';

function fail(message: string): never {
  throw new Error(message);
}

describe('战斗演出规划（M4 纯逻辑）', () => {
  it('事件 → 步骤映射：hit/damage→shake、critical→spark、heal→rise、ko→fade；未知事件返回 null', () => {
    const config = animsConfig as unknown as AnimConfig;
    const hit: CombatEvent = { type: 'hit', actorId: 'a', targetId: 'e1', amount: 5 };
    expect(planEventStep(hit, config)?.step).toBe('shake');
    expect(planEventStep({ type: 'critical', targetId: 'e1' }, config)?.step).toBe('spark');
    expect(planEventStep({ type: 'heal', targetId: 'tang' }, config)?.step).toBe('rise');
    expect(planEventStep({ type: 'ko', targetId: 'e1' }, config)?.step).toBe('fade');
    expect(planEventStep({ type: 'info', text: 'x' }, config)).toBeNull();
    expect(planEventStep(hit, config)?.targetId).toBe('e1');
  });

  it('行动 → 起手步骤：攻击突进、技能/法宝火花、神通变化、防御守护', () => {
    const config = animsConfig as unknown as AnimConfig;
    expect(planActionStep('attack', 'wukong', config)?.step).toBe('lunge');
    expect(planActionStep('skill', 'wukong', config)?.step).toBe('spark');
    expect(planActionStep('artifact', 'wukong', config)?.step).toBe('spark');
    expect(planActionStep('divine', 'wukong', config)?.step).toBe('transform');
    expect(planActionStep('defend', 'tang', config)?.step).toBe('guard');
    expect(planActionStep('flee', 'tang', config)?.step).toBe('fade');
  });

  it('快速战斗：事件步骤与行动起手全部跳过，队列为空', () => {
    const config = animsConfig as unknown as AnimConfig;
    const animator = createAnimator(true);
    enqueueEventSteps(animator, [{ type: 'hit', targetId: 'e1' }, { type: 'critical', targetId: 'e1' }], config);
    enqueueActionStep(animator, 'attack', 'wukong', config);
    expect(animator.queue).toHaveLength(0);
    expect(drainQueue(animator)).toHaveLength(0);
  });

  it('普通模式：事件入队并 drain 清空', () => {
    const config = animsConfig as unknown as AnimConfig;
    const animator = createAnimator(false);
    enqueueEventSteps(animator, [{ type: 'hit', targetId: 'e1' }, { type: 'heal', targetId: 'tang' }], config);
    enqueueActionStep(animator, 'skill', 'wukong', config);
    const steps = drainQueue(animator);
    expect(steps.map((s) => s.step)).toEqual(['shake', 'rise', 'spark']);
    expect(animator.queue).toHaveLength(0);
  });

  it('配置校验：真实配置通过；引用缺失步骤/非法 duration 被拦截', () => {
    expect(() => validateAnimConfig(animsConfig, fail)).not.toThrow();
    const broken = { ...animsConfig, events: { ...animsConfig.events, hit: '不存在' } };
    expect(() => validateAnimConfig(broken, fail)).toThrow(/未定义步骤/);
    const badDuration = {
      ...animsConfig,
      steps: { ...animsConfig.steps, lunge: { ...animsConfig.steps.lunge, duration: 0 } },
    };
    expect(() => validateAnimConfig(badDuration, fail)).toThrow(/duration/);
  });
});
