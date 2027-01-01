/**
 * 手机沉浸显示：进入全屏并锁定横屏。
 *
 * 手机浏览器只允许在用户手势（点按/按键）之后进入全屏，因此：
 * - 启动时先尝试一次（部分浏览器/WebView 可直接进入）；
 * - 被浏览器拒绝时，在页面首次点按或按键时自动进入全屏并锁定横屏；
 * - 从主屏幕以独立窗口打开时不再请求全屏，只锁定横屏；
 * - 桌面端不启用；玩家主动退出全屏后不强行拉回。
 */

interface NavigatorUADataLike {
  mobile?: boolean;
}

type FullscreenElement = Element & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
};

interface LockableOrientation extends ScreenOrientation {
  lock?: (orientation: 'landscape') => Promise<void>;
}

type StandaloneNavigator = Navigator & {
  standalone?: boolean;
  userAgentData?: NavigatorUADataLike;
};

const MOBILE_UA = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i;
const GESTURE_EVENTS = ['pointerdown', 'touchend', 'click', 'keydown'] as const;

/** 识别手机/平板（含 iPadOS 桌面版 UA），桌面端返回 false。 */
export function isMobileDevice(userAgent: string, maxTouchPoints: number, uaMobile = false): boolean {
  if (uaMobile) return true;
  if (MOBILE_UA.test(userAgent)) return true;
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
}

function currentFullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function isStandaloneDisplay(nav: StandaloneNavigator): boolean {
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia !== 'function') return false;
  return ['(display-mode: fullscreen)', '(display-mode: standalone)'].some((query) => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return false;
    }
  });
}

async function requestAppFullscreen(): Promise<boolean> {
  if (currentFullscreenElement()) return true;
  const root = document.documentElement as FullscreenElement;
  const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
  if (typeof request !== 'function') return false;
  try {
    await request.call(root);
    return true;
  } catch {
    return false;
  }
}

function lockLandscape(): void {
  const orientation = screen.orientation as LockableOrientation | undefined;
  if (!orientation || typeof orientation.lock !== 'function') return;
  try {
    const result = orientation.lock('landscape');
    if (result && typeof result.catch === 'function') void result.catch(() => {});
  } catch {
    // 浏览器不支持方向锁定时忽略，页面仍会按横屏设计自适应。
  }
}

export function initMobileDisplay(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const nav = window.navigator as StandaloneNavigator;
  const ua = nav.userAgent ?? '';
  if (!isMobileDevice(ua, nav.maxTouchPoints ?? 0, nav.userAgentData?.mobile === true)) return;

  if (isStandaloneDisplay(nav)) {
    lockLandscape();
    return;
  }

  let pending = false;
  let retryFromGesture = false;
  let gestureFailures = 0;
  let listening = false;

  const stopListening = (): void => {
    if (!listening) return;
    listening = false;
    for (const name of GESTURE_EVENTS) window.removeEventListener(name, onGesture, true);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
  };

  function onFullscreenChange(): void {
    if (!currentFullscreenElement()) return;
    lockLandscape();
    stopListening();
  }

  async function enterFullscreen(fromGesture: boolean): Promise<void> {
    if (pending || currentFullscreenElement()) return;
    pending = true;
    try {
      const entered = await requestAppFullscreen();
      if (entered) {
        lockLandscape();
        stopListening();
      } else if (fromGesture) {
        gestureFailures += 1;
        // 连续两次手势仍被拒绝，视为浏览器不支持网页全屏，不再重复尝试。
        if (gestureFailures >= 2) stopListening();
      }
    } finally {
      pending = false;
      if (retryFromGesture) {
        retryFromGesture = false;
        void enterFullscreen(true);
      }
    }
  }

  function onGesture(): void {
    if (currentFullscreenElement()) return;
    if (pending) {
      retryFromGesture = true;
      return;
    }
    void enterFullscreen(true);
  }

  listening = true;
  for (const name of GESTURE_EVENTS) {
    window.addEventListener(name, onGesture, { capture: true, passive: true });
  }
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);
  void enterFullscreen(false);
}
