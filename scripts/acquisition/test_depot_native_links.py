from pathlib import Path
import json
import tempfile
import unittest

from production_ingest import document_policy, observe_document_links


class NativeLinkReconciliation(unittest.TestCase):
    def test_recapture_only_observes_locators_and_checks_partial_holds(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            directory = root/"production-ingest"
            directory.mkdir()
            key = directory/"runner.token"
            key.write_text("z"*48)
            key.chmod(0o600)
            rows = [{"sourceKey":f"sample:{i}", "revision":"r1", "sourceSystem":"sheets",
                     "sourceCell":"sheet A1", "locator":"https://example.org/plan.pdf",
                     "allowSharedProperty":True,"allowPageImages":True,"rightsBasis":"ignored"}
                    for i in range(13)]
            calls = []
            def post(token, head, payload):
                calls.append(payload)
                return {"observed":len(payload["records"])-1,"held":1}
            collect = lambda _: (rows,{"referencesWithURL":13})
            receipt = observe_document_links(root,"a"*40,observe=post,collect=collect)
            self.assertEqual(receipt,{"referencesWithURL":13,"submitted":11,"held":2})
            self.assertEqual([len(c["records"]) for c in calls],[12,1])
            for call in calls:
                self.assertEqual(call["action"],"observeLinks")
                for row in call["records"]:
                    self.assertEqual(set(row),{"sourceSystem","sourceKey","revision","sourceCell","locator"})
            with self.assertRaisesRegex(ValueError,"reconciliation"):
                observe_document_links(root,"a"*40,observe=lambda *args: {"observed":0,"held":0},collect=collect)

    def test_approved_scope_is_standing_and_empty_tracker_is_bound(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve(); folder=root/"production-ingest"; folder.mkdir()
            token=folder/"runner.token";token.write_text("t"*48);token.chmod(0o600)
            gen="a"*64
            run=root/"sheets"/"runs"/gen
            run.mkdir(parents=True)
            (root/"sheets"/"CURRENT").write_text(gen)
            book="syntheticBook123"
            def row(tab,label):
                return {"sourceSystem":"sheets","sourceKey":f"{book}:{tab}:ref:{label}","revision":"r1",
                        "sourceCell":f"https://docs.google.com/spreadsheets/d/{book}/edit#gid={tab}&range=B2"}
            a,b=row(12,"one"),row(34,"two")
            write=lambda p,items:p.write_text("".join(json.dumps(x)+"\n" for x in items))
            write(run/"import-records.jsonl",[dict(r,recordKind="lead") for r in (a,b)])
            write(run/"row-evidence.jsonl",[dict(r,role="candidate",row=2,sourceUrl=r["sourceCell"]) for r in (a,b)])
            records=[dict(a,origin="archive",archiveCell="archive",archiveEvidenceId="e",locator="https://drive.google.com/open?id=syntheticFileA"),
                     dict(a,origin="source",locator="https://example.org/original.pdf"),
                     dict(a,origin="source",locator="https://drive.google.com/drive/folders/syntheticFolder")]
            policy=root/"separate-policy.json"
            policy.write_text(json.dumps({"extractionGrants":[{"worksheet":f"{book}:{t}","sourceSystem":"sheets","rightsBasis":"Approved worksheet reader","allowPageImages":True} for t in (12,34)]}))
            policy.chmod(0o600)
            calls=[]
            def post(token,head,cmd):
                calls.append(cmd)
                if cmd["action"]=="setWorksheetPolicy":
                    return {"configured":1,"held":0}
                return {"observed":len(cmd["records"]),"held":0}
            stats=observe_document_links(root,"c"*40,observe=post,collect=lambda _:(records,{}),policy_path=policy)
            self.assertEqual(stats,{"submitted":3,"held":0,"worksheetPoliciesConfigured":2,"worksheetPoliciesHeld":0,"nativePolicySubmitted":1})
            self.assertEqual({c["nativeWorksheet"] for c in calls if c["action"]=="setWorksheetPolicy"},{book+":12",book+":34"})
            granted=[r for cmd in calls if cmd.get("nativePolicy") for r in cmd["records"]]
            self.assertEqual(len(granted),1)
            self.assertEqual(granted[0]["nativeWorksheet"],book+":12")
            self.assertEqual(granted[0]["rightsBasis"],"Approved worksheet reader")
            self.assertNotIn("allowPageImages",granted[0])
            self.assertNotIn("allowSharedProperty",granted[0])
            ordinary=[r for c in calls if c["action"]=="observeLinks" and not c.get("nativePolicy") for r in c["records"]]
            self.assertEqual(len(ordinary),2)
            self.assertTrue(all("rightsBasis" not in r for r in ordinary))
            calls.clear()
            self.assertEqual(stats,observe_document_links(root,"c"*40,observe=post,collect=lambda _:(list(reversed(records)),{}),policy_path=policy))
            policy.chmod(0o644)
            with self.assertRaises(ValueError):
                document_policy(root,policy)


if __name__ == "__main__":
    unittest.main()
