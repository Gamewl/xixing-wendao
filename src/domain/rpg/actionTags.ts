import type { Question } from '../../data/questionBank';

/**
 * 行动标签管线（v0.3.0 M3）：
 * - 设计文档 §6：题目类型随行动标签（攻击/技能/法宝/神通/防守/识破）抽取；
 * - 优先透传精编题库的原生 actionTag（内容团队后续标注后自动生效，无需改代码）；
 * - 原生未标注时按「关键词规则 → 稳定哈希兜底」确定性推导（同一题永远同一标签）；
 * - 推导规则属候选口径，待内容负责人审核；审核通过后应转为题库原生字段并留修订记录。
 */

export const ACTION_TAGS = ['attack', 'skill', 'artifact', 'divine', 'defense', 'see-through'] as const;
export type ActionTag = (typeof ACTION_TAGS)[number];

export function isActionTag(value: unknown): value is ActionTag {
  return typeof value === 'string' && (ACTION_TAGS as readonly string[]).includes(value);
}

const KEYWORD_RULES: { tag: ActionTag; words: string[] }[] = [
  { tag: 'divine', words: ['神通', '法天象地', '定身', '筋斗', '觔斗', '毫毛', '分身', '七十二变', '三十六变', '三头六臂', '火眼金睛'] },
  { tag: 'see-through', words: ['识破', '真假', '伪装', '现形', '照妖', '原形', '本相', '假扮', '冒充', '假猴', '分辨'] },
  { tag: 'artifact', words: ['法宝', '宝贝', '葫芦', '净瓶', '金刚琢', '芭蕉扇', '紫金铃', '人种袋', '金铙', '幌金绳', '收兵'] },
  { tag: 'skill', words: ['技能', '武艺', '棒法', '钉钯', '耙', '宝杖', '锡杖', '刀法', '枪法', '拳法'] },
  { tag: 'defense', words: ['防守', '抵挡', '格挡', '防御', '护体', '躲避', '护身', '招架', '避火诀', '避水诀'] },
];

/** 稳定字符串哈希（FNV-1a），保证同一题跨会话推导一致。 */
function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** 哈希兜底分布权重（无关键词命中时按权重分配，保证各标签题池非空）。 */
const HASH_FALLBACK_WEIGHTS: { tag: ActionTag; weight: number }[] = [
  { tag: 'attack', weight: 30 },
  { tag: 'defense', weight: 20 },
  { tag: 'skill', weight: 15 },
  { tag: 'artifact', weight: 15 },
  { tag: 'divine', weight: 15 },
  { tag: 'see-through', weight: 5 },
];
const TOTAL_WEIGHT = HASH_FALLBACK_WEIGHTS.reduce((sum, item) => sum + item.weight, 0);

export function actionTagFor(question: Question): ActionTag {
  if (isActionTag(question.actionTag)) return question.actionTag;
  const haystack = `${question.tag} ${question.stem} ${question.analysis}`;
  for (const rule of KEYWORD_RULES) {
    if (rule.words.some((word) => haystack.includes(word))) return rule.tag;
  }
  const bucket = stableHash(`${question.id}:${question.nan}`) % TOTAL_WEIGHT;
  let cursor = 0;
  for (const item of HASH_FALLBACK_WEIGHTS) {
    cursor += item.weight;
    if (bucket < cursor) return item.tag;
  }
  return 'attack';
}

/** 行动/判定 → 题目标签（道具复用攻击题池；防守判定与防御姿态共用防守池）。 */
export function tagForActionKind(kind: string): ActionTag {
  switch (kind) {
    case 'skill':
      return 'skill';
    case 'artifact':
      return 'artifact';
    case 'divine':
      return 'divine';
    case 'defend':
    case 'defense':
      return 'defense';
    case 'see-through':
      return 'see-through';
    default:
      return 'attack';
  }
}
