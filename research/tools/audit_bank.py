#!/usr/bin/env python3
"""Whole-bank content audit for quote provenance, citation scope and near-duplicates.

This is a review aid (not the hard build gate):
  python -X utf8 research/tools/audit_bank.py
It writes research/audit_report.json and prints a summary.
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CURATED = json.loads((ROOT / "data/questions_curated.json").read_text("utf-8"))
PLAN = {x["id"]: x for x in json.loads((ROOT / "research/level_plan.json").read_text("utf-8"))}
SOURCE = json.loads((ROOT / "research/source/xiyouji_100ch.json").read_text("utf-8"))
CHAPTERS = {c["chapter"]: c["text"] for c in SOURCE["chapters"]}
ALL_TEXT = "\n".join(CHAPTERS.values())
ALL_NORM = re.sub(r"\s+", "", ALL_TEXT)


def normalize_text(text: str) -> str:
    return re.sub(r"\s+", "", text)


def quotes_in(text: str) -> list[str]:
    return re.findall(r"[“「]([^”」]{4,40})[”」]", text)


def stem_bigrams(stem: str) -> set[str]:
    text = re.sub(r"[\s，。；：、？！“”‘’（）()《》【】—…,.!?;:]+", "", stem)
    return {text[i : i + 2] for i in range(len(text) - 1)}


def main() -> None:
    qs = CURATED["questions"]
    quote_issues = []
    citation_scope = []
    citation_missing = []
    letter_refs = []
    short_answer_not_found = []
    for q in qs:
        text = q["stem"] + "\n" + q["analysis"]
        for quoted in quotes_in(text):
            clean = normalize_text(quoted)
            if clean and clean not in ALL_NORM:
                quote_issues.append({"id": q["id"], "level": q["nan"], "quote": quoted})
        cited = [int(x) for x in re.findall(r"第(\d{1,3})回", q["analysis"])]
        if not cited:
            citation_missing.append(q["id"])
        elif not any(c in PLAN[q["nan"]]["chapters"] for c in cited):
            citation_scope.append({"id": q["id"], "level": q["nan"], "cited": cited, "plan": PLAN[q["nan"]]["chapters"]})
        if re.search(r"选项\s*[A-D]|[A-D]\s*项|(?:^|[。；，\s])[A-D][、.．：:]", q["analysis"]):
            letter_refs.append({"id": q["id"], "level": q["nan"], "analysis": q["analysis"]})
        ans = q["options"][q["answer"]]
        ans_clean = normalize_text(ans)
        if (
            q["type"] == "单选"
            and 2 <= len(ans_clean) <= 8
            and re.fullmatch(r"[\u4e00-\u9fffA-Za-z0-9]+", ans_clean)
            and ans_clean not in ALL_NORM
        ):
            short_answer_not_found.append({"id": q["id"], "level": q["nan"], "answer": ans, "tag": q["tag"]})

    # Near-duplicate stems: candidate pairs sharing at least one char bigram.
    buckets: dict[str, list[int]] = defaultdict(list)
    grams = []
    for idx, q in enumerate(qs):
        bg = stem_bigrams(q["stem"])
        grams.append(bg)
        for g in bg:
            buckets[g].append(idx)
    pair_hits: dict[tuple[int, int], int] = defaultdict(int)
    for ids in buckets.values():
        if len(ids) > 80:
            continue
        for i in range(len(ids)):
            for j in range(i + 1, len(ids)):
                pair_hits[(ids[i], ids[j])] += 1
    near_duplicates = []
    for (i, j), shared in pair_hits.items():
        if shared < 6:
            continue
        union = len(grams[i] | grams[j])
        if union == 0:
            continue
        jac = shared / union
        if jac >= 0.72:
            near_duplicates.append(
                {
                    "a": qs[i]["id"],
                    "b": qs[j]["id"],
                    "level_a": qs[i]["nan"],
                    "level_b": qs[j]["nan"],
                    "jaccard": round(jac, 3),
                    "stem_a": qs[i]["stem"],
                    "stem_b": qs[j]["stem"],
                }
            )
    near_duplicates.sort(key=lambda x: -x["jaccard"])
    # Also catch exact stems ignoring whitespace/punctuation.
    simplified: dict[str, list[str]] = defaultdict(list)
    for q in qs:
        simplified[re.sub(r"[\s，。；：、？！“”‘’（）()《》【】—…,.!?;:]+", "", q["stem"])].append(q["id"])
    exact_normalized = {k: v for k, v in simplified.items() if len(v) > 1}

    report = {
        "total": len(qs),
        "quote_issues": quote_issues,
        "citation_missing": citation_missing,
        "citation_scope": citation_scope,
        "letter_refs": letter_refs,
        "short_answer_not_found": short_answer_not_found,
        "exact_normalized_stems": exact_normalized,
        "near_duplicates": near_duplicates[:120],
    }
    (ROOT / "research/audit_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", "utf-8")
    print(f"总题数: {len(qs)}")
    print(f"引文逐字未找到: {len(quote_issues)}")
    for item in quote_issues[:20]:
        print("  QUOTE", item)
    print(f"无回目引用: {len(citation_missing)}")
    print(f"所引回目不在本关计划内: {len(citation_scope)}")
    for item in citation_scope[:20]:
        print("  CITATION", item)
    print(f"解析直接引用选项字母: {len(letter_refs)}")
    print(f"短答案未在原文找到: {len(short_answer_not_found)}")
    for item in short_answer_not_found[:20]:
        print("  ANSWER", item)
    print(f"规范化后完全相同的题干: {len(exact_normalized)} 组")
    print(f"近似重复（Jaccard≥0.72）: {len(near_duplicates)} 组")
    for item in near_duplicates[:20]:
        print("  NEAR", item["a"], item["b"], item["jaccard"], item["stem_a"], "||", item["stem_b"])


if __name__ == "__main__":
    main()
