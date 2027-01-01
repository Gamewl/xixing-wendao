import { describe, expect, it } from 'vitest';
import {
  QUESTION_ENEMY_ART_SCALE,
  QUESTION_FONT_SIZES,
  QUESTION_PANEL_DEFAULTS,
  QUESTION_PARTY_ART_SCALE,
  QUESTION_PLATE_HALF_WIDTH,
  QUESTION_TEXT_FIT_MARGIN,
  buildQuestionHeader,
  calibratedLineSpacing,
  clampQuestionScroll,
  computeQuestionPanelLayout,
  computeQuestionRosterDock,
  resolveQuestionOptionRects,
  textBlockFits,
  visibleQuestionOptionRects,
  wrapQuestionText,
  type QuestionMeasure,
  type QuestionPanelLayout,
  type QuestionPanelLayoutInput,
} from '../../src/ui/combatQuestionLayout';
import type { Rect } from '../../src/app/debug';

/** 确定性字宽：ASCII 0.56em、其余 1em（与浏览器 Canvas 近似，便于在 node 下稳定断言）。 */
const cjkMeasure: QuestionMeasure = (text, fontSize) =>
  Array.from(text).reduce((width, char) => {
    const code = char.codePointAt(0) ?? 0;
    return width + fontSize * (code < 0x7f ? 0.56 : 1);
  }, 0);

const OPTIONS_4 = [
  { displayKey: 'A', text: '玉皇大帝', isCorrect: false },
  { displayKey: 'B', text: '观音菩萨', isCorrect: false },
  { displayKey: 'C', text: '如来佛祖', isCorrect: true },
  { displayKey: 'D', text: '太上老君', isCorrect: false },
];

const STEM = '《西游记》中，唐僧的前世金蝉子是谁的弟子？';

function makeLayout(over: Partial<QuestionPanelLayoutInput> = {}): QuestionPanelLayout {
  return computeQuestionPanelLayout({
    kind: 'action',
    header: '孙悟空 · 攻击 · 红孩儿',
    stem: STEM,
    options: OPTIONS_4,
    measureText: cjkMeasure,
    ...over,
  });
}

function rectEdges(rect: Rect): { left: number; right: number; top: number; bottom: number } {
  return {
    left: rect.x - rect.width / 2,
    right: rect.x + rect.width / 2,
    top: rect.y - rect.height / 2,
    bottom: rect.y + rect.height / 2,
  };
}

function expectSafe(rect: Rect, label: string, safe = 24): void {
  const e = rectEdges(rect);
  expect(e.left, `${label} 左越界`).toBeGreaterThanOrEqual(safe - 0.01);
  expect(e.right, `${label} 右越界`).toBeLessThanOrEqual(1280 - safe + 0.01);
  expect(e.top, `${label} 上越界`).toBeGreaterThanOrEqual(safe - 0.01);
  expect(e.bottom, `${label} 下越界`).toBeLessThanOrEqual(720 - safe + 0.01);
}

function expectInside(rect: Rect, outer: Rect, label: string, margin = 0): void {
  const r = rectEdges(rect);
  const o = rectEdges(outer);
  expect(r.left, `${label} 左越出面板`).toBeGreaterThanOrEqual(o.left + margin - 0.01);
  expect(r.right, `${label} 右越出面板`).toBeLessThanOrEqual(o.right - margin + 0.01);
  expect(r.top, `${label} 上越出面板`).toBeGreaterThanOrEqual(o.top + margin - 0.01);
  expect(r.bottom, `${label} 下越出面板`).toBeLessThanOrEqual(o.bottom - margin + 0.01);
}

function expectNoTruncation(layout: QuestionPanelLayout): void {
  const allLines = [
    ...layout.header.lines,
    ...layout.stem.lines,
    ...layout.options.flatMap((option) => option.lines),
    ...layout.help.lines,
  ];
  for (const line of allLines) {
    expect(line, '不得出现省略号截断').not.toContain('…');
    expect(line, '不得出现省略号截断').not.toContain('...');
  }
}

describe('题卷纯布局 · 文本换行（不截断）', () => {
  it('中文逐字换行保留全部字符、标点避头尾、不生成省略号', () => {
    const text = '假唐僧剖开胸腹，滚出红心、白心、黄心、悭贪心、利名心等，更无一个黑心；他随即说“我和尚家都是一片好心，惟你这国丈是个黑心”。';
    const lines = wrapQuestionText(text, 260, 20, 'body', cjkMeasure);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(text);
    expect(lines.some((line) => /^[，。、；：？！）》」』】]/.test(line)), '行首不应出现收尾标点').toBe(false);
    for (const line of lines) {
      expect(line).not.toContain('…');
      expect(line).not.toContain('...');
    }
  });

  it('超长 ASCII / 混合文本也能完整换行；显式换行保留空行', () => {
    const ascii = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const lines = wrapQuestionText(ascii, 120, 16, 'body', cjkMeasure);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe(ascii);

    const multi = '第一行\n\n第三行很长很长很长很长很长很长很长很长很长很长很长';
    const multiLines = wrapQuestionText(multi, 160, 20, 'body', cjkMeasure);
    expect(multiLines.join('')).toBe(multi.replace(/\n/g, ''));
    expect(multiLines[1]).toBe('');
  });
});

describe('题卷纯布局 · 头部文案（行动/防守共用）', () => {
  it('宝物行动：角色 · 宝物 · 名称；印章「宝」', () => {
    const info = buildQuestionHeader({ kind: 'action', actorName: '孙悟空', actionKind: 'artifact', entryName: '紫金红葫芦' });
    expect(info.header).toBe('孙悟空 · 宝物 · 紫金红葫芦');
    expect(info.seal).toBe('宝');
    expect(info.title).toBe('问道题卷 · 宝');
    expect(info.kind).toBe('action');
    expect(info.accentHex).toBe(0xffc857);
  });

  it('攻击带目标；技能/神通/道具带名称；防御无目标', () => {
    expect(buildQuestionHeader({ kind: 'action', actorName: '孙悟空', actionKind: 'attack', targetName: '红孩儿' }).header).toBe(
      '孙悟空 · 攻击 · 红孩儿',
    );
    expect(buildQuestionHeader({ kind: 'action', actorName: '唐僧', actionKind: 'skill', entryName: '袈裟护体' }).header).toBe(
      '唐僧 · 技能 · 袈裟护体',
    );
    expect(
      buildQuestionHeader({ kind: 'action', actorName: '孙悟空', actionKind: 'divine', entryName: '紧箍儿咒' }).header,
    ).toBe('孙悟空 · 神通 · 紧箍儿咒');
    expect(buildQuestionHeader({ kind: 'action', actorName: '唐僧', actionKind: 'item', entryName: '定风丹' }).header).toBe(
      '唐僧 · 道具 · 定风丹',
    );
    expect(buildQuestionHeader({ kind: 'action', actorName: '唐僧', actionKind: 'defend' }).header).toBe('唐僧 · 防御');
    expect(buildQuestionHeader({ kind: 'action', actorName: '唐僧', actionKind: 'defend' }).seal).toBe('守');
  });

  it('防守：防守 · 敌人来袭（可带敌方技能）；印章「守」且用朱砂色', () => {
    const plain = buildQuestionHeader({ kind: 'defense', enemyName: '红孩儿' });
    expect(plain.header).toBe('防守 · 红孩儿来袭');
    expect(plain.seal).toBe('守');
    expect(plain.title).toBe('问道题卷 · 守');
    expect(plain.accent).toBe('#ff9d8a');
    const withSkill = buildQuestionHeader({ kind: 'defense', enemyName: '红孩儿', skillName: '三昧真火' });
    expect(withSkill.header).toBe('防守 · 红孩儿来袭 · 三昧真火');
    expect(buildQuestionHeader({ kind: 'defense' }).header).toBe('防守');
  });

  it('缺省名称不截断、不产生空占位', () => {
    expect(buildQuestionHeader({ kind: 'action', actionKind: 'skill' }).header).toBe('我方 · 技能');
    expect(buildQuestionHeader({ kind: 'action', actorName: '孙悟空', actionKind: 'attack' }).header).toBe('孙悟空 · 攻击');
    expect(buildQuestionHeader({ kind: 'action', actorName: '孙悟空', actionKind: 'artifact' }).header).toBe('孙悟空 · 宝物');
  });
});

describe('题卷纯布局 · 4 选项 2×2 优先与安全区', () => {
  it('4 个短选项 → 2×2 等宽卡片，全部在面板与安全区内，点击区 ≥44px', () => {
    const layout = makeLayout();
    expect(layout.layout).toBe('grid');
    expect(layout.scrollable).toBe(false);
    expect(layout.options).toHaveLength(4);
    expect(layout.options.map((o) => [o.row, o.col])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]);
    expect(layout.options[0]!.cardWidth).toBe(layout.options[1]!.cardWidth);
    expect(layout.options[0]!.rect.x).toBeLessThan(layout.options[1]!.rect.x);
    expect(layout.options[0]!.rect.y).toBe(layout.options[1]!.rect.y);
    expect(layout.options[2]!.rect.y).toBeGreaterThan(layout.options[0]!.rect.y);
    for (const option of layout.options) {
      expect(option.rect.height).toBeGreaterThanOrEqual(44);
      expect(option.fontSize).toBeGreaterThanOrEqual(16);
      expect(option.visible).toBe(true);
      expectInside(option.rect, layout.panel, `选项 ${option.displayKey}`, 8);
      expectSafe(option.rect, `选项 ${option.displayKey}`);
      expect(option.lines.join('')).toBe(option.text);
    }
    expectSafe(layout.panel, '题卷面板');
    expect(layout.panel.x).toBe(640);
    expect(layout.panel.width).toBe(600);
    expect(layout.panelLeft).toBe(340);
    expect(layout.panelTop).toBe(130);
    expect(rectEdges(layout.panel).bottom).toBeLessThanOrEqual(720 - 24);
    expectNoTruncation(layout);
  });

  it('题干完整换行、字号分档且不低于 16px；固定题卷尺寸不随内容变化', () => {
    const layout = makeLayout();
    expect(layout.stem.lines.join('')).toBe(STEM);
    expect(layout.stem.text).toBe(STEM);
    expect(layout.stem.fontSize).toBeGreaterThanOrEqual(16);
    expect(layout.fonts.stem).toBeGreaterThanOrEqual(16);
    expect(layout.fonts.option).toBeGreaterThanOrEqual(16);
    expect(layout.fonts.help).toBeGreaterThanOrEqual(12);
    expect(layout.panelHeight).toBe(QUESTION_PANEL_DEFAULTS.maxHeight);
    expect(layout.panel).toEqual({ x: 640, y: 405, width: 600, height: 550 });
    const longer = makeLayout({ stem: '题'.repeat(120), options: OPTIONS_4.map((o) => ({ ...o, text: '选'.repeat(40) })) });
    expect(longer.panel).toEqual(layout.panel);
    expect(longer.panelHeight).toBe(layout.panelHeight);
    for (const line of longer.stem.lines) expect(line.length).toBeGreaterThan(0);
    expect(longer.stem.lines.join('')).toBe('题'.repeat(120));
  });

  it('固定单一题卷：行动/防守/短题/长题 panelRect 完全一致（{640,405,600,550}），帮助行贴底、正文垂直居中且不越界', () => {
    const short = makeLayout({ options: OPTIONS_4.slice(0, 2) });
    const defense = makeLayout({
      kind: 'defense',
      header: buildQuestionHeader({ kind: 'defense', enemyName: '红孩儿' }).header,
      stem: '题'.repeat(70),
      options: [
        { displayKey: 'A', text: '选'.repeat(60), isCorrect: true },
        { displayKey: 'B', text: '选'.repeat(40), isCorrect: false },
        { displayKey: 'C', text: '选'.repeat(20), isCorrect: false },
        { displayKey: 'D', text: '选'.repeat(10), isCorrect: false },
      ],
    });
    for (const item of [short, makeLayout(), defense]) {
      expect(item.panel).toEqual({ x: 640, y: 405, width: 600, height: 550 });
      expect(item.panelHeight).toBe(550);
      expect(rectEdges(item.panel).top).toBe(130);
      expect(rectEdges(item.panel).bottom).toBe(680);
      expectSafe(item.panel, '固定题卷');
      for (const option of item.options) {
        expect(option.rect.height).toBeGreaterThanOrEqual(44);
        expectInside(option.rect, item.panel, `选项 ${option.displayKey}`, 6);
        expectSafe(option.rect, `选项 ${option.displayKey}`);
      }
      // 帮助行贴底（底边距面板底 ≤ 40px）
      const helpBottom = item.help.y + item.help.height / 2;
      expect(rectEdges(item.panel).bottom - helpBottom).toBeLessThanOrEqual(40);
      expect(rectEdges(item.panel).bottom - helpBottom).toBeGreaterThanOrEqual(0);
      expectNoTruncation(item);
    }
    // 短题：正文整体在正文区垂直居中（题干不贴着分隔线堆在顶部）
    expect(short.stem.y).toBeGreaterThan(short.panelTop + 150);
    // 长题（固定面板内）：题干+选项仍完整收在面板内（不被迫滚动时），上下留白分布均衡
    expect(defense.scrollable).toBe(false);
    expect(defense.stem.y).toBeLessThan(defense.panelTop + 180);
    expect(defense.options[defense.options.length - 1]!.rect.y + defense.options[defense.options.length - 1]!.rect.height / 2).toBeLessThanOrEqual(680 - 6);
    // 防守题跳过按钮在卷内且帮助行与之同行
    expect(defense.skip).not.toBeNull();
    expectInside(defense.skip!.rect, defense.panel, '跳过防守', 6);
    expectSafe(defense.skip!.rect, '跳过防守');
    // 其他宽度：高度仍固定 550，仅宽度变化
    expect(makeLayout({ panelWidth: 640 }).panel).toEqual({ x: 640, y: 405, width: 640, height: 550 });
    expect(makeLayout({ panelWidth: 560 }).panel).toEqual({ x: 640, y: 405, width: 560, height: 550 });
  });

  it('2 选项与 3 选项仍用 2×2 网格，3 选项第三项落在第二行左列', () => {
    const two = makeLayout({ options: OPTIONS_4.slice(0, 2) });
    expect(two.layout).toBe('grid');
    expect(two.options.map((o) => [o.row, o.col])).toEqual([
      [0, 0],
      [0, 1],
    ]);
    for (const option of two.options) expectSafe(option.rect, '2 选项');
    expectInside(two.options[1]!.rect, two.panel, '2 选项第二项', 8);

    const three = makeLayout({ options: OPTIONS_4.slice(0, 3) });
    expect(three.layout).toBe('grid');
    expect(three.options.map((o) => [o.row, o.col])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
    expect(three.options[2]!.rect.x).toBe(three.options[0]!.rect.x);
    for (const option of three.options) expectSafe(option.rect, '3 选项');
    expectNoTruncation(three);
  });

  it('2×2 同行卡片等高：短选项与两行选项同一行时上下沿对齐（不出现参差卡片）', () => {
    const layout = makeLayout({
      options: [
        { displayKey: 'A', text: '修行须谨慎持守、扫除爱欲', isCorrect: false },
        { displayKey: 'B', text: '要多吃斋饭', isCorrect: true },
        { displayKey: 'C', text: '走路要小心', isCorrect: false },
        { displayKey: 'D', text: '要学撞天婚', isCorrect: false },
      ],
    });
    expect(layout.layout).toBe('grid');
    const row0 = layout.options.filter((option) => option.row === 0);
    expect(row0).toHaveLength(2);
    expect(row0[0]!.cardHeight).toBe(row0[1]!.cardHeight);
    expect(row0[0]!.rect.y).toBe(row0[1]!.rect.y);
    expect(row0[0]!.contentTop).toBe(row0[1]!.contentTop);
    expect(rectEdges(row0[0]!.rect).bottom).toBe(rectEdges(row0[1]!.rect).bottom);
    expect(row0[0]!.cardHeight).toBeGreaterThan(row0[1]!.lines.length * row0[1]!.lineHeight);
    // 第二行紧随第一行（8px 行距），不与第一行重叠
    const row1 = layout.options.filter((option) => option.row === 1);
    expect(row1[0]!.contentTop).toBe(rectEdges(row0[0]!.rect).bottom + 8);
  });
});

describe('题卷纯布局 · 长题干 / 长选项（真实题库量级）', () => {
  const longStem = '假唐僧剖开胸腹，滚出红心、白心、黄心、悭贪心、利名心等，更无一个黑心；他随即说“我和尚家都是一片好心，惟你这国丈是个黑心”。这段描写的讽刺意味主要在于：';
  const longOptions = [
    '三藏劝“莫要与人斗富”，见老僧借看袈裟便埋怨行者，事后又责“火起时，只该助水”；其谨慎知礼，却未识众僧先起毒心，也有迂执之处',
    '孙行者一路金箍棒打杀妖魔，从不问缘由，只凭火眼金睛辨真伪，故每战必胜；然其性急好斗，常因一时意气惹出祸端，须唐僧约束',
    '猪八戒贪吃好睡，遇事便嚷散伙分行李，常被悟空揪耳训斥，乃全书的喜剧担当；然其憨厚直率，关键时刻亦能挑担开路，护师有功',
    '沙僧沉默寡言，挑担牵马，唯师父之命是从，是取经队伍中最不起眼却最稳定的一员；其忠厚沉稳，调和师兄弟矛盾，功不可没也',
  ].map((text, index) => ({ displayKey: String.fromCharCode(65 + index), text, isCorrect: index === 0 }));

  it('76 字题干 + 4×60 字选项：不截断、不省略、字号 ≥16、全部点击区在安全区内', () => {
    expect(Array.from(longStem).length).toBeGreaterThan(70);
    for (const option of longOptions) expect(Array.from(option.text).length).toBeGreaterThan(40);
    for (const kind of ['action', 'defense'] as const) {
      const layout = makeLayout({
        kind,
        header: kind === 'defense' ? buildQuestionHeader({ kind, enemyName: '红孩儿' }).header : '孙悟空 · 攻击 · 红孩儿',
        stem: longStem,
        options: longOptions,
      });
      expect(layout.options).toHaveLength(4);
      expect(layout.options.every((option) => option.fontSize >= 16)).toBe(true);
      expect(layout.stem.fontSize).toBeGreaterThanOrEqual(16);
      expect(layout.stem.lines.join('')).toBe(longStem);
      layout.options.forEach((option, index) => {
        expect(option.lines.join('')).toBe(longOptions[index]!.text);
        expect(option.text).toBe(longOptions[index]!.text);
        expect(option.lines.some((line) => line.endsWith('…'))).toBe(false);
        expect(option.rect.height).toBeGreaterThanOrEqual(44);
        expect(option.rect.height).toBeGreaterThanOrEqual(44);
        expectSafe(option.rect, `长选项 ${option.displayKey}`);
        expectInside(option.rect, layout.panel, `长选项 ${option.displayKey}`, 8);
      });
      expectSafe(layout.panel, '长题面板');
      // 题干 TextBlock：x 为左起点、y 为首行中心；换算为块矩形后必须收在题干底板内。
      const stemBlock: Rect = {
        x: layout.stem.x + layout.stem.width / 2,
        y: layout.stem.y + (layout.stem.height - layout.stem.lineHeight) / 2,
        width: layout.stem.width,
        height: layout.stem.height,
      };
      expectInside(stemBlock, layout.stemPlate, '题干', 0);
      expectSafe(stemBlock, '题干');
      expectNoTruncation(layout);
      // 真实题库最长题在 600×550 题卷内可完整放下（不被迫滚动）；若字体/度量变化导致超出，也必须走可滚动而非截断。
      if (!layout.scrollable) {
        expect(layout.layout === 'list' || layout.layout === 'grid').toBe(true);
        expect(rectEdges(layout.panel).bottom).toBeLessThanOrEqual(720 - 24);
      }
    }
  });

  it('题干极长时优先缩小字号/列表；选项极长时启用可滚动列表且保留完整文本', () => {
    const hugeStem = '题'.repeat(320);
    const hugeOptions = Array.from({ length: 4 }, (_, index) => ({
      displayKey: String.fromCharCode(65 + index),
      text: `第${index + 1}项：${'选'.repeat(120)}`,
    }));
    const layout = makeLayout({ stem: hugeStem, options: hugeOptions });
    expect(layout.scrollable).toBe(true);
    expect(layout.layout).toBe('list');
    expect(layout.optionFontSize).toBeGreaterThanOrEqual(16);
    expect(layout.contentHeight).toBeGreaterThan(layout.viewport.height);
    expect(layout.maxScroll).toBeGreaterThan(0);
    expect(layout.scrollbar).not.toBeNull();
    expect(layout.scrollbar!.track.height).toBeGreaterThan(0);
    expectSafe(layout.panel, '滚动题卷面板');
    expectSafe(layout.viewport, '滚动视口');
    expectSafe(layout.scrollbar!.track, '滚动条');
    expectInside(layout.scrollbar!.track, layout.panel, '滚动条', 4);
    expectNoTruncation(layout);
    // 文本完整保留（无省略号、无丢字）
    expect(layout.stem.lines.join('')).toBe(hugeStem);
    layout.options.forEach((option, index) => {
      expect(option.lines.join('')).toBe(hugeOptions[index]!.text);
      expect(option.lines.length).toBeGreaterThan(1);
    });
    // 初始 scroll=0：所有可见点击区裁剪在视口/安全区内
    const initial = resolveQuestionOptionRects(layout, 0);
    initial.forEach((state, index) => {
      if (state.visible) {
        expectSafe(state.rect, `初始可见选项 ${index}`);
        expectInside(state.rect, layout.viewport, `初始可见选项 ${index}`);
      }
    });
    expect(initial[0]!.visible).toBe(true);
    expect(initial[0]!.rect.height).toBeGreaterThanOrEqual(44);
    // 滚到底：最后一项完整可见、点击区 ≥44px，且可见矩形仍在安全区。
    const bottomScroll = clampQuestionScroll(layout, layout.maxScroll + 999);
    expect(bottomScroll).toBe(layout.maxScroll);
    const bottom = resolveQuestionOptionRects(layout, bottomScroll);
    const last = layout.options.length - 1;
    expect(bottom[last]!.visible).toBe(true);
    expect(bottom[last]!.rect.height).toBeGreaterThanOrEqual(44);
    expectSafe(bottom[last]!.rect, '底部最后一项');
    expectInside(bottom[last]!.rect, layout.panel, '底部最后一项', 8);
    const visibleAtBottom = visibleQuestionOptionRects(layout, bottomScroll);
    expect(visibleAtBottom.some((entry) => entry.index === last)).toBe(true);
    expect(clampQuestionScroll(layout, -50)).toBe(0);
    expect(clampQuestionScroll(layout, Number.NaN)).toBe(0);
  });
});

describe('题卷纯布局 · 不同面板宽度 / 头部换行 / 跳过与帮助', () => {
  it.each([540, 560, 600, 640])('面板宽度 %ipx：面板与全部选项在安全区内、选项等宽且不越出面板', (width) => {
    const layout = makeLayout({ panelWidth: width, options: OPTIONS_4.map((o) => ({ ...o, text: '选'.repeat(18) })) });
    expect(layout.panel.width).toBe(width);
    expect(layout.panel.x).toBe(640);
    expectSafe(layout.panel, `宽度 ${width} 面板`);
    expect(layout.options.every((o) => o.cardWidth === layout.options[0]!.cardWidth)).toBe(true);
    for (const option of layout.options) {
      expectSafe(option.rect, `宽度 ${width} 选项 ${option.displayKey}`);
      expectInside(option.rect, layout.panel, `宽度 ${width} 选项 ${option.displayKey}`, 8);
      expect(option.fontSize).toBeGreaterThanOrEqual(16);
    }
    expectNoTruncation(layout);
  });

  it('超长头部上下文自动换行且不截断，题干仍位于头部下方', () => {
    const longHeader = `孙悟空 · 宝物 · ${'紫金红葫芦'.repeat(8)}`;
    const layout = makeLayout({ header: longHeader });
    expect(layout.header.lines.length).toBeGreaterThan(1);
    expect(layout.header.lines.join('')).toBe(longHeader);
    expect(layout.header.fontSize).toBeGreaterThanOrEqual(16);
    expect(layout.stem.y).toBeGreaterThan(layout.dividerY);
    expectSafe(layout.panel, '长头部题卷');
    expectNoTruncation(layout);
  });

  it('防守题卷：跳过防守在题卷内且点击区 ≥44px；行动题卷无跳过按钮；帮助文案为新操作指引', () => {
    const defense = makeLayout({ kind: 'defense', header: '防守 · 红孩儿来袭' });
    expect(defense.skip).not.toBeNull();
    expect(defense.skip!.label).toBe('跳过防守');
    expect(defense.skip!.rect.height).toBeGreaterThanOrEqual(44);
    expect(defense.skip!.rect.width).toBeGreaterThanOrEqual(44);
    expectInside(defense.skip!.rect, defense.panel, '跳过防守', 8);
    expectSafe(defense.skip!.rect, '跳过防守');
    expect(defense.help.text).toContain('Esc 跳过防守');
    expect(defense.help.text).toContain('A–D');
    expectInside({ x: defense.help.x, y: defense.help.y, width: defense.help.width, height: defense.help.height }, defense.panel, '防守帮助', 4);
    expect(defense.help.fontSize).toBeGreaterThanOrEqual(12);
    expectNoTruncation(defense);

    const action = makeLayout();
    expect(action.skip).toBeNull();
    expect(action.help.text).toContain('Esc 收起题卷');
    expect(action.help.text).not.toContain('头顶');
    expect(action.help.text).toContain('A–D');
    expect(action.help.fontSize).toBeGreaterThanOrEqual(12);
    expectInside({ x: action.help.x, y: action.help.y, width: action.help.width, height: action.help.height }, action.panel, '行动帮助', 4);
  });

  it('题卷打开时的单位收拢：1–5 我方 / 1–3 敌方全部在题卷两侧安全区，不遮题卷、不互相遮叠', () => {
    const geometry = { x: 340, width: 600, top: 130 };
    for (let party = 1; party <= 5; party += 1) {
      for (let enemies = 1; enemies <= 3; enemies += 1) {
        const dock = computeQuestionRosterDock(party, enemies, geometry);
        expect(dock.party).toHaveLength(party);
        expect(dock.enemies).toHaveLength(enemies);
        for (const slot of dock.party) {
          expect(slot.x - QUESTION_PLATE_HALF_WIDTH, '我方名字牌左越界').toBeGreaterThanOrEqual(24);
          expect(slot.x + QUESTION_PLATE_HALF_WIDTH, '我方名字牌遮题卷/越界').toBeLessThanOrEqual(geometry.x - 12);
          expect(slot.artScale).toBe(QUESTION_PARTY_ART_SCALE);
          expect(slot.y).toBeGreaterThanOrEqual(24);
          expect(slot.y + 68, '我方名字牌/血条下沿越界').toBeLessThanOrEqual(720 - 24);
        }
        for (const slot of dock.enemies) {
          expect(slot.x - QUESTION_PLATE_HALF_WIDTH, '敌方名字牌遮题卷').toBeGreaterThanOrEqual(geometry.x + geometry.width + 12);
          expect(slot.x + QUESTION_PLATE_HALF_WIDTH, '敌方名字牌右越界').toBeLessThanOrEqual(1280 - 24);
          expect(slot.artScale).toBe(QUESTION_ENEMY_ART_SCALE);
          expect(slot.y).toBe(442);
          expect(slot.y + 68, '敌方名字牌/血条下沿越界').toBeLessThanOrEqual(720 - 24);
        }
        // 同排名字/血条文字不重叠：间距 ≥ 84px（名字 16px×≤3 字=48px；我方血条 84px、敌方 92px）
        const sameRow = (slots: typeof dock.party): void => {
          const byY = new Map<number, number[]>();
          for (const slot of slots) byY.set(slot.y, [...(byY.get(slot.y) ?? []), slot.x]);
          for (const xs of byY.values()) {
            xs.sort((a, b) => a - b);
            for (let i = 1; i < xs.length; i += 1) {
              expect(xs[i]! - xs[i - 1]!, '同排名字/血条重叠').toBeGreaterThanOrEqual(84);
            }
          }
        };
        sameRow(dock.party);
        sameRow(dock.enemies);
      }
    }
    // 5 人两排：后排名字牌下沿不与前排立绘重叠
    const five = computeQuestionRosterDock(5, 3, geometry);
    const back = five.party.slice(0, 2);
    const front = five.party.slice(2);
    expect(back.every((slot) => slot.y === 352)).toBe(true);
    expect(front.every((slot) => slot.y === 540)).toBe(true);
    expect(352 + 68).toBeLessThan(540 + 2 - 152 * QUESTION_PARTY_ART_SCALE);
    // 不同题卷宽度（560/640）下同样成立
    for (const width of [560, 640]) {
      const geo = { x: 640 - width / 2, width, top: 130 };
      const dock = computeQuestionRosterDock(5, 3, geo);
      for (const slot of dock.party) {
        expect(slot.x - QUESTION_PLATE_HALF_WIDTH).toBeGreaterThanOrEqual(24);
        expect(slot.x + QUESTION_PLATE_HALF_WIDTH).toBeLessThanOrEqual(geo.x - 12);
      }
      for (const slot of dock.enemies) {
        expect(slot.x - QUESTION_PLATE_HALF_WIDTH).toBeGreaterThanOrEqual(geo.x + width + 12);
        expect(slot.x + QUESTION_PLATE_HALF_WIDTH).toBeLessThanOrEqual(1256);
      }
    }
  });
});

describe('题卷文本行距校准 / 实测贴合（textFit 纯逻辑）', () => {
  it('按 Phaser 实测自然行高补 lineSpacing，使实际行距 == 布局 targetLineHeight（替代旧 lineHeight-fontSize）', () => {
    // body 22：Phaser MeasureText 自然行高实测 29px，布局目标行高 32 → 补 3；6 行实际高 = 6*29 + 5*3 = 189
    expect(calibratedLineSpacing(29 * 6, 6, 32)).toBeCloseTo(3, 6);
    const extra = calibratedLineSpacing(29 * 6, 6, 32);
    const actualHeight = 6 * 29 + 5 * extra;
    expect(actualHeight).toBe(189);
    // 布局卡片高 = 6*32 + 上下各 8 = 208；居中后上下各余 9.5px ≥4
    const cardHeight = 6 * 32 + 16;
    const top = (cardHeight - actualHeight) / 2;
    expect(top).toBeGreaterThanOrEqual(QUESTION_TEXT_FIT_MARGIN);
    expect(cardHeight - actualHeight - top).toBeGreaterThanOrEqual(QUESTION_TEXT_FIT_MARGIN);
    expect(textBlockFits(top, top + actualHeight, 0, cardHeight)).toBe(true);
    // 旧实现（lineSpacing = 32 - 22 = 10）→ 6 行实际 224px，居中后上下各 -8px → 越卡（textFit 可检出）
    const legacyHeight = 6 * 29 + 5 * 10;
    const legacyTop = (cardHeight - legacyHeight) / 2;
    expect(textBlockFits(legacyTop, legacyTop + legacyHeight, 0, cardHeight)).toBe(false);
  });

  it('单行不补行距；自然行高超过目标时不压缩（交 textFit 判 overflow）；非法值安全', () => {
    expect(calibratedLineSpacing(29, 1, 32)).toBe(0);
    expect(calibratedLineSpacing(40 * 4, 4, 32)).toBe(0);
    expect(calibratedLineSpacing(Number.NaN, 4, 32)).toBe(0);
    // 自然行高 40 > 目标 32：4 行实际 160；卡片仅 4*32+16=144 → 居中后必然越界 → overflow 可检出
    const actual = 4 * 40;
    const top = (144 - actual) / 2;
    expect(textBlockFits(top, top + actual, 0, 144)).toBe(false);
  });

  it('textBlockFits：≥4px 余量边界（含 0.01 容差）与容器外判定', () => {
    expect(textBlockFits(104, 196, 100, 200)).toBe(true);
    expect(textBlockFits(103.9, 196, 100, 200)).toBe(false);
    expect(textBlockFits(104, 196.1, 100, 200)).toBe(false);
    expect(textBlockFits(104.01, 195.99, 100, 200)).toBe(true);
    expect(textBlockFits(90, 210, 100, 200)).toBe(false);
    expect(textBlockFits(Number.NaN, 100, 0, 200)).toBe(false);
  });

  it('所有布局（2×2/列表/滚动/长选项）在保守自然行高下文本块均收在卡片/底板内并留 ≥4px', () => {
    const longText = '三藏劝“莫要与人斗富”，见老僧借看袈裟便埋怨行者，事后又责“火起时，只该助水”；其谨慎知礼，却未识众僧先起毒心，也有迂执';
    const cases: QuestionPanelLayout[] = [
      makeLayout(),
      makeLayout({ options: OPTIONS_4.slice(0, 2) }),
      makeLayout({ options: OPTIONS_4.slice(0, 3) }),
      makeLayout({
        options: [
          { displayKey: 'A', text: '三藏与老僧合谋骗取袈裟', isCorrect: false },
          { displayKey: 'B', text: longText, isCorrect: true },
          { displayKey: 'C', text: '三藏主张拿出袈裟与老僧斗富', isCorrect: false },
          { displayKey: 'D', text: '三藏毫无惧意，欣赏行者放火', isCorrect: false },
        ],
      }),
      makeLayout({ stem: '题'.repeat(120), options: OPTIONS_4.map((o) => ({ ...o, text: '选'.repeat(40) })) }),
    ];
    for (const layout of cases) {
      for (const option of layout.options) {
        // 保守自然行高 = 字号 ×1.35（真实 body22=29≈1.32em，body20=26≈1.30em，均在范围内）
        const naturalHeight = option.lines.length * option.fontSize * 1.35;
        const extra = calibratedLineSpacing(naturalHeight, option.lines.length, option.lineHeight);
        const actual = naturalHeight + (option.lines.length - 1) * extra;
        const top = (option.cardHeight - actual) / 2;
        expect(
          textBlockFits(top, top + actual, 0, option.cardHeight),
          `选项 ${option.displayKey}（${option.lines.length} 行）`,
        ).toBe(true);
        expect(top, `选项 ${option.displayKey} 上余量`).toBeGreaterThanOrEqual(QUESTION_TEXT_FIT_MARGIN - 0.01);
        expect(option.cardHeight - actual - top, `选项 ${option.displayKey} 下余量`).toBeGreaterThanOrEqual(
          QUESTION_TEXT_FIT_MARGIN - 0.01,
        );
      }
      // 题干：top 锚定 stemTop；实测自然行高（title 字号 ×1.35，真实 title26=34≈1.31em）下须收在底板内且上下 ≥4px
      const stemNatural = layout.stem.lines.length * layout.stem.fontSize * 1.35;
      const stemExtra = calibratedLineSpacing(stemNatural, layout.stem.lines.length, layout.stem.lineHeight);
      const stemActual = stemNatural + (layout.stem.lines.length - 1) * stemExtra;
      const stemTop = layout.stem.y - layout.stem.lineHeight / 2;
      const plateTop = layout.stemPlate.y - layout.stemPlate.height / 2;
      const plateBottom = layout.stemPlate.y + layout.stemPlate.height / 2;
      expect(textBlockFits(stemTop, stemTop + stemActual, plateTop, plateBottom), `题干 ${layout.stem.lines.length} 行`).toBe(true);
    }
  });
});

describe('题卷字号口径', () => {
  it('题干/选项字号档位均 ≥16，帮助行 ≥12（全部字号 ≥12）', () => {
    for (const size of QUESTION_FONT_SIZES.stem) expect(size).toBeGreaterThanOrEqual(16);
    for (const size of QUESTION_FONT_SIZES.option) expect(size).toBeGreaterThanOrEqual(16);
    expect(QUESTION_FONT_SIZES.minBody).toBeGreaterThanOrEqual(16);
    expect(QUESTION_FONT_SIZES.help).toBeGreaterThanOrEqual(12);
    expect(QUESTION_FONT_SIZES.skip).toBeGreaterThanOrEqual(12);
    expect(QUESTION_FONT_SIZES.title).toBeGreaterThanOrEqual(16);
    expect(QUESTION_FONT_SIZES.header).toBeGreaterThanOrEqual(16);
    expect(Math.min(...Object.values(QUESTION_FONT_SIZES).flatMap((v) => (Array.isArray(v) ? [...v] : [v])))).toBeGreaterThanOrEqual(12);
    // 长题干分档：26/22/20/18
    expect(makeLayout({ stem: '短题干' }).stem.fontSize).toBe(26);
    expect(makeLayout({ stem: '题'.repeat(55) }).stem.fontSize).toBe(22);
    expect(makeLayout({ stem: '题'.repeat(80) }).stem.fontSize).toBe(20);
    expect(makeLayout({ stem: '题'.repeat(150) }).stem.fontSize).toBe(18);
  });
});

// ---------------------------------------------------------------------------
// V2.4.1：题卷头部条目图标（图标在「角色 · 宝物 · 名称」左侧，文本右移让位）
// ---------------------------------------------------------------------------
describe('V2.4.1 题卷头部条目图标', () => {
  it('带图标：图标位于头部左侧、文案右移且完整不截断，题卷/题干/选项几何不变', () => {
    const header = '唐僧 · 宝物 · 火尖枪';
    const plain = makeLayout({ header, seal: '宝' });
    const withIcon = makeLayout({
      header,
      seal: '宝',
      headerIcon: { kind: 'artifact', id: 'huojian-qiang', name: '火尖枪', rarity: 'fine' },
    });
    expect(plain.header.icon).toBeNull();
    const icon = withIcon.header.icon!;
    expect(icon).toMatchObject({ kind: 'artifact', id: 'huojian-qiang', name: '火尖枪', rarity: 'fine', size: 28 });
    // 宝物头部图标带稀有度（供 questionPanel 用稀有度色调渲染，不再一律金色）。
    expect(icon.rarity).toBe('fine');
    // 图标在题卷内、位于头部文字左侧且不压字。
    expect(icon.x - icon.size / 2).toBeGreaterThanOrEqual(withIcon.panelLeft + 24);
    expect(icon.x + icon.size / 2).toBeLessThanOrEqual(withIcon.header.x);
    expect(withIcon.header.x).toBeGreaterThan(plain.header.x);
    expect(withIcon.header.width).toBeLessThan(plain.header.width);
    // 文案完整换行（无截断）；头部仍收在题卷右侧内。
    expect(withIcon.header.lines.join('')).toBe(header);
    expect(withIcon.header.lines.length).toBeLessThanOrEqual(2);
    expect(withIcon.header.x + withIcon.header.width).toBeLessThanOrEqual(
      withIcon.panelLeft + withIcon.panelWidth - 24 + 0.01,
    );
    // 图标垂直位于头部第一行中心；题卷固定几何、分隔线、题干与选项布局均不受图标影响。
    expect(icon.y).toBe(withIcon.header.y);
    expect(withIcon.panel).toEqual(plain.panel);
    expect(withIcon.dividerY).toBe(plain.dividerY);
    expect(withIcon.stem).toEqual(plain.stem);
    expect(withIcon.options.map((o) => o.rect)).toEqual(plain.options.map((o) => o.rect));
    expect(icon.y - icon.size / 2).toBeGreaterThanOrEqual(withIcon.panelTop + 24);
    expect(withIcon.header.y + withIcon.header.height).toBeLessThan(withIcon.stemPlate.y - withIcon.stemPlate.height / 2);
  });

  it('长条目名 + 图标：头部自动换行仍完整、在题卷内，不挤占题干/选项', () => {
    const header = '孙悟空 · 神通 · 法天象地（测试长条目名称）';
    const withIcon = makeLayout({
      header,
      seal: '通',
      headerIcon: { kind: 'divine', id: 'fatian-xiangdi', name: '法天象地' },
    });
    expect(withIcon.header.icon).toMatchObject({ kind: 'divine', id: 'fatian-xiangdi', size: 28 });
    expect(withIcon.header.lines.join('')).toBe(header);
    expect(withIcon.header.lines.length).toBeGreaterThanOrEqual(1);
    expect(withIcon.header.lines.length).toBeLessThanOrEqual(2);
    expect(withIcon.header.x + withIcon.header.width).toBeLessThanOrEqual(
      withIcon.panelLeft + withIcon.panelWidth - 24 + 0.01,
    );
    // 题卷仍为固定 600×550，且头部/题干/选项不与图标重叠（题干在头部下方）。
    expect(withIcon.panel).toMatchObject({ x: 640, y: 405, width: 600, height: 550 });
    expect(withIcon.stemPlate.y - withIcon.stemPlate.height / 2).toBeGreaterThan(withIcon.dividerY);
    expect(withIcon.options.every((o) => o.rect.x - o.rect.width / 2 >= withIcon.panelLeft + 16)).toBe(true);
  });

  it('攻击/防守题不显示条目图标（即使调用方误传）；无图标时头部 x/width 与旧版一致', () => {
    const attack = makeLayout({ header: '孙悟空 · 攻击 · 红孩儿' });
    expect(attack.header.icon).toBeNull();
    expect(attack.header.x).toBe(attack.panelLeft + 36);
    expect(attack.header.width).toBe(attack.panelWidth - 60);
    const defense = makeLayout({
      kind: 'defense',
      header: '防守 · 黑熊精来袭',
      seal: '守',
      headerIcon: { kind: 'artifact', id: 'huojian-qiang', name: '火尖枪' },
    });
    expect(defense.header.icon).toBeNull();
    expect(defense.header.lines.join('')).toBe('防守 · 黑熊精来袭');
  });
});
