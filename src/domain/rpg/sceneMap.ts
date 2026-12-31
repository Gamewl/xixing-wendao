/**
 * 战斗背景映射（V2.0）：
 * 1) 优先使用每关专属横屏背景：asset_map 的 `level:<难号>`（来自 角色创建/场景/关卡背景 81 张 1280×720）；
 * 2) 缺失/加载失败时回退到 8 张地点场景图 `battle:1..8`（长安郊野/流沙河/通天河/金兜山/火焰山/狮驼岭/天竺国城/灵山）；
 * 3) 再失败回退程序化横屏底（TEX.rpgBattleBg）。
 */

export function levelSceneKey(nan: number): string {
  const clamped = Math.min(81, Math.max(1, Math.round(nan)));
  return `level:${clamped}`;
}

/** 背景回退链：每关专属 → 地点场景 → 程序化。 */
export function battleBackgroundKeysForNan(nan: number): string[] {
  return [levelSceneKey(nan), `battle:${battleSceneIndexForNan(nan)}`];
}

export function battleSceneIndexForNan(nan: number): number {
  if (nan >= 1 && nan <= 11) return 1; // 长安郊野：出长安→两界山→观音院→黑熊精
  if (nan >= 12 && nan <= 19) return 2; // 流沙河：收八戒→黄风岭→流沙河→四圣试禅心→五庄观
  if (nan >= 20 && nan <= 35) return 4; // 金兜山：白骨岭→宝象国→平顶山→乌鸡国→号山→车迟国
  if (nan >= 36 && nan <= 38) return 3; // 通天河：灵感大王三难
  if (nan >= 39 && nan <= 41) return 4; // 金兜山：青牛精三难
  if (nan >= 42 && nan <= 59) return 5; // 火焰山：子母河→女儿国→六耳→火焰山→祭赛国→小雷音→朱紫国→盘丝洞→黄花观
  if (nan >= 60 && nan <= 62) return 6; // 狮驼岭三魔
  if (nan >= 63 && nan <= 77) return 7; // 天竺国城：比丘国→无底洞→灭法国→玉华州→玄英洞→天竺招婚→铜台府
  if (nan >= 78 && nan <= 79) return 8; // 灵山：凌云渡→取得真经
  if (nan === 80) return 3; // 通天河湿经
  return 8; // 81 圆满归真 → 灵山
}
