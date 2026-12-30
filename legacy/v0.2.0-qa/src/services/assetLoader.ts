import Phaser from 'phaser';

/**
 * Phaser 侧的素材按需加载：任一文件缺失/损坏都会触发回退并 console.warn，
 * 全部流程不受影响；返回成功加载的纹理 key 集合。独立成模块以避免
 * 纯规则模块（assetMap.ts）依赖 Phaser，保证可在 node 环境单测。
 */

export interface AssetEntry {
  key: string;
  path: string;
}

export function loadAssetsWithFallback(scene: Phaser.Scene, entries: AssetEntry[]): Promise<Set<string>> {
  const loader = scene.load;
  const pending = entries.filter((entry) => entry.path && !scene.textures.exists(entry.key));
  if (pending.length === 0) {
    return Promise.resolve(
      new Set(entries.filter((entry) => scene.textures.exists(entry.key)).map((entry) => entry.key)),
    );
  }
  return new Promise((resolve) => {
    const loaded = new Set<string>();
    const onFileError = (file: Phaser.Loader.File): void => {
      console.warn(`[西行问道] 素材缺失，已回退程序化占位：${file.url}`);
    };
    const onComplete = (): void => {
      loader.off(Phaser.Loader.Events.FILE_LOAD_ERROR, onFileError);
      loader.off(Phaser.Loader.Events.COMPLETE, onComplete);
      for (const entry of pending) {
        if (scene.textures.exists(entry.key)) loaded.add(entry.key);
      }
      resolve(loaded);
    };
    loader.on(Phaser.Loader.Events.FILE_LOAD_ERROR, onFileError);
    loader.once(Phaser.Loader.Events.COMPLETE, onComplete);
    for (const entry of pending) {
      loader.image(entry.key, entry.path);
    }
    loader.start();
  });
}

/** 单张可选素材：加载成功返回纹理 key，失败返回 null（回退程序化占位）。 */
export async function loadOptionalTexture(
  scene: Phaser.Scene,
  key: string,
  url: string | null,
): Promise<string | null> {
  if (!url) return null;
  const loaded = await loadAssetsWithFallback(scene, [{ key, path: url }]);
  return loaded.has(key) ? key : null;
}
