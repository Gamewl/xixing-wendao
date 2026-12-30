/** 隐藏 HTML 首屏占位，让 Phaser 画面接管，避免加载时白屏。 */
export function dismissBootSplash(): void {
  if (typeof document === 'undefined') return;
  const splash = document.getElementById('boot-splash');
  if (!splash) return;
  splash.classList.add('is-hidden');
  window.setTimeout(() => splash.remove(), 520);
}

// ---------------------------------------------------------------------------
// 竖屏旋转提示（横屏 1280×720 游戏）：竖屏时显示「请旋转设备」，横屏自动隐藏。
// 提示层 pointer-events: none，不拦截任何触控，游戏在竖屏下照常可运行。
// ---------------------------------------------------------------------------

export const ROTATE_HINT_ID = 'rotate-hint';

function isPortrait(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    const portrait = window.matchMedia('(orientation: portrait)');
    if (portrait.matches) return true;
    const landscape = window.matchMedia('(orientation: landscape)');
    if (landscape.matches) return false;
  }
  return window.innerWidth < window.innerHeight;
}

/** 提示层按需创建（index.html 无需手写该节点）。 */
export function ensureRotateHint(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  let el = document.getElementById(ROTATE_HINT_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = ROTATE_HINT_ID;
    el.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('div');
    icon.className = 'rotate-hint-icon';
    icon.textContent = '⟳';
    const text = document.createElement('div');
    text.className = 'rotate-hint-text';
    text.textContent = '请将设备旋转为横屏游玩';
    el.append(icon, text);
    document.body.appendChild(el);
  }
  return el;
}

export function showRotateHint(): void {
  const el = ensureRotateHint();
  if (el) el.classList.add('is-visible');
}

export function hideRotateHint(): void {
  if (typeof document === 'undefined') return;
  const el = document.getElementById(ROTATE_HINT_ID);
  if (el) el.classList.remove('is-visible');
}

/** 依据当前方向自动切换提示层。 */
export function syncRotateHint(): void {
  if (isPortrait()) showRotateHint();
  else hideRotateHint();
}

/**
 * 初始化：立即判断一次，并监听 orientationchange / resize 自动切换。
 * main.ts 无需改动——本模块顶层自执行初始化即可生效。
 */
export function initRotateHint(): void {
  if (typeof window === 'undefined') return;
  syncRotateHint();
  window.addEventListener('orientationchange', syncRotateHint);
  window.addEventListener('resize', syncRotateHint);
}

initRotateHint();
