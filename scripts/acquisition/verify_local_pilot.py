"""Verify the pilot over loopback HTTP. Emit counts and access flags only."""
import argparse
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import re
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPHandler, HTTPCookieProcessor, ProxyHandler, Request


def verify(private, port):
    url = "http://127.0.0.1:" + str(port)
    file = private/"Pilot-Login.txt"
    if file.stat().st_mode & 0o077:
        raise RuntimeError("Credentials file must be private.")
    password = re.search(r"^Password (\S+)$",file.read_text(),re.M).group(1)
    http = build_opener(ProxyHandler({}),HTTPHandler(),HTTPCookieProcessor(CookieJar()))
    def query(path,data=None):
        request = Request(url+path,headers={"Content-Type":"application/json","Origin":url},
            data=json.dumps(data).encode() if data is not None else None)
        try:
            result = http.open(request,timeout=120)
        except HTTPError as err:
            return err.code,b""
        return result.status,result.read()
    if query("/api/acquisition")[0] not in (401,403):
        raise RuntimeError("Anonymous read refusal failed.")
    if query("/api/login",{"username":"pilot-reader","password":password})[0]!=200:
        raise RuntimeError("Local authentication failed.")
    code,body=query("/acquisition")
    if code!=200 or b"Acquisition" not in body:
        raise RuntimeError("Acquisition page failed.")
    records, cursor, seen = {}, None, set()
    while True:
        q={"pageSize":"30"}
        if cursor:q["cursor"]=cursor
        code,body=query("/api/acquisition?"+urlencode(q))
        if code!=200: raise RuntimeError("Queue read failed.")
        page=json.loads(body)
        if not page["canReadPrivateSources"] or page["canDecide"] or page["canAddEvidence"]:
            raise RuntimeError("Incorrect viewer privileges.")
        records.update({site["id"]:site for site in page["sites"]})
        cursor=page.get("nextCursor")
        if not cursor:break
        if cursor in seen:raise RuntimeError("Queue did not advance.")
        seen.add(cursor)
    if not records:raise RuntimeError("No staged properties visible.")
    # Exercise a source-backed property for each real source represented in the staged queue.
    sample={}
    for site in records.values():
        if site.get("recordKind")=="example":continue
        for src in site.get("sources",[]):
            sample.setdefault(src["sourceSystem"],site["id"])
    if not sample:raise RuntimeError("No sourced queue records.")
    program_sites=sum(any(src.get("reviewProgram")=="us-internal-referral" for src in site.get("sources",[])) for site in records.values())
    details=0
    for id in set(sample.values()):
        code,body=query("/api/acquisition/detail?"+urlencode({"siteId":id,"pageSize":"10"}))
        if code!=200:raise RuntimeError("Private source detail failed.")
        item=json.loads(body)
        if item.get("siteId")!=id or not item.get("sources"):raise RuntimeError("Evidence readback mismatch.")
        details+=1
    if query("/api/acquisition/evidence",{})[0]!=403 or query("/api/data/deals")[0]!=403:
        raise RuntimeError("Viewer isolation failed.")
    return {"sites":len(records),"internalReferralSites":program_sites,"realSourceTypes":len(sample),"detailReadbacks":details,"anonymousBlocked":True,"writesBlocked":True,"privateReader":True}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-dir",type=Path,required=True)
    parser.add_argument("--port",type=int,default=4781)
    args=parser.parse_args()
    summary=verify(args.private_dir.resolve(),args.port)
    os.umask(0o077)
    (args.private_dir/"readback.json").write_text(json.dumps(summary)+"\n")
    print(json.dumps(summary))
