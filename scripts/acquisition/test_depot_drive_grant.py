import copy
from datetime import datetime, timezone
import hashlib
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4
from depot_drive_grant import apply, PRIVATE_REASON, validate

class NamedDriveGrant(unittest.TestCase):
    def setUp(self):
        self.now = datetime.now(timezone.utc)
        self.data = b"The offered loading court is on the survey."
        self.sha = hashlib.sha256(self.data).hexdigest()
        self.id = "fictional_drive_file"
        self.locator = "https://drive.google.com/file/d/" + self.id + "/view"
        self.source = dict(sourceSystem="sheets", sourceKey="example:0:row2", revision="sample",
                           sourceCell="synthetic worksheet", locatorHash=hashlib.sha256(self.locator.encode()).hexdigest())
        meta = dict(id=self.id, version="7", mimeType="text/plain", size=str(len(self.data)),
                    sha256Checksum=self.sha, trashed=False, capabilities={"canDownload":True})
        instant = self.now.isoformat().replace("+00:00","Z")
        self.proof = dict(source=self.source, locator=self.locator, before=meta, after=copy.deepcopy(meta), beforeAt=instant,
                          afterAt=instant, expectedReader="reader@example.test", user={"emailAddress":"reader@example.test",
                          "permissionId":"fictional_permission"})
        self.job = dict(**self.source, jobId=str(uuid4()), leaseToken=str(uuid4()), accessMode="registered", rightsBasis="Team source record",
                        locator=self.locator)
        self.calls = []

    def call(self, cmd):
        self.calls.append(cmd)
        if cmd["action"] == "sourceProgress":
            return {"documents":[{"jobId":self.job["jobId"],"hasRightsBasis":True,"eligibleForNamedReader":True,"rightsHeld":False,"status":"unavailable","attempts":2}]}
        if cmd["action"] == "retrySources":
            return {"jobIds":[self.job["jobId"]]}
        if cmd["action"] == "claim":
            return {"jobs":[self.job]}
        self.assertEqual(cmd["action"],"completeDriveGrant")
        return {"completed":1}

    def parse(self, job, source_bytes):
        self.assertFalse(job["allowPageImages"])
        self.assertEqual(source_bytes,(self.data,"text/plain"))
        return {"status":"extracted","sha256":self.sha,"pages":[{"example":"private fact"}]}

    def test_named_reader_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"receipt"
            self.assertEqual(apply(self.proof,self.data,self.call,path,self.now.timestamp(),self.parse),"completed")
            self.assertEqual(self.calls[-1]["result"],{"status":"needs_review","reason":PRIVATE_REASON,"pages":[]})
            self.assertEqual(apply(self.proof,self.data,self.call,path,self.now.timestamp(),self.parse),"already-completed")
            self.assertEqual(len(self.calls),4)

    def test_file_specific_permission(self):
        self.proof["internalFactsPermission"]={"basis":"Factual reuse for this internal group","reference":"Synthetic owner letter","sha256":self.sha}
        with tempfile.TemporaryDirectory() as tmp:
            apply(self.proof,self.data,self.call,Path(tmp)/"receipt",self.now.timestamp(),self.parse)
            self.assertEqual(self.calls[-1]["result"]["status"],"extracted")

    def test_invalid_before_any_job_mutation(self):
        for edits in ({"id":"another_file"},{"sha256Checksum":"a"*64},{"size":"1111"},{"version":"8"},{"trashed":True},
                      {"capabilities":{"canDownload":False}},{"mimeType":"application/vnd.google-apps.document"}):
            proof = copy.deepcopy(self.proof)
            proof["after"].update(edits)
            with self.subTest(edits=edits), self.assertRaises(ValueError):
                validate(proof,self.data,self.now.timestamp())
        for edits in ({"expectedReader":"different@example.test"},{"beforeAt":"2001-01-01T00:00:00Z"},
                      {"internalFactsPermission":{"sha256":"0"*64,"basis":"Other file","reference":"Other file"}}):
            with self.assertRaises(ValueError):
                validate({**self.proof,**edits},self.data,self.now.timestamp())
        with self.assertRaises(ValueError):
            validate(self.proof,self.data+b"x",self.now.timestamp())
