# -*- coding: utf-8 -*-
"""交付前自检：时长/峰值/削波/直流偏移/首尾静音/循环点接缝。

用法：python qc_check.py  -> 写 清单/验收自检报告.csv 并在终端打印不合格项
"""
import csv
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audio_build as ab  # noqa: E402

M = ab.load_manifest()
ROOT = ab.ROOT
rows = []
problems = []


def check(kind, item, wav_path, strict_dur=True):
    sr = ab.SR_VO if kind == "vo" else ab.SR
    y = ab.decode(wav_path, sr)
    peak = float(np.abs(y).max())
    peak_db = 20 * np.log10(max(peak, 1e-9))
    clipped = int(np.sum(np.abs(y) > 0.999))
    dc = float(np.abs(y.mean(axis=0)).max())
    dur = len(y) / sr
    # 首尾静音
    env = np.abs(y).max(axis=1)
    thr = 10 ** (-50 / 20.0)
    nz = np.where(env > thr)[0]
    lead = (nz[0] / sr) if len(nz) else dur
    tail = ((len(y) - nz[-1]) / sr) if len(nz) else dur
    seam = None
    if kind == "bgm":
        a = y[-int(0.02 * sr):].mean(axis=0)
        b = y[:int(0.02 * sr)].mean(axis=0)
        seam = float(np.abs(a - b).max())
    ok = True
    notes = []
    if strict_dur and dur < item["min"] - 0.005:
        ok = False
        notes.append("短于下限")
    if not strict_dur and dur < item["min"] - 0.005:
        notes.append("短于0.5s（喊声自然长度，按语音口径放行）")
    if dur > item["max"] + 0.005:
        ok = False
        notes.append("超上限")
    if peak_db > -0.2:
        ok = False
        notes.append("峰值过高")
    if peak_db < -20.0:
        ok = False
        notes.append("电平过低(%.1f dBFS)" % peak_db)
    if clipped > 0:
        ok = False
        notes.append("削波%d点" % clipped)
    if dc > 0.02:
        notes.append("直流偏移偏大")
    if lead > 0.06:
        notes.append("首静音%.0fms" % (lead * 1000))
    if tail > 0.35:
        notes.append("尾静音%.0fms" % (tail * 1000))
    if seam is not None and seam > 0.08:
        notes.append("循环接缝跳变%.3f" % seam)
    rows.append({
        "类型": kind, "编号": item["id"], "文件": item["file"],
        "时长s": round(dur, 3), "规格区间s": "%.2f-%.2f" % (item["min"], item["max"]),
        "峰值dBFS": round(peak_db, 2), "削波点": clipped,
        "直流偏移": round(dc, 5), "首静音ms": round(lead * 1000, 1),
        "尾静音ms": round(tail * 1000, 1),
        "循环接缝": "" if seam is None else round(seam, 4),
        "结论": "合格" if ok else "不合格",
        "备注": "；".join(notes),
    })
    if not ok:
        problems.append("%s %s %s" % (kind, item["file"], "；".join(notes)))


for it in M["bgm"]:
    p = os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")
    if os.path.exists(p):
        check("bgm", it, p)
for it in M["sfx"]:
    p = os.path.join(ROOT, "sfx", "母带", it["file"] + ".wav")
    if os.path.exists(p):
        check("sfx", it, p)
for it in M["vo"]:
    p = os.path.join(ROOT, "voice", "母带", it["file"] + ".wav")
    if os.path.exists(p):
        check("vo", it, p, strict_dur=False)

out = os.path.join(ROOT, "清单", "验收自检报告.csv")
with open(out, "w", encoding="utf-8-sig", newline="") as f:
    w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
    w.writeheader()
    w.writerows(rows)

print("自检 %d 条，不合格 %d 条" % (len(rows), len(problems)))
for p in problems:
    print("  !", p)
print(json.dumps({"files": len(rows), "failed": len(problems)}, ensure_ascii=False))
