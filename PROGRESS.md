# 项目进度文档 · 《西行问道》

> **文档定位**：本文件是《西行问道》**唯一的项目进度台账**。
> **维护约定（定稿记录规则）**：凡是**已定稿落地**的修改（代码、配置、素材、文档的最终改动），都必须按以下 SOP 记录，**未定稿的尝试不写入**：
> 1. 改完并跑完四门禁：`npm run typecheck` / `npm test` / `npm run build` / `npx playwright test`（素材类改动再加 `npm run sync:art` 校验）；
> 2. 更新本文件 **§1 当前进度快照**（门禁数字、素材数字、待办状态）；
> 3. 在 **§6 定稿变更记录** 追加一行（编号 `D-YYYYMMDD-NN`，含定稿内容 / 涉及文件 / 验证 / 状态 / commit）；
> 4. 涉及素材或内容缺口时同步 `docs/16_角色立绘需求清单.md`；涉及真机项时同步 `docs/15_横屏回合制真机测试指南.md`；
> 5. `git add -A && git commit`，重大节点移动/新增 tag（当前关键版本：`v2.4.0`；历史存档 `v2.3.0`、`v2.2.0`、`v2.1.0`、`v2.0.0` 保留不动）。
>
> 状态图例：✅ 已完成·已验收（用户/真机确认）｜ 🟡 已完成·自动化全绿·待用户验收 ｜ ⚠️ 已启用/使用中但待内容审核 ｜ ⏳ 待办/未测 ｜ ❓ 待用户定夺。
>
> 文档版本：v11（V2.4.0 定稿 · 西游法宝录 / 固定题卷）｜ 最近更新：2027-01-01

---

## 1. 当前进度快照（截至 2027-01-01 / V2.4.0）

| 项 | 当前值 |
| --- | --- |
| 版本号 | **V2.4.0**（`package.json`、`package-lock.json`、`config/project.config.json` 均为 `2.4.0`；主菜单显示 v2.4.0；`saveSchemaVersion: 4`）；V2.3.0 / V2.2.0 / V2.1.0 / V2.0 标签与记录保留 |
| 形态 | 1280×720 横屏回合制 RPG（竖屏提示旋转）；v0.2.0 竖屏问答版已归档 `legacy/v0.2.0-qa/` |
| 版本存档 | 当前 **V2.4.0 交付**（分支 `feat/issue-3-treasure-codex`，issue #3「西游法宝录」；提交 / tag 以 lead 最终 git 为准，尚未在本文档写死 commit）；历史 **V2.3.0 定稿**（PR #2 合并 `86a88f8` → 特效图接入 `a0392a7` → 表现层收口 `5376a6f` → 敌方阵容去重 `D-20270101-06`）与 `v2.2.0` / `v2.1.0` / `v2.0.0` 标签保留 |
| 存档口径 | 存档 **v4**：key `xixing_wendao_save_v1`、`schemaVersion: 4`；新增 `treasures { owned, loadout[3] }`；新档空宝物、**不预送**；v1/v2/v3 → v4 迁移保留进度 + 旧 9 件 + 默认前 3 件；读档不写档、首次写档才落 v4、失败零写入；v4 宽读（缺/坏 treasures → 空宝物；loadout 原位保槽）；云合并 owned 并集 / loadout 较新有效 / 旧客户端 v3 PUT 不清空云端 / 不降级写 v3 |
| 自动化门禁 | **以 docs/25 §3 为准**：`npm run typecheck` **0 错误** ｜ `npm test`（Vitest）**41 文件 / 673 项全部通过**（单测 32 文件 513 项 + API 9 文件 160 项；基线 36/483；V2.4 新增 `treasureDrop` / `treasureMeta` / `treasureCodex` / `questionPanel` / `treasureEffectIntegration` 等，增补 `configValidation` / `systems` / `combat` / `progress` / `saveStore` / `accountService` / `animator` / `combatPresentation` / `audioManifest` / `assetMap` 等）｜ `npm run build` **成功**（prebuild 题库 + `validate:treasure-art` 18/18；`vite build` 83 modules / 2.76s；仅既有 chunk 体积提示）｜ `npx playwright test` **55 条 / 9 文件**（原 34 + 新 21：`treasure.spec` 13 + `question-panel.spec` 7 + `no-assets` t6c 1；**55/55 通过（11.1 分钟 / 667.9s，最终冻结树；QA 最终冻结树实测，lead 独立全量复跑记录为准）**）｜ 矩阵 `--check` 通过（50 / 18 / 37 / 13 / 108 / 170+9，601 行，SHA `84f62d32…`）｜ `generate:combat-sfx` 108/108 幂等 ｜ `validate:treasure-art` 18/18（validator 0 错误 / exit 0）｜ `sync:fx --check` 通过 ｜ `build-action-frame-list --check` 通过 ｜ `sync:art` 通过（`asset_map` 前后一致、`treasureAnimations` 18 条保留） |
| 真机测试服务 | `npm run test:device` / `serve:device` → 8080（`/test` 测试台：**8 个横屏预设**（2 个 v4 + 6 个 v3 旧档迁移）+ **22 项清单**；`serve-device.mjs` `PORTAL_PRESET_COUNT=8` / `PORTAL_CHECKLIST_COUNT=22`）；同一 `createApp` 同时提供账号/排行 API 与静态 dist；本机 `http://127.0.0.1:8080/`；局域网 `http://<电脑IP>:8080/`；`/health` 应报 `version 2.4.0`、`saveSchemaVersion 4`、`portalPresetCount 8`、`portalChecklistCount 22` |
| 宝物系统（V2.4 / issue #3） | `config/treasures.json` v2 共 **18 条 = 17 可掉 + 1 legacy 照妖镜**；五档 common 3 / fine 3 / rare 3 可掉 + 照妖镜 / epic 4 / legendary 4；属性预算 0.02/0.04/0.06/0.10/0.14、单件 ≤0.08、三槽每项封顶 0.20；掉落纯函数 `rollTreasureDrop`（首通保底、单场 1 件、非首通 20%/35%/50%、权重表、已拥有不重复、无候选不补发、极品仅地狱、莲花洞 4 件只锚 24/25）；照妖镜转 legacy（仅李靖持用，非六耳持有）、45/46 随心铁杆兵补位、人种袋/金铙（53/54）、紫金铃（56/57）；**旧版照妖镜主动效果 = `debuff attackDown all-enemies 0.35×2`（敌方全体攻击 −35%，2 回合；原 `reveal` 识破未接线，V2.4 定稿改为可生效减攻）**；3 槽队伍级携带、获得仅填第一个空槽、满槽不替换；开战全队属性在装备/被动之后应用；战斗「宝物」只列本场携带（答对生效 / 答错消耗次数 / 每场重置 / 未携带与伪造拒绝）；胜利掉落 + 结算「获得新宝物」卡；考据见 docs/22、设计见 docs/24 |
| 西游法宝录 / 固定题卷（V2.4） | 图鉴顶层页签「八十一难图鉴 / 西游法宝录」（原 6×2 关卡图鉴保持）；宝物页 4×2=8 卡/页、筛选（全部/已拥有/未获得 + 稀有度）、3 槽宝物栏、详情（256 动态立绘 / 来源原文 / 外观 / 原始功用 / 机制 / 掉落难度 / 携带）、18 件 128×128×10 帧 9fps 真循环序列帧（减弱动效首帧、离屏销毁）、未获得可看详情、旧版照妖镜不计入 17 分母；修行「宝物」卡真实携带 + 跳转；固定题卷（`combatQuestionLayout.ts` + `questionPanel.ts`，默认 x 340..940 / y 130..680，2×2→4 行列表→可滚动、不截断、作答即锁、答对/答错/跳过 180–240ms 盖章、打开隐藏行动菜单/字幕并收拢单位、Esc/键盘语义保持、旧头顶文案清除）；题库/判定/计分/评级/存档规则不变 |
| 用户系统 | **服务器账号 + 云存档 + 可选游客**：注册/登录/退出/改昵称/上榜开关/改密/注销；`GET /api/auth/session` 恢复会话；游客档与原 key 保留，登录后可选择并入；账号缓存独立；合并只增不减；离线仍可游客游玩；账号弹层（原生 dialog）+ 主菜单入口（印章头像/昵称/同步状态点） |
| 排名系统 | **西行榜**：总榜（荣誉→总星→通关难度，三项相同并列）+ 单关榜（星数→服务器达成时间）；每页 10 条、9×9 选关盘、难度三段、自己名次；仅同步到服务器的上榜账号；游客可看榜不可上榜；关闭上榜即从两榜消失 |
| 服务端 | Node ≥ 24，内置 `node:http` / `node:crypto` / `node:sqlite`，无新增 npm 依赖；默认数据 `server-data/xixing.sqlite`（已 gitignore）；`npm run serve`（正式，无 /test）/ `serve:device`（含测试台）；`npm run account:admin` 维护 CLI |
| 角色立绘 | **131 张**透明底抠图立绘（120 个角色目录；`assets/chars/`；`asset_map.characters` 131 键，38 条别名）——**角色全齐，零缺口**（豆包 12-31 22:41 补齐最后 1 个「十八公」） |
| 关卡背景 | **81 张**每关专属横屏背景（1280×720，`assets/scenes/level/level_01..81.png`，`asset_map` 的 `level:1..81`）+ 8 张地点场景回退（`battle:1..8`）+ 程序化底 |
| 题库 | 精编源 `data/questions_curated.json` 2916 题（81 关 × 36；题池 基础 9 / 困难 12 / 地狱 15）；运行库 `data/questions_expanded.json` 由 `npm run generate:questions` 确定性发布；旧 1458 题只读保留；哈希见 docs/14 §九 |
| 音频 | 9 首 BGM + 38 帧音效精灵 + 16 条 Boss 专属音效 + **战斗音效 `combatSfx` 108 条**（V2.2 99 条 + V2.4 新增 9 条宝物签名音 `sig-<id>`；`assets/audio/combat/*.wav`，程序化确定性合成、无外部采样；108/108 SHA-256 唯一、无削波、全体摘要 `6786a16a…5c9caca`）；三轨开关 UI 在主菜单「音」；VO 无素材；既有 AI 音频**授权「待复核」**，战斗音效 `combatLicense` 标注程序化原创 |
| 打斗表现（V2.2/V2.3 定稿 + V2.4 扩展） | **V2.4 口径：四体系 50 条**（技能 9 + 装备 13 + **宝物 18** + 神通 10；active **37** / passive **13**）+ 11 敌方技能 + 12 Boss 入场 + 29 反应 + 8 主题；**`combatSfx` 108 条**（我方签名 37）；**外部特效图 170 张 + 程序化 71**（62 sigil + 9 条新宝物专属 FX）；矩阵 601 行 `--check` 通过；`docs/18` 设计 + 矩阵。V2.4 新 9 条宝物（七星剑/黑缨枪/火尖枪/九瓣赤铜锤/蟠龙拐杖/混铁棍/阴阳二气瓶/捣药杵/随心铁杆兵）各有 windup→burst→recover、唯一 `burst.fx`（程序化 shape，不设 asset）、唯一 sigil、`burst.sfx=sig-<id>`；旧 9 件宝物沿用外部 PNG 与既有映射。**V2.3 定稿**（历史，保留）：13 条被动 trigger 运行时、A2 命中帧投影、带盾 `partial-block`+护盾副层、残影、低端 `durationScale`、环境暂停恢复、Boss 入场等待、音效预热+预加载、`combatFx` 44 单测。⚠️ 仍保留：独立动作帧未交付（docs/21）、规则数值缺口、敌方 `all-enemies/hits` 仅表现预留、A2 非 A1b 同帧、真机未测；详见 docs/19 §5/§8、docs/24、docs/25 |
| 外部特效图（V2.3.0 后续；V2.4 扩展） | **交付并接入 170/170**：豆包批次 `角色创建/特效/fx/`（P0 51 / P1 27 / P2 60 / P3 32；165 纯图形 + 5 张无字底图）→ `assets/fx/`；170 个非 sigil preset 设置 `asset`，`asset_map.fx` 170 项。**V2.4**：新增 9 条宝物专属 FX 为程序化 shape（不设 asset）、新增 9 个 sigil → 程序化 71（62 sigil + 9 FX），外部图仍 170；`sync-fx-art.mjs --check` 适配「有 asset 才校验源图」。`spawnAssetFx` 支持符环叠字与敌方/Boss 水平镜像；按演出按需加载、缺图回退程序化。详见 §6 D-20270101-04 与 docs/20 §8 |
| 四体系 | 技能 9 / 装备·道具 13 / **宝物 18**（17 可掉 + 旧版照妖镜）/ 神通 10 = **50 条**（全部 `approved` 生效；宝物逐条原文、底本、裁定已补全，见 docs/22） |
| 敌方 | 81 关配置 + 12 个 Boss 专属机制（`config/enemies.json`，全部 `approved`） |
| 队伍 | 唐僧（全程，第 1 难起）/ 孙悟空（第 8 难收服 → 第 9 难起在队）/ 白龙马（第 9 难收服 → 第 10 难起在队）/ 猪八戒（第 12 难收服 → 第 13 难起在队）/ 沙僧（第 16 难收服 → 第 17 难起在队）；等级 1–50 |
| 测试台/文档 | `scripts/device-portal.html` V2.4（8 预设 / 22 项 / 存档 v4 摘要与迁移预览）；`docs/14` 实现说明（含 §十二 V2.4）、`docs/15` 真机指南（22 项 + 存档 v4 速览 + 全链路记录表）、`docs/16` 素材同步与缺失清单、`docs/17` 用户与排名系统说明、`docs/18` 打斗表现体系设计 + 矩阵（V2.4 扩为 50/18/108/170+71）、`docs/19` issue #1 验收报告、`docs/20` 打斗特效图需求清单、`docs/21` 动作帧需求清单、**`docs/22` 宝物考据台账**、**`docs/23` 宝物美术任务书**、**`docs/24` 宝物系统与题卷设计说明**、**`docs/25` V2.4 宝物与题卷验收报告**、`docs/11` 重设计方案、`docs/12` 题库说明、`README.md` |

**一句话结论**：**V2.4.0「西游法宝录」（issue #3）交付完成**——18 件宝物（17 可掉 + 旧版照妖镜）/五档/3 槽携带/首通保底掉落/战斗属性与使用/结算「获得新宝物」卡；图鉴顶层页签「西游法宝录」（4×2 动态序列帧 / 筛选 / 详情 / 3 槽宝物栏）；固定题卷（不跟随角色、不截断、作答即锁、答对/答错/盖章）；存档 v4（新档空宝物；v1/v2/v3 迁移旧 9 件 + 默认前 3 件；云合并 owned 并集 / loadout 较新 / 旧客户端保护 / 不降级）；表现与音效扩为四体系 50 条（宝物 18）/ `combatSfx` 108 / 外部图 170 + 程序化 71；18 件序列帧素材 + `validate:treasure-art`（18/18）接入 prebuild；测试台 8 预设 / 22 项；docs/22–25 落盘。**门禁（见 [docs/25](docs/25_V2.4宝物与题卷验收报告.md) §3）：typecheck 0、Vitest 41 文件 / 673 项、build 成功、E2E **55/55 通过（11.1 分钟 / 667.9s，最终冻结树，9 文件）**、矩阵/音效/素材/sync 通过；截图 33 张；验收中 B1（长题干/长选项渲染行距溢出）等真实问题已修复并复验。** 仍不计为已实现/未测：真机触控全链路（掉落→详情→携带→战斗使用→重开读档→账号同步）、18 件序列帧真机观感/帧率/内存、108 条战斗音效（含 9 条宝物签名音）人工听感、固定题卷真机触控/长文滚动/印章观感、真实低端机降级与长时稳定、移动端浏览器兼容、弱网/多端并发云合并、外部美术/音效主观审美与版权签核、无障碍专项；独立角色动作帧仍未交付（docs/21）；规则数值缺口与敌方群攻/多段规则仍未做；详见 §4、docs/25 §8 与 docs/15 §7。

---

## 2. 功能进度总表

### 2.1 已完成·自动化全绿·待用户验收（V2.0–V2.3 本轮交付）

| 模块 | 内容 | 验证 |
| --- | --- | --- |
| **宝物系统与存档 v4（V2.4 · issue #3）** | `config/treasures.json` v2 **18 件 = 17 可掉 + 1 legacy 照妖镜**；五档 common/fine/rare/epic/legendary，属性预算 0.02/0.04/0.06/0.10/0.14、单件 ≤0.08、三槽每项合计封顶 0.20；首通保底、单场 ≤1 件、非首通 20%/35%/50%、稀有度权重、已拥有不重复、无候选不补发、极品仅地狱、莲花洞 4 件只锚 24/25；照妖镜（仅李靖持用，非六耳持有）转 legacy、**主动效果改为 `debuff attackDown all-enemies 0.35×2`（敌方全体攻击 −35%，2 回合）**，45/46 随心铁杆兵补位，人种袋/金铙（53/54）、紫金铃（56/57）；纯函数 `rollTreasureDrop`（RNG 可注入）；3 槽队伍级携带、获得仅填第一个空槽、满槽不替换；开战属性在装备/被动之后应用（仅本场）；「宝物」只列本场携带（答对生效/答错消耗次数/每场重置/未携带与伪造领域层拒绝）；胜利掉落 + 结算「获得新宝物」卡；**存档 v4** 新档空宝物、v1/v2/v3 迁移旧 9 件 + 默认前 3 件、读档不写档、失败零写入、v4 宽读（loadout 原位保槽）；云合并 owned 并集 / loadout 较新有效 / 旧客户端 v3 PUT 不清空云端 / 不降级写 v3；排行/成就/解锁/称号不受宝物影响 | 单测 `treasureDrop` / `treasureMeta` / `treasureCodex` / `configValidation` / `systems` / `combat` / `progress` / `saveStore` / `accountService`；API `progress` / `saves` / `entries` / `httpSecurity`；E2E `treasure.spec.ts` t1–t7（t7 为 v3→v4 迁移）；`npm run validate:treasure-art` 18/18；最终以 docs/25 为准 |
| **西游法宝录与固定题卷（V2.4）** | 图鉴顶层页签「八十一难图鉴 / 西游法宝录」（原 6×2 关卡图鉴保持）；宝物页 4×2=8 卡/页、筛选（全部/已拥有/未获得 × 稀有度）、3 槽宝物栏、详情（约 256 动态立绘 / 来源原文 / 外观 / 原始功用 / 机制 / 掉落难度与白名单 / 携带按钮）、18 件 128×128×10 帧 9fps 真循环序列帧（减弱动效首帧、离屏销毁）、未获得可看完整详情、旧版照妖镜标「旧版珍藏」不计入 17 分母；修行「宝物」卡真实携带状态 + 「前往西游法宝录」跳转；**固定题卷**：`combatQuestionLayout.ts` + `questionPanel.ts` + `CombatScene`，行动/防守/技能/神通/宝物共用（默认 x 340..940 / y 130..680），2×2→4 行列表→可滚动、不省略截断、作答即锁、答对/答错/跳过 180–240ms 盖章、打开隐藏行动菜单/暂停字幕/收拢单位、关闭恢复、Esc 与 A–D/1–4 语义保持、旧头顶文案清除；题库/选项顺序/判定/连击/计分/评级/存档规则不变 | 单测 `questionPanel`（布局/长文/滚动/收拢/安全区/锁定反馈）；E2E `treasure.spec.ts` t1/t2/t6a/t6b 与题卷 E2E（`question-panel.spec.ts` 或最终归并 spec，以 docs/25 为准）；`frame` l2 安全区；`codex` / `systems` 回归 |
| **打斗表现体系（V2.2 · issue #1；V2.3.0 定稿；V2.4 扩展）** | 我方 5 人独立动作 + 连对 1–4 段位；敌方 11 种族模板；**V2.4：四体系 50 条**（技能 9 + 装备 13 + **宝物 18** + 神通 10；active **37** 独立签名/专属特效 + passive 13 运行时 trigger）、11 敌方技能、12 Boss 入场；29 种受击/状态反应（28 有动作，`miss` 例外）；8 场景主题环境层；A2 命中帧投影/镜头/安全区；快速战斗/减弱动效/低端机/无素材回退；**108 条原创战斗音效**（99 + 9 宝物签名音；预热+预加载无迟到）；**170 张外部特效图 + 程序化 71**（62 sigil + 9 条新宝物专属 FX）；残影/低端时长/环境暂停/Boss 入场等待/`combatFx` 单测；**81 关敌方阵容去重**；《打斗表现矩阵》601 行。**仍保留**：独立动作帧未交付（docs/21）、规则数值缺口、敌方群攻/多段仅表现配置预留、真机未测 | V2.4：`animator` / `combatPresentation`（50/18/37）/ `audioManifest`（108）/ `assetMap`（170+9）/ `configValidation`；矩阵 `--check`（50/18/37/13/108/170+9）、`generate:combat-sfx` 108/108、`sync-fx-art --check`；E2E p1–p8/k/l + f1–f5 回归 + 新宝物/无素材用例；**最终门禁以 docs/25 为准**；历史 V2.3：animator 20、animatorFinalization 9、passiveTriggers 10、combatPresentation 7、audioSfxPreload 17、combatFx 44、enemies 15（36 文件 / 483 项、34 E2E） |
| 横屏全场景 | 主菜单 / 西行舆图长卷（81 节点八程、四态、简报、三档难度、终章卡）/ 问心破劫战斗（V2.4 固定题卷）/ 修行（四体系目录+荣誉+宝物卡）/ 图鉴（**顶层页签：八十一难 6×2 分页+详情 / 西游法宝录 4×2 动态序列帧+详情**）；竖屏旋转提示 `#rotate-hint` | E2E a/b/c/h + `treasure.spec.ts`；mapLayout / questionPanel 单测 |
| 回合制战斗核心 | 1 题判定；连对 1.0/1.25/1.5/2.0；答错落空反击；防守判定减伤 60%；连对≥3 完美格挡；胜利=敌全灭、失败=唐僧倒地零写入可重试；评价 1–5★ 只影响奖励；快速战斗；结算「返回世界地图 / 再战一次 / 开始下一关挑战→」（失败无下一关） | combat.test 15 条；E2E d/e/f/i/k |
| 节奏比例制 | 每答对伤害 = 敌方最大气血 × 1/(3×初始队伍人数×roundsFactor) × 连对 × 攻击增益（普通关全对 3 回合击杀；Boss roundsFactor 1.5≈4.5 回合）；敌方每击 = 目标最大气血 × 12% × 难度；答错反击 = 自身最大气血 × 8% × 难度 | combat.test 用例；E2E d/f/i |
| 题池去重 | 按（难+难度+行动标签）分组；答对同关不再出现、答错放回可重复；标签池尽→整池未答题；全对才重置重洗；避免连续同题 | combat.test、actionTags.test；E2E d/g |
| 四体系执行 | 技能耗气（错题 20% 折耗）；**宝物 18 件每场限次**（只列携带 3 槽；答对生效、答错消耗次数不生效；未携带/未拥有领域层拒绝；`extraEffects` 复用的灼烧/护法/伤害等）；道具/每场限次（错也耗）；神通答错被打断按普攻；被动聚合；免死；识破计数；装备/道具；敌方技能（伤害/元素/灼烧/控制/封禁） | systems.test、combat.test、enemies.test；E2E g（袈裟护体全队护盾）+ `treasure.spec.ts` t3（携带属性/菜单只列携带/答对答错与次数） |
| 队伍时间线 | 收服关不含被收服者：第 1–8 难仅唐僧（第 8 难两界山 solo 对孙悟空）；第 9 难 唐僧+悟空（对白龙马）；第 10–12 难 +白龙马（第 12 难对猪八戒）；第 13–16 难 +猪八戒（第 16 难对沙僧）；第 17 难起 5 人 | combat.test 入队用例；E2E c/g/i |
| 81 难敌方/Boss | `enemies.json` 81 关全量（主敌 foe / **不重复阵容 foes** / 数量=阵容长度 / 属性/元素/弱点/机制/出处）；12 Boss 机制；Boss 关「妖王临世」BGM + 专属登场/咆哮音效；修复 1 心魔、3 刘洪、7 老虎、61 白象精、62 大鹏金翅雕；**2027-01-01 全量盘查去重**：65 关原 `count>1` 复制同名敌人全部改为本关不同角色或单敌（17 黎山老母+观音菩萨、18 镇元大仙+清风+明月、33 虎力/鹿力/羊力、60 青狮/白象/大鹏等；无足够其他角色者如 20 白骨精/30 红孩儿/42 如意真仙改单敌）；35 难主敌改车迟国王、66 难改金鼻白毛老鼠精（消除与队伍唐僧重名）；主敌技能只挂 `foes[0]` | enemies.test 15 条（含 81 关全量阵容/立绘/队伍重名审计与校验拦截）；E2E i、f5（17/18/20/33/60/66 阵容断言）；矩阵重生成；截图第 1/18/30 难 |
| 题库与 actionTag | 精编 2916 题；原生 actionTag 优先、未标注时关键词→稳定哈希确定性推导（候选口径）；题池 9/12/15 | questionBank/actionTags 测试 |
| 动画与表现 | **V2.2 起**：统一时间轴/状态机按 beat 驱动；5 人独立动作 + 连对 1–4 段位 + 敌方 11 种族模板 + Boss 专属入场；**V2.4：50 条四体系（宝物 18）**/13 被动 trigger 运行时 + 11 敌方技能 + 12 Boss 逐条映射；29 种受击/状态反应（28 有动作）；8 场景主题环境层；A2 命中帧投影/镜头/安全区；快速战斗/减弱动效/低端机/无素材回退；保留无卡框立绘、影子/名牌/血条、背景 Ken Burns/雾带/金尘。**V2.3 定稿**：防御特效锚点/跳过区分/自动让位/待机叠播/重复 popup；170 张外部特效图按需加载 + 敌方/Boss 镜像 + 符环叠字；被动 trigger 提示、残影/低端 `durationScale`/环境暂停恢复/Boss 入场等待/音效预加载/`combatFx` 单测；A2 投影避免反击/灼烧/免死提前剧透；敌方阵容去重。**V2.4**：新 9 件宝物专属 FX + 9 sigil（程序化，无外部图）；旧 9 件沿用外部 PNG；`combatSfx` 108；宝物使用/掉落/结算卡接入既有时间轴与结算（不另起引擎）；独立序列帧（18 件）供图鉴/结算卡。⚠️ 独立角色动作帧、规则数值缺口、真机见 docs/19 §5/§8、docs/24、docs/25 | V2.4 以 docs/25 为准；历史 V2.3：animatorFinalization 9、combatFx 44、passiveTriggers 10、audioSfxPreload 17、enemies 15 等 36 文件/483 单测；E2E p1–p8/k/l + f1–f5（34 条）；矩阵 601 行 `--check`（50/18/37/13/108/170+9）、`generate:combat-sfx` 108/108、`sync-fx-art --check`、`validate:treasure-art` 18/18 |
| 答题 UI | **V2.4 固定题卷**：行动/防守/技能/神通/宝物共用同一固定容器（x 340..940、y 130..680，不跟随角色）；头部「问道题卷 · 攻/技/宝/通/具/守」+ 判定角色/来敌；题干完整换行（26/22/20/18），选项 2×2 优先（22→16）→ 4 行列表 → 可滚动，不省略截断；作答即锁；答对/答错/跳过 180–240ms 盖章（减弱/快速即时）；打开时隐藏行动菜单/暂停字幕/收拢单位并保证名字/血条可见，关闭恢复；Esc 语义保持；键盘 A–D/1–4；旧「点击角色头顶选项」文案清除。**历史（V2.2–V2.3）**：题干居中 + 滚动字幕 + 选项气泡在行动者头顶 | 单测 `tests/unit/questionPanel.test.ts`；题卷 E2E（`question-panel.spec.ts` 或最终归并 spec，以 docs/25 为准）；`frame` l2 安全区；E2E d/e/f/g/i/k 回归 |
| 画框约束 | 所有有框按钮收进屏幕画框内线安全区（24px）与所在面板画框内（含结算三按钮、主菜单音频面板、简报/弹层、终章回顾、Boot 页横屏化） | frame.spec l1/l2；扫描 0 越界 |
| 音频系统 | AudioManager 三轨独立开关/音量持久化（`xixing_wendao_audio_settings_v1`）；BGM 交叉淡入循环；手势解锁；38 帧精灵与武器音效；**`combatSfx` 108 条**（V2.2 99 + V2.4 9 条宝物签名音；独立 WAV；`playSfx` 三级解析 + 缺失静默降级；WAV 22050Hz mono 16-bit、108/108 SHA 唯一、`6786a16a…5c9caca`）；**V2.3 定稿**：`preloadSfx`（批次/去重/epoch）、`playSfx` 真实 trace + `allowLazyPlay:false`、场景开战热音效预热 + 非快速演出前预加载（不迟到补播）；**V2.4**：新 9 条 `sig-<id>` 纳入战斗计划/预加载与矩阵；主菜单「音」面板 | `audioManifest`（V2.4 断言 108 / 我方签名 37）、`audioSfxPreload` 17；E2E j/k、p1/p7、f2（延迟 WAV 首击仍准时）；`generate:combat-sfx` 108/108 幂等；最终以 docs/25 为准 |
| 素材缺失两态 | 有/无素材全流程通过（无素材态**真正拦截全部图片/音频请求**仍可打完并写档、无页面异常；E2E 断言程序化特效/动作回退、静默音效降级、`fxAssetsLoaded=0`/`fxAssetsUsed=[]`） | E2E k（含 lastPlan.fallback=false、sfxLog 非空） |
| 素材同步与展示 | `npm run sync:art` 一键同步 131 立绘 + 81 背景 + 170 特效图并重建 asset_map；`npm run sync:fx` 单独同步特效图（`--check` 只校验）；`getLevelExtraCast` 使新补角色在图鉴详情/简报「其他人物」小立绘行展示（最多 5 人；同人异名去重；无图自动跳过） | assetMap/levelCast/sceneMap 测试；截图第 40 难（3 位）、第 52 难（五树精 5 位） |
| 动作帧需求清单（V2.3 定稿） | `docs/21_动作帧需求清单.md` + `docs/21_动作帧清单.json` + `scripts/build-action-frame-list.mjs`：从 anims/combat_presentation 推导 139 套动作 + 16 套待机（建议约 825 帧），含我方 5 人/敌方 11 种族/通用反应短动作、规格、接入与验收；**需求已定稿，素材未交付**，运行时仍为立绘 tween 回退 | `node scripts/build-action-frame-list.mjs --check`；docs/19 §5.1/§8；docs/21 |
| 用户系统（V2.1） | 注册/登录/退出、资料页昵称/上榜开关/修改密码/注销账号；游客可选、游客档保留、并入询问与手动导入；主菜单账号入口（印章头像+昵称+同步状态点）；原生 dialog 登录/注册/资料/确认弹层（不输入时暂停游戏按键，横屏软键盘适配）；Cookie 会话、scrypt 哈希、限流 | E2E u1–u5；`tests/api`（auth/rateLimit/httpSecurity/accountAdmin 等）；客户端 `accountService` 单测 |
| 云存档与同步（V2.1；V2.4 升 v4） | 服务器存档校验/合并（进度并集/取高/幂等/单调/并发安全）；**V2.4**：`PUT /api/save` 发送 v4；服务端兼容旧客户端 v3；合并 **owned 并集（只增不减）**、**loadout 取双方有效 `updatedAt` 较新且有效一方**再清洗；旧客户端 v3 / 缺 treasures PUT **不清空云端宝物**；新客户端收到降级响应视为同步错误并保留待同步、**不降级写 v3**；旧服务端 422 按离线/错误重试；排行/成就/解锁/称号不感知宝物；双存档槽（游客 key 不变 + 账号独立缓存）；启动会话恢复；保存后串行上传、最新优先、旧响应不覆盖新进度、退避重试、离线/失败/401过期状态；跨设备续玩 | E2E u2 回归 + `treasure.spec.ts` t7；`tests/api/{saves,progress,entries,httpSecurity}`；`tests/unit/{progress,saveStore,accountService}`；最终以 docs/25 为准 |
| 排名系统（V2.1） | 西行榜：总榜 + 单关榜、分页、并列名次、9×9 选关盘、难度三段、前后关卡、本人名次条、账号设置/登录引导；空榜/游客/未上榜/关闭上榜/失败重试/待同步提示真实；服务器即时计算，不展示假数据 | E2E r1–r3；`tests/api/rankings.test.mjs`；排行按钮均在 24px 安全框内 |
| 测试台与文档（V2.4） | 测试台 V2.4（`scripts/device-portal.html`）：**8 预设**（`fresh-v4`、`treasures-v4` + 6 个 v3 旧档迁移）+ **22 项清单**（新增 19–22；19 E2E + 3 MANUAL）+ 存档 v4 摘要 / 迁移预览；`serve-device.mjs` 常量 8 / 22；docs/14 §十二、docs/15 V2.4 变更块 / 22 项 / 存档 v4 速览 / 全链路记录表、docs/18 设计 V2.4 扩展 + 矩阵、docs/22/23/24/25、README、本文件 | `/health`：`version 2.4.0`、`saveSchemaVersion 4`、`portalPresetCount 8`、`portalChecklistCount 22`、`accounts:true`；`tests/api/httpSecurity` fixture 8/22；portal 只读 API 自检（8 预设 / 22 项 / v4 摘要 / 原位保槽 / v3 迁移预览）；docs/15 |
| 旧版归档 | `legacy/v0.2.0-qa/`；旧问答版 BattleScene 已移出场景注册；docs/08、09 标「作废·仅作历史」 | 文件系统 / 场景注册表 |

### 2.2 已完成并审核通过（历史基线，已验收）

| 项 | 状态 | 依据 |
| --- | --- | --- |
| v0.1.0 MVP（81 难题库答题、进度、存档 v1） | ✅ 已验收（历史） | docs/06、docs/08_第二轮独立QA报告 |
| v0.2.0 第二阶段（全图 81 难、成长/资源/成就/称号、图鉴、劫难简报、六技能） | ✅ 已验收（历史），已被 V2.0 横屏重做取代并归档 | docs/09、docs/10、docs/11_第三轮独立QA报告 |
| 精编题库 v3.0（2916 题，8 组独立复核、修订 430 题） | ✅ 内容团队交付并复核 | docs/12_题库优化说明、research/reviews/ |
| 美术素材第一批（原 71 立绘+19 场景+43 图标…） | ✅ 已接入；V2.0 已升级为 131 立绘（零缺口）+ 81 关卡背景 | assetMap 测试 |
| 音频素材（9 BGM + 38 帧精灵 + 16 Boss 音效） | ⚠️ 已交付并接入；**授权状态「待复核」，上线前需签核** | 音乐/交付清单、`config/audio_manifest.json` |

### 2.3 按用户指示先启用、待内容审核（⚠️）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 四体系 **50 条**（技能 9 / 装备 13 / **宝物 18** / 神通 10） | 🟡 V2.4 宝物 18 已补全原文并审核（`approved`）；其余 32 条按 V2.0 启用记录 | V2.0 按用户 2026-12-30 夜「不用等合，先做出来」指示启用（旧技能/装备/神通 `quote` 摘录为空）；**V2.4 宝物 18 条**逐条补全 `source{originalOwner, originChapter, encounterChapter, edition, quote, appearance, originalFunction, gameMechanism, audit: approved}`，据人民文学出版社 1980 年第 2 版电子全文校读（docs/22）；照妖镜转 legacy、45/46 随心铁杆兵补位、人种袋/金铙/芭蕉扇/紫金铃等裁定见 docs/22 §5 |
| 81 难敌方 + 12 Boss 机制 | ⚠️ 已启用 | 同上；第 1 难心魔、第 3 难刘洪、第 7 难老虎、第 61/62 难修正的出处待内容复核 |
| 题库 actionTag 推导口径 | ⚠️ 使用中（候选口径） | 关键词规则→稳定哈希；审核后可转题库原生字段 |
| 第 17 难黎山老母 / 第 18 难镇元大仙 / 第 19 难观音菩萨 作为敌方 | ❓ 未改·待用户定夺 | 属「考验」类，是否保留为对战对象请用户决定 |

---

## 3. 素材与内容状态（2026-12-31 晚；V2.4 追加 2027-01-01）

| 项 | 状态 |
| --- | --- |
| 角色立绘 | **131 张**（120 目录）已入 `assets/chars`；`asset_map.characters` 131 键 + 38 别名；战斗敌方/简报主要人物/队伍 **零缺口** |
| 缺失清单 | **无缺口（0）**：豆包 12-31 22:41 补齐最后一个「十八公」（419×640 透明底）→ `npm run sync:art` 校验「图鉴行文缺立绘：0 个」；第 52 难「其他人物 · 5 位」= 十八公 / 孤直公 / 凌空子 / 拂云叟 / 杏仙 全部显示；清单见 [docs/16](docs/16_角色立绘需求清单.md)（已归档为「全齐」） |
| 关卡背景 | 81 张 1280×720 每关专属（`角色创建/场景/关卡背景` → `assets/scenes/level/level_01..81.png`）；战斗回退链「每关专属 → 地点场景 battle:1..8 → 程序化」 |
| 展示位置 | 战斗（敌我立绘+背景+动效）；舆图简报（大立绘 1–2 + 其他人物小立绘 ≤5）；图鉴详情（同左）；修行队伍栏 |
| 同步工具 | `npm run sync:art`（`scripts/sync-character-art.mjs`，幂等；自动输出覆盖校验与缺失名单） |
| 账号与排行数据（V2.1） | **服务器 SQLite** `server-data/xixing.sqlite`（不进 Git）：users / sessions / saves / level_records；与游戏本地存档 key 分离，删本地 localStorage 不会删服务器账号；备份见 docs/17 |
| 宝物序列帧（V2.4） | **18 件程序化原创像素序列帧**：`assets/treasures/<id>_idle_10f.png`（1280×128、10 帧 × 128×128、RGBA、9fps、无缝循环）；`asset_map.treasureAnimations` 18 条（128/10/9/loop）；`scripts/generate-treasure-art.mjs` 确定性生成；`scripts/validate-treasure-art.mjs` + `npm run validate:treasure-art`（已接入 `prebuild`）**18/18、validator 0 错误 / exit 0**；`docs/treasure-art/` 预览联系表；`docs/23` 任务书；`sync:art` / `sync:fx` 保留 `treasureAnimations` |
| 宝物内容（V2.4） | `config/treasures.json` v2 18 条（17 可掉 + legacy 照妖镜）；`config/treasure_drop_rules.json` v1；考据 `docs/22`（逐条原文/底本/异文/裁定/预算/概率）；设计 `docs/24`；表现映射 `docs/18` 矩阵 §4.3 |
| 战斗音效（V2.4） | `assets/audio/combat/*.wav` **108 条**（99 + 9 条 `sig-<id>` 宝物签名音；22050Hz mono 16-bit；108/108 SHA-256 唯一、无削波；全体摘要 `6786a16a…5c9caca`）；`config/audio_manifest.json` `combatSfx` 108；`scripts/generate-combat-sfx.mjs` 确定性合成、重跑幂等 |

---

## 4. 待办 / 未完成 / 未测 / 待审核

| 项 | 状态 | 说明 |
| --- | --- | --- |
| **十八公** 立绘 | ✅ 已补齐并入库 | 豆包 12-31 22:41 补充（`十八公_像素_419x640.png`，透明底）；131 张，零缺口 |
| **V2.4 宝物 / 图鉴 / 题卷真机验证** | ⏳ 未测 | 横屏 1280×720 真机触控全链路（掉落 → 图鉴详情 → 携带/卸下 → 战斗使用 → 重开读档 → 账号同步）；18 件序列帧观感 / 清晰度 / 帧率 / 长时间翻页内存；西游法宝录 4×2 / 详情长文滚动 / 筛选 / 3 槽宝物栏触控；结算「获得新宝物」卡排版与动态立绘；固定题卷长文 / 滚动 / 触屏点选 / 单位收拢后名字血条可读性 / 答对答错跳过印章观感 / 740×360 小横屏；真实低端机自动降级；双真机账号 `owned` 并集 / `loadout` 较新合并。E2E 仅桌面 Chromium 自动化（`treasure.spec.ts` t1–t7 与题卷用例，见 docs/25）；清单 19–22 与 docs/15 全链路记录表全部「未测」 |
| **V2.4 战斗音效听感（108 条）** | ⏳ 未测 | 9 条宝物签名音 `sig-<id>` 与 99 条既有 `combatSfx` 的实际听感、招式/宝物辨识度、命中帧对齐；文件级已校验格式/唯一/无削波/摘要（docs/24 §8）；自动化以延迟 WAV 模拟预热与预加载无迟到 |
| **V2.4 验收修复（B1–B6，见 docs/25 §7）** | ✅ 自动化复验（真机未测） | **B1（Major）长题干/长选项渲染行距大于布局预留、选项越出卡片**：由 `questionPanel.ts` **行距按 Phaser 实测自然行高校准**（实际行距 == 布局 targetLineHeight）、选项 Text 居中对齐；`question.textFit` 暴露真实渲染包围盒（`overflow/stem/options/header/help`），**选项/题干/帮助实测贴合 `question.textFit`、E2E q4a/q4b 断言 `overflow=false`**（Q0349 B：top=347/bottom=517，卡 337..527，D top=535，6 行实测高 170/卡高 190；Q1431 A：379.5..502.5，卡 369..513，4 行实测高 123/卡高 144）+ 修复后截图目视复验（`docs/combat-quiz/07-long-stem-Q1431.jpg`、`08-long-option-Q0349.jpg`）；**B2** 题卷固定 600×550、`question/menu` 打开时 `activeActorId=null`；**B3** 来源行按实际锚点难号 `treasureSourceLine(..., nan)`（黑缨枪=第 11 难）；**B4** 照妖镜改 `attackDown`、火尖枪文案 140% + 灼烧 12×2（修正「1200%」）；**B5/B6** 宝物美术安全边距修复、validator 18/18。测试侧问题见 docs/25 §7.3 |
| **V2.4 已知边界（非缺陷）** | 说明 | 新档不预送宝物；三槽已满获得不替换（结算卡提示）；无掉落不占位；旧版照妖镜不再掉落（仅旧档迁移获得，仍可携带；主动效果为敌方全体攻击 −35%，持续 2 回合）；1–10 难无掉落锚点；宝物不影响星级 / 灵力 / 灵石 / 成就 / 荣誉 / 排行 / 解锁；独立角色动作帧仍未交付（docs/21）；宝物序列帧与 9 条新专属 FX 为程序化原创像素美术（非外部画师交付）；不做交易 / 赠送 / 抽卡 / 碎片 / 升星 / 合成 / 商店；既有 AI 音频授权仍「待复核」 |
| 真机音频听感 | ⏳ 未测 | 9 首 BGM 切换、连击音效、循环无缝、首次手势出声（docs/15 音频专项） |
| **V2.2/V2.3 打斗表现真机验证** | ⏳ 未测 | 横屏 1280×720 真机上的动作/特效观感与帧率、170 张外部特效图 + 9 条 V2.4 新程序化专属 FX 缩放清晰度/遮挡/首次加载耗时/内存、残影/被动提示/Boss 入场等待、**108 条战斗音效（99 + 9 条宝物签名音）**听感与命中帧对齐（含弱网首击不迟到）、真实低端机自动降级、触屏「减弱动效」开关；E2E 仅桌面 Chromium 自动化 + 环境模拟（p1–p8、f1–f5） |
| **13 条被动 trigger 运行时接线** | ✅ 已实现（自动化通过） | 5 条由真实事件归因（避火/定风/神珍/九环/袈裟免死）+ 7 条「被动 · 名称」身份提示（觔斗/火眼/钉钯/宝杖/金甲/凤翅/步云）+ 紧箍儿首次施咒联动；每场首次；29 反应 28 有动作（`miss` 例外）。见 docs/19 §5.2/§8；E2E f1/f3、p6 + 单测 13/13 表驱动 |
| **命中帧逻辑同帧架构** | ✅ A2 投影已闭环；⚠️ 非 A1b | 规则仍在点击时结算；场景捕获快照 + `PlannedBeat.view` 投影到每个 sync（反击/灼烧/免死先归零后复活按时刻显示），字幕延后、阶段事件不因 result 跳过、先免死再被烧死仍播 ko；E2E f4 + 单测。issue 字面“规则状态级同帧”仍需 A1b 改造，未做 |
| **敌方 all-enemies/hits 规则差异** | ⚠️ 事实已修正；规则未做 | **事实纠正**：`enemies.json` 无结构化 `target/hits`；`all-enemies` 5 条、`hits>1` 3 条仅存在于 `combat_presentation.enemySkills` 表现配置预留；矩阵与文档已改正口径。引擎仍单体单段；实现需规则/数值/平衡立项（issue 非目标禁止改规则），见 docs/19 §5.4 |
| **带盾防守/残影/背景动效/音效懒加载等 P2** | ✅ 已闭环（自动化） | 带盾防守 `partial-block`+护盾副层（单测）；残影/full 生成与 lowEnd/reduced/fast 0（E2E f1/f3/p6）；lowEnd.durationScale 生效（单测 + E2E p6）；背景/雾带/金尘/主题环境暂停恢复（p4/p5/p7/f3）；Boss 入场等待入场完成（p2）；音效预热+预加载无迟到（f2/p1/p7）；combatFx 44 单测+运行指标（f1）。⚠️ 真实低端机/真机听感未测 |
| **外部特效图 + 程序化特效（V2.4：170 + 71）** | 🟡 已验收接入，待用户/真机验收 | [docs/20 §8](docs/20_打斗特效图需求清单.md)：豆包 170/170 已核验，`角色创建/特效/fx/` → `assets/fx/`；170 个 preset.asset、`asset_map.fx` 170 项；**V2.4**：新 9 件宝物专属 FX 为程序化 shape（不设 asset）+ 9 个新 sigil → 程序化 71（62 sigil + 9 FX），共 241 个 fx preset；`sync-fx-art --check` 适配；按演出按需加载，敌方/Boss 镜像，5 个符环叠字；缺图/失败回退。桌面 Chromium 实机截图/自动断言通过，**真机观感与内存未测**。独立动作帧仍未交付 |
| **独立动作帧** | ⏳ 未交付（外部素材阻塞） | 当前为立绘关键帧 tween（60 我方 + 77 敌方模板 + 2 共享反应短动作）；需求清单已定稿：[docs/21](docs/21_动作帧需求清单.md) + `docs/21_动作帧清单.json`（139 动作 + 16 待机，建议约 825 帧）；8 张悟空参考图/地图小人不构成序列、未用于战斗；等豆包交付后接帧播放并保留 tween 回退；不可由代码侧伪造（docs/19 §5.1） |
| **规则数值缺口（被动）** | ⚠️ 待规则/产品立项 | 火眼金睛识破消耗/出题排除、九齿钉钯破防、降妖宝杖对妖增伤、觔斗云先手、紧箍儿数值联动、定风丹服用语义（当前常驻生效）；表现层已按真实事件或身份提示处理，不宣称数值生效；见 docs/19 §5.2 |
| 竖屏提示 / 多机型兼容 / 触控拖拽舆图 | ⏳ 未测 | docs/15 清单相关 manual 项；自动化不可替代 |
| 账号/排行真机（输入法、软键盘、横屏弹层） | ⏳ 未测 | 自动化只覆盖桌面 Chromium 1280×720；真机中文输入、密码显示切换、740×360 横屏软键盘遮挡需实测（docs/15 第 15 项） |
| 两台真实设备同账号云存档 | ⏳ 未测 | E2E 用两个浏览器上下文模拟（u2）；真机需两台设备连同一 Wi-Fi、统一用 `http://<电脑IP>:8080/`，避免 127.0.0.1 与局域网 IP 混用（docs/15 第 17 项） |
| 排行真机触控/小字可读性 | ⏳ 未测 | 9×9 选关盘、分页、难度切换在小屏横屏的触控命中与可读性（docs/15 第 18 项） |
| 公网 HTTPS 与反向代理 | ⏳ 未部署 | 当前为可信局域网/单服务器口径；公网需 HTTPS 反向代理并设 `XIXING_COOKIE_SECURE=1`。反向代理若不透传真实 IP，限流会按代理 IP 计数；单进程内存限流、不支持横向扩展 |
| 账号安全 / 反作弊边界 | ⚠️ 已知限制 | 服务器只校验存档结构、范围、合并与身份；战斗成绩由客户端上报，无法证明战斗过程未篡改；不适用于有奖赛事。无邮箱/手机/自助找回密码；忘记密码由管理员 CLI 重置（docs/17） |
| 音频授权签核 | ⏳ 未完成 | AI 生成素材，授权「待复核」；上线前须签核 `音乐/清单/授权登记表.csv` |
| 语音 VO | ⏳ 无素材 | 第 2 批语音未开工；三轨开关中「语音」占位（可切换、不发声） |
| Boss 机制战斗效果 | 部分实装 | 已实装：敌方技能（伤害/元素/灼烧/控制/封禁）、完美格挡、护盾、反击、免死等；**照妖镜 V2.4 已由旧 `reveal` 改为已实现的 `attackDown`（敌方全体攻击 −35%×2 回合）**；未实装：识破题在战斗中的触发与火眼金睛消耗、弱点「破机制」、Boss 免疫/减半控制 |
| 道具库存与战利品 | 🟡 部分（V2.4 宝物）/ ⏳ 道具未做 | 消耗性道具仍按「每场次数」使用，无局外库存；**V2.4 宝物**新增局外收集/携带（owned/loadout）与胜利掉落；宝物不做交易/赠送/抽卡/碎片/升星/合成/商店 |
| 题库题池容量边界 | 已知 | 每关每难度 9/12/15 题；多人队一场（如 Boss 关 5 人×5 回合+防守题）可能超过题池，全部答对后才重洗重复 |
| 敌方 atk/def 数值 | 仅配置留存 | 节奏比例制下伤害由气血比例决定；atk/def 暂不参与伤害 |
| 修行页「待核」字样 | ✅ 已解决 | 全部 `approved` 后修行页卡/明细自动显示「已审核」（旧「待核」提示仅候选条目出现） |
| 真机测试结果记录表 | ⏳ 全为「未测」 | docs/15 末尾 **22 项**记录表 + **V2.4 全链路记录表**待用户/测试者逐项填写；账号/排行真机项亦未测 |

---

## 5. 审核标准（明确）

### 5.1 功能审核（用户验收）
- 按用户各轮反馈逐条复现（**当前一轮 V2.4.0：按 issue #3 / 契约 + docs/22/24 逐项验收**；验收记录与未测项见 docs/25；此前 V2.3.0 / V2.2.0 / V2.1.0 验收记录保留）。
- 每条给出「步骤 → 预期 → 实际」；不符记入反馈模板（docs/15）。

### 5.2 自动化门禁（每次定稿修改必须全过）
- `npm run typecheck`：**0 错误**（`tsc --noEmit`；docs/25 §3.1）；
- `npm test`（`vitest run`）：**41 文件 / 673 项全部通过**（单测 32 文件 513 项 + API 9 文件 160 项；基线 36/483；V2.4 新增 `treasureDrop` / `treasureMeta` / `treasureCodex` / `questionPanel` / `treasureEffectIntegration` 等，增补 `configValidation` / `systems` / `combat` / `progress` / `saveStore` / `accountService` / `animator` / `combatPresentation` / `audioManifest` / `assetMap` 等）；
- `npm run build`：**成功**（prebuild 自动发布题库并执行 `npm run validate:treasure-art` 18/18；`vite build` 83 modules / 2.76s；dist 含 `treasures/*.png` 18 张与 `audio/combat` 108 WAV；仅既有 chunk >2000kB 体积提示）；
- `npx playwright test`：E2E **55 条 / 9 文件**（原 34 + 新 21：`treasure.spec.ts` 13 + `question-panel.spec.ts` 7 + `no-assets.spec.ts` t6c 1）；**55/55 通过（11.1 分钟 / 667.9s，最终冻结树）**（详见 [docs/25 §3.2](docs/25_V2.4宝物与题卷验收报告.md)；B1 修复后复验；pre-fix 全量 54 passed / 1 failed 仅 t6c 测试侧断言，已修正）；1280×720；独立 API 4195 + Web 4196 + 全新临时 SQLite，不复用手工服务/不污染正式库；桌面 Chromium headless，不含真机；
- `npm run validate:treasure-art`（或 `node scripts/validate-treasure-art.mjs`）：18 件 PNG 存在、1280×128、8-bit RGBA、10 帧、逐帧非空与帧间差异；**art 已冻结：18/18、validator 0 错误 / exit 0**；已接入 `prebuild`；
- `node scripts/generate-combat-sfx.mjs`：**108/108** 确定性合成、幂等、108 个 SHA-256 唯一；全体摘要 `6786a16a…5c9caca`；
- `node scripts/sync-fx-art.mjs --check`：外部特效图 170 张源/运行一致、preset.asset 与 `asset_map.fx` 全覆盖（V2.4 仅对有 asset 的 preset 校验源图；62 sigil + 9 程序化专属 FX 保持程序化）；PNG 512×512 8-bit RGBA；素材类改动时与 `npm run sync:art` 一起跑；**实测 `sync:art` 通过且 `asset_map.json` 前后全键一致、`treasureAnimations` 18 条保留**；
- 打斗矩阵：`node scripts/build-combat-matrix.mjs --check` 校验配置/矩阵完整性与唯一性（V2.4：50 条 / 宝物 18 / active 37 / passive 13 / 108 音效 / 170+9；601 行；SHA-256 `84f62d32…`；改 anims/combat_presentation/enemy_presentation/audio_manifest/treasures 后必须重跑生成）；
- 动作帧需求清单：`node scripts/build-action-frame-list.mjs --check` 校验 docs/21 md/json 与配置推导一致（改 anims.motions / combat_presentation 后必须重跑生成）；
- 素材变更：`npm run sync:art` 校验零缺口（或列出缺口）。

### 5.3 内容出处审核
- 技能/装备/神通/敌方每条必须有 `source.chapter`（原著回目），缺失由 Boot 校验拦截；**V2.4 宝物 18 条**改用 `source{originalOwner, originChapter, encounterChapter, edition, quote, appearance, originalFunction, gameMechanism, audit}`（来历 / 遭遇回目分开，`quote`、`appearance`、`originalFunction` 必填且非占位，`audit` 仅 approved）；逐条考据与裁定见 docs/22，Boot `validateTreasures` 拦截缺来源/未批准/锚点不符；
- `audit` 状态机：`candidate`（不生效、仅展示）→ 内容负责人审核 → `approved`（生效）；
- 存疑条目保持 `candidate` 并注明；修订留审核记录与题库哈希留档（docs/14 §九）。

### 5.4 数值与规则审核
- 普通关：单人队 3 题全对击杀；N 人队 3 回合全对击杀；Boss 关 ×1.5（约 4.5 回合）；
- 答对题同关不再出现；答错可重复；池尽才重洗；
- 失败零写入、评价 1–5★ 只影响奖励、难度倍率 ×1.0/×1.4/×2.0。
- **V2.4 宝物**：单场 ≤1 件；首通有合法候选必掉；非首通 20% / 35% / 50%；稀有度权重 70/25/5/0/0、20/45/30/5/0、0/10/35/40/15（仅在有候选档位间归一化）；极品仅地狱；莲花洞 4 件只锚 24/25；已拥有不重复、无候选不补发；属性预算 0.02/0.04/0.06/0.10/0.14、单件 ≤0.08、三槽每项合计封顶 0.20、全队生效仅本场；掉落不改变星级 / 灵力 / 灵石 / 经文 / 成就 / 荣誉 / 排行；不含隐藏倍率（config 与单测/统计见 docs/22、docs/24 §3）；旧版照妖镜主动效果为敌方全体攻击 −35% × 2 回合（`attackDown all-enemies 0.35×2`，已实现；原 `reveal` 识破未接线）。

### 5.5 真机审核
- 音频听感、BGM 切换、首次手势出声、循环无缝；
- 竖屏提示、触屏点击选项/拖拽舆图、不同机型与浏览器；
- 账号弹层真机软键盘/输入法/密码显示切换、两台真实设备同账号续玩、排行选关盘/分页触控、关闭上榜；
- **V2.4**：真机触控全链路（掉落→图鉴详情→携带/卸下→战斗使用→重开读档→账号同步）、18 件序列帧观感/帧率/内存、108 条战斗音效听感（含 9 条宝物签名音）、固定题卷长文滚动/触屏点选/印章观感/740×360、真实低端机降级、双真机账号 `owned` 并集/`loadout` 较新合并；
- docs/15 **22 项**清单逐项勾选并填写结果记录表 + **全链路记录表**（当前全部「未测」；自动化通过 ≠ 真机通过）；V2.2/V2.3/V2.4 打斗表现与宝物/题卷观感/听感/真实低端机另见 docs/18、docs/19、docs/24、docs/25。

---

## 6. 定稿变更记录

> 规则：**每次定稿修改追加一行**；编号 `D-YYYYMMDD-NN`；「状态」= 已完成·待验收 / 已验收 / 待审核 / 待定夺。
> 早期 v0.1/v0.2 未纳入 Git（归档于 `legacy/v0.2.0-qa/`）；Git 历史自 D-20261230-05 起。

| 编号 | 日期 | 类型 | 定稿内容 | 涉及文件 | 验证 | 状态 / 存档 |
| --- | --- | --- | --- | --- | --- | --- |
| D-20261230-01 | 12-30 | 基线 | v0.1.0 MVP（81 难答题、进度、存档 v1） | 归档 legacy | 第二轮 QA + 真机 | ✅ 已验收（历史） |
| D-20261230-02 | 12-30 | 基线 | v0.2.0 竖屏问答版（全图 81 难、六技能、图鉴、简报、成就称号） | 归档 `legacy/v0.2.0-qa/` | docs/11_第三轮QA | ✅ 已验收（历史，已作废归档） |
| D-20261230-03 | 12-30 | 内容 | 精编题库 v3.0：2916 题（81×36，题池 9/12/15）合入运行库；旧 1458 题只读 | `data/questions_curated.json`、`questions_expanded.json`、`scripts/build-question-bank.mjs` | questionBank 测试 11/11；哈希 docs/14 | ✅ 内容团队复核通过 |
| D-20261230-04 | 12-30 20:00–23:00 | 重做 | **v0.3.0 横屏回合制重做 M0–M5**：1280×720 全场景、战斗核心、四体系候选配置、81 难敌方、actionTag 题池、动画/音频/存档 v3、E2E、测试台 v3、docs/14/15 | `src/`、`config/`、`tests/`、`docs/14`、`docs/15` | 自动化全绿 | 🟡 已完成（并入 V2.0） |
| D-20261230-05 | 12-30 23:00–23:45 | 功能 | **V2.0 用户反馈 1–7 闭环**：①结算「开始下一关挑战」（失败无）；②立绘加载修复；③答题 UI 重做（题干居中+滚动字幕+头顶选项，去大面板）；④收服关不含本人 + 敌方修正（1 心魔/3 刘洪/7 老虎）；⑤节奏比例制（3 回合击杀）+题池去重（答对不再出/答错可重复）；⑥四体系与敌方全部启用（133 条 candidate→approved）；⑦Git 初始化 + 版本 2.0.0 + PROGRESS.md | `CombatScene.ts`、`combat.ts`、`questionPools.ts`、`team.ts`、`enemies.ts`、四体系/敌方 JSON、`progress.ts` 等 | 单测 172、E2E 11、build/typecheck | 🟡 待验收；commit `f87ac26`、`320c82e`；tag v2.0.0 |
| D-20261231-01 | 12-31 凌晨 | 表现 | **视觉升级**：战斗去除卡框、透明抠图立绘直接站立；白龙马像素图去底衬；每关背景（当时 8 张地点映射）+ 人物呼吸/敌方悬浮/入场滑入/背景 Ken Burns/雾带/金尘/选中光环；`sceneMap.ts` | `CombatScene.ts`、`sceneMap.ts`、`assets/chars/白龙马…` | 单测 174、E2E 13；截图第 16 难 | 🟡 待验收；commit `b550acf` |
| D-20261231-02 | 12-31 凌晨 | 修复 | **画框约束**：全部按钮收进屏幕画框内线（24px）；结算三按钮收进面板（282–998）；简报/弹层/音频面板/终章回顾/Boot 页横屏化；选项气泡 clamp；新增 `frame.spec.ts`（l1/l2，含面板内约束） | `CombatScene.ts`、`MainMenuScene.ts`、`WorldMapScene.ts`、`CodexScene.ts`、`BootScene.ts`、`theme.ts`、`tests/e2e/frame.spec.ts` | 扫描 0 越界；单测 174、E2E 13 | 🟡 待验收；commit `819b640`、`f54a870`、`f4f4841` |
| D-20261231-03 | 12-31 13:00 | 素材 | **豆包第一批素材同步**：94 张立绘（49 更新 + 23 新增/变体）入 `assets/chars`；asset_map 71→94、别名 +10；**81 张关卡专属横屏背景**接入（`level:1..81`），战斗背景三级回退；`scripts/sync-character-art.mjs`（`npm run sync:art`）；`docs/16` 首版（缺 37 名清单） | `assets/chars/*`、`assets/scenes/level/*`、`config/asset_map.json`、`scripts/sync-character-art.mjs`、`docs/16` | 单测 177；截图第 1/30 难；E2E 13 | 🟡 待验收；commit `7f7ca2c` |
| D-20261231-04 | 12-31 22:00–22:40 | 素材+展示 | **豆包第二批 36 角色补全**：立绘 94→**130 张**（asset_map 130 键）；`getLevelExtraCast` 新增——图鉴详情与舆图简报增加「其他人物 · N 位」小立绘行（不改用户确认的 `level_characters.json`；赛太岁↔金毛犼 去重；无图跳过）；复查仅剩 **十八公** 1 个 → `docs/16` 更新；**V2.0 关键版本存档** | `assets/chars/*`（+36）、`config/asset_map.json`、`src/services/levelCast.ts`、`CodexScene.ts`、`WorldMapScene.ts`、`docs/16`、`PROGRESS.md` | 单测 **178/178**、E2E 13/13、build；截图第 40 难图鉴/简报；8080 抽查李天王立绘 200 | 🟡 待验收（仅剩十八公）；commit `bc8d91e`；tag **v2.0.0** |
| D-20261231-05 | 12-31 22:50 | 文档 | **项目进度文档规范化**：重写 `PROGRESS.md` 为「当前进度快照 + 功能总表 + 待办 + 审核标准 + 定稿变更记录」台账；确立「定稿修改必须记录」SOP 与记录模板（本节） | `PROGRESS.md` | 文档审阅；git 提交 | ✅ 本次；commit 见 git log；tag v2.0.0 移至本提交 |
| D-20261231-06 | 12-31 22:41–23:00 | 素材+展示 | **豆包补齐最后的「十八公」**：立绘 130→**131 张**（`asset_map.characters` 131 键）；`npm run sync:art` 校验 **零缺口**（图鉴行文缺 0）；「其他人物」上限 4→5——第 52 难五树精（十八公/孤直公/凌空子/拂云叟/杏仙）在**图鉴详情**与**舆图简报**全部显示；`docs/16` 更新为全齐 | `assets/chars/十八公_像素_419x640.png`、`config/asset_map.json`、`src/services/levelCast.ts`、`CodexScene.ts`、`WorldMapScene.ts`、`tests/unit/assetMap.test.ts`、`docs/16`、`PROGRESS.md` | 单测 178/178、typecheck 0；截图第 52 难图鉴详情/简报（5 位）；E2E 13/13、build | 🟡 待验收（**角色全齐**）；commit 见 git log；tag **v2.0.0** 移至本提交 |
| D-20270101-01 | 01-01 | 功能+表现+素材 | **V2.2.0 打斗表现体系（issue #1）**：①`animator.ts` v2 时间轴/状态机（命中帧/多段/反击/灼烧/免死/Boss 入场/结束收束/状态机互斥/快速·减弱·低端裁剪）；②`anims.json` v2（137 motions、97 fx、29 reactions、8 themes、连对 4 档、镜头/安全区/降级）；③`combat_presentation.json`（41 四体系 active 28/passive 13 + 11 敌方技能 + 12 Boss 入场；**每个 active 独立签名音 `sig-*` 与专属 burst fx**）；④`enemy_presentation.json`（81 关种族/主题/变体/缩放）；⑤`combatFx.ts` 43 shapes 程序化硬边像素特效 + `asset_map.fx` 覆盖 + 安全区；⑥`fxSettings.ts` 减弱动效/系统偏好/低端机检测；⑦99 条原创战斗 WAV（`generate-combat-sfx.mjs`）+ `audio_manifest.combatSfx` + AudioManager 三级解析；⑧CombatScene 全量接线（动作/受击/状态/飘字/血条同步/镜头/主题环境/Boss 入场/结算收束/调试字段）；⑨《打斗表现矩阵》生成器与 docs/18；⑩单测 392（+32）、E2E 28（+7：连对/技能/Boss/减弱/系统减弱/低端机/快速）、无素材扩展；版本 2.2.0 | `src/domain/rpg/{presentationTypes,animator,combat}.ts`、`src/ui/combatFx.ts`、`src/scenes/CombatScene.ts`、`src/services/{fxSettings,audio,assetMap,configValidation}.ts`、`src/app/debug.ts`、`src/config/gameConfig.ts`、`config/{anims,combat_presentation,enemy_presentation,audio_manifest,asset_map,project.config}.json`、`assets/audio/combat/**`、`scripts/{generate-combat-sfx,build-combat-matrix}.mjs`、`tests/unit/{rpg/animator,rpg/combatPresentation,fxSettings,audioManifest}.test.ts`、`tests/e2e/{combat-presentation,no-assets,helpers}.*`、`docs/{18_*,14,README,PROGRESS}`、`package*.json` | typecheck 0；`npx vitest run` **392/392**（32 文件）；E2E **28/28**（约 4 分钟；含无素材态/低端机/减弱动效）；build 成功；`node scripts/build-combat-matrix.mjs --check` 通过；真机/听感未测（如实标注） | 🟡 已完成·自动化全绿·待用户验收；**V2.2.0**；分支 `feat/issue-1-combat-presentation`；commit 见 git log；tag **v2.2.0**（v2.1.0 / v2.0.0 保留） |
| D-20270101-02 | 01-01 11:00–11:30 | 验收+修复+发布 | **PR #2 / issue #1 验收 → V2.3.0**：①按 issue #1 全文验收；独立审计+门禁实测；②验收修复 `c105194`：主动防御特效锚点、跳过/答错防守区分（「放弃防守」+miss 提示音）、定身/封禁自动让位（不再虚假出招/给敌方状态）、待机叠播、防御失败重复 popup、Vite 忽略 `.tmp-*`；新增单测 2 项 + E2E p8；③矩阵生成器加注 all-enemies/hits 为源配置口径；④验收报告 docs/19，docs/18/15/14/README 与版本 2.3.0 更新；⑤PR GitHub 合并 `86a88f8`（PR head `c105194`） | `src/domain/rpg/animator.ts`、`src/scenes/CombatScene.ts`、`tests/unit/rpg/animator.test.ts`、`tests/e2e/combat-presentation.spec.ts`、`vite.config.ts`、`scripts/build-combat-matrix.mjs`、`docs/{18_*,19_*,15,14}`、`README.md`、`PROGRESS.md`、`package*.json`、`config/project.config.json` | typecheck 0；`npx vitest run` **394/394**（32 文件）；`npx playwright test` **29/29**（含 p8；另 Boss i 重复 2 次通过）；build 成功；矩阵 `--check` 通过；PR 合并成功 | **有条件通过·已合并发布 V2.3.0**；验收条件/未闭合项见 docs/19 §5（独立帧素材、13 被动 trigger、预结算架构、all-enemies/hits 既有差异、真机）；commit 见 git log；tag **v2.3.0**（v2.2.0/v2.1.0/v2.0.0 保留） |
| D-20270101-03 | 01-01 | 文档+需求 | **打斗特效图需求清单（豆包出图版）**：①按 223 个 fx preset 的配置与真实引用分类，输出 170 张静态关键帧需求（P0 核心 51 = 主动 28 + 敌方技能 11 + Boss 入场 12；P1 反应 27；P2 常规动作 60；P3 起手 11 + 被动 13 + 环境 8）；②53 个 `sigil` 不出图，5 个带字非 sigil 只出无字底图（封/擒/镇/定/箍，程序叠字）；③统一 512×512 PNG/RGBA 透明底、主体留白、硬边像素、朝右基准（敌方由程序镜像）、主辅色/ADD/SCREEN/NORMAL、零可读文字、单帧；逐项给触发/构图/提示词，附豆包任务段、提示词模板、自检与验收；④生成机器清单 JSON（每项完整 prompt/shape/配色/归属/目标路径）；⑤范围仅外部特效图，不含动作帧、不改代码/不接线、不声称已接入 | `docs/20_打斗特效图需求清单.md`、`docs/20_打斗特效图清单.json`、`docs/19_打斗表现体系验收报告.md`、`README.md`、`PROGRESS.md` | 清单与配置独立校验：170 项/文件 ID 唯一、优先级 P0 51/P1 27/P2 60/P3 32、分组 28/11/12/27/27/33/11/13/8、配色逐项一致；纯文档改动后本轮实测：typecheck **0**；`npx vitest run` **394/394**（32 文件）；`npm run build` 成功；`node scripts/build-combat-matrix.mjs --check` 通过；`npx playwright test` **29/29**（约 4.3 分钟）；无游戏代码/配置变更 | 🟡 **需求已定稿·待豆包出图·未接入**；commit 见 git log；无新 tag（版本仍 V2.3.0） |
| D-20270101-04 | 01-01 | 素材+代码+测试 | **豆包 170 张打斗特效图验收并接入**：①源目录 `角色创建/特效/fx/` 170 张（P0 51/P1 27/P2 60/P3 32；165 纯图形 + 5 无字底图；53 个 `sigil` 仍程序化）逐张核验命名/512×512 8-bit RGBA/透明四角/有效像素距边≥24px/无重复/单张≤218KB，并查看 P0–P3 核对图、抽检原图与实机截图后认定可用；②`assets/fx/` 170 张；`config/anims.json` + `config/combat_presentation.json` 170 个非 sigil `asset=自身ID`；`config/asset_map.json` 的 `fx` 170 项；新增 `scripts/sync-fx-art.mjs`（`npm run sync:fx`、`--check`）并串入 `npm run sync:art`；③`spawnAssetFx` 支持 5 个符环程序叠字与素材水平镜像；`CombatScene` 改为**按演出 plan 按需预加载**（队列/场景令牌/缺图回退，不一次预载 170 张）、环境主题先加载再播放；调试快照新增 fx 素材指标；④新增单测 2 项（170 张落盘/PNG 规格与接线）；E2E p1/p2 增加外部素材/加载/镜像断言，`no-assets` 改为真正拦截全部图片/音频请求并断言 0 加载/0 使用；⑤同步 docs/14/15/18/19/20、README、PROGRESS；**独立动作帧仍未交付，被动 trigger/预结算/all-enemies-hits 等未闭合项不变** | `角色创建/特效/fx/**`（170 源图）、`角色创建/参考/_核对_特效_P0..P3.png`（+`_核对_P0.png`）、`assets/fx/**`（170 运行图）、`config/{anims,combat_presentation,asset_map}.json`、`scripts/sync-fx-art.mjs`、`src/ui/combatFx.ts`、`src/scenes/CombatScene.ts`、`src/domain/rpg/animator.ts`、`src/app/debug.ts`、`tests/unit/{assetMap.test.ts,rpg/combatPresentation.test.ts}`、`tests/e2e/{combat-presentation,no-assets}.spec.ts`、`package.json`、`docs/{14,15,18,19,20,combat-fx/25-*,combat-fx/26-*}`、`README.md`、`PROGRESS.md` | 源图/运行图 170/170 文件同名同内容；技术 QC：均为 PNG 512×512 RGBA、四角透明、bbox 距四边均≥24px、无重复、单张 21,186–217,967 bytes、alpha 覆盖 6.2%–52.1%；`sync-fx-art --check` 通过；typecheck 0；Vitest **32 文件/396 项**；Playwright **29/29**（约 4.4 分钟，含真无素材回退）；build 成功且 dist/fx=170；矩阵 `--check` 通过；桌面 Chromium 实机截图/五符环叠字验证可用，**真机未测** | 🟡 **已完成·自动化全绿·待用户/真机验收**；版本仍 V2.3.0（无新 tag）；commit 见 git log |
| D-20270101-05 | 01-01 | 定稿收口+测试+文档 | **V2.3.0 定稿（表现层未闭合项收口）**：①被动 trigger 运行时：`passiveTriggers.ts` 纯类型 + `combat.ts/systems.ts` 输出 loadout/归因元数据（不改数值/事件数量顺序），`animator` `addPassiveCue` 接 13/13（5 真实事件归因 + 7「被动 · 名称」身份提示 + 紧箍儿首次施咒联动，每场首次），`animator` 反应动作补 `react-heal/react-burn` 后 28/29（`miss` 例外）；②A2 命中帧投影：结算前快照 + HP/气事件投影到每个 `sync`（`PlannedBeat.view`）、`displayedHp/lastSyncView`、字幕延后、回合回气不提前、阶段事件即使 result 也已先播、先免死再烧死仍播 ko；③P2：带盾防守 `partial-block`+护盾副层（合并飘字不叠动作/sync/flash）、afterimages 实装（full 生成；lowEnd/reduced/fast 0）、`lowEnd.durationScale=0.9` 全计划生效、背景/雾带/金尘/主题环境 tween 注册与暂停恢复（关闭可恢复、初始减弱创建即暂停）、Boss 入场 Promise 等待 + 落位还原、音效 `preloadSfx`/`playSfx` trace/`allowLazyPlay:false` + 场景热音效预热/计划前预加载/图片音频共用串行队列、`combatFx` `durationMs`+运行统计+44 单测；④`enemies.json` target/hits 事实修正（仅 `combat_presentation.enemySkills` 预留），矩阵/文档改正；⑤独立动作帧阻塞：新增 `scripts/build-action-frame-list.mjs` + `docs/21_动作帧需求清单.md` + `docs/21_动作帧清单.json`（139 动作 + 16 待机，建议 825 帧；素材未交付，保留 tween 回退）；⑥文档/证据：docs/14/15/18/18矩阵/19/20/21、README、PROGRESS 同步，E2E 新增 `combat-finalization.spec.ts` f1–f4 并扩展 p1/p2/p4/p5/p6/p7；⑦**未做**：独立动作帧素材、规则数值缺口（识破/破防/对妖/先手/紧箍联动/定风丹服用）、敌方群攻多段规则、A1b 状态级同帧、真机验收 | `src/domain/rpg/{passiveTriggers.ts,combat.ts,systems.ts,animator.ts}`、`src/scenes/CombatScene.ts`、`src/services/audio.ts`、`src/ui/combatFx.ts`、`src/app/debug.ts`、`config/anims.json`、`scripts/{build-combat-matrix,build-action-frame-list}.mjs`、`tests/unit/{rpg/{animatorFinalization,passiveTriggers,systems,combat,animator,combatPresentation},audioSfxPreload,audioManifest,combatFx,assetMap}.test.ts`、`tests/helpers/combatFxMock.ts`、`tests/e2e/{combat-presentation,combat-finalization,no-assets}.spec.ts`、`docs/{14,15,18_*,19,20,21_*,combat-fx/27-*}`、`README.md`、`PROGRESS.md` | typecheck **0**；`npm test` **36 文件/478 项**；`npx playwright test` **33/33**（约 5 分钟；f1 残影+被动提示、f2 延迟 WAV 首击无 lazy/迟到、f3 减弱、f4 命中帧投影；p1–p8/k 回归）；`npm run build` 成功（dist/fx 170）；`build-combat-matrix --check`、`sync-fx-art --check`、`build-action-frame-list --check` 通过；桌面 Chromium 截图证据可查，**真机/真实听感/真实低端机未测**；`server/app.mjs` 的既有音频 MIME 修改未并入本提交 | 🟡 **定稿完成·自动化全绿·待用户/真机验收**；commit `5376a6f`；annotated tag **`v2.3.0` 移至本提交**并推送远端（历史标签保留） |
| D-20270101-06 | 01-01 | 缺陷修复+配置+部署 | **81 关敌方阵容去重（同名怪物不再复制）**：①盘查 `config/enemies.json` 全部 81 关：旧 `count>1` 共 65 关，原 `buildEnemyUnits` 按 `${foe}${i+1}` 复制同名（如 17 黎山老母×2、18 镇元大仙×3、30 红孩儿×3、45 六耳猕猴×3）；②为全部 81 关新增显式 `foes: string[]`（首项=`foe`，长度=`count`，名称唯一且关内立绘不重复）；65 关按本关/本回目其他角色重排：17 黎山老母/观音菩萨、18 镇元大仙/清风/明月、24 金角/银角/太上老君、33 虎力/鹿力/羊力、36 灵感大王/陈关保/一秤金、45 六耳猕猴/如来佛祖/谛听、48 铁扇公主/牛魔王/玉面公主、51 九头虫/二郎神/细犬、54 黄眉怪/弥勒佛/众神、57 金毛犼/金圣宫/紫阳真人、60 青狮精/白象精/大鹏金翅雕、63 白鹿精/比丘国王/白面狐狸、74 九灵元圣/辟寒大王（犀牛精立绘）、75 犀牛精/四木禽星/井木犴、79 阿傩尊者/迦叶尊者等；本关无足够其他角色者（20 白骨精、21 黄袍怪、27 文殊菩萨、30 红孩儿、37 灵感大王、39 青牛精、42 如意真仙、55 红鳞大蟒、65 金鼻白毛老鼠精、68 灭法国王、69 豹子精、72 黄狮精、78 接引佛祖、80 通天河老鼋、81 唐太宗等）改为不重复的实际人数（多为单敌）；③修复 35/66 难以我方 **唐僧** 为敌方（与队伍重名）：35 难主敌改 **车迟国王**（human）、66 难主敌改 **金鼻白毛老鼠精**（beast 动作模板），同步 `enemy_presentation`/`level_characters`；④`enemies.ts` 按 `foes` 生成独立 unit（name/portraitKey 各自角色）并新增 `enemyLineupForNan`；`enemyCountForNan` 取阵容长度；Boss/主敌技能只注入 `enemy-<nan>-0`，同行不冒用；旧配置缺 foes 回退单主敌；`configValidation.validateEnemies` 与矩阵生成器校验 foes 一致性/唯一性；⑤`WorldMapScene` 简报改为显示实际阵容（如「本关遭遇 · 镇元大仙 / 清风 / 明月」），不再显示「镇元大仙 ×3」；⑥单测 `enemies.test` 扩到 15 项（81 关全量阵容/立绘/队伍重名审计、示例阵容、技能只挂主敌、配置校验拦截、缺 foes 回退），`assetMap.test` 检查所有 foes 立绘；E2E 新增 `f5`（17/18/20/33/60/66 阵容断言+截图），`game.spec i` 第 20 难改单敌断言；⑦矩阵重生成；**已同步源码/配置到本地 Ubuntu 虚拟机（192.168.11.59）重建并重启生产服务，数据库未覆盖（2 账号/2 存档/19 排行保留）** | `config/{enemies,enemy_presentation,level_characters}.json`、`src/config/gameConfig.ts`、`src/services/configValidation.ts`、`src/domain/rpg/enemies.ts`、`src/scenes/WorldMapScene.ts`、`scripts/build-combat-matrix.mjs`、`docs/18_打斗表现矩阵.md`、`tests/unit/{rpg/enemies.test.ts,assetMap.test.ts}`、`tests/e2e/{game.spec.ts,combat-finalization.spec.ts}`、`PROGRESS.md`、`README.md`、`docs/{14,15,18,19}` | typecheck **0**；`npm test` **36 文件/483 项**；`npx playwright test` **34/34**（新增 f5；i 更新后通过；全量约 5.2 分钟）；`npm run build` 成功；矩阵 `--check` 通过；本地 8080 与虚拟机生产服务需部署后复核（见 D 备注/最终提交）；真机未测 | 🟡 **修复完成·自动化全绿·已部署本地虚拟机**；commit 见 git log；annotated tag **`v2.3.0` 移至本提交**并同步远端 |
| D-20270101-07 | 01-01 | 功能+内容+素材+文档（**V2.4.0**） | **V2.4.0「西游法宝录」（issue #3）定稿**：①**宝物目录/考据**：`config/treasures.json` v2 共 18 条 = 17 可掉 + 1 legacy 照妖镜；五档 common 3 / fine 3 / rare 3 可掉 + 照妖镜 / epic 4 / legendary 4；属性预算 0.02/0.04/0.06/0.10/0.14、单件 ≤0.08、三槽每项封顶 0.20；照妖镜（仅李靖持用，非六耳持有）移出掉落池转旧版珍藏、45/46 由随心铁杆兵补位、人种袋/金铙（53/54）、紫金铃（56/57）；**旧版照妖镜主动效果由未接线的 `reveal` 识破改为 `debuff attackDown all-enemies 0.35×2`（敌方全体攻击 −35%，2 回合）**；逐条补全原文、底本、外观、原始功用、来历/遭遇回目与裁定（docs/22；全 18 条 approved）。②**掉落**：`config/treasure_drop_rules.json`（20%/35%/50%；权重表；首通保底；单场 1 件）；纯函数 `treasureDrop.ts`（RNG 注入；候选/校验/归一化/属性/状态函数；无隐藏倍率；极品仅地狱；莲花洞 4 件只锚 24/25）。③**存档 v4**：`progress.ts` 新档空宝物；v1/v2/v3 迁移保留进度 + 旧 9 件 + 默认前 3 件；读档不写档、失败零写入；v4 宽读（loadout 原位保槽）；`saveStore`/`account` 升 V4；`server/{progress,app}.mjs` 接受 v4 与旧 v3；云合并 owned 并集 / loadout 取较新有效 / 旧客户端 v3 PUT 不清空云端 / 新客户端不降级写 v3；排行/成就/解锁/称号不感知宝物。④**战斗**：`systems.prepareParty` 在装备/被动之后应用全队宝物属性；`CombatState` 增加 `treasureLoadout/treasureStats`；`resolvePartyAction/executeSystemAction` 拒绝未携带/未拥有；`CombatScene` 行动菜单「宝物」只列携带、无携带置灰提示、答对生效/答错消耗次数/每场重置、胜利掉落 + 结算「获得新宝物」卡（动态立绘/稀有度/来源行/自动携带或满槽未替换/原文一行；无掉落不占位；快速/减弱照常判定；失败/逃跑零写入）；`extraEffects` 复用既有引擎（火尖枪灼烧、蟠龙拐杖护法、阴阳二气瓶强控+火伤等）；旧版照妖镜为可生效的减攻（敌方全体攻击 −35%，2 回合）。⑤**图鉴/修行**：`CodexScene` 顶层页签「八十一难图鉴 / 西游法宝录」；`treasureCodex.ts` 4×2=8 卡/页、筛选、3 槽宝物栏、详情、18 件 128×128×10 帧 9fps 真循环（减弱动效首帧、离屏销毁）、未获得可看详情、旧版照妖镜不计入 17 分母；修行「宝物」卡真实携带状态 + 跳转；原 6×2 关卡图鉴保持。⑥**固定题卷**：`combatQuestionLayout.ts` + `questionPanel.ts` + `CombatScene`；默认 x 340..940 / y 130..680；2×2→4 行列表→可滚动、不截断；作答即锁；答对/答错/跳过 180–240ms 盖章（减弱/快速即时）；打开隐藏行动菜单/暂停字幕/收拢单位，关闭恢复；Esc 语义与 A–D/1–4 保持；旧头顶文案清除；题库/判定/计分/评级/存档规则不变。⑦**表现/音效**：四体系 50 条（宝物 18；active 37 / passive 13）；新 9 件宝物唯一 `burst.fx`（程序化 shape）+ sigil + `sig-<id>`；`combatSfx` 99→108；外部图 170 + 程序化 71（62 sigil + 9 FX）；矩阵 601 行（50/18/37/13/108/170+9；burst.fx 48/48、burst.sfx 48/48、专属 fx 120/120、sigil 60/60、FX 引用 241、SFX 引用 132；SHA `84f62d32…`）；WAV 全体 SHA `6786a16a…5c9caca`。⑧**素材**：18 件序列帧 `assets/treasures/*.png`、`generate-treasure-art.mjs`、`validate-treasure-art.mjs`（`validate:treasure-art` 接入 prebuild，18/18、validator 0 错误 / exit 0）、`asset_map.treasureAnimations` 18、docs/23、联系表。⑨**配置校验**：`validateTreasures` / `validateTreasureDropRules` / `validateTreasureAnimations`（18 件/五档/旧 9 件/锚点双向一致/莲花洞白名单/legacy 仅照妖镜/来源必填；规则范围/权重行 100/上限 1）。⑩**测试台/文档**：`device-portal.html` V2.4（8 预设：`fresh-v4` 清档空宝物、`treasures-v4` 宝物试玩 + 6 个 v3 旧档迁移；22 项清单新增 19–22；存档 v4 摘要 / 原位保槽清洗 / v1→v2→v3→v4 迁移预览）；`serve-device.mjs` 8/22；docs/14 §十二、docs/15（22 项、存档 v4 速览、全链路记录表）、docs/18 设计 V2.4 扩展 + 矩阵、docs/22/23/24/25、README、PROGRESS；`tests/api/httpSecurity` fixture 8/22。**未做/未测**：真机触控全链路、序列帧真机观感/帧率/内存、108 条战斗音效人工听感、题卷真机触控/长文滚动/印章观感、真实低端机自动降级、双真机账号合并；独立角色动作帧仍未交付（docs/21）；规则数值缺口与敌方群攻/多段规则未做；宝物不做交易/抽卡/碎片/升星/合成/商店；既有 AI 音频授权仍「待复核」 | 配置：`config/{treasures,treasure_drop_rules,asset_map,combat_presentation,audio_manifest,project,enemies,enemy_presentation,level_characters}.json`；领域/服务：`src/config/gameConfig.ts`、`src/domain/rpg/{treasureDrop,treasureMeta,progress,systems,combat}.ts`、`src/services/{configValidation,saveStore,account,assetMap}.ts`、`server/{progress,app}.mjs`、`src/app/{debug,sceneData}.ts`；UI/场景：`src/ui/{treasureCodex,questionPanel,combatQuestionLayout}.ts`、`src/scenes/{CodexScene,CombatScene,TrainingScene}.ts`；素材：`assets/treasures/*.png`（18）、`assets/audio/combat/sig-*.wav`（+9）、`docs/treasure-art/`；脚本：`scripts/{generate-treasure-art,validate-treasure-art,generate-combat-sfx,build-combat-matrix,sync-fx-art}.mjs`、`scripts/{device-portal.html,serve-device.mjs}`；测试：`tests/unit/rpg/{treasureDrop,treasureMeta,progress,systems,combat,animator,combatPresentation}.test.ts`、`tests/unit/{configValidation,saveStore,accountService,questionPanel,audioManifest,assetMap,codex,skills,quiz,...}.test.ts`、`tests/api/*`、`tests/e2e/{treasure,question-panel?,game,combat-presentation,combat-finalization,frame,no-assets,account,ranking}.spec.ts`、`tests/e2e/presets.ts`；文档：`docs/{22,23,24,25,14,15,18_打斗表现体系设计,18_打斗表现矩阵,README,PROGRESS}`；`package*.json` | **门禁实测（见 [docs/25](docs/25_V2.4宝物与题卷验收报告.md) §3）**：`tsc --noEmit` **0 错误**；Vitest **41 文件 / 673 项全部通过**（单测 32/513 + API 9/160）；`npm run build` **成功**（prebuild 题库 + `validate-treasure-art` 18/18；vite 83 modules / 2.76s）；E2E **55/55 通过（11.1 分钟 / 667.9s，最终冻结树；9 文件 = 原 34 + 新 21；pre-fix 54 passed / 1 failed 仅 t6c 测试侧断言）**；`validate:treasure-art` 18/18；矩阵 `--check` 通过（50/18/37/13/108/170+9；601 行；SHA `84f62d32…`）；`generate:combat-sfx` 108/108 幂等（全体 SHA `6786a16a…5c9caca`）；`sync-fx-art --check` 通过；`build-action-frame-list --check` 通过；`sync:art` 通过（`asset_map` 前后一致、`treasureAnimations` 18 条保留）；截图 33 张（`docs/treasure-codex/` 19 + `docs/combat-quiz/` 14）；portal 只读自检通过（8 预设 / 22 项 / v4 摘要 / v3 迁移预览 / 原位保槽）；`treasures-v4` 经服务端 `parseSaveV4`/`computeDerived` 校验自洽（Lv.5 / unlocked 11 / honor 30 / owned 6 / loadout 3）。**验收中真实缺陷 B1–B6 已修复并复验（docs/25 §7；B1 长题干/长选项渲染行距溢出为 Major，修复后由 `question.textFit` 断言（overflow=false；Q0349 B top=347/bottom=517/card 337..527，D top=535；Q1431 A 379.5..502.5/card 369..513）+ 截图目视复核），测试侧问题见 §7.3；真机全部「未测」（docs/25 §8）** | 🟡 **已完成·自动化门禁全绿（docs/25 §3：typecheck 0 / Vitest 41/673 / build / E2E 55/55 11.1m（667.9s） / 矩阵·音效·素材·sync）·待用户/真机验收**；版本 **2.4.0**；分支 `feat/issue-3-treasure-codex`；commit / tag `v2.4.0` 以 lead 最终 git 为准（历史 v2.3.0/v2.2.0/v2.1.0/v2.0.0 保留） |

**下一条记录模板（复制使用）**：

```markdown
| D-YYYYMMDD-NN | MM-DD | 功能/修复/素材/文档/配置 | 定稿内容（改了什么、为什么、影响范围） | 涉及文件 | 门禁结果/截图/真机 | 🟡 待验收 或 ✅ 已验收；commit `xxxxxxx`；tag |
```

---

## 7. 复验与运行

```bash
npm install
npm run dev            # 开发（predev 自动发布题库）
npm test               # 单测 + API 测试（pretest 自动发布题库；V2.4：41 文件 / 673 项 = 单测 32/513 + API 9/160；历史 V2.3 为 36 文件 / 483 项）
npm run build          # 生产构建（prebuild 自动发布题库并执行 npm run validate:treasure-art）
npx playwright test    # Playwright E2E（自起 API 4195 + Web 4196 + 临时库；V2.4：55/55 通过（11.1 分钟 / 667.9s，最终冻结树），9 文件 = 原 34 + 新 21；历史 V2.3 为 34 条）
npm run matrix:combat  # 生成《打斗表现矩阵》docs/18_打斗表现矩阵.md（-- --check 仅校验；V2.4：50/18/37/13/108/170+9，601 行）
node scripts/build-action-frame-list.mjs --check  # 校验 docs/21 动作帧需求清单（--check 只校验；改 anims 后去掉 --check 重新生成）
npm run generate:combat-sfx  # 重新合成 108 条原创战斗音效 WAV（99 + 9 条宝物签名音；确定性、幂等）
npm run validate:treasure-art # 校验 18 件宝物序列帧（1280×128 / 10 帧 / RGBA；已接入 prebuild）
npm run sync:art       # 角色/背景 + 特效图同步（串联 sync-fx-art；保留 asset_map.treasureAnimations）
npm run sync:fx        # 特效图同步与校验：角色创建/特效/fx → assets/fx + preset.asset/asset_map.fx（--check 只校验；仅对有 asset 的 preset 校验源图）
npm run test:device    # 构建 + 真机测试服务器 8080（8 预设 / 22 项；含 /test 与账号/排行 API）
npm run serve          # 正式服务：dist + 账号/排行 API（8080，无 /test；Node ≥ 24）
npm run serve:device   # 只启动已有 dist 的 8080 真机服务（含 /test 与 API）
npm run account:admin -- list   # 账号维护：reset-password <用户名> / delete <用户名> --yes
git log --oneline -1 && git tag    # 当前版本：v2.4.0（提交 / tag 以 lead 最终 git 为准；历史 v2.3.0 / v2.2.0 / v2.1.0 / v2.0.0 保留）
```

> 账号/排行相关命令与数据：默认数据库 `server-data/xixing.sqlite`（不提交）；Vite 开发需把 `/api` 代理到已含 API 的服务（`XIXING_API_ORIGIN`，默认 `127.0.0.1:8080`）；正式/真机服务默认不要同时写同一个库。详见 docs/17。

---

## 8. 交付物索引

- 进度台账：本文件 `PROGRESS.md`
- 设计/实现/测试：[docs/11 横屏重设计方案](docs/11_横屏回合制重设计方案.md) · [docs/14 实现说明](docs/14_横屏回合制实现说明.md) · [docs/15 真机测试指南](docs/15_横屏回合制真机测试指南.md) · [docs/16 角色立绘需求清单](docs/16_角色立绘需求清单.md) · [docs/17 用户与排名系统说明](docs/17_用户与排名系统说明.md) · [docs/18 打斗表现体系设计](docs/18_打斗表现体系设计.md) · [docs/18 打斗表现矩阵](docs/18_打斗表现矩阵.md) · [docs/19 打斗表现体系验收报告](docs/19_打斗表现体系验收报告.md) · [docs/20 打斗特效图需求清单](docs/20_打斗特效图需求清单.md)（配套 [JSON 清单](docs/20_打斗特效图清单.json)） · [docs/21 动作帧需求清单](docs/21_动作帧需求清单.md)（配套 [JSON 清单](docs/21_动作帧清单.json)） · [docs/22 宝物考据台账](docs/22_宝物考据台账.md) · [docs/23 宝物美术任务书](docs/23_宝物美术任务书.md) · [docs/24 宝物系统与题卷设计说明](docs/24_宝物系统与题卷设计说明.md) · [docs/25 V2.4 宝物与题卷验收报告](docs/25_V2.4宝物与题卷验收报告.md) · [docs/12 题库优化说明](docs/12_题库优化说明.md) · [README.md](README.md)
- 测试：`tests/unit/rpg/*`（含 `treasureDrop` / `treasureMeta` / `progress` / `systems` / `combat` / `animator` / `combatPresentation` 等）、`tests/unit/*`（含 `questionPanel` / `configValidation` / `accountService` / `saveStore` / `fxSettings` / `audioSfxPreload` / `combatFx` 等）、`tests/helpers/combatFxMock.ts`、`tests/api/*`（9 文件）、`tests/e2e/*`（V2.4：原 34 条回归 + `treasure.spec.ts` t1–t7 + 题卷用例等，最终条数以 docs/25 为准）
- 关键配置：`config/{project.config,combat_rules,anims,combat_presentation,enemy_presentation,enemies,skills_rpg,equipment,treasures,treasure_drop_rules,divine_arts,party,audio_manifest,asset_map,level_characters}.json`
- 账号/排行实现：`server/**`（Node 内置 SQLite 服务）、`src/services/account.ts`、`src/services/saveStore.ts`、`src/ui/accountDialog.{ts,css}`、`src/scenes/RankingScene.ts`、`scripts/account-admin.mjs`
- 素材：`assets/chars`（131 立绘）· `assets/scenes/level`（81 关卡背景）· `assets/scenes`（地点/页面）· `assets/audio`（既有 53 + 战斗 **108** WAV）· **`assets/treasures`（18 件序列帧 PNG）** · `assets/fx`（170 外部特效图）· 源目录 `角色创建/`、`音乐/`、`docs/treasure-art/`（预览联系表）
- 测试台/验收：`scripts/device-portal.html`（V2.4：8 预设 / 22 项 / v4 摘要与迁移预览）· `scripts/serve-device.mjs`（`PORTAL_PRESET_COUNT=8`、`PORTAL_CHECKLIST_COUNT=22`）· `docs/25`（最终门禁 / 截图 / 未测项 / 真机结果记录）· `docs/15`（22 项 + 全链路记录表）
- 宝物/题卷新增文件：`config/{treasures,treasure_drop_rules}.json`、`src/domain/rpg/{treasureDrop,treasureMeta}.ts`、`src/ui/{treasureCodex,questionPanel,combatQuestionLayout}.ts`、`src/services/{configValidation,saveStore,account,assetMap}.ts`、`server/{progress,app}.mjs`、`scripts/{generate,validate}-treasure-art.mjs`、`docs/{22,23,24,25}`
- 运行数据：`server-data/xixing.sqlite`（不进 Git，备份见 docs/17）
- 历史归档：`legacy/v0.2.0-qa/`

---

## 9. 本文件更新记录

| 版本 | 日期 | 说明 |
| --- | --- | --- |
| v1 | 2026-12-30 夜 | 初版：V2.0 交付、反馈 1–7 闭环、审核标准 |
| v2 | 2026-12-31 22:50 | 规范化重写：新增「当前进度快照」「功能总表」「素材状态」「定稿变更记录（D 编号）」与「定稿记录 SOP/模板」；同步 130 立绘、其他人物展示、仅剩十八公、178 测试、13 E2E |
| v3 | 2026-12-31 23:00 | 豆包补齐十八公 → 131 立绘零缺口；「其他人物」上限 5（第 52 难五树精全显）；追加 D-20261231-06；剩余事项仅真机未测与待审核项 |
| v4 | 2026-12-31 23:55 | V2.1.0：加入服务器账号 + 云存档 + 西行榜（总榜+单关榜）；更新门禁为 360 单测/API 测试、21 E2E；新增 docs/17、账号/排行真机未测项与 D-20261231-07；版本/标签升 v2.1.0（v2.0.0 保留） |
| v5 | 2027-01-01 | V2.2.0：完成 issue #1 打斗表现体系（动作/技能特效/受击反应/音效/场景主题/降级/素材回退）；更新门禁为 392 单测、28 E2E、矩阵校验；新增 docs/18 设计+矩阵、真机未测项与 D-20270101-01；版本/标签升 v2.2.0（v2.1.0 / v2.0.0 保留） |
| v6 | 2027-01-01 | V2.3.0 验收发布：PR #2（issue #1 打斗表现体系）验收合并；验收修复 c105194（主动防御锚点/跳过区分/定身封禁让位/待机叠播/重复 popup/Vite 忽略 tmp）；门禁 394 单测/29 E2E/矩阵/build；新增 docs/19 验收报告与未闭合项；版本/标签升 v2.3.0（历史标签保留） |
| v7 | 2027-01-01 | V2.3.0 验收后续：定稿 docs/20《打斗特效图需求清单（豆包出图版）》+ 机器 JSON——170 张（P0 51/P1 27/P2 60/P3 32；53 sigil 代码绘制、5 张无字底图），附规格/提示词/验收；更新 docs/19 未闭合项与 README；明确尚未出图/未接入、不含动作帧；版本仍 V2.3.0 |
| v8 | 2027-01-01 | V2.3.0 后续：豆包 170 张外部特效图逐张核验并接入（`assets/fx/`、preset.asset、`asset_map.fx`，53 sigil 仍程序化）；实现按演出按需加载、敌方/Boss 镜像、5 符环叠字、缺图回退；新增 2 项单测（396）并扩展 p1/p2 与真无素材 E2E；更新 docs/14/15/18/19/20/README 与证据；独立动作帧及被动 trigger/预结算等仍未闭合 |
| v9 | 2027-01-01 | **V2.3.0 定稿**：被动 trigger 13/13 运行时（5 事件归因 + 7 身份提示 + 紧箍儿联动）、反应动作 28/29、A2 命中帧投影、带盾防守 `partial-block`+护盾副层、残影/低端 durationScale/环境暂停恢复/Boss 入场等待/音效预加载无迟到/combatFx 单测与运行指标；新增 docs/21 动作帧需求清单、E2E f1–f4；门禁 36 文件/478 单测、33 E2E；`enemies.json` target/hits 口径改正；独立动作帧/规则数值缺口/真机仍未闭合；tag `v2.3.0` 移至定稿提交 |
| v10 | 2027-01-01 | **V2.3.0 定稿追加修复（敌方阵容去重）**：81 关新增不重复 `foes` 阵容（65 关同名复制全部消除；17 黎山老母/观音菩萨、18 镇元大仙/清风/明月、33 虎力/鹿力/羊力、60 青狮/白象/大鹏等；无足够其他角色的关卡改单敌）；35/66 难不再以队伍唐僧为敌方（车迟国王/金鼻白毛老鼠精）；Boss 技能只挂主敌；舆图简报显示实际阵容；门禁 36 文件/483 单测、34 E2E；同步重建并部署本地 Ubuntu 虚拟机生产服务（192.168.11.59，数据保留）；D-20270101-06 |
| v11 | 2027-01-01 | **V2.4.0「西游法宝录」（issue #3）**：18 件宝物（17 可掉 + 旧版照妖镜；照妖镜主动效果改为 `attackDown` 全体 0.35×2）/ 五档 / 3 槽携带 / 首通保底掉落 / 战斗属性与使用 / 结算「获得新宝物」卡；图鉴顶层页签「西游法宝录」（4×2 动态序列帧、筛选、详情、3 槽宝物栏）；固定题卷（固定 600×550、不截断、作答即锁、盖章）；存档 v4（新档空宝物、v1/v2/v3 迁移旧 9 件 + 默认前 3 件、云合并 owned 并集 / loadout 较新 / 旧客户端保护 / 不降级）；表现与音效扩为四体系 50 条（宝物 18）/ `combatSfx` 108 / 外部图 170 + 程序化 71；18 件序列帧 + `validate:treasure-art` 接入 prebuild；测试台 8 预设 / 22 项；docs/22–25 落盘；D-20270101-07。**门禁：typecheck 0、Vitest 41 文件/673 项、build 成功、E2E 55/55 通过（11.1 分钟 / 667.9s，最终冻结树；B1 修复后复验见 docs/25 §3.2）、矩阵/音效/素材/sync 通过；截图 33 张；真机全部「未测」**；验收修复 B1（长题干渲染行距溢出）等见 docs/25 §7 |
