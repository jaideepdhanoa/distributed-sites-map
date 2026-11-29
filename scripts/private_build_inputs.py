"""Pack or restore the named workbook build inputs without copying photos or credentials."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = "map-build-inputs-v1.zip"
FILES = (
    "cache/context_records.json", "cache/geocode_cache.json", "cache/parcel_cache.json",
    "cache/public_records.json", "drift_report.csv", "fixtures/comms.json",
    "fixtures/nda.json", "fixtures/open-loops.json", "fixtures/public-next-step.json",
    "id_registry.json", "note_rewrites.json", "pricing/sources.json",
    "verdicts/verdicts.csv", "workbook_stages.json",
)
LIMIT = 32 * 1024 * 1024


def digest(body):
    return hashlib.sha256(body).hexdigest()


def pack(target, data_dir):
    inputs = {name: (data_dir / name).read_bytes() for name in FILES}
    if sum(map(len, inputs.values())) > LIMIT:
        raise ValueError("Build inputs exceed the supported size.")
    manifest = {"version": 1, "sha256": {name: digest(body) for name, body in inputs.items()}}
    inputs["manifest.json"] = json.dumps(manifest, sort_keys=True).encode()
    with ZipFile(target, "w") as archive:
        for name, body in inputs.items():
            info = ZipInfo(name)
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, body)
    target.chmod(0o600)


def restore(source, data_dir):
    with ZipFile(source) as archive:
        names = archive.namelist()
        expected = set(FILES) | {"manifest.json"}
        if len(names) != len(expected) or set(names) != expected:
            raise ValueError("The private build bundle has unexpected or missing files.")
        if sum(info.file_size for info in archive.infolist()) > LIMIT:
            raise ValueError("The private build bundle exceeds the supported size.")
        manifest = json.loads(archive.read("manifest.json"))
        entries = {name: archive.read(name) for name in FILES}
    if manifest != {"version": 1, "sha256": {name: digest(body) for name, body in entries.items()}}:
        raise ValueError("Private input checksum verification failed.")
    for name, body in entries.items():
        output = data_dir / name
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(body)
    return len(entries)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("pack", "restore"))
    parser.add_argument("archive", type=Path)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data")
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == "pack":
        pack(args.archive, args.data_dir)
    else:
        restore(args.archive, args.data_dir)
    print(f"Verified {len(FILES)} private build inputs.")
