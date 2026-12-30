/** 与规范书第 8 章对齐的色彩、字体与动效常量。 */

export const FONTS = {
  /** 标题、关卡名、按钮：碑刻/宋体气质 */
  title: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif',
  /** 正文、说明、标签：高可读黑体 */
  body: '"Noto Sans SC", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", sans-serif',
  /** 书法点缀：楷体 */
  kai: '"KaiTi", "STKaiti", "Kaiti SC", "FangSong", "Noto Serif SC", serif',
} as const;

export const COLORS = {
  inkDeep: 0x06121f,
  ink: 0x0a1a2a,
  inkSoft: 0x10263a,
  navy: 0x1a2a4a,
  navyLight: 0x27425e,
  gold: 0xd4a017,
  goldBright: 0xffd76b,
  goldPale: 0xf5e2b3,
  goldDark: 0x96701d,
  red: 0xc41e3a,
  redBright: 0xe0433d,
  redDeep: 0x7d1626,
  paper: 0xf8f4e8,
  paperWarm: 0xfff8e7,
  parchment: 0xeadcbd,
  parchmentDark: 0xd7c39d,
  inkText: 0x2c241b,
  inkMuted: 0x746653,
  mist: 0xb0c4de,
  mistPale: 0xe8f0f8,
  jade: 0x2e8b72,
  jadeBright: 0x55b99f,
  success: 0x2f8a68,
  successPale: 0xe4f1e6,
  danger: 0xd9483f,
  dangerPale: 0xfae6e1,
  white: 0xffffff,
  black: 0x000000,
} as const;

export const CSS = {
  inkDeep: '#06121f',
  ink: '#0a1a2a',
  gold: '#d4a017',
  goldBright: '#ffd76b',
  goldPale: '#f5e2b3',
  cream: '#f4e7c8',
  paper: '#f8f4e8',
  paperWarm: '#fff8e7',
  inkText: '#2c241b',
  inkMuted: '#746653',
  mist: '#b0c4de',
  mistPale: '#e8f0f8',
  danger: '#e25b50',
  dangerSoft: '#ffb3a8',
  success: '#6fd0aa',
  successBright: '#8be2bf',
  red: '#c41e3a',
  redBright: '#e0433d',
  jade: '#3d9a80',
  white: '#ffffff',
} as const;

export const LAYOUT = {
  width: 1280,
  height: 720,
  frameInset: 14,
  /**
   * 舆图固定区：头部 96px、尾部 72px；中间为可横向拖动的地图视口。
   */
  mapHeaderHeight: 96,
  mapFooterHeight: 72,
  mapNodeRadius: 30,
  mapLockedRadius: 22,
  mapColumns: 2,
  mapRowStep: 92,
  mapContentLeft: 30,
  mapContentTop: 36,
  mapBannerHeight: 64,
  mapFirstRowOffset: 92,
  mapGroupGap: 72,
  mapColumnXs: [150, 330] as readonly number[],
} as const;

export const MOTION = {
  fast: 120,
  normal: 220,
  slow: 420,
} as const;
