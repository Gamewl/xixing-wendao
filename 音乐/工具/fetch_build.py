# -*- coding: utf-8 -*-
"""下载生成结果并按清单落盘。

用法：python fetch_build.py sfx S01=https://... S02=https://...
"""
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audio_build as ab  # noqa: E402

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")


def fetch(url, path):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=180) as r, open(path, "wb") as f:
        f.write(r.read())


def main():
    kind = sys.argv[1]
    fn = {"bgm": ab.build_bgm, "sfx": ab.build_sfx, "vo": ab.build_vo}[kind]
    raw = os.path.join(ab.ROOT, "_raw")
    os.makedirs(raw, exist_ok=True)
    for pair in sys.argv[2:]:
        key, url = pair.split("=", 1)
        src = os.path.join(raw, key + ".bin")
        try:
            fetch(url, src)
        except Exception as e:
            print(json.dumps({"id": key, "error": "下载失败: %s" % e}, ensure_ascii=False))
            continue
        try:
            info = fn(key, src)
            print(json.dumps(info, ensure_ascii=False))
        except Exception as e:
            print(json.dumps({"id": key, "error": "处理失败: %s" % e}, ensure_ascii=False))


if __name__ == "__main__":
    main()
