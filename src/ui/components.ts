import Phaser from 'phaser';
import { getDebugState, patchDebug } from '../app/debug';
import type { DebugButton } from '../app/debug';
import { COLORS, FONTS, LAYOUT, MOTION } from './theme';
import { wrapTextByWidth } from './text';
import { createActionIcon } from './entryIcons';
import type { ActionIconKey } from './entryIconMeta';

// ---------------------------------------------------------------------------
// Graphics primitives
// ---------------------------------------------------------------------------

export function drawDiamond(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  radius: number,
  color: number,
  alpha = 1,
): void {
  g.fillStyle(color, alpha);
  g.beginPath();
  g.moveTo(x, y - radius);
  g.lineTo(x + radius, y);
  g.lineTo(x, y + radius);
  g.lineTo(x - radius, y);
  g.closePath();
  g.fillPath();
}

export function drawLineDiamond(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  radius: number,
  color: number,
  alpha = 1,
  width = 1.5,
): void {
  g.lineStyle(width, color, alpha);
  g.beginPath();
  g.moveTo(x, y - radius);
  g.lineTo(x + radius, y);
  g.lineTo(x, y + radius);
  g.lineTo(x - radius, y);
  g.closePath();
  g.strokePath();
}

export function drawDivider(
  g: Phaser.GameObjects.Graphics,
  x1: number,
  x2: number,
  y: number,
  color: number = COLORS.gold,
  alpha = 0.55,
): void {
  const mid = (x1 + x2) / 2;
  g.lineStyle(1, color, alpha);
  g.beginPath();
  g.moveTo(x1, y);
  g.lineTo(mid - 16, y);
  g.moveTo(mid + 16, y);
  g.lineTo(x2, y);
  g.strokePath();
  drawDiamond(g, mid, y, 5, color, Math.min(1, alpha + 0.25));
  drawDiamond(g, mid - 12, y, 2, color, alpha * 0.75);
  drawDiamond(g, mid + 12, y, 2, color, alpha * 0.75);
}

export function drawCornerBrackets(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number = COLORS.gold,
  alpha = 0.8,
  length = 20,
  inset = 0,
): void {
  const x0 = x + inset;
  const y0 = y + inset;
  const x1 = x + width - inset;
  const y1 = y + height - inset;
  g.lineStyle(2, color, alpha);
  g.beginPath();
  // 左上
  g.moveTo(x0, y0 + length);
  g.lineTo(x0, y0);
  g.lineTo(x0 + length, y0);
  // 右上
  g.moveTo(x1 - length, y0);
  g.lineTo(x1, y0);
  g.lineTo(x1, y0 + length);
  // 左下
  g.moveTo(x0, y1 - length);
  g.lineTo(x0, y1);
  g.lineTo(x0 + length, y1);
  // 右下
  g.moveTo(x1 - length, y1);
  g.lineTo(x1, y1);
  g.lineTo(x1, y1 - length);
  g.strokePath();
}

export interface PanelOptions {
  x: number;
  y: number;
  width: number;
  height: number;
  fill: number;
  fillAlpha?: number;
  border?: number;
  borderAlpha?: number;
  borderWidth?: number;
  radius?: number;
  shadow?: boolean;
  shadowAlpha?: number;
  innerBorder?: boolean;
  innerBorderAlpha?: number;
  innerInset?: number;
  corners?: boolean;
  cornerLength?: number;
}

/** 通用面板：投影 + 圆角填充 + 双线描边 + 四角回纹。 */
export function drawPanel(g: Phaser.GameObjects.Graphics, options: PanelOptions): void {
  const {
    x,
    y,
    width,
    height,
    fill,
    fillAlpha = 1,
    border = COLORS.gold,
    borderAlpha = 0.9,
    borderWidth = 2,
    radius = 20,
    shadow = true,
    shadowAlpha = 0.34,
    innerBorder = true,
    innerBorderAlpha = 0.35,
    innerInset = 8,
    corners = true,
    cornerLength = 20,
  } = options;

  if (shadow) {
    const steps = 4;
    for (let i = steps; i >= 1; i -= 1) {
      g.fillStyle(0x000000, shadowAlpha / steps);
      g.fillRoundedRect(x - i * 1.5, y + 5 + i * 2.2, width + i * 3, height + i * 1.5, radius + i * 1.5);
    }
  }
  g.fillStyle(fill, fillAlpha);
  g.fillRoundedRect(x, y, width, height, radius);
  g.lineStyle(borderWidth, border, borderAlpha);
  g.strokeRoundedRect(x, y, width, height, radius);
  if (innerBorder) {
    const inset = innerInset;
    g.lineStyle(1, border, innerBorderAlpha);
    g.strokeRoundedRect(
      x + inset,
      y + inset,
      width - inset * 2,
      height - inset * 2,
      Math.max(2, radius - inset * 0.7),
    );
  }
  if (corners) {
    drawCornerBrackets(
      g,
      x + 9,
      y + 9,
      width - 18,
      height - 18,
      border,
      Math.min(1, borderAlpha * 0.85),
      cornerLength,
    );
  }
}

/** 全屏细金框 + 四角回纹；置于背景之上、内容之下。 */
export function createScreenFrame(
  scene: Phaser.Scene,
  options: { color?: number; alpha?: number; inset?: number } = {},
): Phaser.GameObjects.Graphics {
  const { color = COLORS.gold, alpha = 0.4, inset = LAYOUT.frameInset } = options;
  const g = scene.add.graphics();
  g.lineStyle(1.2, color, alpha);
  g.strokeRoundedRect(inset, inset, LAYOUT.width - inset * 2, LAYOUT.height - inset * 2, 18);
  g.lineStyle(1, color, alpha * 0.36);
  g.strokeRoundedRect(inset + 7, inset + 7, LAYOUT.width - (inset + 7) * 2, LAYOUT.height - (inset + 7) * 2, 14);
  drawCornerBrackets(g, inset + 2, inset + 2, LAYOUT.width - (inset + 2) * 2, LAYOUT.height - (inset + 2) * 2, color, Math.min(1, alpha * 1.8), 24);
  drawDiamond(g, LAYOUT.width / 2, inset, 4, color, Math.min(1, alpha * 1.8));
  drawDiamond(g, LAYOUT.width / 2, LAYOUT.height - inset, 4, color, Math.min(1, alpha * 1.8));
  return g;
}

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

export type ButtonVariant = 'primary' | 'gold' | 'ghost' | 'paperOutline';

interface ButtonPalette {
  fill: number;
  fillHover: number;
  fillPressed: number;
  fillAlpha: number;
  border: number;
  borderHover: number;
  label: string;
  shadow: number;
  ornament: number;
}

const BUTTON_PALETTES: Record<ButtonVariant, ButtonPalette> = {
  primary: {
    fill: 0xb32337,
    fillHover: 0xca2c42,
    fillPressed: 0x981b2c,
    fillAlpha: 0.98,
    border: 0xe9c06a,
    borderHover: 0xffe5a2,
    label: '#fff2d2',
    shadow: 0x21050b,
    ornament: 0xffe2a0,
  },
  gold: {
    fill: 0xd4a017,
    fillHover: 0xe9b83a,
    fillPressed: 0xbc8b13,
    fillAlpha: 1,
    border: 0xffe6a6,
    borderHover: 0xfff3cf,
    label: '#2a1b08',
    shadow: 0x2c1b05,
    ornament: 0x7c5310,
  },
  ghost: {
    fill: 0x0c2033,
    fillHover: 0x17364e,
    fillPressed: 0x081827,
    fillAlpha: 0.9,
    border: 0xc9a45a,
    borderHover: 0xf5d992,
    label: '#f5e4b8',
    shadow: 0x02070d,
    ornament: 0xf0cd82,
  },
  paperOutline: {
    fill: 0xf2e5c9,
    fillHover: 0xfff3d9,
    fillPressed: 0xe3d2af,
    fillAlpha: 0.9,
    border: 0x9b6a32,
    borderHover: 0xc1913e,
    label: '#3a2817',
    shadow: 0x4b361b,
    ornament: 0xc09244,
  },
};

export interface ButtonOptions {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  variant?: ButtonVariant;
  fontSize?: number;
  fontFamily?: string;
  radius?: number;
  parent?: Phaser.GameObjects.Container;
  onClick: () => void;
  enabled?: boolean;
  /** 小按钮不绘制两侧菱形装饰 */
  plain?: boolean;
  /** V2.4.1：文字左侧的小图标（行动菜单 攻击/技能/宝物/神通/道具/防御/逃跑） */
  icon?: ActionIconKey;
  iconSize?: number;
}

export interface ButtonHandle {
  readonly container: Phaser.GameObjects.Container;
  readonly rect: DebugButton;
  setVisible(visible: boolean): void;
  setEnabled(enabled: boolean): void;
  setLabel(label: string): void;
  destroy(): void;
}

/**
 * 鎏金/朱红按钮。所有状态变化以及回调均由真实指针事件驱动，键盘快捷键由场景额外处理。
 * 设计坐标以按钮中心为 (x, y)，便于调试快照直接给出可点击中心点。
 */
export function createButton(scene: Phaser.Scene, options: ButtonOptions): ButtonHandle {
  const {
    x,
    y,
    width,
    height,
    label,
    variant = 'primary',
    fontFamily = FONTS.title,
    radius = Math.min(18, height * 0.3),
    parent,
    onClick,
    enabled: initialEnabled = true,
    plain = false,
    icon: iconKey,
  } = options;
  const fontSize = options.fontSize ?? (height >= 78 ? 34 : height >= 56 ? 26 : 21);
  const palette = BUTTON_PALETTES[variant];

  const graphics = scene.add.graphics();
  const text = scene.add
    .text(0, -1, label, {
      fontFamily,
      fontSize: `${fontSize}px`,
      fontStyle: 'bold',
      color: palette.label,
    })
    .setOrigin(0.5);
  if (variant === 'primary' || variant === 'gold') {
    text.setShadow(0, 2, 'rgba(18, 6, 2, 0.42)', 4, false, true);
  }
  // V2.4.1：可选左侧小图标；有图标时图标+文字整体居中（几何 rect 不变）。
  let iconObj: Phaser.GameObjects.Container | null = null;
  if (iconKey) {
    const iconSize = options.iconSize ?? Math.min(26, Math.max(18, Math.round(fontSize * 1.1)));
    const gap = Math.max(6, Math.round(fontSize * 0.4));
    const textW = text.width;
    const total = iconSize + gap + textW;
    const startX = -total / 2;
    const created = createActionIcon(scene, iconKey as ActionIconKey, iconSize, palette.label);
    created.setPosition(startX + iconSize / 2, -1);
    iconObj = created;
    text.setX(startX + iconSize + gap + textW / 2);
  }
  const zone = scene.add.zone(0, 0, width, height).setOrigin(0.5);
  const container = scene.add.container(x, y, iconObj ? [graphics, iconObj, text, zone] : [graphics, text, zone]);
  if (parent) parent.add(container);

  let enabled = initialEnabled;
  let visible = true;
  let hovered = false;
  let pressed = false;

  const redraw = (): void => {
    const g = graphics;
    g.clear();
    const fill = pressed ? palette.fillPressed : hovered ? palette.fillHover : palette.fill;
    g.fillStyle(palette.shadow, 0.42);
    g.fillRoundedRect(-width / 2, -height / 2 + 4, width, height, radius);
    g.fillStyle(fill, palette.fillAlpha);
    g.fillRoundedRect(-width / 2, -height / 2, width, height, radius);
    // 顶部柔光
    g.fillStyle(0xffffff, variant === 'paperOutline' ? 0.2 : 0.07);
    g.fillRoundedRect(-width / 2 + 3, -height / 2 + 3, width - 6, Math.max(8, height * 0.42), radius - 3);
    g.lineStyle(hovered ? 2.4 : 1.8, hovered ? palette.borderHover : palette.border, 1);
    g.strokeRoundedRect(-width / 2, -height / 2, width, height, radius);
    g.lineStyle(1, palette.border, variant === 'paperOutline' ? 0.28 : 0.32);
    g.strokeRoundedRect(-width / 2 + 4, -height / 2 + 4, width - 8, height - 8, Math.max(4, radius - 4));
    if (!plain && width >= 260) {
      drawDiamond(g, -width / 2 + 26, 0, 4, palette.ornament, hovered ? 0.95 : 0.65);
      drawDiamond(g, width / 2 - 26, 0, 4, palette.ornament, hovered ? 0.95 : 0.65);
      g.lineStyle(1, palette.ornament, 0.42);
      g.beginPath();
      g.moveTo(-width / 2 + 38, 0);
      g.lineTo(-width / 2 + 66, 0);
      g.moveTo(width / 2 - 66, 0);
      g.lineTo(width / 2 - 38, 0);
      g.strokePath();
    }
  };

  const syncInteractive = (): void => {
    if (enabled && visible) {
      if (!zone.input) zone.setInteractive({ useHandCursor: true });
      else zone.input.enabled = true;
    } else if (zone.input) {
      zone.input.enabled = false;
    }
  };

  zone.on('pointerover', () => {
    if (!enabled) return;
    hovered = true;
    redraw();
    container.setScale(1.015);
  });
  zone.on('pointerout', () => {
    hovered = false;
    pressed = false;
    redraw();
    container.setScale(1);
  });
  zone.on('pointerdown', () => {
    if (!enabled) return;
    pressed = true;
    redraw();
    container.setScale(0.978);
  });
  zone.on('pointerup', () => {
    if (!enabled) return;
    const wasPressed = pressed;
    pressed = false;
    redraw();
    container.setScale(hovered ? 1.015 : 1);
    if (wasPressed) onClick();
  });

  redraw();
  if (enabled) zone.setInteractive({ useHandCursor: true });

  const handle: ButtonHandle = {
    container,
    rect: { x, y, width, height, label, enabled, ...(iconKey ? { icon: iconKey } : {}) },
    setVisible(next) {
      visible = next;
      container.setVisible(next);
      if (!next) {
        hovered = false;
        pressed = false;
        container.setScale(1);
        redraw();
      }
      syncInteractive();
    },
    setEnabled(next) {
      enabled = next;
      handle.rect.enabled = next;
      iconObj?.setAlpha(next ? 1 : 0.42);
      if (!next) {
        hovered = false;
        pressed = false;
        container.setScale(1);
        redraw();
      }
      syncInteractive();
    },
    setLabel(next) {
      text.setText(next);
      handle.rect.label = next;
      if (iconObj) {
        // 图标按钮（行动菜单）标签不变；若外部改标签，保持「图标+文字」整体居中。
        const iconSize = options.iconSize ?? Math.min(26, Math.max(18, Math.round(fontSize * 1.1)));
        const gap = Math.max(6, Math.round(fontSize * 0.4));
        const textW = text.width;
        const total = iconSize + gap + textW;
        iconObj.setX(-total / 2 + iconSize / 2);
        text.setX(-total / 2 + iconSize + gap + textW / 2);
      }
    },
    destroy() {
      container.destroy(true);
    },
  };
  return handle;
}

// ---------------------------------------------------------------------------
// Decorative pieces
// ---------------------------------------------------------------------------

export interface SealOptions {
  size?: number;
  fontSize?: number;
  rotate?: number;
  fill?: number;
  color?: string;
  parent?: Phaser.GameObjects.Container;
}

/** 朱文印章：竖排 1–4 字，微微倾斜。 */
export function createSeal(
  scene: Phaser.Scene,
  x: number,
  y: number,
  chars: string,
  options: SealOptions = {},
): Phaser.GameObjects.Container {
  const {
    size = 58,
    fontSize = Math.round(size * 0.36),
    rotate = -4,
    fill = 0xb32337,
    color = '#ffe8b2',
    parent,
  } = options;
  const g = scene.add.graphics();
  const half = size / 2;
  g.fillStyle(0x1a0709, 0.35);
  g.fillRoundedRect(-half + 2, -half + 3, size, size, 7);
  g.fillStyle(fill, 1);
  g.fillRoundedRect(-half, -half, size, size, 7);
  g.lineStyle(1.6, 0xf0c879, 0.92);
  g.strokeRoundedRect(-half + 4, -half + 4, size - 8, size - 8, 4);
  const text = scene.add
    .text(0, 0, Array.from(chars).join('\n'), {
      fontFamily: FONTS.kai,
      fontSize: `${fontSize}px`,
      fontStyle: 'bold',
      color,
      align: 'center',
      lineSpacing: -2,
    })
    .setOrigin(0.5);
  const container = scene.add.container(x, y, [g, text]).setAngle(rotate);
  if (parent) parent.add(container);
  return container;
}

export interface ToastOptions {
  y?: number;
  duration?: number;
  parent?: Phaser.GameObjects.Container;
}

/** 底部浮层提示；同一场景同时只保留一条。 */
export function showToast(
  scene: Phaser.Scene,
  message: string,
  options: ToastOptions = {},
): Phaser.GameObjects.Container {
  const { y = 1128, duration = 2100, parent } = options;
  const key = 'xixing-active-toast';
  const previous = scene.data.get(key) as
    | { container: Phaser.GameObjects.Container; timer: Phaser.Time.TimerEvent }
    | undefined;
  if (previous) {
    scene.tweens.killTweensOf(previous.container);
    scene.time.removeEvent(previous.timer);
    previous.container.destroy(true);
    scene.data.remove(key);
  }

  const textStyle = {
    fontFamily: FONTS.body,
    fontSize: 21,
    fontStyle: 'bold',
    color: '#faeccb',
    lineSpacing: 6,
  };
  const lines = wrapTextByWidth(message, 590, textStyle);
  const g = scene.add.graphics();
  const text = scene.add
    .text(0, 0, lines.join('\n'), {
      fontFamily: textStyle.fontFamily,
      fontSize: `${textStyle.fontSize}px`,
      fontStyle: textStyle.fontStyle,
      color: textStyle.color,
      align: 'center',
      lineSpacing: textStyle.lineSpacing,
    })
    .setOrigin(0.5);
  const width = Math.min(660, Math.max(260, text.width + 68));
  const height = Math.max(56, text.height + 24);
  drawPanel(g, {
    x: -width / 2,
    y: -height / 2,
    width,
    height,
    fill: 0x0b1d30,
    fillAlpha: 0.96,
    border: COLORS.gold,
    borderAlpha: 0.9,
    radius: 15,
    shadowAlpha: 0.36,
    corners: false,
  });
  drawDiamond(g, -width / 2 + 18, 0, 3.5, COLORS.goldBright, 0.85);
  drawDiamond(g, width / 2 - 18, 0, 3.5, COLORS.goldBright, 0.85);
  const container = scene.add.container(LAYOUT.width / 2, y, [g, text]).setDepth(260).setAlpha(0);
  if (parent) parent.add(container);

  scene.tweens.add({
    targets: container,
    alpha: 1,
    duration: MOTION.fast + 60,
    ease: 'Sine.easeOut',
  });
  const timer = scene.time.delayedCall(duration, () => {
    scene.tweens.add({
      targets: container,
      alpha: 0,
      duration: MOTION.normal,
      ease: 'Sine.easeIn',
      onComplete: () => {
        container.destroy(true);
        if (scene.data.get(key)?.container === container) scene.data.remove(key);
        if (getDebugState().toast === message) patchDebug({ toast: null });
      },
    });
  });
  scene.data.set(key, { container, timer });
  patchDebug({ toast: message });
  return container;
}

/** 判断一个矩形（中心坐标）是否包含设计坐标点，供调试/测试辅助使用。 */
export function rectContains(rect: { x: number; y: number; width: number; height: number }, px: number, py: number): boolean {
  return Math.abs(px - rect.x) <= rect.width / 2 && Math.abs(py - rect.y) <= rect.height / 2;
}
