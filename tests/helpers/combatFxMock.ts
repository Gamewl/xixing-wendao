/**
 * combatFx 单测用的最小 Phaser.Scene 替身（Node 环境，无需 jsdom / 新依赖）。
 *
 * 只实现 src/ui/combatFx.ts 实际调用的表面：
 * - sys.settings.status（4/5 可运行）
 * - add.image / add.text（记录图元属性，支持 failImageAt / failTextAt 异常注入）
 * - tweens.add（记录 config，支持 stop/remove/isDestroyed 与自然 complete()）
 * - textures（exists/get/createCanvas/remove；createCanvas 仅模拟像素写入）
 * - events（once/off/emit/listenerCount）
 * - time.delayedCall（记录回调；支持 fireTimers / invoke 与 failDelayedCallAt）
 *
 * 这些 mock 对象只服务测试断言，不参与生产代码。
 */
import type Phaser from 'phaser';

export interface MockFxObjectBase {
  x: number;
  y: number;
  angle: number;
  alpha: number;
  tint: number | null;
  blendMode: number | null;
  depth: number | null;
  scaleX: number;
  scaleY: number;
  flipX: boolean;
  originX: number;
  originY: number;
  active: boolean;
  destroyCalls: number;
  setAlpha(alpha: number): this;
  setBlendMode(mode: number): this;
  setAngle(angle: number): this;
  setOrigin(x: number, y?: number): this;
  setFlipX(flip: boolean): this;
  setDepth(depth: number): this;
  setScale(x: number, y?: number): this;
  setPosition(x: number, y: number): this;
  destroy(): void;
}

export interface MockFxImage extends MockFxObjectBase {
  kind: 'image';
  textureKey: string;
  baseWidth: number;
  baseHeight: number;
  displayWidth: number;
  displayHeight: number;
  setDisplaySize(width: number, height: number): this;
  setTint(tint: number): this;
}

export interface MockFxText extends MockFxObjectBase {
  kind: 'text';
  text: string;
  style: Record<string, unknown>;
  /** 自然尺寸（不随 scale 变化，与 Phaser Text.width/height 一致）。 */
  width: number;
  height: number;
}

export type MockFxObject = MockFxImage | MockFxText;

export interface MockTween {
  config: Phaser.Types.Tweens.TweenBuilderConfig;
  targets: unknown;
  stopped: boolean;
  removed: boolean;
  completed: boolean;
  isDestroyed(): boolean;
  stop(): void;
  remove(): void;
  /** 模拟 tween 自然播放完成（触发 config.onComplete）。 */
  complete(): void;
}

export interface MockTimer {
  delay: number;
  removed: boolean;
  fired: boolean;
  remove(dispatch?: boolean): void;
  /** 无视 removed 直接触发回调，用于验证 run 的 finish 幂等。 */
  invoke(): void;
}

export interface MockCombatFxBehavior {
  /** 第 N 次 add.image 调用抛错（1 起）。 */
  failImageAt?: number;
  /** 第 N 次 add.text 调用抛错（1 起）。 */
  failTextAt?: number;
  /** 第 N 次 tweens.add 调用抛错（1 起）。 */
  failTweenAt?: number;
  /** 第 N 次 time.delayedCall 调用抛错（1 起）。 */
  failDelayedCallAt?: number;
  /** events.once 调用抛错（模拟事件系统异常）。 */
  failEventsOnce?: boolean;
  /** 图元 destroy 钩子；可在测试中抛错模拟销毁异常。 */
  onDestroy?: (obj: MockFxObject) => void;
}

export interface MockTexture {
  key: string;
  width: number;
  height: number;
  getSourceImage(): { width: number; height: number };
}

export interface MockCanvasTexture extends MockTexture {
  getContext(): {
    createImageData(width: number, height: number): { width: number; height: number; data: Uint8ClampedArray };
    putImageData(image: unknown, x: number, y: number): void;
  };
  refresh(): void;
  setFilter(filter: number): void;
}

export interface MockTextureManager {
  readonly map: Map<string, MockTexture>;
  readonly createdKeys: string[];
  exists(key: string): boolean;
  get(key: string): MockTexture;
  createCanvas(key: string, width: number, height: number): MockCanvasTexture | null;
  remove(key: string): boolean;
}

export interface MockEventEmitter {
  once(event: string, fn: (...args: unknown[]) => void): void;
  off(event: string, fn: (...args: unknown[]) => void): void;
  emit(event: string, ...args: unknown[]): void;
  listenerCount(event: string): number;
}

export interface MockCombatFxScene {
  sys: { settings: { status: number }; isActive(): boolean };
  add: {
    image(x: number, y: number, key: string): MockFxImage;
    text(x: number, y: number, text: string, style?: Record<string, unknown>): MockFxText;
    readonly images: MockFxImage[];
    readonly texts: MockFxText[];
  };
  tweens: {
    add(config: Phaser.Types.Tweens.TweenBuilderConfig): MockTween | null;
    readonly created: MockTween[];
  };
  textures: MockTextureManager;
  events: MockEventEmitter;
  time: {
    delayedCall(delay: number, callback: () => void): MockTimer;
    readonly created: MockTimer[];
  };
  /** 所有创建过的图元（image/text 混合，按创建顺序）。 */
  objects: MockFxObject[];
  behavior: MockCombatFxBehavior;
  /** 触发所有未 remove 且未触发的 timer（按创建顺序）。 */
  fireTimers(): number;
  emit(event: string): void;
  setStatus(status: number): void;
  /** 清空图元/tween/timer 记录（保留纹理、事件监听与 behavior），用于多形状循环测试。 */
  resetRecords(): void;
}

export interface CreateMockCombatFxSceneOptions {
  /** 初始 scene 状态：4=CREATING、5=RUNNING（默认 5）；6=SHUTDOWN。 */
  status?: number;
  /** 预置纹理（素材图）：key → { width, height }。 */
  textures?: Readonly<Record<string, { width: number; height: number }>>;
  behavior?: MockCombatFxBehavior;
}

interface MockEventEntry {
  fn: (...args: unknown[]) => void;
  wrapper: (...args: unknown[]) => void;
}

export function createMockCombatFxScene(options: CreateMockCombatFxSceneOptions = {}): MockCombatFxScene {
  const behavior: MockCombatFxBehavior = { ...(options.behavior ?? {}) };
  const images: MockFxImage[] = [];
  const texts: MockFxText[] = [];
  const objects: MockFxObject[] = [];
  const createdTweens: MockTween[] = [];
  const createdTimers: MockTimer[] = [];
  const textureMap = new Map<string, MockTexture>();
  const createdTextureKeys: string[] = [];
  const listeners = new Map<string, MockEventEntry[]>();
  // 失败注入按“调用次数”计数（失败调用也推进），避免同一 failAt 持续命中导致无法回退重试。
  let imageAttempts = 0;
  let textAttempts = 0;
  let tweenAttempts = 0;
  let timerAttempts = 0;

  for (const [key, size] of Object.entries(options.textures ?? {})) {
    textureMap.set(key, {
      key,
      width: Math.max(1, Math.floor(size.width)),
      height: Math.max(1, Math.floor(size.height)),
      getSourceImage: () => ({ width: Math.max(1, Math.floor(size.width)), height: Math.max(1, Math.floor(size.height)) }),
    });
  }

  const makeBase = (x: number, y: number): MockFxObjectBase => {
    const base: MockFxObjectBase = {
      x,
      y,
      angle: 0,
      alpha: 1,
      tint: null,
      blendMode: null,
      depth: null,
      scaleX: 1,
      scaleY: 1,
      flipX: false,
      originX: 0.5,
      originY: 0.5,
      active: true,
      destroyCalls: 0,
      setAlpha(alpha) {
        base.alpha = alpha;
        return base;
      },
      setBlendMode(mode) {
        base.blendMode = mode;
        return base;
      },
      setAngle(angle) {
        base.angle = angle;
        return base;
      },
      setOrigin(ox, oy) {
        base.originX = ox;
        base.originY = oy ?? ox;
        return base;
      },
      setFlipX(flip) {
        base.flipX = flip;
        return base;
      },
      setDepth(depth) {
        base.depth = depth;
        return base;
      },
      setScale(sx, sy) {
        base.scaleX = sx;
        base.scaleY = sy ?? sx;
        return base;
      },
      setPosition(px, py) {
        base.x = px;
        base.y = py;
        return base;
      },
      destroy() {
        base.destroyCalls += 1;
        behavior.onDestroy?.(base as unknown as MockFxObject);
        base.active = false;
      },
    };
    return base;
  };

  const scene: MockCombatFxScene = {
    sys: {
      settings: { status: options.status ?? 5 },
      isActive() {
        return scene.sys.settings.status === 4 || scene.sys.settings.status === 5;
      },
    },
    add: {
      images,
      texts,
      image(x, y, key) {
        imageAttempts += 1;
        const call = imageAttempts;
        if (behavior.failImageAt === call) throw new Error(`mock add.image failure #${call}`);
        const obj = makeBase(x, y) as unknown as MockFxImage;
        obj.kind = 'image';
        obj.textureKey = key;
        obj.baseWidth = 1;
        obj.baseHeight = 1;
        obj.displayWidth = 1;
        obj.displayHeight = 1;
        obj.setDisplaySize = (width, height) => {
          obj.baseWidth = width;
          obj.baseHeight = height;
          obj.scaleX = 1;
          obj.scaleY = 1;
          obj.displayWidth = width;
          obj.displayHeight = height;
          return obj;
        };
        obj.setTint = (tint) => {
          obj.tint = tint;
          return obj;
        };
        const baseSetScale = obj.setScale.bind(obj);
        obj.setScale = (sx, sy) => {
          baseSetScale(sx, sy);
          obj.displayWidth = obj.baseWidth * obj.scaleX;
          obj.displayHeight = obj.baseHeight * obj.scaleY;
          return obj;
        };
        images.push(obj);
        objects.push(obj);
        return obj;
      },
      text(x, y, text, style = {}) {
        textAttempts += 1;
        const call = textAttempts;
        if (behavior.failTextAt === call) throw new Error(`mock add.text failure #${call}`);
        const obj = makeBase(x, y) as unknown as MockFxText;
        obj.kind = 'text';
        obj.text = text;
        obj.style = style;
        obj.width = 96;
        obj.height = 48;
        texts.push(obj);
        objects.push(obj);
        return obj;
      },
    },
    tweens: {
      created: createdTweens,
      add(config) {
        tweenAttempts += 1;
        const call = tweenAttempts;
        if (behavior.failTweenAt === call) throw new Error(`mock tweens.add failure #${call}`);
        const tween: MockTween = {
          config,
          targets: config.targets,
          stopped: false,
          removed: false,
          completed: false,
          isDestroyed: () => tween.completed || tween.removed,
          stop: () => {
            tween.stopped = true;
          },
          remove: () => {
            tween.removed = true;
          },
          complete: () => {
            if (tween.completed || tween.removed) return;
            tween.completed = true;
            const onComplete = tween.config.onComplete;
            if (typeof onComplete === 'function') {
              (onComplete as (...args: unknown[]) => void)(tween, tween.targets);
            }
          },
        };
        createdTweens.push(tween);
        return tween;
      },
    },
    textures: {
      map: textureMap,
      createdKeys: createdTextureKeys,
      exists: (key) => textureMap.has(key),
      get: (key) => {
        const texture = textureMap.get(key);
        if (!texture) throw new Error(`mock texture missing: ${key}`);
        return texture;
      },
      createCanvas: (key, width, height) => {
        if (textureMap.has(key)) return null;
        const canvas: MockCanvasTexture = {
          key,
          width,
          height,
          getSourceImage: () => ({ width, height }),
          getContext: () => ({
            createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
            putImageData: () => {
              // 像素写入无需断言：只验证纹理创建/幂等性。
            },
          }),
          refresh: () => {},
          setFilter: () => {},
        };
        textureMap.set(key, canvas);
        createdTextureKeys.push(key);
        return canvas;
      },
      remove: (key) => textureMap.delete(key),
    },
    events: {
      once(event, fn) {
        if (behavior.failEventsOnce) throw new Error('mock events.once failure');
        const entry: MockEventEntry = {
          fn,
          wrapper: (...args) => {
            const list = listeners.get(event);
            if (list) {
              const index = list.indexOf(entry);
              if (index >= 0) list.splice(index, 1);
            }
            fn(...args);
          },
        };
        const list = listeners.get(event) ?? [];
        list.push(entry);
        listeners.set(event, list);
      },
      off(event, fn) {
        const list = listeners.get(event);
        if (!list) return;
        listeners.set(
          event,
          list.filter((entry) => entry.fn !== fn && entry.wrapper !== fn),
        );
      },
      emit(event, ...args) {
        const list = [...(listeners.get(event) ?? [])];
        for (const entry of list) {
          const current = listeners.get(event) ?? [];
          if (current.includes(entry)) entry.wrapper(...args);
        }
      },
      listenerCount(event) {
        return listeners.get(event)?.length ?? 0;
      },
    },
    time: {
      created: createdTimers,
      delayedCall(delay, callback) {
        timerAttempts += 1;
        const call = timerAttempts;
        if (behavior.failDelayedCallAt === call) throw new Error(`mock time.delayedCall failure #${call}`);
        const timer: MockTimer = {
          delay,
          removed: false,
          fired: false,
          remove: (dispatch = false) => {
            timer.removed = true;
            if (dispatch && !timer.fired) timer.invoke();
          },
          invoke: () => {
            timer.fired = true;
            callback();
          },
        };
        createdTimers.push(timer);
        return timer;
      },
    },
    objects,
    behavior,
    fireTimers() {
      let fired = 0;
      for (const timer of [...createdTimers]) {
        if (timer.removed || timer.fired) continue;
        fired += 1;
        timer.invoke();
      }
      return fired;
    },
    emit(event) {
      scene.events.emit(event);
    },
    setStatus(status) {
      scene.sys.settings.status = status;
    },
    resetRecords() {
      images.length = 0;
      texts.length = 0;
      objects.length = 0;
      createdTweens.length = 0;
      createdTimers.length = 0;
    },
  };

  return scene;
}

export interface MockObjectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * 计算 mock 图元的视觉 AABB：按 origin / scale / angle 旋转展开；flipX 不改变包围盒。
 * maxScale=true 时取 max(1, |scale|)（用于验证动画峰值也不越界）。
 */
export function getMockObjectBounds(obj: MockFxObject, maxScale = false): MockObjectBounds {
  const baseW = obj.kind === 'image' ? obj.baseWidth : obj.width;
  const baseH = obj.kind === 'image' ? obj.baseHeight : obj.height;
  const scaleX = maxScale ? Math.max(1, Math.abs(obj.scaleX)) : Math.abs(obj.scaleX);
  const scaleY = maxScale ? Math.max(1, Math.abs(obj.scaleY)) : Math.abs(obj.scaleY);
  const width = baseW * scaleX;
  const height = baseH * scaleY;
  const rad = (obj.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const local: [number, number][] = [
    [-obj.originX * width, -obj.originY * height],
    [(1 - obj.originX) * width, -obj.originY * height],
    [-obj.originX * width, (1 - obj.originY) * height],
    [(1 - obj.originX) * width, (1 - obj.originY) * height],
  ];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [lx, ly] of local) {
    const wx = obj.x + lx * cos - ly * sin;
    const wy = obj.y + lx * sin + ly * cos;
    left = Math.min(left, wx);
    top = Math.min(top, wy);
    right = Math.max(right, wx);
    bottom = Math.max(bottom, wy);
  }
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
