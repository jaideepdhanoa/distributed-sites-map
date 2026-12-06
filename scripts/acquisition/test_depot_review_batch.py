"""Synthetic pilot operator regressions. No remote, broker or production access."""
import copy
import hashlib
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4

import depot_review_batch as batch


def uid():
    return str(uuid4())


class Pilot(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.data = b"%PDF-1.7\nsynthetic independent original"
        self.sha = hashlib.sha256(self.data).hexdigest()
        self.job, self.first, self.second = uid(), uid(), uid()
        self.live = {"sourceSystem":"sheets","sourceKey":"example-row","siteId":uid(),"revision":"native-r1",
                     "siteName":"Example depot","market":"Sample","address":"8 Synthetic Road"}
        self.r = {"sourceSystem":"sheets","sourceKey":"example-row","sourceCell":"Example!C3",
                  "expectedSource":{"address":"8 Synthetic Road","market":"Sample"},"sourceDate":"2030-01-03",
                  "title":"Sample depot plan","matchBasis":"Address and offered suite match.","rightsBasis":"Authorized internal review.",
                  "locator":"https://example.test/flyer.pdf","reviewer":"Synthetic reviewer","originalSha256":self.sha,
                  "pages":[{"page":2,"rationale":"Source plan identifies the offered suite.",
                            "regions":[{"kind":"access","text":"Marked entrance","box":[0.1,0.1,0.3,0.4]}]}]}
        self.doc = {"jobId":self.job,"resultId":self.first,"siteId":self.live["siteId"],"revision":"native-r1",
                    "sha256":self.sha,"matchBasis":self.r["matchBasis"],"origin":"publisher","pages":[]}
        self.actions = []
        self.calls = []
        self.fail_after_write = False
        self.queued = False

    def download(self, job):
        self.assertEqual(job["locatorHash"],batch.digest(self.r["locator"].encode()))
        return self.data,"application/pdf"

    def origin(self, record, folder):
        return batch.check_original(record,folder,self.download,lambda data, pages: {str(n):[612,792] for n in pages})

    def prepare(self):
        return batch.prepared(self.r,self.live,self.root,self.origin)

    def call(self, req):
        self.actions.append(req["action"])
        if req["action"] == "resolve":
            self.assertEqual(req["sources"], [{"sourceSystem":"sheets","sourceKey":"example-row"}])
            return {"sources":[self.live]}
        if req["action"] == "register":
            record, = req["records"]
            self.assertEqual(record["revision"], self.live["revision"])
            self.assertFalse(record["allowPageImages"] or record["allowProject"] or record["allowSharedProperty"])
            return {"registered":1,"held":0,"ids":[self.job]}
        if req["action"] == "inspect":
            return {"documents":[] if self.queued else [copy.deepcopy(self.doc)]}
        self.assertEqual(req["action"],"reviewPages")
        self.assertEqual(req["jobId"],self.job)
        self.assertEqual(req["expectedResultId"],self.first)
        self.assertEqual(req["sha256"],self.sha)
        self.calls.append(copy.deepcopy(req))
        self.doc["pages"] = [{"page":p["page"],"width":p["width"],"height":p["height"],"reviewRationale":p["rationale"],"match":"matched",
                              "regions":[{**r,"basis":"reviewed"} for r in p["regions"]]} for p in req["pages"]]
        self.doc["resultId"] = self.second
        if self.fail_after_write:
            self.fail_after_write = False
            raise TimeoutError()
        return {"resultId":self.second,"replayed":len(self.calls)>1}

    def step(self, prepared, receipt, verify=False):
        return batch.advance(prepared,self.live,receipt,lambda:None,self.call,self.root,verify,self.origin)

    def test_exact_source_lookup_and_no_attestation_without_independent_bytes(self):
        self.assertEqual(batch.resolve(self.call,[self.r,self.r]),{batch.key(self.r):self.live})
        del self.r["originalSha256"]
        with self.assertRaisesRegex(batch.Hold,"independent_original_required"):
            self.prepare()
        file = self.root / "original"
        file.write_bytes(self.data)
        self.r["originalFile"] = file.name
        file.chmod(0o644)
        with self.assertRaisesRegex(batch.Hold,"input_permissions"):
            self.prepare()
        file.chmod(0o600)
        ready = self.prepare()
        self.assertEqual(ready["originalSha256"],self.sha)
        self.assertEqual(ready["expectedSource"]["revision"],"native-r1")
        self.assertNotIn("originalFile",ready)
        file.write_bytes(b"%PDF-1.7\nchanged")
        with self.assertRaisesRegex(batch.Hold,"original_checksum_changed"):
            self.prepare()
        self.assertEqual(self.actions,["resolve"])

    def test_recover_interrupted_attestation_and_exact_verification(self):
        ready = self.prepare()
        receipt = {}
        self.queued = True
        with self.assertRaisesRegex(batch.Hold,"no_current_extraction"):
            self.step(ready,receipt)
        self.assertEqual(receipt["jobId"],self.job)
        self.queued = False
        self.fail_after_write = True
        with self.assertRaises(TimeoutError):
            self.step(ready,receipt)
        self.assertEqual(receipt["expectedResultId"],self.first)
        self.assertEqual(self.step(ready,receipt),(1,1))
        self.assertEqual(self.calls[0],self.calls[1])
        self.assertEqual(self.actions.count("register"),1)
        self.assertEqual(self.step(ready,receipt,True),(1,1))
        self.doc["pages"][0]["regions"][0]["box"] = [0,0,1,1]
        with self.assertRaisesRegex(batch.Hold,"review_result_changed"):
            self.step(ready,receipt,True)
        self.assertEqual(self.actions.count("reviewPages"),2)

    def test_stale_source_bytes_result_and_premises_hold_without_attestation(self):
        ready = self.prepare()
        receipt = {}
        self.live["revision"] = "native-r2"
        with self.assertRaisesRegex(batch.Hold,"source_changed"):
            self.step(ready,receipt)
        self.live["revision"] = "native-r1"
        self.live["address"] = "99 Another Street"
        with self.assertRaisesRegex(batch.Hold,"premises_changed"):
            self.step(ready,receipt)
        self.live["address"] = ready["expectedSource"]["address"]
        self.data += b"changed"
        with self.assertRaisesRegex(batch.Hold,"original_checksum_changed"):
            self.step(ready,receipt)
        self.assertFalse(self.actions)
        self.data = self.data[:-7]
        self.doc["sha256"] = "0"*64
        with self.assertRaisesRegex(batch.Hold,"extraction_checksum_changed"):
            self.step(ready,receipt)
        self.assertNotIn("reviewPages",self.actions)

    def test_prepare_and_outputs_preserve_source_limits_and_permissions(self):
        self.r["allowSharedProperty"] = True
        with self.assertRaisesRegex(batch.Hold,"unrequested_grant"):
            self.prepare()
        del self.r["allowSharedProperty"]
        target = self.root/"receipt"
        batch.atomic_private(target,{"version":1})
        self.assertEqual(target.stat().st_mode & 0o777,0o600)
        alias = self.root/"symlink"
        alias.symlink_to(target)
        with self.assertRaisesRegex(batch.Hold,"output_permissions"):
            batch.atomic_private(alias,{"bad":True})
        prepared = self.prepare()
        self.assertEqual(prepared["pages"][0]["width"],612)
        self.r["pages"][0]["height"] = 999
        with self.assertRaisesRegex(batch.Hold,"page_dimension_changed"):
            self.prepare()
