"""Private depot exhibit consumer. Emit aggregate receipts only."""
import argparse
import collections
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
import re
import posixpath
import resource
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from depot_listing import candidate_url, ListingReview

ROOT = Path(__file__).resolve().parent
API = "https://distributedsites.com/api/acquisition/depot-document-jobs"
MAX_BYTES = 20 * 1024 * 1024
DRIVE_HOSTS = {"drive.google.com", "docs.google.com"}
GOOGLE_API = "www.googleapis.com"
ASANA_HOST = "app.asana.com"


class Receipt(Exception):
    def __init__(self, status, reason):
        self.status = status
        self.reason = reason


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def private_read(path, cap):
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "r") as handle:
        meta = os.fstat(handle.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_mode & 0o077 or meta.st_uid != os.getuid():
            raise ValueError("Token file requires owner-only access.")
        value = handle.read(cap + 1)
        if len(value) > cap:
            raise ValueError("Private input too large.")
        return value


def private_token(path):
    return private_read(path, 16_384).strip()


def split_target(url, max_length=4000):
    try:
        u = urllib.parse.urlsplit(url)
        host = (u.hostname or "").lower()
        if (u.scheme != "https" or not host or u.username is not None or u.password is not None
                or u.port not in (None, 443) or not re.fullmatch(r"[a-z0-9.-]+", host)
                or len(url) > max_length or any(ord(c) <= 32 or ord(c) == 127 for c in url)):
            raise ValueError()
        try:
            ipaddress.ip_address(host)
        except ValueError:
            return u, host
    except (TypeError, ValueError):
        pass
    raise Receipt("needs_review", "Source locator requires review.")


TENANT_PATHS = {"s3.amazonaws.com": "/realnex.production/ListingAttachment/",
                "s3-eu-west-1.amazonaws.com": "/agents-society-assets-files/",
                "s3.us-east-2.amazonaws.com": "/media.myelisting.com/listings/"}


def tenant_path_ok(u, host):
    prefix = TENANT_PATHS.get(host)
    if prefix is None:
        return True
    path = urllib.parse.unquote(u.path)
    return (path.startswith(prefix) and posixpath.normpath(path).startswith(prefix)
            and "%" not in path and "\\" not in path and not u.query and len(path) > len(prefix))


def public_request(url, allowed, *, bearer=None, limit=MAX_BYTES, redirect=True, auth_host=GOOGLE_API, native_asset=False, include_url=False):
    """Connect TLS to a validated public IP, retaining the approved hostname for SNI."""
    deadline = time.monotonic() + 45
    for _ in range(5):
        u, host = split_target(url, 10000 if native_asset else 4000)
        if ((not native_asset and (host not in allowed or not tenant_path_ok(u, host))) or
                (native_asset and (bearer or not asana_asset(u,host))) or
                (bearer and (host != auth_host or auth_host not in (ASANA_HOST, GOOGLE_API) or redirect))):
            raise Receipt("needs_review", "Source host requires review.")
        results = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        if not results or any(not ipaddress.ip_address(x[4][0]).is_global or
                              ipaddress.ip_address(x[4][0]).is_multicast for x in results):
            raise Receipt("needs_review", "Source host requires review.")
        timeout = max(0.1, min(12, deadline - time.monotonic()))
        raw = socket.create_connection((results[0][4][0], 443), timeout=timeout)
        conn = http.client.HTTPSConnection(host, timeout=timeout)
        try:
            conn.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
            headers = {"User-Agent": "Depot-Document-Review/1.0", "Accept-Encoding": "identity"}
            if bearer:
                headers["Authorization"] = "Bearer " + bearer
            path = urllib.parse.urlunsplit(("", "", u.path or "/", u.query, ""))
            conn.request("GET", path, headers=headers)
            resp = conn.getresponse()
            if resp.status in (301, 302, 303, 307, 308):
                location = resp.getheader("Location")
                if not redirect or not location:
                    raise Receipt("unavailable", "Source request did not return the document.")
                url = urllib.parse.urljoin(url, location)
                continue
            if resp.status != 200:
                reason = {
                    401: "Reader authentication was not accepted. Verify the reader account for this source.",
                    403: "Source denied this reader access. Request read access to the original from its owner.",
                    404: "Source was not found or is hidden from this reader. Verify the original link with its owner.",
                    410: "Source reports the original was removed. Request a current replacement from its owner.",
                    429: "Source rate-limited the reader. Retry after the provider allows access.",
                }.get(resp.status, "Source returned HTTP %d. Check availability with its publisher." % resp.status)
                raise Receipt("unavailable", reason)
            mime = resp.getheader("Content-Type", "").split(";")[0].strip().lower()
            if mime in ("text/html", "application/xhtml+xml"):
                limit = min(limit, 1_000_000)
            length = resp.getheader("Content-Length")
            if length and length.isdigit() and int(length) > limit:
                raise Receipt("needs_review", "Source exceeds the review size limit.")
            buf = bytearray()
            while len(buf) <= limit:
                if time.monotonic() >= deadline:
                    raise TimeoutError()
                chunk = resp.read1(min(65536, limit + 1 - len(buf)))
                if not chunk:
                    break
                buf.extend(chunk)
            if len(buf) > limit:
                raise Receipt("needs_review", "Source exceeds the review size limit.")
            return (bytes(buf), mime, url) if include_url else (bytes(buf), mime)
        finally:
            conn.close()
            raw.close()
    raise Receipt("needs_review", "Source redirect chain requires review.")


def drive_file_id(u):
    match = re.search(r"/(?:file|document|presentation|drawings)/d/([A-Za-z0-9_-]{8,180})(?:/|$)", u.path)
    file_id = match[1] if match else urllib.parse.parse_qs(u.query).get("id", [""])[0] if u.path in ("/open", "/uc") else ""
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,180}", file_id):
        raise Receipt("needs_review", "Drive locator requires a specific file.")
    return file_id


def drive_token():
    alternate = os.environ.get("DEPOT_DOCUMENT_DRIVE_TOKEN_FILE")
    if alternate:
        return private_token(alternate)
    info = json.loads(os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON") or "{}")
    if info.get("token_uri") != "https://oauth2.googleapis.com/token":
        raise Receipt("unavailable", "Drive reader is unavailable.")
    from google.oauth2.service_account import Credentials
    from google.auth.transport.requests import Request
    from requests import Session
    credentials = Credentials.from_service_account_info(info, scopes=["https://www.googleapis.com/auth/drive.readonly"])
    with Session() as session:
        session.trust_env = False
        def exchange(*args, **kwargs):
            kwargs["timeout"] = 12
            kwargs["allow_redirects"] = False
            return Request(session=session)(*args, **kwargs)
        credentials.refresh(exchange)
    return credentials.token


def drive_download(u):
    file_id = drive_file_id(u)
    token = drive_token()
    base = "https://" + GOOGLE_API + "/drive/v3/files/" + file_id
    options = {"bearer": token, "redirect": False}
    meta, _ = public_request(base + "?fields=id,mimeType,capabilities(canDownload)&supportsAllDrives=true", {GOOGLE_API}, limit=65536, **options)
    info = json.loads(meta)
    if info.get("id") != file_id or info.get("capabilities", {}).get("canDownload") is not True:
        raise Receipt("unavailable", "Drive did not grant download access to this file. Ask its owner to allow the existing reader to open the original.")
    kind = info.get("mimeType", "")
    if kind in ("application/vnd.google-apps.document","application/vnd.google-apps.presentation","application/vnd.google-apps.drawing"):
        path = "/export?mimeType=application%2Fpdf"
    elif kind.startswith("application/vnd.google-apps."):
        raise Receipt("unsupported", "Drive object requires a document-specific review.")
    else:
        path = "?alt=media&supportsAllDrives=true"
    return public_request(base + path, {GOOGLE_API}, **options)


def asana_asset_id(u):
    query=urllib.parse.parse_qs(u.query)
    values=query.get("asset_id",[])
    if (u.path not in ("/app/asana/-/get_asset","/-/get_asset") or u.fragment or set(query)!={"asset_id"}
            or len(values)!=1 or not re.fullmatch(r"[1-9][0-9]{0,29}",values[0])):
        raise Receipt("needs_review","Asana attachment requires a canonical permanent file reference.")
    return values[0]


ASANA_REGIONS = ("us-east-1", "me-central-1", "ap-northeast-1", "eu-central-1", "ap-southeast-2")
ASANA_BUCKETS = {"asana-user-private-"+r for r in ASANA_REGIONS}
ASANA_STORAGE = {"asana-user-private-us-east-1.s3.amazonaws.com"}
ASANA_STORAGE.update("asana-user-private-"+r+".s3."+r+".amazonaws.com" for r in ASANA_REGIONS)


def asana_asset(u, host):
    # Source: Asana Help Center, published non-FedRAMP file-storage hostnames.
    # Applies only to a native task attachment just returned by the authorized API.
    if len(u.path)<=1:
        return False
    if host in ("asanausercontent.com","d3ki9tyy5l5ruj.cloudfront.net") or host.endswith(".asanausercontent.com"):
        return True
    bucket=u.path.lstrip("/").split("/",1)[0]
    path_style=host in ({"s3.amazonaws.com"} | {"s3."+r+".amazonaws.com" for r in ASANA_REGIONS}) and bucket in ASANA_BUCKETS
    if host not in ASANA_STORAGE and not path_style:
        return False
    params=urllib.parse.parse_qs(u.query)
    return bool((params.get("X-Amz-Signature") and params.get("X-Amz-Credential")) or
                (params.get("Signature") and params.get("AWSAccessKeyId")))


def asana_metadata(endpoint, fields, token):
    url="https://"+ASANA_HOST+"/api/1.0/"+endpoint+"?"+urllib.parse.urlencode({"opt_fields":fields})
    wire,_=public_request(url,{ASANA_HOST},bearer=token,redirect=False,auth_host=ASANA_HOST,limit=100_000)
    return json.loads(wire)["data"]


def asana_source_project(job, task_id):
    src=job.get("sourceUrl")
    if not src:
        return None
    u,host=split_target(src)
    if host!=ASANA_HOST:
        raise Receipt("needs_review","Asana task source needs review.")
    m=(re.fullmatch(r"/0/([0-9]+)/([0-9]+)(?:/f)?/?",u.path) or
       re.fullmatch(r"/1/[0-9]+/project/([0-9]+)/task/([0-9]+)(?:/f)?/?",u.path))
    if m and m[2]!=task_id:
        raise Receipt("needs_review","Asana task source identifier changed.")
    return m[1] if m and m[1]!="0" else None


def asana_download(job, u):
    if job.get("sourceSystem")!="asana" or job.get("accessMode") not in ("registered","asana-task"):
        raise Receipt("needs_review","Asana source requires its task-scoped reader.")
    match=re.fullmatch(r"([1-9][0-9]{0,29})(?:/option/[a-f0-9]{24})?",str(job.get("sourceKey") or ""))
    if not match:
        raise Receipt("needs_review","Asana task identifier requires review.")
    task_id=match[1]
    asset_id=asana_asset_id(u)
    project=asana_source_project(job,task_id)
    token=os.environ.get("DEPOT_DOCUMENT_ASANA_TOKEN")
    if not token:
        raise Receipt("unavailable","Asana attachment reader is unavailable.")
    task=asana_metadata("tasks/"+task_id,"gid,resource_type,memberships.project.gid",token)
    if task.get("gid")!=task_id or task.get("resource_type")!="task" or (project and project not in
            {(m.get("project") or {}).get("gid") for m in task.get("memberships",[])}):
        raise Receipt("unavailable","Original Asana task is outside the current reader scope.")
    att=asana_metadata("attachments/"+asset_id,"gid,resource_type,parent.gid,parent.resource_type,permanent_url,host,resource_subtype,size,download_url,view_url",token)
    parent=att.get("parent") or {}
    if (att.get("gid")!=asset_id or att.get("resource_type")!="attachment" or parent.get("resource_type")!="task"
            or parent.get("gid")!=task_id):
        raise Receipt("unavailable","Attachment no longer belongs to the registered task.")
    permanent, ahost=split_target(att.get("permanent_url") or "")
    if ahost!=ASANA_HOST or asana_asset_id(permanent)!=asset_id:
        raise Receipt("needs_review","Attachment source identity changed.")
    kind=att.get("resource_subtype") or att.get("host")
    if kind=="gdrive":
        if job.get("accessMode")!="registered":
            raise Receipt("needs_review","The underlying Drive source requires an explicit internal extraction grant.")
        backing,host=split_target(att.get("view_url") or "")
        if host not in DRIVE_HOSTS:
            raise Receipt("needs_review","Underlying Drive locator requires review.")
        return drive_download(backing)
    if kind!="asana":
        raise Receipt("unsupported","This attachment provider requires source-specific review.")
    size=att.get("size")
    if type(size) is int and size>MAX_BYTES:
        raise Receipt("needs_review","Source exceeds the review size limit.")
    fresh=att.get("download_url") or ""
    target,host=split_target(fresh,10000)
    if not asana_asset(target,host):
        raise Receipt("needs_review","Asana returned a download host or format requiring review.")
    return public_request(fresh,{host},redirect=True,native_asset=True)


def publisher_document(job, host, allowed, discovered):
    if host not in allowed:
        raise Receipt("needs_review", "Publisher host is outside the configured reader scope. Verify the publisher and register an eligible original.")
    data, declared, final_url = public_request(job["locator"], allowed, include_url=True)
    if declared not in ("text/html", "application/xhtml+xml"):
        return data, declared
    if job["accessMode"] != "public-source":
        raise Receipt("needs_review", "Registered locator is a landing page. Register the underlying file with its own access basis.")
    try:
        candidate = candidate_url(data, final_url)
    except ListingReview as exc:
        raise Receipt("needs_review", str(exc))
    target, target_host = split_target(candidate)
    if target_host not in allowed or not tenant_path_ok(target, target_host):
        raise Receipt("needs_review", "Linked document is outside the configured publisher scope. Verify and register the eligible original.")
    if target.query or candidate == final_url:
        raise Receipt("needs_review", "Listing needs a stable, direct document reference. Request the original from its publisher.")
    # Keep the publisher's stable link as the citation even if it redirects to a temporary asset.
    data, declared = public_request(candidate, allowed)
    if not data.startswith(b"%PDF-"):
        raise Receipt("needs_review", "Listing link did not return a PDF. Verify the publisher's direct original.")
    if discovered is not None:
        discovered["originalUrl"] = candidate
    return data, declared


def download(job, discovered=None):
    locator = job.get("locator")
    if not isinstance(locator, str) or not hmac.compare_digest(hashlib.sha256(locator.encode()).hexdigest(), str(job.get("locatorHash") or "")):
        raise Receipt("needs_review", "Registered source locator failed integrity validation.")
    u, host = split_target(locator)
    private = job.get("accessMode") == "registered"
    if not job.get("rightsBasis") or job.get("accessMode") not in ("public-source", "registered", "asana-task"):
        raise Receipt("needs_review", "A source access basis is required.")
    if job.get("permittedPublisherFile") and private and host not in DRIVE_HOSTS | {ASANA_HOST, GOOGLE_API}:
        pdf_path = u.path.lower().endswith(".pdf") and not u.query
        municipal_sha = job.get("permittedMunicipalSha256")
        municipal_issuer = host.endswith(".gov") or (isinstance(municipal_sha, str) and re.fullmatch(r"[a-f0-9]{64}", municipal_sha))
        municipal_file = (municipal_issuer and re.fullmatch(r"/AgendaCenter/ViewFile/Item/[1-9][0-9]{0,18}", u.path)
                          and re.fullmatch(r"fileID=[1-9][0-9]{0,18}", u.query))
        if u.fragment or not (pdf_path or municipal_file):
            raise Receipt("needs_review", "Approved original must be a direct publisher PDF.")
        data, declared = public_request(locator, {host}, redirect=False)
        if not data.startswith(b"%PDF-"):
            raise Receipt("needs_review", "Approved original did not return a PDF. Confirm the publisher's current document.")
        if municipal_sha and not hmac.compare_digest(hashlib.sha256(data).hexdigest(), municipal_sha):
            raise Receipt("needs_review", "Municipal attachment differs from the reviewed edition. Confirm the new original before extracting it.")
        return data, declared
    if host == ASANA_HOST:
        return asana_download(job,u)
    if job.get("accessMode") == "asana-task":
        raise Receipt("needs_review","Task-scoped access requires the original Asana attachment.")
    if (host in {"maps.google.com", "maps.app.goo.gl", "maps.apple.com"} or
            host in {"goo.gl", "www.google.com", "google.com"} and (u.path == "/maps" or u.path.startswith("/maps/"))):
        raise Receipt("needs_review", "Map link retained for location context. Supply a property-specific flyer or plan to assess the offer.")
    if host in DRIVE_HOSTS and re.search(r"/folders(?:/|$)", u.path):
        raise Receipt("needs_review", "Drive folder linked. Select the property-specific file and register its direct link for the existing reader.")
    if host not in DRIVE_HOSTS:
        allowed = {name.strip().lower() for name in os.environ.get("DEPOT_DOCUMENT_PUBLISHER_HOSTS", "").split(",") if name.strip()}
        cloud_share = host in {"1drv.ms", "onedrive.live.com", "box.com", "www.dropbox.com"} or host.endswith((".sharepoint.com", ".box.com"))
        if cloud_share and host not in allowed:
            raise Receipt("needs_review", "Cloud share linked. Obtain the specific original with permission for the existing document reader.")
        return publisher_document(job, host, allowed, discovered)
    if not private:
        raise Receipt("needs_review", "Drive sources require a registered reader scope.")
    return drive_download(u)


def sniff(data, advertised):
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    if advertised == "text/plain" and len(data) < 2_000_000 and b"\0" not in data:
        try:
            text = data.decode("utf-8-sig")
            if text.strip() and not re.search(r"<(?:!doctype|html|script|form|iframe)\b", text[:4096], re.I):
                return "text/plain"
        except UnicodeError:
            pass
    raise Receipt("unsupported", "No supported document bytes were returned.")


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (90, 90))
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 << 20, 64 << 20))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    if sys.platform.startswith("linux"):
        resource.setrlimit(resource.RLIMIT_AS, (2 << 30, 2 << 30))


def analyze(job, *, source_bytes=None):
    try:
        discovered = {}
        try:
            data, declared = download(job, discovered) if source_bytes is None else source_bytes
        except socket.gaierror:
            raise Receipt("unavailable", "Reader could not resolve the source hostname. Verify the link or retry from the hosted reader.")
        except ssl.SSLError:
            raise Receipt("unavailable", "Secure connection to the source failed. Verify the publisher URL before retrying.")
        except TimeoutError:
            raise Receipt("unavailable", "Source timed out during retrieval. Retry the current original.")
        except (OSError, http.client.HTTPException):
            raise Receipt("unavailable", "Reader could not complete the source connection or read. Retry the original or check the reader configuration.")
        mime = sniff(data, declared)
        file_hash=hashlib.sha256(data).hexdigest()
        consent=job.get("writtenConsent") or {}
        consent_for_file=(isinstance(consent,dict) and bool(str(consent.get("basis") or "").strip())
                          and bool(str(consent.get("reference") or "").strip())
                          and hmac.compare_digest(str(consent.get("sha256") or ""),file_hash))
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            (p / "original").write_bytes(data)
            safe = {k: job.get(k) for k in ("siteName", "address", "market", "premises", "rightsBasis")}
            safe["allowRestrictedFacts"] = consent_for_file
            safe["allowPageImages"] = not consent_for_file and job.get("accessMode") == "registered" and job.get("allowPageImages") is True
            (p / "meta").write_text(json.dumps(safe))
            env = {k: os.environ[k] for k in ("PATH","LANG","LC_ALL","TESSDATA_PREFIX","SYSTEMROOT") if k in os.environ}
            env.update({"TMPDIR": tmp, "HOME": tmp, "OMP_THREAD_LIMIT": "1", "OPENBLAS_NUM_THREADS": "1"})
            child = subprocess.run([sys.executable, "-I", str(ROOT / "depot_document_extract.py"), tmp, mime],
                                   env=env, cwd=tmp, preexec_fn=limits, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, timeout=105)
            output = p / "result"
            if child.returncode or not output.is_file() or output.stat().st_size > 3_000_000:
                raise Receipt("needs_review", "Document parsing requires review.")
            result = json.loads(output.read_text())
            if result.get("status") in ("extracted", "needs_review") and result.get("pageCount"):
                result.update({"sha256": file_hash, "mimeType": mime})
                if discovered and result.get("pages"):
                    result["pages"][0]["originalUrl"] = discovered["originalUrl"]
            if result.get("status") == "extracted":
                result.update({"rightsBasis": safe["rightsBasis"], "allowPageImages": safe["allowPageImages"]})
            return result
    except Receipt as exc:
        return {"status": exc.status, "reason": exc.reason, "pages": []}
    except subprocess.TimeoutExpired:
        return {"status": "needs_review", "reason": "The document exceeded the analysis time limit. Review the original or provide a smaller exhibit.", "pages": []}
    except OSError:
        return {"status": "unavailable", "reason": "The document reader could not start or complete local processing. Check the reader and retry.", "pages": []}
    except Exception:
        return {"status": "needs_review", "reason": "Source format or reader configuration requires review.", "pages": []}


def api(token, release, payload):
    body = json.dumps(payload, separators=(",", ":")).encode()
    if len(body) >= 4 * 1024 * 1024:
        raise ValueError("Request exceeds API boundary.")
    headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json",
               "X-Acquisition-Release": release}
    if payload["action"] != "claim":
        headers["Idempotency-Key"] = hashlib.sha256(body).hexdigest()
    req = urllib.request.Request(API, method="POST", data=body, headers=headers)
    # This one fixed first-party origin may use the established managed host egress.
    # Provider bytes and service credentials continue through the pinned socket path.
    opener = urllib.request.build_opener(NoRedirect())
    with opener.open(req, timeout=30) as response:
        wire = response.read(2_000_001)
        if len(wire) > 2_000_000:
            raise ValueError("Invalid receipt.")
        return json.loads(wire)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--max-jobs", type=int, choices=range(1, 33), default=4)
    run.add_argument("--queued-only", action="store_true", help="Work newly queued sources without scheduled retries.")
    run.add_argument("--job-ids", type=Path, help="Owner-only JSON list of exact job IDs eligible for this run.")
    reg = sub.add_parser("register")
    reg.add_argument("--private-root", type=Path, required=True)
    reg.add_argument("--rights-policy", type=Path)
    reg.add_argument("--apply", action="store_true")
    for item in (run,reg):
        item.add_argument("--release", required=True)
        item.add_argument("--token-file", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.release):
        parser.error("A full release SHA is required.")
    token = private_token(args.token_file) if args.token_file else os.environ.get("DEPOT_DOCUMENT_TOKEN")
    if not token and (args.command == "run" or args.apply):
        parser.error("A scoped API token is required.")
    if args.command == "register":
        from depot_document_register import capture_records, rights_for
        policy = json.loads(private_read(args.rights_policy, 4_000_000)) if args.rights_policy else {}
        records, counts = capture_records(args.private_root)
        for record in records:
            record.update(rights_for(record, policy))
        if args.apply:
            for mode,receipt_key in (("observeLinks","observed"),("register","registered")):
                selected=[r for r in records if bool(r.get("rightsBasis"))==(mode=="register")]
                for start in range(0,len(selected),25):
                    batch=selected[start:start+25]
                    receipt=api(token,args.release,{"action":mode,"records":batch})
                    saved,held=receipt.get(receipt_key),receipt.get("held")
                    if type(saved) is not int or type(held) is not int or min(saved,held)<0 or saved+held!=len(batch):
                        raise ValueError("Unexpected registration receipt.")
                    counts[receipt_key]=counts.get(receipt_key,0)+saved
                    counts["held"]=counts.get("held",0)+held
        print(json.dumps(counts, sort_keys=True))
        return
    claim = {"action":"claim","limit":1}
    if args.queued_only:
        claim["queuedOnly"] = True
    if args.job_ids:
        ids = json.loads(private_read(args.job_ids, 8192))
        if not isinstance(ids, list) or not 1 <= len(ids) <= 40 or not all(isinstance(i,str) and str(uuid.UUID(i))==i for i in ids):
            parser.error("Expected a list of 1–40 canonical document job IDs.")
        claim["jobIds"] = ids
    counts = collections.Counter()
    for _ in range(args.max_jobs):
        jobs = api(token,args.release,claim)["jobs"]
        if not jobs:
            break
        job, = jobs
        result = analyze(job)
        payload = {k:job[k] for k in ("jobId","leaseToken","revision","locatorHash")}
        receipt = api(token, args.release, dict(payload, action="complete", result=result))
        if receipt.get("completed") not in (True, 1) and receipt.get("ok") is not True:
            raise ValueError("Unexpected completion receipt.")
        counts[result["status"]] += 1
    print(json.dumps({"processed":sum(counts.values()),"statuses":counts}, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Document operation failed; inspect the protected run and job state.")
