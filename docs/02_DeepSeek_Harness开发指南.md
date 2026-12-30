# DeepSeek Harness 开发《西行问道》完整指南

## 1. 为什么适合用 DeepSeek Harness
DeepSeek Harness（dsh）是开源 Agent 运行时，可直接读写项目文件、执行命令、迭代写代码。把本项目文件夹作为 workspace 后，它能根据规范书与题库自动生成游戏逻辑、UI、数据加载等代码。

## 2. 环境准备
1. 安装 Node.js ≥ 24.22.3
2. 运行：`npx @deepseek-ai/dsh web`
3. 在 Settings → Models 中配置 DeepSeek API Key（推荐 deepseek-flash 或更高）
4. 新建或打开 workspace，指向本项目根目录 `XixingWenDao_Project`

## 3. 推荐技术实现路线（由 Harness 生成）
优先顺序：
1. **H5 + Phaser 3 / PixiJS + TypeScript**（最快出可玩原型，适合 Harness 生成）
2. 或 **Cocos Creator 3.x**（正式版更适合微信小游戏，需人工搭建工程后让 Harness 填逻辑）
3. 纯 Canvas / 原生也可，但不推荐

当前文档默认以「Phaser 3 + TypeScript + Vite」为 Harness 首轮生成目标，便于快速验证。

## 4. 分阶段任务（严格按此顺序给 Harness）
### 阶段 A：项目骨架（1次会话）
- 用 Vite + Phaser 3 + TypeScript 初始化
- 实现场景管理（Boot / MainMenu / WorldMap / Battle / Result）
- 读取 `data/questions_full.json`
- 本地存档（localStorage）

### 阶段 B：西行地图（核心体验）
- 可滚动像素风格地图
- 81个节点，按难号排列
- 通关后点亮节点 + 路径动画
- 点击节点进入战斗

### 阶段 C：答题战斗
- 根据难号 + 难度抽取题目
- 答题对错即时反馈（文字 + 简单动画占位）
- 生命值、结算、奖励

### 阶段 D：系统
- 成长（经验/等级）
- 荣誉与成就
- 技能装备（2~3个槽位）
- 图鉴

### 阶段 E：打磨
- 音效占位、简单粒子/闪白
- 难度选择界面
- 最终取经演出占位

## 5. 给 Harness 的原则
- 每次只给一个明确阶段目标 + 验收标准
- 强制它先读 `docs/01_完整项目规范书_V2.pdf` 对应章节与 `data/questions_full.json`
- 要求「所有题目必须从 JSON 读取，禁止硬编码题目」
- 要求写出可运行的最小可玩版本后再扩展

## 6. 验收标准（每阶段结束时检查）
- 能从主界面进入地图
- 能点亮至少前10关
- 三档难度题目数量正确（3/4/5）
- 存档重启后进度保留
- 无控制台报错

## 7. 注意事项
- Harness 是开发者预览，可能有破坏性更新，重要进度请 git commit
- 像素美术与正式音效需后期人工或单独工具补充，第一阶段用色块/文字占位即可
- 题库已按原著核对，禁止 Harness 自行「优化」或新增无依据的题目
