# -*- coding: utf-8 -*-
"""33 批变化形态音效：下载原件 -> 修边 -> 按组 RMS 归一 -> 44.1k/16bit 立体声 WAV -> 自检。

用法：
  python build_sfx33.py fetch S63=<url> ...   # 下载并处理
  python build_sfx33.py rebuild               # 从 _raw33 原始件重出
  python build_sfx33.py qc                    # 只复核磁盘成品
交付目录：音乐/sfx/<id>.wav；原始件留 _raw33/
"""
import csv
import json
import os
import subprocess
import sys
import urllib.request

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audio_build as ab  # noqa: E402

ROOT = ab.ROOT
FF = ab.FF
M33 = json.load(open(os.path.join(HERE, "manifest33.json"), encoding="utf-8"))
ITEMS = {it["id"]: it for it in M33["items"]}
RAW_DIR = os.path.join(ROOT, "_raw33")
OUT_DIR = os.path.join(ROOT, "sfx")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36"}

TP = -1.0
RMS_TGT = {"revert": -22.0, "atk": -22.0, "skill": -20.0}
RMS_RANGE = {"revert": (-24.0, -20.0), "atk": (-24.0, -20.0), "skill": (-22.0, -18.0)}
LEAD_LIM = {"revert": 15, "atk": 15, "skill": 20}
TAIL_LIM = {"revert": 50, "atk": 50, "skill": 80}


def fetch(url, path):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=180) as r, open(path, "wb") as f:
        f.write(r.read())


def decode_raw(src):
    """原始件一律走 ffmpeg（soundfile 会误读带 AIGC 元数据块的 WAV）。"""
    raw = ab.ff(["-i", src, "-vn", "-f", "f32le", "-ac", "2", "-ar", str(ab.SR), "-"])
    return np.frombuffer(raw, dtype="<f4").reshape(-1, 2).copy()


def rms_db(y):
    return 20 * np.log10(max(float(np.sqrt(np.mean(y.astype(np.float64) ** 2))), 1e-9))


def compress(y, thr_db=-16.0, ratio=3.0, attack_ms=3.0, release_ms=80.0):
    """轻量前馈压缩，降低波峰比；仅在 RMS 归一后会触顶时启用。"""
    env = np.abs(y).max(axis=1)
    ar = np.exp(-1 / (attack_ms / 1000 * ab.SR))
    rr = np.exp(-1 / (release_ms / 1000 * ab.SR))
    e = np.zeros_like(env)
    prev = 0.0
    for i in range(len(env)):
        c = ar if env[i] > prev else rr
        prev = c * prev + (1 - c) * env[i]
        e[i] = prev
    e_db = 20 * np.log10(np.maximum(e, 1e-9))
    g_db = np.where(e_db > thr_db, thr_db + (e_db - thr_db) / ratio - e_db, 0.0)
    return y * (10 ** (g_db / 20.0))[:, None]


def pad_silence(y, min_len):
    if len(y) < min_len:
        pad = np.zeros((min_len - len(y), y.shape[1]), dtype=y.dtype)
        y = np.concatenate([y, pad])
    return y


def process(it, src):
    y = decode_raw(src)
    y = ab.trim(y, -40.0, head=0.002, tail=0.02)
    y = ab.cap_to(y, int(it["max"] * ab.SR), fade_out_ms=10.0)
    y = pad_silence(y, int(it["min"] * ab.SR))
    y = y - y.mean(axis=0)
    pre_peak_db = 20 * np.log10(max(float(np.abs(y).max()), 1e-9))
    pre_rms = rms_db(y)
    pre_crest = pre_peak_db - pre_rms
    g_rms = RMS_TGT[it["group"]] - pre_rms
    # 只有按目标 RMS 抬升后会触顶时，才启用压缩降波峰比；否则不压，避免瞬态被压塌
    compressed = False
    if pre_peak_db + g_rms > TP:
        y = compress(y, thr_db=-16.0)
        compressed = True
    peak = float(np.abs(y).max())
    peak_db = 20 * np.log10(max(peak, 1e-9))
    rms = rms_db(y)
    g_rms = RMS_TGT[it["group"]] - rms
    basis = "RMS"
    if peak_db + g_rms > TP:
        gain = TP - peak_db
        basis += "+真峰限幅"
    else:
        gain = g_rms
    if compressed:
        basis += "+压缩"
    y = y * (10 ** (gain / 20.0))
    y = np.clip(y, -1.0, 1.0)
    y = ab.fade(y, fin_ms=5.0, fout_ms=8.0)
    out = os.path.join(OUT_DIR, it["file"] + ".wav")
    ab.write_wav(y, out, ab.SR, 16, channels=2)
    print("%s 原始 peak %.1f rms %.1f (crest %.1f) -> peak %.1f rms %.1f，%s %+.1f dB" % (
        it["id"], pre_peak_db, pre_rms, pre_crest, peak_db, rms, basis, gain))
    return out, basis, gain


def qc_one(it, wav_path):
    y = ab.decode(wav_path)
    sr = ab.SR
    n = len(y)
    dur = n / sr
    peak = float(np.abs(y).max())
    peak_db = 20 * np.log10(max(peak, 1e-9))
    clipped = int(np.sum(np.abs(y) > 0.999))
    dc = float(np.abs(y.mean(axis=0)).max())
    env = np.abs(y).max(axis=1)
    nz = np.where(env > 10 ** (-40 / 20.0))[0]
    lead = nz[0] / sr if len(nz) else dur
    tail = (n - nz[-1]) / sr if len(nz) else dur
    rms = rms_db(y)
    mono = y.sum(axis=1) / 2.0
    e_mono = np.sqrt(np.mean(mono ** 2))
    e_side = 0.5 * (np.sqrt(np.mean(y[:, 0] ** 2)) + np.sqrt(np.mean(y[:, 1] ** 2)))
    fold = e_mono / max(e_side, 1e-9)
    row = {"id": it["id"], "file": it["file"] + ".wav", "name": it["name"],
           "group": it["group"], "priority": it["priority"], "duration_s": round(dur, 2),
           "peak_dbfs": round(peak_db, 2), "rms_dbfs": round(rms, 2),
           "dc": round(dc, 5), "lead_ms": round(lead * 1000, 1),
           "tail_ms": round(tail * 1000, 1), "clip": clipped, "fold": round(float(fold), 3)}
    notes, ok = [], True
    if not (it["min"] - 0.005 <= dur <= it["max"] + 0.005):
        ok = False; notes.append("时长 %.2fs 超界" % dur)
    if peak_db > TP + 0.05:
        ok = False; notes.append("峰值 %.1f" % peak_db)
    if clipped > 0:
        ok = False; notes.append("削波 %d" % clipped)
    if dc > 0.005:
        ok = False; notes.append("直流 %.4f" % dc)
    if lead * 1000 > LEAD_LIM[it["group"]]:
        notes.append("起音 %.0fms" % (lead * 1000))
    if tail * 1000 > TAIL_LIM[it["group"]]:
        notes.append("尾静音 %.0fms" % (tail * 1000))
    lo, hi = RMS_RANGE[it["group"]]
    if not (lo <= rms <= hi):
        ok = False; notes.append("RMS %.1f" % rms)
    if fold < 0.6:
        ok = False; notes.append("单声道折叠 %.2f" % fold)
    row["结论"] = "合格" if ok else "不合格"
    row["备注"] = "；".join(notes)
    return row


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "qc"
    os.makedirs(RAW_DIR, exist_ok=True)
    os.makedirs(OUT_DIR, exist_ok=True)
    rows = []
    if cmd == "fetch":
        for pair in sys.argv[2:]:
            key, url = pair.split("=", 1)
            it = ITEMS[key]
            src = os.path.join(RAW_DIR, key + ".bin")
            try:
                fetch(url, src)
                process(it, src)
            except Exception as e:
                print("%s 处理失败：%s" % (key, e))
    elif cmd == "rebuild":
        for it in M33["items"]:
            src = os.path.join(RAW_DIR, it["id"] + ".bin")
            if os.path.exists(src):
                try:
                    process(it, src)
                except Exception as e:
                    print("%s 重出失败：%s" % (it["id"], e))
    for it in M33["items"]:
        p = os.path.join(OUT_DIR, it["file"] + ".wav")
        if os.path.exists(p):
            rows.append(qc_one(it, p))
    rep = os.path.join(ROOT, "清单", "33批自检报告.csv")
    with open(rep, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader(); w.writerows(rows)
    bad = [r["id"] for r in rows if r["结论"] != "合格"]
    print("自检 %d 条，不合格 %d：%s" % (len(rows), len(bad), bad))
    for r in rows:
        if r["结论"] != "合格":
            print("  !", r["id"], r["备注"])


if __name__ == "__main__":
    main()
