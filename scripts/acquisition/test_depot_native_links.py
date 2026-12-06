from pathlib import Path
import tempfile
import unittest

from production_ingest import observe_document_links


class NativeLinkReconciliation(unittest.TestCase):
    def test_embedded_link_and_chip_travel_with_the_normal_private_queue_packet(self):
        from sheets_stage import document_link_facts
        fields = {"Flyer / Links":"brochure", "Site plan":"Plan", "Map":"Map"}
        cells = {"A":{"textFormatRuns":[{"format":{"link":{"uri":"https://example.org/flyer.pdf"}}}]},
                 "B":{"chipRuns":[{"chip":{"richLinkProperties":{"uri":"https://example.org/drawing.pdf"}}}]},
                 "C":{"hyperlink":"https://example.org/map"}}
        facts = document_link_facts(list(fields), {"fields":fields, "cells":cells})
        self.assertEqual(set(facts.values()), {"https://example.org/flyer.pdf","https://example.org/drawing.pdf"})
        fields["Flyer / Links"] = "https://example.org/flyer.pdf"
        self.assertEqual(list(document_link_facts(list(fields), {"fields":fields, "cells":cells}).values()), ["https://example.org/drawing.pdf"])

    def test_recapture_only_observes_locators_and_checks_partial_holds(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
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

if __name__ == "__main__":
    unittest.main()
