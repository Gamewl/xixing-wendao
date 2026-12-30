#!/usr/bin/env python3
"""Merge the 81 authored level drafts into the curated 2916-question bank.

This is the content build step. It:
  * requires all 81 draft files and runs the level validator;
  * assigns stable IDs Q0001–Q2916;
  * balances single-choice answer positions per (level, difficulty);
  * writes data/questions_curated.json and research/merge_report.json.

Run from the project root:
    python research/tools/merge_drafts.py
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = ROOT / "research/drafts"
PLAN = {item["id"]: item for item in json.loads((ROOT / "research/level_plan.json").read_text("utf-8"))}
DIFFS = ["基础", "困难", "地狱"]
POOL = {"基础": 9, "困难": 12, "地狱": 15}


def make_rng(seed_text: str):
    state = 2166136261
    for ch in seed_text:
        state ^= ord(ch)
        state = (state * 16777619) & 0xFFFFFFFF
    state = state or 1

    def rng() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & 0xFFFFFFFF
        t = state
        t = (t ^ (t >> 15)) * (1 | t) & 0xFFFFFFFF
        t = (t + ((t ^ (t >> 7)) * (61 | t) & 0xFFFFFFFF)) ^ t
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    return rng


def shuffle(items, rng):
    result = list(items)
    for i in range(len(result) - 1, 0, -1):
        j = int(rng() * (i + 1))
        result[i], result[j] = result[j], result[i]
    return result


def balanced_letters(count: int, offset: int = 0) -> list[str]:
    base, extra = divmod(count, 4)
    order = "ABCD"[offset:] + "ABCD"[:offset]
    letters = []
    for i, letter in enumerate(order):
        letters.extend([letter] * (base + (1 if i < extra else 0)))
    return letters


def references_option_letter(question: dict) -> bool:
    text = str(question.get("stem", "")) + "\n" + str(question.get("analysis", ""))
    patterns = [
        r"选项\s*[A-D]",
        r"[A-D]\s*项",
        r"答案\s*(?:为|是)?\s*[A-D]",
        r"(?:^|[。；，\s])[A-D][、.．：:]",
        r"选\s*[A-D](?![A-Za-z])",
    ]
    return any(re.search(p, text) for p in patterns)


def main() -> int:
    errors: list[str] = []
    missing = [n for n in range(1, 82) if not (DRAFTS / f"level_{n:03d}.json").exists()]
    if missing:
        print(f"缺少草稿: {missing}")
        return 1
    # Validate every level first. Do not merge broken content.
    for n in range(1, 82):
        path = DRAFTS / f"level_{n:03d}.json"
        result = subprocess.run(
            [sys.executable, "-X", "utf8", str(ROOT / "research/tools/validate_level.py"), str(path)],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        if result.returncode != 0:
            print(result.stdout)
            print(result.stderr)
            errors.append(f"level_{n:03d}.json 未通过校验")
    if errors:
        print("\n".join(errors))
        return 1

    all_questions: list[dict] = []
    for n in range(1, 82):
        raw = json.loads((DRAFTS / f"level_{n:03d}.json").read_text("utf-8"))
        by_diff = defaultdict(list)
        for q in raw:
            by_diff[q["difficulty"]].append(q)
        for difficulty in DIFFS:
            group = by_diff[difficulty]
            single = [q for q in group if q["type"] == "单选" and not references_option_letter(q)]
            # 每组的“余数”字母循环轮换，避免 243 个题组都把多出的一个名额给 A。
            target_letters = balanced_letters(len(single), ((n - 1) * 3 + DIFFS.index(difficulty)) % 4)
            rng = make_rng(f"merge|{n}|{difficulty}")
            target_letters = shuffle(target_letters, rng)
            single_iter = iter(target_letters)
            for q in group:
                out = {
                    "nan": n,
                    "difficulty": difficulty,
                    "type": q["type"],
                    "stem": q["stem"].strip(),
                    "options": q["options"],
                    "answer": q["answer"],
                    "analysis": q["analysis"].strip(),
                    "tag": q["tag"].strip(),
                }
                if q["type"] == "单选" and not references_option_letter(q):
                    target = next(single_iter)
                    correct_text = q["options"][q["answer"]]
                    distractors = [q["options"][k] for k in "ABCD" if k != q["answer"]]
                    distractors = shuffle(distractors, make_rng(f"opts|{n}|{difficulty}|{q['stem']}|{len(all_questions)}"))
                    new_options = {}
                    di = 0
                    for letter in "ABCD":
                        if letter == target:
                            new_options[letter] = correct_text
                        else:
                            new_options[letter] = distractors[di]
                            di += 1
                    out["options"] = new_options
                    out["answer"] = target
                all_questions.append(out)

    # Assign stable IDs after ordering: level -> difficulty -> authored order.
    for idx, q in enumerate(all_questions, 1):
        q_with_id = {"id": f"Q{idx:04d}"}
        q_with_id.update(q)
        all_questions[idx - 1] = q_with_id

    # Global duplicate analysis.
    stem_map: dict[str, list[str]] = defaultdict(list)
    for q in all_questions:
        stem_map[q["stem"]].append(q["id"])
    duplicate_stems = {stem: ids for stem, ids in stem_map.items() if len(ids) > 1}
    option_letter_refs = [q["id"] for q in all_questions if references_option_letter(q)]
    judgment_answers = Counter(q["answer"] for q in all_questions if q["type"] == "判断")

    answer_counts = Counter(q["answer"] for q in all_questions if q["type"] == "单选")
    category_counts = Counter(q["tag"].split("·", 1)[0] for q in all_questions)
    difficulty_counts = Counter(q["difficulty"] for q in all_questions)
    type_counts = Counter(q["type"] for q in all_questions)
    chapter_citations = Counter()
    for q in all_questions:
        for ch in re.findall(r"第(\d{1,3})回", q["analysis"]):
            chapter_citations[int(ch)] += 1

    levels = []
    for n in range(1, 82):
        p = PLAN[n]
        levels.append(
            {
                "id": n,
                "name": p["name"],
                "summary": p["summary"],
                "characters": p["characters"],
                "tag": p["tag"],
                "chapters": p["chapters"],
                "knowledge_points": p["knowledge_points"],
            }
        )

    curated = {
        "project": "西行问道",
        "version": "1.0+curated-2916",
        "levels": levels,
        "questions": all_questions,
        "meta": {
            "total_levels": 81,
            "total_questions": len(all_questions),
            "difficulty_rule": {"基础": 3, "困难": 5, "地狱": 10},
            "pool_size": {"基础": 9, "困难": 12, "地狱": 15},
            "source": {
                "file": "data/questions_curated.json",
                "original_questions": len(all_questions),
                "unique_source_questions_kept": len(all_questions),
                "dropped_duplicate_source_rows": 0,
                "generated_questions": 0,
                "generator": "scripts/build-question-bank.mjs",
                "content_base": "《西游记》百回本原著（公版文本）",
            },
            "composition": {
                "基础": {"curated": POOL["基础"] * 81, "generated": 0},
                "困难": {"curated": POOL["困难"] * 81, "generated": 0},
                "地狱": {"curated": POOL["地狱"] * 81, "generated": 0},
            },
        },
    }

    out_path = ROOT / "data/questions_curated.json"
    out_path.write_text(json.dumps(curated, ensure_ascii=False, indent=1) + "\n", "utf-8")
    report = {
        "total": len(all_questions),
        "by_difficulty": dict(difficulty_counts),
        "by_type": dict(type_counts),
        "single_answer_distribution": dict(sorted(answer_counts.items())),
        "judgment_answer_distribution": dict(sorted(judgment_answers.items())),
        "categories": dict(category_counts),
        "duplicate_stems": duplicate_stems,
        "analysis_references_option_letter": option_letter_refs,
        "chapter_citations": {str(k): v for k, v in sorted(chapter_citations.items())},
        "levels": {
            str(n): {
                "base": sum(1 for q in all_questions if q["nan"] == n and q["difficulty"] == "基础"),
                "hard": sum(1 for q in all_questions if q["nan"] == n and q["difficulty"] == "困难"),
                "hell": sum(1 for q in all_questions if q["nan"] == n and q["difficulty"] == "地狱"),
            }
            for n in range(1, 82)
        },
    }
    (ROOT / "research/merge_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", "utf-8")
    print(f"已合并 {len(all_questions)} 题 -> data/questions_curated.json")
    print(f"  难度: {dict(difficulty_counts)}")
    print(f"  题型: {dict(type_counts)}")
    print(f"  单选答案分布: {dict(sorted(answer_counts.items()))}")
    print(f"  判断答案分布: {dict(sorted(judgment_answers.items()))}")
    print(f"  知识类别: {dict(category_counts)}")
    print(f"  重复题干: {len(duplicate_stems)} 组")
    print(f"  解析/题干引用选项字母: {len(option_letter_refs)} 题 {option_letter_refs[:10]}")
    if duplicate_stems:
        for stem, ids in list(duplicate_stems.items())[:20]:
            print("  DUP", ids, stem)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
