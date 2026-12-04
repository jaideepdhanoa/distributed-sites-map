"""Read the private connector outbox using its technical reader. Emit aggregate receipts only."""
import argparse
from collections import defaultdict
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import quote, urlencode, urlsplit

from intake_records import asana_record, canonical, digest
from sheets_stage import (applicable_snapshot, column_letter, digest as sheet_digest, is_label_or_placeholder,
                          key_for, make_feed, row_cell_evidence, unpack_columns)
from sync_intake import request

HEADER = ['packetId', 'part', 'parts', 'sourceSystem', 'sourceUpdatedAt', 'observedAt', 'jsonChunk']
ENDPOINT = 'https://distributedsites.com/api/acquisition/import'
SYSTEMS = {'asana', 'sheets'}


def fail(message):
    raise ValueError(message)


def stamp(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        fail('Source timestamp lacks a timezone.')
    return parsed.astimezone(timezone.utc)


def packets(rows):
    if not rows or rows[0] != HEADER:
        fail('Queue header mismatch.')
    groups = {}
    for row in rows[1:]:
        if len(row) != len(HEADER):
            fail('Invalid queue row.')
        key, part, total, system, updated, observed, chunk = row
        if not re.fullmatch(r'[a-f0-9]{64}', str(key)) or system not in SYSTEMS:
            fail('Invalid packet key or source.')
        if not re.fullmatch(r'[1-9][0-9]*', str(part)) or not re.fullmatch(r'[1-9][0-9]*', str(total)):
            fail('Invalid multipart ordinal.')
        part, total = int(part), int(total)
        if not part <= total <= 512 or not isinstance(chunk, str) or len(chunk) > 50000:
            fail('Invalid multipart bounds.')
        info = (total, system, updated, observed)
        meta, pieces = groups.setdefault(key, (info, {}))
        if meta != info or (part in pieces and pieces[part] != chunk):
            fail('Conflicting packet parts.')
        pieces[part] = chunk
    result = []
    for key, ((total, system, updated, observed), pieces) in groups.items():
        if len(pieces) != total:
            fail('Incomplete packet.')
        raw = ''.join(pieces[n] for n in range(1, total + 1))
        if hashlib.sha256(raw.encode('utf-8')).hexdigest() != key:
            fail('Packet digest mismatch.')
        item = json.loads(raw)
        if (item.get('v'), item.get('sourceSystem'), item.get('sourceUpdatedAt'), item.get('observedAt')) != (1, system, updated, observed):
            fail('Packet metadata mismatch.')
        stamp(observed)
        result.append((key, item))
    return sorted(result, key=lambda pair: (stamp(pair[1]['sourceUpdatedAt']), stamp(pair[1]['observedAt']), pair[0]))


def asana_feed(payload, scope):
    project = scope['project']
    task = payload['task']
    gid = task['gid']
    if payload['projectId'] != project or not re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', gid):
        fail('Unknown project or task.')
    url = urlsplit(task['permalink_url'])
    workspace = scope['workspace']
    expected_path = f'/1/{workspace}/project/{project}/task/{gid}'
    if url.scheme != 'https' or url.netloc != 'app.asana.com' or url.path != expected_path or url.query or url.fragment:
        fail('Task source URL outside approved scope.')
    if stamp(task['modified_at']) != stamp(payload['sourceUpdatedAt']):
        fail('Task timestamp differs from the observed source version.')
    if not isinstance(task.get('comments'), list) or not isinstance(task.get('attachments'), list) or not task.get('modified_at'):
        fail('Incomplete acquisition task.')
    memberships = task.get('memberships', [])
    if not isinstance(memberships,list) or not any((m.get('project') or {}).get('gid') == project for m in memberships):
        fail('Task membership does not match project.')
    row = asana_record(task, project, set(scope.get('exampleIds', [])), payload['observedAt'], scope.get('commentEvents', {}).get(gid, []))
    return [row]


def sheet_feed(data, register):
    sheet = data['sheet']
    if set(sheet) != {'spreadsheetId','sheetId','sheetTitle','sheetUrl','kind'}:
        fail('Unexpected sheet descriptor.')
    book, gid = sheet['spreadsheetId'], str(sheet['sheetId'])
    entry = register.get(book, {})
    tab = entry.get('tabs', {}).get(gid)
    if not tab or tab['sheetTitle'] != sheet['sheetTitle'] or tab['kind'] != sheet['kind']:
        fail('Sheet outside registered tabs.')
    url = f'https://docs.google.com/spreadsheets/d/{book}/edit#gid={gid}'
    if sheet['sheetUrl'] != url:
        fail('Source URL outside registered tab.')
    market = sheet['sheetTitle'] if entry['market'] == 'per-tab' else entry['market']
    if market != data['market'] or not applicable_snapshot(sheet) or not (sheet['kind']=='regional-current' or sheet['sheetTitle']=='Car Wash'):
        fail('Unsupported candidate sheet market or type.')
    row_number, header_row = data['rowNumber'], data['headerRow']
    if type(row_number) is not int or type(header_row) is not int or not 1 <= header_row < row_number <= 1000000:
        fail('Invalid sheet row location.')
    row = data['row']; headers = data['headers']
    if not isinstance(headers,list) or not 1 <= len(headers) <= 512 or set(row) - {'values','formulas','cellData'} or not isinstance(row.get('values'),list):
        fail('Invalid sheet observation.')
    formulas = row.get('formulas') or []
    if not isinstance(formulas,list) or len(formulas)>512 or len(row['values'])>512:
        fail('Unsupported source dimensions.')
    cells = {}
    for address, details in (row.get('cellData') or {}).items():
        coordinate = re.fullmatch(r'([A-Z]{1,3})([1-9][0-9]*)', address)
        if not coordinate or int(coordinate[2]) != row_number or not isinstance(details,dict):
            fail('Cell outside the approved row.')
        cells[coordinate[1]+'2'] = details
    # Reuse the historical normalizer on a two-row window, preserving the actual source row in metadata.
    block = {'range': "'Sheet'!A1:ZZ2", 'values':[headers,row['values']], 'formulas':[[],formulas], 'cellData':cells}
    names, rows = unpack_columns({'ranges':[block]})
    if not names:
        fail('Unknown sheet layout.')
    if not rows:
        return []
    _, _, fields, address = rows[0]
    if is_label_or_placeholder(address,fields):
        return []
    cells = row_cell_evidence(block).get(2,{})
    original = {}
    for j, name in enumerate(names):
        c = cells.get(column_letter(j),{})
        if c.get('formula'):
            original[name]={'formula':{k:v for k,v in c.items() if k not in {'effectiveValue','error'}}}
        elif name in fields or c:
            original[name]={'value':fields.get(name),'cell':c}
    key,_ = key_for(sheet,fields,address)
    evidence = {'fields':fields,'cells':cells,'sourceKey':key,'revision':sheet_digest(original),'market':market,'address':address}
    record = make_feed({**sheet,'capturedAt':data['observedAt'],'sourceModifiedAt':data['sourceUpdatedAt']}, evidence,names)
    mapped = {k:v for k,v in record.items() if k not in {'sourceUpdatedAt','observedAt','revision'}}
    record['revision'] = sheet_digest([original,mapped])
    return [record]


def records_for(payload,scope):
    base = {'v','sourceSystem','sourceUpdatedAt','observedAt'}
    if payload.get('v')!=1 or payload.get('sourceSystem') not in SYSTEMS:
        fail('Unknown source or packet version.')
    stamp(payload['sourceUpdatedAt']);stamp(payload['observedAt'])
    if payload['sourceSystem']=='asana' and set(payload)==base|{'projectId','task'}:
        return asana_feed(payload,scope['asana'])
    if payload['sourceSystem']=='sheets' and set(payload)==base|{'market','sheet','headerRow','headers','rowNumber','row'}:
        return sheet_feed(payload,scope['sheets'])
    fail('Invalid source fields.')


def google_queue_reader(scope, get=request):
    from google.oauth2 import service_account
    from google.auth.transport.requests import Request
    info=json.loads(os.environ['GOOGLE_SERVICE_ACCOUNT_JSON'])
    if info['client_email'] != scope['service']:
        fail('Unexpected technical reader.')
    credential=service_account.Credentials.from_service_account_info(info,scopes=['https://www.googleapis.com/auth/drive.readonly'])
    credential.refresh(Request())
    queue_id=scope['queueId']
    if not re.fullmatch(r'[A-Za-z0-9_-]+',queue_id):
        fail('Invalid queue source.')
    url='https://www.googleapis.com/drive/v3/files/'+queue_id
    meta=get(url,credential.token,{'fields':'id,parents,trashed,mimeType,owners(emailAddress),permissions(type,role,emailAddress)','supportsAllDrives':'true'})
    if meta.get('id')!=queue_id or meta.get('trashed') or meta.get('mimeType')!='application/vnd.google-apps.spreadsheet':
        fail('Unverified queue object.')
    if meta.get('parents') and meta['parents'] != [scope['folderId']]:
        fail('Unexpected queue location.')
    # Drive can elide an unshared parent and the permissions list when the caller has Reader on a file.
    # The independently pinned immutable ID and owner are always required; the live writer checks full ACLs.
    if [o.get('emailAddress') for o in meta.get('owners',[])] != [scope['owner']]:
        fail('Unverified queue owner.')
    if meta.get('permissions'):
        grants={(p.get('type'),p.get('role'),p.get('emailAddress')) for p in meta['permissions']}
        if grants != {('user','owner',scope['owner']),('user','reader',scope['service'])}:
            fail('Unexpected queue access.')
    def rows(start,end):
        target=f"'Packets'!A{start}:G{end}"
        return get('https://sheets.googleapis.com/v4/spreadsheets/'+queue_id+'/values/'+quote(target,safe=''),credential.token,
                   {'valueRenderOption':'UNFORMATTED_VALUE'}).get('values',[])
    return rows


def run(scope,rows,token=None,send=request):
    inventory=packets(rows)
    data=[]
    for packet_id,packet in inventory:
        for row in records_for(packet,scope): data.append(row)
    counts={'packets':len(inventory),'records':len(data),'imported':0,'unchanged':0,'replayed':0,'mode':'publish' if token else 'dry-run'}
    if token:
        for offset in range(0,len(data),25):
            group=data[offset:offset+25];body={'records':group}
            ack=send(ENDPOINT,token,payload=body,key=digest(body))
            if not isinstance(ack,dict) or any(type(ack.get(k)) is not int or ack[k]<0 for k in ('imported','unchanged')) or type(ack.get('replayed')) is not bool or ack['imported']+ack['unchanged']!=len(group):
                fail('Invalid private import receipt.')
            if ack['replayed']:
                counts['replayed']+=1
            else:
                counts['imported']+=ack['imported']
                counts['unchanged']+=ack['unchanged']
    return counts


def cursor_mac(key, value):
    return hmac.new(key.encode(), canonical(value).encode(), hashlib.sha256).hexdigest()


def cursor_position(path, token, scope, baseline):
    if not path.exists():
        return 2, ''
    value=json.loads(path.read_text())
    item=value.get('checkpoint',{})
    if not token or not hmac.compare_digest(str(value.get('mac','')),cursor_mac(token,item)):
        fail('Unsigned private consumer checkpoint.')
    if item.get('queueHash') != digest(scope['queueId']) or item.get('baseline')!=baseline:
        fail('Unverified consumer checkpoint binding.')
    n=item.get('nextRow')
    if type(n) is not int or n<2: fail('Invalid consumer checkpoint.')
    anchor=item.get('anchor','')
    if (n==2 and anchor) or (n>2 and not re.fullmatch('[a-f0-9]{64}',anchor)):
        fail('Invalid consumer checkpoint anchor.')
    return n,anchor


def checkpoint(path,token,scope,baseline,position,anchor):
    from sync_intake import save
    item={'queueHash':digest(scope['queueId']),'baseline':baseline,'nextRow':position,'anchor':anchor}
    save(path,{'checkpoint':item,'mac':cursor_mac(token,item)})


def drain(scope, read, token=None, path=None, baseline='', send=request, limit=150):
    if read(1,1)!=[HEADER]: fail('Queue header mismatch.')
    start,anchor=cursor_position(path,token,scope,baseline) if token and path else (2,'')
    if anchor:
        prior=read(start-1,start-1)
        if len(prior)!=1 or len(prior[0])!=7 or prior[0][0]!=anchor or prior[0][1]!=prior[0][2]:
            fail('Queue history changed behind the signed checkpoint.')
    report={'packets':0,'records':0,'imported':0,'unchanged':0,'replayed':0,'mode':'publish' if token else 'dry-run'}
    pending=[]
    next_row=start
    while report['packets']<limit:
        window=read(next_row,next_row+63)
        if not window: break
        for row in window:
            if len(row)!=7 or not str(row[1]).isdigit() or not str(row[2]).isdigit():
                fail('Invalid private queue row.')
            if pending and row[0]!=pending[0][0] or int(row[1])!=len(pending)+1 or not 1<=int(row[2])<=512:
                fail('Invalid packet boundary.')
            pending.append(row);next_row+=1
            if len(pending)==int(row[2]):
                ack=run(scope,[HEADER,*pending],token,send)
                for k in ('packets','records','imported','unchanged','replayed'):report[k]+=ack[k]
                if token and path:checkpoint(path,token,scope,baseline,next_row,row[0])
                pending=[]
            if report['packets']>=limit:break
        if len(window)<64:break
    if pending:fail('Incomplete private queue packet.')
    if token and path and not path.exists():checkpoint(path,token,scope,baseline,next_row,'')
    return report


def main():
    cli=argparse.ArgumentParser();cli.add_argument('--publish',action='store_true');args=cli.parse_args()
    scope=json.loads(os.environ['ACQUISITION_QUEUE_CONFIG'])
    token=None
    if args.publish:
        if os.environ.get('ACQUISITION_QUEUE_ENABLED')!='1' or not re.fullmatch('[a-f0-9]{40}',os.environ.get('ACQUISITION_QUEUE_BASELINE_SHA','')):
            fail('Unverified baseline or paused publication.')
        token=os.environ['ACQUISITION_QUEUE_TOKEN'].strip()
        if len(token)<40:fail('Unconfigured source credential.')
    path=Path(os.environ['ACQUISITION_QUEUE_CURSOR']) if token else None
    print(json.dumps(drain(scope,google_queue_reader(scope),token,path,os.environ.get('ACQUISITION_QUEUE_BASELINE_SHA','')),sort_keys=True))


if __name__=='__main__':
    try: main()
    except Exception as error:
        print('Acquisition queue failed ('+type(error).__name__+'). No source values logged.',file=sys.stderr)
        sys.exit(1)
