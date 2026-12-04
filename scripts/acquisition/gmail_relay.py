"""Seal individually approved property evidence at intake and deliver it to the private import API."""
from __future__ import annotations
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import sys
from urllib.parse import quote

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ENDPOINT = 'https://distributedsites.com/api/acquisition/import'
DOMAIN = b'moove-acquisition-gmail-relay-v1|https://distributedsites.com/api/acquisition/import|'
HEADER = ['opaqueId','part','parts','ciphertext']
ID = re.compile(r'[A-Za-z0-9_-]{1,200}')
HEX = re.compile(r'[0-9a-f]{64}')


def encoded(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()


def digest(value):
    return hashlib.sha256(value).hexdigest()


def require(condition, message):
    if not condition: raise ValueError(message)


def b64(value):
    return base64.b64encode(value).decode('ascii')


def unb64(value):
    return base64.b64decode(value,validate=True)


def canon_date(value):
    dt=datetime.fromisoformat(value.replace('Z','+00:00'))
    require(dt.tzinfo is not None,'Missing source timezone')
    return dt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')


def clean(value,limit):
    require(isinstance(value,str) and '\0' not in value and len(value.encode('utf-16-le'))<=2*limit,'Invalid source field')
    return value.strip()


def project(packet,mailbox,label):
    require(set(packet)=={'profileEmail','labelIds','classification','messageId','threadId','receivedAt','items'},'Unexpected message fields')
    require(packet['profileEmail'].casefold()==mailbox.casefold() and label in packet['labelIds'] and packet['classification']=='confirmed','Unadmitted mail')
    mid=packet['messageId'];thread=packet['threadId'];require(ID.fullmatch(mid) and ID.fullmatch(thread),'Invalid source identity')
    require(isinstance(packet['items'],list) and 1<=len(packet['items'])<=300,'Invalid option inventory')
    date=canon_date(packet['receivedAt']); owner=mailbox.casefold()
    message_key=digest(encoded([owner,mid])); records=[]; seen=set()
    for item in packet['items']:
        require(set(item)<= {'kind','location','evidence','address','propertyReference','market'},'Unexpected option fields')
        kind=item['kind'];require(kind in ('lead','unresolved'),'Unsupported source option')
        location=clean(item['location'],400).lower(); require(location and location not in seen,'Invalid option location');seen.add(location)
        address=clean(item.get('address',''),1000);parcel=clean(item.get('propertyReference',''),1000)
        evidence=clean(item['evidence'],6500);market=clean(item.get('market',''),120) or 'Unassigned'
        require(evidence and all(ident.casefold() in evidence.casefold() for ident in (address,parcel) if ident) and (kind=='unresolved' or address or parcel),'Ungrounded property evidence')
        require(not re.search(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\(\d{3}\)\s*|\b\d{3}[-. ])\d{3}[-. ]\d{4}\b',evidence),'Remove contact details from the excerpt')
        record={'sourceSystem':'gmail','recordKind':kind,'sourceKey':message_key+'/option/'+digest(encoded(location))[:24],
                'sourceUrl':'https://mail.google.com/mail/u/'+quote(owner,safe='')+'/#all/'+thread,'observedAt':date,'sourceUpdatedAt':date,
                'sourceText':evidence,'market':market,'siteName':address or parcel or 'Forwarded property for review',
                'facts':{'Submission date':date,'Intake channel':'Forwarded acquisition submission'}}
        if address:record['address']=address
        if parcel:record['facts']['Property reference']=parcel
        record['revision']=digest(encoded(record));records.append(record)
    return message_key,{'v':1,'purpose':'observation','records':records}


def wrapping():
    return padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()),algorithm=hashes.SHA256(),label=None)


def fingerprint(key):
    return digest(key.public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo))


def seal(key,identifier,payload):
    require(isinstance(key,rsa.RSAPublicKey) and key.key_size>=3072 and HEX.fullmatch(identifier),'Invalid relay recipient or packet')
    kid=fingerprint(key); content=AESGCM.generate_key(bit_length=256);nonce=os.urandom(12)
    aad=DOMAIN+kid.encode()+b'|'+identifier.encode()
    ciphertext=AESGCM(content).encrypt(nonce,encoded(payload),aad)
    return {'v':1,'kid':kid,'id':identifier,'iv':b64(nonce),'key':b64(key.encrypt(content,wrapping())),'ct':b64(ciphertext)}


def open_envelope(key,envelope,identifier):
    kid=fingerprint(key.public_key())
    require(set(envelope)=={'v','kid','id','iv','key','ct'} and envelope['v']==1 and envelope['kid']==kid and envelope['id']==identifier,'Unexpected relay recipient or packet')
    aes=key.decrypt(unb64(envelope['key']),wrapping())
    return json.loads(AESGCM(aes).decrypt(unb64(envelope['iv']),unb64(envelope['ct']),DOMAIN+kid.encode()+b'|'+identifier.encode()))


def envelope_rows(key,identifier,body):
    raw=encoded(seal(key,identifier,body)).decode('ascii');chunks=[raw[i:i+35000] for i in range(0,len(raw),35000)]
    return [[identifier,i,len(chunks),part] for i,part in enumerate(chunks,1)]


def open_rows(key,rows):
    require(rows and rows[0]==HEADER,'Encrypted queue header mismatch')
    parts={}
    for row in rows[1:]:
        require(len(row)==4,'Invalid encrypted queue row')
        oid,seq,total,chunk=row
        require(HEX.fullmatch(oid) and str(seq).isdigit() and str(total).isdigit() and 1<=int(seq)<=int(total)<=700 and isinstance(chunk,str) and len(chunk)<=35000,'Invalid encrypted parts')
        count,pieces=parts.setdefault(oid,(int(total),{}));seq=int(seq)
        require(count==int(total) and (seq not in pieces or pieces[seq]==chunk),'Conflicting encrypted parts');pieces[seq]=chunk
    for oid,(count,pieces) in parts.items():
        require(len(pieces)==count,'Missing encrypted part')
        yield oid,open_envelope(key,json.loads(''.join(pieces[i] for i in range(1,count+1))),oid)


def validate_observation(row,oid,mailbox):
    base={'sourceSystem','sourceKey','recordKind','sourceUrl','observedAt','sourceUpdatedAt',
          'sourceText','market','siteName','facts','revision'}
    require(set(row) in (base,base|{'address'}) and row['sourceSystem']=='gmail','Unexpected observation fields')
    require(re.fullmatch(oid+r'/option/[a-f0-9]{24}',row['sourceKey']) and HEX.fullmatch(row['revision']),'Invalid submission identity')
    require(row['revision']==digest(encoded({k:v for k,v in row.items() if k!='revision'})),'Observation checksum mismatch')
    prefix='https://mail.google.com/mail/u/'+quote(mailbox.lower(),safe='')+'/#all/'
    require(row['sourceUrl'].startswith(prefix) and ID.fullmatch(row['sourceUrl'][len(prefix):]),'Unexpected message link')
    require(row['observedAt']==row['sourceUpdatedAt'] and canon_date(row['observedAt']),'Unexpected observation date')
    facts=row['facts'];require(set(facts) in ({'Submission date','Intake channel'}, {'Submission date','Intake channel','Property reference'}),'Unexpected evidence facts')
    require(facts['Submission date']==row['observedAt'] and facts['Intake channel']=='Forwarded acquisition submission','Unverified intake channel')
    evidence=clean(row['sourceText'],6500);kind=row['recordKind'];address=clean(row.get('address',''),1000);parcel=clean(facts.get('Property reference',''),1000)
    require(clean(row['market'],120) and evidence and kind in ('lead','unresolved') and (kind=='unresolved' or address or parcel),'Invalid forwarded property')
    require(row['siteName']==(address or parcel or 'Forwarded property for review') and all(id.casefold() in evidence.casefold() for id in (address,parcel) if id),'Ungrounded property')
    require(not re.search(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\(\d{3}\)\s*|\b\d{3}[-. ])\d{3}[-. ]\d{4}\b',evidence),'Unexpected contact information')


def deliver_groups(groups,token,send):
    counts={'imported':0,'unchanged':0,'replayed':0}
    for items in groups:
        for i in range(0,len(items),25):
            body={'records':items[i:i+25]};n=len(body['records']);ack=send(ENDPOINT,token,payload=body,key=digest(encoded(body)))
            require(type(ack.get('replayed')) is bool and all(type(ack.get(k)) is int and ack[k]>=0 for k in ('imported','unchanged')) and ack['imported']+ack['unchanged']==n,'Invalid import receipt')
            if ack['replayed']:counts['replayed']+=n
            else:
                for k in ('imported','unchanged'):counts[k]+=ack[k]
    return counts


def source(args):
    key=serialization.load_der_public_key(unb64(args.public_key));require(fingerprint(key)==args.key_id,'Unexpected public key')
    if args.action=='probe':
        ident=digest(encoded(['synthetic-probe',args.challenge]));body={'v':1,'purpose':'probe','challenge':args.challenge}
    else:
        ident,body=project(json.load(sys.stdin),args.mailbox,args.label)
    print(json.dumps(envelope_rows(key,ident,body),separators=(',',':')))


def worker(args):
    from google.oauth2 import service_account
    from google.auth.transport.requests import Request
    from sync_intake import request
    cfg=json.loads(os.environ['ACQUISITION_GMAIL_RELAY_CONFIG']);google=json.loads(os.environ['GOOGLE_SERVICE_ACCOUNT_JSON'])
    require(google['client_email']==cfg['service'] and ID.fullmatch(cfg['sheet']),'Unexpected relay reader')
    cred=service_account.Credentials.from_service_account_info(google,scopes=['https://www.googleapis.com/auth/drive.readonly']);cred.refresh(Request())
    book=cfg['sheet'];meta=request('https://www.googleapis.com/drive/v3/files/'+book,cred.token,{'fields':'id,mimeType,trashed,owners(emailAddress)','supportsAllDrives':'true'})
    require(meta.get('id')==book and not meta.get('trashed') and meta.get('mimeType')=='application/vnd.google-apps.spreadsheet' and [v['emailAddress'].lower() for v in meta.get('owners',[])]==[cfg['mailbox'].lower()],'Unverified private relay source')
    rows=request('https://sheets.googleapis.com/v4/spreadsheets/'+book+'/values/'+quote("'Envelopes'!A:D",safe=''),cred.token,{'valueRenderOption':'UNFORMATTED_VALUE'}).get('values',[])
    key=serialization.load_pem_private_key(os.environ['ACQUISITION_GMAIL_RELAY_DECRYPTION_KEY'].encode(),password=None)
    require(fingerprint(key.public_key())==cfg['keyId'],'Unexpected private recipient')
    receipt={'probes':0,'confirmedMessages':0,'observations':0,'imported':0,'unchanged':0,'replayed':0};pending=[]
    for oid,payload in open_rows(key,rows):
        if payload.get('purpose')=='probe':
            expected={'v':1,'purpose':'probe','challenge':cfg['challenge']}
            require(payload==expected and oid==digest(encoded(['synthetic-probe',cfg['challenge']])), 'Unrecognized synthetic probe')
            receipt['probes']+=1; continue
        require(set(payload)=={'v','purpose','records'} and payload['v']==1 and payload['purpose']=='observation' and isinstance(payload['records'],list) and 1<=len(payload['records'])<=300,'Invalid sealed source')
        for row in payload['records']:
            validate_observation(row,oid,cfg['mailbox'])
        require(len({row['sourceKey'] for row in payload['records']})==len(payload['records']),'Repeated property in source')
        receipt['confirmedMessages']+=1;receipt['observations']+=len(payload['records']);pending.append(payload['records'])
    require(receipt['probes']==1, 'Missing scheduled cryptographic health receipt')
    if args.action=='deliver':
        require(os.environ.get('ACQUISITION_GMAIL_ENABLED')=='1' and re.fullmatch('[0-9a-f]{40}',os.environ.get('ACQUISITION_QUEUE_BASELINE_SHA','')),'Production release pending')
        token=os.environ['ACQUISITION_GMAIL_TOKEN'].strip();require(len(token)>=40,'Missing dedicated machine credential')
        if not pending:
            health=request(ENDPOINT,token)
            require(health.get('ready') is True and health.get('scope')=='gmail','Private production receiver was unverified')
            receipt['receiverReady']=True
        receipt.update(deliver_groups(pending,token,request))
    receipt['mode']=args.action;print(json.dumps(receipt,sort_keys=True))


def main():
    p=argparse.ArgumentParser();s=p.add_subparsers(dest='action',required=True)
    for action in ('probe','seal'):
        c=s.add_parser(action);c.add_argument('--public-key',required=True);c.add_argument('--key-id',required=True)
        if action=='probe':c.add_argument('--challenge',required=True)
        else:c.add_argument('--mailbox',required=True);c.add_argument('--label',required=True)
    s.add_parser('verify');s.add_parser('deliver');args=p.parse_args()
    if args.action in ('probe','seal'):source(args)
    else:worker(args)


if __name__=='__main__':
    try:main()
    except Exception as error:
        print('Private Gmail relay failed ('+type(error).__name__+').',file=sys.stderr);sys.exit(1)
