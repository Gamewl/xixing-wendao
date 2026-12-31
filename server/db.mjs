/**
 * SQLite 数据库：打开/迁移/事务与通用小工具。
 * 使用 Node 24 内置 node:sqlite（同步 API），不引入第三方包。
 *
 * PRAGMA（每次连接都设置）：
 *  - journal_mode = WAL；
 *  - foreign_keys = ON（删除账号级联清理 sessions/saves/level_records）；
 *  - busy_timeout = 5000（多进程/维护 CLI 并发时等待锁）。
 *  - user_version = 1 作为账号/云存档 schema 版本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DB_PATH } from './paths.mjs';

/** 账号/云存档数据库 schema 版本（PRAGMA user_version）。 */
export const USER_SCHEMA_VERSION = 1;

/** 把命令行的 --db 解析为绝对路径（保留 :memory: 供测试/临时使用）。 */
export function resolveDbPath(dbPath = DEFAULT_DB_PATH) {
  if (!dbPath) return DEFAULT_DB_PATH;
  if (dbPath === ':memory:') return ':memory:';
  return path.resolve(dbPath);
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_ci TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  ranking_visible INTEGER NOT NULL DEFAULT 1 CHECK (ranking_visible IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS saves (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  save_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS level_records (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nan INTEGER NOT NULL CHECK (nan BETWEEN 1 AND 81),
  difficulty TEXT NOT NULL CHECK (difficulty IN ('基础', '困难', '地狱')),
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  achieved_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, nan, difficulty)
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_level_records_board ON level_records(nan, difficulty, stars DESC, achieved_at ASC);
`;

function migrate(db) {
  const row = db.prepare('PRAGMA user_version').get();
  const version = Number(row?.user_version ?? 0);
  if (version > USER_SCHEMA_VERSION) {
    throw new Error(
      `数据库 schema 版本为 ${version}，高于当前代码支持的 ${USER_SCHEMA_VERSION}；请升级服务端，避免读写不兼容。`,
    );
  }
  if (version === USER_SCHEMA_VERSION) return;
  // 事务内完成建表与 user_version 写入；失败回滚，不留半成品。
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(SCHEMA_SQL);
    db.exec(`PRAGMA user_version = ${USER_SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 回滚失败时保留原始错误。
    }
    throw error;
  }
}

/**
 * 打开（必要时创建）数据库并完成迁移。
 * 调用方负责在退出前 db.close()。
 */
export function openDatabase(dbPath = DEFAULT_DB_PATH) {
  const resolved = resolveDbPath(dbPath);
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const db = new DatabaseSync(resolved);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    // WAL：读写并发更友好；:memory: 下 SQLite 会回退为 memory 模式，不报错。
    db.exec('PRAGMA journal_mode = WAL;');
    migrate(db);
    // 某些情况下 PRAGMA 会被重置，迁移后再确保外键开启。
    db.exec('PRAGMA foreign_keys = ON;');
    return db;
  } catch (error) {
    try {
      db.close();
    } catch {
      // 忽略关闭错误，抛出原始错误。
    }
    throw error;
  }
}

/** 在 IMMEDIATE 事务中同步执行 fn；异常回滚后继续抛出。 */
export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  let result;
  try {
    result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 忽略回滚错误，保留原始异常。
    }
    throw error;
  }
}

/** 毫秒时间戳 → ISO 字符串（API 输出统一 ISO）。 */
export function toIso(ms) {
  return new Date(ms).toISOString();
}

/** 是否为唯一约束冲突（并发注册同名、用户名大小写冲突）。 */
export function isUniqueConstraintError(error) {
  const text = `${error?.code ?? ''} ${error?.errcode ?? ''} ${error?.message ?? ''}`;
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE|SQLITE_CONSTRAINT_PRIMARYKEY/i.test(text) || error?.errcode === 2067 || error?.errcode === 1555;
}

/** 是否为数据库繁忙/锁等待超时（映射为 503）。 */
export function isBusyError(error) {
  const text = `${error?.code ?? ''} ${error?.errcode ?? ''} ${error?.message ?? ''}`;
  return /SQLITE_BUSY|database is locked|database table is locked|SQLITE_LOCKED/i.test(text) || error?.errcode === 5 || error?.errcode === 6;
}

/** 查找用户：大小写不敏感（username_ci 唯一键）。 */
export function findUserByUsernameCi(db, usernameCi) {
  return db.prepare('SELECT * FROM users WHERE username_ci = ?').get(usernameCi);
}

/** 读取某用户的存档行（可能不存在）。 */
export function readSaveRow(db, userId) {
  return db.prepare('SELECT * FROM saves WHERE user_id = ?').get(userId) ?? null;
}
