"""Seal and verify private historical reference packets at the approved acquisition endpoint."""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from production_ingest import batches, call, credential, encoded
from sync_intake import protected_path, save, lock

FILES = {'planning': 'portfolio-demand/observations.jsonl', 'rag': 'rag-history/observations.jsonl'}
EXPECTED = {'planning': 42, 'rag': 849}

def packets(root):
    result = {}
    for kind, relative in FILES.items():
        path = root / relative
        if not path.is_file() or path.is_symlink() or path.stat().st_mode & 0o077:
            raise ValueError('Reference inputs must be private regular files.')
        rows = [json.loads(line) for line in path.read_text().splitlines() if line]
        if len(rows) != EXPECTED[kind]:
            raise ValueError('The reference counts differ from the approved inventory.')
        result[kind] = [encoded(batch).decode() for batch in batches(rows,25)]
    return result

def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('mode',choices=['prepare','apply','verify'])
    cli.add_argument('--private-root',type=protected_path,required=True)
    cli.add_argument('--release',default='')
    args=cli.parse_args()
    root=args.private_root
    if root.stat().st_mode & 0o077: raise ValueError('Private root requires mode 0700.')
    os.umask(0o077)
    out=root/'production-ingest'
    with lock(out):
        inventory=packets(root)
        policy={k:[hashlib.sha256(packet.encode()).hexdigest() for packet in v] for k,v in inventory.items()}
        policy_path=out/'reference-policy.json'
        if args.mode=='prepare':
            save(policy_path,policy)
            print(json.dumps({'records':EXPECTED,'batches':{k:len(v) for k,v in policy.items()}}))
            return
        if not re.fullmatch('[a-f0-9]{40}',args.release) or json.loads(policy_path.read_text())!=policy:
            raise ValueError('Provide the verified production release and previously approved packet policy.')
        token=credential(out/'runner.token')
        status=call(token,args.release)
        if status.get('release')!=args.release or status.get('environment')!='production':
            raise ValueError('Production release mismatch.')
        report={'mode':args.mode,'head':args.release,'verified':{}}
        for kind,group in inventory.items():
            total=0
            for i,packet in enumerate(group):
                expected=len(json.loads(packet))
                request={'kind':kind,'packet':packet}
                if args.mode=='apply':
                    ack=call(token,args.release,dict(request,action='referenceImport'),'ref-'+kind+'-'+policy[kind][i])
                    if ack.get('processed')!=expected:raise ValueError('Reference import receipt mismatch.')
                ack=call(token,args.release,dict(request,action='referenceVerify'))
                if ack.get('verified')!=expected:raise ValueError('Reference readback mismatch.')
                total+=expected
            report['verified'][kind]=total
        save(out/'runs'/('references-'+args.release+'-'+args.mode+'.json'),report)
        print(json.dumps(report))

if __name__=='__main__':
    try:main()
    except Exception as error:
        print('Reference runner stopped ('+type(error).__name__+'). No source values logged.', file=sys.stderr)
        sys.exit(1)
