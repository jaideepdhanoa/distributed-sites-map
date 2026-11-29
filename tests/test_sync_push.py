"""Data and intermediate sensitive revisions cannot pass the public Git admission check."""
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
CHECKER = ROOT / "scripts" / "check_public_changes.py"


class PublicChangeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = pathlib.Path(tmp.name)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.com")
        self.git("commit", "--allow-empty", "-qm", "base")
        self.base = self.git("rev-parse", "HEAD").strip()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True)

    def check(self, *args):
        return subprocess.run([sys.executable, CHECKER, *args], cwd=self.repo, capture_output=True, text=True)

    def test_intermediate_private_file_is_rejected_without_printing_contents(self):
        f = self.repo / "data" / "record.txt"
        f.parent.mkdir()
        f.write_text("SYNTHETIC-LINE")
        self.git("add", ".")
        self.assertNotEqual(self.check("--staged").returncode, 0)
        self.git("commit", "-qm", "record")
        self.git("rm", "-q", str(f.relative_to(self.repo)))
        self.git("commit", "-qm", "remove")
        result = self.check("--base", self.base)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("SYNTHETIC-LINE", result.stderr)
        self.assertNotIn("record.txt", result.stderr)

    def test_populated_unlabeled_rows_and_safe_test_contacts(self):
        f = self.repo / "sample.txt"
        for line in ['"asking_' + 'price": 123456', 'contact+demo' + '@' + 'sample.company', 'https://mail.' + 'google.com/mail/u/0/#inbox/exampletoken123']:
            f.write_text(line)
            self.git("add", ".")
            result = self.check("--staged")
            self.assertEqual(result.returncode, 1)
            self.assertNotIn(line, result.stderr)
        f.write_text('support@example.test\n(212) 555-0100')
        self.git("add", ".")
        self.assertEqual(self.check("--staged").returncode, 0)


if __name__ == "__main__":
    unittest.main()
