import json
import pathlib
import shutil
import tempfile
import unittest
from zipfile import ZipFile

from scripts import private_build_inputs as bundle
from scripts import private_build_state as state


class PrivateInputsTest(unittest.TestCase):
    def test_allowlist_checksums_and_cross_run_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            original, working = root / "original", root / "working"
            archive = root / "inputs.zip"
            for name in bundle.FILES:
                f = original / name
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_bytes(b"seed fixture\r\n")
            bundle.pack(archive, original)
            bundle.restore(archive, working)
            state.restore(working)
            (working / "generated").mkdir()
            name = "verdicts/verdicts.csv"
            (working / name).write_bytes(b"append fixture\r\n")
            state.save(working)
            path = working / "generated" / state.STATE
            self.assertEqual(set(json.loads(path.read_text())), {name})
            shutil.copyfile(path, working / "source" / "previous" / state.STATE)
            bundle.restore(archive, working)
            state.restore(working)
            self.assertEqual((working / name).read_bytes(), b"append fixture\r\n")
            (working / name).write_bytes(b"maintainer override\r\n")
            state.restore(working)
            self.assertEqual((working / name).read_bytes(), b"maintainer override\r\n")
            with ZipFile(archive, 'a') as z:
                z.writestr('../other', 'forbidden')
            with self.assertRaises(ValueError):
                bundle.restore(archive, working)
