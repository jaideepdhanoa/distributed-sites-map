// Source-side relay, usable in Node without dependencies. Only ciphertext is returned.
import {createHash, createPublicKey, randomBytes, createCipheriv, publicEncrypt, constants} from 'node:crypto';
const hash = data => createHash('sha256').update(data).digest('hex');
const base64 = data => data.toString('base64');
const insist = (value) => { if (!value) throw Error('Invalid source evidence or relay binding'); };
const canonical = value => JSON.stringify(value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,x])=>[key,JSON.parse(canonical(x))])) : value);
const stringField = (s,max) => { insist(typeof s==='string' && !s.includes('\0') && s.length<=max); return s.trim(); };
export function project(p, config) {
  insist(p && Object.keys(p).sort().join(',')==='classification,items,labelIds,messageId,profileEmail,receivedAt,threadId');
  const owner=config.mailbox.toLowerCase();
  insist(p.profileEmail.toLowerCase()===owner && p.classification==='confirmed' && Array.isArray(p.labelIds) && p.labelIds.includes(config.label));
  insist([p.messageId,p.threadId].every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,200}$/.test(id)));
  insist(typeof p.receivedAt==='string' && /(?:Z|[+-]\d\d:\d\d)$/.test(p.receivedAt));
  const date=new Date(p.receivedAt).toISOString();
  const id=hash(JSON.stringify([owner,p.messageId]));
  const locations=new Set();
  insist(Array.isArray(p.items)&&p.items.length>0&&p.items.length<=300);
  const records=p.items.map(item=>{
    insist(Object.keys(item).every(k=>['kind','location','evidence','address','propertyReference','market'].includes(k)));
    const {kind}=item, location=stringField(item.location,400).toLowerCase();
    insist(['lead','unresolved'].includes(kind)&&location&&!locations.has(location));locations.add(location);
    const address=stringField(item.address||'',1000), parcel=stringField(item.propertyReference||'',1000);
    const evidence=stringField(item.evidence,6500),market=stringField(item.market||'',120)||'Unassigned';
    insist(evidence&&(kind==='unresolved'||address||parcel)&&[address,parcel].every(s=>!s||evidence.toLowerCase().includes(s.toLowerCase())));
    insist(!/[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\(\d{3}\)\s*|\b\d{3}[-. ])\d{3}[-. ]\d{4}\b/i.test(evidence));
    const facts={'Submission date':date,'Intake channel':'Forwarded acquisition submission'};
    if(parcel) facts['Property reference']=parcel;
    const row={sourceSystem:'gmail',sourceKey:id+'/option/'+hash(JSON.stringify(location)).slice(0,24),recordKind:kind,
      sourceUrl:'https://mail.google.com/mail/u/'+encodeURIComponent(owner)+'/#all/'+p.threadId,
      observedAt:date,sourceUpdatedAt:date,sourceText:evidence,market,siteName:address||parcel||'Forwarded property for review',facts};
    if(address) row.address=address;
    row.revision=hash(canonical(row));return row;
  });
  return [id,{v:1,purpose:'observation',records}];
}
export function seal(config, packet) {
  const pub=Buffer.from(config.publicKey,'base64'),kid=hash(pub);insist(kid===config.keyId);
  const recipient=createPublicKey({key:pub,format:'der',type:'spki'});insist(recipient.asymmetricKeyType==='rsa'&&recipient.asymmetricKeyDetails.modulusLength>=3072);
  const [id,body]=packet===null?[hash(JSON.stringify(['synthetic-probe',config.challenge])),{v:1,purpose:'probe',challenge:config.challenge}]:project(packet,config);
  const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from('moove-acquisition-gmail-relay-v1|https://distributedsites.com/api/acquisition/import|'+kid+'|'+id));
  const ct=Buffer.concat([cipher.update(Buffer.from(JSON.stringify(body))),cipher.final(),cipher.getAuthTag()]);
  const wrapped=publicEncrypt({key:recipient,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},key);
  const envelope=JSON.stringify({v:1,kid,id,iv:base64(iv),key:base64(wrapped),ct:base64(ct)});
  const chunks=envelope.match(/.{1,35000}/g);return chunks.map((part,index)=>[id,index+1,chunks.length,part]);
}
