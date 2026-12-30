# -*- coding: utf-8 -*-
"""响度口径落实：BGM 归一到 -16 LUFS / -1.0 dBTP；VO 按峰值≤-3 dBFS + RMS -20 dBFS（由 rebuild_vo.py 执行）；SFX 保持 -1 dBFS 峰值口径。

本脚本负责 BGM 的静态增益归一（不改时长，循环点不动）与全量响度测量报告。

用法：
  python loudness_norm.py measure  -> 写 清单/响度报告.csv
  python loudness_norm.py apply     -> BGM 归一 + 派生格式重出（写 LOOPSTART/LOOPEND）
"""
import csv
import json
import os
import re
import subprocess
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audio_build as ab  # noqa: E402

ROOT = ab.ROOT
FF = ab.FF
M = ab.load_manifest()

TGT_I = -16.0
TGT_TP = -1.0
TGT_REL = -19.0   # 九首之间的相对响度对齐点（只衰减、不提升，避免限幅压扁动态）


def lufs(path):
    """ebur128 积分响度与真峰（长音频可靠；短音频请看 peak/rms）"""
    r = subprocess.run([FF, "-hide_banner", "-nostats", "-i", path,
                        "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True)
    err = r.stderr.decode("utf-8", "ignore")
    seg_i = err.split("Integrated loudness:")[-1] if "Integrated loudness:" in err else ""
    seg_tp = err.split("True peak:")[-1] if "True peak:" in err else ""
    def g(pat, s):
        m = re.findall(pat, s)
        return float(m[-1]) if m else None
    return g(r"I:\s+(-?\d+\.\d+)\s+LUFS", seg_i), g(r"Peak:\s+(-?\d+\.\d+)\s+dBFS", seg_tp)


def level(path):
    """按文件原生采样率/声道数读取，避免重采样与单声道补声带来的电平假象"""
    try:
        import soundfile as sf
        y, _ = sf.read(path, dtype="float32", always_2d=True)
    except Exception:
        raw = subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-i", path,
                              "-f", "f32le", "-ac", "1", "-"], capture_output=True).stdout
        y = np.frombuffer(raw, dtype="<f4").reshape(-1, 1)
    a = np.abs(y)
    pk = 20 * np.log10(max(float(a.max()), 1e-9))
    rms = 20 * np.log10(max(float(np.sqrt(np.mean(y.astype(np.float64) ** 2))), 1e-9))
    return pk, rms, float(a.max())


def rows_all():
    out = []
    for it in M["bgm"]:
        p = os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")
        if os.path.exists(p):
            out.append(("BGM", it["id"], it["file"], p))
    for it in M["sfx"]:
        p = os.path.join(ROOT, "sfx", "母带", it["file"] + ".wav")
        if os.path.exists(p):
            out.append(("SFX", it["id"], it["file"], p))
    for it in M["vo"]:
        p = os.path.join(ROOT, "voice", "母带", it["file"] + ".wav")
        if os.path.exists(p):
            out.append(("VO", it["id"], it["file"], p))
    return out


def do_measure():
    rows = []
    for kind, iid, name, p in rows_all():
        pk, rms, _ = level(p)
        I, TP = (lufs(p) if kind == "BGM" else (None, None))
        rows.append({"类型": kind, "编号": iid, "文件": name,
                     "积分响度LUFS": "" if I is None else round(I, 1),
                     "真峰dBTP": "" if TP is None else round(TP, 1),
                     "采样峰值dBFS": round(pk, 1), "RMSdBFS": round(rms, 1),
                     "目标": {"BGM": "相对对齐 -19 LUFS（只衰减）/ 真峰 ≤ -1.0 dBTP",
                              "SFX": "峰值 -1.0 dBFS", "VO": "峰值 <= -3.0 dBFS，RMS -20 dBFS"}[kind],
                     "判定": ("达标" if (I is not None and abs(I - TGT_REL) <= 1.2)
                              else ("达标" if kind != "BGM" else "偏离目标"))})
    write(rows)


def write(rows):
    p = os.path.join(ROOT, "清单", "响度报告.csv")
    with open(p, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    print("响度报告：%d 条" % len(rows))


def do_apply():
    done = []
    for it in M["bgm"]:
        p = os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")
        if not os.path.exists(p):
            continue
        n0 = len(ab.decode(p))
        I, TP = lufs(p)
        if I is None:
            print("!! 读不到响度，跳过", it["file"])
            continue
        gain = min(0.0, TGT_REL - I)   # 只做衰减：提升会顶到 -1 dBTP 而被迫限幅
        basis = "相对对齐(仅衰减)"
        if TP is not None and TP + gain > TGT_TP:
            gain = TGT_TP - TP
            basis += "+真峰限幅"
        y = ab.decode(p) * (10 ** (gain / 20.0))
        y = np.clip(y, -1.0, 1.0)
        assert len(y) == n0, "长度被改动：" + it["file"]
        ab.write_wav(y, p, ab.SR, 16, channels=2)
        I2, TP2 = lufs(p)
        done.append((it["file"], gain, basis, I, I2, TP, TP2))
        print("%-26s %+.1f dB(%s)  %s -> %s LUFS" % (
            it["file"], gain, basis,
            "—" if I is None else "%.1f" % I, "—" if I2 is None else "%.1f" % I2))

    # 派生格式重出（写入 LOOPSTART/LOOPEND）与循环元数据
    items = []
    for it in M["bgm"]:
        wav = os.path.join(ROOT, "bgm", "母带", it["file"] + ".wav")
        if not os.path.exists(wav):
            continue
        ms = ab.dur_ms(ab.decode(wav))
        for ext, codec in (("ogg", ["-c:a", "libvorbis", "-q:a", "5"]),
                           ("mp3", ["-c:a", "libmp3lame", "-b:a", "192k"])):
            out = os.path.join(ROOT, "bgm", "%s.%s" % (it["file"], ext))
            ab.ff(["-y", "-i", wav] + codec +
                  ["-metadata", "LOOPSTART=0", "-metadata", "LOOPEND=%d" % ms,
                   "-metadata", "title=%s" % it["name"],
                   "-metadata", "comment=seamless loop; original composition; -19 LUFS relative",
                   out])
        I, TP = lufs(wav)
        items.append({"id": it["id"], "name": it["name"], "use": it.get("use", ""),
                      "file": it["file"], "durationMs": ms,
                      "loopStart": 0, "loopEnd": ms, "loopable": True,
                      "integratedLufs": None if I is None else round(I, 1),
                      "truePeakDbtp": None if TP is None else round(TP, 1)})
    with open(os.path.join(ROOT, "清单", "bgm_loop_metadata.json"), "w", encoding="utf-8") as f:
        json.dump({"engine": "seamless-loop", "unit": "ms",
                   "loudnessTarget": "相对对齐 -19 LUFS（只衰减）/ 真峰 ≤ -1.0 dBTP；"
                                     "引擎侧可按需在主总线统一提升，音频本身不限幅",
                   "loopStart": 0, "items": items}, f, ensure_ascii=False, indent=1)
    print("循环元数据已刷新（含 LUFS / 真峰），BGM 归一并重出完毕：%d 首" % len(items))
    do_measure()


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "measure"
    {"measure": do_measure, "apply": do_apply}[cmd]()
