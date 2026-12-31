import type { QuestionBank } from '../data/questionBank';
import type { AccountService } from '../services/account';
import type { SaveStore } from '../services/saveStore';

export interface GameRuntime {
  bank: QuestionBank | null;
  saveStore: SaveStore | null;
  /** Boot 在创建 saveStore 后立即创建并 initialize()；运行期非 null（仅题库错误页可能尚未创建）。 */
  account: AccountService | null;
  bootedAt: number | null;
}

/** 极简运行时容器：Boot 写入，场景与调试快照只读访问。 */
export const runtime: GameRuntime = {
  bank: null,
  saveStore: null,
  account: null,
  bootedAt: null,
};
