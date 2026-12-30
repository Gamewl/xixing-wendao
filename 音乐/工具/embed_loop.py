# -*- coding: utf-8 -*-
"""把 loopStart/loopEnd（毫秒）写进 BGM 的 OGG/MP3 容器元数据（Vorbis comment / ID3）。

用法：python embed_loop.py
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audio_build as ab  # noqa: E402

M = ab.load_manifest()
ROOT = ab.ROOT
loops = {}
for it in M["bgm"]:
    wav = os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")
    if not os.path.exists(wav):
        continue
    ms = ab.dur_ms(ab.decode(wav))
    loops[it["id"]] = {"loopStart": 0, "loopEnd": ms}
    for ext, codec in (("ogg", ["-c:a", "libvorbis", "-q:a", "5"]),
                       ("mp3", ["-c:a", "libmp3lame", "-b:a", "192k"])):
        out = os.path.join(ROOT, "bgm", "%s.%s" % (it["file"], ext))
        ab.ff(["-y", "-i", wav] + codec +
              ["-metadata", "LOOPSTART=0", "-metadata", "LOOPEND=%d" % ms,
               "-metadata", "title=%s" % it["name"],
               "-metadata", "comment=seamless loop; generated originals",
               out])
    print("%s loop 0-%d ms 已写入容器元数据" % (it["file"], ms))

with open(os.path.join(ROOT, "清单", "bgm_loop_metadata.json"), "w", encoding="utf-8") as f:
    json.dump({"unit": "ms", "items": [dict(id=k, **v) for k, v in loops.items()]},
              f, ensure_ascii=False, indent=1)
