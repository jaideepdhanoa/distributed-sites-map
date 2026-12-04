"""Create and launch a loopback-only, read-only pilot from a closed private rehearsal."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import secrets
import resource
import shutil
import shlex
import subprocess
import sys


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--verified-db", required=True, type=Path, help="Rehearsal directory containing closed pgdata and last-rehearsal.json")
    p.add_argument("--private-dir", required=True, type=Path)
    p.add_argument("--source", type=Path, default=Path(__file__).resolve().parents[2], help="Prepared source checkout with installed node_modules")
    p.add_argument("--port", type=int, default=4781)
    args = p.parse_args()
    os.umask(0o077)
    private, source, verified = (path.resolve() for path in [args.private_dir,args.source,args.verified_db])
    if not 1024 <= args.port <= 65535 or any(path == private or path in private.parents or private in path.parents for path in [source,verified]):
        raise ValueError("Choose a separate private directory and an unprivileged local port.")
    private.mkdir(mode=0o700, parents=True, exist_ok=True)
    if private.stat().st_mode & 0o077:
        raise ValueError("Pilot directory must be mode 0700.")
    run_lock = (private / "server.lock").open("a")
    fcntl.flock(run_lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
    os.set_inheritable(run_lock.fileno(),True)
    if not (verified/"last-rehearsal.json").is_file() or not (verified/"pgdata/PG_VERSION").is_file():
        raise ValueError("Closed, verified staging database required.")
    data = private/"pgdata"
    if not data.exists():
        with (verified/"writer.lock").open("r") as lock:
            fcntl.flock(lock,fcntl.LOCK_SH | fcntl.LOCK_NB)
            temporary = private/("db-copy-"+secrets.token_hex(4))
            subprocess.run(["cp", "-cR" if sys.platform=="darwin" else "-R", str(verified/"pgdata"),str(temporary)], check=True)
            temporary.rename(data)
    app = private/"application"
    if not app.exists():
        temp = private/("app-copy-"+secrets.token_hex(4)); temp.mkdir(mode=0o700)
        for keep in ["acquisition", "login"]:
            shutil.copytree(source/"app"/keep,temp/"app"/keep)
        for file in ["globals.css","layout.tsx","api/[...route]/route.ts"]:
            obj=temp/"app"/file
            obj.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source/"app"/file,obj)
        for name in ["components","lib","config","db","package.json","tsconfig.json","next.config.ts","next-env.d.ts","proxy.ts"]:
            obj = source/name
            if obj.is_dir():
                shutil.copytree(obj, temp/name)
            else:
                shutil.copyfile(obj, temp/name)
        # The acquisition client uses no DS data. Only generate the project's synthetic compile-time fixtures.
        for file in ["scripts/setup-ci-fixtures.mjs", *["tests/fixtures/" + f.name for f in (source/"tests/fixtures").glob("*.mjs")]]:
            obj = temp/file; obj.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(source/file,obj)
        (temp/"public").mkdir()
        for name in ["icon.svg","icon-192.png","icon-512.png","apple-icon.png","manifest.webmanifest"]:
            if (source/"public"/name).is_file():
                shutil.copyfile(source/"public"/name,temp/"public"/name)
        (temp/"node_modules").symlink_to((source/"node_modules").resolve(),target_is_directory=True)
        subprocess.run([shutil.which("node"),str(temp/"scripts/setup-ci-fixtures.mjs")],cwd=temp,check=True)
        temp.rename(app)
    if not (app/"data/.synthetic-ci").is_file() or (app/".env").exists():
        raise ValueError("Dedicated clean runtime required.")
    access = private/"Pilot-Login.txt"
    if not access.exists():
        with access.open("x",encoding="utf8") as f:
            f.write("Local URL http://127.0.0.1:"+str(args.port)+"/acquisition\nUsername pilot-reader\nPassword "+secrets.token_urlsafe(30)+"\n")
    if access.is_symlink() or access.stat().st_mode & 0o077:
        raise ValueError("Pilot login file must be private.")
    # The worker imports only this clean checkout's packages, and receives no external credentials.
    worker = app/"local-pilot.mjs"
    shutil.copyfile(Path(__file__).with_name("local-pilot.mjs"),worker)
    env = {k:os.environ[k] for k in ["PATH","HOME","TMPDIR","LANG","LC_ALL"] if k in os.environ}
    env.update({"NODE_ENV":"development","NEXT_TELEMETRY_DISABLED":"1","DATABASE_SSL":"disable",
                "NEXT_PRIVATE_WORKER_THREADS":"0","UV_THREADPOOL_SIZE":"2"})
    env["WATCHPACK_POLLING"]="4000"
    soft, hard=resource.getrlimit(resource.RLIMIT_NOFILE)
    try: resource.setrlimit(resource.RLIMIT_NOFILE,(max(soft, min(hard, 8192)),hard))
    except (ValueError,OSError): pass
    policy=private/"review-policy.json"
    if policy.is_file():
        if policy.stat().st_mode & 0o077:
            raise ValueError("Review policy file must be private.")
        env["ACQUISITION_US_INTERNAL_REFERRALS"]=json.dumps(json.loads(policy.read_text()))
    stop_request=private/"stop-request"
    if stop_request.exists():stop_request.unlink()
    start=private/"Launch-Pilot.command"
    restart=[sys.executable,str(Path(__file__).resolve()),"--verified-db",str(verified),"--private-dir",str(private),"--source",str(source),"--port",str(args.port)]
    start.write_text("#!/bin/sh\nexec "+ " ".join(shlex.quote(word) for word in restart) +"\n")
    start.chmod(0o700)
    stop=private/"Stop-Pilot.command"
    stop.write_text("#!/bin/sh\numask 077\ntouch "+shlex.quote(str(stop_request))+"\n")
    stop.chmod(0o700)
    os.chdir(app)
    node = shutil.which("node")
    os.execve(node,[node,str(worker),str(private),str(args.port)],env)


if __name__ == "__main__":
    main()
