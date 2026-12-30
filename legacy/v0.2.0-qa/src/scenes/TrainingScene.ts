import Phaser from 'phaser';
import { patchDebug, resetDebugScene } from '../app/debug';
import type { DebugButton, DebugTrainingAchievement, DebugTrainingSkill } from '../app/debug';
import { runtime } from '../app/runtime';
import { GAME_HEIGHT, GAME_WIDTH, PROGRESSION_RULES } from '../config/gameConfig';
import type { AchievementDef, SkillDef } from '../config/gameConfig';
import {
  buildHonorProfile,
  computeAchievementState,
  getAchievementDefs,
  getTitleDefs,
} from '../domain/achievements';
import { createInitialSave, expForLevel } from '../domain/progression';
import type { SaveData } from '../domain/progression';
import {
  equipSkill,
  getResource,
  getSkillDefs,
  getSkillStatus,
  purchaseSkill,
  slotsForLevel,
  unequipSkill,
  upgradeSkill,
} from '../domain/skills';
import type { SkillStatus } from '../domain/skills';
import { assetLookup, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback, loadOptionalTexture } from '../services/assetLoader';
import type { AssetEntry } from '../services/assetLoader';
import {
  createButton,
  createScreenFrame,
  createSeal,
  drawDivider,
  drawPanel,
  showToast,
} from '../ui/components';
import type { ButtonHandle } from '../ui/components';
import { spaced, wrapTextByWidth } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';

const VIEW_TOP = 252;
const VIEW_BOTTOM = 1240;
const CARD_W = 680;
const CARD_H = 162;
const CARD_GAP = 16;
const LIST_TOP = 12;
const SKILL_BASE_KEY = 'skill-base';
const ACHIEVEMENT_BASE_KEY = 'ach-base';
const HONOR_LIST_TOP = 428;
const HONOR_ROW_H = 92;
const HONOR_ROW_GAP = 12;

interface DragState {
  pointerId: number;
  startY: number;
  startScroll: number;
  moved: boolean;
}

/**
 * 修行页：技能（解锁/升级/装备）与荣誉（称号/档案/成就）。
 * 技能卡与成就列表放入同一个可滚动容器（滚轮 + 指针拖动），
 * 购买/升级/装备只调用 domain 函数并立即写档，之后重建 UI 与调试快照。
 */
export class TrainingScene extends Phaser.Scene {
  private generation = 0;
  private transitioning = false;
  private save!: SaveData;
  private activeTab: 'skills' | 'honor' = 'skills';
  private scroll = 0;
  private drag: DragState | null = null;
  private content: Phaser.GameObjects.Container | null = null;
  private maskShape: Phaser.GameObjects.Graphics | null = null;
  private contentHeight = 0;
  private backButton?: ButtonHandle;
  private tabSkills?: ButtonHandle;
  private tabHonor?: ButtonHandle;
  private headerStats: Phaser.GameObjects.Container | null = null;
  private currencyIcons: Phaser.GameObjects.Container | null = null;
  private lingshiText: Phaser.GameObjects.Text | null = null;
  private jingwenText: Phaser.GameObjects.Text | null = null;
  private slotLine?: Phaser.GameObjects.Text;
  private skillButtonRects: Record<string, DebugButton> = {};
  private skillEquipRects: Record<string, DebugButton> = {};

  constructor() {
    super('TrainingScene');
  }

  init(): void {
    this.transitioning = false;
    this.scroll = 0;
    this.drag = null;
    this.activeTab = 'skills';
    this.content = null;
    this.maskShape = null;
    this.backButton = undefined;
    this.tabSkills = undefined;
    this.tabHonor = undefined;
    this.headerStats = null;
    this.currencyIcons = null;
    this.lingshiText = null;
    this.jingwenText = null;
    this.slotLine = undefined;
    this.skillButtonRects = {};
    this.skillEquipRects = {};
  }

  create(): void {
    resetDebugScene('TrainingScene', '修行');
    this.generation += 1;
    this.cameras.main.setBackgroundColor('#06121f');
    this.cameras.main.fadeIn(220, 6, 17, 31);
    this.save = runtime.saveStore ? runtime.saveStore.load() : createInitialSave();

    this.buildProceduralBackground();
    createScreenFrame(this, { alpha: 0.32 });
    this.buildHeader();
    this.updateTabs();
    this.slotLine = this.add
      .text(360, 238, '', { fontFamily: FONTS.body, fontSize: '14px', color: CSS.mist })
      .setOrigin(0.5)
      .setDepth(5);
    this.rebuildContent();
    this.setupInput();

    void this.loadBackground();
    void this.loadSceneAssets();
  }

  // -------------------------------------------------------------------------
  // 背景
  // -------------------------------------------------------------------------

  private buildProceduralBackground(): void {
    const g = this.add.graphics();
    g.fillGradientStyle(0x06121f, 0x06121f, 0x0c2032, 0x0c2032, 1);
    g.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    g.fillStyle(0x1a2a4a, 0.3);
    g.fillCircle(150, 300, 280);
    g.fillStyle(0x10263a, 0.35);
    g.fillCircle(600, 940, 320);
    g.fillStyle(0x113246, 0.22);
    g.fillCircle(360, 560, 360);
  }

  private async loadBackground(): Promise<void> {
    const gen = this.generation;
    const raw = assetLookup.scenePath('pageTraining');
    const loaded = await loadOptionalTexture(
      this,
      'page-training-bg',
      raw ? resolveAssetUrl(raw) : null,
    );
    if (gen !== this.generation || !this.scene.isActive() || !loaded) return;
    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, loaded).setDepth(1);
  }

  /** 一次批量加载本场景全部素材；成功后重绘内容以替换程序化占位。 */
  private async loadSceneAssets(): Promise<void> {
    const gen = this.generation;
    const entries: AssetEntry[] = [];
    const push = (raw: string | null, key: string): void => {
      if (raw) entries.push({ key, path: resolveAssetUrl(raw) });
    };
    for (const def of getSkillDefs()) {
      push(assetLookup.iconPath(`skill:${def.id}`), `skill-icon-${def.id}`);
    }
    push(assetLookup.iconPath('skillBase'), SKILL_BASE_KEY);
    push(assetLookup.iconPath('currency:lingshi'), 'currency-lingshi');
    push(assetLookup.iconPath('currency:jingwen'), 'currency-jingwen');
    for (const def of getAchievementDefs()) {
      push(assetLookup.iconPath(`achievement:${def.id}`), `ach-icon-${def.id}`);
    }
    push(assetLookup.iconPath('achievementBase'), ACHIEVEMENT_BASE_KEY);
    for (const titleDef of getTitleDefs()) {
      push(assetLookup.iconPath(`title:${titleDef.name}`), `title-${titleDef.name}`);
    }
    if (entries.length > 0) await loadAssetsWithFallback(this, entries);
    if (gen === this.generation && this.scene.isActive()) this.rebuildContent();
  }

  // -------------------------------------------------------------------------
  // 头部
  // -------------------------------------------------------------------------

  private buildHeader(): void {
    this.backButton = createButton(this, {
      x: 96,
      y: 42,
      width: 150,
      height: 48,
      label: '返回山门',
      variant: 'ghost',
      fontSize: 20,
      onClick: () => this.goMenu(),
    });
    this.backButton.container.setDepth(30);
    this.add
      .text(360, 42, spaced('修行'), {
        fontFamily: FONTS.title,
        fontSize: '36px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.6)', 6);
    this.updateHeaderStats();
  }

  private updateHeaderStats(): void {
    this.headerStats?.destroy(true);
    this.currencyIcons?.destroy(true);
    this.currencyIcons = null;
    const holder = this.add.container(0, 0).setDepth(5);
    const profile = buildHonorProfile(this.save);
    holder.add(
      this.add
        .text(360, 88, `行者 Lv.${this.save.playerLevel} · ${profile.title} · 荣誉 ${profile.honor}`, {
          fontFamily: FONTS.body,
          fontSize: '17px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0.5),
    );
    this.lingshiText = this.add
      .text(292, 120, `灵石 ${getResource(this.save, 'lingshi')}`, {
        fontFamily: FONTS.body,
        fontSize: '17px',
        color: CSS.cream,
      })
      .setOrigin(0.5);
    this.jingwenText = this.add
      .text(470, 120, `经文 ${getResource(this.save, 'jingwen')}`, {
        fontFamily: FONTS.body,
        fontSize: '17px',
        color: CSS.cream,
      })
      .setOrigin(0.5);
    holder.add([this.lingshiText, this.jingwenText]);

    // 等级进度条：expForLevel(level) → expForLevel(level+1)
    const g = this.add.graphics();
    const barX = 70;
    const barY = 140;
    const barW = 580;
    const barH = 24;
    g.fillStyle(COLORS.inkDeep, 0.9);
    g.fillRoundedRect(barX, barY, barW, barH, 12);
    g.lineStyle(1.5, COLORS.gold, 0.8);
    g.strokeRoundedRect(barX, barY, barW, barH, 12);
    const maxLevel = PROGRESSION_RULES.maxLevel;
    let ratio = 1;
    let label: string;
    if (this.save.playerLevel >= maxLevel) {
      label = '已至 Lv.50 · 圆满';
    } else {
      const current = expForLevel(this.save.playerLevel);
      const next = expForLevel(this.save.playerLevel + 1);
      ratio = Phaser.Math.Clamp((this.save.exp - current) / Math.max(1, next - current), 0, 1);
      label = `灵力 ${this.save.exp} / ${next}`;
    }
    if (ratio > 0) {
      g.fillStyle(COLORS.gold, 0.92);
      g.fillRoundedRect(barX + 2, barY + 2, Math.max(10, (barW - 4) * ratio), barH - 4, 10);
    }
    holder.add(g);
    holder.add(
      this.add
        .text(360, barY + barH / 2 + 1, label, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          fontStyle: 'bold',
          color: CSS.paperWarm,
        })
        .setOrigin(0.5),
    );
    this.headerStats = holder;
    this.updateHeaderIcons();
  }

  private updateHeaderIcons(): void {
    if (!this.lingshiText || !this.jingwenText) return;
    const lingshiKey = 'currency-lingshi';
    const jingwenKey = 'currency-jingwen';
    if (!this.textures.exists(lingshiKey) || !this.textures.exists(jingwenKey)) return;
    this.currencyIcons?.destroy(true);
    const holder = this.add.container(0, 0).setDepth(6);
    holder.add(
      this.add
        .image(this.lingshiText.x - this.lingshiText.width / 2 - 20, this.lingshiText.y, lingshiKey)
        .setDisplaySize(24, 24),
    );
    holder.add(
      this.add
        .image(this.jingwenText.x - this.jingwenText.width / 2 - 20, this.jingwenText.y, jingwenKey)
        .setDisplaySize(24, 24),
    );
    this.currencyIcons = holder;
  }

  private updateTabs(): void {
    this.tabSkills?.destroy();
    this.tabHonor?.destroy();
    this.tabSkills = createButton(this, {
      x: 270,
      y: 196,
      width: 190,
      height: 52,
      label: '技能',
      variant: this.activeTab === 'skills' ? 'gold' : 'ghost',
      fontSize: 24,
      onClick: () => this.setActiveTab('skills'),
    });
    this.tabHonor = createButton(this, {
      x: 450,
      y: 196,
      width: 190,
      height: 52,
      label: '荣誉',
      variant: this.activeTab === 'honor' ? 'gold' : 'ghost',
      fontSize: 24,
      onClick: () => this.setActiveTab('honor'),
    });
    this.tabSkills.container.setDepth(30);
    this.tabHonor.container.setDepth(30);
  }

  // -------------------------------------------------------------------------
  // 内容重建（页签切换 / 素材到位 / 购买等操作后）
  // -------------------------------------------------------------------------

  private setActiveTab(tab: 'skills' | 'honor'): void {
    if (this.transitioning) return;
    if (this.activeTab !== tab) {
      this.activeTab = tab;
      this.updateTabs();
    }
    this.rebuildContent();
  }

  private rebuildContent(): void {
    this.content?.destroy(true);
    this.maskShape?.destroy();
    this.content = null;
    this.maskShape = null;
    this.updateHeaderStats();
    this.updateSlotLine();

    const content = this.add.container(0, 0);
    content.setDepth(10);
    const maskShape = this.make.graphics({ x: 0, y: 0 }, false);
    maskShape.fillStyle(0xffffff, 1);
    maskShape.fillRect(0, VIEW_TOP, GAME_WIDTH, VIEW_BOTTOM - VIEW_TOP);
    content.setMask(maskShape.createGeometryMask());
    this.maskShape = maskShape;
    this.content = content;

    if (this.activeTab === 'skills') this.buildSkills();
    else this.buildHonor();

    this.scroll = 0;
    content.y = 0;
    this.updateDebug();
  }

  private updateSlotLine(): void {
    const slots = slotsForLevel(this.save.playerLevel);
    this.slotLine?.setText(
      this.activeTab === 'skills'
        ? `技能槽 ${this.save.equippedSkills.length} / ${slots} · 调整后下一局生效`
        : '',
    );
  }

  private maxScroll(): number {
    return Math.max(0, this.contentHeight - (VIEW_BOTTOM - VIEW_TOP));
  }

  // -------------------------------------------------------------------------
  // 技能页
  // -------------------------------------------------------------------------

  private buildSkills(): void {
    const content = this.content;
    if (!content) return;
    const defs = getSkillDefs();
    defs.forEach((def, index) => {
      const status = getSkillStatus(this.save, def);
      const cy = VIEW_TOP + LIST_TOP + index * (CARD_H + CARD_GAP) + CARD_H / 2;
      this.buildSkillCard(content, def, status, cy);
    });
    this.contentHeight = LIST_TOP + defs.length * CARD_H + (defs.length - 1) * CARD_GAP;
  }

  private buildSkillCard(
    content: Phaser.GameObjects.Container,
    def: SkillDef,
    status: SkillStatus,
    cy: number,
  ): void {
    const g = this.add.graphics();
    drawPanel(g, {
      x: (GAME_WIDTH - CARD_W) / 2,
      y: cy - CARD_H / 2,
      width: CARD_W,
      height: CARD_H,
      fill: COLORS.ink,
      fillAlpha: 0.92,
      radius: 16,
      corners: false,
      shadow: false,
      innerBorder: false,
    });
    content.add(g);
    this.buildSkillIcon(content, def, cy);

    const name = this.add
      .text(100, cy - 48, def.name, {
        fontFamily: FONTS.title,
        fontSize: '21px',
        fontStyle: 'bold',
        color: CSS.cream,
      })
      .setOrigin(0, 0.5);
    content.add(name);
    if (status.equipped) {
      const badge = this.add.container(100 + name.width + 16, cy - 48);
      const dot = this.add.graphics();
      dot.fillStyle(COLORS.goldBright, 1);
      dot.fillCircle(-4, 0, 4);
      badge.add(dot);
      badge.add(
        this.add
          .text(6, 0, '已装备', {
            fontFamily: FONTS.body,
            fontSize: '13px',
            fontStyle: 'bold',
            color: CSS.goldBright,
          })
          .setOrigin(0, 0.5),
      );
      content.add(badge);
    }
    content.add(
      this.add
        .text(100, cy - 20, status.level > 0 ? `Lv.${status.level}/${def.maxLevel}` : '未拥有', {
          fontFamily: FONTS.body,
          fontSize: '15px',
          fontStyle: 'bold',
          color: status.level > 0 ? CSS.goldBright : CSS.mist,
        })
        .setOrigin(0, 0.5),
    );

    const effectiveLevel = status.level > 0 ? status.level : 1;
    const effectText = def.effect.replace('{level}', String(effectiveLevel));
    const effectLines = wrapTextByWidth(effectText, 380, {
      fontFamily: FONTS.body,
      fontSize: 14,
    }).slice(0, 2);
    content.add(
      this.add
        .text(100, cy + 2, effectLines.join('\n'), {
          fontFamily: FONTS.body,
          fontSize: '14px',
          color: status.level > 0 ? CSS.goldPale : CSS.mist,
          lineSpacing: 4,
        })
        .setOrigin(0, 0),
    );

    let statusText: string;
    let statusColor: string;
    if (!status.unlocked) {
      statusText = `锁因：${status.unlockReason ?? '未达解锁条件'}`;
      statusColor = CSS.mist;
    } else if (status.level === 0) {
      const cost = status.unlockCost;
      const jingwenPart = cost && cost.jingwen > 0 ? ` · 经文 ${cost.jingwen}` : '';
      statusText = `解锁费用：灵石 ${cost?.lingshi ?? 0}${jingwenPart}`;
      statusColor = CSS.cream;
    } else if (status.level < def.maxLevel) {
      const cost = status.upgradeCost;
      statusText = `升级费用：灵石 ${cost?.lingshi ?? 0} · 经文 ${cost?.jingwen ?? 0} · 需 Lv.${status.upgradeRequireLevel ?? '?'}`;
      statusColor = status.canUpgrade ? CSS.successBright : CSS.dangerSoft;
    } else {
      statusText = '已臻化境';
      statusColor = CSS.goldBright;
    }
    content.add(
      this.add
        .text(100, cy + 40, statusText, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: statusColor,
        })
        .setOrigin(0, 0.5),
    );

    this.buildSkillButtons(content, def, status, cy);
  }

  private buildSkillIcon(
    content: Phaser.GameObjects.Container,
    def: SkillDef,
    cy: number,
  ): void {
    const iconKey = `skill-icon-${def.id}`;
    if (this.textures.exists(iconKey) || this.textures.exists(SKILL_BASE_KEY)) {
      if (this.textures.exists(SKILL_BASE_KEY)) {
        content.add(this.add.image(52, cy, SKILL_BASE_KEY));
      }
      if (this.textures.exists(iconKey)) {
        content.add(this.add.image(52, cy, iconKey).setDisplaySize(56, 56));
      }
      return;
    }
    const g = this.add.graphics();
    g.fillStyle(COLORS.inkSoft, 1);
    g.fillRoundedRect(20, cy - 32, 64, 64, 14);
    g.lineStyle(1.5, COLORS.gold, 0.7);
    g.strokeRoundedRect(20, cy - 32, 64, 64, 14);
    content.add(g);
    content.add(
      this.add
        .text(52, cy, def.glyph, { fontFamily: FONTS.kai, fontSize: '30px', color: CSS.goldPale })
        .setOrigin(0.5),
    );
  }

  /**
   * 拥有（level>0）的技能卡有两个独立按钮：
   * - 主按钮只负责「解锁 / 升级」（满级=已臻化境禁用；不可升级时禁用并保留点击区提示原因）；
   * - 副按钮负责「装备 / 卸下」（槽位满时禁用并保留点击区提示「技能槽已满」）。
   * 两按钮并排且不重叠：主 540×112、副 648×104（副按钮右侧贴卡边缘）。
   */
  private buildSkillButtons(
    content: Phaser.GameObjects.Container,
    def: SkillDef,
    status: SkillStatus,
    cy: number,
  ): void {
    const by = cy + 6;
    const bh = 52;
    const noop = (): void => undefined;
    const mainX = 540;
    const mainW = 112;
    const equipX = 648;
    const equipW = 104;

    let mainHandle: ButtonHandle;
    if (!status.unlocked) {
      mainHandle = createButton(this, {
        x: mainX, y: by, width: mainW, height: bh,
        label: '未解锁', variant: 'ghost', fontSize: 19, enabled: false,
        parent: content, onClick: noop,
      });
    } else if (status.level === 0) {
      mainHandle = createButton(this, {
        x: mainX, y: by, width: mainW, height: bh,
        label: '解锁', variant: 'gold', fontSize: 20,
        parent: content, onClick: () => this.tryPurchase(def.id),
      });
    } else if (status.level < def.maxLevel) {
      if (status.canUpgrade) {
        mainHandle = createButton(this, {
          x: mainX, y: by, width: mainW, height: bh,
          label: '升级', variant: 'gold', fontSize: 20,
          parent: content, onClick: () => this.tryUpgrade(def.id),
        });
      } else {
        mainHandle = createButton(this, {
          x: mainX, y: by, width: mainW, height: bh,
          label: '升级', variant: 'ghost', fontSize: 20, enabled: false,
          parent: content, onClick: noop,
        });
        // 禁用按钮无法触发 onClick：覆盖一层点击区，点击时提示失败原因。
        this.addClickZone(content, mainX, by, mainW, bh, () => this.tryUpgrade(def.id));
      }
    } else {
      mainHandle = createButton(this, {
        x: mainX, y: by, width: mainW, height: bh,
        label: '已臻化境', variant: 'ghost', fontSize: 18, enabled: false,
        parent: content, onClick: noop,
      });
    }
    this.skillButtonRects[def.id] = { ...mainHandle.rect };

    // 副按钮：装备 / 卸下（仅已拥有才显示）
    if (status.level <= 0 || !status.unlocked) return;
    let equipHandle: ButtonHandle;
    if (status.equipped) {
      equipHandle = createButton(this, {
        x: equipX, y: by, width: equipW, height: bh,
        label: '卸下', variant: 'ghost', fontSize: 20,
        parent: content, onClick: () => this.tryUnequip(def.id),
      });
    } else {
      const slots = slotsForLevel(this.save.playerLevel);
      if (this.save.equippedSkills.length >= slots) {
        equipHandle = createButton(this, {
          x: equipX, y: by, width: equipW, height: bh,
          label: '装备', variant: 'ghost', fontSize: 20, enabled: false,
          parent: content, onClick: noop,
        });
        this.addClickZone(content, equipX, by, equipW, bh, () => this.tryEquip(def.id));
      } else {
        equipHandle = createButton(this, {
          x: equipX, y: by, width: equipW, height: bh,
          label: '装备', variant: 'gold', fontSize: 20,
          parent: content, onClick: () => this.tryEquip(def.id),
        });
      }
    }
    this.skillEquipRects[def.id] = { ...equipHandle.rect };
  }

  private addClickZone(
    content: Phaser.GameObjects.Container,
    x: number,
    y: number,
    width: number,
    height: number,
    onClick: () => void,
  ): void {
    const zone = this.add.zone(x, y, width, height).setOrigin(0.5);
    content.add(zone);
    zone.setInteractive({ useHandCursor: true });
    zone.on('pointerup', () => onClick());
  }

  private tryPurchase(id: string): void {
    this.applySkillResult(purchaseSkill(this.save, id));
  }

  private tryUpgrade(id: string): void {
    this.applySkillResult(upgradeSkill(this.save, id));
  }

  private tryEquip(id: string): void {
    this.applySkillResult(equipSkill(this.save, id));
  }

  private tryUnequip(id: string): void {
    this.applySkillResult(unequipSkill(this.save, id));
  }

  private applySkillResult(result: { save: SaveData; error: string | null }): void {
    if (result.error) {
      showToast(this, result.error, { y: 1128 });
      return;
    }
    const saved = runtime.saveStore ? runtime.saveStore.save(result.save) : false;
    this.save = result.save;
    if (!saved) showToast(this, '无法保存', { y: 1128 });
    this.rebuildContent();
  }

  // -------------------------------------------------------------------------
  // 荣誉页
  // -------------------------------------------------------------------------

  private buildHonor(): void {
    const content = this.content;
    if (!content) return;
    const profile = buildHonorProfile(this.save);
    const defs = getAchievementDefs();
    const unlockedIds = new Set(computeAchievementState(this.save).unlockedIds);

    const sealKey = `title-${profile.title}`;
    if (this.textures.exists(sealKey)) {
      content.add(this.add.image(360, VIEW_TOP + 82, sealKey).setDisplaySize(96, 96));
    } else {
      createSeal(this, 360, VIEW_TOP + 82, profile.title, {
        size: 96,
        fontSize: 24,
        parent: content,
      });
    }
    content.add(
      this.add
        .text(360, VIEW_TOP + 156, `荣誉 ${profile.honor}`, {
          fontFamily: FONTS.title,
          fontSize: '34px',
          fontStyle: 'bold',
          color: CSS.goldBright,
        })
        .setOrigin(0.5)
        .setShadow(0, 2, 'rgba(0,0,0,0.5)', 5),
    );

    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: 60,
      y: VIEW_TOP + 184,
      width: 600,
      height: 206,
      fill: COLORS.ink,
      fillAlpha: 0.88,
      radius: 18,
      corners: false,
    });
    content.add(panelG);
    const rows = [
      `已点亮 ${profile.litCount} / 81`,
      `三档圆满 ${profile.perfectCount} 关`,
      `地狱通关 ${profile.hellClearCount} 关`,
      `地狱原始全对 ${profile.hellRawPerfectCount} 关`,
    ];
    rows.forEach((row, index) => {
      const bullet = this.add.graphics();
      bullet.fillStyle(COLORS.gold, 0.85);
      bullet.fillCircle(96, VIEW_TOP + 216 + index * 46, 3.5);
      content.add(bullet);
      content.add(
        this.add
          .text(112, VIEW_TOP + 216 + index * 46, row, {
            fontFamily: FONTS.body,
            fontSize: '17px',
            color: CSS.cream,
          })
          .setOrigin(0, 0.5),
      );
    });

    const dividerG = this.add.graphics();
    drawDivider(dividerG, 140, 580, VIEW_TOP + 400, COLORS.gold, 0.5);
    content.add(dividerG);

    defs.forEach((def, index) => {
      const cy = VIEW_TOP + HONOR_LIST_TOP + index * (HONOR_ROW_H + HONOR_ROW_GAP) + HONOR_ROW_H / 2;
      this.buildAchievementRow(content, def, cy, unlockedIds.has(def.id));
    });
    this.contentHeight =
      HONOR_LIST_TOP + defs.length * HONOR_ROW_H + (defs.length - 1) * HONOR_ROW_GAP;
  }

  private buildAchievementRow(
    content: Phaser.GameObjects.Container,
    def: AchievementDef,
    cy: number,
    unlocked: boolean,
  ): void {
    const row = this.add.container(0, 0);
    const g = this.add.graphics();
    drawPanel(g, {
      x: 20,
      y: cy - HONOR_ROW_H / 2,
      width: 680,
      height: HONOR_ROW_H,
      fill: COLORS.inkSoft,
      fillAlpha: 0.9,
      radius: 14,
      corners: false,
      shadow: false,
      innerBorder: false,
    });
    row.add(g);
    const iconKey = `ach-icon-${def.id}`;
    if (this.textures.exists(iconKey) || this.textures.exists(ACHIEVEMENT_BASE_KEY)) {
      if (this.textures.exists(ACHIEVEMENT_BASE_KEY)) {
        row.add(this.add.image(56, cy, ACHIEVEMENT_BASE_KEY).setDisplaySize(52, 52));
      }
      if (this.textures.exists(iconKey)) {
        row.add(this.add.image(56, cy, iconKey).setDisplaySize(44, 44));
      }
    } else {
      const circle = this.add.graphics();
      circle.fillStyle(COLORS.navyLight, 1);
      circle.fillCircle(56, cy, 26);
      circle.lineStyle(1.5, COLORS.gold, 0.5);
      circle.strokeCircle(56, cy, 26);
      row.add(circle);
      row.add(
        this.add
          .text(56, cy, Array.from(def.name)[0] ?? '成', {
            fontFamily: FONTS.kai,
            fontSize: '20px',
            color: CSS.mistPale,
          })
          .setOrigin(0.5),
      );
    }
    row.add(
      this.add
        .text(104, cy - 20, def.name, {
          fontFamily: FONTS.body,
          fontSize: '18px',
          fontStyle: 'bold',
          color: unlocked ? CSS.goldBright : CSS.mist,
        })
        .setOrigin(0, 0.5),
    );
    row.add(
      this.add
        .text(104, cy + 14, def.description, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: CSS.mist,
        })
        .setOrigin(0, 0.5),
    );
    row.add(
      this.add
        .text(652, cy - 8, `+${def.honor}`, {
          fontFamily: FONTS.title,
          fontSize: '17px',
          fontStyle: 'bold',
          color: unlocked ? CSS.goldBright : CSS.mist,
        })
        .setOrigin(1, 0.5),
    );
    row.setAlpha(unlocked ? 1 : 0.55);
    content.add(row);
  }

  // -------------------------------------------------------------------------
  // 输入
  // -------------------------------------------------------------------------

  private setupInput(): void {
    this.input.on('pointerdown', this.handlePointerDown, this);
    this.input.on('pointermove', this.handlePointerMove, this);
    this.input.on('pointerup', this.handlePointerUp, this);
    this.input.on('pointerupoutside', this.handlePointerUp, this);
    this.input.on('wheel', this.handleWheel, this);
    this.input.keyboard?.on('keydown', this.handleKey, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.off('pointerdown', this.handlePointerDown, this);
      this.input.off('pointermove', this.handlePointerMove, this);
      this.input.off('pointerup', this.handlePointerUp, this);
      this.input.off('pointerupoutside', this.handlePointerUp, this);
      this.input.off('wheel', this.handleWheel, this);
      this.input.keyboard?.off('keydown', this.handleKey, this);
    });
  }

  private handlePointerDown(pointer: Phaser.Input.Pointer): void {
    if (this.transitioning) return;
    if (pointer.y < VIEW_TOP || pointer.y > VIEW_BOTTOM) return;
    // 按在按钮/点击区上时不启动拖动，避免滚动误触按钮。
    if (this.input.hitTestPointer(pointer).length > 0) return;
    this.drag = {
      pointerId: pointer.id,
      startY: pointer.y,
      startScroll: this.scroll,
      moved: false,
    };
  }

  private handlePointerMove(pointer: Phaser.Input.Pointer): void {
    const drag = this.drag;
    if (!drag || drag.pointerId !== pointer.id) return;
    const deltaY = pointer.y - drag.startY;
    if (!drag.moved && Math.abs(deltaY) > 8) drag.moved = true;
    if (drag.moved) this.setScroll(drag.startScroll - deltaY);
  }

  private handlePointerUp(pointer: Phaser.Input.Pointer): void {
    if (this.drag?.pointerId === pointer.id) this.drag = null;
  }

  private handleWheel(
    pointer: Phaser.Input.Pointer,
    _over: Phaser.GameObjects.GameObject[],
    _deltaX: number,
    deltaY: number,
    _deltaZ: number,
  ): void {
    if (this.transitioning) return;
    if (pointer.y < VIEW_TOP || pointer.y > VIEW_BOTTOM) return;
    this.setScroll(this.scroll + deltaY * 0.82);
  }

  private setScroll(next: number): void {
    this.scroll = Phaser.Math.Clamp(next, 0, this.maxScroll());
    if (this.content) this.content.y = -this.scroll;
  }

  private handleKey(event: KeyboardEvent): void {
    if (this.transitioning) return;
    if (event.key === 'Escape' || event.key === 'Backspace') {
      event.preventDefault();
      this.goMenu();
    } else if (event.key === '1') {
      event.preventDefault();
      this.setActiveTab('skills');
    } else if (event.key === '2') {
      event.preventDefault();
      this.setActiveTab('honor');
    }
  }

  private goMenu(): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.start('MainMenuScene', {});
  }

  // -------------------------------------------------------------------------
  // 调试快照
  // -------------------------------------------------------------------------

  private updateDebug(): void {
    const maxLevel = PROGRESSION_RULES.maxLevel;
    const level = this.save.playerLevel;
    const profile = buildHonorProfile(this.save);
    const achievementState = computeAchievementState(this.save);

    const buttons: Record<string, DebugButton> = {};
    if (this.backButton) buttons.back = { ...this.backButton.rect, enabled: true };
    if (this.tabSkills) buttons['tab-skills'] = { ...this.tabSkills.rect, enabled: true };
    if (this.tabHonor) buttons['tab-honor'] = { ...this.tabHonor.rect, enabled: true };
    const emptyRect = { x: 0, y: 0, width: 0, height: 0, label: '', enabled: false };
    const skills: DebugTrainingSkill[] = getSkillDefs().map((def) => {
      const status = getSkillStatus(this.save, def);
      const iconRaw = assetLookup.iconPath(`skill:${def.id}`);
      return {
        id: def.id,
        name: def.name,
        glyph: def.glyph,
        level: status.level,
        maxLevel: def.maxLevel,
        unlocked: status.unlocked,
        unlockReason: status.unlockReason,
        unlockCost: status.unlockCost,
        canUpgrade: status.canUpgrade,
        upgradeReason: status.upgradeReason,
        upgradeCost: status.upgradeCost,
        upgradeRequireLevel: status.upgradeRequireLevel,
        equipped: status.equipped,
        effect: def.effect.replace('{level}', String(status.level > 0 ? status.level : 1)),
        button: { ...(this.skillButtonRects[def.id] ?? emptyRect) },
        icon: iconRaw ? resolveAssetUrl(iconRaw) : null,
      };
    });
    for (const def of getSkillDefs()) {
      const rect = this.skillButtonRects[def.id];
      if (rect) buttons[`skill-${def.id}`] = { ...rect };
      const equipRect = this.skillEquipRects[def.id];
      if (equipRect) buttons[`skill-${def.id}-equip`] = { ...equipRect };
    }
    const achievements: DebugTrainingAchievement[] = getAchievementDefs().map((def) => ({
      id: def.id,
      name: def.name,
      description: def.description,
      honor: def.honor,
      unlocked: achievementState.unlockedIds.includes(def.id),
    }));

    patchDebug({
      scene: 'TrainingScene',
      title: '修行',
      buttons,
      training: {
        playerLevel: level,
        exp: this.save.exp,
        nextLevelExp: level >= maxLevel ? -1 : expForLevel(level + 1),
        maxLevel,
        slots: slotsForLevel(level),
        equippedCount: this.save.equippedSkills.length,
        title: profile.title,
        honor: profile.honor,
        lingshi: getResource(this.save, 'lingshi'),
        jingwen: getResource(this.save, 'jingwen'),
        activeTab: this.activeTab,
        skills,
        achievements,
        profile: {
          litCount: profile.litCount,
          perfectCount: profile.perfectCount,
          hellClearCount: profile.hellClearCount,
          hellRawPerfectCount: profile.hellRawPerfectCount,
        },
      },
      map: null,
      quiz: null,
      result: null,
      codex: null,
    });
  }
}
