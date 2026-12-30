import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ASSET_MAP_CONFIG } from '../../src/config/gameConfig';
import {
  characterPortraitUrls,
  createAssetLookup,
  resolveAssetUrl,
  splitCharacterNames,
} from '../../src/services/assetMap';

const root = process.cwd();
const lookup = createAssetLookup();

describe('素材映射与兜底', () => {
  it('asset_map 中声明的全部素材路径在 assets/ 下实际存在（落盘对账）', () => {
    const missing: string[] = [];
    const check = (rel: string, where: string): void => {
      const full = path.join(root, 'assets', rel);
      if (!fs.existsSync(full)) missing.push(`${where}: ${rel}`);
    };
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.characters)) check(rel, `characters.${key}`);
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.scenes)) check(rel, `scenes.${key}`);
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.icons)) check(rel, `icons.${key}`);
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.banners)) check(rel, `banners.${key}`);
    if (ASSET_MAP_CONFIG.menuBackground) check(ASSET_MAP_CONFIG.menuBackground, 'menuBackground');
    expect(missing).toEqual([]);
    expect(Object.keys(ASSET_MAP_CONFIG.characters)).toHaveLength(71);
    expect(Object.keys(ASSET_MAP_CONFIG.icons).length).toBeGreaterThanOrEqual(40);
  });

  it('别名解析：如来→如来佛祖、观音→观音菩萨、多目标别名展开并截取', () => {
    expect(lookup.resolveCharacterAlias('如来')).toBe('如来佛祖');
    expect(lookup.characterPath('观音')).toContain('观音菩萨');
    expect(lookup.characterPath('金角银角')).toBeTruthy();
    expect(lookup.characterPaths('金角银角', 2)).toHaveLength(2);
    expect(lookup.characterPaths('蜘蛛精', 2)).toHaveLength(2);
    expect(lookup.characterPaths('蜘蛛精', 99).length).toBeLessThanOrEqual(7);
    expect(lookup.characterPath('红孩儿')).toBeNull();
    expect(lookup.characterPaths('阿傩伽叶', 2)).toHaveLength(2);
  });

  it('characterPortraitUrls：按 characters 字段取前 1–2 个实际存在的立绘 URL', () => {
    const urls = characterPortraitUrls('金蝉子/如来佛祖/乌巢禅师');
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('金蝉子');
    expect(urls[1]).toContain('如来佛祖');
    const none = characterPortraitUrls('红孩儿/九头虫');
    expect(none).toEqual([]);
  });

  it('resolveAssetUrl 返回可请求的相对 URL，不包含 .. 或绝对根路径', () => {
    const url = resolveAssetUrl('chars/孙悟空_像素_404x640.png');
    expect(url).toContain('chars/孙悟空');
    expect(url).not.toContain('..');
    expect(url).not.toContain('://');
    expect(url.endsWith('chars/孙悟空_像素_404x640.png')).toBe(true);
  });

  it('splitCharacterNames 支持顿号/逗号/空白分隔并去空', () => {
    expect(splitCharacterNames('唐僧、孙悟空, 猪八戒')).toEqual(['唐僧', '孙悟空', '猪八戒']);
    expect(splitCharacterNames('')).toEqual([]);
    expect(splitCharacterNames('白骨精/白龙马')).toEqual(['白骨精', '白龙马']);
  });

  it('别名指向的键都有对应素材文件（别名引用完整性）', () => {
    for (const [aliasKey, targets] of Object.entries(ASSET_MAP_CONFIG.characterAliases)) {
      const list = Array.isArray(targets) ? targets : [targets];
      expect(list.length).toBeGreaterThan(0);
      for (const target of list) {
        expect(ASSET_MAP_CONFIG.characters[target] ?? null, `别名 ${aliasKey} → ${target} 缺失素材`).not.toBeNull();
      }
    }
  });
});
