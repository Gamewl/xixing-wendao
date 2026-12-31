/**
 * 局域网地址与启动日志时间格式化（真机测试服务与正式入口共用）。
 */
import os from 'node:os';

function privateAddressScore(address) {
  if (address.startsWith('192.168.')) return 0;
  if (address.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
  if (address.startsWith('169.254.')) return 4;
  return 3;
}

/** 按「192.168 → 10 → 172.16-31 → 其它 → 169.254」排序的局域网 IPv4 列表。 */
export function getLanAddresses() {
  const found = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      const family = typeof entry.family === 'string' ? entry.family : String(entry.family);
      if (family !== 'IPv4' && family !== '4') continue;
      if (entry.internal) continue;
      if (entry.address.startsWith('127.')) continue;
      found.push({ name, address: entry.address, score: privateAddressScore(entry.address) });
    }
  }
  found.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  return found;
}

/** 日志时间（本机时区，24 小时制）。 */
export function formatTime(date = new Date()) {
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

/** 依据端口与局域网地址生成对外 URL（真机服务 /health 与启动日志共用）。 */
export function buildLanUrls(port, lanEntries) {
  const primaryAddress = lanEntries[0]?.address ?? '127.0.0.1';
  return {
    primaryAddress,
    gameUrl: `http://${primaryAddress}:${port}/`,
    portalUrl: `http://${primaryAddress}:${port}/test`,
    localGameUrl: `http://127.0.0.1:${port}/`,
    localPortalUrl: `http://127.0.0.1:${port}/test`,
    lanUrls: lanEntries.map((entry) => ({
      name: entry.name,
      address: entry.address,
      gameUrl: `http://${entry.address}:${port}/`,
      portalUrl: `http://${entry.address}:${port}/test`,
    })),
  };
}
