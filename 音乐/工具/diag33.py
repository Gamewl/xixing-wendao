# -*- coding: utf-8 -*-
import os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audio_build as ab

RAW = os.path.join(ab.ROOT, "_raw33")
for sid in ["S63","S64","S67","S68","S70","S71","S74"]:
    p = os.path.join(RAW, sid + ".bin")
    if not os.path.exists(p):
        print(sid, "缺失"); continue
    y = ab.ff(["-i", p, "-vn", "-f", "f32le", "-ac", "2", "-ar", str(ab.SR), "-"])
    y = np.frombuffer(y, dtype="<f4").reshape(-1, 2).copy()
    dur = len(y) / ab.SR
    peak = float(np.abs(y).max())
    rms = float(np.sqrt(np.mean(y**2)))
    env = np.abs(y).max(axis=1)
    print("%s dur %.2fs peak %.1f rms %.1f crest %.1f  env p50 %.1f p90 %.1f p99 %.1f" % (
        sid, dur,
        20*np.log10(peak+1e-9), 20*np.log10(rms+1e-9),
        20*np.log10(peak+1e-9)-20*np.log10(rms+1e-9),
        20*np.log10(np.percentile(env,50)+1e-9),
        20*np.log10(np.percentile(env,90)+1e-9),
        20*np.log10(np.percentile(env,99)+1e-9)))
