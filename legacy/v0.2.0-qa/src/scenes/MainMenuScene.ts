import Phaser from 'phaser';
import { patchDebug, resetDebugScene, type DebugButton } from '../app/debug';
import { runtime } from '../app/runtime';
import {
  GAME_HEIGHT,
  GAME_TITLE,
  GAME_WIDTH,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import {
  createInitialSave,
  getLitCount,
  getRecommendedNan,
  levelFromExp,
  type SaveData,
} from '../domain/progression';
import { computeTitle } from '../domain/achievements';
import { assetLookup, resolveAssetUrl } from '../services/assetMap';
import { loadOptionalTexture } from '../services/assetLoader';
import { TEX } from '../ui/art';
import {
  createButton,
  createScreenFrame,
  createSeal,
  drawDiamond,
  drawDivider,
  type ButtonHandle,
} from '../ui/components';
import { addMist, addMotes } from '../ui/fx';
import { spaced } from '../ui/text';
import { FONTS } from '../ui/theme';

/**
 * 主菜单：深空蓝长夜、金月灵山、鎏金标题。
 * 新档只显示「开始西行」；有通关进度时出现「继续西行」并指向下一难。
 * 「图鉴」按要求仅作静态占位，不误导为可用入口。
 */
export class MainMenuScene extends Phaser.Scene {
  private transitioning = false;
  private save!: SaveData;
  private recommendedNan = 1;
  private startButton?: ButtonHandle;
  private continueButton?: ButtonHandle;
  private trainingButton?: ButtonHandle;
  private codexButton?: ButtonHandle;

  constructor() {
    super('MainMenuScene');
  }

  init(): void {
    // Phaser 复用场景实例：从舆图按 Esc 返回山门后，必须重置转场锁，
    // 否则「开始西行 / 继续西行」与 Enter/Space 会永久早退。
    this.transitioning = false;
    this.startButton = undefined;
    this.continueButton = undefined;
    this.trainingButton = undefined;
    this.codexButton = undefined;
  }

  create(): void {
    resetDebugScene('MainMenuScene', GAME_TITLE);
    this.cameras.main.setBackgroundColor('#06121f');
    this.cameras.main.fadeIn(240, 6, 17, 31);
    this.save = runtime.saveStore ? runtime.saveStore.load() : createInitialSave();
    const litCount = getLitCount(this.save);
    const hasProgress = litCount > 0;
    this.recommendedNan = getRecommendedNan(this.save);

    this.add.image(360, GAME_HEIGHT / 2, TEX.menuBg);
    void this.loadMenuBackground();
    const sunGlow = this.add
      .image(360, 632, TEX.glow)
      .setScale(4.4)
      .setTint(0xffc46a)
      .setAlpha(0.22)
      .setBlendMode(Phaser.BlendModes.ADD);
    this.tweens.add({
      targets: sunGlow,
      alpha: 0.34,
      scale: 4.7,
      duration: 3600,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
    addMotes(this, { count: 18, seed: 112, tint: 0xffd77a, minY: 220, maxY: 1100, alpha: 0.34 });
    addMist(this, { y: 804, alpha: 0.1, tint: 0xb6d2e6, drift: 38, duration: 11000 });
    addMist(this, { y: 1012, alpha: 0.07, tint: 0xffd49a, drift: -28, duration: 13000 });

    createScreenFrame(this, { alpha: 0.38 });
    this.buildHeader();
    this.buildHero();
    this.buildActions(litCount, hasProgress);

    patchDebug({
      scene: 'MainMenuScene',
      title: GAME_TITLE,
      buttons: this.collectButtons(),
      menu: {
        litCount,
        progressTotal: TOTAL_LEVELS,
        recommendedNan: this.recommendedNan,
      },
      map: null,
      quiz: null,
      result: null,
      error: null,
    });

    this.input.keyboard?.on('keydown', this.handleKey, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKey, this);
    });
  }

  /** 像素主菜单背景：缺失/损坏回退现有程序化长夜灵山，不影响按钮布局。 */
  private async loadMenuBackground(): Promise<void> {
    const path = assetLookup.menuBackgroundPath();
    if (!path) return;
    const key = await loadOptionalTexture(this, 'menuBgPixel', resolveAssetUrl(path));
    if (!key || !this.sys.isActive()) return;
    const image = this.add.image(360, GAME_HEIGHT / 2, key).setDepth(0);
    const scaleX = GAME_WIDTH / (image.width || 1);
    const scaleY = GAME_HEIGHT / (image.height || 1);
    image.setScale(Math.max(scaleX, scaleY)).setAlpha(0.92);
    this.children.sendToBack(image);
  }

  private buildHeader(): void {
    // 顶部小篆气质题签
    const g = this.add.graphics();
    g.lineStyle(1, 0xd4a017, 0.38);
    g.beginPath();
    g.moveTo(72, 96);
    g.lineTo(234, 96);
    g.moveTo(486, 96);
    g.lineTo(648, 96);
    g.strokePath();
    drawDiamond(g, 60, 96, 4, 0xf3d48c, 0.8);
    drawDiamond(g, 660, 96, 4, 0xf3d48c, 0.8);
    drawDiamond(g, 48, 96, 2, 0xf3d48c, 0.5);
    drawDiamond(g, 672, 96, 2, 0xf3d48c, 0.5);

    this.add
      .text(360, 95, spaced('西游记原著知识闯关'), {
        fontFamily: FONTS.body,
        fontSize: '19px',
        fontStyle: 'bold',
        color: '#f2ddb0',
      })
      .setOrigin(0.5)
      .setAlpha(0.9);

    // 主标题（Canvas 金箔字）
    this.add.image(360, 282, TEX.title);

    // 朱印
    createSeal(this, 646, 396, '问道', {
      size: 50,
      fontSize: 19,
      rotate: -5,
      fill: 0xa91e31,
    });

    const rule = this.add.graphics();
    drawDivider(rule, 204, 516, 424, 0xe9c679, 0.6);

    this.add
      .text(360, 456, spaced('八十一难 · 知识闯关', ' '), {
        fontFamily: FONTS.title,
        fontSize: '24px',
        fontStyle: 'bold',
        color: '#f7e7c2',
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.55)', 6);

    // 两侧竖排小字（装饰）
    this.add
      .text(730, 404, '问\n道\n西\n行', {
        fontFamily: FONTS.kai,
        fontSize: '20px',
        color: '#e7cd96',
        align: 'center',
        lineSpacing: 8,
      })
      .setOrigin(0.5)
      .setAlpha(0.0);
  }

  private buildHero(): void {
    // 章节题签
    const g = this.add.graphics();
    g.lineStyle(1, 0xd4a017, 0.52);
    g.beginPath();
    g.moveTo(98, 880);
    g.lineTo(252, 880);
    g.moveTo(468, 880);
    g.lineTo(622, 880);
    g.strokePath();
    drawDiamond(g, 262, 880, 3.5, 0xf2cf83, 0.85);
    drawDiamond(g, 458, 880, 3.5, 0xf2cf83, 0.85);
    drawDiamond(g, 274, 880, 2, 0xf2cf83, 0.5);
    drawDiamond(g, 446, 880, 2, 0xf2cf83, 0.5);

    this.add
      .text(360, 880, spaced('八十一难 · 全图修行', ' '), {
        fontFamily: FONTS.body,
        fontSize: '19px',
        fontStyle: 'bold',
        color: '#f2d79f',
      })
      .setOrigin(0.5)
      .setAlpha(0.92);
  }

  private buildActions(litCount: number, hasProgress: boolean): void {
    this.startButton = createButton(this, {
      x: 360,
      y: 950,
      width: 432,
      height: 92,
      label: '开始西行',
      variant: 'primary',
      fontSize: 38,
      onClick: () => this.startJourney(),
    });

    if (hasProgress) {
      this.continueButton = createButton(this, {
        x: 360,
        y: 1048,
        width: 392,
        height: 62,
        label:
          litCount >= TOTAL_LEVELS
            ? `重游第 ${TOTAL_LEVELS} 难 · 圆满归真`
            : `继续西行 · 第 ${String(this.recommendedNan).padStart(2, '0')} 难`,
        variant: 'ghost',
        fontSize: 25,
        onClick: () => this.startJourney(),
      });
    } else {
      // 新档时的空位用轻题签平衡画面
      this.add
        .text(360, 1048, spaced('八十一难待启 · 问心启程', ' '), {
          fontFamily: FONTS.kai,
          fontSize: '23px',
          color: '#ead7aa',
        })
        .setOrigin(0.5)
        .setAlpha(0.82);
    }

    // 修行 / 图鉴双入口
    this.trainingButton = createButton(this, {
      x: 212,
      y: 1136,
      width: 268,
      height: 66,
      label: '修 行',
      variant: 'ghost',
      fontSize: 26,
      onClick: () => this.gotoScene('TrainingScene'),
    });
    this.codexButton = createButton(this, {
      x: 508,
      y: 1136,
      width: 268,
      height: 66,
      label: '图 鉴',
      variant: 'ghost',
      fontSize: 26,
      onClick: () => this.gotoScene('CodexScene'),
    });

    // 页脚：点亮进度 / 等级与称号 / 版本
    const foot = this.add.graphics();
    foot.lineStyle(1, 0xd4a017, 0.2);
    foot.beginPath();
    foot.moveTo(228, 1186);
    foot.lineTo(324, 1186);
    foot.moveTo(396, 1186);
    foot.lineTo(492, 1186);
    foot.strokePath();
    drawDiamond(foot, 360, 1186, 3, 0xe6c176, 0.55);
    this.add
      .text(360, 1212, spaced(hasProgress ? `已点亮 ${litCount} / ${TOTAL_LEVELS} 难` : '尚未点亮任何劫难', ' '), {
        fontFamily: FONTS.body,
        fontSize: '18px',
        color: '#e4ce9e',
      })
      .setOrigin(0.5)
      .setAlpha(0.78);

    // 称号与等级小展示
    this.add
      .text(360, 1244, spaced(`行者 Lv.${levelFromExp(this.save.exp)} · 称号「${computeTitle(this.save)}」`, ' '), {
        fontFamily: FONTS.body,
        fontSize: '17px',
        color: '#e9d7a8',
      })
      .setOrigin(0.5)
      .setAlpha(0.85);

    this.add
      .text(360, 1268, 'v0.2.0 · 八十一难 · 九万里山川', {
        fontFamily: FONTS.body,
        fontSize: '13px',
        color: '#c9b78f',
      })
      .setOrigin(0.5)
      .setAlpha(0.56);
  }

  private collectButtons(): Record<string, DebugButton> {
    const buttons: Record<string, DebugButton> = {};
    if (this.startButton) buttons.start = { ...this.startButton.rect, enabled: true };
    if (this.continueButton) buttons.continue = { ...this.continueButton.rect, enabled: true };
    if (this.trainingButton) buttons.training = { ...this.trainingButton.rect, enabled: true };
    if (this.codexButton) buttons.codex = { ...this.codexButton.rect, enabled: true };
    return buttons;
  }

  private handleKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.startJourney();
    } else if (event.key === '1') {
      this.gotoScene('TrainingScene');
    } else if (event.key === '2') {
      this.gotoScene('CodexScene');
    }
  }

  private startJourney(): void {
    this.gotoScene('WorldMapScene');
  }

  private gotoScene(scene: 'WorldMapScene' | 'TrainingScene' | 'CodexScene'): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.start(scene, {});
  }
}
