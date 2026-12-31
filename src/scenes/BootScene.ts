import Phaser from 'phaser';
import { dismissBootSplash } from '../app/dom';
import { patchDebug, resetDebugScene } from '../app/debug';
import { runtime } from '../app/runtime';
import { DIFFICULTY_ORDER, GAME_HEIGHT, GAME_TITLE, GAME_WIDTH } from '../config/gameConfig';
import { loadQuestionBank } from '../data/questionBank';
import { AccountService } from '../services/account';
import { SaveStore } from '../services/saveStore';
import { validateGameConfigs } from '../services/configValidation';
import { createAllArt, TEX } from '../ui/art';
import { createButton } from '../ui/components';
import { CSS, FONTS } from '../ui/theme';

const BOOT_MIN_MS = 520;

function delay(scene: Phaser.Scene, ms: number): Promise<void> {
  return new Promise((resolve) => {
    scene.time.delayedCall(ms, resolve);
  });
}

/**
 * 启动场景：生成程序化美术资源 → 校验并加载 data/questions_full.json → 初始化本地存档 → 进入主菜单。
 * 题库加载失败时给出可重试的错误页，而不是白屏。
 */
export class BootScene extends Phaser.Scene {
  private loadingStartedAt = 0;

  constructor() {
    super('BootScene');
  }

  create(): void {
    resetDebugScene('BootScene');
    this.loadingStartedAt = performance.now();
    this.cameras.main.setBackgroundColor('#06121f');

    try {
      createAllArt(this);
    } catch (error) {
      this.showError(error);
      return;
    }

    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.menuBg);
    this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040d16, 0.46);
    this.add.image(GAME_WIDTH / 2, 300, TEX.title).setScale(0.74);

    this.add
      .text(GAME_WIDTH / 2, 520, '正 在 展 开 西 行 舆 图', {
        fontFamily: FONTS.title,
        fontSize: '26px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setAlpha(0.92);
    this.add
      .text(GAME_WIDTH / 2, 566, '校 阅 八 十 一 难 经 卷', {
        fontFamily: FONTS.body,
        fontSize: '18px',
        color: CSS.mist,
      })
      .setOrigin(0.5)
      .setAlpha(0.7);

    this.add.rectangle(GAME_WIDTH / 2, 610, 280, 2, 0xd4a017, 0.22).setOrigin(0.5);
    const runner = this.add.rectangle(GAME_WIDTH / 2 - 126, 610, 54, 2, 0xffd76b, 0.95).setOrigin(0.5);
    this.tweens.add({
      targets: runner,
      x: GAME_WIDTH / 2 + 126,
      duration: 900,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });

    // 隐藏 HTML 首屏占位，避免与 Phaser 加载页重叠。
    this.time.delayedCall(30, () => dismissBootSplash());
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    try {
      // 新配置必须在进入对局前校验：坏配置进入可重试错误页，不带着未知规则进对局。
      validateGameConfigs();
      const bank = await loadQuestionBank();
      runtime.bank = bank;
      runtime.saveStore = new SaveStore();
      // 账号服务与题库/存档解耦：会话恢复失败绝不影响启动，Boot 先行创建并等待（最长约 2.5s）。
      runtime.account = new AccountService({ saveStore: runtime.saveStore });
      const accountReady = runtime.account.initialize().catch(() => undefined);
      runtime.bootedAt = Date.now();

      const byDiff = DIFFICULTY_ORDER.map(
        (difficulty) => `${difficulty} ${bank.counts.byDifficulty[difficulty]} 题`,
      ).join(' / ');
      console.info(
        `[西行问道] 题库加载成功：${bank.counts.levels} 关 / ${bank.counts.questions} 题（${byDiff}）`,
      );
      if (bank.sourceInfo) {
        console.info(
          `[西行问道] 题源：精编题库 ${bank.sourceInfo.originalQuestions} 题，去重保留 ${bank.sourceInfo.keptSourceQuestions} 题，模板衍生 ${bank.sourceInfo.generatedQuestions} 题；每关题池 9/12/15，对局抽题规则不变`,
        );
      }
      const preview = bank.getQuestions(1, '基础').slice(0, 3);
      console.info(
        '[西行问道] 首三题预览：',
        preview.map((question) => ({ id: question.id, stem: question.stem, answer: question.answerKey })),
      );

      patchDebug({ scene: 'BootScene', title: GAME_TITLE });
      const elapsed = performance.now() - this.loadingStartedAt;
      // 账号会话恢复与最小启动等待并行；无论账号结果如何，都会在进入 MainMenu/Combat 前完成。
      await Promise.all([delay(this, Math.max(180, BOOT_MIN_MS - elapsed)), accountReady]);
      if (!this.sys.isActive()) return;
      // 开发/自动化直达入口：?scene=combat&nan=8&diff=基础
      const params = new URLSearchParams(window.location.search);
      if (params.get('scene') === 'combat') {
        const nan = Number(params.get('nan') ?? 8);
        const diff = params.get('diff') ?? '基础';
        this.scene.start('CombatScene', {
          nan: Number.isInteger(nan) && nan >= 1 && nan <= 81 ? nan : 8,
          difficulty: ['基础', '困难', '地狱'].includes(diff) ? diff : '基础',
        });
        return;
      }
      this.scene.start('MainMenuScene');
    } catch (error) {
      this.showError(error);
    }
  }

  private showError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[西行问道] 题库加载失败：', error);
    dismissBootSplash();
    resetDebugScene('BootError', '经卷未展');
    patchDebug({ scene: 'BootError', title: '经卷未展', error: message });

    // 清掉可能已存在的加载 UI，展示错误面板。
    this.children.removeAll(true);
    this.cameras.main.setBackgroundColor('#06121f');
    if (this.textures.exists(TEX.menuBg)) {
      this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.menuBg).setAlpha(0.45);
    }
    this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x06121f, 0.56);
    this.add
      .text(GAME_WIDTH / 2, 200, '经 卷 未 展', {
        fontFamily: FONTS.title,
        fontSize: '64px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setShadow(0, 4, 'rgba(0,0,0,0.5)', 8);
    this.add
      .text(
        GAME_WIDTH / 2,
        290,
        '题库读取失败，请确认精编题库（data/questions_curated.json）完整后重试。',
        {
          fontFamily: FONTS.body,
          fontSize: '23px',
          color: CSS.mistPale,
          align: 'center',
          wordWrap: { width: 760 },
          lineSpacing: 10,
        },
      )
      .setOrigin(0.5, 0);
    this.add
      .text(GAME_WIDTH / 2, 400, message.slice(0, 160), {
        fontFamily: FONTS.body,
        fontSize: '18px',
        color: CSS.dangerSoft,
        align: 'center',
        wordWrap: { width: 760 },
        lineSpacing: 8,
      })
      .setOrigin(0.5, 0);
    createButton(this, {
      x: GAME_WIDTH / 2,
      y: 556,
      width: 360,
      height: 68,
      label: '重新展开经卷',
      variant: 'primary',
      fontSize: 26,
      onClick: () => window.location.reload(),
    });
  }
}
