#!/usr/bin/env python3
"""Domain health check for the unified BossTodo secretary Skill."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any


DEFAULT_ROOT = Path(__file__).resolve().parents[1]

REQUIRED_FILES = [
    "SKILL.md",
    "references/api.md",
    "references/agent-access.md",
    "references/professional-secretary-research.md",
    "references/manager-secretary-principles.md",
    "references/workflow.md",
    "references/tracking-system.md",
    "references/task-tree.md",
    "references/scenario-playbook.md",
    "references/implementation-path.md",
    "references/data-model.md",
    "references/memory-database.md",
    "references/mcp-access.md",
    "references/output-contract.md",
    "references/eval-prompts.md",
    "references/source-attribution.md",
    "references/security-review.md",
    "evals/evals.json",
    "scripts/check_secretary_skill.py",
    "scripts/check_task_titles.py",
    "references/simple-task-authorization.md",
    "references/confirmation-and-mutation.md",
    "references/response-templates.md",
]

REQUIRED_TERMS = {
    "SKILL.md": [
        "BossTodo AI 秘书",
        "记录事情和时间",
        "主动跟踪",
        "不自动派活",
        "不自动发微信",
        "问题必须放在回复最后",
        "编号选项",
        "老板亲自执行",
        "执行人不明确",
        "professional-secretary-research.md",
        "BossTodo",
        "外部系统",
        "悬浮窗",
        "check_secretary_skill.py",
        "direct_instruction",
        "编号回复绑定最近一轮明确选项",
        "会前 5 分钟",
        "Run / ok",
        "task-tree.md",
        "审核返工",
        "save_automatic_memory",
        "personalization.version",
        "sourceText",
        "8 个汉字",
        "标题不写时间",
        "check_task_titles.py",
    ],
    "references/professional-secretary-research.md": [
        "高阶秘书",
        "保护领导时间",
        "行动项",
        "督办",
        "单一事实源",
        "承接老板话术五步法",
        "不自动替老板联系他人",
    ],
    "references/manager-secretary-principles.md": [
        "何时主动发问",
        "何时主动跟踪落实",
        "缺负责人",
        "明确自己亲自执行",
        "跟踪的最小闭环",
        "老板语义优先级",
        "承接老板话术",
    ],
    "references/tracking-system.md": [
        "提醒老板询问",
        "记录反馈",
        "继续盯住",
        "负责人",
        "交付物",
        "老板需要单独询问并产生独立结果",
        "工作台从任务和提醒派生",
        "升级判断",
    ],
    "references/task-tree.md": [
        "事项树与依赖编排",
        "主事项",
        "子任务",
        "详情清单",
        "asked_waiting",
        "没有真实外发工具时，秘书只能提醒老板联系谁",
    ],
    "references/scenario-playbook.md": [
        "即时提醒",
        "执行人不明确",
        "老板明确亲自执行",
        "安排他人做",
        "人名可能识别错",
        "提醒后反馈",
        "直接只设提醒",
    ],
    "references/data-model.md": [
        "BossTodo V2 数据模型",
        "lists",
        "contacts",
        "tasks",
        "task_dependencies",
        "task_reminders",
        "task_events",
        "task_plan_confirmations",
        "没有独立的动作节点",
        "真实 `ownerContactId`",
    ],
    "references/implementation-path.md": [
        "唯一事实源",
        "Codex 是唯一秘书大脑",
        "自然语言、判断时间和责任",
        "不自动发微信、邮件、会议邀请",
    ],
    "references/output-contract.md": [
        "commit_task_plan",
        "confirmationId",
        "reminders",
        "ownerContactId",
        "进入 `pending_review`",
        "联系人保存和任务创建是两个确认作用域",
        "没有真实外发工具时",
    ],
    "references/mcp-access.md": [
        "preview_task_plan",
        "commit_task_plan",
        "search_tasks",
        "search_contacts",
        "Codex 中完成",
        "没有秘书分析、动作节点、旧跟进节点或独立秘书历史路由",
        "confirmationId",
        "回读",
    ],
    "references/memory-database.md": [
        "基础信息与联系人边界",
        "get_memory",
        "save_memory",
        "老板明确说“以后记住",
        "回读",
        "低风险习惯自动记忆",
        "save_automatic_memory",
        "sourceText",
        "PERSONALIZATION_CONFLICT",
    ],
    "references/security-review.md": [
        "脱敏",
        "sensitive_term",
    ],
}

EVAL_PROMPT_TERMS = [
    "提醒我开始做甲公司的合同",
    "甲公司的合同这两天跟一下",
    "张伟",
    "张玮",
    "乙公司后台配置",
    "报价单明天下午",
    "小王以后都负责报价单",
    "飞书表格",
    "我来做一下乙公司合同",
    "小王周三把报价单准备好",
    "张三已经把合同初稿交了",
    "这版报价我看了不行",
    "你好，今天状态怎么样",
]

SECRET_PATTERNS = [
    re.compile(r"sk-[A-Za-z0-9_-]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"xox[baprs]-[A-Za-z0-9-]{20,}"),
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----"),
]

# Names, companies and projects from private cases must never return to a
# Skill that is shared with other users. Only SHA-256 digests are stored
# here so this file does not republish the terms it guards against.
SENSITIVE_TERM_DIGESTS = {
    "0a86334192a3833659d871360cf0214062ab3eb1fb25e18618bf53281ff81a5c",
    "123a5d5d65d45bd2cba1b611a3816eb8f41e15e85ea85a402d9dd815fe2b943e",
    "26426a6346f5a094a02da466accace483abf4cfa6a6802e29e00ca5ffd959333",
    "2a7cafec22e9a4baeb1e9d218efdb756c31ad6aea3d8b6925151e5d3076a4577",
    "37a0a7cb288bb64628052cd22ee9cc57a4d6b385e7afd71fce9e7868b4afca2d",
    "536bc8fc40cad38c22561e853239f0350e6defa6eec20ecc6e058f2abb9a4bb7",
    "6e9c21fae0104dfcc99fee21fe7c99d73dfc2df57edeb576699ad9900249f221",
    "7673aff000fac8e4b60358c8e27ece36c51f6affb37287285a4acc487ef59ec1",
    "7d75cc888fe5f225c6b5e7e83775516d21f551d5e6aac200baf7bc4e2e2e52f4",
    "8471f10d58dfbf99acca06de78dcc35e8263460830aabf61158b8c15231a35ff",
    "89ce18575d71f19abbcd647bf96650624a06b000d53d6bed1fb9304a3a406ce0",
    "941b61cb97d679016ad7b6389b738ff3647bef705007af0e370b127e1e9bb4b1",
    "b9ebad28d2b58e7ee25386ee1aca8efa3e500b0974a409f4211cecbe85ea8b4e",
    "cc26ab1b321721b9e29636a0a185113a7ee83294a5ef400d5ef535bc07e1dc56",
    "f54437c532ecb7f6c17967b069929b71fa63e4834bcc9845407766b700240efd",
    "f8be3808fa2ef186a1c75a8766b83e5f8163cb035d987d69403e4a40d940ab88",
    "f9a70efc3b159f2214ae9c592dddd7fc365427c974c2d83224fe2282547a162c",
}
SENSITIVE_TERM_LENGTHS = (2, 3, 4)
CJK_RUN = re.compile(r"[\u4e00-\u9fff]+")

TEXT_SUFFIXES = {".md", ".json", ".py", ".yaml", ".yml", ".txt"}


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def add_issue(issues: list[str], label: str, detail: str) -> None:
    issues.append(f"{label}: {detail}")


# The public Skill is standalone. Platform metadata added by sync tools (for
# example SkillHub's x-easyai block) must not leak into the published entry.
ALLOWED_FRONTMATTER_KEYS = {"name", "version", "description"}


def check_frontmatter(root: Path, issues: list[str]) -> None:
    match = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n", read_text(root / "SKILL.md"), re.S)
    if not match:
        add_issue(issues, "frontmatter", "SKILL.md 缺少 frontmatter")
        return
    keys = {
        line.split(":", 1)[0].strip()
        for line in match.group(1).splitlines()
        if line.strip() and not line.startswith((" ", "\t"))
    }
    unexpected = sorted(keys - ALLOWED_FRONTMATTER_KEYS)
    if unexpected:
        add_issue(
            issues,
            "frontmatter",
            f"SKILL.md frontmatter 含发布不需要的字段 {', '.join(unexpected)}；同步平台的元数据不得进入公开 Skill",
        )


def check_required_files(root: Path, issues: list[str]) -> list[Path]:
    existing: list[Path] = []
    for rel in REQUIRED_FILES:
        path = root / rel
        if not path.exists():
            add_issue(issues, "missing_file", rel)
            continue
        existing.append(path)
    return existing


def check_terms(root: Path, issues: list[str]) -> None:
    for rel, terms in REQUIRED_TERMS.items():
        path = root / rel
        if not path.exists():
            continue
        text = read_text(path)
        for term in terms:
            if term not in text:
                add_issue(issues, "missing_term", f"{rel} 缺少 `{term}`")


def check_mcp_navigation(root: Path, issues: list[str]) -> None:
    active_files = [
        "SKILL.md", "references/workflow.md", "references/mcp-access.md",
        "references/output-contract.md", "references/task-plan-contract.md",
        "references/confirmation-and-mutation.md", "references/scenarios.md",
        "references/simple-task-authorization.md",
        "references/task-tree.md",
    ]
    for relative in active_files:
        path = root / relative
        if not path.exists():
            continue
        content = read_text(path)
        if re.search(r"\b(?:GET|POST|PATCH|DELETE)\s+/api/(?:task|contact|reminder|snapshot|workbench)", content):
            add_issue(issues, "retired_agent_protocol", relative)
        for target in re.findall(r"`((?:references|scripts)/[^`\s]+\.(?:md|py|js))`", content):
            if not (root / target).is_file():
                add_issue(issues, "broken_navigation", f"{relative}: {target}")


def check_evals(root: Path, issues: list[str], warnings: list[str]) -> int:
    path = root / "evals/evals.json"
    if not path.exists():
        return 0
    try:
        data = json.loads(read_text(path))
    except json.JSONDecodeError as exc:
        add_issue(issues, "invalid_json", f"evals/evals.json: {exc}")
        return 0

    evals = data.get("evals")
    if not isinstance(evals, list):
        add_issue(issues, "invalid_evals", "`evals` 必须是数组")
        return 0
    if len(evals) < 9:
        add_issue(issues, "insufficient_evals", f"至少需要 9 条，当前 {len(evals)} 条")

    joined_prompts = "\n".join(str(item.get("prompt", "")) for item in evals if isinstance(item, dict))
    for term in EVAL_PROMPT_TERMS:
        if term not in joined_prompts:
            add_issue(issues, "missing_eval_prompt", f"缺少覆盖 `{term}` 的评测")

    seen_ids: set[Any] = set()
    for index, item in enumerate(evals, start=1):
        if not isinstance(item, dict):
            add_issue(issues, "invalid_eval_item", f"第 {index} 条不是对象")
            continue
        item_id = item.get("id")
        if item_id in seen_ids:
            add_issue(issues, "duplicate_eval_id", f"id={item_id}")
        seen_ids.add(item_id)
        if not item.get("prompt"):
            add_issue(issues, "missing_eval_prompt", f"id={item_id}")
        expectations = item.get("expectations")
        if not isinstance(expectations, list) or len(expectations) < 3:
            add_issue(issues, "weak_eval_expectations", f"id={item_id} 至少需要 3 条 expectations")
        if item_id is None:
            warnings.append(f"第 {index} 条评测缺少 id")
    return len(evals)


def check_secret_patterns(paths: list[Path], issues: list[str]) -> None:
    for path in paths:
        if "__pycache__" in path.parts or path.suffix.lower() not in TEXT_SUFFIXES:
            continue
        try:
            text = read_text(path)
        except UnicodeDecodeError as exc:
            add_issue(issues, "non_utf8_file", f"{path}: {exc}")
            continue
        for pattern in SECRET_PATTERNS:
            match = pattern.search(text)
            if match:
                rel = path.as_posix()
                add_issue(issues, "possible_secret", f"{rel} 命中 {pattern.pattern}")


def line_has_sensitive_term(line: str) -> bool:
    for run in CJK_RUN.findall(line):
        for size in SENSITIVE_TERM_LENGTHS:
            for start in range(0, len(run) - size + 1):
                digest = hashlib.sha256(run[start : start + size].encode("utf-8")).hexdigest()
                if digest in SENSITIVE_TERM_DIGESTS:
                    return True
    return False


def check_public_release(root: Path, issues: list[str]) -> None:
    for path in root.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in {".md", ".json", ".py"}:
            continue
        if "__pycache__" in path.parts:
            continue
        for number, line in enumerate(read_text(path).splitlines(), start=1):
            if line_has_sensitive_term(line):
                add_issue(
                    issues,
                    "sensitive_term",
                    f"{path.relative_to(root).as_posix()}:{number} 含真实人名、公司或项目名，发布前请改为占位符",
                )



def run(root: Path) -> dict[str, Any]:
    root = root.resolve()
    issues: list[str] = []
    warnings: list[str] = []
    if not root.exists():
        add_issue(issues, "missing_root", str(root))
        return {"ok": False, "root": str(root), "issues": issues, "warnings": warnings}

    files = check_required_files(root, issues)
    check_terms(root, issues)
    check_mcp_navigation(root, issues)
    eval_count = check_evals(root, issues, warnings)
    check_secret_patterns([p for p in root.rglob("*") if p.is_file() and "冲突文件" not in p.name], issues)
    check_public_release(root, issues)
    check_frontmatter(root, issues)

    return {
        "ok": not issues,
        "root": str(root),
        "issues": issues,
        "warnings": warnings,
        "files_checked": len(files),
        "eval_count": eval_count,
        "required_files": len(REQUIRED_FILES),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="检查 bosstodo 的秘书能力覆盖度")
    parser.add_argument("root", nargs="?", default=str(DEFAULT_ROOT), help="Skill 根目录")
    parser.add_argument("--check", action="store_true", help="执行检查。保留该参数用于统一入口")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()

    result = run(Path(args.root))
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        status = "OK" if result["ok"] else "FAILED"
        print(f"secretary skill check: {status}")
        for issue in result["issues"]:
            print(f"- {issue}")
        for warning in result["warnings"]:
            print(f"- warning: {warning}")
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
