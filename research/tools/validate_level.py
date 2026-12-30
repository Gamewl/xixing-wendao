#!/usr/bin/env python3
"""Validate one authored level (36 questions) against the 2916-question rubric.

Usage:
    python research/tools/validate_level.py research/drafts/level_008.json

Exit code 0 = pass (warnings allowed), 1 = errors.
"""
from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLAN = {item["id"]: item for item in json.loads((ROOT / "research/level_plan.json").read_text("utf-8"))}
SOURCE = json.loads((ROOT / "research/source/xiyouji_100ch.json").read_text("utf-8"))
ALL_TEXT = "\n".join(item["text"] for item in SOURCE["chapters"])

TARGET = {"基础": 9, "困难": 12, "地狱": 15}
CATEGORIES = {"人物", "情节", "主题", "艺术", "文化", "语言", "阅读", "应用"}
JUDGMENT_OPTIONS = {"A": "正确", "B": "错误", "C": None, "D": None}

BANNED_STEM_PATTERNS = [
    (r"第[一二三四五六七八九十百零〇0-9]+难", "不得问题库中的难号"),
    (r"(上一难|下一难|前一难|后一难|上一关|下一关|前关|后关|本关|本难|这一难|这一关|哪一关|哪一难|第几关|第几难)", "不得问关卡/难号元信息"),
    (r"(紧接|相邻|属于哪一程|哪一程|难簿|难号|题量|本题库|知识标签|精确位置)", "不得问题库结构或相邻顺序"),
    (r"八十一难", "不直接考八十一难编号/顺序"),
    (r"(下列说法|以下说法|以下哪项说法|以下表述正确|以下表述错误)", "避免空泛的“下列说法”题干，请直接问具体知识点"),
    (r"(以上|以下).{0,4}(都对|都不对|均正确|均错误|都正确|都错误)", "避免以“以上都对/都不对”收尾"),
]
BANNED_OPTION_PATTERNS = [
    r"^(以上|前述).*(都|均)",
    r"(以上都对|以上都不对|以上均对|以上均错|以上皆对|以上皆错|以上全部)",
    r"^[A-DＡ-Ｄ][\.、．:：]",
]
GENERIC_TAGS = {"人物", "情节", "主题", "艺术", "文化", "语言", "阅读", "应用", "常识", "原著依据", "难号", "难簿", "阶段"}


def err(errors: list[str], msg: str) -> None:
    errors.append(msg)


def warn(warnings: list[str], msg: str) -> None:
    warnings.append(msg)


def is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def main() -> int:
    if len(sys.argv) != 2:
        print("用法: python research/tools/validate_level.py research/drafts/level_NNN.json")
        return 2
    path = Path(sys.argv[1])
    errors: list[str] = []
    warnings: list[str] = []
    if not path.exists():
        print(f"文件不存在: {path}")
        return 1
    try:
        data = json.loads(path.read_text("utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"JSON 解析失败: {exc}")
        return 1
    if not isinstance(data, list):
        print("根节点必须是数组")
        return 1
    m = re.search(r"level_(\d{3})\.json$", path.name)
    if not m:
        print("文件名必须为 level_NNN.json")
        return 1
    expected_nan = int(m.group(1))
    if expected_nan not in PLAN:
        print(f"关卡 {expected_nan} 不在 1–81 范围")
        return 1
    plan = PLAN[expected_nan]
    allowed_chapters = set(plan["chapters"])
    if len(data) != 36:
        err(errors, f"题数必须为 36，实际 {len(data)}")

    difficulty_counter = Counter()
    category_counter = Counter()
    judgments = 0
    seen_stems: dict[str, int] = {}
    seen_tags: dict[str, int] = {}
    answer_counter = Counter()

    for idx, q in enumerate(data, 1):
        loc = f"第 {idx} 题"
        if not isinstance(q, dict):
            err(errors, f"{loc}: 必须是对象")
            continue
        required = {"nan", "difficulty", "type", "stem", "options", "answer", "analysis", "tag"}
        missing = required - set(q)
        if missing:
            err(errors, f"{loc}: 缺少字段 {sorted(missing)}")
            continue
        extra = set(q) - required
        if extra:
            err(errors, f"{loc}: 多余字段 {sorted(extra)}（不要写 id）")
        if extra or missing:
            continue
        if not is_int(q["nan"]) or q["nan"] != expected_nan:
            err(errors, f"{loc}: nan 应为 {expected_nan}，实际 {q['nan']!r}")
        difficulty = q["difficulty"]
        if difficulty not in TARGET:
            err(errors, f"{loc}: difficulty 非法：{difficulty!r}")
            continue
        difficulty_counter[difficulty] += 1
        qtype = q["type"]
        if qtype not in ("单选", "判断"):
            err(errors, f"{loc}: type 只能是 单选/判断")
            continue
        stem = str(q["stem"]).strip()
        if not (8 <= len(stem) <= 120):
            err(errors, f"{loc}: 题干长度应在 8–120 字，实际 {len(stem)}")
        for pattern, reason in BANNED_STEM_PATTERNS:
            if re.search(pattern, stem):
                err(errors, f"{loc}: {reason}：{stem}")
        if stem in seen_stems:
            err(errors, f"{loc}: 题干与本卷第 {seen_stems[stem]} 题重复")
        seen_stems[stem] = idx

        options = q["options"]
        answer = str(q["answer"]).strip()
        if qtype == "判断":
            judgments += 1
            if options != JUDGMENT_OPTIONS:
                err(errors, f"{loc}: 判断题选项必须为 {JUDGMENT_OPTIONS}")
            if answer not in ("A", "B"):
                err(errors, f"{loc}: 判断题答案只能是 A/B")
            if stem.endswith(("？", "?")):
                err(errors, f"{loc}: 判断题应写成陈述句，不要把判断改成问句")
        else:
            if not isinstance(options, dict) or set(options) != {"A", "B", "C", "D"}:
                err(errors, f"{loc}: 单选题必须恰有 A/B/C/D 四个选项")
                continue
            texts = []
            for key in ("A", "B", "C", "D"):
                text = options[key]
                if not isinstance(text, str) or not text.strip():
                    err(errors, f"{loc}: 选项 {key} 为空或非字符串")
                else:
                    texts.append(text.strip())
                if isinstance(text, str):
                    if len(text.strip()) > 60:
                        err(errors, f"{loc}: 选项 {key} 超过 60 字，请精简")
                    for pattern in BANNED_OPTION_PATTERNS:
                        if re.search(pattern, text.strip()):
                            err(errors, f"{loc}: 选项 {key} 含有禁用套话/编号：{text.strip()}")
            if len(texts) != 4 or len(set(texts)) != 4:
                err(errors, f"{loc}: 四个选项必须非空且互不相同")
            if answer not in "ABCD" or len(answer) != 1:
                err(errors, f"{loc}: 单选题答案只能是 A/B/C/D 单字母")
        if isinstance(options, dict) and answer not in options:
            err(errors, f"{loc}: 答案字母 {answer!r} 未指向有效选项")
        if answer in "ABCD":
            answer_counter[answer] += 1

        analysis = str(q["analysis"]).strip()
        if not (35 <= len(analysis) <= 240):
            err(errors, f"{loc}: 解析长度应在 35–240 字，实际 {len(analysis)}")
        if not re.search(r"第[一二三四五六七八九十百零〇0-9]+回", analysis):
            err(errors, f"{loc}: 解析必须写明回目依据（如“第14回：”）")
        if analysis.find(answer) == 0:
            pass
        # Quoted passages in stem/analysis should be traceable to the source text.
        for quoted in re.findall(r"[“「]([^”」]{4,40})[”」]", stem + analysis):
            clean = re.sub(r"\s+", "", quoted)
            if clean and clean not in re.sub(r"\s+", "", ALL_TEXT):
                warn(warnings, f"{loc}: 引文未在公版原文中逐字找到，请核对或改为概述：“{quoted}”")
        # Chapter citations outside the planned range are allowed, but flag them for review.
        cited = [int(x) for x in re.findall(r"第(\d{1,2})回", analysis)]
        if cited and not any(c in allowed_chapters for c in cited):
            warn(warnings, f"{loc}: 所引回目 {sorted(set(cited))} 不在本关主回目 {sorted(allowed_chapters)} 内，请确认是合理的跨回综合")

        tag = str(q["tag"]).strip()
        if len(tag) > 24:
            err(errors, f"{loc}: 知识点 tag 过长（最多 24 字）：{tag}")
        if "·" not in tag:
            err(errors, f"{loc}: 知识点格式应为“类别·具体知识点”：{tag}")
        else:
            cat, detail = tag.split("·", 1)
            if cat not in CATEGORIES:
                err(errors, f"{loc}: 知识点类别非法：{cat!r}（可用：{','.join(sorted(CATEGORIES))}）")
            if not detail.strip() or detail.strip() in GENERIC_TAGS:
                err(errors, f"{loc}: 知识点过于笼统：{tag}")
            category_counter[cat] += 1
        if tag in seen_tags:
            err(errors, f"{loc}: 知识点 tag 与本卷第 {seen_tags[tag]} 题重复：{tag}")
        seen_tags[tag] = idx

    for difficulty, need in TARGET.items():
        if difficulty_counter[difficulty] != need:
            err(errors, f"{difficulty} 题数应为 {need}，实际 {difficulty_counter[difficulty]}")
    if judgments > 6:
        err(errors, f"判断题最多 6 道，实际 {judgments}")
    if judgments >= 2:
        j_answers = Counter(str(q.get("answer")) for q in data if isinstance(q, dict) and q.get("type") == "判断")
        if j_answers["A"] == 0 or j_answers["B"] == 0:
            err(errors, "判断题应同时有正确与错误的陈述，不能全部同答案")
    # Category coverage required by the guide.
    for cat in ("人物", "情节", "主题", "艺术"):
        if category_counter[cat] < 1:
            err(errors, f"本关缺少“{cat}”类知识点题")
    if category_counter["文化"] + category_counter["语言"] < 2:
        err(errors, "本关“文化/语言”类知识点合计至少 2 题")
    if category_counter["阅读"] + category_counter["应用"] < 2:
        err(errors, "本关“阅读/应用”类知识点合计至少 2 题")
    if len([c for c, n in category_counter.items() if n]) < 5:
        err(errors, f"本关至少覆盖 5 个知识点类别，实际 {sorted(c for c,n in category_counter.items() if n)}")
    # Answer balance is enforced during merge, but flag extreme bias early.
    if len(data) >= 30:
        for letter, n in answer_counter.items():
            if n > 18:
                warn(warnings, f"答案 {letter} 有 {n} 题，偏多；合库时会自动打乱，但请确认不是题干设计偏差")

    if errors:
        print(f"FAIL {path.name}: {len(errors)} 个错误，{len(warnings)} 个警告")
        for item in errors:
            print("  ERROR", item)
        for item in warnings:
            print("  WARN ", item)
        return 1
    print(f"PASS {path.name}: 36 题 / 基础 9 · 困难 12 · 地狱 15 / 类别 {dict(sorted(category_counter.items()))}")
    for item in warnings:
        print("  WARN ", item)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
