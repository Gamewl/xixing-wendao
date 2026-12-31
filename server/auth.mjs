/**
 * 认证相关纯函数：密码哈希、用户名/昵称/密码校验、会话令牌与 Cookie 序列化。
 *  - 密码：scrypt + 每用户独立随机盐；只存字符串编码哈希 `scrypt$N$r$p$salt$hash`；
 *  - 验证：解析存储参数重算并用 timingSafeEqual 比较；用户不存在时用等价开销的 dummy 哈希；
 *  - 会话令牌：randomBytes(32) base64url，只在 Cookie 中返回，数据库只存 SHA-256；
 *  - Cookie：xixing_session；HttpOnly、SameSite=Lax、Path=/、Max-Age 30 天；默认不 Secure，
 *    环境变量 XIXING_COOKIE_SECURE=1 或选项 cookieSecure 时加 Secure。
 */
import crypto from 'node:crypto';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const USERNAME_MIN_LENGTH = 2;
export const USERNAME_MAX_LENGTH = 20;
export const NICKNAME_MAX_LENGTH = 12;
export const USERNAME_PATTERN = /^[\p{L}\p{N}_]{2,20}$/u;

export const SESSION_COOKIE_NAME = 'xixing_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;

/** scrypt 参数：N=16384、r=8、p=1、64 字节派生密钥、16 字节随机盐（每个用户独立）。 */
export const SCRYPT_PARAMS = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16 });
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export function codePointLength(value) {
  let count = 0;
  for (const _char of value) count += 1;
  return count;
}

// ---------------------------------------------------------------------------
// 用户名 / 昵称 / 密码校验
// ---------------------------------------------------------------------------

/** Unicode NFKC 规范化（不 trim；客户端提交前应自行 trim）。 */
export function normalizeUsername(raw) {
  return raw.normalize('NFKC');
}

/** 大小写不敏感唯一键（用户名先 NFKC，再 toLowerCase）。 */
export function usernameLookupKey(normalizedUsername) {
  return normalizedUsername.toLowerCase();
}

/**
 * 用户名：NFKC 后 2–20 个 Unicode 字符，仅 Unicode 字母/数字/下划线；大小写不敏感唯一。
 * @returns {{ok: true, username: string, usernameCi: string} | {ok: false, message: string}}
 */
export function validateUsername(raw) {
  if (typeof raw !== 'string') return { ok: false, message: '用户名必须是字符串' };
  const username = normalizeUsername(raw);
  const length = codePointLength(username);
  if (length < USERNAME_MIN_LENGTH || length > USERNAME_MAX_LENGTH || !USERNAME_PATTERN.test(username)) {
    return { ok: false, message: '用户名需为 2–20 个字符，仅限文字、数字与下划线' };
  }
  return { ok: true, username, usernameCi: usernameLookupKey(username) };
}

/**
 * 昵称：trim、连续空白折叠为一个空格、1–12 个 Unicode 字符；禁止控制/换行字符；不要求唯一。
 * @returns {{ok: true, nickname: string} | {ok: false, message: string}}
 */
export function validateNickname(raw) {
  if (typeof raw !== 'string') return { ok: false, message: '昵称必须是字符串' };
  // Cc（控制字符，含 \n \r \t \0 DEL 等）与 Zl/Zp（行/段分隔符）一律拒绝。
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(raw)) return { ok: false, message: '昵称不能包含控制字符或换行' };
  const nickname = raw.trim().replace(/\s+/gu, ' ');
  const length = codePointLength(nickname);
  if (length < 1) return { ok: false, message: '昵称不能为空' };
  if (length > NICKNAME_MAX_LENGTH) return { ok: false, message: '昵称不能超过 12 个字符' };
  return { ok: true, nickname };
}

/**
 * 密码：8–128 个 Unicode 码点（不 trim、不规范化）；不做其它字符限制。
 * @returns {{ok: true} | {ok: false, message: string}}
 */
export function validatePassword(raw) {
  if (typeof raw !== 'string') return { ok: false, message: '密码必须是字符串' };
  const length = codePointLength(raw);
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
    return { ok: false, message: '密码长度需为 8–128 个字符' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 密码哈希（scrypt + 随机盐 + timingSafeEqual）
// ---------------------------------------------------------------------------

/** 生成密码哈希字符串 `scrypt$N$r$p$salt$hash`（salt/hash 使用 base64url，不含 `$`）。 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(SCRYPT_PARAMS.saltBytes);
  const derived = crypto.scryptSync(password, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function parsePasswordHash(stored) {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || N < 1024 || N > 65536 || (N & (N - 1)) !== 0) return null;
  if (!Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) return null;
  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[4], 'base64url');
    expected = Buffer.from(parts[5], 'base64url');
  } catch {
    return null;
  }
  if (salt.length < 8 || expected.length < 16 || expected.length > 128) return null;
  return { N, r, p, salt, expected };
}

/** 验证密码；存储格式非法或计算失败时返回 false（不抛出）。使用 timingSafeEqual 比较。 */
export function verifyPassword(password, stored) {
  const parsed = parsePasswordHash(stored);
  if (!parsed) return false;
  try {
    const actual = crypto.scryptSync(password, parsed.salt, parsed.expected.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: SCRYPT_MAXMEM,
    });
    if (actual.length !== parsed.expected.length) return false;
    return crypto.timingSafeEqual(actual, parsed.expected);
  } catch {
    return false;
  }
}

// 用户不存在时也做一次等价开销的 scrypt 校验，避免通过响应时间枚举用户名。
const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(18).toString('base64url'));
export function verifyDummyPassword(password) {
  verifyPassword(password, DUMMY_PASSWORD_HASH);
}

/** 维护 CLI 用：生成一次性随机临时密码（20 位，去除易混淆字符，满足 8–128 长度规则）。 */
const TEMP_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export function generateTempPassword(length = 20) {
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += TEMP_PASSWORD_ALPHABET[crypto.randomInt(0, TEMP_PASSWORD_ALPHABET.length)];
  }
  return result;
}

// ---------------------------------------------------------------------------
// 会话令牌与 Cookie
// ---------------------------------------------------------------------------

/** 会话令牌：32 字节随机数 base64url（43 字符）。 */
export function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/** 数据库只保存令牌的 SHA-256（十六进制）。 */
export function hashSessionToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/** 解析 Cookie 请求头为 Map；同名 Cookie 取第一个。 */
export function parseCookies(header) {
  const cookies = new Map();
  if (typeof header !== 'string' || header.length === 0) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name || cookies.has(name)) continue;
    let value = part.slice(index + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    cookies.set(name, value);
  }
  return cookies;
}

export function getCookie(header, name) {
  return parseCookies(header).get(name) ?? null;
}

/** 会话 Cookie（HttpOnly、SameSite=Lax、Path=/、Max-Age 30 天；默认不 Secure）。 */
export function serializeSessionCookie(token, { secure = false, maxAgeSec = SESSION_MAX_AGE_SEC } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** 清除会话 Cookie（logout / 注销账号）。 */
export function serializeClearSessionCookie({ secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
