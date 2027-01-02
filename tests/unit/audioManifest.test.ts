import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// AudioManager.playSfx 运行时解析测试用：Phaser 仅需 Loader.Events，其余以假场景替代（不依赖浏览器音频）。
vi.mock('phaser', () => ({
  default: {
    Loader: {
      Events: {
        COMPLETE: 'complete',
        FILE_LOAD_ERROR: 'loaderror',
      },
    },
  },
}));

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import audioManifest from '../../config/audio_manifest.json';
import { validateAudioManifest } from '../../src/services/configValidation';
import { audio } from '../../src/services/audio';

const root = process.cwd();

function exists(rel: string): boolean {
  return fs.existsSync(path.join(root, 'assets', rel));
}

describe('音频清单与落盘对账', () => {
  it('清单结构通过启动校验', () => {
    expect(() => validateAudioManifest(audioManifest)).not.toThrow();
  });

  it('9 首 BGM 全部注册且 ogg/mp3 文件落盘', () => {
    const bgm = audioManifest.bgm as Record<string, { ogg: string; mp3: string }>;
    expect(Object.keys(bgm)).toHaveLength(9);
    for (const [id, entry] of Object.entries(bgm)) {
      expect(exists(entry.ogg), `bgm.${id}.ogg 缺失`).toBe(true);
      expect(exists(entry.mp3), `bgm.${id}.mp3 缺失`).toBe(true);
    }
    for (const id of ['menu', 'map', 'brief', 'battle', 'boss', 'victory', 'defeat', 'training', 'finale']) {
      expect(bgm[id], `缺少 BGM：${id}`).toBeTruthy();
    }
  });

  it('音频精灵 38 帧（语义 id 齐全）且 ogg/mp3 落盘', () => {
    const sprite = audioManifest.sprite as { ogg: string; mp3: string; frames: Record<string, { start: number; end: number }> };
    expect(Object.keys(sprite.frames)).toHaveLength(38);
    expect(exists(sprite.ogg)).toBe(true);
    expect(exists(sprite.mp3)).toBe(true);
    for (const id of ['ui-click', 'combat-staff', 'combat-miss', 'combat-crit', 'combat-block', 'enemy-turn', 'enemy-hit', 'enemy-dispel', 'sys-victory', 'sys-fail', 'sys-finale-bell', 'enemy-tang-alert']) {
      expect(sprite.frames[id], `缺少精灵帧：${id}`).toBeTruthy();
    }
    for (const [id, frame] of Object.entries(sprite.frames)) {
      expect(frame.end, `帧 ${id} 区间非法`).toBeGreaterThan(frame.start);
    }
  });

  it('8 个 Boss 登场/咆哮独立音效（16 条）全部落盘', () => {
    const sfx = audioManifest.sfx as Record<string, { ogg: string; mp3: string }>;
    expect(Object.keys(sfx)).toHaveLength(16);
    for (const [id, entry] of Object.entries(sfx)) {
      expect(exists(entry.ogg), `sfx.${id}.ogg 缺失`).toBe(true);
      expect(exists(entry.mp3), `sfx.${id}.mp3 缺失`).toBe(true);
    }
    for (const boss of ['baigu', 'qingniu', 'liuer', 'niumo', 'qingshi', 'baixiang', 'dapeng', 'huangfeng']) {
      expect(sfx[`boss-${boss}-enter`], `缺少 ${boss} 登场音效`).toBeTruthy();
      expect(sfx[`boss-${boss}-roar`], `缺少 ${boss} 咆哮音效`).toBeTruthy();
    }
  });

  it('授权信息如实标注（待复核，不上线前需签核）', () => {
    const license = audioManifest.license as { status: string; source: string; registry: string };
    expect(license.source).toContain('AI 生成');
    expect(license.status).toBe('待复核');
    expect(fs.existsSync(path.join(root, license.registry))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// issue #1 + #4 + V2.4 合并战斗音效（combatSfx）：190 条原创程序化 WAV（22050Hz / 单声道 / 16-bit PCM）
// 断言只依赖清单、磁盘文件与 WAV 头/样本统计，不依赖听感。
// ---------------------------------------------------------------------------

/** spec §3 锁定 ID 清单（与 docs/18_打斗表现体系设计.md、scripts/generate-combat-sfx.mjs 对齐）。 */
const LOCKED_COMBAT_SFX_IDS: Record<string, string[]> = {
  'party-attack': [
    'atk-tang-t1', 'atk-tang-t2', 'atk-tang-t3', 'atk-tang-t4',
    'atk-wukong-t1', 'atk-wukong-t2', 'atk-wukong-t3', 'atk-wukong-t4',
    'atk-bailongma-t1', 'atk-bailongma-t2', 'atk-bailongma-t3', 'atk-bailongma-t4',
    'atk-bajie-t1', 'atk-bajie-t2', 'atk-bajie-t3', 'atk-bajie-t4',
    'atk-shaseng-t1', 'atk-shaseng-t2', 'atk-shaseng-t3', 'atk-shaseng-t4',
  ],
  'enemy-attack': [
    'atk-enemy-human', 'atk-enemy-demon', 'atk-enemy-beast', 'atk-enemy-dragon', 'atk-enemy-bird',
    'atk-enemy-tree', 'atk-enemy-insect', 'atk-enemy-snake', 'atk-enemy-undead', 'atk-enemy-celestial', 'atk-enemy-spirit',
  ],
  'ally-signature': [
    'sig-jingubang-fa', 'sig-shenwai-shenfa', 'sig-qishier-bian', 'sig-dingshen-fa', 'sig-jiuchi-hengpa',
    'sig-daoda-yipa', 'sig-sanshiliu-bian', 'sig-jinguzhou', 'sig-duoxin-jing', 'sig-duwang-zhenyan',
    'sig-jiasha-huti', 'sig-xiangyao-pibo', 'sig-xiangyao-hengjiang', 'sig-juanlian-hufa', 'sig-hualong-huzhu',
    'sig-yinzong-chongzhen', 'sig-gonge-feidao', 'sig-bishui-fa', 'sig-shuishe-dun', 'sig-longma-lingyao',
    'sig-jingang-zhuo', 'sig-bajiao-shan', 'sig-zijin-honghulu', 'sig-yangzhi-yujingping', 'sig-huangjin-sheng',
    'sig-zhaoyao-jing', 'sig-zijin-ling', 'sig-renzhong-dai', 'sig-jinnao',
    'sig-qixing-jian', 'sig-heiying-qiang', 'sig-huojian-qiang', 'sig-jiuban-chitong-chui', 'sig-panlong-guaizhang',
    'sig-huntie-gun', 'sig-yinyang-erqi-ping', 'sig-daoyao-chu', 'sig-suixin-tieguan-bing',
    'sig-fatian-xiangdi', 'sig-santou-liubi',
    'sig-jiuming-haomao', 'sig-pantao', 'sig-renshen-guo',
  ],
  'form-signature': [
    'sig-form-wukong-sparrow', 'sig-form-wukong-fish', 'sig-form-wukong-temple', 'sig-form-wukong-bug',
    'sig-form-wukong-fake-ox', 'sig-form-bajie-boar', 'sig-form-bajie-rock',
  ],
  'enemy-signature': [
    'sig-enemy-sanmei-shenfeng', 'sig-enemy-sanmei-zhenhuo', 'sig-enemy-jingang-zhuo', 'sig-enemy-fenshen-gunfa',
    'sig-enemy-moqu-hengsao', 'sig-enemy-renzhong-dai', 'sig-enemy-zijin-ling', 'sig-enemy-tunren',
    'sig-enemy-juanbi', 'sig-enemy-shuangchi-xijuan', 'sig-enemy-jiukou-qinren',
    'sig-enemy-qingman-zhizhang',
    'sig-enemy-wangnian-huanxiang',
    'sig-enemy-hupu',
    'sig-enemy-hushi',
    'sig-enemy-fuji',
    'sig-enemy-heiying-qiang',
    'sig-enemy-huafeng-dun',
    'sig-enemy-diangang-cha',
    'sig-enemy-baigu-zhua',
    'sig-enemy-yuanqi-chanshen',
    'sig-enemy-heiyan-dingshenfa',
    'sig-enemy-zhangang-dao',
    'sig-enemy-yangzhi-yujingping',
    'sig-enemy-qixing-jian',
    'sig-enemy-laojun-bajiaoshan',
    'sig-enemy-zijin-honghulu',
    'sig-enemy-yishan-daohai',
    'sig-enemy-gang-dao',
    'sig-enemy-huojian-qiang',
    'sig-enemy-liehuo-nongyan',
    'sig-enemy-zhujie-gangbian',
    'sig-enemy-heishui-fanbo',
    'sig-enemy-wulei-fa',
    'sig-enemy-yunti-xiansheng',
    'sig-enemy-geban-caimei',
    'sig-enemy-jiuban-chitongchui',
    'sig-enemy-hanfeng-daxue',
    'sig-enemy-qingniu-chongzhuang',
    'sig-enemy-ruyi-jingou',
    'sig-enemy-luotai-quanshuiji',
    'sig-enemy-daoma-duzhuang',
    'sig-enemy-sangu-gangcha',
    'sig-enemy-liuer-lingyin',
    'sig-enemy-tiegan-luanbang',
    'sig-enemy-bajiaoshan-huishan',
    'sig-enemy-qingfeng-shuangjian',
    'sig-enemy-huntie-gun',
    'sig-enemy-bainiu-jujiao',
    'sig-enemy-jiutou-qigong',
    'sig-enemy-yueya-chan',
    'sig-enemy-muxian-shihui',
    'sig-enemy-chan-gen',
    'sig-enemy-langya-bang',
    'sig-enemy-jinnao-hezhao',
    'sig-enemy-tunxi',
    'sig-enemy-panjiao',
    'sig-enemy-zijinling-yan',
    'sig-enemy-zijinling-sha',
    'sig-enemy-jinmaohou-puji',
    'sig-enemy-sisheng-chanfu',
    'sig-enemy-zhuwang-kundi',
    'sig-enemy-qianyan-jinguang',
    'sig-enemy-wugong-du',
    'sig-enemy-changqiang',
    'sig-enemy-yinyang-erqiping',
    'sig-enemy-fangtian-ji',
    'sig-enemy-panlong-guaizhang',
    'sig-enemy-hanguang-dun',
    'sig-enemy-shuang-jian',
    'sig-enemy-yixie-ji',
    'sig-enemy-nayun-shou',
    'sig-enemy-fenban-meihuaji',
    'sig-enemy-siming-chan',
    'sig-enemy-shehui-qiebing',
    'sig-enemy-jiuling-shengzhao',
    'sig-enemy-sanxi-heji',
    'sig-enemy-jafo-daoyou',
    'sig-enemy-daoyao-chu',
    'sig-enemy-jiagongzhu-paoxiuqiu',
  ],
  common: [
    'combat2-cast', 'combat2-enemy-cast', 'combat2-whoosh', 'combat2-hit', 'combat2-hurt-ally', 'combat2-hurt-enemy',
    'combat2-block', 'combat2-perfect-block', 'combat2-dodge', 'combat2-shield', 'combat2-heal', 'combat2-revive',
    'combat2-burn', 'combat2-stun', 'combat2-seal', 'combat2-buff', 'combat2-debuff', 'combat2-guard', 'combat2-defend',
    'combat2-counter', 'combat2-miss', 'combat2-death-enemy', 'combat2-death-ally', 'combat2-captured', 'combat2-boss-ult',
  ],
  'boss-entrance': [
    'boss-honghai-er-enter', 'boss-huangmei-enter', 'boss-saitaisui-enter', 'boss-jiuling-enter',
  ],
};

const GROUP_EXPECTED_COUNTS: Record<string, number> = {
  'party-attack': 20,
  'enemy-attack': 11,
  'ally-signature': 43,
  'form-signature': 7,
  'enemy-signature': 80,
  common: 25,
  'boss-entrance': 4,
};

const ALLOWED_ROLES = [
  'attack',
  'signature',
  'cast',
  'hit',
  'hurt',
  'block',
  'perfect-block',
  'dodge',
  'shield',
  'heal',
  'revive',
  'dot',
  'status',
  'buff',
  'debuff',
  'guard',
  'defend',
  'counter',
  'miss',
  'death',
  'captured',
  'boss',
  'whoosh',
];

/** 通用分工音的 role 分类（起手/命中/受击/格挡/闪避/护盾/治疗/复活/状态/增益/减益/守护/防御/反击/落空/阵亡/被擒/绝技）。 */
const COMMON_ROLE_BY_ID: Record<string, string> = {
  'combat2-cast': 'cast',
  'combat2-enemy-cast': 'cast',
  'combat2-whoosh': 'whoosh',
  'combat2-hit': 'hit',
  'combat2-hurt-ally': 'hurt',
  'combat2-hurt-enemy': 'hurt',
  'combat2-block': 'block',
  'combat2-perfect-block': 'perfect-block',
  'combat2-dodge': 'dodge',
  'combat2-shield': 'shield',
  'combat2-heal': 'heal',
  'combat2-revive': 'revive',
  'combat2-burn': 'dot',
  'combat2-stun': 'status',
  'combat2-seal': 'status',
  'combat2-buff': 'buff',
  'combat2-debuff': 'debuff',
  'combat2-guard': 'guard',
  'combat2-defend': 'defend',
  'combat2-counter': 'counter',
  'combat2-miss': 'miss',
  'combat2-death-enemy': 'death',
  'combat2-death-ally': 'death',
  'combat2-captured': 'captured',
  'combat2-boss-ult': 'boss',
};

interface CombatSfxEntry {
  name: string;
  role: string;
  wav: string;
  ogg?: string;
  mp3?: string;
  license?: string;
}

interface CombatLicenseEntry {
  status: string;
  source: string;
  note: string;
}

const combatSfx = (audioManifest as unknown as { combatSfx: Record<string, CombatSfxEntry> }).combatSfx;
const combatLicense = (audioManifest as unknown as { combatLicense: CombatLicenseEntry }).combatLicense;
const combatWavDir = path.join(root, 'assets', 'audio', 'combat');

function readWav(id: string): Buffer {
  return fs.readFileSync(path.join(root, 'assets', 'audio', 'combat', `${id}.wav`));
}

describe('战斗音效 combatSfx（issue #1）', () => {
  it('combatSfx 恰好 190 条，ID 集合与锁定清单一致，各分组数量与签名唯一', () => {
    expect(combatSfx, 'manifest.combatSfx 缺失').toBeTruthy();
    const actualIds = Object.keys(combatSfx);
    expect(actualIds).toHaveLength(190);

    const expectedIds = Object.values(LOCKED_COMBAT_SFX_IDS).flat();
    expect(expectedIds).toHaveLength(190);
    expect(new Set(expectedIds).size, '锁定 ID 自身必须唯一').toBe(190);
    expect([...actualIds].sort()).toEqual([...expectedIds].sort());
    expect(actualIds, '清单顺序应与锁定清单一致').toEqual(expectedIds);

    // 分组数量：20 + 11 + 43 + 7 + 80 + 25 + 4 = 190（V2.4 宝物 18 件；V2.4.2 技能/形态/敌技）
    let total = 0;
    for (const [group, ids] of Object.entries(LOCKED_COMBAT_SFX_IDS)) {
      expect(ids, `${group} 数量`).toHaveLength(GROUP_EXPECTED_COUNTS[group]);
      expect(new Set(ids).size, `${group} 内 ID 重复`).toBe(ids.length);
      total += ids.length;
    }
    expect(total).toBe(190);
    expect(
      {
        'party-attack': LOCKED_COMBAT_SFX_IDS['party-attack']!.length,
        'enemy-attack': LOCKED_COMBAT_SFX_IDS['enemy-attack']!.length,
        'ally-signature': LOCKED_COMBAT_SFX_IDS['ally-signature']!.length,
        'form-signature': LOCKED_COMBAT_SFX_IDS['form-signature']!.length,
        'enemy-signature': LOCKED_COMBAT_SFX_IDS['enemy-signature']!.length,
        common: LOCKED_COMBAT_SFX_IDS.common!.length,
        'boss-entrance': LOCKED_COMBAT_SFX_IDS['boss-entrance']!.length,
      },
    ).toEqual({ 'party-attack': 20, 'enemy-attack': 11, 'ally-signature': 43, 'form-signature': 7, 'enemy-signature': 80, common: 25, 'boss-entrance': 4 });

    // 我方 5 人 × 4 段位；签名 43 + 7 + 80 = 130 条且互不重复
    for (const actor of ['tang', 'wukong', 'bailongma', 'bajie', 'shaseng']) {
      const tiers = LOCKED_COMBAT_SFX_IDS['party-attack']!.filter((id) => id.startsWith(`atk-${actor}-t`));
      expect(tiers, `${actor} 应有 4 个连对段位`).toEqual([1, 2, 3, 4].map((tier) => `atk-${actor}-t${tier}`));
    }
    const signatures = [
      ...LOCKED_COMBAT_SFX_IDS['ally-signature']!,
      ...LOCKED_COMBAT_SFX_IDS['form-signature']!,
      ...LOCKED_COMBAT_SFX_IDS['enemy-signature']!,
    ];
    expect(signatures).toHaveLength(130);
    expect(new Set(signatures).size, '签名 ID 必须唯一').toBe(130);

    // V2.4 新增 9 条宝物签名：ID 为 sig-<宝物 id>，名称与宝物正式名一致。
    const newTreasureSignatures: Record<string, string> = {
      'sig-qixing-jian': '七星剑',
      'sig-heiying-qiang': '黑缨枪',
      'sig-huojian-qiang': '火尖枪',
      'sig-jiuban-chitong-chui': '九瓣赤铜锤',
      'sig-panlong-guaizhang': '蟠龙拐杖',
      'sig-huntie-gun': '混铁棍',
      'sig-yinyang-erqi-ping': '阴阳二气瓶',
      'sig-daoyao-chu': '捣药杵',
      'sig-suixin-tieguan-bing': '随心铁杆兵',
    };
    for (const [id, name] of Object.entries(newTreasureSignatures)) {
      expect(LOCKED_COMBAT_SFX_IDS['ally-signature'], `${id} 应在锁定清单`).toContain(id);
      expect(combatSfx[id], `${id} 未在 manifest 注册`).toBeTruthy();
      expect(combatSfx[id]!.name, `${id}.name`).toBe(name);
      expect(combatSfx[id]!.role, `${id}.role`).toBe('signature');
      expect(combatSfx[id]!.wav, `${id}.wav`).toBe(`audio/combat/${id}.wav`);
    }

    // 与既有 BGM / 精灵帧 / Boss 独立音效不得重名（保证 playSfx 解析顺序无歧义）。
    const existingIds = new Set([
      ...Object.keys(audioManifest.bgm),
      ...Object.keys(audioManifest.sprite.frames),
      ...Object.keys(audioManifest.sfx),
    ]);
    for (const id of expectedIds) expect(existingIds.has(id), `combatSfx 与既有音频 ID 冲突：${id}`).toBe(false);
  });

  it('每条 manifest 条目都有 name/role/wav，wav 为 audio/combat/<id>.wav，role 合法且 23 个分类均有使用', () => {
    for (const [id, entry] of Object.entries(combatSfx)) {
      expect(typeof entry.name, `${id}.name 类型`).toBe('string');
      expect(entry.name.trim(), `${id}.name 非空`).not.toBe('');
      expect(ALLOWED_ROLES, `${id}.role 应在允许集合内`).toContain(entry.role);
      expect(entry.wav, `${id}.wav 应为相对路径 audio/combat/<id>.wav`).toBe(`audio/combat/${id}.wav`);
      expect(entry.wav.includes('..'), `${id}.wav 不得含 ..`).toBe(false);
      expect(entry.wav.endsWith('.wav'), `${id}.wav 必须以 .wav 结尾`).toBe(true);
    }

    // 角色分组：普攻 = attack，签名 = signature，Boss 入场 = boss。
    const groupRole: Record<string, string> = {
      'party-attack': 'attack',
      'enemy-attack': 'attack',
      'ally-signature': 'signature',
      'form-signature': 'signature',
      'enemy-signature': 'signature',
      'boss-entrance': 'boss',
    };
    for (const [group, role] of Object.entries(groupRole)) {
      for (const id of LOCKED_COMBAT_SFX_IDS[group]!) {
        expect(combatSfx[id]?.role, `${id} 的 role`).toBe(role);
      }
    }
    // 通用分工音逐条核对 role 分类。
    for (const [id, role] of Object.entries(COMMON_ROLE_BY_ID)) {
      expect(combatSfx[id]?.role, `${id} 的 role`).toBe(role);
    }
    expect(new Set(Object.values(combatSfx).map((entry) => entry.role))).toEqual(new Set(ALLOWED_ROLES));
  });

  it('190 条 wav 全部落盘、目录无多余文件，且文件内容两两不同（SHA-256 唯一）', () => {
    expect(fs.existsSync(combatWavDir), 'assets/audio/combat 目录缺失').toBe(true);
    const onDisk = fs.readdirSync(combatWavDir).filter((name) => name.toLowerCase().endsWith('.wav')).sort();
    const expectedFiles = Object.keys(combatSfx).map((id) => `${id}.wav`).sort();
    expect(onDisk).toEqual(expectedFiles);
    expect(onDisk).toHaveLength(190);

    const hashes = new Set<string>();
    for (const [id, entry] of Object.entries(combatSfx)) {
      expect(exists(entry.wav), `audio/combat/${id}.wav 未落盘`).toBe(true);
      const buf = readWav(id);
      expect(buf.length, `${id}.wav 文件过短`).toBeGreaterThan(44);
      hashes.add(createHash('sha256').update(buf).digest('hex'));
    }
    expect(hashes.size, '190 条音效必须两两不同').toBe(190);
  });

  it('WAV 前 44 字节为 RIFF/WAVE + fmt(16)/PCM + 22050Hz/单声道/16-bit，时长合规且无削波', () => {
    for (const id of Object.keys(combatSfx)) {
      const buf = readWav(id);
      const pathLabel = `audio/combat/${id}.wav`;
      expect(buf.length, `${pathLabel} 不足 44 字节`).toBeGreaterThanOrEqual(44);
      expect(buf.toString('ascii', 0, 4), `${id} RIFF 标识`).toBe('RIFF');
      expect(buf.readUInt32LE(4), `${id} RIFF 块长度`).toBe(buf.length - 8);
      expect(buf.toString('ascii', 8, 12), `${id} WAVE 标识`).toBe('WAVE');
      expect(buf.toString('ascii', 12, 16), `${id} fmt 块`).toBe('fmt ');
      expect(buf.readUInt32LE(16), `${id} fmt 块长度`).toBe(16);
      expect(buf.readUInt16LE(20), `${id} 音频格式应为 PCM(1)`).toBe(1);
      expect(buf.readUInt16LE(22), `${id} 声道数`).toBe(1);
      expect(buf.readUInt32LE(24), `${id} 采样率`).toBe(22050);
      expect(buf.readUInt32LE(28), `${id} 字节率`).toBe(22050 * 2);
      expect(buf.readUInt16LE(32), `${id} 块对齐`).toBe(2);
      expect(buf.readUInt16LE(34), `${id} 位深`).toBe(16);
      expect(buf.toString('ascii', 36, 40), `${id} data 块`).toBe('data');
      const dataSize = buf.readUInt32LE(40);
      expect(dataSize, `${id} data 长度`).toBe(buf.length - 44);
      expect(dataSize % 2, `${id} data 长度应为偶数`).toBe(0);

      const frames = dataSize / 2;
      const duration = frames / 22050;
      const isBossEntrance = LOCKED_COMBAT_SFX_IDS['boss-entrance']!.includes(id);
      if (isBossEntrance) {
        // Boss 入场约 1.0s
        expect(duration, `${id} Boss 入场时长`).toBeGreaterThanOrEqual(0.9 - 1e-9);
        expect(duration, `${id} Boss 入场时长`).toBeLessThanOrEqual(1.1 + 1e-9);
      } else {
        expect(duration, `${id} 时长`).toBeGreaterThanOrEqual(0.2 - 1e-9);
        expect(duration, `${id} 时长`).toBeLessThanOrEqual(0.9 + 1e-9);
      }

      // 全量样本：不得触顶削波，且不是静音（避免“空文件占位”通过）。
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < frames; i += 1) {
        const value = buf.readInt16LE(44 + i * 2);
        const abs = Math.abs(value);
        if (abs > peak) peak = abs;
        sumSq += value * value;
      }
      expect(peak, `${id} 触顶削波`).toBeLessThan(32767);
      expect(peak / 32767, `${id} 归一化峰值`).toBeGreaterThan(0.5);
      expect(Math.sqrt(sumSq / frames) / 32767, `${id} RMS（非静音）`).toBeGreaterThan(0.02);
    }
  });

  it('combatLicense 如实标注原创程序化合成、无外部采样/无第三方版权素材', () => {
    expect(combatLicense, 'manifest.combatLicense 缺失').toBeTruthy();
    expect(combatLicense.status).toBe('原创（程序化合成）');
    expect(combatLicense.status).toContain('原创');
    expect(combatLicense.source).toBe('scripts/generate-combat-sfx.mjs');
    expect(fs.existsSync(path.join(root, combatLicense.source)), '合成脚本不存在').toBe(true);
    expect(combatLicense.note).toContain('无外部采样');
    expect(combatLicense.note).toContain('无第三方版权素材');
  });

  it('V2.4 新增 9 条宝物签名音：时长 0.6–0.9s、峰值归一 0.84、无削波、内容两两不同', () => {
    const ids = [
      'sig-qixing-jian', 'sig-heiying-qiang', 'sig-huojian-qiang', 'sig-jiuban-chitong-chui',
      'sig-panlong-guaizhang', 'sig-huntie-gun', 'sig-yinyang-erqi-ping', 'sig-daoyao-chu', 'sig-suixin-tieguan-bing',
    ];
    const hashes = new Set<string>();
    for (const id of ids) {
      const buf = readWav(id);
      const frames = buf.readUInt32LE(40) / 2;
      const duration = frames / 22050;
      expect(duration, `${id} 时长下限`).toBeGreaterThanOrEqual(0.6 - 1e-9);
      expect(duration, `${id} 时长上限`).toBeLessThanOrEqual(0.9 + 1e-9);
      let peak = 0;
      let clipped = 0;
      let sumSq = 0;
      for (let i = 0; i < frames; i += 1) {
        const value = buf.readInt16LE(44 + i * 2);
        const abs = Math.abs(value);
        if (abs > peak) peak = abs;
        if (abs >= 32767) clipped += 1;
        sumSq += value * value;
      }
      expect(clipped, `${id} 削波样本数`).toBe(0);
      expect(peak / 32767, `${id} 归一化峰值`).toBeGreaterThanOrEqual(0.83);
      expect(peak / 32767, `${id} 归一化峰值`).toBeLessThanOrEqual(0.841);
      expect(Math.sqrt(sumSq / frames) / 32767, `${id} RMS（非静音）`).toBeGreaterThan(0.02);
      hashes.add(createHash('sha256').update(buf).digest('hex'));
    }
    expect(hashes.size, '9 条新签名音必须两两不同').toBe(9);
  });

  it('启动校验拒绝缺失/非法的 combatSfx 与 combatLicense，原清单保持通过', () => {
    type MutableManifest = {
      combatSfx?: Record<string, Record<string, unknown> | null>;
      combatLicense?: Record<string, unknown> | null;
      [key: string]: unknown;
    };
    const cloneManifest = (): MutableManifest => JSON.parse(JSON.stringify(audioManifest)) as MutableManifest;

    const cases: Array<{ label: string; mutate: (manifest: MutableManifest) => void; message: RegExp }> = [
      { label: 'combatSfx 缺失', mutate: (m) => { delete m.combatSfx; }, message: /combatSfx 缺失/ },
      { label: 'combatSfx 为空对象', mutate: (m) => { m.combatSfx = {}; }, message: /combatSfx 为空/ },
      { label: 'combatSfx 条目为 null', mutate: (m) => { m.combatSfx!['combat2-cast'] = null; }, message: /combatSfx\.combat2-cast 非法/ },
      { label: 'name 缺失', mutate: (m) => { delete m.combatSfx!['combat2-cast']!.name; }, message: /combat2-cast\.name 非法/ },
      { label: 'name 为空白', mutate: (m) => { m.combatSfx!['combat2-cast']!.name = '   '; }, message: /combat2-cast\.name 非法/ },
      { label: 'role 缺失', mutate: (m) => { delete m.combatSfx!['combat2-cast']!.role; }, message: /combat2-cast\.role 非法/ },
      { label: 'role 不在允许集合', mutate: (m) => { m.combatSfx!['combat2-cast']!.role = 'explosion'; }, message: /combat2-cast\.role 非法/ },
      { label: 'wav 缺失', mutate: (m) => { delete m.combatSfx!['combat2-cast']!.wav; }, message: /combat2-cast\.wav 非法/ },
      { label: 'wav 为空白', mutate: (m) => { m.combatSfx!['combat2-cast']!.wav = '  '; }, message: /combat2-cast\.wav 非法/ },
      { label: 'wav 越界路径', mutate: (m) => { m.combatSfx!['combat2-cast']!.wav = 'audio/combat/../../secret.wav'; }, message: /combat2-cast\.wav 非法/ },
      { label: 'wav 不是 .wav', mutate: (m) => { m.combatSfx!['combat2-cast']!.wav = 'audio/combat/combat2-cast.ogg'; }, message: /combat2-cast\.wav 非法/ },
      { label: '可选 ogg 越界', mutate: (m) => { m.combatSfx!['combat2-cast']!.ogg = '../x.ogg'; }, message: /combat2-cast\.ogg 非法/ },
      { label: 'combatLicense 缺失', mutate: (m) => { delete m.combatLicense; }, message: /combatLicense 缺失/ },
      { label: 'combatLicense 为 null', mutate: (m) => { m.combatLicense = null; }, message: /combatLicense 缺失/ },
      { label: 'combatLicense.status 为空白', mutate: (m) => { m.combatLicense = { ...(m.combatLicense ?? {}), status: '  ' }; }, message: /combatLicense\.status 非法/ },
      { label: 'combatLicense.source 缺失', mutate: (m) => { const license = { ...(m.combatLicense ?? {}) }; delete license.source; m.combatLicense = license; }, message: /combatLicense\.source 非法/ },
    ];
    for (const { label, mutate, message } of cases) {
      const manifest = cloneManifest();
      mutate(manifest);
      expect(() => validateAudioManifest(manifest), label).toThrow(message);
    }
    expect(() => validateAudioManifest(cloneManifest())).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// AudioManager.playSfx 运行时链路（mock Phaser Loader，不依赖真实音频播放/听感）：
// 解析顺序 = 既有 sfx Boss 独立文件 → combatSfx 独立 wav → sprite.frames；缺失/失败静默降级。
// ---------------------------------------------------------------------------

type LoaderHandler = (...args: any[]) => void;

function flushRuntime(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 假场景：Phaser Loader 行为对齐——加载中再次 start() 不单独触发 COMPLETE，队列全部结束后统一触发一次。 */
function makeAudioScene(options: { failKeys?: string[] } = {}) {
  const failKeys = new Set(options.failKeys ?? []);
  const listeners = new Map<string, Set<LoaderHandler>>();
  const audioCalls: Array<{ key: string; urls: string[] }> = [];
  const playedKeys: string[] = [];
  const cacheKeys = new Set<string>();
  let pending: Array<{ key: string; urls: string[] }> = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const emit = (event: string, ...args: unknown[]): void => {
    for (const handler of [...(listeners.get(event) ?? [])]) handler(...args);
  };

  const loader = {
    on: vi.fn((event: string, handler: LoaderHandler) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
    }),
    once: vi.fn((event: string, handler: LoaderHandler) => {
      const wrapped: LoaderHandler = (...args: unknown[]) => {
        listeners.get(event)?.delete(wrapped);
        handler(...args);
      };
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(wrapped);
    }),
    off: vi.fn((event: string, handler: LoaderHandler) => {
      listeners.get(event)?.delete(handler);
    }),
    audio: vi.fn((key: string, urls: string[]) => {
      const call = { key, urls };
      audioCalls.push(call);
      pending.push(call);
    }),
    start: vi.fn(() => {
      if (flushTimer !== null) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        const batch = pending;
        pending = [];
        for (const file of batch) {
          if (failKeys.has(file.key)) {
            emit('loaderror', { key: file.key, url: file.urls[0] });
          } else {
            cacheKeys.add(file.key);
          }
        }
        emit('complete');
      }, 0);
    }),
  };

  const manager = {
    play: vi.fn((key: string) => {
      playedKeys.push(key);
    }),
    get: vi.fn(() => null),
    add: vi.fn(() => ({ play: vi.fn(), addMarker: vi.fn() })),
  };

  const scene = {
    sound: manager,
    load: loader,
    cache: { audio: { exists: (key: string) => cacheKeys.has(key) } },
    sys: { isActive: () => true },
  };
  return { scene, audioCalls, playedKeys, cacheKeys };
}

describe('AudioManager.playSfx 战斗音效链路（issue #1）', () => {
  beforeEach(() => {
    // 单例内部缓存按测试隔离，避免 loaded/failed 跨用例串扰。
    const internal = audio as unknown as { loaded: Set<string>; failed: Set<string>; spriteMarkers: Map<string, unknown> };
    internal.loaded.clear();
    internal.failed.clear();
    internal.spriteMarkers.clear();
    audio.setTrackEnabled('sfx', true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('combatSfx 走独立 wav：按 manifest 相对路径懒加载，成功后播放并缓存（不重复请求）', async () => {
    const env = makeAudioScene();
    audio.attach(env.scene as never);

    audio.playSfx('sig-jingubang-fa');
    await flushRuntime();
    expect(env.audioCalls).toEqual([{ key: 'combat-sfx-sig-jingubang-fa', urls: ['audio/combat/sig-jingubang-fa.wav'] }]);
    expect(env.playedKeys).toEqual(['combat-sfx-sig-jingubang-fa']);

    audio.playSfx('sig-jingubang-fa');
    await flushRuntime();
    expect(env.audioCalls, '已加载的 combatSfx 不应重复请求').toHaveLength(1);
    expect(env.playedKeys).toHaveLength(2);
  });

  it('缺失/加载失败的 combatSfx 静默降级：不播放、不抛错、只警告一次且不重复加载', async () => {
    const env = makeAudioScene({ failKeys: ['combat-sfx-combat2-heal'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    audio.attach(env.scene as never);

    expect(() => audio.playSfx('combat2-heal')).not.toThrow();
    await flushRuntime();
    expect(env.playedKeys).toEqual([]);
    expect(env.audioCalls.filter((call) => call.key === 'combat-sfx-combat2-heal')).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);

    expect(() => audio.playSfx('combat2-heal')).not.toThrow();
    await flushRuntime();
    expect(env.audioCalls.filter((call) => call.key === 'combat-sfx-combat2-heal')).toHaveLength(1);
    expect(env.playedKeys).toEqual([]);
  });

  it('解析顺序：既有 Boss 独立 sfx → combatSfx → 精灵帧；未注册 ID 只警告不抛错', async () => {
    const env = makeAudioScene();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    audio.attach(env.scene as never);

    audio.playSfx('boss-liuer-enter');
    audio.playSfx('combat2-whoosh');
    audio.playSfx('ui-click');
    await flushRuntime();
    expect(env.audioCalls.map((call) => call.key)).toEqual(['sfx-boss-liuer-enter', 'combat-sfx-combat2-whoosh', 'sfx-sprite-audio']);
    expect(env.audioCalls[0]!.urls[0]).toContain('audio/sfx/');
    expect(env.audioCalls[0]!.urls).toHaveLength(2);
    expect(env.audioCalls[1]!.urls).toEqual(['audio/combat/combat2-whoosh.wav']);
    expect(env.audioCalls[2]!.urls).toEqual(['audio/sprite/sfx_sprite.ogg', 'audio/sprite/sfx_sprite.mp3']);
    expect(env.playedKeys).toEqual(['sfx-boss-liuer-enter', 'combat-sfx-combat2-whoosh']);
    expect(() => audio.playSfx('does-not-exist')).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });

  it('关闭 SFX 轨道不加载不播放；playVoice / playWeaponSfx / 设置持久化接口保持可用', async () => {
    const env = makeAudioScene();
    audio.attach(env.scene as never);

    audio.setTrackEnabled('sfx', false);
    audio.playSfx('combat2-dodge');
    await flushRuntime();
    expect(env.audioCalls).toEqual([]);
    expect(env.playedKeys).toEqual([]);

    audio.setTrackEnabled('sfx', true);
    expect(audio.getSettings().sfxEnabled).toBe(true);
    expect(() => audio.playVoice('any')).not.toThrow();
    expect(() => audio.playWeaponSfx('sun-wukong', false)).not.toThrow();
    await flushRuntime();
    expect(env.audioCalls.map((call) => call.key)).toEqual(['sfx-sprite-audio']);
  });
});
