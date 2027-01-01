import type Phaser from 'phaser';
import { FONTS } from './theme';

export interface WrapStyle {
  fontFamily?: string;
  fontSize: number;
  fontStyle?: string;
  color?: string;
  lineSpacing?: number;
  align?: 'left' | 'center' | 'right';
}

const NO_LINE_START = new Set('，。、；：？！）》」』】…,.!?;:%)'.split(''));
const NO_LINE_END = new Set('（《「『【('.split(''));

function toFontCss(style: Required<Pick<WrapStyle, 'fontSize'>> & WrapStyle): string {
  return `${style.fontStyle ?? 'normal'} ${style.fontSize}px ${style.fontFamily ?? FONTS.body}`;
}

let measureCanvas: HTMLCanvasElement | null = null;

function measureContext(): CanvasRenderingContext2D {
  if (!measureCanvas) measureCanvas = document.createElement('canvas');
  const ctx = measureCanvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 Canvas 2D 文本测量');
  return ctx;
}

/** 测量单行文本像素宽度（与 wrapTextByWidth 同一 Canvas 口径；V2.4.1 图标/效果胶囊布局用）。 */
export function measureTextWidth(text: string, style: Pick<WrapStyle, 'fontSize' | 'fontFamily' | 'fontStyle'>): number {
  const ctx = measureContext();
  ctx.font = toFontCss({ fontSize: style.fontSize, fontFamily: style.fontFamily, fontStyle: style.fontStyle });
  return ctx.measureText(text).width;
}

/**
 * 按像素宽度换行，适配中文（逐字断行），并尽量遵守标点避头尾。
 * Phaser 的自动换行对连续中文不友好，因此问答/解析文本统一通过此工具排版。
 */
export function wrapTextByWidth(text: string, maxWidth: number, style: WrapStyle): string[] {
  const ctx = measureContext();
  ctx.font = toFontCss(style);
  const lines: string[] = [];

  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (const char of Array.from(paragraph)) {
      if (char === '\n') {
        if (line) lines.push(line);
        line = '';
        continue;
      }
      if (!line) {
        line = char;
        continue;
      }
      if (ctx.measureText(line + char).width <= maxWidth) {
        line += char;
        continue;
      }
      // 行首不放收尾标点：允许该标点略微悬挂在当前行尾。
      if (NO_LINE_START.has(char)) {
        line += char;
        lines.push(line);
        line = '';
        continue;
      }
      // 行尾不留开头标点：把上一个字符带到下一行。
      const chars = Array.from(line);
      const last = chars[chars.length - 1];
      if (last && NO_LINE_END.has(last) && chars.length > 1) {
        chars.pop();
        lines.push(chars.join(''));
        line = last + char;
      } else {
        lines.push(line);
        line = char;
      }
    }
    lines.push(line);
  }

  return lines;
}

export interface WrappedTextResult {
  text: Phaser.GameObjects.Text;
  lines: string[];
  width: number;
  height: number;
}

/**
 * 创建带中文换行的 Phaser Text。返回对象，便于后续按高度做垂直居中。
 * align 控制每行在文本对象内对齐；origin 控制文本块定位。
 */
export function addWrappedText(
  scene: Phaser.Scene,
  x: number,
  y: number,
  content: string,
  maxWidth: number,
  style: WrapStyle,
  originX = 0,
  originY = 0,
): WrappedTextResult {
  const lines = wrapTextByWidth(content, maxWidth, style);
  const text = scene.add
    .text(x, y, lines.join('\n'), {
      fontFamily: style.fontFamily ?? FONTS.body,
      fontSize: `${style.fontSize}px`,
      fontStyle: style.fontStyle ?? 'normal',
      color: style.color ?? '#f4e7c8',
      align: style.align ?? 'left',
      lineSpacing: style.lineSpacing ?? 8,
    })
    .setOrigin(originX, originY);
  return { text, lines, width: text.width, height: text.height };
}

/** 把字符串按字符插入空格，用于标题/题签的字距效果（无需依赖字体支持 letter-spacing）。 */
export function spaced(text: string, gap = ' '): string {
  return Array.from(text).join(gap);
}
