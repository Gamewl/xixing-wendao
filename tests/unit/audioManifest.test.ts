import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import audioManifest from '../../config/audio_manifest.json';
import { validateAudioManifest } from '../../src/services/configValidation';

const root = process.cwd();

function exists(rel: string): boolean {
  return fs.existsSync(path.join(root, 'assets', rel));
}

describe('音频清单与落盘对账', () => {
  it('清单结构通过启动校验', () => {
    expect(() => validateAudioManifest(audioManifest)).not.toThrow();
  });

  it('9 首 BGM 全部注册且 ogg/mp3 文件落盘', () => {
    const bgm = audioManifest.bgm as Record<string, { ogg: string; mp3: string }>;
    expect(Object.keys(bgm)).toHaveLength(9);
    for (const [id, entry] of Object.entries(bgm)) {
      expect(exists(entry.ogg), `bgm.${id}.ogg 缺失`).toBe(true);
      expect(exists(entry.mp3), `bgm.${id}.mp3 缺失`).toBe(true);
    }
    for (const id of ['menu', 'map', 'brief', 'battle', 'boss', 'victory', 'defeat', 'training', 'finale']) {
      expect(bgm[id], `缺少 BGM：${id}`).toBeTruthy();
    }
  });

  it('音频精灵 38 帧（语义 id 齐全）且 ogg/mp3 落盘', () => {
    const sprite = audioManifest.sprite as { ogg: string; mp3: string; frames: Record<string, { start: number; end: number }> };
    expect(Object.keys(sprite.frames)).toHaveLength(38);
    expect(exists(sprite.ogg)).toBe(true);
    expect(exists(sprite.mp3)).toBe(true);
    for (const id of ['ui-click', 'combat-staff', 'combat-miss', 'combat-crit', 'combat-block', 'enemy-turn', 'enemy-hit', 'enemy-dispel', 'sys-victory', 'sys-fail', 'sys-finale-bell', 'enemy-tang-alert']) {
      expect(sprite.frames[id], `缺少精灵帧：${id}`).toBeTruthy();
    }
    for (const [id, frame] of Object.entries(sprite.frames)) {
      expect(frame.end, `帧 ${id} 区间非法`).toBeGreaterThan(frame.start);
    }
  });

  it('8 个 Boss 登场/咆哮独立音效（16 条）全部落盘', () => {
    const sfx = audioManifest.sfx as Record<string, { ogg: string; mp3: string }>;
    expect(Object.keys(sfx)).toHaveLength(16);
    for (const [id, entry] of Object.entries(sfx)) {
      expect(exists(entry.ogg), `sfx.${id}.ogg 缺失`).toBe(true);
      expect(exists(entry.mp3), `sfx.${id}.mp3 缺失`).toBe(true);
    }
    for (const boss of ['baigu', 'qingniu', 'liuer', 'niumo', 'qingshi', 'baixiang', 'dapeng', 'huangfeng']) {
      expect(sfx[`boss-${boss}-enter`], `缺少 ${boss} 登场音效`).toBeTruthy();
      expect(sfx[`boss-${boss}-roar`], `缺少 ${boss} 咆哮音效`).toBeTruthy();
    }
  });

  it('授权信息如实标注（待复核，不上线前需签核）', () => {
    const license = audioManifest.license as { status: string; source: string; registry: string };
    expect(license.source).toContain('AI 生成');
    expect(license.status).toBe('待复核');
    expect(fs.existsSync(path.join(root, license.registry))).toBe(true);
  });
});
