import Phaser from 'phaser';
import { patchDebug, resetDebugScene, type DebugButton } from '../app/debug';
import { runtime } from '../app/runtime';
import {
  GAME_HEIGHT,
  GAME_TITLE,
  GAME_VERSION,
  GAME_WIDTH,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import {
  createInitialSaveV3,
  getLitCountV3,
  getRecommendedNanV3,
  getTitleV3,
  type SaveDataV3,
} from '../domain/rpg/progress';
import { assetLookup, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback } from '../services/assetLoader';
import { audio } from '../services/audio';
import type { AudioTrack } from '../services/audio';
import { openAccountDialog } from '../ui/accountDialog';
import { TEX } from '../ui/art';
import {
  createButton,
  createScreenFrame,
  createSeal,
  drawDivider,
  type ButtonHandle,
} from '../ui/components';
import { addMotes } from '../ui/fx';
import { spaced } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';
import { drawPanel } from '../ui/components';

/**
 * 主菜单（横屏 1280×720）：
 * - 标题「西行问道」居中上部，副题与按钮列随之下排；
 * - 开始西行 / 继续西行（有进度时出现，满 81 难为「重游第 81 难 · 圆满归真」）；
 * - 修行 / 图鉴 两小按钮并排；信息行展示行者等级、称号与点亮进度；
 * - 背景优先像素主菜单图（pageMenu），缺失回退程序化长夜灵山 + 深蓝暗罩。
 */
export class MainMenuScene extends Phaser.Scene {
  private transitioning = false;
  private save: SaveDataV3 = createInitialSaveV3();
  private fallbackBg?: Phaser.GameObjects.Image;
  private startButton?: ButtonHandle;
  private continueButton?: ButtonHandle;
  private trainingButton?: ButtonHandle;
  private codexButton?: ButtonHandle;
  private rankingButton?: ButtonHandle;
  private accountButton?: ButtonHandle;
  private accountBadge?: Phaser.GameObjects.Container;
  private accountBadgeGraphics?: Phaser.GameObjects.Graphics;
  private accountBadgeText?: Phaser.GameObjects.Text;
  private accountUnsub: (() => void) | null = null;
  private authChanged = false;
  private audioPanel: { root: Phaser.GameObjects.Container; toggles: Partial<Record<AudioTrack, ButtonHandle>> } | null = null;
  private audioToggle?: ButtonHandle;
  private litCount = 0;
  private recommendedNan = 1;

  constructor() {
    super('MainMenuScene');
  }

  init(): void {
    // Phaser 复用场景实例：从舆图按 Esc 返回山门后，必须重置转场锁。
    this.transitioning = false;
    this.fallbackBg = undefined;
    this.startButton = undefined;
    this.continueButton = undefined;
    this.trainingButton = undefined;
    this.codexButton = undefined;
    this.rankingButton = undefined;
    this.accountButton = undefined;
    this.accountBadge = undefined;
    this.accountBadgeGraphics = undefined;
    this.accountBadgeText = undefined;
    this.accountUnsub?.();
    this.accountUnsub = null;
    this.authChanged = false;
    this.audioPanel = null;
    this.audioToggle = undefined;
    this.litCount = 0;
    this.recommendedNan = 1;
  }

  create(): void {
    resetDebugScene('MainMenuScene', GAME_TITLE);
    this.cameras.main.setBackgroundColor('#06121f');
    this.cameras.main.fadeIn(240, 6, 17, 31);
    this.save = runtime.saveStore ? runtime.saveStore.loadV3() : createInitialSaveV3();
    audio.attach(this);
    audio.playBgm('menu');
    const litCount = getLitCountV3(this.save);
    const recommendedNan = getRecommendedNanV3(this.save);
    const hasProgress = litCount > 0;
    this.litCount = litCount;
    this.recommendedNan = recommendedNan;

    this.buildBackdrop();
    createScreenFrame(this, { alpha: 0.38 });
    this.buildHeader();
    this.buildActions(litCount, hasProgress, recommendedNan);
    this.buildAccountEntry();
    this.buildAudioPanel();
    addMotes(this, { count: 16, seed: 112, tint: 0xffd77a, minY: 200, maxY: 640, alpha: 0.3 });

    this.updateDebugMenu();

    this.input.keyboard?.on('keydown', this.handleKey, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKey, this);
      this.accountUnsub?.();
      this.accountUnsub = null;
    });
  }

  /** 左上账号入口：游客为登录/注册，登录后显示昵称与同步状态；点击打开账号弹层。 */
  private buildAccountEntry(): void {
    this.accountButton = createButton(this, {
      x: 160,
      y: 44,
      width: 256,
      height: 38,
      label: this.accountChipLabel(),
      variant: 'ghost',
      fontSize: 14,
      plain: true,
      onClick: () => this.openAccountPanel(),
    });
    // 登录后按钮左侧叠加「印章头像 + 同步状态点」（游客不显示，保持按钮文字居中）。
    const badgeGraphics = this.add.graphics();
    const badgeText = this.add
      .text(-99, -1, '', {
        fontFamily: FONTS.title,
        fontSize: '16px',
        fontStyle: 'bold',
        color: '#fff4d6',
      })
      .setOrigin(0.5);
    const badge = this.add.container(0, 0, [badgeGraphics, badgeText]).setVisible(false);
    this.accountButton.container.addAt(badge, 1);
    this.accountBadge = badge;
    this.accountBadgeGraphics = badgeGraphics;
    this.accountBadgeText = badgeText;
    this.updateAccountBadge();
    this.accountUnsub = runtime.account?.subscribe(() => this.updateAccountChip()) ?? null;
  }

  private updateAccountBadge(): void {
    const state = runtime.account?.state;
    const badge = this.accountBadge;
    const graphics = this.accountBadgeGraphics;
    const text = this.accountBadgeText;
    if (!badge || !graphics || !text) return;
    if (!state || state.phase === 'guest' || state.phase === 'checking' || !state.user) {
      badge.setVisible(false);
      return;
    }
    const palette = [0x9b2c36, 0x1f5f66, 0x7a5320, 0x304c7a];
    let hash = 0;
    for (const char of state.user.id) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
    const fill = palette[hash % palette.length] ?? palette[0]!;
    const first = Array.from(state.user.nickname.trim())[0] ?? '行';
    text.setText(first);
    graphics.clear();
    graphics.fillStyle(fill, 1);
    graphics.fillCircle(-99, 0, 12.5);
    graphics.lineStyle(1.4, 0xf5e2b3, 0.85);
    graphics.strokeCircle(-99, 0, 12.5);
    // 同步状态点：绿=已同步，金=同步中/待同步，红=离线/失败/登录过期。
    const dotColor =
      state.phase === 'expired' || state.sync === 'auth-expired'
        ? 0xe25b50
        : state.sync === 'synced'
          ? 0x58c795
          : state.sync === 'offline' || state.sync === 'error'
            ? 0xe25b50
            : 0xf2c14e;
    graphics.fillStyle(0x06121f, 1);
    graphics.fillCircle(-88, 9, 4.6);
    graphics.fillStyle(dotColor, 1);
    graphics.fillCircle(-88, 9, 3.3);
    badge.setVisible(true);
  }

  private syncLabel(): string {
    const state = runtime.account?.state;
    if (!state) return '账号服务不可用';
    if (state.phase === 'checking') return '账号连接中…';
    if (state.phase === 'guest') return state.serviceAvailable ? '未登录 · 登录 / 注册' : '账号离线 · 游客';
    if (state.phase === 'expired' || state.sync === 'auth-expired') return '登录已过期';
    switch (state.sync) {
      case 'synced':
        return '已同步';
      case 'syncing':
        return '同步中';
      case 'pending':
        return '待同步';
      case 'offline':
        return '离线';
      case 'error':
        return '同步失败';
      default:
        return '已登录';
    }
  }

  private accountChipLabel(): string {
    const state = runtime.account?.state;
    if (!state || state.phase === 'checking') return '账号连接中…';
    if (state.phase === 'guest') {
      return state.serviceAvailable ? '未登录 · 登录 / 注册' : '账号离线 · 游客';
    }
    const rawName = state.user?.nickname?.trim() || '行者';
    const name = rawName.length > 5 ? `${rawName.slice(0, 5)}…` : rawName;
    return `${name} · ${this.syncLabel()}`;
  }

  private updateAccountChip(): void {
    if (!this.accountButton) return;
    this.accountButton.setLabel(this.accountChipLabel());
    this.updateAccountBadge();
    this.updateDebugMenu();
  }

  private hasOpenAccountDialog(): boolean {
    const dialog = document.getElementById('account-dialog');
    return dialog instanceof HTMLDialogElement && dialog.open;
  }

  private setGameInputEnabled(enabled: boolean): void {
    this.input.enabled = enabled;
    if (this.input.keyboard) this.input.keyboard.enabled = enabled;
  }

  private openAccountPanel(): void {
    if (this.transitioning) return;
    audio.playSfx('ui-click');
    this.authChanged = false;
    this.setGameInputEnabled(false);
    openAccountDialog({
      onOpen: () => this.setGameInputEnabled(false),
      onAuthChange: () => {
        this.authChanged = true;
      },
      onClose: () => {
        this.setGameInputEnabled(true);
        if (this.authChanged) {
          this.authChanged = false;
          this.scene.restart();
        } else {
          this.updateAccountChip();
        }
      },
    });
  }

  /** 三轨音频开关（主菜单右下「音」）：BGM/SFX/VO 独立开关，状态持久化。 */
  private buildAudioPanel(): void {
    this.audioToggle = createButton(this, {
      x: 1196, y: 668, width: 112, height: 44, label: '音', variant: 'ghost', fontSize: 18, plain: true,
      onClick: () => {
        audio.playSfx('ui-click');
        if (this.audioPanel) this.closeAudioPanel();
        else this.openAudioPanel();
      },
    });
  }

  private openAudioPanel(): void {
    if (this.audioPanel) return;
    const root = this.add.container(0, 0).setDepth(300).setAlpha(0);
    const g = this.add.graphics();
    drawPanel(g, {
      x: 860, y: 418, width: 280, height: 262, fill: COLORS.ink, fillAlpha: 0.97,
      border: COLORS.gold, borderAlpha: 0.9, borderWidth: 2, radius: 14, shadow: true, shadowAlpha: 0.45,
      innerBorder: false, corners: false,
    });
    root.add(g);
    root.add(
      this.add
        .text(1000, 450, spaced('音 频 设 置', ' '), { fontFamily: FONTS.title, fontSize: '20px', fontStyle: 'bold', color: CSS.goldPale })
        .setOrigin(0.5),
    );
    const tracks: { track: AudioTrack; label: string }[] = [
      { track: 'bgm', label: '背景音乐' },
      { track: 'sfx', label: '音效' },
      { track: 'voice', label: '语音（暂无素材）' },
    ];
    const toggles: Partial<Record<AudioTrack, ButtonHandle>> = {};
    tracks.forEach(({ track, label }, index) => {
      const key = `${track}Enabled` as 'bgmEnabled';
      const enabled = audio.getSettings()[key];
      const btn = createButton(this, {
        x: 1000, y: 500 + index * 52, width: 216, height: 42, label: `${label}：${enabled ? '开' : '关'}`,
        variant: enabled ? 'gold' : 'ghost', fontSize: 16, plain: true, parent: root,
        onClick: () => {
          audio.playSfx('ui-click');
          const next = !audio.getSettings()[key];
          audio.setTrackEnabled(track, next);
          btn.setLabel(`${label}：${next ? '开' : '关'}`);
          this.updateDebugMenu();
        },
      });
      toggles[track] = btn;
    });
    createButton(this, {
      x: 1000, y: 648, width: 140, height: 34, label: '关闭', variant: 'ghost', fontSize: 15, plain: true, parent: root,
      onClick: () => this.closeAudioPanel(),
    });
    this.audioPanel = { root, toggles };
    this.tweens.add({ targets: root, alpha: 1, duration: 140, ease: 'Sine.easeOut' });
    this.updateDebugMenu();
  }

  private closeAudioPanel(): void {
    if (!this.audioPanel) return;
    this.audioPanel.root.destroy(true);
    this.audioPanel = null;
    this.updateDebugMenu();
  }

  private updateDebugMenu(): void {
    const buttons: Record<string, DebugButton> = {};
    if (this.startButton) buttons.start = { ...this.startButton.rect, enabled: true };
    if (this.continueButton) buttons.continue = { ...this.continueButton.rect, enabled: true };
    if (this.trainingButton) buttons.training = { ...this.trainingButton.rect, enabled: true };
    if (this.codexButton) buttons.codex = { ...this.codexButton.rect, enabled: true };
    if (this.rankingButton) buttons.ranking = { ...this.rankingButton.rect, enabled: true };
    if (this.accountButton) buttons.account = { ...this.accountButton.rect, enabled: true };
    if (this.audioToggle) buttons['audio-toggle'] = { ...this.audioToggle.rect, label: '音', enabled: true };
    if (this.audioPanel) {
      for (const [track, btn] of Object.entries(this.audioPanel.toggles)) {
        if (btn) buttons[`audio-${track}`] = { ...btn.rect, label: btn.rect.label, enabled: true };
      }
      buttons['audio-close'] = { x: 1000, y: 648, width: 140, height: 34, label: '关闭', enabled: true };
    }
    const settings = audio.getSettings();
    patchDebug({
      scene: 'MainMenuScene',
      title: GAME_TITLE,
      buttons,
      menu: {
        litCount: this.litCount,
        progressTotal: TOTAL_LEVELS,
        recommendedNan: this.recommendedNan,
        audio: settings
          ? { bgmEnabled: settings.bgmEnabled, sfxEnabled: settings.sfxEnabled, voiceEnabled: settings.voiceEnabled }
          : null,
      },
      map: null,
      quiz: null,
      result: null,
      combat: null,
      training: null,
      codex: null,
      ranking: null,
      error: null,
    });
  }

  /** 背景：程序化长夜灵山铺满 + 深蓝暗罩；像素主菜单图异步加载成功后替换。 */
  private buildBackdrop(): void {
    const bg = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.menuBg);
    bg.setScale(Math.max(GAME_WIDTH / (bg.width || 1), GAME_HEIGHT / (bg.height || 1)));
    this.fallbackBg = bg;
    this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040d16, 0.5);
    const path = assetLookup.scenePath('pageMenu');
    if (!path) return;
    void loadAssetsWithFallback(this, [{ key: 'menuBgPage', path: resolveAssetUrl(path) }]).then((loaded) => {
      if (!this.sys.isActive() || !loaded.has('menuBgPage')) return;
      const image = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, 'menuBgPage');
      image.setScale(Math.max(GAME_WIDTH / (image.width || 1), GAME_HEIGHT / (image.height || 1)));
      image.setAlpha(0.94);
      this.children.sendToBack(image);
      this.fallbackBg?.destroy();
      this.fallbackBg = undefined;
    });
  }

  private buildHeader(): void {
    // 顶部题签
    const g = this.add.graphics();
    g.lineStyle(1, 0xd4a017, 0.38);
    g.beginPath();
    g.moveTo(96, 66);
    g.lineTo(330, 66);
    g.moveTo(950, 66);
    g.lineTo(1184, 66);
    g.strokePath();
    this.add
      .text(GAME_WIDTH / 2, 65, spaced('西游记原著知识闯关'), {
        fontFamily: FONTS.body,
        fontSize: '17px',
        fontStyle: 'bold',
        color: '#f2ddb0',
      })
      .setOrigin(0.5)
      .setAlpha(0.9);

    // 主标题（Canvas 金箔字；缺失时回退文字标题）
    if (this.textures.exists(TEX.title)) {
      this.add.image(GAME_WIDTH / 2, 150, TEX.title);
    } else {
      console.warn('[西行问道] 标题贴图缺失，回退文字标题');
      this.add
        .text(GAME_WIDTH / 2, 150, spaced('西行问道'), {
          fontFamily: FONTS.title,
          fontSize: '82px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0.5)
        .setShadow(0, 4, 'rgba(0,0,0,0.65)', 8);
    }

    // 朱印
    createSeal(this, 1085, 128, '问道', {
      size: 52,
      fontSize: 19,
      rotate: -5,
      fill: 0xa91e31,
    });

    // 副题
    this.add
      .text(GAME_WIDTH / 2, 268, spaced('横屏回合制 · 八十一难', ' '), {
        fontFamily: FONTS.body,
        fontSize: '22px',
        fontStyle: 'bold',
        color: '#f7e7c2',
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.55)', 6);

    const rule = this.add.graphics();
    drawDivider(rule, 400, 880, 318, 0xe9c679, 0.6);
  }

  private buildActions(litCount: number, hasProgress: boolean, recommendedNan: number): void {
    this.startButton = createButton(this, {
      x: GAME_WIDTH / 2,
      y: 388,
      width: 420,
      height: 62,
      label: '开始西行',
      variant: 'primary',
      fontSize: 27,
      onClick: () => this.startJourney(),
    });

    if (hasProgress) {
      this.continueButton = createButton(this, {
        x: GAME_WIDTH / 2,
        y: 474,
        width: 400,
        height: 54,
        label:
          litCount >= TOTAL_LEVELS
            ? '重游第 81 难 · 圆满归真'
            : `继续西行 · 第 ${String(recommendedNan).padStart(2, '0')} 难`,
        variant: 'ghost',
        fontSize: 22,
        onClick: () => this.startJourney(),
      });
    } else {
      // 新档时的空位用轻题签平衡画面
      this.add
        .text(GAME_WIDTH / 2, 474, spaced('八十一难待启 · 问心启程', ' '), {
          fontFamily: FONTS.kai,
          fontSize: '20px',
          color: '#ead7aa',
        })
        .setOrigin(0.5)
        .setAlpha(0.82);
    }

    // 修行 / 图鉴双入口（两小按钮并排）
    this.trainingButton = createButton(this, {
      x: 408,
      y: 560,
      width: 204,
      height: 54,
      label: '修 行',
      variant: 'ghost',
      fontSize: 21,
      onClick: () => this.gotoScene('TrainingScene'),
    });
    this.codexButton = createButton(this, {
      x: 640,
      y: 560,
      width: 204,
      height: 54,
      label: '图 鉴',
      variant: 'ghost',
      fontSize: 21,
      onClick: () => this.gotoScene('CodexScene'),
    });
    this.rankingButton = createButton(this, {
      x: 872,
      y: 560,
      width: 204,
      height: 54,
      label: '西行榜',
      variant: 'ghost',
      fontSize: 21,
      onClick: () => this.gotoScene('RankingScene'),
    });

    // 信息行
    this.add
      .text(
        GAME_WIDTH / 2,
        622,
        `行者 Lv.${this.save.playerLevel} · 称号「${getTitleV3(this.save)}」 · 已点亮 ${getLitCountV3(this.save)}/${TOTAL_LEVELS}`,
        {
          fontFamily: FONTS.body,
          fontSize: '17px',
          color: '#e9d7a8',
        },
      )
      .setOrigin(0.5)
      .setAlpha(0.9);

    this.add
      .text(GAME_WIDTH / 2, 682, `v${GAME_VERSION} · 横屏回合制 · 八十一难`, {
        fontFamily: FONTS.body,
        fontSize: '13px',
        color: '#c9b78f',
      })
      .setOrigin(0.5)
      .setAlpha(0.56);
  }

  private handleKey(event: KeyboardEvent): void {
    if (this.transitioning || event.repeat) return;
    if (this.hasOpenAccountDialog()) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.startJourney();
    } else if (event.key === '1') {
      event.preventDefault();
      this.gotoScene('TrainingScene');
    } else if (event.key === '2') {
      event.preventDefault();
      this.gotoScene('CodexScene');
    } else if (event.key === '3') {
      event.preventDefault();
      this.gotoScene('RankingScene');
    }
  }

  private startJourney(): void {
    this.gotoScene('WorldMapScene');
  }

  private gotoScene(scene: 'WorldMapScene' | 'TrainingScene' | 'CodexScene' | 'RankingScene'): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.start(scene, {});
  }
}
