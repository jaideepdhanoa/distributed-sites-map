"""Check staged or proposed Git changes without printing matched data."""
import argparse
import re
import subprocess
import sys

EMAIL = re.compile(r"(?<![\w./-])[\w.+-]+@([\w.-]+\.[A-Za-z]{2,})")
PHONE = re.compile(r"(?<![\d\w])(?:\+?1[- .]?)?\(?([2-9]\d{2})\)?[- .](\d{3})[- .](\d{4})(?![\d\w])")
THREAD = re.compile(r"mail[.]google[.]com/(?:mail/)?(?:u/\d+/)?[^ \x22\x27<>]*#[^ \x22\x27<>]*/[a-zA-Z0-9_-]{8,}", re.I)
ASK = re.compile(r"(?i)(?:asking[_ -]*price|broker[_ -]*(?:email|phone|name)|gmail[_ -]*(?:thread|id))[\x22\x27 ]*\s*[:,]\s*[\x22\x27]?\s*[\d$({A-Za-z]")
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
    if PERMANENT_ID.search(text) and (ASK.search(text) or re.search(r"\$\s*\d[\d,]*(?:\.\d+)?\s*(?:[mMkK]\b|,\d{3})", text)):
        reasons.add("deal terms linked to a live-format record")
    return reasons


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--staged", action="store_true")
    group.add_argument("--base", help="Commit to compare with HEAD")
    args = parser.parse_args()
    revs = ["--cached"] if args.staged else [args.base, "HEAD"]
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


if __name__ == "__main__":
    sys.exit(main())
