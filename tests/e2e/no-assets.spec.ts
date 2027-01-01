import { expect, test } from '@playwright/test';
import {
  SAVE_KEY,
  collectErrors,
  fightToEnd,
  gotoCombat,
  readStoredSave,
} from './helpers';

/**
 * M4 验收：有/无素材两态全流程通过。
 * 本文件验证「无素材态」——拦截并中止全部 assets 请求（立绘/背景/音频全部 404/abort），
 * 游戏必须走程序化回退完成整场战斗并正常写档，且无页面级异常。
 */
test.describe('无素材两态（M4 验收）', () => {
  test('k · 断掉全部素材请求：战斗直达可打、胜利写档、无页面级异常', async ({ page }) => {
    await page.route('**/assets/**', (route) => route.abort());
    const collector = collectErrors(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.evaluate((key) => window.localStorage.removeItem(key), SAVE_KEY);
    await gotoCombat(page, 1, '基础');
    const result = await fightToEnd(page, { correct: true, defense: 'skip' });
    expect(result.combat?.result, '无素材态战斗应仍可胜利').toBe('victory');
    // issue #1：无素材时动作/特效走程序化像素回退、音效静默降级；演出计划仍应完整且无 fallback。
    expect(result.combat?.presentationBusy).toBe(false);
    expect(result.combat?.lastPlan?.kind).toBe('end');
    expect(result.combat?.lastPlan?.fallback).toBe(false);
    expect(result.combat?.sfxLog.length).toBeGreaterThan(0);
    const stored = await readStoredSave(page);
    expect(stored?.schemaVersion).toBe(3);
    expect((stored?.cleared as Record<string, string[]> | undefined)?.['1']).toContain('基础');
    const pageErrors = collector.errors.filter((entry) => entry.includes('[pageerror]'));
    expect(pageErrors, '无素材态不应有页面级异常').toEqual([]);
  });
});
