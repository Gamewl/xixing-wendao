import { expect, type Page } from '@playwright/test';
import type { Difficulty } from '../../src/data/types';
import type { SaveDataV3 } from '../../src/domain/rpg/progress';

/** E2E 用：在浏览器页面内调用同源 /api（共享页面 Cookie，经 Vite 代理到测试 API）。 */
export async function apiOnPage<T = unknown>(
  page: Page,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const result = await page.evaluate(
    async ({ m, p, b }) => {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (m !== 'GET') headers['X-Requested-With'] = 'xixing-wendao';
      if (b !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(p, {
        method: m,
        credentials: 'same-origin',
        headers,
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      const text = await response.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: response.status, data };
    },
    { m: method, p: path, b: body },
  );
  return result as { status: number; data: T };
}

let nameSeq = 0;

/** 生成合法且本次运行唯一的用户名（字母/数字/下划线，2–20 字符）。 */
export function uniqueUsername(prefix = 'e2e'): string {
  nameSeq += 1;
  const stamp = Date.now().toString(36).slice(-5);
  return `${prefix}_${stamp}${nameSeq}`.slice(0, 20);
}

export const E2E_PASSWORD = 'e2e-pass-12345';

export interface ApiSessionUser {
  id: string;
  username: string;
  nickname: string;
  rankingVisible: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ApiSession {
  user: ApiSessionUser;
  save: SaveDataV3;
  revision: number;
  syncedAt: string;
}

/** 直接在当前页面上下文注册（设置 Cookie）；调用后需 reload 才会让客户端账号服务接管会话。 */
export async function registerOnPage(
  page: Page,
  input: { username: string; nickname: string; password?: string },
): Promise<ApiSession> {
  const result = await apiOnPage<ApiSession>(page, 'POST', '/api/auth/register', {
    username: input.username,
    nickname: input.nickname,
    password: input.password ?? E2E_PASSWORD,
  });
  expect(result.status, `注册失败：${JSON.stringify(result.data)}`).toBe(201);
  return result.data;
}

export async function uploadSaveOnPage(page: Page, save: SaveDataV3): Promise<{ save: SaveDataV3; revision: number }> {
  const result = await apiOnPage<{ save: SaveDataV3; revision: number }>(page, 'PUT', '/api/save', { save });
  expect(result.status, `上传存档失败：${JSON.stringify(result.data)}`).toBe(200);
  return result.data;
}

export async function getSessionOnPage(page: Page): Promise<{ status: number; data: ApiSession | null }> {
  const result = await apiOnPage<ApiSession | { error?: unknown }>(page, 'GET', '/api/auth/session');
  return { status: result.status, data: result.status === 200 ? (result.data as ApiSession) : null };
}

export interface SaveSeed {
  cleared: Record<string, Difficulty[]>;
  bestEval: Record<string, Partial<Record<Difficulty, number>>>;
  exp?: number;
  lingshi?: number;
  jingwen?: number;
}

/** 构造一份可供服务器校验的 v3 存档（派生字段由服务器重算）。 */
export function makeSaveV3(seed: SaveSeed): SaveDataV3 {
  return {
    schemaVersion: 3,
    exp: seed.exp ?? 0,
    playerLevel: 1,
    unlockedNan: 1,
    cleared: seed.cleared,
    perfect: [],
    honor: 0,
    inventory: { lingshi: seed.lingshi ?? 0, jingwen: seed.jingwen ?? 0 },
    bestEval: seed.bestEval,
    finaleSeen: false,
    updatedAt: null,
  };
}

const ALL_DIFFICULTIES: Difficulty[] = ['基础', '困难', '地狱'];

/**
 * 构造连续前缀进度的存档：
 * - throughNan 关全部三档通关，基础 5★、困难 5★、地狱 starForHard；
 * - 用于可在真实榜单中稳定占据前列，避免依赖其他测试留下的账号。
 */
export function makeStreakSave(throughNan: number, starForHard = 5): SaveDataV3 {
  const cleared: Record<string, Difficulty[]> = {};
  const bestEval: Record<string, Partial<Record<Difficulty, number>>> = {};
  for (let nan = 1; nan <= throughNan; nan += 1) {
    cleared[String(nan)] = [...ALL_DIFFICULTIES];
    bestEval[String(nan)] = { 基础: 5, 困难: 5, 地狱: starForHard };
  }
  return makeSaveV3({
    cleared,
    bestEval,
    exp: throughNan * 60,
    lingshi: throughNan * 20,
    jingwen: throughNan,
  });
}
