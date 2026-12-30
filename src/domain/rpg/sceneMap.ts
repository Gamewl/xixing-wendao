/**
 * 战斗背景映射（V2.0）：每关按原著地点选取场景图（角色创建/场景 → assets/scenes，8 张）：
 * 1 长安郊野 / 2 流沙河 / 3 通天河 / 4 金兜山 / 5 火焰山 / 6 狮驼岭 / 7 天竺国城 / 8 灵山。
 * 与 config/asset_map.json 的 battle:1..8 对应。未命中返回 1（长安郊野）。
 */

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
