import Phaser from 'phaser';
import { patchDebug, resetDebugScene } from '../app/debug';
import type { DebugButton, DebugTrainingAchievement, DebugTrainingSkill } from '../app/debug';
import { runtime } from '../app/runtime';
import { COMBAT_FORMS_CONFIG, GAME_HEIGHT, GAME_WIDTH, PROGRESSION_RULES, TOTAL_LEVELS } from '../config/gameConfig';
import type {
  CombatFormDef,
  DivineArtDef,
  EquipmentDef,
  PartyCharacterDef,
  SkillRpgDef,
  SkillTarget,
  SystemSourceRef,
  TreasureDef,
  TreasureSourceDef,
} from '../config/gameConfig';
import { computeAchievementState, getAchievementDefs, titleForHonor } from '../domain/achievements';
import { expForLevel } from '../domain/progression';
import {
  createInitialSaveV4,
  toAchievementView,
} from '../domain/rpg/progress';
import type { SaveDataV4 } from '../domain/rpg/progress';
import { rarityLabel, starsForRarity, treasureAnchorSummary } from '../domain/rpg/treasureMeta';
import { sumTreasureStats } from '../domain/rpg/treasureDrop';
import {
  getDivineArtEntries,
  getEquipmentEntries,
  getSkillEntries,
  getTreasureEntries,
  isApproved,
} from '../domain/rpg/systems';
import { getPartyCharacters } from '../domain/rpg/team';
import { assetLookup, resolveAssetUrl } from '../services/assetMap';
import { audio } from '../services/audio';
import { loadAssetsWithFallback } from '../services/assetLoader';
import type { AssetEntry } from '../services/assetLoader';
import {
  createButton,
  createScreenFrame,
  createSeal,
  drawDivider,
  drawPanel,
} from '../ui/components';
import type { ButtonHandle } from '../ui/components';
import { spaced, wrapTextByWidth } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';

const SYS_BASE_KEY = 'sys-icon-base';
const ACH_BASE_KEY = 'ach-base';
const PARTY_PREFIX = 'party-char-';

interface SystemMeta {
  id: 'skill' | 'equipment' | 'treasure' | 'divine';
  name: string;
  glyph: string;
  color: number;
}

/** 四大体系：技能 / 装备 / 宝物（原法宝，内部 id 保留 treasure）/ 神通（真实目录，audit 决定是否生效）。 */
const SYSTEMS: readonly SystemMeta[] = [
  { id: 'skill', name: '技能', glyph: '技', color: 0x3d9a80 },
  { id: 'equipment', name: '装备', glyph: '备', color: 0xd4a017 },
  { id: 'treasure', name: '宝物', glyph: '宝', color: 0xc41e3a },
  { id: 'divine', name: '神通', glyph: '神', color: 0x5a4a8a },
] as const;

type SystemId = (typeof SYSTEMS)[number]['id'];

const ROLE_LABELS: Record<PartyCharacterDef['role'], string> = {
  core: '核心',
  fighter: '战斗',
  support: '支援',
};

const EQUIP_TYPE_LABELS: Record<EquipmentDef['type'], string> = {
  weapon: '武器',
  armor: '防具',
  trinket: '饰物',
  item: '道具',
};

const ELEMENT_LABELS: Record<string, string> = { fire: '火', water: '水', wind: '风' };

const CARD_Y = 292;
const CARD_W = 270;
const CARD_H = 232;
const CARD_XS = [205, 495, 785, 1075];

const DETAIL_PANEL_X = 90;
const DETAIL_PANEL_Y = 60;
const DETAIL_PANEL_W = 1100;
const DETAIL_PANEL_H = 600;
const DETAIL_LIST_TOP = 132;
const DETAIL_LIST_BOTTOM = 612;
const DETAIL_ROW_H = 84;
const DETAIL_ROW_W = 1044;
const DETAIL_ROW_X = 118;

/** 明细层条目行的展示模型（四体系归一化）。 */
interface CatalogRow {
  id: string;
  name: string;
  holder: string;
  approved: boolean;
  /** 体系行：气 N / 每场 N 次 · 来源 / 主动·被动… */
  meta: string;
  description: string;
  sourceText: string;
  /** 类型徽标（技能册：招式/变化/口诵/分身/装备护持/形态/被动；取代审核标位置） */
  badge?: string;
}

interface DetailDragState {
  pointerId: number;
  startY: number;
  startScroll: number;
  moved: boolean;
}

/**
 * 修行页（横屏 1280×720 · V4 存档只读）：
 * - 顶部：返回山门 / 「修行」 / 行者等级·称号·荣誉 / 灵石·经文 / 等级进度条；
 * - 页签：技能（四大体系目录卡 + 队伍栏）、荣誉（称号印章 + 档案 + 11 项成就）；
 * - 点体系卡弹明细层：全部条目（含候选，audit=candidate 标「待核」），只读展示；
 * - 「宝物」卡展示真实携带状态（save.treasures.loadout）与「前往西游法宝录」跳转（不写档、不造第二套配置）；
 * - 队伍栏每角色补一行四体系条目计数（技能/神通/装备/道具；宝物为队伍共用，不列）。
 */
export class TrainingScene extends Phaser.Scene {
  private generation = 0;
  private transitioning = false;
  private save!: SaveDataV4;
  private activeTab: 'skills' | 'honor' = 'skills';
  private backButton?: ButtonHandle;
  private tabSkills?: ButtonHandle;
  private tabHonor?: ButtonHandle;
  private gotoTreasuresButton?: ButtonHandle;
  private headerStats: Phaser.GameObjects.Container | null = null;
  private contentRoot: Phaser.GameObjects.Container | null = null;
  private focusOutline?: Phaser.GameObjects.Graphics;
  private focusedSystem: SystemId = 'skill';
  private detailRoot: Phaser.GameObjects.Container | null = null;
  private detailClose?: ButtonHandle;
  private detailList: Phaser.GameObjects.Container | null = null;
  private detailMask: Phaser.GameObjects.Graphics | null = null;
  private detailOutline: Phaser.GameObjects.Graphics | null = null;
  private detailSystem: SystemId | null = null;
  /** 角色技能册明细层（issue #4 §8.3）：非 null 时明细层展示该角色技能册 */
  private detailChar: string | null = null;
  private detailEntries: CatalogRow[] = [];
  private detailScroll = 0;
  private detailSelected = 0;
  private detailDrag: DetailDragState | null = null;

  constructor() {
    super('TrainingScene');
  }

  init(): void {
    this.transitioning = false;
    this.activeTab = 'skills';
    this.backButton = undefined;
    this.tabSkills = undefined;
    this.tabHonor = undefined;
    this.gotoTreasuresButton = undefined;
    this.headerStats = null;
    this.contentRoot = null;
    this.focusOutline = undefined;
    this.focusedSystem = 'skill';
    this.detailRoot = null;
    this.detailClose = undefined;
    this.detailList = null;
    this.detailMask = null;
    this.detailOutline = null;
    this.detailSystem = null;
    this.detailChar = null;
    this.detailEntries = [];
    this.detailScroll = 0;
    this.detailSelected = 0;
    this.detailDrag = null;
  }

  create(): void {
    resetDebugScene('TrainingScene', '修行');
    this.generation += 1;
    this.cameras.main.setBackgroundColor('#06121f');
    this.cameras.main.fadeIn(220, 6, 17, 31);
    this.save = runtime.saveStore ? runtime.saveStore.loadV4() : createInitialSaveV4();
    audio.attach(this);
    audio.playBgm('training');

    this.buildProceduralBackground();
    createScreenFrame(this, { alpha: 0.32 });
    this.buildHeader();
    this.updateTabs();
    this.rebuildContent();
    this.setupInput();
    void this.loadSceneAssets();
  }

  // -------------------------------------------------------------------------
  // 背景与素材
  // -------------------------------------------------------------------------

  private buildProceduralBackground(): void {
    const g = this.add.graphics();
    g.fillGradientStyle(0x06121f, 0x06121f, 0x0c2032, 0x0c2032, 1);
    g.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    g.fillStyle(0x1a2a4a, 0.3);
    g.fillCircle(170, 190, 260);
    g.fillStyle(0x10263a, 0.35);
    g.fillCircle(1140, 560, 300);
    g.fillStyle(0x113246, 0.2);
    g.fillCircle(640, 380, 340);
  }

  /** 单批加载全部素材（背景 / 货币 / 四体系图标 / 成就 / 称号 / 队伍立绘），成功后重绘。 */
  private async loadSceneAssets(): Promise<void> {
    const gen = this.generation;
    const entries: AssetEntry[] = [];
    const push = (raw: string | null, key: string): void => {
      if (raw && !this.textures.exists(key)) entries.push({ key, path: resolveAssetUrl(raw) });
    };
    push(assetLookup.scenePath('pageTraining'), 'page-training-bg');
    push(assetLookup.iconPath('currency:lingshi'), 'currency-lingshi');
    push(assetLookup.iconPath('currency:jingwen'), 'currency-jingwen');
    push(assetLookup.iconPath('skillBase'), SYS_BASE_KEY);
    for (const sys of SYSTEMS) push(assetLookup.iconPath(`skill:${sys.id}`), `sys-icon-${sys.id}`);
    push(assetLookup.iconPath('achievementBase'), ACH_BASE_KEY);
    for (const def of getAchievementDefs()) {
      push(assetLookup.iconPath(`achievement:${def.id}`), `ach-icon-${def.id}`);
    }
    const title = titleForHonor(this.save.honor);
    push(assetLookup.iconPath(`title:${title}`), `title-${title}`);
    for (const char of getPartyCharacters()) {
      push(assetLookup.characterPath(char.portraitKey), `${PARTY_PREFIX}${char.id}`);
    }
    if (entries.length > 0) await loadAssetsWithFallback(this, entries);
    if (gen !== this.generation || !this.scene.isActive()) return;
    if (this.textures.exists('page-training-bg')) {
      this.add
        .image(GAME_WIDTH / 2, GAME_HEIGHT / 2, 'page-training-bg')
        .setDisplaySize(GAME_WIDTH, GAME_HEIGHT)
        .setDepth(1);
    }
    this.updateHeaderStats();
    this.rebuildContent();
  }

  // -------------------------------------------------------------------------
  // 头部
  // -------------------------------------------------------------------------

  private buildHeader(): void {
    this.backButton = createButton(this, {
      x: 118,
      y: 48,
      width: 150,
      height: 48,
      label: '返回山门',
      variant: 'ghost',
      fontSize: 20,
      onClick: () => this.goMenu(),
    });
    this.backButton.container.setDepth(30);
    this.add
      .text(640, 40, spaced('修行'), {
        fontFamily: FONTS.title,
        fontSize: '34px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.6)', 6)
      .setDepth(30);
    this.updateHeaderStats();
  }

  private updateHeaderStats(): void {
    this.headerStats?.destroy(true);
    const holder = this.add.container(0, 0).setDepth(6);
    const title = titleForHonor(this.save.honor);
    const line1 = this.add
      .text(1230, 24, `行者 Lv.${this.save.playerLevel} · 称号「${title}」 · 荣誉 ${this.save.honor}`, {
        fontFamily: FONTS.body,
        fontSize: '16px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(1, 0.5);
    holder.add(line1);

    const lingshiText = this.add
      .text(975, 58, `灵石 ${this.save.inventory.lingshi}`, {
        fontFamily: FONTS.body,
        fontSize: '16px',
        color: CSS.cream,
      })
      .setOrigin(0.5);
    const jingwenText = this.add
      .text(1165, 58, `经文 ${this.save.inventory.jingwen}`, {
        fontFamily: FONTS.body,
        fontSize: '16px',
        color: CSS.cream,
      })
      .setOrigin(0.5);
    holder.add([lingshiText, jingwenText]);
    if (this.textures.exists('currency-lingshi')) {
      holder.add(
        this.add
          .image(lingshiText.x - lingshiText.width / 2 - 18, lingshiText.y, 'currency-lingshi')
          .setDisplaySize(22, 22),
      );
    }
    if (this.textures.exists('currency-jingwen')) {
      holder.add(
        this.add
          .image(jingwenText.x - jingwenText.width / 2 - 18, jingwenText.y, 'currency-jingwen')
          .setDisplaySize(22, 22),
      );
    }

    // 等级进度条：expForLevel(level) → expForLevel(level+1)，满级显示圆满。
    const g = this.add.graphics();
    const barX = 380;
    const barY = 82;
    const barW = 520;
    const barH = 22;
    g.fillStyle(COLORS.inkDeep, 0.9);
    g.fillRoundedRect(barX, barY, barW, barH, 11);
    g.lineStyle(1.5, COLORS.gold, 0.8);
    g.strokeRoundedRect(barX, barY, barW, barH, 11);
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
      g.fillRoundedRect(barX + 2, barY + 2, Math.max(10, (barW - 4) * ratio), barH - 4, 9);
    }
    holder.add(g);
    holder.add(
      this.add
        .text(640, barY + barH / 2 + 1, label, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          fontStyle: 'bold',
          color: CSS.paperWarm,
        })
        .setOrigin(0.5),
    );
    this.headerStats = holder;
  }

  private updateTabs(): void {
    this.tabSkills?.destroy();
    this.tabHonor?.destroy();
    this.tabSkills = createButton(this, {
      x: 470,
      y: 136,
      width: 170,
      height: 46,
      label: '技能',
      variant: this.activeTab === 'skills' ? 'gold' : 'ghost',
      fontSize: 22,
      onClick: () => this.setActiveTab('skills'),
    });
    this.tabHonor = createButton(this, {
      x: 660,
      y: 136,
      width: 170,
      height: 46,
      label: '荣誉',
      variant: this.activeTab === 'honor' ? 'gold' : 'ghost',
      fontSize: 22,
      onClick: () => this.setActiveTab('honor'),
    });
    this.tabSkills.container.setDepth(30);
    this.tabHonor.container.setDepth(30);
  }

  private setActiveTab(tab: 'skills' | 'honor'): void {
    if (this.transitioning || this.detailRoot) return;
    if (this.activeTab !== tab) {
      this.activeTab = tab;
      this.updateTabs();
    }
    this.rebuildContent();
  }

  private rebuildContent(): void {
    this.contentRoot?.destroy(true);
    this.focusOutline?.destroy();
    this.focusOutline = undefined;
    this.gotoTreasuresButton = undefined;
    const content = this.add.container(0, 0).setDepth(10);
    this.contentRoot = content;
    if (this.activeTab === 'skills') this.buildSkills(content);
    else this.buildHonor(content);
    this.updateDebug();
  }

  // -------------------------------------------------------------------------
  // 四大体系目录（只读展示，audit=candidate 标「待核」）
  // -------------------------------------------------------------------------

  private catalogRowsFor(sysId: SystemId): CatalogRow[] {
    switch (sysId) {
      case 'skill':
        return getSkillEntries().map((entry) => ({
          id: entry.id,
          name: entry.name,
          holder: this.holderName(entry.holder),
          approved: isApproved(entry),
          meta: `气 ${entry.cost}`,
          description: entry.description,
          sourceText: this.sourceText(entry.source),
        }));
      case 'equipment':
        return getEquipmentEntries().map((entry) => this.equipmentRow(entry));
      case 'treasure':
        return getTreasureEntries().map((entry) => this.treasureRow(entry));
      case 'divine':
        return getDivineArtEntries().map((entry) => this.divineRow(entry));
    }
  }

  /** 当前已携带宝物所在槽位（0 起始）；未携带返回 null。 */
  private carriedSlot(id: string): number | null {
    const index = this.save.treasures.loadout.indexOf(id);
    return index >= 0 ? index : null;
  }

  /**
   * 宝物目录行：只读 save.treasures（不另造配置）；
   * meta 用新 TreasureDef 的稀有度/每场次数/携带状态，来源列用锚点摘要 + 新 TreasureSourceDef 回目/摘录。
   */
  private treasureRow(entry: TreasureDef): CatalogRow {
    const owned = this.save.treasures.owned.includes(entry.id);
    const slot = this.carriedSlot(entry.id);
    const rarity = `${rarityLabel(entry.rarity)} ${'★'.repeat(starsForRarity(entry.rarity))}`;
    const carried = slot !== null ? `已携带 · 第 ${slot + 1} 槽` : owned ? '已收录 · 未携带' : '未获得';
    const anchor = entry.legacy ? '旧版珍藏' : treasureAnchorSummary(entry);
    return {
      id: entry.id,
      name: entry.name,
      holder: this.holderName(entry.holder),
      approved: isApproved(entry),
      meta: `每场 ${entry.usesPerBattle} 次 · ${rarity} · ${carried}`,
      description: entry.description,
      sourceText: `${anchor} ｜ ${this.sourceText(entry.source)}`,
    };
  }

  private equipmentRow(entry: EquipmentDef): CatalogRow {
    const typeLabel = EQUIP_TYPE_LABELS[entry.type];
    let meta = `类型 ${typeLabel}`;
    if (entry.type === 'item' && entry.usesPerBattle !== undefined) {
      meta += ` · 每场 ${entry.usesPerBattle} 次`;
    }
    const passive = this.passiveSummary(entry.passive);
    if (passive) meta += ` · ${passive}`;
    return {
      id: entry.id,
      name: entry.name,
      holder: this.holderName(entry.holder),
      approved: isApproved(entry),
      meta,
      description: entry.description,
      sourceText: this.sourceText(entry.source),
    };
  }

  private divineRow(entry: DivineArtDef): CatalogRow {
    let meta: string;
    if (entry.mode === 'active') {
      meta = `主动 · 气 ${entry.cost ?? 0}`;
      if (entry.usesPerBattle !== undefined) meta += ` · 每场 ${entry.usesPerBattle} 次`;
    } else {
      const passive = this.divinePassiveText(entry);
      meta = passive ? `被动 · ${passive}` : '被动';
    }
    return {
      id: entry.id,
      name: entry.name,
      holder: this.holderName(entry.holder),
      approved: isApproved(entry),
      meta,
      description: entry.description,
      sourceText: this.sourceText(entry.source),
    };
  }

  private holderName(holder: string): string {
    if (holder === 'party') return '队伍共用';
    return getPartyCharacters().find((char) => char.id === holder)?.name ?? holder;
  }

  /** 有效点亮难数（顺序前缀内且已通关；与旧 getLitCountV3 语义一致，读取 V4 存档）。 */
  private countLitLevels(): number {
    let count = 0;
    for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
      if (nan <= this.save.unlockedNan && (this.save.cleared[String(nan)] ?? []).length > 0) count += 1;
    }
    return count;
  }

  /** 四体系来源（SystemSourceRef）与宝物来源（TreasureSourceDef，来历/遭遇回目分开）统一文本。 */
  private sourceText(source: SystemSourceRef | TreasureSourceDef): string {
    if ('chapter' in source) return source.quote ? `${source.chapter}「${source.quote}」` : source.chapter;
    return source.quote ? `${source.originChapter}「${source.quote}」` : source.originChapter;
  }

  private passiveSummary(passive: EquipmentDef['passive']): string {
    if (!passive) return '';
    const parts: string[] = [];
    if (passive.atkFlat) parts.push(`攻击 +${passive.atkFlat}`);
    if (passive.defFlat) parts.push(`防御 +${passive.defFlat}`);
    if (passive.magFlat) parts.push(`法强 +${passive.magFlat}`);
    if (passive.mdefFlat) parts.push(`法防 +${passive.mdefFlat}`);
    if (passive.spdFlat) parts.push(`速度 +${passive.spdFlat}`);
    if (passive.mpFlat) parts.push(`法力上限 +${passive.mpFlat}`);
    if (passive.hpPct) parts.push(`气血 +${Math.round(passive.hpPct * 100)}%`);
    if (passive.ignoreDefPct) parts.push(`无视防御 ${Math.round(passive.ignoreDefPct * 100)}%`);
    if (passive.comboDamagePct) parts.push(`连对伤害 +${Math.round(passive.comboDamagePct * 100)}%`);
    if (passive.dmgVsDemonPct) parts.push(`对妖伤害 +${Math.round(passive.dmgVsDemonPct * 100)}%`);
    if (passive.qiRegenPct) parts.push(`每回气 +${Math.round(passive.qiRegenPct * 100)}%`);
    if (passive.mpRegenPct) parts.push(`每回蓝 +${Math.round(passive.mpRegenPct * 100)}%`);
    if (passive.deathSave) {
      parts.push(`免死一次（${Math.round((passive.deathSaveHealPct ?? 0.5) * 100)}% 气血起身）`);
    }
    const immune = (passive.immuneTo ?? []).map((element) => ELEMENT_LABELS[element] ?? element);
    if (immune.length > 0) parts.push(`免疫${immune.join('、')}系`);
    if (passive.bindJinguzhou) parts.push('剧情绑定·紧箍儿咒联动');
    return parts.join('，');
  }

  private divinePassiveText(entry: DivineArtDef): string {
    if (!entry.passive) return '';
    const parts: string[] = [];
    if (entry.passive.firstStrike) parts.push('每场先手一次');
      if (entry.passive.seeThrough !== undefined) parts.push(`伪装阶段自动识破 ${entry.passive.seeThrough} 次`);
    for (const [element, reduce] of Object.entries(entry.passive.elementReduce ?? {})) {
      parts.push(`${ELEMENT_LABELS[element] ?? element}系减伤 ${Math.round(reduce * 100)}%`);
    }
    return parts.join('，');
  }

  private systemStats(sysId: SystemId): { total: number; approved: number } {
    const rows = this.catalogRowsFor(sysId);
    return { total: rows.length, approved: rows.filter((row) => row.approved).length };
  }

  private buildSkills(content: Phaser.GameObjects.Container): void {
    SYSTEMS.forEach((sys, index) => {
      const cx = CARD_XS[index]!;
      const stats = this.systemStats(sys.id);
      const g = this.add.graphics();
      drawPanel(g, {
        x: cx - CARD_W / 2,
        y: CARD_Y - CARD_H / 2,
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

      const iconKey = `sys-icon-${sys.id}`;
      if (this.textures.exists(iconKey)) {
        content.add(this.add.image(cx, CARD_Y - 58, iconKey).setDisplaySize(64, 64));
      } else {
        const block = this.add.graphics();
        block.fillStyle(sys.color, 1);
        block.fillRoundedRect(cx - 36, CARD_Y - 90, 72, 72, 14);
        block.lineStyle(1.5, COLORS.gold, 0.7);
        block.strokeRoundedRect(cx - 36, CARD_Y - 90, 72, 72, 14);
        content.add(block);
        content.add(
          this.add
            .text(cx, CARD_Y - 54, sys.glyph, {
              fontFamily: FONTS.kai,
              fontSize: '30px',
              fontStyle: 'bold',
              color: CSS.paperWarm,
            })
            .setOrigin(0.5),
        );
      }
      content.add(
        this.add
          .text(cx, CARD_Y + 2, spaced(sys.name), {
            fontFamily: FONTS.title,
            fontSize: '21px',
            fontStyle: 'bold',
            color: CSS.cream,
          })
          .setOrigin(0.5),
      );
      content.add(
        this.add
          .text(cx, CARD_Y + 32, `条目 ${stats.total} · 生效 ${stats.approved}`, {
            fontFamily: FONTS.body,
            fontSize: '15px',
            fontStyle: 'bold',
            color: CSS.goldPale,
          })
          .setOrigin(0.5),
      );
      if (sys.id === 'treasure') {
        // 宝物卡展示真实携带状态：已携带 X/3 + 名称（或「未携带」）；配置/跳转均由西游法宝录统一承载。
        this.buildTreasureCardStatus(content, cx);
      } else {
        const preview = this.catalogRowsFor(sys.id).slice(0, 2);
        preview.forEach((row, previewIndex) => {
          const lines = wrapTextByWidth(row.name, CARD_W - 48, {
            fontFamily: FONTS.body,
            fontSize: 13,
          });
          const shown = lines[0] ?? '';
          content.add(
            this.add
              .text(cx, CARD_Y + 58 + previewIndex * 20, `· ${lines.length > 1 ? `${shown}…` : shown}`, {
                fontFamily: FONTS.body,
                fontSize: '13px',
                color: CSS.mist,
              })
              .setOrigin(0.5, 0),
          );
        });
      }

      // 审核徽标：全部候选 → 待核；全部生效 → 已审核；部分 → 生效 M
      let badgeText: string;
      let badgeFill: number;
      if (stats.total > 0 && stats.approved === 0) {
        badgeText = '待核';
        badgeFill = COLORS.redDeep;
      } else if (stats.total > 0 && stats.approved >= stats.total) {
        badgeText = '已审核';
        badgeFill = COLORS.success;
      } else {
        badgeText = stats.total > 0 ? `生效 ${stats.approved}` : '暂无';
        badgeFill = COLORS.goldDark;
      }
      const badgeTextObj = this.add
        .text(0, 0, badgeText, {
          fontFamily: FONTS.body,
          fontSize: '12px',
          fontStyle: 'bold',
          color: CSS.paperWarm,
        })
        .setOrigin(0.5);
      const badgeW = badgeTextObj.width + 20;
      const badgeG = this.add.graphics();
      badgeG.fillStyle(badgeFill, 0.95);
      badgeG.fillRoundedRect(
        cx + CARD_W / 2 - badgeW / 2 - 10,
        CARD_Y - CARD_H / 2 + 12,
        badgeW,
        22,
        11,
      );
      badgeG.lineStyle(1, COLORS.goldBright, 0.45);
      badgeG.strokeRoundedRect(
        cx + CARD_W / 2 - badgeW / 2 - 10,
        CARD_Y - CARD_H / 2 + 12,
        badgeW,
        22,
        11,
      );
      badgeTextObj.setPosition(cx + CARD_W / 2 - 10, CARD_Y - CARD_H / 2 + 23);
      content.add(badgeG);
      content.add(badgeTextObj);

      const zone = this.add.zone(cx, CARD_Y, CARD_W, CARD_H).setOrigin(0.5);
      content.add(zone);
      zone.setInteractive({ useHandCursor: true });
      zone.on('pointerup', () => this.openSystemDetail(sys.id));
    });

    // 「宝物」卡下方跳转按钮（仅技能/体系页签）：前往西游法宝录配置携带。
    this.gotoTreasuresButton = createButton(this, {
      x: CARD_XS[2]!,
      y: 429,
      width: 224,
      height: 38,
      label: '前往西游法宝录',
      variant: 'ghost',
      fontSize: 15,
      parent: content,
      onClick: () => this.gotoTreasuresCodex(),
    });

    this.buildPartyBar(content);
    this.drawFocusOutline();
  }

  /** 宝物卡状态区：已携带 X / 3 + 已携带名称（最多两行）或「未携带」。 */
  private buildTreasureCardStatus(content: Phaser.GameObjects.Container, cx: number): void {
    const carried = this.save.treasures.loadout.filter((id): id is string => typeof id === 'string');
    const names = carried.map((id) => getTreasureEntries().find((entry) => entry.id === id)?.name ?? id);
    content.add(
      this.add
        .text(cx, CARD_Y + 55, `已携带 ${carried.length} / 3`, {
          fontFamily: FONTS.body,
          fontSize: '14px',
          fontStyle: 'bold',
          color: carried.length > 0 ? CSS.goldBright : CSS.mist,
        })
        .setOrigin(0.5),
    );
    if (names.length === 0) {
      content.add(
        this.add
          .text(cx, CARD_Y + 78, '未携带', {
            fontFamily: FONTS.body,
            fontSize: '13px',
            color: CSS.mist,
          })
          .setOrigin(0.5)
          .setAlpha(0.9),
      );
      return;
    }
    const lines = wrapTextByWidth(names.join(' · '), CARD_W - 52, {
      fontFamily: FONTS.body,
      fontSize: 12,
    });
    const shown = lines.slice(0, 2);
    if (lines.length > 2) shown[1] = `${shown[1] ?? ''}…`;
    content.add(
      this.add
        .text(cx, CARD_Y + 72, shown.join('\n'), {
          fontFamily: FONTS.body,
          fontSize: '12px',
          color: CSS.cream,
          align: 'center',
          lineSpacing: 2,
        })
        .setOrigin(0.5, 0),
    );
  }

  private drawFocusOutline(): void {
    this.focusOutline?.destroy();
    const index = SYSTEMS.findIndex((sys) => sys.id === this.focusedSystem);
    const cx = CARD_XS[index];
    const g = this.add.graphics().setDepth(11);
    g.lineStyle(2.4, COLORS.goldBright, 0.95);
    g.strokeRoundedRect(cx - CARD_W / 2 + 3, CARD_Y - CARD_H / 2 + 3, CARD_W - 6, CARD_H - 6, 14);
    this.focusOutline = g;
  }

  /** 队伍栏：已入队角色立绘/名牌 + 未入队角色入队难号提示 + 四体系条目计数。 */
  private buildPartyBar(content: Phaser.GameObjects.Container): void {
    const panelY = 452;
    const panelH = 232;
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: 60,
      y: panelY,
      width: 1160,
      height: panelH,
      fill: COLORS.ink,
      fillAlpha: 0.88,
      radius: 18,
      corners: false,
      shadow: false,
      innerBorder: false,
    });
    content.add(panelG);
    content.add(
      this.add
        .text(96, panelY + 26, '队伍 · 随难号依次入队', {
          fontFamily: FONTS.title,
          fontSize: '17px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0, 0.5),
    );
    content.add(
      this.add
        .text(1164, panelY + 26, '点击角色查看技能册（含变化形态与神通被动）', {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: CSS.mist,
        })
        .setOrigin(1, 0.5),
    );

    const chars = [...getPartyCharacters()].sort((a, b) => a.joinNan - b.joinNan);
    const slotW = 1160 / chars.length;
    chars.forEach((char, index) => {
      const cx = 60 + slotW * (index + 0.5);
      const cy = panelY + 118;
      // 收服关通关后才入队：unlockedNan 为当前可挑战难号，故入队条件为 joinNan < unlockedNan
      const joined = char.joinNan === 1 || char.joinNan < this.save.unlockedNan;
      const key = `${PARTY_PREFIX}${char.id}`;
      if (joined && this.textures.exists(key)) {
        content.add(this.add.image(cx, cy, key).setDisplaySize(96, 118));
      } else {
        content.add(this.drawPortraitFallback(cx, cy));
      }
      content.add(
        this.add
          .text(cx, cy + 70, char.name, {
            fontFamily: FONTS.body,
            fontSize: '16px',
            fontStyle: 'bold',
            color: joined ? CSS.cream : CSS.mist,
          })
          .setOrigin(0.5),
      );
      content.add(
        this.add
          .text(cx, cy + 88, joined ? ROLE_LABELS[char.role] : `第 ${char.joinNan} 难入队`, {
            fontFamily: FONTS.body,
            fontSize: '13px',
            color: joined ? CSS.goldPale : CSS.mist,
          })
          .setOrigin(0.5)
          .setAlpha(joined ? 1 : 0.72),
      );
      const counts = this.characterCounts(char.id);
      content.add(
        this.add
          .text(cx, cy + 106, counts, {
            fontFamily: FONTS.body,
            fontSize: '12px',
            color: CSS.mist,
          })
          .setOrigin(0.5)
          .setAlpha(joined ? 0.9 : 0.6),
      );
      if (joined) {
        // 角色技能册入口（issue #4 §8.3）：整 slot 可点，打开该角色技能册明细层
        const zone = this.add.zone(cx, cy + 24, slotW - 24, 172).setOrigin(0.5);
        content.add(zone);
        zone.setInteractive({ useHandCursor: true });
        zone.on('pointerup', () => this.openCharSkillBook(char.id));
      }
    });
  }

  /** 技能册目标类型标签（与战斗菜单同口径）。 */
  private static readonly SKILL_TARGET_LABELS: Record<SkillTarget, string> = {
    'single-enemy': '单体敌方',
    'all-enemies': '全体敌方',
    'random-enemy': '随机敌方',
    self: '自身',
    'single-ally': '单体友方',
    'all-allies': '全体友方',
    'lowest-ally': '濒危友方',
    none: '无目标',
  };

  /** 技能缺省 target 推导（与引擎同口径；仅展示用）。 */
  private skillTargetType(skill: SkillRpgDef): SkillTarget {
    if (skill.target) return skill.target;
    const effect = (skill.effects?.length ? skill.effects : [skill.effect])[0];
    const scope = effect?.scope;
    if (scope === 'all-enemies') return 'all-enemies';
    if (scope === 'party') return 'all-allies';
    if (scope === 'lowest') return 'lowest-ally';
    if (scope === 'self') return 'self';
    if (effect && (effect.kind === 'heal' || effect.kind === 'buff' || effect.kind === 'revive')) return 'single-ally';
    return 'single-enemy';
  }

  /** 出处行：origin 徽标明标（改编/游戏化必标）+ 回目「quote」。 */
  private skillSourceText(source: SystemSourceRef): string {
    const origin = source.origin ? `〔${source.origin}〕` : '';
    return `${origin}${this.sourceText(source)}`;
  }

  /** 形态属性增减一句话（技能册/形态子条目共用）。 */
  private formStatText(form: CombatFormDef): string {
    const parts: string[] = [];
    if (form.statMods.atkPct) parts.push(`攻 +${Math.round(form.statMods.atkPct * 100)}%`);
    if (form.statMods.dmgTakenPct) parts.push(`受击 −${Math.round(form.statMods.dmgTakenPct * 100)}%`);
    if (form.statMods.dodgeFirstHit) parts.push('首击必闪');
    return parts.length > 0 ? parts.join(' · ') : '无属性增减';
  }

  /** 角色技能册（issue #4 §8.3）：按 category 分组的全部主动技 + 变化形态子条目 + 神通栏被动。 */
  private charSkillBookRows(charId: string): CatalogRow[] {
    const holder = this.holderName(charId);
    const rows: CatalogRow[] = [];
    const CATEGORY_ORDER = ['招式', '变化', '口诵', '分身', '装备护持'] as const;
    const skills = getSkillEntries().filter((entry) => entry.holder === charId);
    const formsBySkill = new Map<string, CombatFormDef[]>();
    for (const form of COMBAT_FORMS_CONFIG.forms) {
      const list = formsBySkill.get(form.viaSkill) ?? [];
      list.push(form);
      formsBySkill.set(form.viaSkill, list);
    }
    for (const category of CATEGORY_ORDER) {
      for (const skill of skills.filter((entry) => (entry.category ?? '招式') === category)) {
        const metaParts = [`气 ${skill.cost}`];
        if (skill.cooldownTurns !== undefined) metaParts.push(`冷却 ${skill.cooldownTurns}`);
        if (skill.usesPerBattle !== undefined) metaParts.push(`每场 ${skill.usesPerBattle} 次`);
        metaParts.push(TrainingScene.SKILL_TARGET_LABELS[this.skillTargetType(skill)]);
        rows.push({
          id: skill.id,
          name: skill.name,
          holder,
          approved: isApproved(skill),
          badge: category,
          meta: metaParts.join(' · '),
          description: skill.description,
          sourceText: this.skillSourceText(skill.source),
        });
        // 变化形态子条目：形态名/出处/持续/属性/形态招式/禁用提示
        for (const form of formsBySkill.get(skill.id) ?? []) {
          const formSkillNames = form.formSkills.map((formSkill) => formSkill.name).join('、') || '无';
          const disabledNames = (form.limitations.disabledSkillIds ?? [])
            .map((id) => getSkillEntries().find((entry) => entry.id === id)?.name ?? id)
            .join('、');
          const limitedParts = [
            ...(form.limitations.disabledCategories ?? []).map((item) => `${item}类`),
            ...(disabledNames ? [disabledNames] : []),
            ...(form.limitations.allowDefend === false ? ['防御'] : []),
          ];
          rows.push({
            id: `form:${form.id}`,
            name: `↳ 形态 · ${form.name}`,
            holder,
            approved: true,
            badge: '形态',
            meta: `持续 ${form.durationOwnTurns} 行动 · ${this.formStatText(form)} · 普攻「${form.basicAttack.name}」`,
            description: `形态招式：${formSkillNames} ｜ 禁用：${limitedParts.length > 0 ? limitedParts.join('、') : '无'}`,
            sourceText: this.skillSourceText(form.source),
          });
        }
      }
    }
    // 神通栏被动：只读说明 + 触发条件
    for (const art of getDivineArtEntries().filter((entry) => entry.holder === charId && entry.mode === 'passive')) {
      const trigger = this.divinePassiveText(art);
      rows.push({
        id: `passive:${art.id}`,
        name: art.name,
        holder,
        approved: isApproved(art),
        badge: '被动',
        meta: trigger ? `被动 · 触发：${trigger}` : '被动',
        description: art.description,
        sourceText: this.skillSourceText(art.source),
      });
    }
    return rows;
  }

  /** 打开角色技能册明细层（复用四体系明细层的滚动/选择管线；只读，不新增升级入口）。 */
  private openCharSkillBook(charId: string): void {
    if (this.detailRoot || this.transitioning) return;
    const char = getPartyCharacters().find((entry) => entry.id === charId);
    if (!char) return;
    const rows = this.charSkillBookRows(charId);
    this.detailSystem = null;
    this.detailChar = charId;
    this.detailEntries = rows;
    this.detailScroll = 0;
    this.detailSelected = rows.length > 0 ? 0 : -1;
    const skillCount = rows.filter((row) => !row.id.startsWith('form:') && !row.id.startsWith('passive:')).length;
    const formCount = rows.filter((row) => row.id.startsWith('form:')).length;
    const passiveCount = rows.filter((row) => row.id.startsWith('passive:')).length;

    const root = this.add.container(0, 0).setDepth(200);
    const scrim = this.add.graphics();
    scrim.fillStyle(COLORS.inkDeep, 0.82);
    scrim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(scrim);
    const blockZone = this.add.zone(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setOrigin(0.5);
    blockZone.setInteractive();
    root.add(blockZone);
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: DETAIL_PANEL_X,
      y: DETAIL_PANEL_Y,
      width: DETAIL_PANEL_W,
      height: DETAIL_PANEL_H,
      fill: COLORS.ink,
      fillAlpha: 0.97,
      radius: 18,
      corners: false,
    });
    root.add(panelG);
    root.add(
      this.add
        .text(140, 96, `${char.name} · 技能册 · 主动 ${skillCount} · 形态 ${formCount} · 被动 ${passiveCount}`, {
          fontFamily: FONTS.title,
          fontSize: '20px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0, 0.5),
    );
    this.detailClose = createButton(this, {
      x: 1130,
      y: 96,
      width: 110,
      height: 44,
      label: '关闭',
      variant: 'ghost',
      fontSize: 18,
      parent: root,
      onClick: () => this.closeDetail(),
    });

    const list = this.add.container(0, 0);
    root.add(list);
    const maskG = this.make.graphics({ x: 0, y: 0 }, false);
    maskG.fillStyle(0xffffff, 1);
    maskG.fillRect(0, DETAIL_LIST_TOP, GAME_WIDTH, DETAIL_LIST_BOTTOM - DETAIL_LIST_TOP);
    list.setMask(maskG.createGeometryMask());
    this.detailMask = maskG;
    this.detailList = list;
    this.renderDetailRows();
    this.detailRoot = root;
    this.updateDebug();
  }

  /** 该角色四体系条目数（法宝为队伍共用，不列；装备拆为装备/道具）。 */
  private characterCounts(charId: string): string {
    const skills = getSkillEntries().filter((entry) => entry.holder === charId).length;
    const divine = getDivineArtEntries().filter((entry) => entry.holder === charId).length;
    const equipment = getEquipmentEntries().filter(
      (entry) => entry.holder === charId && entry.type !== 'item',
    ).length;
    const items = getEquipmentEntries().filter(
      (entry) => entry.holder === charId && entry.type === 'item',
    ).length;
    return `技能 ${skills} · 神通 ${divine} · 装备 ${equipment} · 道具 ${items}`;
  }

  private drawPortraitFallback(cx: number, cy: number): Phaser.GameObjects.Container {
    const box = this.add.container(0, 0);
    const g = this.add.graphics();
    g.fillStyle(COLORS.inkSoft, 1);
    g.fillRoundedRect(cx - 48, cy - 59, 96, 118, 12);
    g.lineStyle(1.5, COLORS.gold, 0.5);
    g.strokeRoundedRect(cx - 48, cy - 59, 96, 118, 12);
    g.fillStyle(COLORS.navyLight, 1);
    g.fillCircle(cx, cy - 22, 20);
    g.fillRoundedRect(cx - 28, cy, 56, 42, 13);
    box.add(g);
    return box;
  }

  // -------------------------------------------------------------------------
  // 体系明细弹层（只读，可滚动，↑↓ 选择）
  // -------------------------------------------------------------------------

  private openSystemDetail(sysId: SystemId): void {
    if (this.detailRoot || this.transitioning) return;
    const sys = SYSTEMS.find((entry) => entry.id === sysId);
    if (!sys) return;
    this.focusedSystem = sysId;
    const rows = this.catalogRowsFor(sysId);
    this.detailSystem = sysId;
    this.detailChar = null;
    this.detailEntries = rows;
    this.detailScroll = 0;
    this.detailSelected = rows.length > 0 ? 0 : -1;
    const stats = this.systemStats(sysId);

    const root = this.add.container(0, 0).setDepth(200);
    const scrim = this.add.graphics();
    scrim.fillStyle(COLORS.inkDeep, 0.82);
    scrim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(scrim);
    const blockZone = this.add.zone(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setOrigin(0.5);
    blockZone.setInteractive();
    root.add(blockZone);
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: DETAIL_PANEL_X,
      y: DETAIL_PANEL_Y,
      width: DETAIL_PANEL_W,
      height: DETAIL_PANEL_H,
      fill: COLORS.ink,
      fillAlpha: 0.97,
      radius: 18,
      corners: false,
    });
    root.add(panelG);
    root.add(
      this.add
        .text(140, 96, `${sys.name} · 条目 ${stats.total} · 生效 ${stats.approved}`, {
          fontFamily: FONTS.title,
          fontSize: '20px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0, 0.5),
    );
    this.detailClose = createButton(this, {
      x: 1130,
      y: 96,
      width: 110,
      height: 44,
      label: '关闭',
      variant: 'ghost',
      fontSize: 18,
      parent: root,
      onClick: () => this.closeDetail(),
    });

    const list = this.add.container(0, 0);
    root.add(list);
    const maskG = this.make.graphics({ x: 0, y: 0 }, false);
    maskG.fillStyle(0xffffff, 1);
    maskG.fillRect(0, DETAIL_LIST_TOP, GAME_WIDTH, DETAIL_LIST_BOTTOM - DETAIL_LIST_TOP);
    list.setMask(maskG.createGeometryMask());
    this.detailMask = maskG;
    this.detailList = list;
    this.renderDetailRows();
    this.detailRoot = root;
    this.updateDebug();
  }

  private renderDetailRows(): void {
    const list = this.detailList;
    if (!list) return;
    this.detailEntries.forEach((row, index) => {
      const cy = DETAIL_LIST_TOP + index * DETAIL_ROW_H + DETAIL_ROW_H / 2;
      const rowContainer = this.add.container(0, 0);
      const g = this.add.graphics();
      drawPanel(g, {
        x: DETAIL_ROW_X,
        y: cy - DETAIL_ROW_H / 2 + 4,
        width: DETAIL_ROW_W,
        height: DETAIL_ROW_H - 8,
        fill: index % 2 === 0 ? COLORS.ink : COLORS.inkSoft,
        fillAlpha: 0.92,
        radius: 12,
        corners: false,
        shadow: false,
        innerBorder: false,
      });
      rowContainer.add(g);

      const nameT = this.add
        .text(140, cy - 24, row.name, {
          fontFamily: FONTS.body,
          fontSize: '16px',
          fontStyle: 'bold',
          color: CSS.cream,
        })
        .setOrigin(0, 0.5);
      rowContainer.add(nameT);
      rowContainer.add(
        this.add
          .text(
            140 + nameT.width + 14,
            cy - 24,
            row.badge ?? (row.approved ? '已审核' : '待核'),
            {
              fontFamily: FONTS.body,
              fontSize: '12px',
              fontStyle: 'bold',
              color: row.badge ? CSS.goldPale : row.approved ? CSS.successBright : CSS.dangerSoft,
            },
          )
          .setOrigin(0, 0.5),
      );
      rowContainer.add(
        this.add
          .text(140, cy - 2, row.meta, {
            fontFamily: FONTS.body,
            fontSize: '13px',
            color: CSS.goldPale,
          })
          .setOrigin(0, 0.5),
      );
      const descLines = wrapTextByWidth(row.description, 460, {
        fontFamily: FONTS.body,
        fontSize: 12,
      });
      const desc = descLines.length > 1 ? `${descLines[0] ?? ''}…` : (descLines[0] ?? '');
      rowContainer.add(
        this.add
          .text(140, cy + 16, desc, {
            fontFamily: FONTS.body,
            fontSize: '12px',
            color: CSS.mist,
          })
          .setOrigin(0, 0.5),
      );
      const srcLines = wrapTextByWidth(row.sourceText, 500, {
        fontFamily: FONTS.body,
        fontSize: 12,
      }).slice(0, 2);
      rowContainer.add(
        this.add
          .text(660, cy - 12, srcLines.join('\n'), {
            fontFamily: FONTS.body,
            fontSize: '12px',
            color: CSS.mist,
            lineSpacing: 4,
          })
          .setOrigin(0, 0.5),
      );
      list.add(rowContainer);
    });
    const outline = this.add.graphics();
    list.add(outline);
    this.detailOutline = outline;
    this.paintDetailSelection();
  }

  private paintDetailSelection(): void {
    const g = this.detailOutline;
    if (!g) return;
    g.clear();
    if (this.detailSelected < 0 || this.detailSelected >= this.detailEntries.length) return;
    const cy = DETAIL_LIST_TOP + this.detailSelected * DETAIL_ROW_H + DETAIL_ROW_H / 2;
    g.lineStyle(2, COLORS.goldBright, 0.9);
    g.strokeRoundedRect(DETAIL_ROW_X + 2, cy - DETAIL_ROW_H / 2 + 6, DETAIL_ROW_W - 4, DETAIL_ROW_H - 12, 12);
  }

  private detailMaxScroll(): number {
    return Math.max(0, this.detailEntries.length * DETAIL_ROW_H - (DETAIL_LIST_BOTTOM - DETAIL_LIST_TOP));
  }

  private setDetailScroll(next: number): void {
    this.detailScroll = Phaser.Math.Clamp(next, 0, this.detailMaxScroll());
    if (this.detailList) this.detailList.y = -this.detailScroll;
    this.updateDebug();
  }

  private setDetailSelected(next: number): void {
    if (this.detailEntries.length === 0) return;
    this.detailSelected = Phaser.Math.Clamp(next, 0, this.detailEntries.length - 1);
    const rowTop = this.detailSelected * DETAIL_ROW_H;
    const viewportH = DETAIL_LIST_BOTTOM - DETAIL_LIST_TOP;
    if (rowTop < this.detailScroll) this.setDetailScroll(rowTop);
    else if (rowTop + DETAIL_ROW_H > this.detailScroll + viewportH) {
      this.setDetailScroll(rowTop + DETAIL_ROW_H - viewportH);
    }
    this.paintDetailSelection();
  }

  private closeDetail(): void {
    if (!this.detailRoot) return;
    this.detailRoot.destroy(true);
    this.detailRoot = null;
    this.detailClose = undefined;
    this.detailList = null;
    this.detailMask?.destroy();
    this.detailMask = null;
    this.detailOutline = null;
    this.detailSystem = null;
    this.detailChar = null;
    this.detailEntries = [];
    this.detailScroll = 0;
    this.detailSelected = 0;
    this.detailDrag = null;
    this.updateDebug();
  }

  // -------------------------------------------------------------------------
  // 荣誉页签
  // -------------------------------------------------------------------------

  private buildHonor(content: Phaser.GameObjects.Container): void {
    const title = titleForHonor(this.save.honor);
    const litCount = this.countLitLevels();
    const perfectCount = this.save.perfect.length;
    let hellClearCount = 0;
    let hellPerfectCount = 0;
    for (let nan = 1; nan <= this.save.unlockedNan; nan += 1) {
      if ((this.save.cleared[String(nan)] ?? []).includes('地狱')) hellClearCount += 1;
      if ((this.save.bestEval[String(nan)]?.['地狱'] ?? 0) >= 5) hellPerfectCount += 1;
    }

    // 左：称号印章 + 荣誉值 + 档案
    const leftG = this.add.graphics();
    drawPanel(leftG, {
      x: 60,
      y: 206,
      width: 380,
      height: 474,
      fill: COLORS.ink,
      fillAlpha: 0.88,
      radius: 18,
      corners: false,
      shadow: false,
      innerBorder: false,
    });
    content.add(leftG);

    const sealKey = `title-${title}`;
    if (this.textures.exists(sealKey)) {
      content.add(this.add.image(250, 284, sealKey).setDisplaySize(96, 96));
    } else {
      createSeal(this, 250, 284, title, { size: 96, fontSize: 22, parent: content });
    }
    content.add(
      this.add
        .text(250, 372, `荣誉 ${this.save.honor}`, {
          fontFamily: FONTS.title,
          fontSize: '30px',
          fontStyle: 'bold',
          color: CSS.goldBright,
        })
        .setOrigin(0.5)
        .setShadow(0, 2, 'rgba(0,0,0,0.5)', 5),
    );
    const dividerG = this.add.graphics();
    drawDivider(dividerG, 110, 390, 414, COLORS.gold, 0.5);
    content.add(dividerG);

    const rows = [
      `已点亮 ${litCount} / 81`,
      `圆满关数 ${perfectCount}`,
      `地狱通关 ${hellClearCount}`,
      `地狱 5★ ${hellPerfectCount}`,
    ];
    rows.forEach((row, index) => {
      const bullet = this.add.graphics();
      bullet.fillStyle(COLORS.gold, 0.85);
      bullet.fillCircle(100, 448 + index * 46, 3.5);
      content.add(bullet);
      content.add(
        this.add
          .text(116, 448 + index * 46, row, {
            fontFamily: FONTS.body,
            fontSize: '16px',
            color: CSS.cream,
          })
          .setOrigin(0, 0.5),
      );
    });

    // 右：11 项成就（两列）
    const rightG = this.add.graphics();
    drawPanel(rightG, {
      x: 470,
      y: 206,
      width: 750,
      height: 474,
      fill: COLORS.ink,
      fillAlpha: 0.88,
      radius: 18,
      corners: false,
      shadow: false,
      innerBorder: false,
    });
    content.add(rightG);
    content.add(
      this.add
        .text(506, 236, `成就 · ${getAchievementDefs().length} 项`, {
          fontFamily: FONTS.title,
          fontSize: '17px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0, 0.5),
    );

    const unlockedIds = new Set(computeAchievementState(toAchievementView(this.save)).unlockedIds);
    getAchievementDefs().forEach((def, index) => {
      const col = Math.floor(index / 6);
      const row = index % 6;
      const cx = col === 0 ? 665 : 1045;
      const cy = 280 + row * 64;
      this.buildAchievementRow(content, def, cx, cy, unlockedIds.has(def.id));
    });
  }

  private buildAchievementRow(
    content: Phaser.GameObjects.Container,
    def: { id: string; name: string; description: string; honor: number },
    cx: number,
    cy: number,
    unlocked: boolean,
  ): void {
    const row = this.add.container(0, 0);
    const g = this.add.graphics();
    drawPanel(g, {
      x: cx - 175,
      y: cy - 28,
      width: 350,
      height: 56,
      fill: COLORS.inkSoft,
      fillAlpha: 0.9,
      radius: 12,
      corners: false,
      shadow: false,
      innerBorder: false,
    });
    row.add(g);
    const iconKey = `ach-icon-${def.id}`;
    if (this.textures.exists(iconKey) || this.textures.exists(ACH_BASE_KEY)) {
      if (this.textures.exists(ACH_BASE_KEY)) {
        row.add(this.add.image(cx - 146, cy, ACH_BASE_KEY).setDisplaySize(40, 40));
      }
      if (this.textures.exists(iconKey)) {
        row.add(this.add.image(cx - 146, cy, iconKey).setDisplaySize(34, 34));
      }
    } else {
      const circle = this.add.graphics();
      circle.fillStyle(COLORS.navyLight, 1);
      circle.fillCircle(cx - 146, cy, 19);
      circle.lineStyle(1.5, COLORS.gold, 0.5);
      circle.strokeCircle(cx - 146, cy, 19);
      row.add(circle);
      row.add(
        this.add
          .text(cx - 146, cy, Array.from(def.name)[0] ?? '成', {
            fontFamily: FONTS.kai,
            fontSize: '16px',
            color: CSS.mistPale,
          })
          .setOrigin(0.5),
      );
    }
    row.add(
      this.add
        .text(cx - 112, cy - 11, def.name, {
          fontFamily: FONTS.body,
          fontSize: '15px',
          fontStyle: 'bold',
          color: unlocked ? CSS.goldBright : CSS.mist,
        })
        .setOrigin(0, 0.5),
    );
    row.add(
      this.add
        .text(cx - 112, cy + 10, def.description, {
          fontFamily: FONTS.body,
          fontSize: '12px',
          color: CSS.mist,
        })
        .setOrigin(0, 0.5),
    );
    row.add(
      this.add
        .text(cx + 160, cy - 8, `+${def.honor}`, {
          fontFamily: FONTS.title,
          fontSize: '16px',
          fontStyle: 'bold',
          color: unlocked ? CSS.goldBright : CSS.mist,
        })
        .setOrigin(1, 0.5),
    );
    row.setAlpha(unlocked ? 1 : 0.55);
    content.add(row);
  }

  // -------------------------------------------------------------------------
  // 输入与跳转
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

  private isInDetailList(x: number, y: number): boolean {
    return (
      x >= DETAIL_ROW_X - 24 &&
      x <= DETAIL_ROW_X + DETAIL_ROW_W + 24 &&
      y >= DETAIL_LIST_TOP &&
      y <= DETAIL_LIST_BOTTOM
    );
  }

  private handlePointerDown(pointer: Phaser.Input.Pointer): void {
    if (this.transitioning || !this.detailRoot) return;
    if (!this.isInDetailList(pointer.x, pointer.y)) return;
    this.detailDrag = {
      pointerId: pointer.id,
      startY: pointer.y,
      startScroll: this.detailScroll,
      moved: false,
    };
  }

  private handlePointerMove(pointer: Phaser.Input.Pointer): void {
    const drag = this.detailDrag;
    if (!drag || drag.pointerId !== pointer.id) return;
    const deltaY = pointer.y - drag.startY;
    if (!drag.moved && Math.abs(deltaY) > 6) drag.moved = true;
    if (drag.moved) this.setDetailScroll(drag.startScroll - deltaY);
  }

  private handlePointerUp(pointer: Phaser.Input.Pointer): void {
    if (this.detailDrag?.pointerId === pointer.id) this.detailDrag = null;
  }

  private handleWheel(
    pointer: Phaser.Input.Pointer,
    _over: Phaser.GameObjects.GameObject[],
    _deltaX: number,
    deltaY: number,
    _deltaZ: number,
  ): void {
    if (this.transitioning || !this.detailRoot) return;
    if (!this.isInDetailList(pointer.x, pointer.y)) return;
    this.setDetailScroll(this.detailScroll + deltaY * 0.8);
  }

  private handleKey(event: KeyboardEvent): void {
    if (this.transitioning) return;
    if (this.detailRoot) {
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        this.closeDetail();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        this.setDetailSelected(this.detailSelected - 1);
        this.updateDebug();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.setDetailSelected(this.detailSelected + 1);
        this.updateDebug();
      } else if (event.key === 'PageUp') {
        event.preventDefault();
        this.setDetailScroll(this.detailScroll - (DETAIL_LIST_BOTTOM - DETAIL_LIST_TOP));
      } else if (event.key === 'PageDown') {
        event.preventDefault();
        this.setDetailScroll(this.detailScroll + (DETAIL_LIST_BOTTOM - DETAIL_LIST_TOP));
      }
      return;
    }
    if (event.key === 'Escape' || event.key === 'Backspace') {
      event.preventDefault();
      this.goMenu();
    } else if (event.key === '1') {
      event.preventDefault();
      this.setActiveTab('skills');
    } else if (event.key === '2') {
      event.preventDefault();
      this.setActiveTab('honor');
    } else if (event.key === 'Tab' && this.activeTab === 'skills') {
      event.preventDefault();
      const index = SYSTEMS.findIndex((sys) => sys.id === this.focusedSystem);
      this.focusedSystem = SYSTEMS[(index + 1) % SYSTEMS.length]!.id;
      this.drawFocusOutline();
      this.updateDebug();
    } else if (event.key === 'Enter' && this.activeTab === 'skills') {
      event.preventDefault();
      this.openSystemDetail(this.focusedSystem);
    }
  }

  private goMenu(): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.start('MainMenuScene', {});
  }

  /** 前往西游法宝录（默认进入宝物页签）；携带/卸下统一在西游法宝录内完成，本页只读。 */
  private gotoTreasuresCodex(): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.start('CodexScene', { tab: 'treasures' });
  }

  // -------------------------------------------------------------------------
  // 调试快照
  // -------------------------------------------------------------------------

  private updateDebug(): void {
    const maxLevel = PROGRESSION_RULES.maxLevel;
    const level = this.save.playerLevel;
    const title = titleForHonor(this.save.honor);
    const litCount = this.countLitLevels();
    const perfectCount = this.save.perfect.length;
    let hellClearCount = 0;
    let hellPerfectCount = 0;
    for (let nan = 1; nan <= this.save.unlockedNan; nan += 1) {
      if ((this.save.cleared[String(nan)] ?? []).includes('地狱')) hellClearCount += 1;
      if ((this.save.bestEval[String(nan)]?.['地狱'] ?? 0) >= 5) hellPerfectCount += 1;
    }

    const buttons: Record<string, DebugButton> = {};
    if (this.backButton) buttons.back = { ...this.backButton.rect, enabled: true };
    if (this.tabSkills) buttons['tab-skills'] = { ...this.tabSkills.rect, enabled: true };
    if (this.tabHonor) buttons['tab-honor'] = { ...this.tabHonor.rect, enabled: true };
    if (this.activeTab === 'skills') {
      SYSTEMS.forEach((sys, index) => {
        buttons[`sys-${sys.id}`] = {
          x: CARD_XS[index]!,
          y: CARD_Y,
          width: CARD_W,
          height: CARD_H,
          label: sys.name,
          enabled: true,
        };
      });
      if (this.gotoTreasuresButton) {
        buttons['goto-treasures'] = { ...this.gotoTreasuresButton.rect, enabled: true };
      }
      // 角色技能册入口（与 buildPartyBar 的 slot 布局一致）
      const chars = [...getPartyCharacters()].sort((a, b) => a.joinNan - b.joinNan);
      const slotW = 1160 / chars.length;
      chars.forEach((char, index) => {
        const joined = char.joinNan === 1 || char.joinNan < this.save.unlockedNan;
        if (!joined) return;
        buttons[`party-${char.id}`] = {
          x: 60 + slotW * (index + 0.5),
          y: 452 + 118 + 24,
          width: slotW - 24,
          height: 172,
          label: char.name,
          enabled: true,
        };
      });
    }
    if (this.detailClose) buttons['sys-detail-close'] = { ...this.detailClose.rect };
    const detailOpen =
      this.detailRoot !== null && (this.detailSystem === this.focusedSystem || this.detailChar !== null);
    if (detailOpen) {
      this.detailEntries.forEach((row, index) => {
        buttons[`sys-detail-${row.id}`] = {
          x: DETAIL_ROW_X + DETAIL_ROW_W / 2,
          y: DETAIL_LIST_TOP + index * DETAIL_ROW_H + DETAIL_ROW_H / 2 - this.detailScroll,
          width: DETAIL_ROW_W,
          height: DETAIL_ROW_H,
          label: row.name,
          enabled: false,
        };
      });
    }

    // skills 数组复用 DebugTrainingSkill：当前焦点体系的真实目录条目。
    const glyph = SYSTEMS.find((sys) => sys.id === this.focusedSystem)?.glyph ?? '技';
    const skills: DebugTrainingSkill[] = this.catalogRowsFor(this.focusedSystem).map((row, index) => ({
      id: row.id,
      name: row.name,
      glyph,
      level: 0,
      maxLevel: 0,
      unlocked: row.approved,
      unlockReason: row.approved ? null : '待核',
      unlockCost: null,
      canUpgrade: false,
      upgradeReason: null,
      upgradeCost: null,
      upgradeRequireLevel: null,
      equipped: false,
      effect: row.meta,
      button: detailOpen
        ? {
            x: DETAIL_ROW_X + DETAIL_ROW_W / 2,
            y: DETAIL_LIST_TOP + index * DETAIL_ROW_H + DETAIL_ROW_H / 2 - this.detailScroll,
            width: DETAIL_ROW_W,
            height: DETAIL_ROW_H,
            label: row.name,
            enabled: false,
          }
        : { x: 0, y: 0, width: 0, height: 0, label: row.name, enabled: false },
      icon: null,
    }));

    const achievementState = computeAchievementState(toAchievementView(this.save));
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
        slots: 0,
        equippedCount: 0,
        title,
        honor: this.save.honor,
        lingshi: this.save.inventory.lingshi,
        jingwen: this.save.inventory.jingwen,
        activeTab: this.activeTab,
        treasureLoadout: [...this.save.treasures.loadout],
        treasureStats: sumTreasureStats(this.save.treasures.loadout),
        skills,
        achievements,
        profile: {
          litCount,
          perfectCount,
          hellClearCount,
          hellRawPerfectCount: hellPerfectCount,
        },
      },
      map: null,
      quiz: null,
      result: null,
      codex: null,
    });
  }
}
