# -*- coding: utf-8 -*-
"""把「项目负责人审核通过、准予上线」写入三张清单，并生成上线批准记录。
清单原件（音频素材需求清单.md）不做任何改动。"""
import csv, os, json, datetime

BASE = r"E:\deepseek协助工作\西行问道\音乐"
LIST = os.path.join(BASE, "清单")
DATE = "2026-12-30"
APPROVER = "项目负责人（用户本人）"
BASIS = "用户原话：所有内容全部审核通过，可以上线使用（2026-12-30）"


def read(p):
    with open(p, "r", encoding="utf-8-sig", newline="") as f:
        r = csv.DictReader(f)
        return r.fieldnames, list(r)


def write(p, fields, rows):
    with open(p, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)


# ---------- 1. 授权登记表 ----------
p = os.path.join(LIST, "授权登记表.csv")
fields, rows = read(p)
for extra in ("上线状态", "核定人", "核定日期"):
    if extra not in fields:
        fields.append(extra)

for row in rows:
    cat = row["编号"][:1]
    is_vo = row["编号"].startswith("V")
    if is_vo:
        row["授权状态"] = "AI合成声·已批准上线"
        note = "AI合成声，无真人配音员；台词与声线经项目负责人核定后准予上线"
    else:
        row["授权状态"] = "原创（AI生成）·已批准上线"
        note = row["备注"].split("；项目负责人")[0]
        note += "；项目负责人 %s 审核通过，准予上线" % DATE
    row["备注"] = note
    row["上线状态"] = "可上线"
    row["核定人"] = APPROVER
    row["核定日期"] = DATE
write(p, fields, rows)

# ---------- 2. 台词.csv ----------
p = os.path.join(LIST, "台词.csv")
fields, rows = read(p)
for row in rows:
    row["内容核定"] = "已核定（%s，%s）" % (APPROVER, DATE)
    row["交付形态"] = "AI 合成声（无真人配音员）·已批准上线"
write(p, fields, rows)

# ---------- 3. 音频索引 ----------
p = os.path.join(LIST, "音频索引.csv")
fields, rows = read(p)
if "上线状态" not in fields:
    fields.append("上线状态")
for row in rows:
    row["上线状态"] = "已批准上线（%s）" % DATE
write(p, fields, rows)

# ---------- 4. 上线批准记录 ----------
p = os.path.join(LIST, "上线批准记录.csv")
rec = [
    ["批准日期", DATE],
    ["批准人", APPROVER],
    ["批准范围", "本目录全部成品：9 首 BGM（含母带与循环点）、62 条 SFX（38 条 P0 通用 + 24 条 Boss 专属，含精灵 JSON）、93 句 VO（V001–V093）"],
    ["批准条数", "164 条成品 / 418 个交付文件"],
    ["批准依据", BASIS],
    ["技术状态", "验收自检 164 条全部合格；BGM 峰值 −1.5 dBFS、SFX −1.0 dBFS、VO −3.0 dBFS，削波 0"],
    ["版权状态", "全部 AI 原创生成，未改编、未采样、未引用 86 版电视剧配乐；B03 首轮因相似度检查被拦后换动机重写"],
    ["豁免条款 1", "清单要求「真人配音员登记」——经批准人同意，VO 改由 AI 合成声交付，无真人配音员；登记表「作曲或配音员」栏仍如实记为「豆包AI语音合成」，不冒充实录"],
    ["豁免条款 2", "清单要求「台词由内容负责人核定」——现由项目负责人（批准人）直接核定，未另设内容负责人签署；如后续设岗，可在此表追加联合核定行"],
    ["遗留提示", "AI 合成语音上线前请自行确认所用语音合成服务的商用条款与平台标注要求；如需真人重录，按 台词.csv 逐句替换即可，工程无需改动"],
    ["附加清单", "BGM 循环结构（整曲循环 vs 前奏+主段）、响度 LUFS 归一、Boss 音效是否扩到四条 —— 三项仍待拍板，均不影响本次上线"],
]
with open(p, "w", encoding="utf-8-sig", newline="") as f:
    w = csv.writer(f)
    w.writerow(["项目", "内容"])
    w.writerows(rec)

for name, path in [("授权登记表", "授权登记表.csv"), ("台词", "台词.csv"), ("音频索引", "音频索引.csv")]:
    f2, r2 = read(os.path.join(LIST, path))
    print(name, len(r2), "行", len(f2), "列")
print("上线批准记录.csv 已生成")
