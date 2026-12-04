import json
import tempfile
import unittest
from pathlib import Path
from sheets_capture import capture, compact_grid
from sheets_stage import stage


class SheetsTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.book="synthetic-sheet"
        self.headers=["Site ID","Address","Site Type","Status","Power","Calculated price"]
        self.current=self.write(0,"Current","regional-current", [
            self.headers,["A1","1 Example Rd","Parking","Dropped","", "$0"],
            ["A2","2 Example Rd","Service","Hold","Unknown","$4"],[None,None,None,None,None,"$0"]])
        self.archive=self.write(1,"Archive","regional-archive",[["Address","Status"],["1 Example Rd","Surveyed"]])
        self.rag=self.write(2,"Change Log","rag",[["Changed At","Site","Column","Old","New"],["date","A","Status","Open","Signed"]])
        self.register=self.root/"source-register.json"
        self.register.write_text(json.dumps({"sources":[{"id":self.book,"name":"Synthetic test",
            "role":"regional","availability":"in-scope","market":"Example","url":"https://example.org",
            "tabs":[{"id":n,"kind":k} for n,k in ((0,"regional-current"),(1,"regional-archive"),(2,"rag"))]}]}))
    def write(self,gid,name,kind,values):
        path=self.root/"raw"/self.book/f"{gid}.json"
        path.parent.mkdir(parents=True,exist_ok=True)
        block={"range":name+"!A1:F10","values":values}
        if gid==0:
            block.update(formulas=[None,[None,None,None,None,None,"=1+0"]],
                         cellData={"B2":{"hyperlink":"https://example.org/map"}})
        path.write_text(json.dumps({"spreadsheetId":self.book,"sheetId":gid,"title":"Example",
            "sheetTitle":name,"kind":kind,"sheetUrl":"https://example.org/#gid="+str(gid),
            "sourceModifiedAt":"2026-01-01T00:00:00Z","capturedAt":"2026-01-02T00:00:00Z","ranges":[block]}))
        return path
    def latest(self,name):
        run=(self.root/"CURRENT").read_text().strip()
        return [json.loads(line) for line in (self.root/"runs"/run/name).read_text().splitlines()]
    def test_capture_stage_replay_and_history(self):
        count=stage(self.root,self.register)
        self.assertEqual((count["importCandidates"],count["archiveRows"],count["ragChangeEvents"]),(2,1,1))
        self.assertEqual(count["historyReconciliation"],{"unique-address-match":1})
        records=self.latest("import-records.jsonl")
        self.assertEqual(records[0]["facts"]["Status"],"Dropped")
        self.assertNotIn("Calculated price",records[0]["facts"])
        self.assertNotIn("Power",records[0]["facts"])
        self.assertEqual(records[1]["facts"]["Power"],"Unknown")
        self.assertEqual(self.latest("row-evidence.jsonl")[0]["cells"]["B"]["hyperlink"],"https://example.org/map")
        pointer=(self.root/"CURRENT").read_text()
        self.assertEqual(stage(self.root,self.register),count)
        self.assertEqual((self.root/"CURRENT").read_text(),pointer)
        self.current.unlink()
        with self.assertRaisesRegex(ValueError,"Incomplete"):
            stage(self.root,self.register)
        self.assertEqual((self.root/"CURRENT").read_text(),pointer)
    def test_source_sort_doesnt_change_revision_with_native_id(self):
        # A real sort moves cell links/formulas with each row, retaining stable native identity.
        stage(self.root,self.register)
        old=self.latest("import-records.jsonl")
        raw=json.loads(self.current.read_text());block=raw["ranges"][0]
        block["values"][1:3]=reversed(block["values"][1:3]);block["formulas"].insert(1,None)
        block["cellData"]["B3"]=block["cellData"].pop("B2")
        self.current.write_text(json.dumps(raw))
        stage(self.root,self.register)
        new=self.latest("import-records.jsonl")
        self.assertEqual([(r["sourceKey"],r["revision"]) for r in old],[(r["sourceKey"],r["revision"]) for r in reversed(new)])
        self.assertEqual(self.latest("source-changes.jsonl"),[])
    def test_duplicate_key_quarantines_all_ambiguous_rows(self):
        raw=json.loads(self.current.read_text());raw["ranges"][0]["values"][2][0]="A1"
        self.current.write_text(json.dumps(raw))
        result=stage(self.root,self.register)
        self.assertEqual(result["importCandidates"],0)
        self.assertEqual(result["exceptions"]["duplicate-candidate-key"],2)
    def test_compact_keeps_formula_error_note_and_cell_links(self):
        block=compact_grid({"rowData":[{"values":[{"formattedValue":"#REF!","userEnteredValue":{"formulaValue":"=A2"},
            "effectiveValue":{"errorValue":{"type":"REF"}}, "hyperlink":"https://example.org","note":"source"}]}]})
        self.assertEqual(block["formulas"],[["=A2"]])
        self.assertEqual(block["cellData"]["A1"]["effectiveValue"]["errorValue"]["type"],"REF")
    def test_partial_capture_never_replaces_active_baseline(self):
        (self.root/"RAW_CURRENT").write_text("a"*32)
        def mock(url,token,query):
            if "modifiedTime" in query["fields"]: return {"modifiedTime":"some-time"}
            return {"properties":{"title":"Sample"},"sheets":[]}
        with self.assertRaisesRegex(ValueError,"disappeared"): capture(self.root,"unused",mock)
        self.assertEqual((self.root/"RAW_CURRENT").read_text(),"a"*32)
    def test_capture_checks_account_before_reading_registered_files(self):
        reg=json.loads(self.register.read_text())
        reg["account"]="operator@example.org"
        self.register.write_text(json.dumps(reg))
        calls=[]
        def mock(url,token,query):
            calls.append(url)
            return {"user":{"emailAddress":"different@example.org"}}
        with self.assertRaisesRegex(ValueError,"account"):
            capture(self.root,"unused",mock)
        self.assertEqual(calls,["https://www.googleapis.com/drive/v3/about"])


if __name__=="__main__":unittest.main()
