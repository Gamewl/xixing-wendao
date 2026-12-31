#!/usr/bin/env node
/**
 * 《西行问道》账号维护 CLI（本机运维用，不提供 HTTP 管理后台）。
 *
 * 直接打开与服务端相同的 SQLite 数据库（默认 server-data/xixing.sqlite，可用 --db 或 XIXING_DB_PATH），
 * 复用 server/auth.mjs 的同一套用户名规范化与 scrypt 哈希规则，保证与线上认证一致。
 *
 * 用法：
 *   node scripts/account-admin.mjs list
 *   node scripts/account-admin.mjs reset-password <username>
 *   node scripts/account-admin.mjs delete <username> --yes
 *   node scripts/account-admin.mjs --db E:\tmp\xixing.sqlite list
 *
 * 说明：
 *  - list：列出账号概况（不含密码哈希、令牌）；
 *  - reset-password：生成一次性随机临时密码并打印，更新哈希，同时注销该用户全部会话；
 *  - delete：必须带 --yes 确认；删除用户并级联清理会话、云存档、单关记录，用户名随即释放；
 *  - 命令退出码：0 成功，1 失败（参数错误/账号不存在/数据库错误）。
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { DEFAULT_DB_PATH, DB_PATH_ENV } from '../server/paths.mjs';
import { openDatabase, withTransaction, toIso, findUserByUsernameCi, isBusyError, resolveDbPath } from '../server/db.mjs';
import {
  generateTempPassword,
  hashPassword,
  normalizeUsername,
  usernameLookupKey,
  validatePassword,
} from '../server/auth.mjs';
import { getRankingSummary } from '../server/progress.mjs';

const USAGE = `《西行问道》账号维护 CLI

用法：
  node scripts/account-admin.mjs [--db <SQLite 路径>] list
  node scripts/account-admin.mjs [--db <SQLite 路径>] reset-password <username>
  node scripts/account-admin.mjs [--db <SQLite 路径>] delete <username> --yes

选项：
  --db <路径>   数据库文件（默认 server-data/xixing.sqlite，或环境变量 XIXING_DB_PATH）
  --yes         删除账号时必须提供，表示确认不可恢复
  --help        显示本帮助`;

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 */
export function parseArgs(argv, env = process.env) {
  let dbPath = env[DB_PATH_ENV] || DEFAULT_DB_PATH;
  let yes = false;
  let help = false;
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--db') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('--db 需要一个路径参数');
      dbPath = value;
      i += 1;
    } else if (arg.startsWith('--db=')) {
      dbPath = arg.slice('--db='.length);
    } else if (arg === '--yes' || arg === '-y') {
      yes = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知选项：${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (!dbPath) throw new Error('数据库路径不能为空');
  return { dbPath, yes, help, command: positional[0] ?? null, args: positional.slice(1) };
}

function printUsage() {
  console.log(USAGE);
}

function lookupUser(db, rawUsername) {
  const username = String(rawUsername ?? '').trim();
  if (!username) throw new Error('请提供用户名');
  const ci = usernameLookupKey(normalizeUsername(username));
  return findUserByUsernameCi(db, ci) ?? null;
}

function runList(db, resolvedDbPath) {
  const rows = db
    .prepare(
      `SELECT u.id AS id, u.username AS username, u.nickname AS nickname, u.ranking_visible AS ranking_visible,
              u.created_at AS created_at, u.updated_at AS updated_at,
              s.save_json AS save_json, s.revision AS revision, s.updated_at AS save_updated_at
         FROM users u
         LEFT JOIN saves s ON s.user_id = u.id
        ORDER BY u.created_at ASC, u.username ASC`,
    )
    .all();
  console.log(`数据库：${resolvedDbPath}`);
  console.log(`账号总数：${rows.length}`);
  if (rows.length === 0) {
    console.log('暂无账号。');
    return;
  }
  rows.forEach((row, index) => {
    let summary = null;
    if (typeof row.save_json === 'string') {
      try {
        summary = getRankingSummary(JSON.parse(row.save_json));
      } catch {
        summary = null;
      }
    }
    console.log('');
    console.log(`[${index + 1}] ${row.username}（昵称：${row.nickname}）`);
    console.log(`    id：${row.id}`);
    console.log(
      `    排行可见：${row.ranking_visible === 1 ? '是' : '否'} · 等级：Lv.${summary?.playerLevel ?? 1} · 荣誉：${summary?.honor ?? 0} · 称号：${summary?.title ?? '-'}`,
    );
    console.log(
      `    有效通关组合：${summary?.clearedCombos ?? 0} · 总星数：${summary?.totalStars ?? 0} · 点亮：${summary?.litLevels ?? 0}`,
    );
    console.log(
      `    存档 revision：${row.revision ?? 0} · 创建：${toIso(row.created_at)} · 更新：${toIso(row.save_updated_at ?? row.updated_at)}`,
    );
  });
}

function runResetPassword(db, rawUsername) {
  const user = lookupUser(db, rawUsername);
  if (!user) throw new Error(`账号不存在：${rawUsername}`);
  const tempPassword = generateTempPassword();
  // 临时密码必然满足 8–128 码点规则；此处兜底断言，避免未来改动破坏 CLI 与线上规则一致性。
  const check = validatePassword(tempPassword);
  if (!check.ok) throw new Error(`内部错误：生成的临时密码不符合密码规则（${check.message}）`);
  const passwordHash = hashPassword(tempPassword);
  const nowMs = Date.now();
  withTransaction(db, () => {
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, nowMs, user.id);
    // 注销该用户全部会话（含所有设备）。
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  });
  console.log(`已重置账号「${user.username}」的密码，并注销其全部会话。`);
  console.log(`一次性临时密码：${tempPassword}`);
  console.log('请立即登录并在账号资料中修改密码；此密码只显示这一次，服务端不保存明文。');
}

function runDelete(db, rawUsername) {
  const user = lookupUser(db, rawUsername);
  if (!user) throw new Error(`账号不存在：${rawUsername}`);
  withTransaction(db, () => {
    // 显式清理 + 删除用户；外键 ON DELETE CASCADE 同时生效，双保险。
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM level_records WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM saves WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  });
  console.log(`已删除账号「${user.username}」（${user.id}）及其全部会话、云存档与单关记录。`);
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[account-admin] ${error.message}`);
    printUsage();
    process.exitCode = 1;
    return;
  }
  if (parsed.help) {
    printUsage();
    return;
  }
  const { command, args, yes } = parsed;
  if (!command) {
    console.error('[account-admin] 缺少子命令。');
    printUsage();
    process.exitCode = 1;
    return;
  }
  if (command === 'list') {
    if (args.length > 0) {
      console.error('[account-admin] list 不接受额外参数。');
      process.exitCode = 1;
      return;
    }
  } else if (command === 'reset-password') {
    if (args.length !== 1) {
      console.error('[account-admin] 用法：reset-password <username>');
      process.exitCode = 1;
      return;
    }
  } else if (command === 'delete') {
    if (args.length !== 1) {
      console.error('[account-admin] 用法：delete <username> --yes');
      process.exitCode = 1;
      return;
    }
    if (!yes) {
      console.error('[account-admin] 删除账号需要 --yes 确认；未做任何修改。');
      process.exitCode = 1;
      return;
    }
  } else {
    console.error(`[account-admin] 未知子命令：${command}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  let db;
  try {
    const resolved = resolveDbPath(parsed.dbPath);
    db = openDatabase(resolved);
    if (command === 'list') runList(db, resolved);
    else if (command === 'reset-password') runResetPassword(db, args[0]);
    else runDelete(db, args[0]);
  } catch (error) {
    if (isBusyError(error)) {
      console.error('[account-admin] 数据库正忙（服务端可能正在写入），请稍后重试。');
    } else {
      console.error(`[account-admin] ${error?.message ?? error}`);
    }
    process.exitCode = 1;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // 忽略关闭错误。
      }
    }
  }
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) main();
