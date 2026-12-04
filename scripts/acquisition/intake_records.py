"""Normalize private acquisition inputs. Keep raw payloads in the private spool."""
from __future__ import annotations

import base64
import csv
import hashlib
import io
import json
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryFile
from xml.etree.ElementTree import ParseError
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.parse import quote
from zipfile import BadZipFile, ZipFile

MAX_ATTACHMENT = 24 * 1024 * 1024


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=str)


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def clean(value):
    return "" if value is None else str(value).replace("\x00", "").strip()


def bounded(record, source):
    facts = {}
    truncated = False
    for key, value in record.get("facts", {}).items():
        value = clean(value)
        if not value:
            continue
        if len(key) > 100 or len(value) > 2000 or len(facts) >= 78:
            truncated = True
        if len(facts) < 78:
            label = clean(key).encode("utf-16-le")[:200].decode("utf-16-le", errors="ignore")
            if label:
                facts[label] = value.encode("utf-16-le")[:4000].decode("utf-16-le", errors="ignore")
    for key, limit in (("siteName", 400), ("market", 120), ("address", 1000), ("sourceText", 8000)):
        val = clean(record.get(key))
        if key == "address" and not val:
            record.pop(key, None)
            continue
        # zod/JavaScript limits are measured in UTF-16 code units.
        units = val.encode("utf-16-le")
        if len(units) > limit * 2:
            if key == "sourceText":
                selected = units[:(limit - 2010)*2].decode("utf-16-le", errors="ignore")
                val = selected + "\n[…]\n" + units[-4000:].decode("utf-16-le", errors="ignore")
            else:
                val = units[:limit*2].decode("utf-16-le", errors="ignore")
            truncated = True
        record[key] = val
    if truncated:
        facts["Evidence detail"] = "Display excerpt; complete source preserved in private snapshot."
    record["facts"] = facts
    record["revision"] = digest([source, {k: v for k, v in record.items() if k != "observedAt"}])
    return record


def reviewed_comment_facts(comments, annotations):
    by_id = {c["gid"]: c for c in comments}
    facts = {}
    events = {"firstReview": ("First review date", "Source review disposition", {"Pursue", "Hold", "Pass"}),
              "handoff": ("Handoff date", "Initial review activity", {"Tracker referral"}),
              "availability": ("Availability report date", "Offered terms", {"Sale", "Lease", "Sale or lease"}),
              "verification": ("Verification request date", "Outstanding verification", {"Seller availability and contact"}),
              "transaction": ("Transaction confirmation date", "Source transaction preference", {"Purchase", "Lease"})}
    for annotation in annotations:
        comment = by_id.get(annotation["storyId"])
        event = events.get(annotation["event"])
        if not event or annotation["value"] not in event[2]:
            raise ValueError("Invalid reviewed Asana event.")
        text = clean((comment or {}).get("text"))
        if not comment or hashlib.sha256(text.encode()).hexdigest() != annotation["textSha256"]:
            facts["Comment verification"] = "Reviewed comment changed or is no longer available; check the original."
            continue
        when_key, value_key, _ = event
        if when_key in facts:
            raise ValueError("Multiple competing annotations for a single Asana event.")
        facts[when_key] = comment["created_at"]
        facts[value_key] = annotation["value"]
        facts[value_key + " evidence"] = text
        facts[value_key + " comment"] = comment["gid"]
        facts[value_key + " actor"] = (comment.get("created_by") or {}).get("name")
    return facts


def asana_record(task, project, example_ids, captured_at, annotations=()):
    fields = {f["name"]: f.get("display_value") for f in task.get("custom_fields", [])}
    side = next((m for m in task.get("memberships", []) if (m.get("project") or {}).get("gid") == project), {})
    area = (side.get("section") or {}).get("name") or ""
    comments = sorted((c for c in task.get("comments", []) if c.get("resource_subtype", "comment_added") == "comment_added"),
                      key=lambda c: (c.get("created_at", ""), c["gid"]))
    notes = clean(task.get("notes"))
    discussion = [c.get("created_at", "") + " " + (c.get("created_by") or {}).get("name", "") + ": " + clean(c.get("text")) for c in comments]
    name = clean(task.get("name")) or "Untitled suggestion"
    address_match = re.search(r"(?im)^Site address:\s*\n([^\n]+)", notes)
    # Keep an unstructured title as a title. A common form submission uses the address as its title.
    address = clean(address_match.group(1)) if address_match else (name if re.match(r"^\d+\s+\S+", name) else "")
    facts = {**fields, "Asana section": area, "Submission date": task.get("created_at"), "Asana completion date": task.get("completed_at"),
             "Asana task completion": "Complete" if task.get("completed") else "Open",
             "Asana assignee": (task.get("assignee") or {}).get("name"), "Asana comment count": str(len(comments))}
    facts.update(reviewed_comment_facts(comments, annotations))
    for index, att in enumerate(task.get("attachments", [])):
        facts["Attachment " + str(index + 1)] = clean(att.get("name")) + " " + clean(att.get("permanent_url"))
    # Temporary download URLs and sync timestamps have no bearing on the evidence revision.
    updated = max([clean(task.get("modified_at"))] + [clean(c.get("created_at")) for c in comments]) or captured_at
    material = {"name": name, "notes": notes, "fields": fields, "section": area, "completed": task.get("completed"),
                "comments": [(c["gid"], c.get("text"), c.get("created_at"), c.get("created_by")) for c in comments],
                "attachments": [(a.get("gid"), a.get("name"), a.get("permanent_url")) for a in task.get("attachments", [])]}
    record = {"sourceSystem": "asana", "sourceKey": task["gid"], "sourceUrl": task["permalink_url"],
              "observedAt": captured_at, "sourceUpdatedAt": updated, "market": clean(fields.get("Market")) or area or "Unassigned",
              "siteName": name, "address": address, "uses": [fields["Site Type"]] if fields.get("Site Type") else [],
              "facts": facts, "sourceText": "\n".join(filter(None, [notes, *discussion])),
              "recordKind": "example" if task["gid"] in example_ids else ("lead" if address else "unresolved")}
    return bounded(record, material)


class EmailText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.skip = 0

    def handle_starttag(self, name, attrs):
        if name in ("script", "style"):
            self.skip += 1
        if name in ("br", "p", "div", "tr", "li"):
            self.parts.append("\n")
        if name == "a" and dict(attrs).get("href"):
            self.parts.append(" " + dict(attrs)["href"] + " ")

    def handle_endtag(self, name):
        if name in ("script", "style"):
            self.skip = max(0, self.skip - 1)

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def decode(data):
    return base64.b64decode(data + "=" * (-len(data) % 4), altchars=b"-_", validate=True)


def text_bytes(raw):
    for codec in ("utf-8-sig", "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "cp1252"):
        try:
            return raw.decode(codec)
        except UnicodeError:
            pass
    raise ValueError("Unsupported text encoding")


def leaves(part):
    for child in part.get("parts", []):
        yield from leaves(child)
    if not part.get("parts"):
        yield part


def table_options(rows, location):
    addresses = {"address", "site address", "property address", "street address", "location address"}
    names = {"name", "property", "site", "property name", "site name"}
    markets = {"market", "city", "submarket"}
    header = None
    result = []
    for line, row in enumerate(rows, 1):
        values = [clean(v) for v in row]
        if not any(values):
            continue
        keys = [v.casefold().strip(" :") for v in values]
        if any(k in addresses for k in keys):
            header = [(v, k) for v, k in zip(values, keys)]
            continue
        if header is None:
            # Cover/title rows remain available in the source file.
            continue
        entries = [(label or "Column " + str(i + 1), key, v) for i, ((label, key), v) in enumerate(zip(header, values)) if v]
        pick = lambda aliases: next((v for _, k, v in entries if k in aliases), "")
        address = pick(addresses)
        result.append({"siteName": pick(names) or address or "Review survey row", "address": address, "market": pick(markets),
                       "facts": {label: v for label, _, v in entries}, "text": " | ".join(values),
                       "location": location + " / row " + str(line),
                       "reason": "" if address else "Survey row has no address."})
    return result


def labeled_options(text, location):
    lines = text.splitlines()
    matches = [(index, m.group(1).strip()) for index, line in enumerate(lines)
               for m in [re.match(r"^\s*(?:site |property |street )?address\s*:\s*(\S.+?)\s*$", line, re.I)] if m]
    options = []
    for pos, (start, address) in enumerate(matches):
        end = matches[pos + 1][0] if pos + 1 < len(matches) else len(lines)
        detail = "\n".join(lines[start:end])
        market = re.search(r"(?im)^\s*market\s*:\s*([^\n]+)", detail)
        options.append({"siteName": address, "address": address, "market": market.group(1).strip() if market else "",
                        "facts": {}, "text": detail, "location": location + " / line " + str(start + 1), "reason": ""})
    return options


def pdf_pages(raw):
    if shutil.which("pdftotext"):
        command = ["pdftotext", "-layout", "-", "-"]
        format_json = False
    elif sys.platform == "darwin" and shutil.which("osascript"):
        # PDFKit is part of macOS. Feed source bytes through stdin; no user content becomes code.
        program = """ObjC.import('PDFKit');
const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const doc = $.PDFDocument.alloc.initWithData(input);
const pages = [];
for (let i = 0; i < doc.pageCount; i++) {
  pages.push(ObjC.unwrap(doc.pageAtIndex(i).string) || '');
}
JSON.stringify(pages);"""
        command = ["/usr/bin/osascript", "-l", "JavaScript", "-e", program]
        format_json = True
    else:
        return [], "PDF requires structured option review; text extraction is unavailable."
    with TemporaryFile() as out:
        proc = subprocess.run(command, input=raw, stdout=out, stderr=subprocess.DEVNULL, timeout=20, check=False)
        if proc.returncode or out.tell() > MAX_ATTACHMENT:
            return [], "PDF text could not be extracted within the supported limits."
        out.seek(0)
        extracted = out.read().decode("utf-8", errors="replace")
    if format_json:
        pages = json.loads(extracted)
    else:
        pages = extracted.split("\f")
        if pages and not pages[-1].strip():
            pages.pop()
    return pages, ""


def attachment_options(raw, filename, mime):
    lower = filename.lower()
    if len(raw) > MAX_ATTACHMENT:
        return [], "Attachment exceeds automatic extraction limit."
    if lower.endswith((".csv", ".tsv")) or mime in ("text/csv", "text/tab-separated-values"):
        text = text_bytes(raw)
        delim = "\t" if lower.endswith(".tsv") or mime == "text/tab-separated-values" else ","
        return table_options(csv.reader(io.StringIO(text), delimiter=delim), filename), ""
    if lower.endswith(".xlsx") or mime == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
        from openpyxl import load_workbook
        with ZipFile(io.BytesIO(raw)) as archive:
            if sum(info.file_size for info in archive.infolist()) > MAX_ATTACHMENT * 4:
                return [], "Expanded workbook exceeds automatic extraction limit."
        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True, keep_links=False)
        try:
            found = []
            for sheet in wb.worksheets:
                if (sheet.max_row or 0) * (sheet.max_column or 0) > 2_000_000:
                    return [], "Workbook tab exceeds automatic extraction limit."
                items = table_options(sheet.values, sheet.title)
                if not items and any(any(clean(v) for v in row) for row in sheet.values):
                    items = [{"siteName": "Review workbook tab", "location": sheet.title,
                              "reason": "Tab has content without recognized option headers."}]
                found.extend(items)
            return found, ""
        finally:
            wb.close()
    if lower.endswith(".pdf") or mime == "application/pdf":
        pages, problem = pdf_pages(raw)
        if problem:
            return [], problem
        options = []
        for index, page in enumerate(pages, 1):
            location = filename + " / page " + str(index)
            rows = labeled_options(page, location)
            # Compact broker tables may use a full-address column and fixed-width gutters.
            if not rows:
                rows = table_options([re.split(r"\s{2,}", line.strip()) for line in page.splitlines() if line.strip()], location)
            if not rows:
                rows = [{"siteName": filename, "location": location, "text": page,
                         "reason": "PDF page requires property or image review."}]
            options.extend(rows)
        return options, ""
    if lower.endswith(".txt") or mime == "text/plain":
        return labeled_options(text_bytes(raw), filename), ""
    return [], "Attachment needs review or a structured option list."


def gmail_records(mailbox, message, captured_at, default_market=None):
    mid = message["id"]
    payload = message["payload"]
    headers = {h["name"].lower(): clean(h.get("value")) for h in payload.get("headers", [])}
    issued = datetime.fromtimestamp(int(message["internalDate"]) / 1000, timezone.utc).isoformat()
    url = "https://mail.google.com/mail/u/" + quote(mailbox, safe="") + "/#all/" + quote(message.get("threadId") or mid, safe="")
    prefix = digest([mailbox.casefold(), mid])
    common = {"sourceSystem": "gmail", "sourceUrl": url, "sourceUpdatedAt": issued, "observedAt": captured_at}
    facts = {"Email subject": headers.get("subject"), "Source correspondent": headers.get("from"),
             "Submission date": issued, "Email date": headers.get("date") or issued, "Message identifier": mid, "Thread identifier": message.get("threadId")}
    options = []
    texts = {"plain": [], "html": []}
    has_attachment = False
    for part in leaves(payload):
        mime = clean(part.get("mimeType")).lower()
        filename = clean(part.get("filename"))
        body = part.get("body") or {}
        part_key = clean(part.get("partId")) or "root"
        if filename or body.get("attachmentId") and mime not in ("text/plain", "text/html"):
            has_attachment = True
            reason = ""
            extracted = []
            if "data" not in body:
                reason = "Attachment needs retrieval or manual review."
            else:
                try:
                    extracted, reason = attachment_options(decode(body["data"]), filename, mime)
                except (ValueError, UnicodeError, csv.Error, OSError, KeyError, BadZipFile, ImportError, ParseError, subprocess.TimeoutExpired):
                    reason = "Attachment could not be parsed; original retained."
            if not extracted:
                extracted = [{"siteName": filename or "Review attachment", "location": filename or mime,
                              "reason": reason or "No structured site rows found."}]
            options.extend((part_key, opt) for opt in extracted)
        elif mime in ("text/plain", "text/html") and body.get("data"):
            try:
                text = text_bytes(decode(body["data"]))
            except (ValueError, UnicodeError):
                continue
            if mime == "text/html":
                parser = EmailText()
                parser.feed(text)
                texts["html"].append("".join(parser.parts))
            else:
                texts["plain"].append(text)
    body_text = "\n".join(texts["plain"] or texts["html"])
    inline = labeled_options(body_text, "Message body")
    if not inline and (not has_attachment or body_text.strip()):
        inline = [{"siteName": headers.get("subject") or "Review incoming message", "text": body_text,
                   "location": "Message body", "reason": "Review email context and any linked property material."}]
    options.extend(("body", opt) for opt in inline)
    result = []
    for part_key, opt in options:
        reason = opt.get("reason", "")
        detail = {**opt.get("facts", {}), **facts, "Source location": opt["location"], "Review reason": reason}
        source_key = prefix + "/" + part_key + "/" + digest(opt["location"])[:24]
        record = {**common, "sourceKey": source_key, "market": opt.get("market") or default_market or "Unassigned",
                  "siteName": opt.get("siteName") or "Review source item", "address": opt.get("address", ""),
                  "facts": detail, "sourceText": opt.get("text", ""), "recordKind": "unresolved" if reason else "lead"}
        result.append(bounded(record, [opt, headers.get("message-id")]))
    return result
