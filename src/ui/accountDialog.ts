import './accountDialog.css';
import { runtime } from '../app/runtime';
import { TOTAL_LEVELS } from '../config/gameConfig';
import { getLitCountV3, getTitleV3 } from '../domain/rpg/progress';
import type {
  AccountError,
  AccountService,
  AccountState,
  AccountUser,
} from '../services/account';

/**
 * 账号弹层（原生 <dialog>）：
 * - 游客视图：登录 / 注册（页签切换）；登录过期时显示重新登录表单；
 * - 登录 / 注册成功后若本机有游客进度且该账号未拒绝过并入，弹一次「并入游客进度？」确认；
 * - 资料视图：印章头像、等级 / 称号 / 点亮进度、同步状态与重试、修改昵称、上榜开关、
 *   修改密码、导入游客进度、退出登录、注销账号；
 * - 打开期间订阅账号状态更新同步文字，但不自动关闭；关闭时清理订阅与全部 UI 状态；
 * - 打开时拦截游戏快捷键（stopPropagation + 全局捕获兜底），并回调 onOpen / onClose 供场景暂停输入。
 *
 * 导出：openAccountDialog / closeAccountDialog / isAccountDialogOpen / refreshAccountDialog。
 * DOM 稳定选择器见文件末尾注释与交付说明；所有动态文本均通过 textContent / append 文本节点写入。
 */

export type AccountDialogView = 'login' | 'register' | 'profile';

export interface AccountDialogOptions {
  /** 弹层实际打开（showModal 之后）时回调；场景应在此暂停键盘 / 指针输入。 */
  onOpen?: () => void;
  /** 弹层关闭并清理完毕、焦点归还后回调；场景应在此恢复输入。 */
  onClose?: () => void;
  /**
   * 明确的账号事件（每个动作只触发一次）：
   * - 'login'：登录 / 注册 / 过期后重新登录成功（先于 onClose 触发）；
   * - 'logout'：退出 / 强制退出 / 注销成功（先于 onClose 触发）；
   * - 'profile'：昵称 / 上榜开关 / 密码 / 导入游客进度 / 手动同步成功，场景应刷新自己名次与提示。
   */
  onAuthChange?: (session: 'login' | 'logout' | 'profile') => void;
  initialView?: AccountDialogView;
}

type InternalView =
  | 'checking'
  | 'login'
  | 'register'
  | 'profile'
  | 'guest-import'
  | 'logout-confirm'
  | 'delete-confirm';

type FieldErrors = Record<string, string>;

interface SaveSummary {
  level: number | null;
  title: string | null;
  lit: number | null;
}

interface ProfileRefs {
  avatar: HTMLDivElement;
  nickname: HTMLHeadingElement;
  username: HTMLParagraphElement;
  chips: HTMLDivElement;
  syncDot: HTMLSpanElement;
  syncLabel: HTMLSpanElement;
  syncTime: HTMLSpanElement;
  syncError: HTMLParagraphElement;
  syncNote: HTMLParagraphElement;
  syncRetryButton: HTMLButtonElement;
  rankingButton: HTMLButtonElement;
  nicknameInput: HTMLInputElement;
  importButton: HTMLButtonElement | null;
  reLoginButton: HTMLButtonElement;
}

interface DialogRefs {
  dialog: HTMLDialogElement;
  card: HTMLDivElement;
  seal: HTMLSpanElement;
  title: HTMLHeadingElement;
  subtitle: HTMLParagraphElement;
  closeButton: HTMLButtonElement;
  alerts: HTMLDivElement;
  serviceBanner: HTMLDivElement;
  serviceBannerText: HTMLSpanElement;
  serviceRetryButton: HTMLButtonElement;
  expiredBanner: HTMLDivElement;
  expiredBannerText: HTMLSpanElement;
  tabs: HTMLDivElement;
  tabLogin: HTMLButtonElement;
  tabRegister: HTMLButtonElement;
  feedback: HTMLDivElement;
  errorBox: HTMLDivElement;
  statusBox: HTMLDivElement;
  body: HTMLDivElement;
  profileRefs: ProfileRefs | null;
}

const GUEST_IMPORT_DISMISS_PREFIX = 'xixing_wendao_guest_import_dismissed_v1:';
const SEAL_HUES = [354, 26, 42, 168, 198, 222, 276, 318] as const;

const UNAVAILABLE_STATE: AccountState = {
  phase: 'guest',
  user: null,
  sync: 'guest',
  serviceAvailable: false,
  error: null,
  lastSyncedAt: null,
};

let refs: DialogRefs | null = null;
let options: AccountDialogOptions | null = null;
let view: InternalView = 'login';
let open = false;
let session = 0;
let busy = false;
let busyButton: HTMLButtonElement | null = null;
let busyOriginalLabel = '';
let unsubscribe: (() => void) | null = null;
let returnFocus: HTMLElement | null = null;
let rendered: { view: InternalView; phase: AccountState['phase']; userId: string | null } | null = null;

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  testId?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (testId) node.dataset.testid = testId;
  return node;
}

function createButtonEl(config: {
  label: string;
  action?: string;
  testId?: string;
  variant: 'primary' | 'ghost' | 'danger' | 'danger-outline' | 'link';
  size?: 'sm';
  type?: 'button' | 'submit';
  className?: string;
}): HTMLButtonElement {
  const classes = ['acct-btn', `acct-btn--${config.variant}`];
  if (config.size === 'sm') classes.push('acct-btn--sm');
  if (config.className) classes.push(config.className);
  const button = createEl('button', classes.join(' '), config.testId);
  button.type = config.type ?? 'button';
  if (config.action) button.dataset.action = config.action;
  button.textContent = config.label;
  return button;
}

function accountService(): AccountService | null {
  return (runtime as typeof runtime & { account?: AccountService | null }).account ?? null;
}

function readState(service: AccountService | null): AccountState {
  if (!service) return UNAVAILABLE_STATE;
  try {
    return service.state;
  } catch {
    return UNAVAILABLE_STATE;
  }
}

function serviceHasGuestProgress(service: AccountService | null): boolean {
  if (!service) return false;
  try {
    return service.hasGuestProgress();
  } catch {
    return false;
  }
}

function isGuestImportDismissed(userId: string): boolean {
  try {
    return window.localStorage.getItem(GUEST_IMPORT_DISMISS_PREFIX + userId) === '1';
  } catch {
    return false;
  }
}

function rememberGuestImportDismissed(userId: string): void {
  try {
    window.localStorage.setItem(GUEST_IMPORT_DISMISS_PREFIX + userId, '1');
  } catch {
    // 存储不可用时仅本次会话放弃提示；资料页仍可手动导入。
  }
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function hueForId(id: string): number {
  return SEAL_HUES[hashString(id || 'guest') % SEAL_HUES.length] ?? 354;
}

function initialFor(nickname: string): string {
  return Array.from(nickname.trim())[0] ?? '行';
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function byTestId<T extends HTMLElement>(testId: string): T | null {
  if (!refs) return null;
  return refs.dialog.querySelector<T>(`[data-testid="${testId}"]`);
}

function fieldValue(form: HTMLFormElement, name: string): string {
  const field = form.elements.namedItem(name);
  return field instanceof HTMLInputElement ? field.value : '';
}

function isCurrent(sessionId: number): boolean {
  return open && session === sessionId && refs !== null && refs.dialog.open;
}

// ---------------------------------------------------------------------------
// 错误解析 / 提示呈现
// ---------------------------------------------------------------------------

function normalizeFieldErrors(raw: unknown): FieldErrors {
  const out: FieldErrors = {};
  if (!raw || typeof raw !== 'object') return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const key =
        typeof record.field === 'string'
          ? record.field
          : typeof record.path === 'string'
            ? record.path
            : '';
      const message = typeof record.message === 'string' ? record.message.trim() : '';
      if (key && message) out[key] = message;
    }
    return out;
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

function parseAccountError(error: unknown, fallback: string): { message: string; fields: FieldErrors } {
  if (error && typeof error === 'object') {
    const accountError = error as Partial<AccountError>;
    const rawMessage = (accountError as { message?: unknown }).message;
    const message =
      typeof rawMessage === 'string' && rawMessage.trim().length > 0 ? rawMessage.trim() : fallback;
    return { message, fields: normalizeFieldErrors(accountError.fields) };
  }
  if (typeof error === 'string' && error.trim().length > 0) return { message: error.trim(), fields: {} };
  return { message: fallback, fields: {} };
}

function fieldMessageFor(fields: FieldErrors, key: string): string | undefined {
  const direct = fields[key];
  if (direct) return direct;
  // 注销确认的密码框 data-field="password"，服务端可能以 currentPassword 返回错误。
  if (key === 'password') return fields.currentPassword;
  return undefined;
}

function applyFieldErrors(fields: FieldErrors): void {
  if (!refs) return;
  for (const input of Array.from(refs.body.querySelectorAll<HTMLInputElement>('input[data-field]'))) {
    const key = input.dataset.field ?? '';
    if (fieldMessageFor(fields, key)) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  for (const errorEl of Array.from(refs.body.querySelectorAll<HTMLElement>('.acct-field-error'))) {
    const key = errorEl.dataset.errorFor ?? '';
    const message = fieldMessageFor(fields, key);
    if (message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    } else {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
  }
}

function clearFieldErrors(): void {
  if (!refs) return;
  for (const input of Array.from(refs.body.querySelectorAll<HTMLInputElement>('input[data-field]'))) {
    input.removeAttribute('aria-invalid');
  }
  for (const errorEl of Array.from(refs.body.querySelectorAll<HTMLElement>('.acct-field-error'))) {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }
}

function clearFeedback(): void {
  if (!refs) return;
  refs.errorBox.hidden = true;
  refs.errorBox.textContent = '';
  refs.statusBox.hidden = true;
  refs.statusBox.textContent = '';
  clearFieldErrors();
}

function showError(message: string, fields?: FieldErrors): void {
  if (!refs) return;
  refs.statusBox.hidden = true;
  refs.statusBox.textContent = '';
  refs.errorBox.textContent = message;
  refs.errorBox.hidden = false;
  // 仅在显式传入字段错误时覆盖字段状态；前端校验可先 applyFieldErrors(errors) 再只显示总错误。
  if (fields) applyFieldErrors(fields);
}

function showStatus(message: string): void {
  if (!refs) return;
  refs.errorBox.hidden = true;
  refs.errorBox.textContent = '';
  clearFieldErrors();
  refs.statusBox.textContent = message;
  refs.statusBox.hidden = false;
}

function showErrorFromCaught(error: unknown, fallback: string): void {
  const parsed = parseAccountError(error, fallback);
  const known = new Set<string>();
  if (refs) {
    for (const input of Array.from(refs.body.querySelectorAll<HTMLInputElement>('input[data-field]'))) {
      if (input.dataset.field) known.add(input.dataset.field);
    }
  }
  const extras: string[] = [];
  for (const [key, message] of Object.entries(parsed.fields)) {
    const knownKey = known.has(key) || (key === 'currentPassword' && known.has('password'));
    if (!knownKey) extras.push(message);
  }
  const full = extras.length > 0 ? `${parsed.message} ${extras.join(' ')}` : parsed.message;
  showError(full, parsed.fields);
}

// ---------------------------------------------------------------------------
// 忙碌 / 按钮状态
// ---------------------------------------------------------------------------

function lockAllButtons(): void {
  if (!refs) return;
  for (const button of Array.from(refs.dialog.querySelectorAll<HTMLButtonElement>('button'))) {
    button.disabled = true;
  }
}

function applyIdleControlState(): void {
  if (!refs || busy) return;
  const service = accountService();
  refs.serviceRetryButton.disabled = !service;
  const profile = refs.profileRefs;
  if (profile) {
    const state = readState(service);
    profile.syncRetryButton.disabled =
      !service ||
      state.phase === 'expired' ||
      state.phase === 'checking' ||
      state.sync === 'syncing' ||
      state.sync === 'guest';
  }
}

function setBusy(active: boolean, button?: HTMLButtonElement | null, busyLabel?: string): void {
  busy = active;
  if (!refs) return;
  if (active) {
    busyButton = button ?? null;
    busyOriginalLabel = button?.textContent ?? '';
    if (button && busyLabel) {
      button.textContent = busyLabel;
      button.classList.add('is-busy');
    }
    lockAllButtons();
    refs.dialog.setAttribute('aria-busy', 'true');
    refs.body.setAttribute('aria-busy', 'true');
  } else {
    if (busyButton && busyButton.isConnected) {
      busyButton.classList.remove('is-busy');
      if (busyOriginalLabel) busyButton.textContent = busyOriginalLabel;
    }
    busyButton = null;
    busyOriginalLabel = '';
    if (refs.dialog.isConnected) {
      refs.dialog.removeAttribute('aria-busy');
      refs.body.removeAttribute('aria-busy');
      for (const el of Array.from(refs.dialog.querySelectorAll<HTMLButtonElement>('button'))) {
        el.disabled = false;
      }
    }
    applyIdleControlState();
  }
}

// ---------------------------------------------------------------------------
// DOM 骨架（首次打开时懒创建）
// ---------------------------------------------------------------------------

function ensureDialog(): DialogRefs {
  if (refs) return refs;

  const dialog = createEl('dialog', 'acct-dialog', 'account-dialog');
  dialog.id = 'account-dialog';
  dialog.setAttribute('aria-labelledby', 'account-dialog-title');
  dialog.setAttribute('aria-describedby', 'account-dialog-subtitle');

  const card = createEl('div', 'acct-card');
  dialog.appendChild(card);

  // 头部
  const head = createEl('header', 'acct-head');
  const seal = createEl('span', 'acct-seal');
  seal.setAttribute('aria-hidden', 'true');
  seal.textContent = '行';
  const headText = createEl('div', 'acct-head-text');
  const title = createEl('h2', 'acct-title');
  title.id = 'account-dialog-title';
  title.textContent = '账号';
  const subtitle = createEl('p', 'acct-subtitle');
  subtitle.id = 'account-dialog-subtitle';
  subtitle.textContent = '云端存档与西行榜';
  headText.append(title, subtitle);
  head.append(seal, headText);
  card.appendChild(head);

  // 顶部提示（服务不可用 / 登录已过期）
  const alerts = createEl('div', 'acct-alerts');
  alerts.hidden = true;

  const serviceBanner = createEl('div', 'acct-alert acct-alert--warn', 'account-service-banner');
  serviceBanner.id = 'account-service-banner';
  serviceBanner.setAttribute('role', 'status');
  const serviceBannerText = createEl('span', 'acct-alert__text');
  const serviceRetryButton = createButtonEl({
    label: '重试连接',
    action: 'retry-service',
    testId: 'account-service-retry',
    variant: 'ghost',
    size: 'sm',
    className: 'acct-alert__action',
  });
  serviceBanner.append(serviceBannerText, serviceRetryButton);

  const expiredBanner = createEl('div', 'acct-alert acct-alert--warn', 'account-expired-banner');
  expiredBanner.id = 'account-expired-banner';
  const expiredBannerText = createEl('span', 'acct-alert__text');
  expiredBanner.appendChild(expiredBannerText);

  alerts.append(serviceBanner, expiredBanner);
  card.appendChild(alerts);

  // 反馈区（固定在滚动区之上）
  const feedback = createEl('div', 'acct-feedback');
  const errorBox = createEl('div', 'acct-alert acct-alert--error', 'account-error');
  errorBox.id = 'account-error';
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;
  const statusBox = createEl('div', 'acct-alert acct-alert--ok', 'account-status');
  statusBox.id = 'account-status';
  statusBox.setAttribute('role', 'status');
  statusBox.hidden = true;
  feedback.append(errorBox, statusBox);
  card.appendChild(feedback);

  // 页签
  const tabs = createEl('div', 'acct-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '账号入口');
  tabs.hidden = true;
  const tabLogin = createEl('button', 'acct-tab', 'account-tab-login');
  tabLogin.type = 'button';
  tabLogin.setAttribute('role', 'tab');
  tabLogin.dataset.action = 'switch-view';
  tabLogin.dataset.view = 'login';
  tabLogin.textContent = '登录';
  const tabRegister = createEl('button', 'acct-tab', 'account-tab-register');
  tabRegister.type = 'button';
  tabRegister.setAttribute('role', 'tab');
  tabRegister.dataset.action = 'switch-view';
  tabRegister.dataset.view = 'register';
  tabRegister.textContent = '注册';
  tabs.append(tabLogin, tabRegister);
  card.appendChild(tabs);

  // 内容区
  const body = createEl('div', 'acct-body');
  card.appendChild(body);

  // 关闭按钮（DOM 放最后，避免成为原生首个可聚焦元素；视觉绝对定位到右上角）
  const closeButton = createEl('button', 'acct-close', 'account-close');
  closeButton.type = 'button';
  closeButton.dataset.action = 'close';
  closeButton.setAttribute('aria-label', '关闭账号窗口');
  closeButton.title = '关闭（Esc）';
  card.appendChild(closeButton);

  refs = {
    dialog,
    card,
    seal,
    title,
    subtitle,
    closeButton,
    alerts,
    serviceBanner,
    serviceBannerText,
    serviceRetryButton,
    expiredBanner,
    expiredBannerText,
    tabs,
    tabLogin,
    tabRegister,
    feedback,
    errorBox,
    statusBox,
    body,
    profileRefs: null,
  };

  bindDialogEvents(dialog);
  document.body.appendChild(dialog);
  return refs;
}

function bindDialogEvents(dialog: HTMLDialogElement): void {
  // 阻止按键事件冒泡到 window 上的 Phaser KeyboardManager（输入框打字不触发游戏快捷键）。
  const stopGameKey = (event: Event): void => {
    event.stopPropagation();
  };
  dialog.addEventListener('keydown', stopGameKey);
  dialog.addEventListener('keyup', stopGameKey);
  dialog.addEventListener('keypress', stopGameKey);

  dialog.addEventListener('cancel', (event: Event) => {
    event.preventDefault();
    if (!busy) closeDialog();
  });

  dialog.addEventListener('close', () => {
    if (open && refs && !refs.dialog.open) finalizeClose();
  });

  dialog.addEventListener('click', (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (!target) return;
    if (target === dialog) {
      // 点击遮罩 / 卡片外空白：非提交中才允许关闭。
      if (!busy) closeDialog();
      return;
    }
    const actionElement = target.closest<HTMLElement>('[data-action]');
    if (!actionElement || busy) return;
    handleAction(actionElement);
  });

  dialog.addEventListener('submit', (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const kind = form.dataset.form;
    if (kind === 'login') void submitLogin(form);
    else if (kind === 'register') void submitRegister(form);
    else if (kind === 'nickname') void submitNickname(form);
    else if (kind === 'password') void submitPassword(form);
    else if (kind === 'delete') void submitDelete(form);
  });

  dialog.addEventListener('input', (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const field = target.closest<HTMLElement>('.acct-field');
    if (!field) return;
    target.removeAttribute('aria-invalid');
    const errorEl = field.querySelector<HTMLElement>('.acct-field-error');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    if (refs) {
      refs.errorBox.hidden = true;
      refs.errorBox.textContent = '';
    }
  });
}

/**
 * 捕获阶段兜底：当弹层打开且焦点因任何原因落到弹层外时，拦截键盘事件，防止触发游戏快捷键。
 * 焦点在弹层内的事件不受影响（正常输入 / Esc 关闭 / 原生焦点陷阱均保持有效）。
 */
function guardGlobalKey(event: KeyboardEvent): void {
  const current = refs;
  if (!current || !current.dialog.open) return;
  const target = event.target;
  if (target instanceof Node && current.dialog.contains(target)) return;
  event.stopPropagation();
  event.preventDefault();
}

// ---------------------------------------------------------------------------
// 头像 / 资料动态内容
// ---------------------------------------------------------------------------

function readSaveSummary(): SaveSummary {
  try {
    const store = runtime.saveStore;
    if (!store) return { level: null, title: null, lit: null };
    const save = store.loadV3();
    return {
      level: save.playerLevel,
      title: getTitleV3(save),
      lit: getLitCountV3(save),
    };
  } catch {
    return { level: null, title: null, lit: null };
  }
}

function buildChips(container: HTMLElement, user: AccountUser, state: AccountState): void {
  container.replaceChildren();
  const summary = readSaveSummary();
  const add = (text: string, className: string, testId?: string): void => {
    const chip = createEl('span', `acct-chip ${className}`.trim(), testId);
    chip.textContent = text;
    container.appendChild(chip);
  };
  add(summary.level !== null ? `Lv.${summary.level}` : '等级 —', '', 'account-profile-level');
  add(summary.title ? `称号「${summary.title}」` : '称号 —', '', 'account-profile-title');
  add(
    summary.lit !== null ? `已点亮 ${summary.lit}/${TOTAL_LEVELS}` : '已点亮 —',
    '',
    'account-profile-lit',
  );
  add(
    user.rankingVisible ? '上榜：开启' : '上榜：关闭',
    user.rankingVisible ? 'acct-chip--gold' : 'acct-chip--off',
    'account-profile-ranking-chip',
  );
  if (state.phase === 'expired') add('登录已过期', 'acct-chip--danger', 'account-profile-expired-chip');
}

function syncDisplay(state: AccountState): { key: string; label: string } {
  if (state.phase === 'expired') return { key: 'auth-expired', label: '登录已过期' };
  if (state.phase === 'checking') return { key: 'syncing', label: '同步中' };
  switch (state.sync) {
    case 'synced':
      return { key: 'synced', label: '已同步' };
    case 'syncing':
      return { key: 'syncing', label: '同步中' };
    case 'pending':
      return { key: 'pending', label: '待同步' };
    case 'offline':
      return { key: 'offline', label: '离线' };
    case 'error':
      return { key: 'error', label: '同步失败' };
    case 'auth-expired':
      return { key: 'auth-expired', label: '登录已过期' };
    case 'guest':
      return { key: 'guest', label: '未登录' };
    default:
      return { key: 'pending', label: '待同步' };
  }
}

function applySyncToRefs(profile: ProfileRefs, state: AccountState): void {
  const service = accountService();
  const display = syncDisplay(state);
  profile.syncDot.dataset.sync = display.key;
  profile.syncLabel.textContent = display.label;
  const time = state.lastSyncedAt ? formatDateTime(state.lastSyncedAt) : '';
  profile.syncTime.textContent = time ? `最近同步 ${time}` : '尚未同步';
  const errorText = typeof state.error === 'string' ? state.error.trim() : '';
  profile.syncError.hidden = errorText.length === 0;
  profile.syncError.textContent = errorText;

  let note = '';
  if (state.phase === 'expired') note = '重新登录后会继续同步本机未上传的进度。';
  else if (state.sync === 'pending') note = '本机有成绩待同步，稍后会自动同步；也可点击“立即重试”。';
  else if (state.sync === 'offline') note = '当前离线，进度已保存在本机；恢复网络后会自动同步。';
  else if (state.sync === 'error') note = '进度已保存在本机，稍后会自动重试同步。';
  else if (state.sync === 'syncing') note = '正在同步本机进度…';
  profile.syncNote.hidden = note.length === 0;
  profile.syncNote.textContent = note;

  profile.syncRetryButton.disabled =
    busy ||
    !service ||
    state.phase === 'expired' ||
    state.phase === 'checking' ||
    state.sync === 'syncing' ||
    state.sync === 'guest';
}

function refreshProfileState(state: AccountState, user: AccountUser): void {
  const profile = refs?.profileRefs;
  if (!profile) return;
  const hue = hueForId(user.id);
  const initial = initialFor(user.nickname);
  profile.avatar.textContent = initial;
  profile.avatar.style.setProperty('--acct-seal-hue', String(hue));
  profile.nickname.textContent = user.nickname;
  profile.username.textContent = `登录名：${user.username}`;
  buildChips(profile.chips, user, state);
  styleRankingButton(profile.rankingButton, user.rankingVisible);
  profile.reLoginButton.hidden = state.phase !== 'expired';
  applySyncToRefs(profile, state);
  if (refs && view === 'profile') refs.seal.textContent = initial;
}

function styleRankingButton(button: HTMLButtonElement, visible: boolean): void {
  button.textContent = `参与排行榜：${visible ? '开' : '关'}`;
  button.classList.toggle('acct-btn--primary', visible);
  button.classList.toggle('acct-btn--ghost', !visible);
  button.setAttribute('aria-pressed', visible ? 'true' : 'false');
  button.title = visible ? '点击关闭上榜' : '点击开启上榜';
}

// ---------------------------------------------------------------------------
// 表单字段
// ---------------------------------------------------------------------------

interface FieldSpec {
  id: string;
  name: string;
  label: string;
  testId: string;
  type?: 'text' | 'password';
  autocomplete: string;
  placeholder?: string;
  maxLength?: number;
  fieldKey?: string;
  toggleTestId?: string;
  autocapitalize?: 'none' | 'off';
  spellcheck?: boolean;
}

function createField(spec: FieldSpec): { wrap: HTMLDivElement; input: HTMLInputElement; error: HTMLParagraphElement } {
  const wrap = createEl('div', 'acct-field');
  const label = createEl('label', 'acct-label');
  label.htmlFor = spec.id;
  label.textContent = spec.label;
  wrap.appendChild(label);

  const input = createEl('input', 'acct-input', spec.testId);
  input.id = spec.id;
  input.name = spec.name;
  input.type = spec.type ?? 'text';
  input.setAttribute('autocomplete', spec.autocomplete);
  input.dataset.field = spec.fieldKey ?? spec.name;
  if (spec.placeholder) input.placeholder = spec.placeholder;
  if (spec.maxLength !== undefined) input.maxLength = spec.maxLength;
  if (spec.autocapitalize) input.autocapitalize = spec.autocapitalize;
  if (spec.spellcheck !== undefined) input.spellcheck = spec.spellcheck;

  if (spec.type === 'password' && spec.toggleTestId) {
    const group = createEl('div', 'acct-input-group');
    group.appendChild(input);
    const eye = createEl('button', 'acct-eye', spec.toggleTestId);
    eye.type = 'button';
    eye.dataset.action = 'toggle-password';
    eye.dataset.target = spec.id;
    eye.textContent = '显示';
    eye.setAttribute('aria-label', `显示${spec.label}`);
    eye.setAttribute('aria-pressed', 'false');
    eye.setAttribute('aria-controls', spec.id);
    group.appendChild(eye);
    wrap.appendChild(group);
  } else {
    wrap.appendChild(input);
  }

  const error = createEl('p', 'acct-field-error');
  error.id = `${spec.id}-error`;
  error.dataset.errorFor = spec.fieldKey ?? spec.name;
  error.hidden = true;
  error.setAttribute('aria-live', 'polite');
  wrap.appendChild(error);
  input.setAttribute('aria-describedby', error.id);
  return { wrap, input, error };
}

// ---------------------------------------------------------------------------
// 各视图 DOM
// ---------------------------------------------------------------------------

function buildCheckingView(): HTMLElement {
  const root = createEl('div', 'acct-view');
  root.dataset.testid = 'account-checking-view';
  const box = createEl('div', 'acct-checking');
  const spinner = createEl('div', 'acct-checking__spinner');
  spinner.setAttribute('aria-hidden', 'true');
  const line = createEl('p', 'acct-checking__text');
  line.textContent = '正在检查登录状态…';
  box.append(spinner, line);
  root.appendChild(box);
  return root;
}

function buildLoginView(state: AccountState): HTMLElement {
  const root = createEl('div', 'acct-view');
  root.dataset.testid = 'account-login-view';

  const form = createEl('form', 'acct-form', 'account-login-form');
  form.dataset.form = 'login';
  form.noValidate = true;

  const usernameField = createField({
    id: 'acct-login-username',
    name: 'username',
    label: '用户名',
    testId: 'account-login-username',
    autocomplete: 'username',
    placeholder: '请输入用户名',
    maxLength: 20,
    autocapitalize: 'none',
    spellcheck: false,
  });
  const passwordField = createField({
    id: 'acct-login-password',
    name: 'password',
    label: '密码',
    testId: 'account-login-password',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: '请输入密码',
    maxLength: 128,
    toggleTestId: 'account-login-toggle-password',
  });

  const actions = createEl('div', 'acct-actions acct-actions--end');
  actions.appendChild(
    createButtonEl({ label: '登录', testId: 'account-login-submit', variant: 'primary', type: 'submit' }),
  );
  form.append(usernameField.wrap, passwordField.wrap, actions);
  root.appendChild(form);

  const guestHint = createEl('p', 'acct-hint');
  guestHint.textContent = '游客进度保留在本机；登录后可选择并入账号。';
  const forgotHint = createEl('p', 'acct-hint');
  forgotHint.textContent = '忘记密码？本服不提供自助找回，请联系服务器管理员重置。';
  root.append(guestHint, forgotHint);

  if (state.phase === 'expired' && state.user) {
    const expiredHint = createEl('p', 'acct-hint acct-hint--warn');
    expiredHint.textContent = `登录已过期，本机账号存档保留。可重新登录账号「${state.user.nickname}」，或先查看本机账号资料。`;
    const links = createEl('div', 'acct-actions');
    links.appendChild(
      createButtonEl({
        label: '查看本机账号资料',
        action: 'view-profile',
        testId: 'account-view-profile',
        variant: 'link',
      }),
    );
    root.append(expiredHint, links);
  }
  return root;
}

function buildRegisterView(): HTMLElement {
  const root = createEl('div', 'acct-view');
  root.dataset.testid = 'account-register-view';

  const form = createEl('form', 'acct-form', 'account-register-form');
  form.dataset.form = 'register';
  form.noValidate = true;

  const usernameField = createField({
    id: 'acct-register-username',
    name: 'username',
    label: '用户名',
    testId: 'account-register-username',
    autocomplete: 'username',
    placeholder: '2–20 位字母 / 数字 / 下划线',
    maxLength: 20,
    autocapitalize: 'none',
    spellcheck: false,
  });
  const nicknameField = createField({
    id: 'acct-register-nickname',
    name: 'nickname',
    label: '昵称',
    testId: 'account-register-nickname',
    autocomplete: 'nickname',
    placeholder: '1–12 个字',
    maxLength: 12,
    spellcheck: false,
  });
  const passwordField = createField({
    id: 'acct-register-password',
    name: 'password',
    label: '密码',
    testId: 'account-register-password',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '8–128 位',
    maxLength: 128,
    toggleTestId: 'account-register-toggle-password',
  });
  const confirmField = createField({
    id: 'acct-register-confirm',
    name: 'confirmPassword',
    label: '确认密码',
    testId: 'account-register-confirm',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '请再次输入密码',
    maxLength: 128,
    fieldKey: 'confirmPassword',
    toggleTestId: 'account-register-confirm-toggle',
  });

  // 上榜提示紧随表单字段，保证首屏可见；规则清单放在提交按钮下方，超出时内部滚动。
  const rankHint = createEl('p', 'acct-hint');
  rankHint.textContent = '昵称与成长数据会出现在排行榜，可在账号设置关闭。';
  const actions = createEl('div', 'acct-actions acct-actions--end');
  actions.appendChild(
    createButtonEl({
      label: '注册并登录',
      testId: 'account-register-submit',
      variant: 'primary',
      type: 'submit',
    }),
  );
  form.append(usernameField.wrap, nicknameField.wrap, passwordField.wrap, confirmField.wrap, rankHint, actions);
  root.appendChild(form);

  const rules = createEl('ul', 'acct-rules');
  for (const line of [
    '用户名：2–20 位字母、数字或下划线',
    '昵称：1–12 个字',
    '密码：8–128 位',
  ]) {
    const item = createEl('li');
    item.textContent = line;
    rules.appendChild(item);
  }
  const guestHint = createEl('p', 'acct-hint');
  guestHint.textContent = '新注册账号也可选择并入本机游客进度；本机游客档不会被删除。';
  root.append(rules, guestHint);
  return root;
}

function buildSyncPanel(): {
  panel: HTMLDivElement;
  syncDot: HTMLSpanElement;
  syncLabel: HTMLSpanElement;
  syncTime: HTMLSpanElement;
  syncError: HTMLParagraphElement;
  syncNote: HTMLParagraphElement;
  syncRetryButton: HTMLButtonElement;
} {
  const panel = createEl('div', 'acct-sync-panel');
  const title = createEl('span', 'acct-sync-title');
  title.textContent = '同步状态';
  const status = createEl('span', 'acct-sync-status');
  const syncDot = createEl('span', 'acct-sync-dot');
  syncDot.dataset.testid = 'account-sync-dot';
  syncDot.setAttribute('aria-hidden', 'true');
  const syncLabel = createEl('span');
  syncLabel.dataset.testid = 'account-sync-label';
  status.append(syncDot, syncLabel);
  const syncTime = createEl('span', 'acct-sync-time');
  syncTime.dataset.testid = 'account-sync-time';
  const syncRetryButton = createButtonEl({
    label: '立即重试',
    action: 'retry-sync',
    testId: 'account-retry-sync',
    variant: 'ghost',
    size: 'sm',
  });
  const syncError = createEl('p', 'acct-sync-error', 'account-sync-error');
  syncError.hidden = true;
  const syncNote = createEl('p', 'acct-sync-note', 'account-sync-note');
  syncNote.hidden = true;
  panel.append(title, status, syncTime, syncRetryButton, syncError, syncNote);
  return { panel, syncDot, syncLabel, syncTime, syncError, syncNote, syncRetryButton };
}

function buildProfileView(state: AccountState, user: AccountUser): HTMLElement {
  const service = accountService();
  const root = createEl('div', 'acct-view');
  root.dataset.testid = 'account-profile';

  // 身份卡
  const identity = createEl('div', 'acct-identity');
  const avatar = createEl('div', 'acct-avatar');
  avatar.dataset.testid = 'account-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const identityInfo = createEl('div', 'acct-identity-info');
  const nickname = createEl('h2', 'acct-nickname');
  nickname.dataset.testid = 'account-profile-nickname';
  const username = createEl('p', 'acct-username');
  username.dataset.testid = 'account-profile-username';
  const chips = createEl('div', 'acct-chips');
  identityInfo.append(nickname, username, chips);
  identity.append(avatar, identityInfo);
  root.appendChild(identity);

  // 同步状态
  const syncNodes = buildSyncPanel();
  root.appendChild(syncNodes.panel);

  // 修改昵称
  const nicknameSection = createEl('section', 'acct-section');
  const nicknameTitle = createEl('h3', 'acct-section-title');
  nicknameTitle.textContent = '修改昵称';
  const nicknameDesc = createEl('p', 'acct-section-desc');
  nicknameDesc.textContent = '昵称会显示在西行榜上，1–12 个字；修改后榜单与场景中的显示会同步更新。';
  const nicknameForm = createEl('form', 'acct-inline-form', 'account-nickname-form');
  nicknameForm.dataset.form = 'nickname';
  nicknameForm.noValidate = true;
  const nicknameField = createField({
    id: 'acct-nickname',
    name: 'nickname',
    label: '新昵称',
    testId: 'account-nickname-input',
    autocomplete: 'nickname',
    placeholder: '1–12 个字',
    maxLength: 12,
    spellcheck: false,
  });
  nicknameField.input.value = user.nickname;
  const nicknameSave = createButtonEl({
    label: '保存昵称',
    testId: 'account-nickname-save',
    variant: 'ghost',
    type: 'submit',
  });
  nicknameForm.append(nicknameField.wrap, nicknameSave);
  nicknameSection.append(nicknameTitle, nicknameDesc, nicknameForm);
  root.appendChild(nicknameSection);

  // 上榜开关
  const rankingSection = createEl('section', 'acct-section');
  const rankingTitle = createEl('h3', 'acct-section-title');
  rankingTitle.textContent = '上榜设置';
  const rankingRow = createEl('div', 'acct-toggle-row');
  const rankingCopy = createEl('div', 'acct-toggle-copy');
  const rankingRowTitle = createEl('p', 'acct-toggle-title');
  rankingRowTitle.textContent = '排行榜可见性';
  const rankingNote = createEl('p', 'acct-toggle-note');
  rankingNote.textContent =
    '开启后，你的昵称、称号、荣誉与星数会出现在总榜和单关榜；关闭后不会出现在总榜和单关榜，仍可正常查看榜单。';
  rankingCopy.append(rankingRowTitle, rankingNote);
  const rankingButton = createButtonEl({
    label: '参与排行榜：开',
    action: 'ranking-toggle',
    testId: 'account-ranking-toggle',
    variant: 'primary',
  });
  styleRankingButton(rankingButton, user.rankingVisible);
  rankingRow.append(rankingCopy, rankingButton);
  rankingSection.append(rankingTitle, rankingRow);
  root.appendChild(rankingSection);

  // 修改密码
  const passwordSection = createEl('section', 'acct-section');
  const passwordTitle = createEl('h3', 'acct-section-title');
  passwordTitle.textContent = '修改密码';
  const passwordDesc = createEl('p', 'acct-section-desc');
  passwordDesc.textContent = '修改成功后，其他设备会退出登录；当前设备保持登录。';
  const passwordForm = createEl('form', 'acct-form', 'account-password-form');
  passwordForm.dataset.form = 'password';
  passwordForm.noValidate = true;
  const passwordGrid = createEl('div', 'acct-password-grid');
  const currentPassword = createField({
    id: 'acct-current-password',
    name: 'currentPassword',
    label: '当前密码',
    testId: 'account-current-password',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: '请输入当前密码',
    maxLength: 128,
    toggleTestId: 'account-current-password-toggle',
  });
  currentPassword.wrap.classList.add('acct-field--current');
  const newPassword = createField({
    id: 'acct-new-password',
    name: 'newPassword',
    label: '新密码',
    testId: 'account-new-password',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '8–128 位',
    maxLength: 128,
    toggleTestId: 'account-new-password-toggle',
  });
  const confirmPassword = createField({
    id: 'acct-confirm-password',
    name: 'confirmPassword',
    label: '确认新密码',
    testId: 'account-confirm-password',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '请再次输入新密码',
    maxLength: 128,
    fieldKey: 'confirmPassword',
    toggleTestId: 'account-confirm-password-toggle',
  });
  const passwordActions = createEl('div', 'acct-actions acct-actions--end');
  passwordActions.appendChild(
    createButtonEl({
      label: '修改密码',
      testId: 'account-change-password-submit',
      variant: 'ghost',
      type: 'submit',
    }),
  );
  passwordGrid.append(currentPassword.wrap, newPassword.wrap, confirmPassword.wrap, passwordActions);
  passwordForm.appendChild(passwordGrid);
  passwordSection.append(passwordTitle, passwordDesc, passwordForm);
  root.appendChild(passwordSection);

  // 游客进度（仅本机确有游客进度时出现）
  let importButton: HTMLButtonElement | null = null;
  if (serviceHasGuestProgress(service)) {
    const guestSection = createEl('section', 'acct-section');
    const guestTitle = createEl('h3', 'acct-section-title');
    guestTitle.textContent = '游客进度';
    const guestDesc = createEl('p', 'acct-section-desc');
    guestDesc.textContent =
      '本机仍有游客进度。导入后，账号存档会合并游客进度；本机游客档不会删除，仍可在游客模式下继续使用。';
    const guestActions = createEl('div', 'acct-actions');
    importButton = createButtonEl({
      label: '导入游客进度',
      action: 'import-guest',
      testId: 'account-import-guest',
      variant: 'ghost',
    });
    guestActions.appendChild(importButton);
    guestSection.append(guestTitle, guestDesc, guestActions);
    root.appendChild(guestSection);
  }

  // 会话（退出 / 过期后重新登录）
  const sessionSection = createEl('section', 'acct-section');
  const sessionTitle = createEl('h3', 'acct-section-title');
  sessionTitle.textContent = '会话';
  const sessionDesc = createEl('p', 'acct-section-desc');
  sessionDesc.textContent =
    '退出后本机保留账号缓存与未同步进度，下次登录继续同步；游客档始终独立保存在本机。';
  const sessionRow = createEl('div', 'acct-session-row');
  const reLoginButton = createButtonEl({
    label: '重新登录',
    action: 're-login',
    testId: 'account-relogin',
    variant: 'primary',
  });
  reLoginButton.hidden = state.phase !== 'expired';
  const logoutButton = createButtonEl({
    label: '退出登录',
    action: 'logout',
    testId: 'account-logout',
    variant: 'ghost',
  });
  sessionRow.append(reLoginButton, logoutButton);
  sessionSection.append(sessionTitle, sessionDesc, sessionRow);
  root.appendChild(sessionSection);

  // 危险区域
  const dangerZone = createEl('div', 'acct-danger-zone');
  const dangerTitle = createEl('h3', 'acct-section-title');
  dangerTitle.textContent = '危险区域';
  const dangerDesc = createEl('p', 'acct-section-desc');
  dangerDesc.textContent = '注销账号将永久删除账号、云端存档与排行记录，此操作不可恢复。';
  const dangerActions = createEl('div', 'acct-actions');
  const deleteButton = createButtonEl({
    label: '注销账号…',
    action: 'delete-open',
    testId: 'account-delete-open',
    variant: 'danger-outline',
    size: 'sm',
  });
  dangerActions.appendChild(deleteButton);
  dangerZone.append(dangerTitle, dangerDesc, dangerActions);
  root.appendChild(dangerZone);

  const footnote = createEl('p', 'acct-footnote');
  footnote.textContent = '账号用于云存档与西行榜 · 本机游客档始终保留';
  root.appendChild(footnote);

  refs!.profileRefs = {
    avatar,
    nickname,
    username,
    chips,
    syncDot: syncNodes.syncDot,
    syncLabel: syncNodes.syncLabel,
    syncTime: syncNodes.syncTime,
    syncError: syncNodes.syncError,
    syncNote: syncNodes.syncNote,
    syncRetryButton: syncNodes.syncRetryButton,
    rankingButton,
    nicknameInput: nicknameField.input,
    importButton,
    reLoginButton,
  };
  refreshProfileState(state, user);
  return root;
}

function buildGuestImportView(user: AccountUser): HTMLElement {
  const root = createEl('div', 'acct-view acct-view--confirm');
  root.dataset.testid = 'account-import-prompt';

  const head = createEl('div', 'acct-confirm-head');
  const seal = createEl('span', 'acct-confirm-seal');
  seal.setAttribute('aria-hidden', 'true');
  seal.textContent = '并';
  const title = createEl('h3', 'acct-confirm-title');
  title.textContent = '将游客进度并入账号？';
  head.append(seal, title);

  const text = createEl('p', 'acct-confirm-text');
  text.append('检测到本机有游客进度，是否将其并入账号「');
  const strong = createEl('strong');
  strong.textContent = user.nickname;
  text.append(strong, '」？');

  const note = createEl('p', 'acct-confirm-note');
  note.textContent =
    '并入后，账号存档会合并游客进度；本机游客档不会删除，你仍可在游客模式下继续使用。选择“暂不并入”后，仍可在账号资料中的“导入游客进度”随时并入。';

  const actions = createEl('div', 'acct-confirm-actions');
  const accept = createButtonEl({
    label: '并入账号',
    action: 'import-accept',
    testId: 'account-import-accept',
    variant: 'primary',
  });
  const decline = createButtonEl({
    label: '暂不并入',
    action: 'import-decline',
    testId: 'account-import-decline',
    variant: 'ghost',
  });
  actions.append(accept, decline);
  root.append(head, text, note, actions);
  return root;
}

function buildLogoutConfirmView(user: AccountUser): HTMLElement {
  const root = createEl('div', 'acct-view acct-view--confirm');
  root.dataset.testid = 'account-logout-confirm-view';

  const head = createEl('div', 'acct-confirm-head');
  const seal = createEl('span', 'acct-confirm-seal');
  seal.setAttribute('aria-hidden', 'true');
  seal.textContent = '退';
  const title = createEl('h3', 'acct-confirm-title');
  title.textContent = '尚有进度未同步';
  head.append(seal, title);

  const text = createEl('p', 'acct-confirm-text');
  text.append('账号「');
  const strong = createEl('strong');
  strong.textContent = user.nickname;
  text.append(strong, '」尚有进度未同步，退出后保留在本机，下次登录继续同步。');

  const note = createEl('p', 'acct-confirm-note');
  note.textContent =
    '可先取消，回到账号资料点击“立即重试”完成同步后再退出。若仍要退出，本机未同步进度与账号缓存会保留，下次登录同账号时继续合并。';

  const actions = createEl('div', 'acct-confirm-actions');
  const cancel = createButtonEl({
    label: '取消',
    action: 'logout-cancel',
    testId: 'account-logout-cancel',
    variant: 'primary',
  });
  const force = createButtonEl({
    label: '仍要退出',
    action: 'logout-force',
    testId: 'account-logout-force',
    variant: 'danger-outline',
  });
  actions.append(cancel, force);
  root.append(head, text, note, actions);
  return root;
}

function buildDeleteConfirmView(user: AccountUser): HTMLElement {
  const root = createEl('div', 'acct-view acct-view--confirm');
  root.dataset.testid = 'account-delete-confirm-view';

  const head = createEl('div', 'acct-confirm-head');
  const seal = createEl('span', 'acct-confirm-seal acct-confirm-seal--danger');
  seal.setAttribute('aria-hidden', 'true');
  seal.textContent = '销';
  const title = createEl('h3', 'acct-confirm-title');
  title.textContent = '确认注销账号';
  head.append(seal, title);

  const target = createEl('p', 'acct-confirm-note');
  target.append('即将注销账号「');
  const strong = createEl('strong');
  strong.textContent = user.nickname;
  target.append(strong, `」（登录名：${user.username}）。`);

  const form = createEl('form', 'acct-form', 'account-delete-form');
  form.dataset.form = 'delete';
  form.noValidate = true;

  const dangerBox = createEl('div', 'acct-danger-box');
  const warning = createEl('p', 'acct-confirm-text acct-confirm-danger');
  warning.textContent = '此操作不可恢复，将删除账号、云端存档与排行记录。';
  const passwordField = createField({
    id: 'acct-delete-password',
    name: 'password',
    label: '当前密码（确认身份）',
    testId: 'account-delete-password',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: '请输入当前密码',
    maxLength: 128,
    fieldKey: 'password',
  });
  const actions = createEl('div', 'acct-confirm-actions');
  const cancel = createButtonEl({
    label: '取消',
    action: 'delete-cancel',
    testId: 'account-delete-cancel',
    variant: 'ghost',
  });
  const submit = createButtonEl({
    label: '确认注销账号',
    testId: 'account-delete-confirm',
    variant: 'danger',
    type: 'submit',
  });
  actions.append(cancel, submit);
  dangerBox.append(warning, passwordField.wrap, actions);
  form.appendChild(dangerBox);
  root.append(head, target, form);
  return root;
}

// ---------------------------------------------------------------------------
// 视图协调与渲染
// ---------------------------------------------------------------------------

function effectiveView(state: AccountState): InternalView {
  if (state.phase === 'checking' && !state.user) return 'checking';
  const current = view;
  if (current === 'profile' || current === 'logout-confirm' || current === 'delete-confirm') {
    if (state.phase === 'guest' || state.phase === 'checking' || !state.user) return 'login';
    return current;
  }
  if (current === 'guest-import') {
    if (state.phase !== 'authenticated' || !state.user) return 'login';
    return current;
  }
  // login / register
  if (state.phase === 'authenticated' && state.user) return 'profile';
  if (state.phase === 'expired' && current === 'register') return 'login';
  return current;
}

function renderTabs(activeView: InternalView, state: AccountState): void {
  if (!refs) return;
  const showTabs = state.phase === 'guest' && (activeView === 'login' || activeView === 'register');
  refs.tabs.hidden = !showTabs;
  const loginActive = activeView === 'login';
  refs.tabLogin.setAttribute('aria-selected', loginActive ? 'true' : 'false');
  refs.tabRegister.setAttribute('aria-selected', loginActive ? 'false' : 'true');
  refs.tabLogin.tabIndex = loginActive ? 0 : -1;
  refs.tabRegister.tabIndex = loginActive ? -1 : 0;
}

function updateChromeBanners(state: AccountState): void {
  if (!refs) return;
  const service = accountService();
  const unavailable = !service || !state.serviceAvailable;
  const expired = state.phase === 'expired';
  refs.serviceBanner.hidden = !unavailable;
  refs.serviceBannerText.textContent =
    '账号服务暂不可用，当前无法登录、注册或同步；本地进度不受影响，请稍后重试。';
  // 过期的恢复入口是重新登录表单，不显示“重试连接”；游客/已登录时可用它重探服务。
  refs.serviceRetryButton.hidden = !service || expired;
  refs.serviceRetryButton.disabled = busy || !service;

  refs.expiredBanner.hidden = !expired;
  refs.expiredBannerText.textContent =
    '登录已过期，本机仍有未同步进度，请重新登录。本地账号存档保留，不会自动切换到游客。';
  refs.alerts.hidden = !unavailable && !expired;
}

function renderChrome(activeView: InternalView, state: AccountState): void {
  if (!refs) return;
  let title = '账号';
  let subtitle = '云端存档与西行榜';
  let seal = '行';
  switch (activeView) {
    case 'checking':
      title = '账号';
      subtitle = '正在检查登录状态…';
      seal = '行';
      break;
    case 'login':
      if (state.phase === 'expired') {
        title = '重新登录';
        subtitle = '登录已过期，本机账号存档保留';
        seal = '登';
      } else {
        title = '登录账号';
        subtitle = '登录后可同步云存档，并参与西行榜排名';
        seal = '登';
      }
      break;
    case 'register':
      title = '注册账号';
      subtitle = '创建西行身份，云端保存进度';
      seal = '册';
      break;
    case 'profile':
      title = '账号资料';
      subtitle = '管理昵称、上榜设置与账号安全';
      seal = state.user ? initialFor(state.user.nickname) : '籍';
      break;
    case 'guest-import':
      title = '并入游客进度';
      subtitle = state.user ? `当前登录：${state.user.nickname}` : '登录成功';
      seal = '并';
      break;
    case 'logout-confirm':
      title = '退出登录';
      subtitle = state.user ? `当前登录：${state.user.nickname}` : '尚有进度未同步';
      seal = '退';
      break;
    case 'delete-confirm':
      title = '注销账号';
      subtitle = '此操作不可恢复';
      seal = '销';
      break;
    default:
      break;
  }
  refs.title.textContent = title;
  refs.subtitle.textContent = subtitle;
  refs.seal.textContent = seal;
  updateChromeBanners(state);
  renderTabs(activeView, state);
}

function render(): void {
  if (!refs || !open) return;
  const service = accountService();
  const state = readState(service);
  const activeView = effectiveView(state);
  if (activeView !== 'checking' && activeView !== view) view = activeView;

  renderChrome(activeView, state);
  refs.profileRefs = null;
  refs.body.replaceChildren();
  // 切换视图 / 重绘后回到内容区顶部，避免沿用上一视图的滚动位置。
  refs.body.scrollTop = 0;

  if (activeView === 'checking') {
    refs.body.appendChild(buildCheckingView());
  } else if (activeView === 'login') {
    refs.body.appendChild(buildLoginView(state));
  } else if (activeView === 'register') {
    refs.body.appendChild(buildRegisterView());
  } else if (activeView === 'profile') {
    if (state.user) refs.body.appendChild(buildProfileView(state, state.user));
  } else if (activeView === 'guest-import') {
    if (state.user) refs.body.appendChild(buildGuestImportView(state.user));
  } else if (activeView === 'logout-confirm') {
    if (state.user) refs.body.appendChild(buildLogoutConfirmView(state.user));
  } else if (activeView === 'delete-confirm') {
    if (state.user) refs.body.appendChild(buildDeleteConfirmView(state.user));
  }

  if (busy) lockAllButtons();
  else applyIdleControlState();

  rendered = {
    view: activeView,
    phase: state.phase,
    userId: state.user ? state.user.id : null,
  };
}

function focusFirstControl(): void {
  if (!refs) return;
  // 优先落在首个可见输入框；无输入框的视图（并入确认 / 退出确认 / 检查中）才落到首个按钮。
  const candidates = refs.body.querySelectorAll<HTMLElement>(
    'input:not([disabled]):not([type="hidden"]), button:not([disabled])',
  );
  const ordered = [
    ...Array.from(candidates).filter((node) => node instanceof HTMLInputElement),
    ...Array.from(candidates).filter((node) => !(node instanceof HTMLInputElement)),
  ];
  for (const node of ordered) {
    if (node.hidden || node.offsetParent === null) continue;
    try {
      node.focus({ preventScroll: true });
    } catch {
      // 忽略焦点异常
    }
    return;
  }
  refs.closeButton.focus();
}

function focusFirstInvalid(): void {
  if (!refs) return;
  const invalid = refs.body.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (invalid) {
    try {
      invalid.focus();
    } catch {
      // 忽略焦点异常
    }
  }
}

// ---------------------------------------------------------------------------
// 状态变化（订阅）
// ---------------------------------------------------------------------------

function handleAccountStateChange(): void {
  if (!refs || !open) return;
  const service = accountService();
  if (!service) return;
  let state: AccountState;
  try {
    state = service.state;
  } catch {
    return;
  }
  updateChromeBanners(state);
  if (busy) return;

  const activeView = effectiveView(state);
  const viewChanged = !rendered || activeView !== rendered.view;
  const phaseChanged = !rendered || state.phase !== rendered.phase;
  const userChanged = !rendered || (state.user ? state.user.id : null) !== rendered.userId;
  const loginChromeNeedsRender = (activeView === 'login' || activeView === 'register') && phaseChanged;

  if (viewChanged || userChanged || loginChromeNeedsRender) {
    clearFeedback();
    render();
    return;
  }
  if (activeView === 'profile' && state.user) {
    refreshProfileState(state, state.user);
  }
}

// ---------------------------------------------------------------------------
// 账号动作
// ---------------------------------------------------------------------------

function notifyAuth(kind: 'login' | 'logout' | 'profile'): void {
  const callback = options?.onAuthChange;
  if (!callback) return;
  try {
    callback(kind);
  } catch {
    // 调用方回调异常不应影响弹层状态。
  }
}

function handleAuthSuccess(): void {
  if (!refs || !open) return;
  const service = accountService();
  const state = readState(service);
  // 登录/注册成功：服务器存档已切换为活动存档，立即通知场景载入新存档（每个动作只通知一次）。
  notifyAuth('login');
  if (!open) return;

  if (service && state.phase === 'authenticated' && state.user) {
    const needsPrompt = serviceHasGuestProgress(service) && !isGuestImportDismissed(state.user.id);
    if (needsPrompt) {
      view = 'guest-import';
      clearFeedback();
      render();
      focusFirstControl();
      return;
    }
    closeDialog();
    return;
  }

  // 极少见：登录请求返回成功但状态尚未变为 authenticated（或再次过期）——留在登录页并提示。
  view = 'login';
  clearFeedback();
  render();
  showError(
    state.phase === 'expired'
      ? '登录已过期，请重新登录。'
      : '登录状态尚未确认，请稍后重试；若已登录可重新打开账号窗口。',
  );
}

async function submitLogin(form: HTMLFormElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const username = fieldValue(form, 'username').trim();
  const password = fieldValue(form, 'password');
  const errors: FieldErrors = {};
  if (!username) errors.username = '请输入用户名';
  if (!password) errors.password = '请输入密码';
  if (Object.keys(errors).length > 0) {
    showError(Object.values(errors)[0] ?? '请检查填写内容。', errors);
    focusFirstInvalid();
    return;
  }
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  if (readState(service).phase === 'checking') {
    showError('正在检查账号状态，请稍候再试。');
    return;
  }
  const mySession = session;
  setBusy(true, byTestId<HTMLButtonElement>('account-login-submit'), '登录中…');
  try {
    await service.login({ username, password });
    if (!isCurrent(mySession)) return;
    setBusy(false);
    handleAuthSuccess();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '登录失败，请检查用户名与密码后重试。');
    focusFirstInvalid();
  }
}

async function submitRegister(form: HTMLFormElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const username = fieldValue(form, 'username').trim();
  const nickname = fieldValue(form, 'nickname').trim();
  const password = fieldValue(form, 'password');
  const confirmPassword = fieldValue(form, 'confirmPassword');
  const errors: FieldErrors = {};

  if (!username) errors.username = '请输入用户名（2–20 位字母、数字或下划线）';
  else if (!/^[A-Za-z0-9_]{2,20}$/.test(username)) errors.username = '用户名须为 2–20 位字母、数字或下划线';

  const nicknameLength = Array.from(nickname).length;
  if (nicknameLength === 0) errors.nickname = '请输入昵称（1–12 字）';
  else if (nicknameLength > 12) errors.nickname = '昵称须为 1–12 字';

  const passwordLength = Array.from(password).length;
  if (passwordLength === 0) errors.password = '请输入密码（8–128 位）';
  else if (passwordLength < 8) errors.password = '密码至少 8 位';
  else if (passwordLength > 128) errors.password = '密码不能超过 128 位';

  if (!confirmPassword) errors.confirmPassword = '请再次输入密码';
  else if (confirmPassword !== password) errors.confirmPassword = '两次输入的密码不一致';

  if (Object.keys(errors).length > 0) {
    showError(Object.values(errors)[0] ?? '请检查填写内容。', errors);
    focusFirstInvalid();
    return;
  }

  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  if (readState(service).phase === 'checking') {
    showError('正在检查账号状态，请稍候再试。');
    return;
  }
  const mySession = session;
  setBusy(true, byTestId<HTMLButtonElement>('account-register-submit'), '注册中…');
  try {
    await service.register({ username, nickname, password });
    if (!isCurrent(mySession)) return;
    setBusy(false);
    handleAuthSuccess();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '注册失败，请稍后重试。');
    focusFirstInvalid();
  }
}

async function submitNickname(form: HTMLFormElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  const user = readState(service).user;
  if (!service || !user) {
    showError('请先登录账号。');
    return;
  }
  const input = form.querySelector<HTMLInputElement>('input[name="nickname"]');
  const nickname = (input?.value ?? '').trim();
  const length = Array.from(nickname).length;
  if (length === 0 || length > 12) {
    const message = length === 0 ? '请输入昵称（1–12 字）' : '昵称须为 1–12 字';
    showError(message, { nickname: message });
    focusFirstInvalid();
    return;
  }
  if (nickname === user.nickname) {
    showStatus('昵称未修改。');
    return;
  }
  const mySession = session;
  setBusy(true, byTestId<HTMLButtonElement>('account-nickname-save'), '保存中…');
  try {
    await service.updateProfile({ nickname });
    if (!isCurrent(mySession)) return;
    setBusy(false);
    clearFeedback();
    render();
    showStatus('昵称已更新。');
    notifyAuth('profile');
    focusFirstControl();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '昵称保存失败，请稍后重试。');
    focusFirstInvalid();
  }
}

async function toggleRanking(button: HTMLButtonElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  const user = readState(service).user;
  if (!service || !user) {
    showError('请先登录账号。');
    return;
  }
  const next = !user.rankingVisible;
  const mySession = session;
  setBusy(true, button, next ? '开启中…' : '关闭中…');
  try {
    await service.updateProfile({ rankingVisible: next });
    if (!isCurrent(mySession)) return;
    setBusy(false);
    clearFeedback();
    render();
    showStatus(
      next
        ? '已开启上榜，你的成绩会出现在总榜和单关榜。'
        : '已关闭上榜，你不会出现在总榜和单关榜；可随时在此重新开启。',
    );
    notifyAuth('profile');
    const fresh = byTestId<HTMLButtonElement>('account-ranking-toggle');
    fresh?.focus();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    styleRankingButton(button, user.rankingVisible);
    showErrorFromCaught(error, '上榜设置保存失败，请稍后重试。');
  }
}

async function submitPassword(form: HTMLFormElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const currentPassword = fieldValue(form, 'currentPassword');
  const newPassword = fieldValue(form, 'newPassword');
  const confirmPassword = fieldValue(form, 'confirmPassword');
  const errors: FieldErrors = {};

  if (!currentPassword) errors.currentPassword = '请输入当前密码';
  const length = Array.from(newPassword).length;
  if (length === 0) errors.newPassword = '请输入新密码（8–128 位）';
  else if (length < 8) errors.newPassword = '新密码至少 8 位';
  else if (length > 128) errors.newPassword = '新密码不能超过 128 位';
  if (!confirmPassword) errors.confirmPassword = '请再次输入新密码';
  else if (confirmPassword !== newPassword) errors.confirmPassword = '两次输入的新密码不一致';

  if (Object.keys(errors).length > 0) {
    showError(Object.values(errors)[0] ?? '请检查填写内容。', errors);
    focusFirstInvalid();
    return;
  }

  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  const mySession = session;
  setBusy(true, byTestId<HTMLButtonElement>('account-change-password-submit'), '修改中…');
  try {
    await service.changePassword({ currentPassword, newPassword });
    if (!isCurrent(mySession)) return;
    setBusy(false);
    clearFeedback();
    render();
    showStatus('密码已修改，其他设备已退出登录。');
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '密码修改失败，请检查当前密码后重试。');
    focusFirstInvalid();
  }
}

async function retrySync(button: HTMLButtonElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  const mySession = session;
  setBusy(true, button, '同步中…');
  try {
    const ok = await service.flush();
    if (!isCurrent(mySession)) return;
    setBusy(false);
    const state = readState(service);
    updateChromeBanners(state);
    if (state.user && refs?.profileRefs) refreshProfileState(state, state.user);
    if (ok) {
      showStatus('同步已完成，云存档与榜单已更新。');
      notifyAuth('profile');
    } else {
      const detail = state.error ? `${state.error}` : '';
      showError(detail ? `同步未完成：${detail}` : '同步未完成，请检查网络后重试。');
    }
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    const state = readState(service);
    updateChromeBanners(state);
    if (state.user && refs?.profileRefs) refreshProfileState(state, state.user);
    showErrorFromCaught(error, '同步失败，请检查网络后重试。');
  }
}

async function retryService(button: HTMLButtonElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  const mySession = session;
  const phase = readState(service).phase;
  setBusy(true, button, '重试中…');
  try {
    // 游客/检查中：再次调用 initialize() 重探会话（契约外的幂等公开方法）。
    // 已登录：flush() 会尝试上传待同步进度并更新 serviceAvailable；无待同步时不会发请求。
    if (phase === 'guest' || phase === 'checking') await service.initialize();
    else await service.flush();
    if (!isCurrent(mySession)) return;
    setBusy(false);
    const state = readState(service);
    updateChromeBanners(state);
    if (state.serviceAvailable && state.phase !== 'checking') showStatus('账号服务已恢复。');
    else showError(state.error ? `账号服务仍不可用：${state.error}` : '账号服务仍不可用，请稍后重试。');
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    const state = readState(service);
    updateChromeBanners(state);
    showErrorFromCaught(error, '账号服务仍不可用，请稍后重试。');
  }
}

async function acceptGuestImport(button: HTMLButtonElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  const mySession = session;
  setBusy(true, button, '并入中…');
  try {
    const result = await service.importGuestSave();
    if (!isCurrent(mySession)) return;
    setBusy(false);
    view = 'profile';
    clearFeedback();
    render();
    if (result.imported) {
      showStatus('游客进度已并入账号；本机游客档仍保留，可在游客模式下继续使用。');
      notifyAuth('profile');
    } else {
      showStatus('没有可并入的游客进度，账号存档保持不变。');
    }
    focusFirstControl();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '并入游客进度失败，游客进度仍保留在本机，请稍后重试。');
  }
}

function declineGuestImport(): void {
  const service = accountService();
  const user = readState(service).user;
  if (user) rememberGuestImportDismissed(user.id);
  closeDialog();
}

async function importGuestFromProfile(button: HTMLButtonElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  if (!serviceHasGuestProgress(service)) {
    showStatus('本机没有可并入的游客进度。');
    return;
  }
  const mySession = session;
  setBusy(true, button, '导入中…');
  try {
    const result = await service.importGuestSave();
    if (!isCurrent(mySession)) return;
    setBusy(false);
    clearFeedback();
    render();
    if (result.imported) {
      showStatus('游客进度已并入账号；本机游客档仍保留，可在游客模式下继续使用。');
      notifyAuth('profile');
    } else {
      showStatus('没有可并入的游客进度，账号存档保持不变。');
    }
    focusFirstControl();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '导入游客进度失败，游客进度仍保留在本机，请稍后重试。');
  }
}

async function requestLogout(button: HTMLButtonElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  const mySession = session;
  setBusy(true, button, '退出中…');
  try {
    const result = await service.logout();
    if (!isCurrent(mySession)) return;
    setBusy(false);
    if (result.loggedOut) {
      notifyAuth('logout');
      closeDialog();
      return;
    }
    if (result.pending) {
      view = 'logout-confirm';
      clearFeedback();
      render();
      focusFirstControl();
      return;
    }
    showError('退出登录未完成，请稍后重试。');
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '退出登录失败，请稍后重试。');
  }
}

async function forceLogout(button: HTMLButtonElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  const mySession = session;
  setBusy(true, button, '退出中…');
  try {
    const result = await service.logout({ force: true });
    if (!isCurrent(mySession)) return;
    setBusy(false);
    if (result.loggedOut) {
      notifyAuth('logout');
      closeDialog();
      return;
    }
    showError(
      result.pending
        ? '仍有进度未同步，退出未完成；请稍后重试，或先取消并手动同步。'
        : '退出登录未完成，请稍后重试。',
    );
    focusFirstControl();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '退出登录失败，请稍后重试。');
  }
}

async function submitDelete(form: HTMLFormElement): Promise<void> {
  if (busy) return;
  clearFeedback();
  const password = fieldValue(form, 'password');
  if (!password) {
    showError('请输入当前密码以确认注销。', { password: '请输入当前密码以确认注销' });
    focusFirstInvalid();
    return;
  }
  const service = accountService();
  if (!service) {
    showError('账号服务暂不可用，请稍后重试。');
    return;
  }
  const mySession = session;
  setBusy(true, byTestId<HTMLButtonElement>('account-delete-confirm'), '注销中…');
  try {
    await service.deleteAccount(password);
    if (!isCurrent(mySession)) return;
    setBusy(false);
    notifyAuth('logout');
    closeDialog();
  } catch (error) {
    if (!isCurrent(mySession)) return;
    setBusy(false);
    showErrorFromCaught(error, '注销账号失败，请检查密码后重试。');
    focusFirstInvalid();
  }
}

// ---------------------------------------------------------------------------
// 视图切换 / 密码可见性 / 动作分发
// ---------------------------------------------------------------------------

function switchView(target: InternalView): void {
  if (!refs || !open || busy) return;
  view = target;
  clearFeedback();
  render();
  focusFirstControl();
}

function togglePassword(button: HTMLButtonElement): void {
  const targetId = button.dataset.target;
  if (!targetId) return;
  const input = refs?.dialog.querySelector<HTMLInputElement>(`#${targetId}`);
  if (!input) return;
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  button.textContent = reveal ? '隐藏' : '显示';
  button.setAttribute('aria-pressed', reveal ? 'true' : 'false');
  const label = input.labels && input.labels.length > 0 ? input.labels[0]?.textContent ?? '密码' : '密码';
  button.setAttribute('aria-label', `${reveal ? '隐藏' : '显示'}${label}`);
  try {
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  } catch {
    // 忽略焦点异常
  }
}

function handleAction(actionElement: HTMLElement): void {
  const action = actionElement.dataset.action;
  if (!action) return;
  switch (action) {
    case 'close':
      closeDialog();
      break;
    case 'switch-view': {
      const target = actionElement.dataset.view;
      const state = readState(accountService());
      if (target === 'login') {
        if (state.phase !== 'authenticated') switchView('login');
      } else if (target === 'register') {
        if (state.phase === 'guest') switchView('register');
      }
      break;
    }
    case 'view-profile': {
      const state = readState(accountService());
      if (state.user && (state.phase === 'authenticated' || state.phase === 'expired')) switchView('profile');
      break;
    }
    case 're-login':
      switchView('login');
      break;
    case 'toggle-password':
      if (actionElement instanceof HTMLButtonElement) togglePassword(actionElement);
      break;
    case 'retry-service':
      if (actionElement instanceof HTMLButtonElement) void retryService(actionElement);
      break;
    case 'ranking-toggle':
      if (actionElement instanceof HTMLButtonElement) void toggleRanking(actionElement);
      break;
    case 'retry-sync':
      if (actionElement instanceof HTMLButtonElement) void retrySync(actionElement);
      break;
    case 'import-guest':
      if (actionElement instanceof HTMLButtonElement) void importGuestFromProfile(actionElement);
      break;
    case 'logout':
      if (actionElement instanceof HTMLButtonElement) void requestLogout(actionElement);
      break;
    case 'logout-force':
      if (actionElement instanceof HTMLButtonElement) void forceLogout(actionElement);
      break;
    case 'logout-cancel':
      switchView('profile');
      break;
    case 'delete-open':
      switchView('delete-confirm');
      break;
    case 'delete-cancel':
      switchView('profile');
      break;
    case 'import-accept':
      if (actionElement instanceof HTMLButtonElement) void acceptGuestImport(actionElement);
      break;
    case 'import-decline':
      declineGuestImport();
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// 打开 / 关闭 / 刷新（导出）
// ---------------------------------------------------------------------------

function resolveRequestedView(requested: AccountDialogView | undefined, state: AccountState): InternalView {
  if (state.phase === 'authenticated' && state.user) return 'profile';
  if (requested === 'profile' && state.user && state.phase === 'expired') return 'profile';
  if (requested === 'register' && state.phase === 'guest') return 'register';
  if (requested === 'login') return 'login';
  return 'login';
}

/**
 * 打开账号弹层（首次调用懒创建原生 <dialog> 并 showModal）。
 * 已在打开状态时：仅按 initialView 切换视图（确认流程进行中不打断），不会重复触发 onOpen。
 * 异步、不阻断调用方；任何失败均以弹层内可读错误呈现。
 */
export function openAccountDialog(dialogOptions: AccountDialogOptions = {}): void {
  const ui = ensureDialog();

  if (ui.dialog.open && open) {
    if (busy || dialogOptions.initialView === undefined) return;
    // 不打断确认流程（并入游客进度 / 退出确认 / 注销确认）
    if (view === 'guest-import' || view === 'logout-confirm' || view === 'delete-confirm') return;
    const state = readState(accountService());
    let target: InternalView | null = null;
    if (dialogOptions.initialView === 'register') {
      target = state.phase === 'guest' ? 'register' : null;
    } else if (dialogOptions.initialView === 'login') {
      target = state.phase === 'authenticated' ? null : 'login';
    } else if (dialogOptions.initialView === 'profile') {
      target = state.user && (state.phase === 'authenticated' || state.phase === 'expired') ? 'profile' : null;
    }
    if (!target || target === effectiveView(state)) return;
    view = target;
    clearFeedback();
    render();
    focusFirstControl();
    return;
  }

  // 新会话
  refs = ui;
  open = true;
  session += 1;
  options = { ...dialogOptions };
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  busy = false;
  busyButton = null;
  busyOriginalLabel = '';
  rendered = null;
  refs.profileRefs = null;
  refs.body.replaceChildren();
  clearFeedback();

  const state = readState(accountService());
  view = resolveRequestedView(dialogOptions.initialView, state);
  render();

  if (!ui.dialog.isConnected) document.body.appendChild(ui.dialog);
  try {
    ui.dialog.showModal();
  } catch {
    // 极少数环境（或已被其他方式打开）下 showModal 失败：退回普通显示，保证弹层仍可使用。
    ui.dialog.setAttribute('open', '');
  }

  window.addEventListener('keydown', guardGlobalKey, true);
  window.addEventListener('keyup', guardGlobalKey, true);

  const service = accountService();
  if (service) {
    try {
      // subscribe 会立即回调一次当前 state；此时弹层已渲染完毕，不会造成重复渲染。
      unsubscribe = service.subscribe(() => handleAccountStateChange());
    } catch {
      unsubscribe = null;
    }
  }

  try {
    options?.onOpen?.();
  } catch {
    // 调用方 onOpen 异常不阻断弹层。
  }
  focusFirstControl();
}

/**
 * 强制关闭账号弹层（提交中亦可关闭，供场景切换 / 销毁时调用）。
 * 关闭后清理订阅、忙碌与错误状态，归还焦点并触发 onClose；不会清空账号或本地存档。
 */
export function closeAccountDialog(): void {
  closeDialog();
}

/** 当前账号弹层是否处于打开状态（供场景在转场前判断）。 */
export function isAccountDialogOpen(): boolean {
  return open && refs !== null && refs.dialog.open;
}

/** 强制按最新账号状态重绘弹层（不关闭、不清空用户）。提交进行中时忽略。 */
export function refreshAccountDialog(): void {
  if (!refs || !open || busy) return;
  render();
}

// ---------------------------------------------------------------------------
// 内部关闭实现
// ---------------------------------------------------------------------------

function closeDialog(): void {
  if (!refs || !open) return;
  if (refs.dialog.open) {
    try {
      refs.dialog.close();
    } catch {
      // 若原生 close 抛错，仍继续清理状态。
    }
  }
  finalizeClose();
}

function finalizeClose(): void {
  if (!open) return;
  open = false;
  session += 1;
  const closingOptions = options;
  options = null;

  if (unsubscribe) {
    try {
      unsubscribe();
    } catch {
      // 忽略取消订阅异常
    }
    unsubscribe = null;
  }
  window.removeEventListener('keydown', guardGlobalKey, true);
  window.removeEventListener('keyup', guardGlobalKey, true);

  busy = false;
  busyButton = null;
  busyOriginalLabel = '';
  rendered = null;

  if (refs) {
    refs.profileRefs = null;
    refs.dialog.removeAttribute('aria-busy');
    refs.body.removeAttribute('aria-busy');
    refs.body.replaceChildren();
    refs.body.scrollTop = 0;
    clearFeedback();
  }

  const target = returnFocus;
  returnFocus = null;
  if (target && target.isConnected) {
    try {
      target.focus({ preventScroll: true });
    } catch {
      // 忽略焦点归还异常
    }
  }
  try {
    closingOptions?.onClose?.();
  } catch {
    // 调用方 onClose 异常不影响弹层已关闭的事实。
  }
}

/*
 * DOM 稳定选择器（供 E2E / 根代理接入）：
 *   弹层：#account-dialog；关闭：[data-testid="account-close"]；
 *   页签：[data-testid="account-tab-login"] / "account-tab-register"；
 *   顶部提示：#account-service-banner（重试 [data-testid="account-service-retry"]）、
 *            #account-expired-banner；错误 #account-error[role=alert]；成功 #account-status[role=status]；
 *   登录：account-login-username / account-login-password / account-login-toggle-password /
 *        account-login-submit；表单 [data-testid="account-login-form"]；
 *   注册：account-register-username / account-register-nickname / account-register-password /
 *        account-register-confirm / account-register-toggle-password / account-register-confirm-toggle /
 *        account-register-submit；表单 [data-testid="account-register-form"]；
 *   资料：account-profile / account-avatar / account-profile-nickname / account-profile-username /
 *        account-profile-level / account-profile-title / account-profile-lit / account-profile-ranking-chip /
 *        account-sync-label / account-sync-dot / account-sync-time / account-sync-error / account-sync-note /
 *        account-retry-sync / account-nickname-input / account-nickname-save /
 *        account-ranking-toggle / account-current-password / account-new-password / account-confirm-password /
 *        account-change-password-submit / account-import-guest / account-logout / account-relogin /
 *        account-delete-open；
 *   并入确认：account-import-prompt / account-import-accept / account-import-decline；
 *   退出确认：account-logout-confirm-view / account-logout-force / account-logout-cancel；
 *   注销确认：account-delete-confirm-view / account-delete-password / account-delete-confirm /
 *            account-delete-cancel / 表单 [data-testid="account-delete-form"]。
 *   错误字段：.acct-field-error[data-error-for="<字段名>"]；输入框 aria-invalid="true"。
 */
