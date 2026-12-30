#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""《西行问道》音频处理流水线

用法：
  python audio_build.py build bgm B01 --src 原始文件
  python audio_build.py build sfx S01 --src 原始文件
  python audio_build.py build vo V001 --src 原始文件
  python audio_build.py sprite
  python audio_build.py meta

处理链：解码 -> 修边(去首尾静音) -> 归一(峰值) -> 循环点/淡入淡出 -> 多格式导出
由 imageio-ffmpeg 提供 ffmpeg 可执行文件，numpy 做 DSP。
"""
import argparse
import csv
import json
import os
import subprocess
import sys

import numpy as np
import imageio_ffmpeg

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MANIFEST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "manifest.json")
FF = imageio_ffmpeg.get_ffmpeg_exe()
SR = 44100
SR_VO = 48000


def ff(args, stdin_bytes=None):
    r = subprocess.run([FF, "-hide_banner", "-loglevel", "error"] + args,
                       input=stdin_bytes, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(str(args) + "\n" + r.stderr.decode("utf-8", "ignore")[-1500:])
    return r.stdout


def decode(path, sr=SR):
    """读取音频为 float32 二维数组。

    优先用 soundfile 直读（保留原声道数，电平真实）；不可读或需重采样时才走 ffmpeg。
    注意：不要对单声道文件用 ffmpeg 的 -ac 2 —— 单声道补成双声道会整体低 3 dB，
    曾导致自检报告把 VO 峰值读低 3 dB。
    """
    try:
        import soundfile as sf
        info = sf.info(path)
        if int(info.samplerate) == int(sr) and info.format in ("WAV", "FLAC", "OGG", "AIFF"):
            y, _ = sf.read(path, dtype="float32", always_2d=True)
            return y.astype(np.float32, copy=False)
    except Exception:
        pass
    raw = ff(["-i", path, "-vn", "-f", "f32le", "-ac", "2", "-ar", str(sr), "-"])
    return np.frombuffer(raw, dtype="<f4").reshape(-1, 2).copy()


def write_wav(a, out, sr=SR, bits=16, channels=2):
    """用 soundfile 直接写 16/24bit WAV。

    注意：不要再用「f32/int 原始数据 -> ffmpeg 管道」的写法给 24bit 编码赋值，
    ffmpeg 对 raw s32le 按 2^31 满量程解释，乘 2^23 会让整轨低 48 dB（曾导致 VO 全部 -54 dBFS 的故障）。
    """
    import soundfile as sf
    a = np.clip(a, -1.0, 1.0)
    if a.ndim == 1:
        a = a[:, None]
    if channels == 1 and a.shape[1] > 1:
        a = a.mean(axis=1, keepdims=True)
    if channels == 2 and a.shape[1] == 1:
        a = np.repeat(a, 2, axis=1)
    subtype = "PCM_16" if bits == 16 else "PCM_24"
    sf.write(out, a, sr, subtype=subtype)


def trim(y, thresh_db=-50.0, head=0.01, tail=0.05, sr=SR):
    env = np.abs(y).max(axis=1)
    idx = np.where(env > 10 ** (thresh_db / 20.0))[0]
    if len(idx) == 0:
        return y
    s = max(0, idx[0] - int(head * sr))
    e = min(len(y), idx[-1] + int(tail * sr))
    return y[s:e]


def normalize(y, peak_db=-1.0):
    p = float(np.abs(y).max())
    if p < 1e-9:
        return y
    return y * (10 ** (peak_db / 20.0) / p)


def fade(y, fin_ms=5.0, fout_ms=8.0, sr=SR):
    n_in = min(int(fin_ms / 1000.0 * sr), len(y))
    n_out = min(int(fout_ms / 1000.0 * sr), len(y))
    if n_in > 0:
        y[:n_in] *= np.linspace(0.0, 1.0, n_in)[:, None]
    if n_out > 0:
        y[-n_out:] *= np.linspace(1.0, 0.0, n_out)[:, None]
    return y


def xfade_join(a, b, n, sr=SR):
    """等功率交叉淡化拼接：a 尾 n 样本 与 b 首 n 样本 混合"""
    n = min(n, len(a) - 1, len(b) - 1)
    if n <= 0:
        return np.concatenate([a, b])
    t = np.linspace(0.0, 1.0, n)[:, None]
    ca, cb = np.cos(t * np.pi / 2), np.sin(t * np.pi / 2)
    mid = a[-n:] * ca + b[:n] * cb
    return np.concatenate([a[:-n], mid, b[n:]])


def make_loop(y, xf_ms=250.0, sr=SR):
    """把尾部与头部做等功率交叉淡化，得到一个可无缝循环的单体"""
    n = int(xf_ms / 1000.0 * sr)
    if len(y) < 4 * n or n <= 0:
        return y
    t = np.linspace(0.0, 1.0, n)[:, None]
    ca, cb = np.cos(t * np.pi / 2), np.sin(t * np.pi / 2)
    head = y[:n] * ca + y[-n:] * cb
    return np.concatenate([head, y[n:-n]])


def extend_to(y, min_len, sr=SR):
    while len(y) < min_len:
        y = xfade_join(y, y, int(0.3 * sr), sr)
    return y


def cap_to(y, max_len, sr=SR, fade_out_ms=20.0):
    if len(y) <= max_len:
        return y
    y = y[:max_len].copy()
    n = min(int(fade_out_ms / 1000.0 * sr), len(y))
    y[-n:] *= np.linspace(1.0, 0.0, n)[:, None]
    return y


def dur_ms(y, sr=SR):
    return int(round(len(y) / sr * 1000))


def load_manifest():
    with open(MANIFEST, "r", encoding="utf-8") as f:
        return json.load(f)


def find_item(kind, key):
    m = load_manifest()
    for it in m.get(kind, []):
        if it.get("id") == key or it.get("file") == key:
            return it
    raise SystemExit("清单中找不到 %s:%s" % (kind, key))


def build_bgm(key, src):
    it = find_item("bgm", key)
    name = it["file"]
    y = decode(src)
    y = trim(y, -55.0, head=0.05, tail=0.25)
    y = make_loop(y, 250.0)
    y = extend_to(y, int(it["min"] * SR))
    y = cap_to(y, int(it["max"] * SR), fade_out_ms=20.0)
    y = normalize(y, -1.5)
    if len(y) < int(it["min"] * SR):
        print("!! 时长低于下限：%.2fs" % (len(y) / SR))
    wav_p = os.path.join(ROOT, "bgm", "母带", name + ".wav")
    write_wav(y, wav_p, SR, 16)
    ff(["-y", "-i", wav_p, "-c:a", "libvorbis", "-q:a", "5",
        os.path.join(ROOT, "bgm", name + ".ogg")])
    ff(["-y", "-i", wav_p, "-c:a", "libmp3lame", "-b:a", "192k",
        os.path.join(ROOT, "bgm", name + ".mp3")])
    ms = dur_ms(y)
    return {"id": it["id"], "name": it["name"], "file": name, "use": it.get("use", ""),
            "durationMs": ms, "loopStart": 0, "loopEnd": ms,
            "files": ["bgm/%s.ogg" % name, "bgm/%s.mp3" % name, "bgm/母带/%s.wav" % name],
            "peakDb": round(20 * np.log10(max(float(np.abs(y).max()), 1e-9)), 2)}


def build_sfx(key, src):
    it = find_item("sfx", key)
    name = it["file"]
    y = decode(src)
    y = trim(y, -45.0, head=0.004, tail=0.03)
    y = cap_to(y, int(it["max"] * SR), fade_out_ms=10.0)
    y = fade(y, fin_ms=2.0, fout_ms=8.0)
    y = normalize(y, -1.0)
    wav_p = os.path.join(ROOT, "sfx", "母带", name + ".wav")
    write_wav(y, wav_p, SR, 16)
    ff(["-y", "-i", wav_p, "-c:a", "libvorbis", "-q:a", "4",
        os.path.join(ROOT, "sfx", name + ".ogg")])
    ff(["-y", "-i", wav_p, "-c:a", "libmp3lame", "-b:a", "128k",
        os.path.join(ROOT, "sfx", name + ".mp3")])
    ms = dur_ms(y)
    note = ""
    if ms < it["min"] * 1000:
        note = "短于目标下限 %.2fs" % it["min"]
    return {"id": it["id"], "group": it.get("group", ""), "name": it["name"], "file": name,
            "durationMs": ms, "peakDb": round(20 * np.log10(max(float(np.abs(y).max()), 1e-9)), 2),
            "note": note}


def build_vo(key, src):
    it = find_item("vo", key)
    name = it["file"]
    y = decode(src, SR_VO)
    y = trim(y, -45.0, head=0.02, tail=0.08, sr=SR_VO)
    y = cap_to(y, int(it["max"] * SR_VO), sr=SR_VO, fade_out_ms=15.0)
    y = fade(y, fin_ms=3.0, fout_ms=15.0, sr=SR_VO)
    y = normalize(y, -3.0)
    y = y.mean(axis=1, keepdims=True)  # 干声按单声道交付
    wav_p = os.path.join(ROOT, "voice", "母带", name + ".wav")
    write_wav(y, wav_p, SR_VO, 24, channels=1)
    ff(["-y", "-i", wav_p, "-ac", "1", "-ar", "44100", "-c:a", "aac", "-b:a", "128k",
        os.path.join(ROOT, "voice", name + ".m4a")])
    ms = dur_ms(y, SR_VO)
    return {"id": it["id"], "file": name, "char": it["char"], "action": it["action"],
            "text": it.get("text", ""), "durationMs": ms,
            "peakDb": round(20 * np.log10(max(float(np.abs(y).max()), 1e-9)), 2)}


def build_sprite():
    m = load_manifest()
    items = m["sfx"]
    gap = np.zeros((int(0.12 * SR), 2), dtype=np.float32)
    segs, rows, cursor = [], [], 0
    for it in items:
        p = os.path.join(ROOT, "sfx", "母带", it["file"] + ".wav")
        if not os.path.exists(p):
            print("跳过缺失：", p)
            continue
        y = decode(p)
        start = cursor
        segs.append(y)
        cursor += len(y)
        rows.append({"id": it["id"], "name": it["name"], "file": it["file"],
                     "start": int(round(start / SR * 1000)), "end": int(round(cursor / SR * 1000))})
        segs.append(gap)
        cursor += len(gap)
    if not segs:
        raise SystemExit("没有可打包的音效")
    sprite = np.concatenate(segs[:-1])
    wav_p = os.path.join(ROOT, "sprite", "sfx_sprite.wav")
    write_wav(sprite, wav_p, SR, 16)
    ff(["-y", "-i", wav_p, "-c:a", "libvorbis", "-q:a", "4",
        os.path.join(ROOT, "sprite", "sfx_sprite.ogg")])
    ff(["-y", "-i", wav_p, "-c:a", "libmp3lame", "-b:a", "128k",
        os.path.join(ROOT, "sprite", "sfx_sprite.mp3")])
    data = {"audio": "sprite/sfx_sprite.ogg", "audio_mp3": "sprite/sfx_sprite.mp3",
            "sampleRate": SR, "totalMs": int(round(len(sprite) / SR * 1000)),
            "frames": rows}
    with open(os.path.join(ROOT, "sprite", "sfx_sprite.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print("sprite 打包完成：%d 条，总时长 %.2fs" % (len(rows), len(sprite) / SR))


def build_meta():
    """汇总 loop 元数据、索引 CSV、授权登记表"""
    m = load_manifest()
    loops = []
    for it in m["bgm"]:
        p = os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")
        if not os.path.exists(p):
            continue
        y = decode(p)
        ms = dur_ms(y)
        loops.append({"id": it["id"], "name": it["name"], "use": it.get("use", ""),
                      "file": it["file"], "durationMs": ms,
                      "loopStart": 0, "loopEnd": ms,
                      "loopable": True})
    with open(os.path.join(ROOT, "清单", "bgm_loop_metadata.json"), "w", encoding="utf-8") as f:
        json.dump({"engine": "seamless-loop", "loopStart": 0, "items": loops},
                  f, ensure_ascii=False, indent=1)

    with open(os.path.join(ROOT, "清单", "授权登记表.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["名称", "编号", "用途/描述", "作曲或配音员", "来源", "授权状态", "备注"])
        for it in m["bgm"]:
            if os.path.exists(os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")):
                w.writerow([it["name"], it["id"], it.get("use", "") + " BGM", "豆包AI音乐生成",
                            "原创（AI生成）", "待复核",
                            it.get("note") or "AI生成原创曲，未引用任何既有影视/流行旋律；上线前需人工试听确认"])
        for it in m["sfx"]:
            if os.path.exists(os.path.join(ROOT, "sfx", "母带", it["file"] + ".wav")):
                w.writerow([it["name"], it["id"], it.get("group", "") + " 音效", "豆包AI音频生成",
                            "原创（AI生成）", "待复核", "AI生成，非采样非改编"])
        for it in m["vo"]:
            if os.path.exists(os.path.join(ROOT, "voice", "母带", it["file"] + ".wav")):
                w.writerow([it["file"], it["id"], "VO 占位样音", "豆包AI语音合成",
                            "AI合成占位", "不可上线", "仅供时长/声线参考，需真人配音员重录并登记"])
    with open(os.path.join(ROOT, "清单", "台词.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["编号", "文件", "角色", "动作", "台词文本", "出处（原著回目）", "是否原著原文",
                    "内容核定", "声线方向", "交付形态"])
        VOICE_DIR = {
            "孙悟空": "清亮机敏的少年男声", "猪八戒": "憨厚粗放的中年男声",
            "唐僧": "庄重温和的中年男声", "沙僧": "低沉稳重的中年男声",
            "白龙马": "温润清朗的青年男声", "白骨精": "阴柔诡谲的成年女声",
            "青牛精": "低沉厚重的中年男声", "六耳猕猴": "清亮狡黠的男声",
            "牛魔王": "浑厚霸道的成年男声", "青狮精": "厚重低沉的男声",
            "白象精": "低沉慢速的男声", "大鹏金翅雕": "锐利尖锐的男声",
            "黄风怪": "沙哑阴狠的男声", "蝎子精": "娇媚阴冷的女声",
            "百眼魔君": "阴森带笑的中年男声", "九灵元圣": "苍老威严的老者声",
            "玉兔精": "娇俏灵动的年轻女声",
        }
        for it in m["vo"]:
            if not os.path.exists(os.path.join(ROOT, "voice", "母带", it["file"] + ".wav")):
                continue
            w.writerow([it["id"], it["file"] + ".m4a", it["char"], it["action"], it.get("text", ""),
                        "无（战斗喊声，非原著原文）", "否", "待内容负责人核定",
                        VOICE_DIR.get(it["char"], ""), "AI 合成占位样音（不可上线）"])

    sprite = {}
    sp = os.path.join(ROOT, "sprite", "sfx_sprite.json")
    if os.path.exists(sp):
        with open(sp, "r", encoding="utf-8") as f:
            sprite = {r["id"]: r for r in json.load(f)["frames"]}

    rows = []
    for it in m["bgm"]:
        wav = os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")
        if not os.path.exists(wav):
            continue
        ms = dur_ms(decode(wav))
        rows.append(["BGM", it["id"], it["name"], it.get("use", ""), ms,
                     "bgm/%s.ogg" % it["file"], "bgm/%s.mp3" % it["file"],
                     "bgm/母带/%s.wav" % it["file"], "0-%d（见 bgm_loop_metadata.json）" % ms])
    for it in m["sfx"]:
        wav = os.path.join(ROOT, "sfx", "母带", it["file"] + ".wav")
        if not os.path.exists(wav):
            continue
        ms = dur_ms(decode(wav))
        sp_row = sprite.get(it["id"])
        rows.append(["SFX", it["id"], it["name"], it.get("group", ""), ms,
                     "sfx/%s.ogg" % it["file"], "sfx/%s.mp3" % it["file"],
                     "sfx/母带/%s.wav" % it["file"],
                     "" if not sp_row else "%d-%d" % (sp_row["start"], sp_row["end"])])
    for it in m["vo"]:
        wav = os.path.join(ROOT, "voice", "母带", it["file"] + ".wav")
        if not os.path.exists(wav):
            continue
        ms = dur_ms(decode(wav, SR_VO), SR_VO)
        rows.append(["VO", it["id"], it["char"] + "-" + it["action"], it.get("text", ""), ms,
                     "voice/%s.m4a" % it["file"], "", "voice/母带/%s.wav" % it["file"], ""])
    with open(os.path.join(ROOT, "清单", "音频索引.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["类型", "编号", "名称", "用途/文本", "时长ms", "主文件(OGG/M4A)", "兼容文件(MP3)",
                    "母带(WAV)", "精灵区间ms / 循环点ms"])
        w.writerows(rows)
    print("元数据与授权登记表已更新（索引 %d 条）" % len(rows))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["build", "sprite", "meta"])
    ap.add_argument("kind", nargs="?")
    ap.add_argument("key", nargs="?")
    ap.add_argument("--src", default=None)
    a = ap.parse_args()
    if a.cmd == "sprite":
        build_sprite()
        return
    if a.cmd == "meta":
        build_meta()
        return
    if not a.kind or not a.key or not a.src:
        raise SystemExit("build 需要 kind / key / --src")
    fn = {"bgm": build_bgm, "sfx": build_sfx, "vo": build_vo}[a.kind]
    info = fn(a.key, a.src)
    print(json.dumps(info, ensure_ascii=False))


if __name__ == "__main__":
    main()
