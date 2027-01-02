# 项目进度文档 · 《西行问道》

> **文档定位**：本文件是《西行问道》**唯一的项目进度台账**。
> **维护约定（定稿记录规则）**：凡是**已定稿落地**的修改（代码、配置、素材、文档的最终改动），都必须按以下 SOP 记录，**未定稿的尝试不写入**：
> 1. 改完并跑完四门禁：`npm run typecheck` / `npm test` / `npm run build` / `npx playwright test`（素材类改动再加 `npm run sync:art` 校验）；
> 2. 更新本文件 **§1 当前进度快照**（门禁数字、素材数字、待办状态）；
> 3. 在 **§6 定稿变更记录** 追加一行（编号 `D-YYYYMMDD-NN`，含定稿内容 / 涉及文件 / 验证 / 状态 / commit）；
> 4. 涉及素材或内容缺口时同步 `docs/16_角色立绘需求清单.md`；涉及真机项时同步 `docs/15_横屏回合制真机测试指南.md`；
> 5. `git add -A && git commit`，重大节点移动/新增 tag（当前关键版本：`v2.3.0`；历史存档 `v2.2.0`、`v2.1.0`、`v2.0.0` 保留不动）。
>
> 状态图例：✅ 已完成·已验收（用户/真机确认）｜ 🟡 已完成·自动化全绿·待用户验收 ｜ ⚠️ 已启用/使用中但待内容审核 ｜ ⏳ 待办/未测 ｜ ❓ 待用户定夺。
>
> 文档版本：v11（V2.4.0 技能系统定稿）｜ 最近更新：2027-01-02

---

## 1. 当前进度快照（截至 2027-01-02 / V2.4.0）

| 项 | 当前值 |
| --- | --- |
| 版本号 | **V2.4.0**（`package.json`、`package-lock.json`、`config/project.config.json` 均为 `2.4.0`；主菜单显示 v2.4.0）；V2.3.0 / V2.2.0 / V2.1.0 / V2.0 存档标签保留 |
| 形态 | 1280×720 横屏回合制 RPG（竖屏提示旋转）；v0.2.0 竖屏问答版已归档 `legacy/v0.2.0-qa/` |
| 版本存档 | 当前 **V2.4.0 技能系统定稿**（issue #4，D-20270102-01，分支 `feat/issue-4-skill-system`；commit 见本分支顶端（tag 随合并定稿））；上一节点 **V2.3.0 定稿**（PR #2 → 特效图接入 → 表现层收口 → 敌方阵容去重，D-20270101-06）；历史 **`v2.3.0`**、**`v2.2.0`**、**`v2.1.0`**、**`v2.0.0`** 标签保留 |
| 存档口径 | 存档 v3：key `xixing_wendao_save_v1`、`schemaVersion: 3`、v1→v2→v3 迁移、失败零写入 |
| 自动化门禁 | typecheck **0 错** ｜ `npm test`（即 `vitest run`）**574/574**（43 个文件，含 `tests/api` 128 条；V2.4 技能系统新增 clones / enemyAiBoss / forms / passivesM1 / skillCooldowns / skillTargets / statusControl 等 91 条）｜ `npm run build` 成功 ｜ `npx playwright test` **44/44**（原 34 条 + 技能系统 `skill-system.spec.ts` s1–s10；独立 API 4195 / Web 4196 + 临时 DB）｜ `node scripts/build-combat-matrix.mjs --check` 通过 ｜ `node scripts/build-action-frame-list.mjs --check` 通过 ｜ ⚠️ `node scripts/sync-fx-art.mjs --check` **锁定数过时**（V2.3 锁 170，现 257 张含 89 张程序化占位图；已知非门禁项，见 §6 D-20270102-01） |
| 真机测试服务 | `npm run test:device` / `serve:device` → 8080（`/test` 测试台：6 横屏预设 + 18 项清单）；同一 `createApp` 同时提供账号/排行 API 与静态 dist；本机 `http://127.0.0.1:8080/`；局域网 `http://<电脑IP>:8080/` |
| 用户系统 | **服务器账号 + 云存档 + 可选游客**：注册/登录/退出/改昵称/上榜开关/改密/注销；`GET /api/auth/session` 恢复会话；游客档与原 key 保留，登录后可选择并入；账号缓存独立；合并只增不减；离线仍可游客游玩；账号弹层（原生 dialog）+ 主菜单入口（印章头像/昵称/同步状态点） |
| 排名系统 | **西行榜**：总榜（荣誉→总星→通关难度，三项相同并列）+ 单关榜（星数→服务器达成时间）；每页 10 条、9×9 选关盘、难度三段、自己名次；仅同步到服务器的上榜账号；游客可看榜不可上榜；关闭上榜即从两榜消失 |
| 服务端 | Node ≥ 24，内置 `node:http` / `node:crypto` / `node:sqlite`，无新增 npm 依赖；默认数据 `server-data/xixing.sqlite`（已 gitignore）；`npm run serve`（正式，无 /test）/ `serve:device`（含测试台）；`npm run account:admin` 维护 CLI |
| 角色立绘 | **131 张**透明底抠图立绘（120 个角色目录；`assets/chars/`；`asset_map.characters` 131 键，38 条别名）——**角色全齐，零缺口**（豆包 12-31 22:41 补齐最后 1 个「十八公」） |
| 关卡背景 | **81 张**每关专属横屏背景（1280×720，`assets/scenes/level/level_01..81.png`，`asset_map` 的 `level:1..81`）+ 8 张地点场景回退（`battle:1..8`）+ 程序化底 |
| 题库 | 精编源 `data/questions_curated.json` 2916 题（81 关 × 36；题池 基础 9 / 困难 12 / 地狱 15）；运行库 `data/questions_expanded.json` 由 `npm run generate:questions` 确定性发布；旧 1458 题只读保留；哈希见 docs/14 §九 |
| 音频 | 9 首 BGM + 38 帧音效精灵 + 16 条 Boss 专属音效 + **V2.2 99 条原创战斗音效 `combatSfx`**（`assets/audio/combat/*.wav`；`assets/audio/` 共 152 文件）；三轨开关 UI 在主菜单「音」；VO 无素材；既有 AI 音频**授权「待复核」**，新战斗音效 `combatLicense` 标注程序化原创 |
| 打斗表现（V2.2/V2.3 及后续） | **issue #1 打斗表现体系（PR #2）+ V2.3.0 定稿**：我方 5 人 60 个独立 motion + 11 种族 77 个敌方模板 motion + 2 个共享反应短动作；连对 1–4 段位递进；41 条四体系（active 28 / passive 13）+ 11 敌方技能 + 12 Boss 入场逐条「动作/特效/音效/命中帧」；29 种受击/状态反应（28 有动作，`miss` 例外）；8 场景主题环境层；99 条原创战斗音效；`docs/18` 设计 + 矩阵。**定稿收口**：13 条被动 trigger 运行时接线（5 事件归因 + 7「被动 · 名称」身份提示 + 紧箍儿首次施咒联动，每场首次）、A2 命中帧投影（`PlannedBeat.view`/`displayedHp`，免死先归零后复活）、带盾防守 `partial-block`+护盾副层、残影实装、低端 `durationScale` 生效、背景/雾带/金尘/主题环境暂停恢复、Boss 入场等待入场完成、音效预热+预加载（`preloadSfx`/`sfxTrace`/无迟到）、`combatFx` 44 项单测与运行指标；**外部特效图 170 张已接入**。⚠️ 仍保留：独立动作帧未交付（docs/21 需求清单）、规则数值缺口另行立项、敌方 `all-enemies/hits` 仅表现配置预留（引擎单体单段）、A2 非 A1b 状态级同帧、真机未测；详见 docs/19 §5/§8 |
| 外部特效图（V2.3.0 后续） | **交付并接入 170/170**：豆包批次 `角色创建/特效/fx/`（**P0 51 / P1 27 / P2 60 / P3 32**；165 纯图形 + 5 张无字底图）→ `assets/fx/`；170 个非 sigil preset 设置 `asset`，`asset_map.fx` 170 项，**53 个 sigil 仍程序化**。技术/视觉核验通过；`spawnAssetFx` 支持符环叠字与敌方/Boss 水平镜像；`CombatScene` 按演出按需加载（不一次预载 170 张），缺图/失败回退程序化。详见 §6 D-20270101-04 与 docs/20 §8 |
| 四体系 | 技能 20 / 装备·道具 13 / 法宝 9 / 神通 9 = 51 条（全部 `approved` 生效，出处回目已填）；**V2.4 技能系统（issue #4）**：技能册按 招式/变化/口诵/分身/装备护持 分组（气耗/冷却/次数/目标类型 + 禁用原因）、七十二变 5 形态 + 三十六变 2 形态（入形换普攻/属性/形态招式/收法回常身）、毫毛分身追加攻击、唐僧口诵三技（紧箍咒仅对悟空）、白龙马 6 技；80 条敌方技能（weight 加权 AI + 范围技 + 敌技预警）与 13 个 Boss 阶段（含心魔；跨阶段致命留 1 血）；战斗数值/公式不改 |
| 敌方 | 81 关配置 + 12 个 Boss 专属机制（`config/enemies.json`，全部 `approved`） |
| 队伍 | 唐僧（全程，第 1 难起）/ 孙悟空（第 8 难收服 → 第 9 难起在队）/ 白龙马（第 9 难收服 → 第 10 难起在队）/ 猪八戒（第 12 难收服 → 第 13 难起在队）/ 沙僧（第 16 难收服 → 第 17 难起在队）；等级 1–50 |
| 测试台/文档 | `docs/14` 实现说明（含 §十一 V2.2）、`docs/15` 真机指南（18 项，V2.3 定稿变更块）、`docs/16` 素材同步与缺失清单、`docs/17` 用户与排名系统说明、`docs/18` 打斗表现体系设计 + 矩阵、**`docs/19` issue #1 / PR #2 验收报告（含 §8 V2.3 定稿补充）**、**`docs/20` 打斗特效图需求清单（已交付并接入）+ 配套 JSON**、**`docs/21` 动作帧需求清单（需求定稿，素材未交付）+ 配套 JSON**、`docs/11` 重设计方案、`docs/12` 题库说明、`README.md` |

**一句话结论**：**V2.4.0 技能系统（issue #4）定稿完成**：20 主动技（技能册分组 + 气耗/冷却/次数/目标口径）、七十二变 5 形态与三十六变 2 形态、毫毛分身、唐僧口诵三技、白龙马 6 技、80 条敌方技能与 13 个 Boss 阶段（跨阶段致命留 1 血）全部落地；战斗数值/规则不改。门禁：typecheck 0 / **43 文件·574 单测** / **44 E2E**（新增 s1–s10）/ build / 矩阵 `--check` 全绿。**缺口（如实）**：89 张敌技/形态/技能 fx 为程序化占位图（正式美术未交付）；`sync-fx-art.mjs --check` 锁定数过时（非门禁）；真机未测。详见 §6 D-20270102-01 与 docs/22。

**V2.3.0 回顾**：V2.3.0 定稿完成。PR #2 验收合并（`86a88f8`）后接入豆包 170 张打斗特效图（`a0392a7`），完成表现层收口（`5376a6f`）：13 条被动 trigger 运行时接线（5 事件归因 + 7「被动 · 名称」身份提示 + 紧箍儿联动）、反应动作 28/29、A2 命中帧投影（反击/灼烧/免死按时刻显示；非 A1b 状态级同帧）、带盾防守 `partial-block`+护盾副层、残影/低端 `durationScale`/环境暂停恢复/Boss 入场等待/音效预加载无迟到/`combatFx` 单测与运行指标；新增 docs/21 动作帧需求清单。**2027-01-01 追加修复**：81 关敌方阵容全量去重（`foes` 明列不同角色；65 关原同名复制全部消除；35/66 难去除与队伍重名；Boss 技能只挂主敌；舆图简报显示实际阵容），并已重新部署本地虚拟机生产服务。门禁：typecheck 0 / **36 文件·483 单测** / **34 E2E** / build / 矩阵 / `sync-fx-art --check` / `build-action-frame-list --check` 全绿。**仍不计为已实现**：独立动作帧素材未交付（需求已定稿）、规则数值缺口（火眼金睛识破/钉钯破防/宝杖对妖/觔斗先手/紧箍儿数值联动/定风丹服用语义）、敌方 `all-enemies/hits` 仅表现配置预留（引擎单体单段）、真实低端机/真机听感观感未测；详见 §4 与 docs/19 §5/§8。

---

## 2. 功能进度总表

### 2.1 已完成·自动化全绿·待用户验收（V2.0–V2.3 本轮交付）

| 模块 | 内容 | 验证 |
| --- | --- | --- |
| **打斗表现体系（V2.2 · issue #1；V2.3.0 定稿）** | 我方 5 人独立动作 + 连对 1–4 段位；敌方 11 种族模板；四体系 41 条（active 28 独立签名/专属特效 + passive 13 运行时 trigger）、11 敌方技能、12 Boss 入场；29 种受击/状态反应（28 有动作，`miss` 例外）；8 场景主题环境层；A2 命中帧投影/镜头/安全区；快速战斗/减弱动效/低端机/无素材回退；99 条原创战斗音效（预热+预加载无迟到）；**170 张外部特效图接入**；残影/低端时长/环境暂停/Boss 入场等待/`combatFx` 单测与运行指标；**81 关敌方阵容去重**（`foes` 明列不同角色、同名/同立绘不重复、Boss 技能只挂主敌；35/66 难不再以我方唐僧为敌方）；《打斗表现矩阵》。**仍保留**：独立动作帧未交付（docs/21 需求清单）、规则数值缺口、敌方群攻/多段仅表现配置预留、真机未测 | animator 20、animatorFinalization 9、passiveTriggers 10、combatPresentation 7、assetMap 10、fxSettings 3、audioManifest 15、audioSfxPreload 17、combatFx 44、systems 25、enemies 15；E2E p1–p8/k + f1–f5（34 条）；`build-combat-matrix --check`、`sync-fx-art.mjs --check`、`build-action-frame-list --check`；`docs/18`、`docs/19`、`docs/20`、`docs/21` |
| 横屏全场景 | 主菜单 / 西行舆图长卷（81 节点八程、四态、简报、三档难度、终章卡）/ 问心破劫战斗 / 修行（四体系目录+荣誉）/ 图鉴（6×2 分页+详情）；竖屏旋转提示 `#rotate-hint` | E2E a/b/c/h；mapLayout 单测 |
| 回合制战斗核心 | 1 题判定；连对 1.0/1.25/1.5/2.0；答错落空反击；防守判定减伤 60%；连对≥3 完美格挡；胜利=敌全灭、失败=唐僧倒地零写入可重试；评价 1–5★ 只影响奖励；快速战斗；结算「返回世界地图 / 再战一次 / 开始下一关挑战→」（失败无下一关） | combat.test 15 条；E2E d/e/f/i/k |
| 节奏比例制 | 每答对伤害 = 敌方最大气血 × 1/(3×初始队伍人数×roundsFactor) × 连对 × 攻击增益（普通关全对 3 回合击杀；Boss roundsFactor 1.5≈4.5 回合）；敌方每击 = 目标最大气血 × 12% × 难度；答错反击 = 自身最大气血 × 8% × 难度 | combat.test 用例；E2E d/f/i |
| 题池去重 | 按（难+难度+行动标签）分组；答对同关不再出现、答错放回可重复；标签池尽→整池未答题；全对才重置重洗；避免连续同题 | combat.test、actionTags.test；E2E d/g |
| 四体系执行 | 技能耗气（错题 20% 折耗）；法宝/道具/每场限次（错也耗）；神通答错被打断按普攻；被动聚合；免死；识破计数；装备/道具；敌方技能（伤害/元素/灼烧/控制/封禁） | systems.test、enemies.test；E2E g（袈裟护体全队护盾） |
| 队伍时间线 | 收服关不含被收服者：第 1–8 难仅唐僧（第 8 难两界山 solo 对孙悟空）；第 9 难 唐僧+悟空（对白龙马）；第 10–12 难 +白龙马（第 12 难对猪八戒）；第 13–16 难 +猪八戒（第 16 难对沙僧）；第 17 难起 5 人 | combat.test 入队用例；E2E c/g/i |
| 81 难敌方/Boss | `enemies.json` 81 关全量（主敌 foe / **不重复阵容 foes** / 数量=阵容长度 / 属性/元素/弱点/机制/出处）；12 Boss 机制；Boss 关「妖王临世」BGM + 专属登场/咆哮音效；修复 1 心魔、3 刘洪、7 老虎、61 白象精、62 大鹏金翅雕；**2027-01-01 全量盘查去重**：65 关原 `count>1` 复制同名敌人全部改为本关不同角色或单敌（17 黎山老母+观音菩萨、18 镇元大仙+清风+明月、33 虎力/鹿力/羊力、60 青狮/白象/大鹏等；无足够其他角色者如 20 白骨精/30 红孩儿/42 如意真仙改单敌）；35 难主敌改车迟国王、66 难改金鼻白毛老鼠精（消除与队伍唐僧重名）；主敌技能只挂 `foes[0]` | enemies.test 15 条（含 81 关全量阵容/立绘/队伍重名审计与校验拦截）；E2E i、f5（17/18/20/33/60/66 阵容断言）；矩阵重生成；截图第 1/18/30 难 |
| 题库与 actionTag | 精编 2916 题；原生 actionTag 优先、未标注时关键词→稳定哈希确定性推导（候选口径）；题池 9/12/15 | questionBank/actionTags 测试 |
| 动画与表现 | **V2.2 起**：统一时间轴/状态机按 beat 驱动；5 人独立动作 + 连对 1–4 段位 + 敌方 11 种族模板 + Boss 专属入场；41 条四体系/13 被动 trigger 运行时 + 11 敌方技能 + 12 Boss 逐条映射；29 种受击/状态反应（28 有动作）；8 场景主题环境层；A2 命中帧投影/镜头/安全区；快速战斗/减弱动效/低端机/无素材回退；保留无卡框立绘、影子/名牌/血条、背景 Ken Burns/雾带/金尘。**V2.3 定稿**：防御特效锚点/跳过区分/自动让位/待机叠播/重复 popup；170 张外部特效图按需加载 + 敌方/Boss 镜像 + 符环叠字；被动 trigger 提示（5 事件归因 + 7 身份提示 + 紧箍儿联动）、残影/低端 `durationScale`/环境暂停恢复/Boss 入场等待/音效预加载/`combatFx` 单测；A2 投影避免反击/灼烧/免死提前剧透；**敌方阵容去重（foes 不重复、主敌技能仅主敌、舆图简报显示实际阵容）**。⚠️ 独立动作帧、规则数值缺口、真机见 docs/19 §5/§8 | animatorFinalization 9、combatFx 44、passiveTriggers 10、audioSfxPreload 17、enemies 15 等 36 文件/483 单测；E2E p1–p8/k/l + f1–f5（34 条）；`build-combat-matrix --check`、`sync-fx-art --check`、`build-action-frame-list --check` |
| 答题 UI | 题干居中（紧凑半透明底板，无大面板）；顶部滚动字幕；2×2 选项气泡在行动者头顶（防守判定在被击者头顶）；小字提示；选项气泡 clamp [156,1124] | 截图；E2E d/e/f/g/i/k |
| 画框约束 | 所有有框按钮收进屏幕画框内线安全区（24px）与所在面板画框内（含结算三按钮、主菜单音频面板、简报/弹层、终章回顾、Boot 页横屏化） | frame.spec l1/l2；扫描 0 越界 |
| 音频系统 | AudioManager 三轨独立开关/音量持久化（`xixing_wendao_audio_settings_v1`）；BGM 交叉淡入循环；手势解锁；38 帧精灵与武器音效；**V2.2 新增 99 条原创战斗音效 `combatSfx`（独立 WAV；playSfx 三级解析 + 缺失静默降级）**；**V2.3 定稿**：`preloadSfx`（批次/去重/epoch）、`playSfx` 真实 trace + `allowLazyPlay:false`、场景开战热音效预热 + 非快速演出前预加载（不迟到补播）；主菜单「音」面板 | audioManifest 15、audioSfxPreload 17；E2E j/k、p1/p7、f2（延迟 WAV 首击仍准时） |
| 素材缺失两态 | 有/无素材全流程通过（无素材态**真正拦截全部图片/音频请求**仍可打完并写档、无页面异常；E2E 断言程序化特效/动作回退、静默音效降级、`fxAssetsLoaded=0`/`fxAssetsUsed=[]`） | E2E k（含 lastPlan.fallback=false、sfxLog 非空） |
| 素材同步与展示 | `npm run sync:art` 一键同步 131 立绘 + 81 背景 + 170 特效图并重建 asset_map；`npm run sync:fx` 单独同步特效图（`--check` 只校验）；`getLevelExtraCast` 使新补角色在图鉴详情/简报「其他人物」小立绘行展示（最多 5 人；同人异名去重；无图自动跳过） | assetMap/levelCast/sceneMap 测试；截图第 40 难（3 位）、第 52 难（五树精 5 位） |
| 动作帧需求清单（V2.3 定稿） | `docs/21_动作帧需求清单.md` + `docs/21_动作帧清单.json` + `scripts/build-action-frame-list.mjs`：从 anims/combat_presentation 推导 139 套动作 + 16 套待机（建议约 825 帧），含我方 5 人/敌方 11 种族/通用反应短动作、规格、接入与验收；**需求已定稿，素材未交付**，运行时仍为立绘 tween 回退 | `node scripts/build-action-frame-list.mjs --check`；docs/19 §5.1/§8；docs/21 |
| 用户系统（V2.1） | 注册/登录/退出、资料页昵称/上榜开关/修改密码/注销账号；游客可选、游客档保留、并入询问与手动导入；主菜单账号入口（印章头像+昵称+同步状态点）；原生 dialog 登录/注册/资料/确认弹层（不输入时暂停游戏按键，横屏软键盘适配）；Cookie 会话、scrypt 哈希、限流 | E2E u1–u5；`tests/api`（auth/rateLimit/httpSecurity/accountAdmin 等）；客户端 `accountService` 单测 |
| 云存档与同步（V2.1） | 服务器存档校验/合并（并集/取高/幂等/单调/并发安全）；双存档槽（游客 key 不变 + 账号独立缓存）；启动会话恢复；保存后串行上传、最新优先、旧响应不覆盖新进度、退避重试、离线/失败/401过期状态；跨设备续玩 | E2E u2（实战胜利→同步→另一上下文登录取回）；`tests/api/saves/progress/persistence`；客户端同步队列单测 |
| 排名系统（V2.1） | 西行榜：总榜 + 单关榜、分页、并列名次、9×9 选关盘、难度三段、前后关卡、本人名次条、账号设置/登录引导；空榜/游客/未上榜/关闭上榜/失败重试/待同步提示真实；服务器即时计算，不展示假数据 | E2E r1–r3；`tests/api/rankings.test.mjs`；排行按钮均在 24px 安全框内 |
| 测试台与文档（V2.1） | 测试台 v3（6 预设 / **18 项**清单，V2.1 变更横幅）；docs/17 新增，docs/14/15 更新，docs/16；README；本文件 | /health `2.1.0` + `accounts:true` + `userSchemaVersion:1`；`tests/api/httpSecurity` 清单数断言；docs/15 |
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
| 四体系 41 条（技能/装备/法宝/神通/道具） | ⚠️ 已启用（`audit: approved`） | 按用户 2026-12-30 夜「不用等合，先做出来」指示启用；回目已填、`quote` 摘录为空，未见内容负责人逐条签字 |
| 81 难敌方 + 12 Boss 机制 | ⚠️ 已启用 | 同上；第 1 难心魔、第 3 难刘洪、第 7 难老虎、第 61/62 难修正的出处待内容复核 |
| 题库 actionTag 推导口径 | ⚠️ 使用中（候选口径） | 关键词规则→稳定哈希；审核后可转题库原生字段 |
| 第 17 难黎山老母 / 第 18 难镇元大仙 / 第 19 难观音菩萨 作为敌方 | ❓ 未改·待用户定夺 | 属「考验」类，是否保留为对战对象请用户决定 |

---

## 3. 素材与内容状态（2026-12-31 晚）

| 项 | 状态 |
| --- | --- |
| 角色立绘 | **131 张**（120 目录）已入 `assets/chars`；`asset_map.characters` 131 键 + 38 别名；战斗敌方/简报主要人物/队伍 **零缺口** |
| 缺失清单 | **无缺口（0）**：豆包 12-31 22:41 补齐最后一个「十八公」（419×640 透明底）→ `npm run sync:art` 校验「图鉴行文缺立绘：0 个」；第 52 难「其他人物 · 5 位」= 十八公 / 孤直公 / 凌空子 / 拂云叟 / 杏仙 全部显示；清单见 [docs/16](docs/16_角色立绘需求清单.md)（已归档为「全齐」） |
| 关卡背景 | 81 张 1280×720 每关专属（`角色创建/场景/关卡背景` → `assets/scenes/level/level_01..81.png`）；战斗回退链「每关专属 → 地点场景 battle:1..8 → 程序化」 |
| 展示位置 | 战斗（敌我立绘+背景+动效）；舆图简报（大立绘 1–2 + 其他人物小立绘 ≤5）；图鉴详情（同左）；修行队伍栏 |
| 同步工具 | `npm run sync:art`（`scripts/sync-character-art.mjs`，幂等；自动输出覆盖校验与缺失名单） |
| 账号与排行数据（V2.1） | **服务器 SQLite** `server-data/xixing.sqlite`（不进 Git）：users / sessions / saves / level_records；与游戏本地存档 key 分离，删本地 localStorage 不会删服务器账号；备份见 docs/17 |

---

## 4. 待办 / 未完成 / 未测 / 待审核

| 项 | 状态 | 说明 |
| --- | --- | --- |
| **十八公** 立绘 | ✅ 已补齐并入库 | 豆包 12-31 22:41 补充（`十八公_像素_419x640.png`，透明底）；131 张，零缺口 |
| 真机音频听感 | ⏳ 未测 | 9 首 BGM 切换、连击音效、循环无缝、首次手势出声（docs/15 音频专项） |
| **V2.2/V2.3 打斗表现真机验证** | ⏳ 未测 | 横屏 1280×720 真机上的动作/特效观感与帧率、170 张外部特效图缩放清晰度/遮挡/首次加载耗时/内存、残影/被动提示/Boss 入场等待、99 条新音效听感与命中帧对齐（含弱网首击不迟到）、真实低端机自动降级、触屏「减弱动效」开关；E2E 仅桌面 Chromium 自动化 + 环境模拟（p1–p8、f1–f4） |
| **13 条被动 trigger 运行时接线** | ✅ 已实现（自动化通过） | 5 条由真实事件归因（避火/定风/神珍/九环/袈裟免死）+ 7 条「被动 · 名称」身份提示（觔斗/火眼/钉钯/宝杖/金甲/凤翅/步云）+ 紧箍儿首次施咒联动；每场首次；29 反应 28 有动作（`miss` 例外）。见 docs/19 §5.2/§8；E2E f1/f3、p6 + 单测 13/13 表驱动 |
| **命中帧逻辑同帧架构** | ✅ A2 投影已闭环；⚠️ 非 A1b | 规则仍在点击时结算；场景捕获快照 + `PlannedBeat.view` 投影到每个 sync（反击/灼烧/免死先归零后复活按时刻显示），字幕延后、阶段事件不因 result 跳过、先免死再被烧死仍播 ko；E2E f4 + 单测。issue 字面“规则状态级同帧”仍需 A1b 改造，未做 |
| **敌方 all-enemies/hits 规则差异** | ⚠️ 事实已修正；规则未做 | **事实纠正**：`enemies.json` 无结构化 `target/hits`；`all-enemies` 5 条、`hits>1` 3 条仅存在于 `combat_presentation.enemySkills` 表现配置预留；矩阵与文档已改正口径。引擎仍单体单段；实现需规则/数值/平衡立项（issue 非目标禁止改规则），见 docs/19 §5.4 |
| **带盾防守/残影/背景动效/音效懒加载等 P2** | ✅ 已闭环（自动化） | 带盾防守 `partial-block`+护盾副层（单测）；残影/full 生成与 lowEnd/reduced/fast 0（E2E f1/f3/p6）；lowEnd.durationScale 生效（单测 + E2E p6）；背景/雾带/金尘/主题环境暂停恢复（p4/p5/p7/f3）；Boss 入场等待入场完成（p2）；音效预热+预加载无迟到（f2/p1/p7）；combatFx 44 单测+运行指标（f1）。⚠️ 真实低端机/真机听感未测 |
| **外部特效图（170 张）** | 🟡 已验收接入，待用户/真机验收 | [docs/20 §8](docs/20_打斗特效图需求清单.md)：豆包 170/170 已核验，`角色创建/特效/fx/` → `assets/fx/`；170 个 preset.asset、`asset_map.fx` 170 项；53 个 sigil 仍程序化；按演出按需加载，敌方/Boss 镜像，5 个符环叠字；缺图/失败回退。桌面 Chromium 实机截图/自动断言通过，**真机观感与内存未测**。接入后动作帧仍未交付 |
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
| Boss 机制战斗效果 | 部分实装 | 已实装：敌方技能（伤害/元素/灼烧/控制/封禁）、完美格挡、护盾、反击、免死等；未实装：识破题在战斗中的触发与照妖镜/火眼金睛消耗、弱点「破机制」、Boss 免疫/减半控制 |
| 道具库存与战利品 | ⏳ 未做 | 道具按「每场次数」使用；无局外库存/掉落流程 |
| 题库题池容量边界 | 已知 | 每关每难度 9/12/15 题；多人队一场（如 Boss 关 5 人×5 回合+防守题）可能超过题池，全部答对后才重洗重复 |
| 敌方 atk/def 数值 | 仅配置留存 | 节奏比例制下伤害由气血比例决定；atk/def 暂不参与伤害 |
| 修行页「待核」字样 | ✅ 已解决 | 全部 `approved` 后修行页卡/明细自动显示「已审核」（旧「待核」提示仅候选条目出现） |
| 真机测试结果记录表 | ⏳ 全为「未测」 | docs/15 末尾 18 项记录表待用户/测试者逐项填写；账号/排行真机项亦未测 |

---

## 5. 审核标准（明确）

### 5.1 功能审核（用户验收）
- 按用户各轮反馈逐条复现（最近一轮 V2.3.0：按 issue #1 / PR #2 逐条验收，修复 4 项运行时缺陷并记录未闭合项；此前 V2.1.0 账号/排行验收记录保留）。
- 每条给出「步骤 → 预期 → 实际」；不符记入反馈模板（docs/15）。

### 5.2 自动化门禁（每次定稿修改必须全过）
- `npm run typecheck`：0 错误；
- `npm test`（`vitest run`）：全部单测/接口测试通过（当前 **483** 条 / 36 文件，含 `tests/api` 128 条与客户端账号/存档槽测试；V2.3 定稿新增 animatorFinalization 9、passiveTriggers 10、audioSfxPreload 17、combatFx 44、systems 增补 2 与 enemies 阵容去重/校验 5）；
- `npm run build`：生产构建成功（prebuild 自动发布题库）；
- `npx playwright test`：E2E **34** 条全过（1280×720，含打斗表现 p1–p8、定稿 f1–f5、无素材态 `k`、画框约束 `l1/l2`、账号 u1–u5、排行 r1–r3；独立 API 4195 + Web 4196 + 全新临时 SQLite，不复用手工服务/不污染正式库）；
- `node scripts/sync-fx-art.mjs --check`：特效图 170 张源/运行一致、preset.asset 与 asset_map.fx 全覆盖、PNG 512×512 8-bit RGBA、53 个 sigil 不设 asset；素材类改动时与 `npm run sync:art` 一起跑；
- 打斗矩阵：`node scripts/build-combat-matrix.mjs --check` 校验配置/矩阵完整性与唯一性（改 anims/combat_presentation/enemy_presentation/audio_manifest 后必须重跑生成）；
- 动作帧需求清单：`node scripts/build-action-frame-list.mjs --check` 校验 docs/21 md/json 与配置推导一致（改 anims.motions / combat_presentation 后必须重跑生成）；
- 素材变更：`npm run sync:art` 校验零缺口（或列出缺口）。

### 5.3 内容出处审核
- 四体系/敌方/法宝/神通每条必须有 `source.chapter`（原著回目），缺失由 Boot 校验拦截；
- `audit` 状态机：`candidate`（不生效、仅展示）→ 内容负责人审核 → `approved`（生效）；
- 存疑条目保持 `candidate` 并注明；修订留审核记录与题库哈希留档（docs/14 §九）。

### 5.4 数值与规则审核
- 普通关：单人队 3 题全对击杀；N 人队 3 回合全对击杀；Boss 关 ×1.5（约 4.5 回合）；
- 答对题同关不再出现；答错可重复；池尽才重洗；
- 失败零写入、评价 1–5★ 只影响奖励、难度倍率 ×1.0/×1.4/×2.0。

### 5.5 真机审核
- 音频听感、BGM 切换、首次手势出声、循环无缝；
- 竖屏提示、触屏点击选项/拖拽舆图、不同机型与浏览器；
- 账号弹层真机软键盘/输入法/密码显示切换、两台真实设备同账号续玩、排行选关盘/分页触控、关闭上榜；
- docs/15 18 项清单逐项勾选并填写结果记录表（当前全部「未测」；自动化通过 ≠ 真机通过）；V2.2/V2.3 打斗表现观感/听感/真实低端机另见 docs/18、docs/19。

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

| D-20270102-01 | 01-02 | 功能+测试+文档 | **V2.4.0 技能系统（issue #4，西游神通录）定稿收口（M4/M5）**：①新增 `tests/e2e/skill-system.spec.ts`（s1–s10）：技能册菜单分组与气不足/冷却/形态限制禁用原因、七十二变 5 形态面板→麻雀入形（徽标/收法回常身/形态招式/棒法禁用）、三十六变巨猪（普攻「巨豕冲拱」/钉钯技禁用）、毫毛分身（徽标「毫毛×2」/冷却/分身追加表现 2 拍）、唐僧口诵（紧箍咒自动锁定悟空不弹目标面板、多心经全队护盾、度亡真言点选目标）、白龙马银鬃冲阵、红孩儿 nan 30（敌技预警 + 0.55 阈值进「五辆车阵」）、白骨精 nan 20（防御攒连对→悟空金箍棒法致命跨阶段留 1 血进「解尸法」，按快照数值确定性脚本）、非妖 nan 2 刘洪回归、修行页角色技能册明细；②修复前序波次生成的 19 张占位 fx PNG（`fx-form-*`/`fx-skill-*`/`fx-passive-*`）IHDR CRC 损坏导致 Phaser 解码报错（重算 CRC，画面内容未动）；②b 既有 7 条 E2E 断言随前序波次预期行为接线而漂移，按 docs/22 §10 冻结口径对齐（非引擎回归、不改覆盖意图）：觔斗云 firstStrike 首动唐僧→悟空（f1/f2/f3/f4/p6 行动者断言与 f1 跨轮敌方阶段推进、atk-tang-t1→atk-wukong-t1）、`fxAssetsTotal` 170→257（p1/k，asset_map.fx 新增 89 −2）；③版本 2.4.0 三处同步（package.json + description / package-lock.json / project.config.json）；④文档：README 顶部版本块与命令表（43 文件·574 单测 / 44 E2E / 181 音效）、docs/22 文首「定稿」状态行与缺口、docs/14 §十二技能系统增量（结算顺序/冷却次数/目标规则/形态/分身/捕获/敌方 AI 与 Boss 阶段）、docs/15 §13 技能系统真机清单（S1–S10，全部「未测」）、docs/18 计数口径刷新（敌方技能 11→80、combatSfx 99→181、forms 区块 7 条、四体系 51 / 被动 17）；⑤**缺口（如实）**：69 张敌技 + 1 张敌方施法共享 + 19 张技能/形态/被动 fx PNG 为程序化占位图（正式美术未交付）；`scripts/sync-fx-art.mjs` 锁定数仍为 V2.3 的 170（现 257 张，`--check` 报数不符，已知过时、非门禁项） | `tests/e2e/skill-system.spec.ts`、`tests/e2e/{combat-finalization,combat-presentation,no-assets}.spec.ts`（断言对齐，见 ②b）、`assets/fx/fx-{form,skill,passive}-*.png`（19 张 CRC 修复）、`package.json`、`package-lock.json`、`config/project.config.json`、`README.md`、`PROGRESS.md`、`docs/{22_技能系统设计与考据冻结,14_横屏回合制实现说明,15_横屏回合制真机测试指南,18_打斗表现体系设计}.md` | typecheck **0**；`npm test` **43 文件/574 项**；`npx playwright test` **44/44**（s1–s10 新增全绿 + 既有 34 回归）；`npm run build` 成功；`node scripts/build-combat-matrix.mjs --check` 通过；真机未测 | 🟡 已完成·自动化全绿·待用户验收；**V2.4.0**；分支 `feat/issue-4-skill-system`；commit 见本分支顶端（tag 随合并定稿） |

**下一条记录模板（复制使用）**：

```markdown
| D-YYYYMMDD-NN | MM-DD | 功能/修复/素材/文档/配置 | 定稿内容（改了什么、为什么、影响范围） | 涉及文件 | 门禁结果/截图/真机 | 🟡 待验收 或 ✅ 已验收；commit `xxxxxxx`；tag |
```

---

## 7. 复验与运行

```bash
npm install
npm run dev            # 开发（predev 自动发布题库）
npm test               # 单测 + API 测试（pretest 自动发布题库；当前 43 文件 / 574 项）
npm run build          # 生产构建（prebuild 自动发布题库）
npx playwright test    # Playwright E2E（自起 API 4195 + Web 4196 + 临时库，44 条）
npm run matrix:combat  # 生成《打斗表现矩阵》docs/18_打斗表现矩阵.md（-- --check 仅校验）
node scripts/build-action-frame-list.mjs --check  # 校验 docs/21 动作帧需求清单（--check 只校验；改 anims 后去掉 --check 重新生成）
npm run generate:combat-sfx  # 重新合成 181 条原创战斗音效 WAV（确定性）
npm run sync:art       # 角色/背景 + 特效图同步（串联 sync-fx-art）
npm run sync:fx        # 特效图同步与校验：角色创建/特效/fx → assets/fx + preset.asset/asset_map.fx（--check 只校验）
npm run serve          # 正式服务：dist + 账号/排行 API（8080，无 /test；Node ≥ 24）
npm run test:device    # 构建 + 真机测试服务器 8080（含 /test 与账号/排行 API）
npm run serve:device   # 只启动已有 dist 的 8080 真机服务（含 /test 与 API）
npm run account:admin -- list   # 账号维护：reset-password <用户名> / delete <用户名> --yes
git log --oneline -1 && git tag    # 当前存档：v2.4.0 技能系统定稿（commit 见分支顶端；历史 v2.3.0 / v2.2.0 / v2.1.0 / v2.0.0）
```

> 账号/排行相关命令与数据：默认数据库 `server-data/xixing.sqlite`（不提交）；Vite 开发需把 `/api` 代理到已含 API 的服务（`XIXING_API_ORIGIN`，默认 `127.0.0.1:8080`）；正式/真机服务默认不要同时写同一个库。详见 docs/17。

---

## 8. 交付物索引

- 进度台账：本文件 `PROGRESS.md`
- 设计/实现/测试：[docs/11 横屏重设计方案](docs/11_横屏回合制重设计方案.md) · [docs/14 实现说明](docs/14_横屏回合制实现说明.md) · [docs/15 真机测试指南](docs/15_横屏回合制真机测试指南.md) · [docs/16 角色立绘需求清单](docs/16_角色立绘需求清单.md) · [docs/17 用户与排名系统说明](docs/17_用户与排名系统说明.md) · [docs/18 打斗表现体系设计](docs/18_打斗表现体系设计.md) · [docs/18 打斗表现矩阵](docs/18_打斗表现矩阵.md) · [docs/19 打斗表现体系验收报告](docs/19_打斗表现体系验收报告.md) · [docs/20 打斗特效图需求清单](docs/20_打斗特效图需求清单.md)（配套 [JSON 清单](docs/20_打斗特效图清单.json)） · [docs/21 动作帧需求清单](docs/21_动作帧需求清单.md)（配套 [JSON 清单](docs/21_动作帧清单.json)） · [docs/22 技能系统设计与考据冻结](docs/22_技能系统设计与考据冻结.md) · [docs/12 题库优化说明](docs/12_题库优化说明.md) · [README.md](README.md)
- 测试：`tests/unit/rpg/*`、`tests/unit/*`（含 `accountService` / `saveStore` / `fxSettings` / `audioSfxPreload` / `combatFx`）、`tests/helpers/combatFxMock.ts`、`tests/api/*`（服务端 128 条）、`tests/e2e/*`（44 条：原 34 + 技能系统 `skill-system.spec.ts` s1–s10）
- 关键配置：`config/{project.config,combat_rules,anims,combat_presentation,enemy_presentation,enemies,skills_rpg,equipment,treasures,divine_arts,party,audio_manifest,asset_map,level_characters}.json`
- 账号/排行实现：`server/**`（Node 内置 SQLite 服务）、`src/services/account.ts`、`src/services/saveStore.ts`、`src/ui/accountDialog.{ts,css}`、`src/scenes/RankingScene.ts`、`scripts/account-admin.mjs`
- 素材：`assets/chars`（131 立绘）· `assets/scenes/level`（81 关卡背景）· `assets/scenes`（地点/页面）· `assets/audio`（152 文件 = 既有 53 + 战斗 99 WAV）· 源目录 `角色创建/`、`音乐/`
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
| v11 | 2027-01-02 | **V2.4.0 技能系统（issue #4）定稿**：收口波次 M4/M5——技能系统 E2E `skill-system.spec.ts`（s1–s10）；修复 19 张占位 fx PNG 的 IHDR CRC 损坏；版本 2.4.0 三处同步；README/docs/14/15/18/22 同步（docs/18 计数：敌方技能 80、combatSfx 181、forms 7、四体系 51/被动 17）；门禁 43 文件/574 单测、44 E2E；缺口如实标注（89 张占位 fx、`sync-fx-art` 锁定数过时、真机未测）；D-20270102-01；commit 见本分支顶端 |
