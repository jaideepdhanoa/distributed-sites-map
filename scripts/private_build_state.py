"""Keep workbook-derived IDs, append-only verdicts and parcel cache across private builds."""
import argparse
import hashlib
import json
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"
MUTABLE = ("id_registry.json", "verdicts/verdicts.csv", "cache/parcel_cache.json")
STATE = "workbook-build-state.json"


def read_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def restore(data):
    previous = data / "source" / "previous"
    previous.mkdir(parents=True, exist_ok=True)
    state_path = previous / STATE
    entries = json.loads(state_path.read_text()) if state_path.exists() else {}
    if not isinstance(entries, dict) or set(entries) - set(MUTABLE):
        raise ValueError("Unknown private build input state.")
    seeds = {}
    for name in MUTABLE:
        path = data / name
        seeds[name] = read_hash(path)
        entry = entries.get(name)
        # A maintainer replacing a file in the private Drive bundle takes precedence.
        if entry and entry["seed"] == seeds[name]:
            path.write_bytes(entry["body"].encode("utf-8"))
    (previous / "build-seeds.json").write_text(json.dumps(seeds, sort_keys=True))


def save(data):
    seeds = json.loads((data / "source" / "previous" / "build-seeds.json").read_text())
    entries = {}
    for name in MUTABLE:
        path = data / name
        if read_hash(path) != seeds[name]:
            entries[name] = {"seed": seeds[name], "body": path.read_bytes().decode("utf-8")}
    (data / "generated" / STATE).write_text(json.dumps(entries, sort_keys=True, separators=(",", ":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("restore", "save"))
    args = parser.parse_args()
    (restore if args.command == "restore" else save)(DATA)
