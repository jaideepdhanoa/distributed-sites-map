"""Synthetic network, extraction, geometry and source binding regression checks."""
import hashlib
import json
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from PIL import Image

import depot_document_extract as extract
import depot_document_register as register
import depot_document_worker as worker


def pdf_bytes(pages, raster_pages=()):
    streams = []
    for number,lines in enumerate(pages,1):
        text = "BT /F1 13 Tf 40 740 Td 18 TL "
        for line in lines:
            safe = line.replace("\\","\\\\").replace("(","\\(").replace(")","\\)")
            text += "(" + safe + ") Tj T* "
        graphic = ""
        if number in raster_pages:
            graphic = (" q 460 0 0 550 70 120 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID "
                       "ffffff000000ffffff000000> EI Q ")
        streams.append((text + "ET" + graphic).encode())
    ids = [4+i*2 for i in range(len(streams))]
    kids = " ".join(f"{i} 0 R" for i in ids)
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>",
               f"<< /Type /Pages /Count {len(ids)} /Kids [{kids}] >>".encode(),
               b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    for n,stream in zip(ids,streams):
        objects.extend([f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {n+1} 0 R >>".encode(),
                        f"<< /Length {len(stream)} >>\nstream\n".encode()+stream+b"\nendstream"])
    output=bytearray(b"%PDF-1.4\n")
    offsets=[0]
    for n,obj in enumerate(objects,1):
        offsets.append(len(output))
        output.extend(f"{n} 0 obj\n".encode()+obj+b"\nendobj\n")
    xref=len(output)
    output.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for off in offsets[1:]:
        output.extend(f"{off:010d} 00000 n \n".encode())
    output.extend(f"trailer << /Root 1 0 R /Size {len(offsets)} >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(output)


JOB = dict(address="123 Example Road, Sample City, ZZ 00000", market="Sample City", premises="123 Example Rd",
           rightsBasis="Internal sample review", allowPageImages=False)
IDENTITY = ["123 Example Rd", "Sample City", "Source-reported property information"]
SAMPLE = pdf_bytes([IDENTITY + ["Parking: 17 spaces","Power: 480 V"], IDENTITY + ["40 Other Street","Docks: 4"]])


def register_locator(job, url):
    return dict(job,locator=url,locatorHash=hashlib.sha256(url.encode()).hexdigest())


class Documents(unittest.TestCase):
    def test_pdf_same_page_scope_and_reproduction_rights(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base/"original").write_bytes(SAMPLE)
            result = extract.extract(base,"application/pdf",JOB)
            self.assertEqual(result["status"],"extracted")
            self.assertEqual(result["pageCount"],2)
            self.assertEqual([p["page"] for p in result["pages"] if p["match"]=="matched"],[1])
            self.assertEqual(result["pages"][1]["regions"],[])
            self.assertNotIn("image",result["pages"][1])
            page = result["pages"][0]
            self.assertEqual({r["kind"] for r in page["regions"]},{"identity","parking","power"})
            self.assertNotIn("image",page)
            for item in page["regions"]:
                x0,y0,x1,y1 = item["box"]
                self.assertTrue(0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1)
            pg = extract.extract(base,"application/pdf",{**JOB,"allowPageImages":True})["pages"][0]
            self.assertEqual(pg["image"]["mimeType"],"image/jpeg")

    def test_layout_annotations_keep_their_page_and_passage(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base/"original").write_bytes(pdf_bytes([
                IDENTITY + ["Site plan", "Drawing scale 1:400", "Design vehicle wheelbase 3 m"],
                ["Locator only", "Drawing scale 1:500", "Other premises"]]))
            pages = extract.extract(base,"application/pdf",JOB)["pages"]
            found = {r["text"]:r["kind"] for r in pages[0]["regions"]}
            self.assertEqual(found["Drawing scale 1:400"], "plan")
            self.assertEqual(found["Design vehicle wheelbase 3 m"], "access")
            self.assertEqual(pages[1]["regions"], [])
            self.assertNotIn("image",pages[0])

    def test_geometry_internal_only_and_relevant_plan(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base/"original").write_bytes(pdf_bytes([
                IDENTITY + ["Site plan"],
                IDENTITY + ["Site plan","Regional map"],
                ["Site plan","Unrelated property","Sample City"]]))
            region={"kind":"parking","text":"Striped row candidate","box":[.1,.2,.4,.5]}
            with patch.object(extract,"geometry",return_value=[region]) as detect:
                pages = extract.extract(base,"application/pdf",JOB)["pages"]
            self.assertEqual(detect.call_count,1)
            pdf_page,img = detect.call_args.args
            self.assertIsNotNone(pdf_page)
            self.assertIsInstance(img,Image.Image)
            self.assertEqual(pages[0]["regions"][1],region)
            self.assertTrue(all("image" not in p for p in pages))
            self.assertEqual([p["page"] for p in pages if p["match"]=="matched"],[1,2])
            self.assertEqual(pages[2]["match"],"unresolved")

    def test_image_and_formfeed_text_matching(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp)
            Image.new("RGB",(700,500),"white").save(base/"original",format="PNG")
            receipt=[(t,[0,i*.1,1,(i+1)*.1]) for i,t in enumerate(IDENTITY+["Floor plan"])]
            with patch.object(extract,"ocr",return_value=receipt),patch.object(extract,"geometry",return_value=[]) as geometry:
                p=extract.extract(base,"image/png",JOB)["pages"][0]
            self.assertEqual(p["source"],"ocr")
            self.assertIsNone(geometry.call_args.args[0])
            (base/"original").write_text("123 Example Rd\nSample City\nSuite 14\nDrive-in doors\f123 Example Rd\nSample City\nSuite 16")
            res=extract.extract(base,"text/plain",{**JOB,"premises":"123 Example Rd · Suite 14"})
            self.assertEqual([p["page"] for p in res["pages"] if p["match"]=="matched"],[1])
            self.assertFalse(extract.scope([("123 Example Road",[0,0,1,1])],JOB) is not None)

    def test_hybrid_drawing_merges_same_page_ocr_despite_native_footer(self):
        footer=["Prepared for the original property review and leasing inquiry"]
        drawing=[("123 Example Rd",[.12,.20,.40,.24]),("Sample City",[.13,.26,.38,.29]),
                 ("SITE PLAN",[.13,.32,.60,.36]),("Parking 17 spaces",[.20,.5,.70,.54])]
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            (root/"original").write_bytes(pdf_bytes([footer,footer+["Regional map"]],raster_pages=(1,2)))
            with patch.object(extract,"ocr",return_value=drawing) as scan,patch.object(extract,"geometry",return_value=[]) as visual:
                result=extract.extract(root,"application/pdf",JOB)
            self.assertEqual(scan.call_count,1)
            self.assertEqual(visual.call_count,1)
            self.assertEqual([(p["match"],p["source"]) for p in result["pages"]],[("matched","ocr"),("unresolved","text")])
            self.assertTrue(any(r["kind"]=="parking" for r in result["pages"][0]["regions"]))
            self.assertNotIn("image",result["pages"][0])

    def test_final_page_rights_hold_and_ordinary_copyright(self):
        restriction=["This memorandum may not be used, disclosed, or copied", "without the prior written consent of the publisher."]
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for final_page,held in ((restriction,True),(["Copyright 2026. All rights reserved. Original publication."],False),
                                   (["Loading after midnight is prohibited without written permission from the landlord."],False)):
                (root/"original").write_bytes(pdf_bytes([IDENTITY+["Parking 17 spaces"],final_page]))
                result=extract.extract(root,"application/pdf",{**JOB,"allowPageImages":True})
                if held:
                    self.assertEqual(result,{"status":"needs_review","reason":extract.RIGHTS_HOLD,"pageCount":2,"pages":[]})
                else:
                    self.assertEqual(result["status"],"extracted")
            (root/"original").write_bytes(pdf_bytes([IDENTITY+["Parking 17 spaces"],restriction]))
            approved=extract.extract(root,"application/pdf",{**JOB,"allowRestrictedFacts":True,"allowPageImages":False})
            self.assertEqual(approved["status"],"extracted")
            self.assertNotIn("image",approved["pages"][0])
            (root/"original").write_text("\n".join(IDENTITY)+"\f"+"\n".join(restriction))
            self.assertEqual(extract.extract(root,"text/plain",JOB)["reason"],extract.RIGHTS_HOLD)

    def test_written_consent_is_digest_bound_and_never_grants_previews(self):
        good=hashlib.sha256(SAMPLE).hexdigest()
        for grant,expected in (({},False),({"sha256":"0"*64,"basis":"Fixture","reference":"Attestation"},False),
                               ({"sha256":good,"basis":"Fixture","reference":"Attestation"},True)):
            def parser(args,**kwargs):
                root=Path(args[-2])
                meta=json.loads((root/"meta").read_text())
                self.assertEqual(meta["allowRestrictedFacts"],expected)
                self.assertEqual(meta["allowPageImages"],not expected)
                (root/"result").write_text('{"status":"needs_review","pages":[],"pageCount":2}')
                return type("Result",(),{"returncode":0})()
            with patch.object(worker,"download",return_value=(SAMPLE,"application/pdf")),patch.object(worker.subprocess,"run",side_effect=parser):
                result=worker.analyze({**JOB,"accessMode":"registered","allowPageImages":True,"writtenConsent":grant})
                self.assertEqual(result.get("sha256"),good)

    def test_contact_block_cannot_prove_the_subject_address(self):
        box=lambda y:[.1,y,.6,y+.02]
        contact=[("Broker office",box(.59)),("123 Example Rd",box(.62)),("Sample City",box(.66))]
        self.assertIsNone(extract.scope(contact,JOB))
        subject=[("Property address",box(.10)),("123 Example Rd",box(.14)),("Sample City",box(.18))]
        different=[("Broker office",box(.59)),("41 Another Road",box(.63))]
        self.assertEqual(extract.scope(subject+different,JOB),1)
        different[0]=("List of locations",box(.59))
        self.assertIsNone(extract.scope(subject+different,JOB))
        self.assertEqual(extract.scope(contact+[("Property address",box(.68)),("123 Example Rd",box(.71)),("Sample City",box(.74))],JOB),4)

    def test_untrusted_parser_has_no_credentials(self):
        job={**JOB,"accessMode":"public-source","allowPageImages":True}
        def child(args, **kwargs):
            self.assertNotIn("DEPOT_DOCUMENT_TOKEN",kwargs["env"])
            self.assertNotIn("GOOGLE_SERVICE_ACCOUNT_JSON",kwargs["env"])
            self.assertNotIn("HTTPS_PROXY",kwargs["env"])
            root=Path(args[-2])
            meta=json.loads((root/"meta").read_text())
            self.assertFalse(meta["allowPageImages"])
            (root/"result").write_text('{"status":"extracted","pages":[],"pageCount":1}')
            return type("Result",(),{"returncode":0})()
        with patch.dict(os.environ,{"DEPOT_DOCUMENT_TOKEN":"fiction","GOOGLE_SERVICE_ACCOUNT_JSON":"fiction"}), \
                patch.object(worker,"download",return_value=(SAMPLE,"application/pdf")), \
                patch.object(worker.subprocess,"run",side_effect=child):
            result=worker.analyze(job)
        self.assertFalse(result["allowPageImages"])
        self.assertEqual(len(result["sha256"]),64)

    def test_registered_publisher_pin_reads_only_its_exact_pdf_without_redirect_or_credentials(self):
        url = "https://publisher.example/exact.pdf"
        job = register_locator({**JOB, "accessMode": "registered", "permittedPublisherFile": True}, url)
        with patch.object(worker, "public_request", return_value=(SAMPLE, "application/pdf")) as fetch:
            self.assertEqual(worker.download(job), (SAMPLE, "application/pdf"))
            fetch.assert_called_once_with(url, {"publisher.example"}, redirect=False)
        with patch.object(worker, "public_request", return_value=(b"<html>fixture</html>", "text/html")):
            with self.assertRaisesRegex(worker.Receipt, "did not return a PDF"):
                worker.download(job)
        with patch.object(worker, "public_request", side_effect=AssertionError("No credential or network request permitted")):
            for invalid in ("https://publisher.example/share", url + "?token=sample", url + "#page=1"):
                with self.assertRaises(worker.Receipt):
                    worker.download(register_locator(job, invalid))

    def test_named_municipal_attachment_requires_numerical_item_and_file_on_government_host(self):
        url = "https://sample.gov/AgendaCenter/ViewFile/Item/12?fileID=34"
        base = {**JOB, "accessMode": "registered", "permittedPublisherFile": True}
        with patch.object(worker, "public_request", return_value=(SAMPLE, "application/pdf")) as fetch:
            self.assertEqual(worker.download(register_locator(base, url)), (SAMPLE, "application/pdf"))
            fetch.assert_called_once_with(url, {"sample.gov"}, redirect=False)
        with patch.object(worker, "public_request", side_effect=AssertionError("unexpected transport")):
            for invalid in (url.replace(".gov/",".example/"), url + "&token=x", url + "&fileID=56",
                            url + "#page=1", url.replace("fileID=34", "fileID=all"), url.replace("/12?", "/all?")):
                with self.subTest(invalid=invalid), self.assertRaises(worker.Receipt):
                    worker.download(register_locator(base, invalid))

    def test_municipal_attestation_pins_an_exact_edition_on_another_tld(self):
        url = "https://town.example/AgendaCenter/ViewFile/Item/12?fileID=34"
        sha = worker.hashlib.sha256(SAMPLE).hexdigest()
        job = register_locator({**JOB, "accessMode": "registered", "permittedPublisherFile": True, "permittedMunicipalSha256":sha}, url)
        with patch.object(worker, "public_request", return_value=(SAMPLE, "application/pdf")) as fetch:
            self.assertEqual(worker.download(job), (SAMPLE, "application/pdf"))
            fetch.assert_called_once_with(url, {"town.example"}, redirect=False)
        with patch.object(worker, "public_request", return_value=(SAMPLE+b"changed", "application/pdf")):
            with self.assertRaisesRegex(worker.Receipt, "differs from the reviewed edition"):
                worker.download(job)
        with patch.object(worker, "public_request", side_effect=AssertionError("unexpected transport")):
            for invalid in (url+"&other=1", url.replace("fileID=34","fileID=all")):
                with self.subTest(invalid=invalid), self.assertRaises(worker.Receipt):
                    worker.download(register_locator(job, invalid))

    def test_source_network_boundaries(self):
        for url in ("http://example.org/a", "https://example.org:444/a", "https://u:p@example.org/a",
                    "https://127.0.0.1/a","https://example.org:bogus/a","https://example.org/a\nb"):
            with self.subTest(url=url),self.assertRaises(worker.Receipt):
                worker.split_target(url)
        with patch.object(socket,"getaddrinfo",return_value=[(2,1,6,"",("127.0.0.1",443))]),self.assertRaises(worker.Receipt):
            worker.public_request("https://example.org/p",{"example.org"})
        with patch.object(worker,"drive_token",side_effect=AssertionError("Credential issued to public job")):
            for mode in ("public-source","unknown"):
                with self.assertRaises(worker.Receipt):
                    worker.download(register_locator({**JOB,"accessMode":mode},"https://drive.google.com/open?id=syntheticfile"))
        with self.assertRaises(worker.Receipt):
            worker.sniff(b"<!doctype html><form>login</form>","text/plain")
        with self.assertRaises(worker.Receipt):
            worker.sniff(b"fake","application/pdf")
        self.assertEqual(worker.sniff(SAMPLE,"application/octet-stream"),"application/pdf")

    def test_multitenant_paths_and_locator_integrity(self):
        for path,expected in (("/realnex.production/ListingAttachment/f.pdf",True),("/other/f.pdf",False),
                              ("/realnex.production/ListingAttachment/%2e%2e/%2e%2e/evil",False),
                              ("/realnex.production/ListingAttachment/a?other=true",False)):
            u,host=worker.split_target("https://s3.amazonaws.com"+path)
            self.assertEqual(worker.tenant_path_ok(u,host),expected)
        for bucket, expected in (("agents-society-assets-files",True),("unrelated-bucket",False)):
            u,host=worker.split_target("https://s3-eu-west-1.amazonaws.com/"+bucket+"/fixture.pdf")
            self.assertEqual(worker.tenant_path_ok(u,host),expected)
        job=register_locator({**JOB,"accessMode":"registered"},"https://example.org/a")
        job["locator"]="https://example.org/b"
        with patch.object(worker,"public_request",side_effect=AssertionError("Network reached")),self.assertRaises(worker.Receipt):
            worker.download(job)

    def test_listing_resolves_only_the_single_stable_original_and_records_its_citation(self):
        landing = "https://publisher.example/offers/123"
        final = "https://publisher.example/current/123/"
        original = "https://publisher.example/current/123/flyer.pdf"
        html = b'<a href="/privacy.pdf">Privacy policy</a><a href="flyer.pdf"><span>Property brochure</span></a>'
        job = register_locator({**JOB, "accessMode": "public-source"}, landing)
        with patch.dict(os.environ, {"DEPOT_DOCUMENT_PUBLISHER_HOSTS": "publisher.example"}), \
                patch.object(worker, "public_request", side_effect=[(html, "text/html", final), (SAMPLE, "application/pdf")]) as read:
            result = worker.analyze(job)
        self.assertEqual(result["status"], "extracted")
        self.assertEqual(result["pages"][0]["originalUrl"], original)
        self.assertEqual(result["sha256"], hashlib.sha256(SAMPLE).hexdigest())
        self.assertEqual([call.args[0] for call in read.call_args_list], [landing, original])
        self.assertFalse(result["allowPageImages"])

    def test_listing_ambiguity_access_and_rights_stop_before_child_request(self):
        landing = "https://publisher.example/offers/123"
        for mode, html, reason in (
            ("registered", b'<a href="/flyer.pdf">Brochure</a>', "own access basis"),
            ("public-source", b'<a href="/a.pdf">Brochure</a><a href="/b.pdf">Floor plan</a>', "multiple documents"),
            ("public-source", b'<a href="https://other.example/packet.pdf">Brochure</a>', "outside the configured"),
            ("public-source", b'<a href="/flyer.pdf?temporary=private">Download</a>', "stable, direct"),
            ("public-source", b'<input type="password"><a href="/flyer.pdf">Download</a>', "sign-in"),
            ("public-source", b'<p>This material may not be copied without prior written consent.</p><a href="/flyer.pdf">Download</a>', "restricts use"),
            ("public-source", b'<script>var url="/flyer.pdf"</script><a href="/privacy.pdf">Privacy policy</a>', "no explicit"),
        ):
            job = register_locator({**JOB, "accessMode": mode}, landing)
            with self.subTest(reason=reason), patch.dict(os.environ, {"DEPOT_DOCUMENT_PUBLISHER_HOSTS": "publisher.example"}), \
                    patch.object(worker, "public_request", return_value=(html, "text/html", landing)) as read:
                result = worker.analyze(job)
                self.assertEqual(result["status"], "needs_review")
                self.assertIn(reason, result["reason"])
                self.assertEqual(result["pages"], [])
                self.assertEqual(read.call_count, 1)

    def test_indirect_references_classify_without_fetching_private_collections(self):
        for url, reason in (
            ("https://maps.app.goo.gl/example", "location context"),
            ("https://drive.google.com/drive/u/0/folders/sample", "Select the property-specific file"),
            ("https://sample.sharepoint.com/example", "specific original"),
            ("https://sample.example/offers", "outside the configured reader scope"),
        ):
            with self.subTest(reason=reason), patch.object(worker, "public_request", side_effect=AssertionError("Unexpected network read")):
                result = worker.analyze(register_locator({**JOB, "accessMode": "public-source"}, url))
                self.assertEqual(result["status"], "needs_review")
                self.assertIn(reason, result["reason"])

    def test_source_network_failure_is_distinct_from_document_processing(self):
        for error, reason in ((socket.gaierror(), "resolve the source hostname"), (worker.ssl.SSLError(), "Secure connection"),
                              (TimeoutError(), "timed out"), (ConnectionError(), "source connection")):
            with self.subTest(reason=reason), patch.object(worker, "download", side_effect=error):
                self.assertIn(reason, worker.analyze(JOB)["reason"])

    def test_registered_drive_checks_capability(self):
        job=register_locator({**JOB,"accessMode":"registered"},"https://drive.google.com/open?id=syntheticfile")
        with patch.object(worker,"drive_token",return_value="fiction"),patch.object(worker,"public_request",return_value=(b'{"id":"syntheticfile","capabilities":{"canDownload":false}}',"application/json")) as http:
            with self.assertRaises(worker.Receipt):
                worker.download(job)
        self.assertEqual(http.call_count,1)
        self.assertFalse(http.call_args.kwargs["redirect"])
        self.assertEqual(http.call_args.args[1],{"www.googleapis.com"})

    def test_asana_parent_scope_signed_bytes_and_drive_backing(self):
        permanent="https://app.asana.com/app/asana/-/get_asset?asset_id=4567"
        fresh="https://asana-user-private-us-east-1.s3.amazonaws.com/assets/fixture?X-Amz-Signature=fiction&X-Amz-Credential=fixture"
        job=register_locator({**JOB,"sourceSystem":"asana","sourceKey":"1234","accessMode":"asana-task",
                              "sourceUrl":"https://app.asana.com/0/9876/1234"},permanent)
        task={"resource_type":"task","gid":"1234","memberships":[{"project":{"gid":"9876"}}]}
        att={"resource_type":"attachment","gid":"4567","parent":{"gid":"1234","resource_type":"task"},
             "resource_subtype":"asana","permanent_url":permanent,"download_url":fresh,"size":230}
        with patch.dict(os.environ,{"DEPOT_DOCUMENT_ASANA_TOKEN":"fiction"}):
            with patch.object(worker,"asana_metadata",side_effect=[task,att]) as meta,patch.object(worker,"public_request",return_value=(SAMPLE,"application/pdf")) as read:
                data,_=worker.download(job)
                self.assertEqual(data,SAMPLE)
                self.assertEqual([call.args[0] for call in meta.call_args_list],["tasks/1234","attachments/4567"])
                self.assertEqual(read.call_args.kwargs,{"redirect":True,"native_asset":True})
            for changed_task,changed_att in (({**task,"memberships":[]},att),(task,{**att,"parent":{"gid":"9999","resource_type":"task"}}),
                    (task,{**att,"download_url":"https://example.org/arbitrary.pdf"}),(task,{**att,"resource_subtype":"gdrive","view_url":"https://drive.google.com/open?id=synthetic123"})):
                with patch.object(worker,"asana_metadata",side_effect=[changed_task,changed_att]),\
                        patch.object(worker,"public_request",side_effect=AssertionError("File request escaped scope")),self.assertRaises(worker.Receipt):
                    worker.download(job)
            backing={**att,"resource_subtype":"gdrive","view_url":"https://drive.google.com/open?id=synthetic123"}
            with patch.object(worker,"asana_metadata",side_effect=[task,backing]),patch.object(worker,"drive_download",return_value=(SAMPLE,"application/pdf")) as drive:
                self.assertEqual(worker.download({**job,"accessMode":"registered"})[0],SAMPLE)
                self.assertEqual(worker.drive_file_id(drive.call_args.args[0]),"synthetic123")
            with patch.object(worker,"asana_metadata",side_effect=AssertionError("Credentialed API reached")),self.assertRaises(worker.Receipt):
                worker.download({**job,"accessMode":"public-source"})

    def test_native_cdn_redirect_rechecks_destination_without_api_bearer(self):
        start="https://d3ki9tyy5l5ruj.cloudfront.net/fixture"
        good="https://asana-user-private-eu-central-1.s3.eu-central-1.amazonaws.com/assets/fixture?X-Amz-Signature=fake&X-Amz-Credential=fiction"
        bad="https://arbitrary.s3.eu-central-1.amazonaws.com/assets/fixture?X-Amz-Signature=fake&X-Amz-Credential=fiction"
        for destination,accepted in ((good,True),(bad,False)):
            forward=MagicMock()
            forward.status=302
            forward.getheader.return_value=destination
            final=MagicMock()
            final.status=200
            final.getheader.side_effect=lambda key,default="":default
            final.read1.side_effect=[SAMPLE,b""]
            connections=[]
            for response in (forward,final):
                conn=MagicMock()
                conn.getresponse.return_value=response
                connections.append(conn)
            with patch.object(socket,"getaddrinfo",return_value=[(2,1,6,"",("8.8.8.8",443))]),\
                    patch.object(socket,"create_connection"),patch.object(worker.ssl,"create_default_context"),\
                    patch.object(worker.http.client,"HTTPSConnection",side_effect=connections) as create:
                if accepted:
                    self.assertEqual(worker.public_request(start,set(),native_asset=True)[0],SAMPLE)
                else:
                    with self.assertRaises(worker.Receipt):
                        worker.public_request(start,set(),native_asset=True)
                self.assertEqual(create.call_count,2 if accepted else 1)
                for conn in connections[:create.call_count]:
                    self.assertNotIn("Authorization",conn.request.call_args.kwargs["headers"])
                    self.assertNotIn("Referer",conn.request.call_args.kwargs["headers"])

    def test_reuse_rights_bound_to_exact_revision_and_file(self):
        r={"sourceSystem":"sheets","sourceKey":"fiction:tab:ref","revision":"one","locator":"https://example.org/file"}
        common={"sourceSystem":"sheets","rightsBasis":"Synthetic internal grant","allowPageImages":True}
        a={**common,"worksheet":"fiction:tab"}
        b={**common,"sourceKey":r["sourceKey"],"revision":"one","locatorHash":register.url_hash(r["locator"])}
        self.assertFalse(register.rights_for(r,{"extractionGrants":[a]})["allowPageImages"])
        self.assertTrue(register.rights_for(r,{"extractionGrants":[a,b]})["allowPageImages"])
        self.assertEqual(register.rights_for({**r,"revision":"two"},{"extractionGrants":[b]}),{})
        self.assertEqual(list(register.field_urls({"chipRuns":[{"chip":{"richLinkProperties":{"uri":"https://example.org/f"}}}]})),["https://example.org/f"])


if __name__=="__main__":
    unittest.main()
