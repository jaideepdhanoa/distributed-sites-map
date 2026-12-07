import tempfile
from pathlib import Path
import unittest
from uuid import uuid4
from depot_desk_import import run

class DeskImport(unittest.TestCase):
    def test_resumes_partial_batch_and_checks_exact_manifest(self):
        items=[dict(siteId=str(uuid4()),sourceSystem="sheets",sourceKey="sample"+str(i),revision="r1",assessment={}) for i in range(22)]
        applied=[]
        response_loss=True
        def call(command):
            nonlocal response_loss
            if command["action"]=="resolveDesk":
                return [dict(idx=i,siteVersion=2,sourceEpoch="1",recordHash=None) for i,_ in enumerate(command["sources"])]
            if command["action"]=="saveDesk":
                changes=command["changes"]
                self.assertIsNone(changes[0]["expectedHash"])
                if changes[0]["sourceKey"]=="sample20" and response_loss:
                    response_loss=False
                    raise OSError()
                applied.extend(c["sourceKey"] for c in changes)
                return [dict(idx=i,hash="a"*64) for i,_ in enumerate(changes)]
            return [dict(idx=i,current=True,views=[dict(kind="intake",hasNote=False,hasQuestion=True,withheld=False)]) for i,_ in enumerate(command["sources"])]
        with tempfile.TemporaryDirectory() as root:
            receipt=Path(root)/"receipt"
            self.assertEqual(run("prepare",items,receipt,call),{"resolved":22})
            with self.assertRaises(OSError):
                run("apply",items,receipt,call)
            self.assertEqual(run("apply",items,receipt,call),{"committed":22})
            self.assertEqual(len(set(applied)),len(applied))
            self.assertEqual(run("verify",items,receipt,call,"sample-reader")["withQuestions"],22)
            with self.assertRaises(ValueError):
                run("apply",items[:-1],receipt,call)
