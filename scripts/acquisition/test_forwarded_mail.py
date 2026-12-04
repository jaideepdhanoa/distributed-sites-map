from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from forwarded_mail import admit,make_records,status


class TestForwardedMail(unittest.TestCase):
    def setUp(self):
        self.root=TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.path=Path(self.root.name)
        self.cfg={"mailbox":"owner@example.test","acceptedLabelId":"approved","startEpoch":0}
        self.p={"profileEmail":self.cfg["mailbox"],"messageId":"message-a","threadId":"thread-a","receivedAt":"2026-01-05T16:00:00Z",
                "labelIds":["approved"], "classification":"confirmed", "items":[{"kind":"lead","location":"body/option-1",
                "siteName":"Test Yard","address":"9 Test Rd","market":"Sample","evidence":"Forwarded listing for 9 Test Rd, offered for lease."}]}

    def test_private_selection_and_sender_independence(self):
        for changes in [{"profileEmail":"other@example.test"},{"classification":"ambiguous"},{"labelIds":["all-mail"]}]:
            with self.assertRaises(ValueError): make_records(self.cfg,{**self.p,**changes})
        first=make_records(self.cfg,{**self.p,"from":"arbitrary@example.test","unrelated":"do not persist this sentence"})
        self.assertNotIn("do not persist",str(first))
        self.assertEqual(first[0]["recordKind"],"lead")

    def test_property_evidence_and_multiple_options(self):
        with self.assertRaises(ValueError):
            make_records(self.cfg,{**self.p,"items":[{**self.p["items"][0],"address":"invented address"}]})
        with self.assertRaises(ValueError):
            make_records(self.cfg,{**self.p,"items":[{**self.p["items"][0],"propertyReference":"invented parcel ID"}]})
        held={"kind":"unresolved","location":"attachment-2/page-3","siteName":"Review offered parcel", "evidence":"Two sites are offered in the attached floor plan.",
              "reviewReason":"Unclear boundary for the second option."}
        result=make_records(self.cfg,{**self.p,"items":[self.p["items"][0],held]})
        self.assertEqual([row["recordKind"] for row in result],["lead","unresolved"])
        self.assertNotEqual(result[0]["sourceKey"],result[1]["sourceKey"])

    def test_retry_survives_partial_and_ignores_regenerated_summary(self):
        first=admit(self.path,self.cfg,self.p)
        self.assertFalse(first["alreadyStaged"])
        original=list((self.path/"records").glob("*.json"))[0].read_bytes()
        next((self.path/"admitted").glob("*.json")).unlink()
        self.p["items"][0]["evidence"]+=" Some new model wording."
        admit(self.path,self.cfg,self.p)
        self.assertEqual([f.read_bytes() for f in (self.path/"records").glob("*.json")],[original])
        self.assertTrue(admit(self.path,self.cfg,self.p)["alreadyStaged"])
        self.assertEqual(status(self.path,self.cfg,["message-a","new"])["unadmittedIds"],["new"])
