import { describe, expect, it } from 'vitest';
import animsConfig from '../../../config/anims.json';
import combatPresentationConfig from '../../../config/combat_presentation.json';
import enemyPresentationConfig from '../../../config/enemy_presentation.json';
import audioManifestConfig from '../../../config/audio_manifest.json';
import assetMapConfig from '../../../config/asset_map.json';
import enemiesConfig from '../../../config/enemies.json';
import skillsRpgConfig from '../../../config/skills_rpg.json';
import combatFormsConfig from '../../../config/combat_forms.json';
import treasuresConfig from '../../../config/treasures.json';
import divineArtsConfig from '../../../config/divine_arts.json';
import equipmentConfig from '../../../config/equipment.json';
import {
  derivePresentationExpectations,
  validateAnimConfig,
  validateCombatPresentation,
  validateEnemyPresentation,
  type AnimConfig,
  type CombatPresentationConfig,
  type EnemyPresentationConfig,
} from '../../../src/domain/rpg/animator';
import { ENEMY_ARCHETYPES, FX_SHAPES, REACTION_KINDS, SCENE_THEMES } from '../../../src/domain/rpg/presentationTypes';

const ANIMS = animsConfig as unknown as AnimConfig;
const PRES = combatPresentationConfig as unknown as CombatPresentationConfig;
const ENEMY_PRES = enemyPresentationConfig as unknown as EnemyPresentationConfig;

function fail(message: string): never {
  throw new Error(message);
}

function knownSfxIds(): Set<string> {
  const manifest = audioManifestConfig as unknown as {
    sprite: { frames: Record<string, unknown> };
    sfx: Record<string, unknown>;
    combatSfx?: Record<string, unknown>;
    formSfx?: Record<string, unknown>;
  };
  return new Set([
    ...Object.keys(manifest.sprite.frames),
    ...Object.keys(manifest.sfx),
    ...Object.keys(manifest.combatSfx ?? {}),
    ...Object.keys(manifest.formSfx ?? {}),
  ]);
}

describe('打斗表现配置（issue #1）：完整性与覆盖', () => {
  it('Boot 校验：anims / combat_presentation / enemy_presentation 全部通过', () => {
    const known = knownSfxIds();
    expect(() => validateAnimConfig(ANIMS, fail, known)).not.toThrow();
    expect(() => validateCombatPresentation(PRES, ANIMS, known, fail)).not.toThrow();
    expect(() => validateEnemyPresentation(ENEMY_PRES, enemiesConfig, ANIMS, fail)).not.toThrow();
  });

  it('覆盖数量：5 人 / 11 种族 / 8 主题 / 81 难 / 12 Boss / 61 条四体系（宝物 18）/ 7 形态 / 80 敌方技能 / 29 种反应', () => {
    expect(Object.keys(ANIMS.actors.party)).toEqual(
      expect.arrayContaining(['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing']),
    );
    expect(Object.keys(ANIMS.actors.enemyArchetypes).sort()).toEqual([...ENEMY_ARCHETYPES].sort());
    expect(Object.keys(ANIMS.themes).sort()).toEqual([...SCENE_THEMES].sort());
    expect(Object.keys(ANIMS.reactions).sort()).toEqual([...REACTION_KINDS].sort());
    expect(Object.keys(ANIMS.fx).length).toBeGreaterThanOrEqual(40);
    expect(Object.keys(ANIMS.motions).length).toBeGreaterThanOrEqual(120);

    expect(Object.keys(ENEMY_PRES.levels).sort((a, b) => Number(a) - Number(b))).toEqual(
      Array.from({ length: 81 }, (_, i) => String(i + 1)),
    );
    expect(PRES.entries).toBeDefined();
    const active = Object.values(PRES.entries).filter((e) => e.active);
    const passive = Object.values(PRES.entries).filter((e) => !e.active);
    expect(active).toHaveLength(43);
    expect(passive).toHaveLength(18);
    expect(Object.keys(PRES.entries)).toHaveLength(61);
    expect(Object.keys(PRES.enemySkills)).toHaveLength(80);
    expect(Object.keys(PRES.bosses)).toHaveLength(12);

    // 四体系源配置 61 条逐条覆盖（技能 20 + 宝物 18 + 神通 9 + 装备 14）
    const ids = [
      ...skillsRpgConfig.skills.map((s) => s.id),
      ...treasuresConfig.treasures.map((t) => t.id),
      ...divineArtsConfig.divineArts.map((d) => d.id),
      ...equipmentConfig.equipment.map((e) => e.id),
    ];
    expect(ids).toHaveLength(61);
    for (const id of ids) expect(PRES.entries[id], `缺少四体系条目映射：${id}`).toBeTruthy();
    // 宝物 18 条全覆盖：17 件可掉落 + 旧版照妖镜（legacy 保留），V2.4 新增 9 件逐条有映射
    expect(treasuresConfig.treasures).toHaveLength(18);
    expect(PRES.entries['zhaoyao-jing'], '旧版照妖镜表现条目应保留').toBeTruthy();
    for (const id of [
      'qixing-jian', 'heiying-qiang', 'huojian-qiang', 'jiuban-chitong-chui', 'panlong-guaizhang',
      'huntie-gun', 'yinyang-erqi-ping', 'daoyao-chu', 'suixin-tieguan-bing',
    ]) {
      expect(PRES.entries[id], `缺少 V2.4 宝物映射：${id}`).toBeTruthy();
      expect(PRES.entries[id]!.group).toBe('treasure');
    }
    // 每个 active 条目都有独立签名音与专属 burst 特效
    const sigs = new Set<string>();
    const fxs = new Set<string>();
    const fx2s = new Set<string>();
    for (const entry of active) {
      expect(entry.windup, `${entry.name} 缺 windup`).toBeTruthy();
      expect(entry.recover, `${entry.name} 缺 recover`).toBeTruthy();
      expect(entry.burst, `${entry.name} 缺 burst`).toBeTruthy();
      expect(entry.burst!.sfx.startsWith('sig-')).toBe(true);
      expect(sigs.has(entry.burst!.sfx), `签名音重复：${entry.burst!.sfx}`).toBe(false);
      expect(fxs.has(entry.burst!.fx), `专属特效重复：${entry.burst!.fx}`).toBe(false);
      expect(entry.burst!.fx2, `${entry.name} 缺专属符印 fx2`).toBeTruthy();
      expect(fx2s.has(entry.burst!.fx2!), `专属符印重复：${entry.burst!.fx2}`).toBe(false);
      sigs.add(entry.burst!.sfx);
      fxs.add(entry.burst!.fx);
      fx2s.add(entry.burst!.fx2!);
    }
    expect(sigs.size).toBe(43);
    expect(fxs.size).toBe(43);
    expect(fx2s.size).toBe(43);
    // 18 条 passive 都有触发演出（不混入通用占位）
    for (const entry of passive) {
      expect(entry.trigger, `${entry.name} 缺 passive trigger`).toBeTruthy();
      expect(entry.trigger!.sfx).toBeTruthy();
    }
    // 敌方技能与 Boss
    const enemySkillNames = new Set<string>();
    for (const level of Object.values((enemiesConfig as { levels: Record<string, { kind: string; foe: string; skills: { name: string }[] }> }).levels)) {
      for (const skill of level.skills ?? []) enemySkillNames.add(skill.name);
    }
    expect([...enemySkillNames].sort()).toEqual(Object.keys(PRES.enemySkills).sort());
    for (const level of Object.values((enemiesConfig as { levels: Record<string, { kind: string; foe: string }> }).levels)) {
      if (level.kind === 'boss') expect(PRES.bosses[level.foe], `缺少 Boss 入场：${level.foe}`).toBeTruthy();
    }
  });

  it('特效接线：257 个 asset-backed 非 sigil 设置 asset=自身 ID，9 个程序化宝物 burst.fx 不设 asset，144 个 sigil 保持程序化，asset_map.fx 保持 257 全量映射', () => {
    const allPresets = { ...ANIMS.fx, ...PRES.fx };
    const nonSigil = Object.entries(allPresets).filter(([, preset]) => preset.shape !== 'sigil');
    const sigils = Object.entries(allPresets).filter(([, preset]) => preset.shape === 'sigil');
    const assetBacked = nonSigil.filter(([, preset]) => preset.asset !== undefined);
    const proceduralBursts = nonSigil.filter(([, preset]) => preset.asset === undefined);
    expect(nonSigil).toHaveLength(266);
    expect(sigils).toHaveLength(144);
    expect(assetBacked).toHaveLength(257);
    // V2.4 新增 9 件宝物的专属 burst.fx 为程序化像素特效（复用 #1 程序化回退，不出外部图）：
    // 不设 asset、不写入 asset_map.fx，且 9 个 shape 两两不同以保持视觉可辨识。
    const newTreasureBurstFx = [
      'fx-treasure-qixing-jian', 'fx-treasure-heiying-qiang', 'fx-treasure-huojian-qiang',
      'fx-treasure-jiuban-chitong-chui', 'fx-treasure-panlong-guaizhang', 'fx-treasure-huntie-gun',
      'fx-treasure-yinyang-erqi-ping', 'fx-treasure-daoyao-chu', 'fx-treasure-suixin-tieguan-bing',
    ];
    expect(proceduralBursts.map(([id]) => id).sort()).toEqual([...newTreasureBurstFx].sort());
    expect(new Set(proceduralBursts.map(([, preset]) => preset.shape)).size, '9 个程序化专属 FX 应各用不同 shape').toBe(9);
    for (const [id, preset] of proceduralBursts) {
      expect(FX_SHAPES, `${id}.shape`).toContain(preset.shape);
      expect(preset.note, `${id}.note 应说明主题与程序化来源`).toBeTruthy();
      expect(preset.asset, `${id} 为程序化专属 FX，不应设置 asset`).toBeUndefined();
    }
    for (const id of newTreasureBurstFx) {
      const sigilId = id.replace('fx-treasure-', 'fx-sigil-');
      expect(allPresets[sigilId]?.shape, `${sigilId} 应为程序化 sigil`).toBe('sigil');
      expect(allPresets[sigilId]?.glyph, `${sigilId}.glyph`).toBeTruthy();
    }
    for (const [id, preset] of assetBacked) expect(preset.asset, `${id}.asset`).toBe(id);
    for (const [id, preset] of sigils) expect(preset.asset, `${id} 为 sigil，不应设置 asset`).toBeUndefined();
    const assetFx = (assetMapConfig as { fx?: Record<string, string> }).fx ?? {};
    expect(Object.keys(assetFx)).toHaveLength(257);
    expect(Object.keys(assetFx).sort()).toEqual(assetBacked.map(([id]) => id).sort());
    for (const [id] of assetBacked) expect(assetFx[id], `asset_map.fx.${id}`).toBe(`fx/${id}.png`);
    for (const [id] of proceduralBursts) expect(assetFx[id], `程序化专属 FX 不应进入 asset_map.fx：${id}`).toBeUndefined();
  });

  it('变化形态专用音效接线：7 个形态普攻/11 个形态招式/1 个收形音全部来自已注册 formSfx，且不覆盖入场签名', () => {
    const forms = PRES.forms ?? {};
    expect(Object.keys(forms)).toHaveLength(7);
    const manifest = audioManifestConfig as unknown as {
      formSfx?: Record<string, { name: string; role: string; wav: string }>;
      combatSfx: Record<string, { name: string; role: string; wav: string }>;
    };
    const formIds = Object.keys(manifest.formSfx ?? {});
    expect(formIds).toHaveLength(19);
    const skillForms = (combatFormsConfig as { forms: { id: string; formSkills: { name: string }[] }[] }).forms;
    const used = new Set<string>();
    for (const [entryId, entry] of Object.entries(forms)) {
      const formId = entryId.replace(/^form-/, '');
      expect(entry.formBasicSfx, `${entryId}.formBasicSfx`).toBe(`atk-form-${formId}`);
      expect(entry.formRevertSfx, `${entryId}.formRevertSfx`).toBe('form-revert');
      expect(entry.burst?.sfx, `${entryId}.burst.sfx 应保留入形签名`).toBe(`sig-form-${formId}`);
      const configForm = skillForms.find((form) => form.id === formId);
      expect(configForm, `缺少 combat_forms 形态：${formId}`).toBeTruthy();
      expect(entry.formSkillSfx?.length, `${entryId}.formSkillSfx 数量`).toBe(configForm!.formSkills.length);
      expect(entry.formSkillSfx).toEqual(configForm!.formSkills.map((_, index) => `sig-formskill-${formId}-${index}`));
      for (const id of [entry.formBasicSfx!, ...(entry.formSkillSfx ?? []), entry.formRevertSfx!]) {
        expect(formIds, `${entryId} 引用了未登记音效 ${id}`).toContain(id);
        expect(manifest.combatSfx[id], `${id} 不应混入 190 条 combatSfx`).toBeUndefined();
        used.add(id);
      }
    }
    expect([...used].sort()).toEqual([...formIds].sort());
    const revertFormIds = Object.values(forms).map((entry) => entry.formRevertSfx);
    expect(revertFormIds.filter((id) => id === 'form-revert')).toHaveLength(7);
    for (const formId of Object.keys(forms).map((id) => id.replace(/^form-/, ''))) {
      expect(manifest.combatSfx[`sig-form-${formId}`], `既有入形签名 ${formId}`).toBeTruthy();
    }
  });

  it('阴影引用全部有效：motion/fx/sfx/camera 无悬空，且所有形状均在 FX_SHAPES 内', () => {
    const known = knownSfxIds();
    const fxIds = new Set([...Object.keys(ANIMS.fx), ...Object.keys(PRES.fx)]);
    const motionIds = new Set(Object.keys(ANIMS.motions));
    const cameraIds = new Set(Object.keys(ANIMS.camera.presets));
    const checkProfile = (profile: { motion?: string; fx?: string; fx2?: string; sfx?: string; windupSfx?: string; camera?: string } | undefined): void => {
      if (!profile) return;
      if (profile.motion) expect(motionIds.has(profile.motion), `未定义 motion：${profile.motion}`).toBe(true);
      for (const key of [profile.fx, profile.fx2]) if (key) expect(fxIds.has(key), `未定义 fx：${key}`).toBe(true);
      for (const key of [profile.sfx, profile.windupSfx]) if (key) expect(known.has(key), `未注册 sfx：${key}`).toBe(true);
      if (profile.camera) expect(cameraIds.has(profile.camera), `未定义 camera：${profile.camera}`).toBe(true);
    };
    for (const actor of Object.values(ANIMS.actors.party)) {
      for (const tier of ['1', '2', '3', '4'] as const) checkProfile(actor.attacks[tier]);
      for (const action of ['defend', 'cast', 'hurt', 'guard', 'dodge', 'victory', 'down', 'revive'] as const) checkProfile(actor[action]);
    }
    for (const arch of Object.values(ANIMS.actors.enemyArchetypes)) {
      arch.attacks.forEach((atk) => checkProfile(atk));
      for (const action of ['cast', 'hurt', 'guard', 'dodge', 'death'] as const) checkProfile(arch[action]);
    }
    const reactionMotionAliases = new Set(['hurt', 'guard', 'dodge', 'down', 'death', 'revive', 'cast', 'victory', 'attack', 'defend']);
    for (const reaction of Object.values(ANIMS.reactions)) {
      const { motion: reactionMotion, ...rest } = reaction as { motion?: string } & Record<string, unknown>;
      if (reactionMotion) {
        expect(
          reactionMotionAliases.has(reactionMotion) || motionIds.has(reactionMotion),
          `reaction.motion 既非别名也非显式动作：${reactionMotion}`,
        ).toBe(true);
      }
      checkProfile(rest as never);
      for (const key of [(reaction as { sfx?: string }).sfx, (reaction as { sfx2?: string }).sfx2]) {
        if (key) expect(known.has(key), `未注册 sfx：${key}`).toBe(true);
      }
    }
    for (const preset of [...Object.values(ANIMS.fx), ...Object.values(PRES.fx)]) {
      expect(FX_SHAPES).toContain(preset.shape);
    }
    for (const entry of [...Object.values(PRES.entries), ...Object.values(PRES.enemySkills)]) {
      if (entry.active) {
        checkProfile({ ...entry.windup, sfx: entry.windup?.sfx, motion: entry.windup?.motion });
        checkProfile({ ...entry.burst, sfx: entry.burst?.sfx, fx: entry.burst?.fx, fx2: entry.burst?.fx2, camera: entry.burst?.camera });
        checkProfile({ ...entry.recover, sfx: entry.recover?.sfx, motion: entry.recover?.motion });
      } else {
        checkProfile({ fx: entry.trigger?.fx, fx2: entry.trigger?.fx2, sfx: entry.trigger?.sfx });
      }
    }
    for (const boss of Object.values(PRES.bosses)) {
      checkProfile({ motion: boss.motion, fx: boss.fx, fx2: boss.fx2, sfx: boss.sfx, camera: boss.camera });
      if (boss.roarSfx) expect(known.has(boss.roarSfx), `未注册 Boss 咆哮音：${boss.roarSfx}`).toBe(true);
    }
  });

  it('81 难映射：每关都有合法种族/场景主题/攻击变体/缩放/note，Boss 按体型归类', () => {
    const levels = (enemiesConfig as { levels: Record<string, { kind: string; foe: string }> }).levels;
    for (let nan = 1; nan <= 81; nan += 1) {
      const entry = ENEMY_PRES.levels[String(nan)]!;
      expect(entry, `第 ${nan} 难缺失`).toBeTruthy();
      expect(ENEMY_ARCHETYPES).toContain(entry.archetype);
      expect(SCENE_THEMES).toContain(entry.theme);
      expect((entry.note ?? '').length).toBeGreaterThan(0);
      expect(entry.scale ?? 1).toBeGreaterThanOrEqual(0.7);
      expect(entry.scale ?? 1).toBeLessThanOrEqual(1.4);
      const arch = ANIMS.actors.enemyArchetypes[entry.archetype]!;
      expect(entry.attackVariant ?? 0).toBeLessThan(arch.attacks.length);
      expect(levels[String(nan)]).toBeTruthy();
    }
    const bossLevels = Object.entries(levels).filter(([, level]) => level.kind === 'boss');
    expect(bossLevels).toHaveLength(12);
    for (const [nan, level] of bossLevels) {
      const entry = ENEMY_PRES.levels[nan]!;
      expect(PRES.bosses[level.foe], `Boss ${level.foe} 缺入场`).toBeTruthy();
      expect(PRES.bosses[level.foe]!.archetype).toBe(entry.archetype);
      expect(entry.theme).not.toBe('');
    }
    // 主题使用覆盖多种场景（不是全部同一主题）
    const themes = new Set(Object.values(ENEMY_PRES.levels).map((l) => l.theme));
    expect(themes.size).toBeGreaterThanOrEqual(6);
  });

  it('动作配置自检：我方 5 人独立动作、连对 1–4 档、受击/格挡/闪避/胜利/倒地/复活不缺', () => {
    for (const actor of Object.values(ANIMS.actors.party)) {
      for (const action of ['defend', 'cast', 'hurt', 'guard', 'dodge', 'victory', 'down', 'revive'] as const) {
        expect(actor[action].motion, `${actor.name}.${action} 缺 motion`).toBeTruthy();
        expect(actor[action].fx, `${actor.name}.${action} 缺 fx`).toBeTruthy();
        expect(actor[action].sfx, `${actor.name}.${action} 缺 sfx`).toBeTruthy();
      }
      for (const tier of ['1', '2', '3', '4'] as const) {
        expect(actor.attacks[tier].motion).toBeTruthy();
        expect(actor.attacks[tier].fx).toBeTruthy();
        expect(actor.attacks[tier].sfx).toBeTruthy();
      }
      expect(actor.weapon.length).toBeGreaterThan(0);
      expect(actor.weaponSfx.length).toBeGreaterThan(0);
    }
    for (const arch of Object.values(ANIMS.actors.enemyArchetypes)) {
      expect(arch.attacks.length).toBeGreaterThanOrEqual(1);
      for (const action of ['cast', 'hurt', 'guard', 'dodge', 'death'] as const) {
        expect(arch[action].motion).toBeTruthy();
        expect(arch[action].fx).toBeTruthy();
        expect(arch[action].sfx).toBeTruthy();
      }
    }
  });

  it('校验器能拦截缺映射 / 重复签名 / 未知音效 / 缺关卡', () => {
    const known = knownSfxIds();
    // 缺少反应
    const noReaction = structuredClone(ANIMS) as unknown as Record<string, any>;
    delete noReaction.reactions.hit;
    expect(() => validateAnimConfig(noReaction, fail)).toThrow(/缺少反应/);
    // 签名音重复
    const dupPres = structuredClone(PRES) as unknown as Record<string, any>;
    const ids = Object.keys(dupPres.entries).filter((id) => dupPres.entries[id].active);
    dupPres.entries[ids[1]!].burst.sfx = dupPres.entries[ids[0]!].burst.sfx;
    expect(() => validateCombatPresentation(dupPres, ANIMS, known, fail)).toThrow(/签名音/);
    // 未知音效
    const badSfx = structuredClone(PRES) as unknown as Record<string, any>;
    badSfx.entries[ids[0]!].windup.sfx = 'not-a-real-sfx';
    expect(() => validateCombatPresentation(badSfx, ANIMS, known, fail)).toThrow(/未注册/);
    // 非法素材 key
    const badAsset = structuredClone(ANIMS) as unknown as Record<string, any>;
    badAsset.fx['fx-hit-spark'].asset = 123;
    expect(() => validateAnimConfig(badAsset, fail)).toThrow(/asset 必须为非空字符串/);
    // 缺关卡
    const badEnemy = structuredClone(ENEMY_PRES) as unknown as Record<string, any>;
    delete badEnemy.levels['81'];
    expect(() => validateEnemyPresentation(badEnemy, enemiesConfig, ANIMS, fail)).toThrow(/缺少第 81 难/);
    // 缺技能映射
    const badPres = structuredClone(PRES) as unknown as Record<string, any>;
    delete badPres.enemySkills['三昧真火'];
    expect(() => validateCombatPresentation(badPres, ANIMS, known, fail)).toThrow(/enemySkills\.三昧真火/);
    // 期望推导
    const exp = derivePresentationExpectations();
    expect(Object.keys(exp.activeEntries)).toHaveLength(43);
    expect(Object.keys(exp.passiveEntries)).toHaveLength(18);
    expect(exp.enemySkills).toHaveLength(80);
    expect(exp.bosses).toHaveLength(12);
  });
});
