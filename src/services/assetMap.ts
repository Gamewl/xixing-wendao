import { ASSET_MAP_CONFIG } from '../config/gameConfig';
import type { AssetMapConfig, TreasureAnimationDef } from '../config/gameConfig';
import { validateAssetMap } from './configValidation';

/**
 * 素材映射与兜底管线：
 * - 素材只作视觉展示，不参与评分、解锁与存档；
 * - 角色名经别名映射（如来→如来佛祖、观音→观音菩萨等）再查表；
 * - 映射缺失/文件缺失/加载失败一律回退程序化占位并 console.warn，绝不抛错阻塞流程；
 * - 资源目录为 assets/（Vite publicDir），构建后直接按相对路径提供。
 */

export interface AssetLookup {
  resolveCharacterAlias(name: string): string;
  /** 别名展开后的角色名列表（多目标别名展开为多个；未配置别名时返回原名）。 */
  resolveCharacterNames(name: string): string[];
  characterPath(name: string): string | null;
  /** 该 token 展开后实际存在的立绘路径（最多 maxCount 个）。 */
  characterPaths(name: string, maxCount?: number): string[];
  /** 变化形态参战立绘路径（asset_map.formSprites）；未映射返回 null。 */
  formSpritePath(formId: string): string | null;
  scenePath(groupOrdinal: string): string | null;
  iconPath(id: string): string | null;
  bannerPath(groupOrdinal: string): string | null;
  menuBackgroundPath(): string | null;
  /** 打斗特效独立素材（asset_map.fx）路径；未映射返回 null → 程序化像素回退。 */
  fxPath(key: string): string | null;
  fxKeys(): string[];
  /** 宝物动态立绘映射（asset_map.treasureAnimations）；未映射返回 null。 */
  treasureAnimation(id: string): TreasureAnimationDef | null;
  /** 宝物动态立绘序列帧相对路径（相对 assets/ 根）；未映射返回 null。 */
  treasureAnimationPath(id: string): string | null;
  treasureAnimationIds(): string[];
}

export function createAssetLookup(config: AssetMapConfig = ASSET_MAP_CONFIG): AssetLookup {
  validateAssetMap(config);
  const resolveNames = (name: string): string[] => {
    const trimmed = name.trim();
    const mapped = config.characterAliases[trimmed];
    if (mapped === undefined) return [trimmed];
    const targets = Array.isArray(mapped) ? mapped : [mapped];
    return targets.map((target) => target.trim()).filter((target) => target.length > 0);
  };
  return {
    resolveCharacterAlias: (name) => resolveNames(name)[0] ?? name.trim(),
    resolveCharacterNames: resolveNames,
    characterPath: (name) => {
      const paths = resolveNames(name)
        .map((target) => config.characters[target])
        .filter((path): path is string => typeof path === 'string');
      return paths[0] ?? null;
    },
    characterPaths: (name, maxCount = 2) =>
      resolveNames(name)
        .map((target) => config.characters[target])
        .filter((path): path is string => typeof path === 'string')
        .slice(0, maxCount),
    formSpritePath: (formId) => config.formSprites?.[formId] ?? null,
    scenePath: (groupOrdinal) => config.scenes[groupOrdinal] ?? null,
    iconPath: (id) => config.icons[id] ?? null,
    bannerPath: (groupOrdinal) => config.banners[groupOrdinal] ?? null,
    menuBackgroundPath: () => config.menuBackground,
    fxPath: (key) => config.fx?.[key] ?? null,
    fxKeys: () => Object.keys(config.fx ?? {}),
    treasureAnimation: (id) => config.treasureAnimations?.[id] ?? null,
    treasureAnimationPath: (id) => config.treasureAnimations?.[id]?.sheet ?? null,
    treasureAnimationIds: () => Object.keys(config.treasureAnimations ?? {}),
  };
}

export const assetLookup: AssetLookup = createAssetLookup();

/** 相对路径 → 运行时可请求 URL（兼容 base './' 部署）。 */
export function resolveAssetUrl(path: string): string {
  const base = (import.meta.env.BASE_URL ?? './').replace(/\/?$/, '/');
  return base + path.replace(/^\/+/, '');
}

/** 关卡 characters 字段（顿号/逗号分隔）→ 角色名数组。 */
export function splitCharacterNames(characters: string): string[] {
  return characters
    .split(/[、,，;；/\\\s]+/)
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

/** 该关关键人物（经别名映射）的立绘 URL；缺失返回 null → 回退程序化占位。 */
export function characterPortraitUrls(characters: string, lookup: AssetLookup = assetLookup): string[] {
  return splitCharacterNames(characters)
    .flatMap((name) => lookup.characterPaths(name, 2))
    .slice(0, 2)
    .map((path) => resolveAssetUrl(path));
}

/** 按人物名数组取立绘 URL（保留前 maxCount 个实际存在的素材）。 */
export function portraitUrlsForNames(names: readonly string[], maxCount = 2): string[] {
  return names
    .flatMap((name) => assetLookup.characterPaths(name, maxCount))
    .slice(0, maxCount)
    .map((path) => resolveAssetUrl(path));
}
