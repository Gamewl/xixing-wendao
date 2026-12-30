# -*- coding: utf-8 -*-
"""把 VO 母带与游戏用 M4A 统一为单声道干声（48kHz/24bit 与 44.1kHz/16bit AAC）。

干声按单声道交付：不留双声道副本、避免相位与体积冗余。
用法：python fix_vo_mono.py
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audio_build as ab  # noqa: E402

M = ab.load_manifest()
ROOT = ab.ROOT
n = 0
for it in M["vo"]:
    wav = os.path.join(ROOT, "voice", "母带", it["file"] + ".wav")
    if not os.path.exists(wav):
        continue
    tmp = wav + ".tmp.wav"
    ab.ff(["-y", "-i", wav, "-ac", "1", "-c:a", "pcm_s24le", "-ar", "48000", tmp])
    os.replace(tmp, wav)
    m4a = os.path.join(ROOT, "voice", it["file"] + ".m4a")
    ab.ff(["-y", "-i", wav, "-ac", "1", "-ar", "44100", "-c:a", "aac", "-b:a", "128k", m4a])
    n += 1
print("VO 单声道化完成：%d 条" % n)
