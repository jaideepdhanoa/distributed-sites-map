"""Check staged or proposed Git changes without printing matched data."""
import argparse
import re
import subprocess
import sys

EMAIL = re.compile(r"(?<![\w./-])[\w.+-]+@([\w.-]+\.[A-Za-z]{2,})")
PHONE = re.compile(r"(?<![\d\w])(?:\+?1[- .]?)?\(?([2-9]\d{2})\)?[- .](\d{3})[- .](\d{4})(?![\d\w])")
THREAD = re.compile(r"mail[.]google[.]com/(?:mail/)?(?:u/\d+/)?[^ \x22\x27<>]*#[^ \x22\x27<>]*/[a-zA-Z0-9_-]{8,}", re.I)
ASK = re.compile(r"(?i)(?:asking[_ -]*price|broker[_ -]*(?:email|phone|name)|gmail[_ -]*(?:thread|id))[\x22\x27 ]*\s*[:,]\s*[\x22\x27]?\s*[\d$({A-Za-z]")
POPULATED_TERMS = re.compile(r'''(?ix) ["']? (?: asking[_ -]*price | broker[_ -]*phone ) ["']? \s* [:,] \s* ["']? \s* (?: [$]\s*\d | \d[\d,]{3,}(?:\b|_) )''')
PERMANENT_ID = re.compile(r"\b(?:PIPE|LAND)-(?:MIA|LAS|PHX)-\d{4}\b", re.I)
ALLOWED_MAIL_DOMAINS = {"example.com", "example.org", "example.net", "users.noreply.github.com"}


def git(*args):
    return subprocess.check_output(["git", *args])


def reasons_for(text):
    reasons = set()
    if THREAD.search(text):
        reasons.add("mail thread")
    for match in EMAIL.finditer(text):
        domain = match[1].lower()
        if domain not in ALLOWED_MAIL_DOMAINS and not domain.endswith((".test", ".invalid", ".example")):
            reasons.add("email address")
    if any(not (m[2] == "555" and m[3].startswith("01")) for m in PHONE.finditer(text)):
        reasons.add("phone number")
    if POPULATED_TERMS.search(text):
        reasons.add("populated transaction or contact field")
    if PERMANENT_ID.search(text) and (ASK.search(text) or re.search(r"\$\s*\d[\d,]*(?:\.\d+)?\s*(?:[mMkK]\b|,\d{3})", text)):
        reasons.add("deal terms linked to a live-format record")
    return reasons


def inspect(revs):
    opts = ["diff", "--no-ext-diff", "--no-renames", "--diff-filter=ACMT"]
    paths = git(*opts, "--name-only", "-z", *revs, "--").decode().split("\0")
    rejected = 0
    for path in filter(None, paths):
        if path.startswith("data/"):
            rejected += 1
            print("Blocked a file in the private data tree.", file=sys.stderr)
            continue
        patch = git(*opts, "--unified=0", *revs, "--", path).decode(errors="replace")
        lines = [s[1:] for s in patch.splitlines() if s.startswith("+") and not s.startswith("+++ ")]
        reasons = reasons_for("\n".join(lines))
        if reasons:
            rejected += 1
            print(f"Blocked {', '.join(sorted(reasons))} in a proposed file.", file=sys.stderr)
    return bool(rejected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--staged", action="store_true")
    group.add_argument("--base", help="Check every introduced commit including intermediate revisions")
    args = parser.parse_args()
    if args.staged:
        return inspect(["--cached"])
    base = git("rev-parse", "--verify", "--end-of-options", args.base + "^{commit}").decode().strip()
    commits = git("rev-list", "--reverse", base + "..HEAD").decode().splitlines()
    for commit in commits:
        parents = git("show", "-s", "--format=%P", commit).decode().split()
        before = parents[0] if parents else "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
        if inspect([before, commit]):
            return True
    return False


if __name__ == "__main__":
    sys.exit(main())
