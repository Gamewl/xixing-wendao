import Phaser from 'phaser';
import { TEX } from './art';

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

export interface MoteOptions {
  count?: number;
  seed?: number;
  tint?: number;
  minY?: number;
  maxY?: number;
  alpha?: number;
  blend?: Phaser.BlendModes;
}

/** 悬浮金尘：低对比、慢速上升，给静态画面一点呼吸感（非写实粒子）。 */
export function addMotes(scene: Phaser.Scene, options: MoteOptions = {}): void {
  const {
    count = 18,
    seed = 20261229,
    tint = 0xffd77a,
    minY = 200,
    maxY = 1140,
    alpha = 0.36,
    blend = Phaser.BlendModes.ADD,
  } = options;
  const rnd = makeRng(seed);
  for (let i = 0; i < count; i += 1) {
    const x = 26 + rnd() * 668;
    const y = minY + rnd() * (maxY - minY);
    const baseAlpha = alpha * (0.35 + rnd() * 0.75);
    const scale = 0.045 + rnd() * 0.13;
    const mote = scene.add
      .image(x, y, TEX.glow)
      .setTint(i % 5 === 0 ? 0xffb37a : tint)
      .setAlpha(baseAlpha)
      .setScale(scale)
      .setBlendMode(blend);
    scene.tweens.add({
      targets: mote,
      y: y - 45 - rnd() * 115,
      x: x + (rnd() - 0.5) * 62,
      alpha: baseAlpha * 0.15,
      duration: 3400 + rnd() * 4200,
      delay: rnd() * 3200,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
  }
}

export interface MistOptions {
  y: number;
  alpha?: number;
  tint?: number;
  drift?: number;
  duration?: number;
  blend?: Phaser.BlendModes;
}

/** 缓慢漂移的雾带（使用程序化柔和纹理）。 */
export function addMist(scene: Phaser.Scene, options: MistOptions): Phaser.GameObjects.Image {
  const {
    y,
    alpha = 0.18,
    tint = 0xaecbe0,
    drift = 34,
    duration = 9000,
    blend = Phaser.BlendModes.SCREEN,
  } = options;
  const mist = scene.add.image(360, y, TEX.mist).setTint(tint).setAlpha(alpha).setBlendMode(blend);
  scene.tweens.add({
    targets: mist,
    x: 360 + (options.drift && options.drift < 0 ? -drift : drift),
    duration,
    yoyo: true,
    repeat: -1,
    ease: 'Sine.easeInOut',
  });
  return mist;
}
