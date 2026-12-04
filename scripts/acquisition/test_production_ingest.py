import secrets
import tempfile
import unittest
from pathlib import Path

from production_ingest import execute


class ProductionImportTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name).resolve()
        self.state = self.root / "production-ingest"
        self.state.mkdir(mode=0o700)
        token = self.state / "runner.token"
        token.write_text(secrets.token_urlsafe(64))
        token.chmod(0o600)
        self.head = "a" * 40
        self.manifest = {"packetHash": "b" * 64}
        self.packet = {
            "generations": [[{"revision":"initial"}], [{"revision":"updated"}]],
            "verifySources": [{"current": False}, {"current":True}],
            "archive": [{"kind":"regional-archive"}],
            "summaries": [{"summary":None}],
        }

    def test_apply_records_order_keys_and_verified_receipt(self):
        writes = []
        def server(token, head, payload=None, idem=None):
            if payload is None:
                return {"environment":"production", "release":self.head}
            if payload.get("action") == "verify":
                return {"verified":len(payload["records"])}
            writes.append((payload,idem))
            return {"imported":len(payload["records"])}
        receipt = execute("apply",self.root,self.head,self.packet,self.manifest,server)
        self.assertEqual(receipt["verified"],{"sources":2,"archive":1,"summaries":1})
        self.assertEqual([item[0]["records"][0].get("revision") for item in writes[:2]],["initial","updated"])
        self.assertEqual([item[0].get("action") for item in writes[2:]],["archive","summaries"])
        keys = [row[1] for row in writes]
        writes.clear()
        execute("apply",self.root,self.head,self.packet,self.manifest,server)
        self.assertEqual(keys,[row[1] for row in writes])
        self.assertEqual(len(list((self.state/"runs").glob("*.json"))),1)

    def test_unknown_release_and_unverified_counts_never_write_success_receipt(self):
        with self.assertRaises(ValueError):
            execute("apply",self.root,self.head,self.packet,self.manifest,
                    lambda *args: {"environment":"preview","release":self.head})
        def mismatch(token, head, payload=None, idem=None):
            return {"environment":"production","release":self.head} if payload is None else {"verified":0}
        with self.assertRaises(ValueError):
            execute("verify",self.root,self.head,self.packet,self.manifest,mismatch)
        self.assertFalse((self.state/"runs").exists())
