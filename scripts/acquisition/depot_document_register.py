"""Recover current flyer text and native hyperlinks from a private Sheets capture generation."""
from __future__ import annotations

from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlsplit


def url_hash(url):
    return hashlib.sha256(url.encode()).hexdigest()


def rows(path):
    with path.open() as f:
        return [json.loads(line) for line in f if line.strip()]


def normal(s):
    return ' '.join(str(s or '').casefold().split())


def letter(n):
    out = ''
    while n:
        n, k = divmod(n-1, 26)
        out = chr(65+k) + out
    return out


def field_urls(meta):
    if isinstance(meta, str):
        if re.match(r'^https?://', meta, re.I):
            yield meta
    elif isinstance(meta, list):
        for child in meta:
            yield from field_urls(child)
    elif isinstance(meta, dict):
        for k, v in meta.items():
            if k in {'uri','url','hyperlink','link','richLinkProperties','chip','chipRuns','userEnteredFormat',
                     'effectiveFormat','textFormat','textFormatRuns','format'}:
                yield from field_urls(v)


def capture_records(source_dir):
    root = Path(source_dir).resolve()/'sheets'
    selected = (root/'CURRENT').read_text().strip()
    if not re.fullmatch('[0-9a-f]{64}', selected):
        raise ValueError('Invalid capture generation')
    run = root/'runs'/selected
    current = {r['sourceKey']:r for r in rows(run/'import-records.jsonl') if r.get('recordKind')!='example'}
    evidence = rows(run/'row-evidence.jsonl')
    candidates = {r['sourceKey']:r for r in evidence if r['role']=='candidate'}
    history = {(r['sourceKey'],r['revision'],r['sourceUrl']):r for r in evidence if r['role']=='historical'}

    @lru_cache(None)
    def snapshot(name):
        f = (root/name).resolve()
        if (root/'raw').resolve() not in f.parents:
            raise ValueError('Invalid capture path')
        return json.loads(f.read_text())

    def cell(r, label):
        for sec in snapshot(r['snapshot'])['ranges']:
            header = next((row for row in sec['values'][:4] if label in [str(v).strip() for v in row]), None)
            if header is None:
                continue
            start = re.search(r'!\$?A\$?(\d+)', sec['range'])
            if not start:
                raise ValueError('Unexpected source range')
            c = [str(v).strip() for v in header].index(label)
            row = r['row']-int(start[1])
            if not 0 <= row < len(sec['values']):
                raise ValueError('Current referral is outside the captured range')
            vals = sec['values'][row]
            raw = str(vals[c] or '') if len(vals)>c else ''
            if raw.strip() != str(r['fields'].get(label) or '').strip():
                raise ValueError('Source cell changed')
            column = letter(c+1)
            a1 = column+str(r['row'])
            links = set(re.findall(r'https?://[^\s<>"]+', raw, re.I))
            links.update(field_urls((sec.get('cellData') or {}).get(a1,{})))
            links.update(field_urls(r.get('cells',{}).get(column,{})))
            formula_rows = sec.get('formulas') or []
            fs = (formula_rows[row] or []) if row<len(formula_rows) else []
            if c<len(fs) and isinstance(fs[c],str):
                h = re.match(r'^=\s*HYPERLINK\(\s*"(https?://[^"]+)"',fs[c],re.I)
                if h:
                    links.add(h[1])
            valid = {u for u in links if len(u)<=4000 and not re.search(r'[\s\x00-\x1f]',u) and urlsplit(u).hostname}
            return raw, r['sourceUrl'].split('&range=')[0]+'&range='+a1, valid
        return '', r['sourceUrl'], set()

    fields = {}
    records = {}
    for key, r in current.items():
        source = candidates[key]
        if source['revision'] != r['revision']:
            raise ValueError('Current revision is stale')
        value, current_cell, urls = cell(source,'Flyer / Links')
        fields[key] = (value,current_cell)
        for u in urls:
            records[key,u] = dict(sourceSystem=r['sourceSystem'], sourceKey=key, revision=r['revision'],
                                  locator=u, sourceCell=current_cell, origin="source", **({"sourceValue":value} if value.strip() else {}))
    uncertain = 0
    for h in rows(run/'historical-import.jsonl'):
        a = history[h['sourceKey'],h['revision'],h['sourceUrl']]
        av, archive_cell, urls = cell(a,'Flyer')
        if not urls:
            continue
        options = [k for k in h.get('addressMatches',[]) if k in current and
                   normal(a['market'])==normal(current[k]['market']) and
                   normal(candidates[k]['address'])==normal(a['address']) and
                   normal(candidates[k]['fields'].get('Source'))==normal(a['fields'].get('Source')) and
                   fields[k][0].strip()==av.strip()]
        if len(options)>1 and str(a['fields'].get('Index','')).isdigit():
            idx = int(a['fields']['Index'])
            matches = [k for k in options if (m:=re.search(r'(\d+)$',str(candidates[k]['fields'].get('Site ID') or '')))
                       and int(m[1])==idx]
            if len(matches)==1:
                options = matches
        if len(options)!=1:
            uncertain += 1
            continue
        key = options[0]
        r = current[key]
        for u in urls:
            record = records.setdefault((key,u),dict(sourceSystem=r['sourceSystem'],sourceKey=key,
                revision=r['revision'], locator=u, sourceCell=fields[key][1], origin='archive',
                matchBasis='Exact current address, referral source, market and native flyer field matched the archived referral.',
                **({'sourceValue':fields[key][0]} if fields[key][0].strip() else {})))
            prior = record.get('archiveCell')
            if prior and prior!=archive_cell:
                continue
            record.update(archiveCell=archive_cell)
            if h.get('evidenceId'):
                record['archiveEvidenceId'] = h['evidenceId']
    return list(records.values()), {'eligibleWorksheetRecords':len(current),'referencesWithURL':len(records),
                                   'ambiguousArchivedCells':uncertain}


def rights_for(record, policy):
    """File-specific image rights never follow a broad source extraction grant."""
    sheet = ':'.join(record['sourceKey'].split(':')[:2])
    matches = []
    for grant in policy.get('extractionGrants',[]):
        if grant.get('sourceSystem') != record['sourceSystem']:
            continue
        exact = (grant.get('sourceKey')==record['sourceKey'] and grant.get('revision')==record['revision']
                 and grant.get('locatorHash')==url_hash(record['locator']))
        scope = (record['sourceSystem']=='sheets' and grant.get('worksheet')==sheet and not grant.get('sourceKey'))
        if (exact or scope) and str(grant.get('rightsBasis','')).strip():
            matches.append((int(exact),grant))
    if not matches:
        return {}
    level = max(n for n,_ in matches)
    chosen = [g for n,g in matches if n==level]
    if len(chosen)!=1:
        raise ValueError('Conflicting extraction grants')
    grant = chosen[0]
    return {'rightsBasis':grant['rightsBasis'],'allowPageImages':level==1 and grant.get('allowPageImages') is True}
