import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ASSET_MAP_CONFIG } from '../../src/config/gameConfig';
import {
  characterPortraitUrls,
  createAssetLookup,
  resolveAssetUrl,
  splitCharacterNames,
} from '../../src/services/assetMap';

const root = process.cwd();
const lookup = createAssetLookup();

describe('素材映射与兜底', () => {
  it('asset_map 中声明的全部素材路径在 assets/ 下实际存在（落盘对账）', () => {
    const missing: string[] = [];
    const check = (rel: string, where: string): void => {
      const full = path.join(root, 'assets', rel);
      if (!fs.existsSync(full)) missing.push(`${where}: ${rel}`);
    };
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.characters)) check(rel, `characters.${key}`);
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.formSprites ?? {})) check(rel, `formSprites.${key}`);
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.scenes)) check(rel, `scenes.${key}`);
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.icons)) check(rel, `icons.${key}`);
    for (const [key, rel] of Object.entries(ASSET_MAP_CONFIG.banners)) check(rel, `banners.${key}`);
    if (ASSET_MAP_CONFIG.menuBackground) check(ASSET_MAP_CONFIG.menuBackground, 'menuBackground');
    expect(missing).toEqual([]);
    // V2.0：豆包 2026-12-31 先后三批补齐全部角色（第二批 +36、收尾 +十八公 → 131 张立绘）
    expect(Object.keys(ASSET_MAP_CONFIG.characters).length).toBeGreaterThanOrEqual(131);
    expect(Object.keys(ASSET_MAP_CONFIG.icons).length).toBeGreaterThanOrEqual(40);
  });

  it('V2.4.4：7 个变化形态参战立绘与选择卡图标全部接入且落盘（640×640 / 256×256 RGBA，四角透明）', () => {
    const formIds = Object.keys(ASSET_MAP_CONFIG.formSprites ?? {});
    expect(formIds).toEqual(['wukong-sparrow', 'wukong-fish', 'wukong-temple', 'wukong-bug', 'wukong-fake-ox', 'bajie-boar', 'bajie-rock']);
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const formId of formIds) {
      const spriteRel = lookup.formSpritePath(formId);
      const iconRel = lookup.iconPath(`form:${formId}`);
      expect(spriteRel, `缺形态立绘映射 ${formId}`).toBeTruthy();
      expect(iconRel, `缺形态选择卡图标映射 ${formId}`).toBeTruthy();
      for (const [rel, width, height] of [[spriteRel!, 640, 640], [iconRel!, 256, 256]] as const) {
        const full = path.join(root, 'assets', rel);
        expect(fs.existsSync(full), `${formId} 素材缺失：${rel}`).toBe(true);
        const buf = fs.readFileSync(full);
        expect(buf.subarray(0, 8).equals(pngSignature), `${formId} 非 PNG：${rel}`).toBe(true);
        expect(buf.readUInt32BE(16), `${rel} 宽`).toBe(width);
        expect(buf.readUInt32BE(20), `${rel} 高`).toBe(height);
        expect(buf[24], `${rel} bitDepth`).toBe(8);
        expect(buf[25], `${rel} colorType`).toBe(6);
      }
    }
    // icons 映射新增 7 条 form:*，不改变既有角色立绘映射
    const formIcons = Object.keys(ASSET_MAP_CONFIG.icons).filter((key) => key.startsWith('form:'));
    expect(formIcons).toHaveLength(7);
  });

  it('V2.0：81 张关卡专属横屏背景全部接入且落盘（level:1..81）', () => {
    const scenes = ASSET_MAP_CONFIG.scenes as Record<string, string>;
    for (let nan = 1; nan <= 81; nan += 1) {
      const rel = scenes[`level:${nan}`];
      expect(rel, `缺少 level:${nan}`).toBeTruthy();
      expect(fs.existsSync(path.join(root, 'assets', rel!)), `level:${nan} 文件缺失`).toBe(true);
    }
  });

  it('V2.3.0 后续 + issue #4：257 张打斗特效图接入 asset_map.fx 并落盘为 512×512 8-bit RGBA PNG', () => {
    const fxMap = ASSET_MAP_CONFIG.fx ?? {};
    expect(Object.keys(fxMap)).toHaveLength(257);
    expect(lookup.fxKeys()).toHaveLength(257);
    expect(lookup.fxPath('fx-hit-spark')).toBe('fx/fx-hit-spark.png');
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const assetsDir = path.join(root, 'assets', 'fx');
    const files = fs.readdirSync(assetsDir).filter((name) => name.endsWith('.png')).sort();
    expect(files).toEqual(Object.keys(fxMap).map((key) => `${key}.png`).sort());
    for (const [key, rel] of Object.entries(fxMap)) {
      expect(rel, `fx.${key} 映射格式`).toBe(`fx/${key}.png`);
      const full = path.join(root, 'assets', rel);
      expect(fs.existsSync(full), `fx.${key} 文件缺失：${rel}`).toBe(true);
      const header = fs.readFileSync(full).subarray(0, 29);
      expect(header.subarray(0, 8), `fx.${key} 不是 PNG`).toEqual(pngSignature);
      expect(header.readUInt32BE(16), `fx.${key} 宽度`).toBe(512);
      expect(header.readUInt32BE(20), `fx.${key} 高度`).toBe(512);
      expect(header[24], `fx.${key} bitDepth`).toBe(8);
      expect(header[25], `fx.${key} colorType`).toBe(6);
    }
  });

  it('V2.0：战斗敌方 / 简报人物 / 队伍角色全部有立绘（零缺口）', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const enemies = JSON.parse(fs.readFileSync(path.join(root, 'config/enemies.json'), 'utf8')) as { levels: Record<string, { foe: string; foes?: string[] }> };
    const lc = JSON.parse(fs.readFileSync(path.join(root, 'config/level_characters.json'), 'utf8')) as { levels: Record<string, { cast: string[]; foe: string | null }> };
    const party = JSON.parse(fs.readFileSync(path.join(root, 'config/party.json'), 'utf8')) as { characters: { name: string; portraitKey: string }[] };
    const missing: string[] = [];
    for (const [nan, entry] of Object.entries(enemies.levels)) {
      const lineup = entry.foes && entry.foes.length > 0 ? entry.foes : [entry.foe];
      for (const name of lineup) if (!lookup.characterPath(name)) missing.push(`敌方${nan}:${name}`);
    }
    for (const [nan, entry] of Object.entries(lc.levels)) {
      for (const name of entry.cast) if (!lookup.characterPath(name)) missing.push(`简报${nan}:${name}`);
      if (entry.foe && !lookup.characterPath(entry.foe)) missing.push(`简报${nan}:${entry.foe}`);
    }
    for (const member of party.characters) if (!lookup.characterPath(member.name)) missing.push(`队伍:${member.name}`);
    expect(missing).toEqual([]);
  });

  it('别名解析：如来→如来佛祖、观音→观音菩萨、多目标别名展开并截取', () => {
    expect(lookup.resolveCharacterAlias('如来')).toBe('如来佛祖');
    expect(lookup.characterPath('观音')).toContain('观音菩萨');
    expect(lookup.characterPath('金角银角')).toBeTruthy();
    expect(lookup.characterPaths('金角银角', 2)).toHaveLength(2);
    expect(lookup.characterPaths('蜘蛛精', 2)).toHaveLength(2);
    expect(lookup.characterPaths('蜘蛛精', 99).length).toBeLessThanOrEqual(7);
    // V2.0：红孩儿、九头虫等新立绘已补齐
    expect(lookup.characterPath('红孩儿')).toBeTruthy();
    expect(lookup.characterPath('九头虫')).toBeTruthy();
    expect(lookup.characterPath('黄眉怪')).toBeTruthy();
    expect(lookup.characterPath('赛太岁')).toBeTruthy();
    expect(lookup.characterPath('心魔')).toBeTruthy();
    expect(lookup.characterPath('老虎')).toBeTruthy();
    // 第二批补齐（12-31 晚）：神仙/国王/配角 36 个
    for (const name of [
      '李天王', '哪吒', '二郎神', '弥勒佛', '寿星', '昴日星官', '太阴星君', '嫦娥', '玉帝',
      '比丘国王', '车迟国王', '朱紫国王', '高太公', '虎先锋', '木叉', '陈光蕊', '陈澄', '陈关保',
      '一秤金', '万圣龙王', '紫阳真人', '众神', '四木禽星', '井木犴', '小钻风', '谛听', '细犬',
      '金圣宫', '玉面公主', '寇梁', '凌空子', '拂云叟', '杏仙', '太乙救苦天尊', '摩昂太子', '十八公',
    ]) {
      expect(lookup.characterPath(name), `缺少 ${name} 立绘`).toBeTruthy();
    }
    expect(lookup.characterPath('玄奘')).toContain('唐僧'); // 新增别名
    expect(lookup.characterPath('凤仙郡侯')).toBeTruthy();
    expect(lookup.characterPath('南山大王')).toBeTruthy();
    expect(lookup.characterPaths('阿傩伽叶', 2)).toHaveLength(2);
  });

  it('characterPortraitUrls：按 characters 字段取前 1–2 个实际存在的立绘 URL', () => {
    const urls = characterPortraitUrls('金蝉子/如来佛祖/乌巢禅师');
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('金蝉子');
    expect(urls[1]).toContain('如来佛祖');
    // 全部角色已补齐；不存在的名字回退为空
    const none = characterPortraitUrls('无名氏/无此角色');
    expect(none).toEqual([]);
    const now = characterPortraitUrls('红孩儿/九头虫');
    expect(now).toHaveLength(2);
    expect(characterPortraitUrls('李天王/哪吒')).toHaveLength(2);
  });

  it('resolveAssetUrl 返回可请求的相对 URL，不包含 .. 或绝对根路径', () => {
    const url = resolveAssetUrl('chars/孙悟空_像素_404x640.png');
    expect(url).toContain('chars/孙悟空');
    expect(url).not.toContain('..');
    expect(url).not.toContain('://');
    expect(url.endsWith('chars/孙悟空_像素_404x640.png')).toBe(true);
  });

  it('splitCharacterNames 支持顿号/逗号/空白分隔并去空', () => {
    expect(splitCharacterNames('唐僧、孙悟空, 猪八戒')).toEqual(['唐僧', '孙悟空', '猪八戒']);
    expect(splitCharacterNames('')).toEqual([]);
    expect(splitCharacterNames('白骨精/白龙马')).toEqual(['白骨精', '白龙马']);
  });

  it('别名指向的键都有对应素材文件（别名引用完整性）', () => {
    for (const [aliasKey, targets] of Object.entries(ASSET_MAP_CONFIG.characterAliases)) {
      const list = Array.isArray(targets) ? targets : [targets];
      expect(list.length).toBeGreaterThan(0);
      for (const target of list) {
        expect(ASSET_MAP_CONFIG.characters[target] ?? null, `别名 ${aliasKey} → ${target} 缺失素材`).not.toBeNull();
      }
    }
  });

  it('V2.0：其他人物（getLevelExtraCast）取题库行文中已补齐立绘、且不在出场表 cast 的角色，最多 5 人', async () => {
    const { getLevelExtraCast } = await import('../../src/services/levelCast');
    const bank = JSON.parse(fs.readFileSync(path.join(root, 'data/questions_curated.json'), 'utf8')) as {
      levels: { id: number; characters: string }[];
    };
    const byNan = new Map(bank.levels.map((lv) => [lv.id, lv.characters]));
    // 第 40 难：出场表为 青牛精/孙悟空；其他人物 = 李天王/哪吒/众神
    expect(getLevelExtraCast(40, byNan.get(40)!)).toEqual(['李天王', '哪吒', '众神']);
    // 第 52 难：五树精（十八公/孤直公/凌空子/拂云叟/杏仙）全部入列
    expect(getLevelExtraCast(52, byNan.get(52)!)).toEqual(['十八公', '孤直公', '凌空子', '拂云叟', '杏仙']);
    // 第 76 难：太阴星君/嫦娥
    expect(getLevelExtraCast(76, byNan.get(76)!)).toEqual(['太阴星君', '嫦娥']);
    // 第 57 难：赛太岁与金毛犼同人异名 → 去重；金圣宫/紫阳真人/观音菩萨入列
    expect(getLevelExtraCast(57, byNan.get(57)!)).toEqual(['金圣宫', '紫阳真人', '观音菩萨']);
    // 所有其他人物均有立绘且不超过 5 人
    for (const lv of bank.levels) {
      const extras = getLevelExtraCast(lv.id, lv.characters);
      expect(extras.length, `第${lv.id}难其他人物超过 5 人`).toBeLessThanOrEqual(5);
      for (const name of extras) expect(lookup.characterPath(name), `第${lv.id}难其他人物「${name}」缺立绘`).toBeTruthy();
    }
  });
});
