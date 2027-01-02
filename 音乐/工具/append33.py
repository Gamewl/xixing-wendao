# -*- coding: utf-8 -*-
"""33 批：写交付说明 CSV，并把 19 条登记进授权登记表、音频索引（状态：待听感验收）。"""
import csv
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
LIST = os.path.join(ROOT, "清单")

M = json.load(open(os.path.join(HERE, "manifest33.json"), encoding="utf-8"))
QC = {}
with open(os.path.join(LIST, "33批自检报告.csv"), encoding="utf-8-sig", newline="") as f:
    for r in csv.DictReader(f):
        QC[r["id"]] = r

GROUP_USE = {
    "revert": "P0 形态解除通用音效",
    "atk": "P1 形态普攻音效",
    "skill": "P1 形态招式音效",
}
ORIGIN = ("豆包AI音频生成（text_to_audio_plus），2027-01-03 原创生成；无外部采样、未模仿 86 版及既有影视/游戏/动画音效；"
          "文件级自检合格，待人工听感验收")

# 1) 交付说明.csv
deliv = os.path.join(LIST, "33批交付说明.csv")
with open(deliv, "w", encoding="utf-8-sig", newline="") as f:
    w = csv.writer(f)
    w.writerow(["file", "id", "name", "priority", "duration_s", "sample_rate_hz", "bit_depth",
                "channels", "peak_dbfs", "loudness_or_rms", "origin_note"])
    for it in M["items"]:
        q = QC[it["id"]]
        w.writerow([it["file"] + ".wav", it["id"], it["name"], it["priority"],
                    q["duration_s"], 44100, 16, 2, q["peak_dbfs"], q["rms_dbfs"], ORIGIN])
print("交付说明已写：", deliv)


def read_rows(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    return rows[0], rows[1:]


def append_csv(path, headers, rows, key_col, existing_ids):
    h, old = read_rows(path)
    add = [r for r in rows if r[key_col] not in existing_ids]
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(h)
        w.writerows(old)
        w.writerows(add)
    print(os.path.basename(path), "追加", len(add), "条（原有", len(old), "条）")


# 2) 授权登记表.csv
reg_rows = []
existing_reg = set()
_, old_reg = read_rows(os.path.join(LIST, "授权登记表.csv"))
for r in old_reg:
    if len(r) >= 2:
        existing_reg.add(r[1])
for it in M["items"]:
    q = QC[it["id"]]
    reg_rows.append([
        it["name"], it["id"], GROUP_USE[it["group"]], "豆包AI音频生成", "原创（AI生成）",
        "原创（AI生成）·待听感验收",
        "AI 生成原创音效，非采样非改编，未模仿 86 版及既有影视/游戏/动画；33 批变化形态补缺，待人工试听确认",
        "待听感验收（33批）", "", ""])
append_csv(os.path.join(LIST, "授权登记表.csv"), None, reg_rows, 1, existing_reg)

# 3) 音频索引.csv
idx_rows = []
existing_idx = set()
_, old_idx = read_rows(os.path.join(LIST, "音频索引.csv"))
for r in old_idx:
    if len(r) >= 2:
        existing_idx.add(r[1])
for it in M["items"]:
    q = QC[it["id"]]
    ms = int(round(float(q["duration_s"]) * 1000))
    idx_rows.append([
        "SFX", it["id"], it["name"], GROUP_USE[it["group"]], ms, "", "",
        "sfx/" + it["file"] + ".wav", "", "待听感验收（33批）"])
append_csv(os.path.join(LIST, "音频索引.csv"), None, idx_rows, 1, existing_idx)
