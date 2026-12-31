/**
 * 服务端公共路径与默认配置。
 * 账号/排行榜采用 Node 内置模块（node:http / node:crypto / node:sqlite），不引入第三方依赖。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_DIR = path.join(ROOT, 'config');
export const DIST_DIR = path.join(ROOT, 'dist');

/** SQLite 数据库默认位置（相对项目根目录，已在 .gitignore 中忽略）。 */
export const DEFAULT_DB_PATH = path.join(ROOT, 'server-data', 'xixing.sqlite');

export const DEFAULT_PORT = 8080;
export const DEFAULT_HOST = '0.0.0.0';

/** 覆盖 Cookie Secure 属性的环境变量：本机 HTTP 默认不带 Secure，置 1 后所有会话 Cookie 带 Secure。 */
export const COOKIE_SECURE_ENV = 'XIXING_COOKIE_SECURE';
/** 覆盖数据库路径的环境变量（等价于 --db）。 */
export const DB_PATH_ENV = 'XIXING_DB_PATH';
