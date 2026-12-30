#!/usr/bin/env python3
"""Check auto-generated BossTodo task titles.

Hard errors: time words in the title (time belongs to dueAt/reminders) and
filler endings such as "拿到结果" that do not describe an action. Length is a
warning: 8 Chinese characters is the default target, but necessary objects and
verbs win over the count.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, Iterator


DEFAULT_MAX = 8.0
DETAIL_FIELDS = ("detail", "detailItems", "detailText")
RESULT_FIELDS = ("expectedResult", "result")
TIME_PATTERNS = [
    r"今天|明天|后天|大后天|昨天|今晚|今早|明晚|明早",
    r"[本下上这][周月年]",
    r"周[一二三四五六日天]|星期[一二三四五六日天]",
    r"上午|下午|早上|中午|晚上|凌晨|傍晚",
    r"\d{1,2}\s*点|\d{1,2}\s*[:：]\s*\d{2}",
    r"\d{1,2}\s*月\s*\d{1,2}\s*[日号]",
    r"\d{4}\s*[-/年]\s*\d{1,2}\s*[-/月]\s*\d{1,2}",
    r"下班前|上班前|月底|月初|年底|年初|周末|节前|节后",
]
FILLER_PATTERNS = [
    r"并?拿到?结果",
    r"并跟进",
    r"并处理",
    r"等(相关)?(事项|事宜|事情)",
    r"等有关",
]
TIME_RE = re.compile("|".join(TIME_PATTERNS))
FILLER_RE = re.compile("|".join(FILLER_PATTERNS))


def title_weight(text: str) -> float:
    """Count CJK characters as 1 and ASCII letters/digits as 0.5."""
    total = 0.0
    for char in text:
        if char.isspace():
            continue
        if ord(char) > 0x2E7F:
            total += 1.0
        elif char.isalnum():
            total += 0.5
    return total


def text_of(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (list, tuple)):
        return " ".join(text_of(item) for item in value)
    if isinstance(value, dict):
        return " ".join(text_of(item) for item in value.values())
    return str(value)


def iter_tasks(node: Any, path: str = "$") -> Iterator[tuple[str, dict]]:
    if isinstance(node, dict):
        if isinstance(node.get("title"), str):
            yield path, node
        for key, value in node.items():
            yield from iter_tasks(value, f"{path}.{key}")
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from iter_tasks(value, f"{path}[{index}]")


def assess(task: dict, max_weight: float) -> dict:
    title = task["title"].strip()
    weight = title_weight(title)
    detail = " ".join(text_of(task.get(field)) for field in DETAIL_FIELDS).strip()
    result = " ".join(text_of(task.get(field)) for field in RESULT_FIELDS).strip()
    time_hit = TIME_RE.search(title)
    filler_hit = FILLER_RE.search(title)
    if time_hit:
        status = "time-in-title"
    elif filler_hit:
        status = "filler-in-title"
    elif weight > max_weight:
        status = "long-title"
    else:
        status = "ok"
    return {
        "title": title,
        "weight": weight,
        "detailChars": len(detail),
        "resultChars": len(result),
        "status": status,
        "hit": (time_hit or filler_hit).group(0) if (time_hit or filler_hit) else "",
    }


def load_plan(source: str) -> Any:
    if source == "-":
        return json.load(sys.stdin)
    return json.loads(Path(source).read_text(encoding="utf-8"))


def self_test() -> int:
    cases = [
        ("明天10点确认张经理与李主管碰面并拿结果", "time-in-title"),
        ("张经理与李主管碰面并拿结果", "filler-in-title"),
        ("张经理与李主管碰面跟踪结果", "long-title"),
        ("给王总发报价单", "ok"),
        ("", "ok"),
    ]
    for title, expected in cases:
        actual = assess({"title": title}, DEFAULT_MAX)["status"]
        if actual != expected:
            print(f"self-test failed: {title!r} status={actual} expected={expected}")
            return 1
    if assess({"title": "李主管碰面"}, DEFAULT_MAX)["status"] != "ok":
        print("self-test failed: a surname must not be treated as a weekday")
        return 1
    print("self-test ok")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", nargs="?", help="task plan JSON file, or - for stdin")
    parser.add_argument("--max", type=float, default=DEFAULT_MAX, help="title weight limit")
    parser.add_argument("--json", action="store_true", help="emit JSON instead of a table")
    parser.add_argument("--strict", action="store_true", help="fail on any title over the limit")
    parser.add_argument("--self-test", action="store_true", help="run built-in checks")
    args = parser.parse_args()

    if args.self_test:
        return self_test()
    if not args.plan:
        parser.error("plan is required unless --self-test is used")

    rows = [
        {"path": path, **assess(task, args.max)}
        for path, task in iter_tasks(load_plan(args.plan))
    ]
    rejected = [row for row in rows if row["status"] in ("time-in-title", "filler-in-title")]
    if args.strict:
        rejected = [row for row in rows if row["status"] != "ok"]

    if args.json:
        print(json.dumps({"max": args.max, "rows": rows, "rejected": rejected}, ensure_ascii=False, indent=2))
    elif not rows:
        print("no task titles found")
    else:
        for row in rows:
            hit = f"  <- {row['hit']}" if row["hit"] else ""
            print(f"{row['status']:15} {row['weight']:4.1f}  {row['title']}{hit}  ({row['path']})")
        print(f"{len(rows)} task(s), {len(rejected)} rejected")

    return 1 if rejected else 0


if __name__ == "__main__":
    sys.exit(main())
