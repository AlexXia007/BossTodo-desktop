import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("checker", Path(__file__).with_name("check_secretary_skill.py"))
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class NavigationTests(unittest.TestCase):
    def test_stale_script_and_protocol_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "SKILL.md").write_text("`scripts/missing.py`\nPOST /api/task-plans", encoding="utf-8")
            issues = []
            checker.check_mcp_navigation(root, issues)
            self.assertTrue(any("broken_navigation" in item for item in issues))
            self.assertTrue(any("retired_agent_protocol" in item for item in issues))

    def test_existing_local_reference_and_named_dependency(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "references").mkdir()
            (root / "references" / "workflow.md").write_text("MCP", encoding="utf-8")
            (root / "references" / "api.md").write_text("API", encoding="utf-8")
            (root / "SKILL.md").write_text("`references/workflow.md`\n依赖 `references/api.md`", encoding="utf-8")
            issues = []
            checker.check_mcp_navigation(root, issues)
            self.assertEqual(issues, [])


if __name__ == "__main__":
    unittest.main()
