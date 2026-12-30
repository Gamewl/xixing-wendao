# -*- coding: utf-8 -*-
"""从 _raw 原始件重出全部 VO（修复 24bit 写入导致的 -48dB 电平故障）

口径：
  48kHz/24bit 单声道 WAV 母带 + 44.1kHz/16bit 单声道 AAC 128k M4A
  电平：峰值不超过 -3.0 dBFS，同时 RMS 对齐 -20 dBFS（取两者中更保守的增益）
        —— 保证 93 句之间听感一致，又不削峰

用法：python rebuild_vo.py [--dry]
"""
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audio_build as ab  # noqa: E402

M = ab.load_manifest()
ROOT = ab.ROOT
TGT_PEAK = -3.0
TGT_RMS = -20.0
dry = "--dry" in sys.argv

done, skipped = 0, []
rows = []
for it in M["vo"]:
    name = it["file"]
    src = os.path.join(ROOT, "_raw", it["id"] + ".bin")
    if not os.path.exists(src):
        skipped.append(name)
        continue
    y = ab.decode(src, ab.SR_VO)
    y = ab.trim(y, -45.0, head=0.02, tail=0.08, sr=ab.SR_VO)
    y = ab.cap_to(y, int(it["max"] * ab.SR_VO), sr=ab.SR_VO, fade_out_ms=15.0)
    y = ab.fade(y, fin_ms=3.0, fout_ms=15.0, sr=ab.SR_VO)
    y = y.mean(axis=1, keepdims=True)  # 单声道干声
    peak = float(np.abs(y).max())
    rms = float(np.sqrt(np.mean(y.astype(np.float64) ** 2)))
    pk_db = 20 * np.log10(max(peak, 1e-9))
    rms_db = 20 * np.log10(max(rms, 1e-9))
    g_peak = TGT_PEAK - pk_db
    g_rms = TGT_RMS - rms_db
    gain = min(g_peak, g_rms)
    y = y * (10 ** (gain / 20.0))
    y = np.clip(y, -1.0, 1.0)
    ms = ab.dur_ms(y, ab.SR_VO)
    rows.append((it["id"], name, ms, pk_db + gain, rms_db + gain, gain))
    if dry:
        continue
    wav = os.path.join(ROOT, "voice", "母带", name + ".wav")
    ab.write_wav(y, wav, ab.SR_VO, 24, channels=1)
    ab.ff(["-y", "-i", wav, "-ac", "1", "-ar", "44100", "-c:a", "aac", "-b:a", "128k",
           os.path.join(ROOT, "voice", name + ".m4a")])
    done += 1

if dry:
    for r in rows[:6]:
        print("%-4s %-26s %5dms peak %.1f rms %.1f gain %+.1f" % r)
    print("预演：%d 条可重出，缺原件 %d 条" % (len(rows), len(skipped)))
else:
    peaks = [r[3] for r in rows]
    rmss = [r[4] for r in rows]
    print("VO 重出完成 %d 条；峰值 %.1f~%.1f dBFS，RMS %.1f~%.1f dBFS" % (
        done, min(peaks), max(peaks), min(rmss), max(rmss)))
    if skipped:
        print("缺原件：", skipped)
