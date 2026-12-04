"""Read the registered Google Sheets into immutable private snapshots.

Use a read-only Google access token in GOOGLE_SHEETS_ACCESS_TOKEN with Sheets
read access and Drive file metadata read access. Select the private register
outside the repository. No Google API mutations or application writes occur.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import quote
from uuid import uuid4

from sheets_stage import column_letter
from sync_intake import protected_path, request, save, lock


SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/"
DRIVE = "https://www.googleapis.com/drive/v3/files/"
CELL_FIELDS = ("formattedValue,effectiveValue,userEnteredValue,hyperlink,note,"
               "textFormatRuns(startIndex,format(link)),chipRuns,userEnteredFormat(textFormat(link))")


def fetch(url, token, query):
    for attempt in range(5):
        try:
            return request(url,token,query)
        except HTTPError as exc:
            if exc.code not in {429,500,502,503,504} or attempt==4:
                raise
            delay = exc.headers.get("Retry-After","")
            time.sleep(int(delay) if delay.isdigit() else 2**attempt)


def compact_grid(grid):
    values, formulas, metadata = [], [], {}
    for r, row in enumerate(grid.get("rowData",[])):
        display, derived = [], []
        for c, cell in enumerate(row.get("values",[])):
            typed = cell.get("userEnteredValue", {})
            effective = cell.get("effectiveValue", {})
            formula = typed.get("formulaValue")
            val = cell.get("formattedValue")
            display.append(val)
            derived.append(formula)
            info = {k:cell[k] for k in ("hyperlink","note","chipRuns") if cell.get(k)}
            if any(run.get("format",{}).get("link") for run in cell.get("textFormatRuns",[])):
                info["textFormatRuns"]=cell["textFormatRuns"]
            link=cell.get("userEnteredFormat",{}).get("textFormat",{}).get("link")
            if link: info["link"]=link
            if typed and not formula and (typed.get("stringValue") != val or "stringValue" not in typed):
                info["userEnteredValue"]=typed
            if effective and (formula or effective.get("stringValue") != val or "stringValue" not in effective):
                info["effectiveValue"]=effective
            if info: metadata[column_letter(c)+str(r+1)] = info
        while display and display[-1] is None: display.pop()
        while derived and derived[-1] is None: derived.pop()
        values.append(display)
        formulas.append(derived or None)
    while values and not values[-1]: values.pop()
    while formulas and formulas[-1] is None: formulas.pop()
    return {"values":values,"formulas":formulas,"cellData":metadata}


def capture(root, token, get=fetch):
    register=json.loads((root/"source-register.json").read_text())
    if register.get("account"):
        account=get("https://www.googleapis.com/drive/v3/about",token,{"fields":"user(emailAddress)"})
        email=account.get("user",{}).get("emailAddress","")
        if email.casefold()!=register["account"].casefold():
            raise ValueError("The connected Google account does not match the private source register.")
    generation=uuid4().hex
    staging=root/"captures"/generation
    staging.mkdir(parents=True, mode=0o700)
    count=0
    try:
        for source in register["sources"]:
            if source.get("availability")!="in-scope": continue
            book=source["id"]
            if not re.fullmatch(r"[A-Za-z0-9_-]+",book):
                raise ValueError("Invalid spreadsheet identifier in source register.")
            meta_url=DRIVE+quote(book,safe="")
            revision_query={"fields":"id,modifiedTime","supportsAllDrives":"true"}
            version=get(meta_url,token,revision_query)["modifiedTime"]
            workbook=get(SHEETS+book,token,{"fields":"properties(title,locale,timeZone),sheets(properties(sheetId,title,hidden,gridProperties(rowCount,columnCount)))"})
            expected={tab["id"]:tab for tab in source.get("tabs",[])}
            present={tab["properties"]["sheetId"] for tab in workbook["sheets"]}
            if set(expected)-present:
                raise ValueError("A registered source tab has disappeared. The existing snapshot is retained.")
            for tab in workbook["sheets"]:
                p=tab["properties"]
                grid=p.get("gridProperties")
                if not grid:continue
                gid=p["sheetId"]
                name=p["title"].replace("'","''")
                a1=f"'{name}'!A1:{column_letter(grid['columnCount']-1)}{grid['rowCount']}"
                response=get(SHEETS+book,token,{"ranges":a1,"includeGridData":"true",
                    "fields":f"sheets(properties(sheetId),data(rowData(values({CELL_FIELDS}))))"})
                read=next(sh for sh in response["sheets"] if sh["properties"]["sheetId"]==gid)
                block=next(iter(read.get("data",[])),{})
                info=expected.get(gid,{})
                snapshot={"spreadsheetId":book,"title":workbook["properties"]["title"],
                    "sourceModifiedAt":version,"sheetId":gid,"sheetTitle":p["title"],
                    "sheetUrl":f"https://docs.google.com/spreadsheets/d/{book}/edit#gid={gid}",
                    "capturedAt":datetime.now(timezone.utc).isoformat(),"hidden":p.get("hidden",False),
                    "kind":info.get("kind","reference-review"),"gridProperties":grid,
                    "locale":workbook["properties"].get("locale"),"timeZone":workbook["properties"].get("timeZone"),
                    "ranges":[{"range":a1,**compact_grid(block)}]}
                save(staging/"raw"/book/(str(gid)+".json"),snapshot)
                count+=1
            if get(meta_url,token,revision_query)["modifiedTime"] != version:
                raise ValueError("A registered workbook changed during capture. Retry to obtain a consistent version.")
        if not count: raise ValueError("No in-scope spreadsheet tabs found.")
        with tempfile.NamedTemporaryFile(mode="w",dir=root,delete=False) as pointer:
            pointer.write(generation+"\n")
        os.replace(pointer.name,root/"RAW_CURRENT")
    except BaseException:
        shutil.rmtree(staging)
        raise
    return {"generation":generation,"capturedTabs":count}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-dir",type=protected_path,required=True)
    root=parser.parse_args().private_dir
    os.umask(0o077)
    with lock(root):
        print(json.dumps(capture(root,os.environ["GOOGLE_SHEETS_ACCESS_TOKEN"])))


if __name__=="__main__":
    main()
