import copy
import json
from pathlib import Path
import subprocess
import unittest

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from gmail_relay import (HEADER, b64, deliver_groups, digest, encoded, envelope_rows, fingerprint,
                         open_rows, project, validate_observation)


class TestPrivateGmailRelay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key=rsa.generate_private_key(public_exponent=65537,key_size=3072)
        pub=cls.key.public_key()
        cls.config={'mailbox':'owner@example.test','label':'confirmed','challenge':'synthetic challenge',
                    'keyId':fingerprint(pub),'publicKey':b64(pub.public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo))}

    def setUp(self):
        self.packet={'profileEmail':'owner@example.test','labelIds':['confirmed'],'classification':'confirmed','messageId':'test-m','threadId':'test-t',
                     'receivedAt':'2026-01-02T09:00:00Z','items':[{'kind':'lead','location':'body/1','address':'3 Test Way',
                     'market':'Sample','evidence':'3 Test Way is offered for lease.'}, {'kind':'unresolved','location':'map/2',
                     'evidence':'A second potential site is marked on the image.'}]}

    def node_seal(self,packet):
        module=(Path(__file__).parent/'gmail_seal.mjs').resolve().as_uri()
        js="import{seal}from "+json.dumps(module)+";let x='';for await(const b of process.stdin)x+=b;const[c,p]=JSON.parse(x);console.log(JSON.stringify(seal(c,p)));"
        done=subprocess.run(['node','--input-type=module','-e',js],input=encoded([self.config,packet]),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True)
        return json.loads(done.stdout)

    def test_node_crypto_receipt_opens_in_independent_worker(self):
        encrypted=self.node_seal(None)
        self.assertNotIn(self.config['challenge'],str(encrypted))
        [(ident,opened)]=open_rows(self.key,[HEADER]+encrypted)
        self.assertEqual(ident,digest(encoded(['synthetic-probe',self.config['challenge']])))
        self.assertEqual(opened,{'v':1,'purpose':'probe','challenge':self.config['challenge']})

    def test_only_confirmed_property_observations_survive_seal_and_replay(self):
        self.packet['items'][0]['evidence'] += '\nRent:'
        encrypted=self.node_seal(self.packet)
        self.assertNotIn('3 Test Way',str(encrypted))
        [(ident,payload)]=open_rows(self.key,[HEADER]+encrypted+encrypted)
        self.assertEqual(len(payload['records']),2)
        self.assertEqual((ident,payload),project(self.packet,self.config['mailbox'],self.config['label']))
        first=payload['records'][0]
        self.assertEqual(first['recordKind'],'lead')
        self.assertEqual(first['sourceText'],self.packet['items'][0]['evidence'])
        self.assertEqual(set(first['facts']),{'Submission date','Intake channel'})
        for row in payload['records']:
            validate_observation(row,ident,self.config['mailbox'])
        saved=set()
        def sink(endpoint,token,payload,key):
            self.assertEqual(endpoint,'https://distributedsites.com/api/acquisition/import')
            self.assertEqual(token,'synthetic')
            self.assertEqual(key,digest(encoded(payload)))
            replay=key in saved;saved.add(key)
            return {'imported':len(payload['records']),'unchanged':0,'replayed':replay}
        once=deliver_groups([payload['records']],'synthetic',sink)
        twice=deliver_groups([payload['records']],'synthetic',sink)
        self.assertEqual(once,{'imported':2,'unchanged':0,'replayed':0})
        self.assertEqual(twice,{'imported':0,'unchanged':0,'replayed':2})
        self.assertEqual(len(saved),1)

    def test_missing_or_corrupt_parts_fail_closed(self):
        ident,payload=project(self.packet,self.config['mailbox'],self.config['label'])
        large={'v':1,'purpose':'probe','challenge':'x'*40000}
        rows=envelope_rows(self.key.public_key(),ident,large)
        self.assertGreater(len(rows),1)
        with self.assertRaises(ValueError):list(open_rows(self.key,[HEADER]+rows[:-1]))
        ciphertext=self.node_seal(self.packet)
        env=json.loads(ciphertext[0][3]);env['ct']=('A' if env['ct'][0]!='A' else 'B')+env['ct'][1:]
        ciphertext[0][3]=json.dumps(env,separators=(',',':'))
        with self.assertRaises(InvalidTag):list(open_rows(self.key,[HEADER]+ciphertext))

    def test_admission_identity_and_field_minimization(self):
        for perturb in ({'profileEmail':'wrong@example.test'},{'labelIds':[]},{'classification':'review'},{'recipients':['outsider']}):
            with self.assertRaises(ValueError):project({**self.packet,**perturb},self.config['mailbox'],self.config['label'])
        for change in ({'address':'6 Invented St'},{'evidence':'3 Test Way, contact owner@example.test'},{'phone':'private contact field'}):
            p=copy.deepcopy(self.packet);p['items'][0].update(change)
            with self.assertRaises(ValueError):project(p,self.config['mailbox'],self.config['label'])
        ident,payload=project(self.packet,self.config['mailbox'],self.config['label'])
        bad={**payload['records'][0],'visibility':'workspace'}
        with self.assertRaises(ValueError):validate_observation(bad,ident,self.config['mailbox'])
