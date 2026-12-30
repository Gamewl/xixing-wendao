import type { QuestionBank } from '../data/questionBank';
import type { SaveStore } from '../services/saveStore';

export interface GameRuntime {
  bank: QuestionBank | null;
  saveStore: SaveStore | null;
  bootedAt: number | null;
}

/** 极简运行时容器：Boot 写入，场景与调试快照只读访问。 */
export const runtime: GameRuntime = {
  bank: null,
  saveStore: null,
  bootedAt: null,
};
