/** 隐藏 HTML 首屏占位，让 Phaser 画面接管，避免加载时白屏。 */
export function dismissBootSplash(): void {
  if (typeof document === 'undefined') return;
  const splash = document.getElementById('boot-splash');
  if (!splash) return;
  splash.classList.add('is-hidden');
  window.setTimeout(() => splash.remove(), 520);
}
