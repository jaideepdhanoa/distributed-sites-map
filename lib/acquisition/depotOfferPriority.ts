// Only pass SQL expressions supplied by the caller's query. Source status keys in
// historical imports can differ in case or contain surrounding whitespace.
export function depotSourceStageSql(payload: string) {
  return `(SELECT trim(f.value) FROM jsonb_each_text(COALESCE(${payload}->'facts','{}'::jsonb)) f
    WHERE lower(trim(f.key))='status' AND trim(f.value)<>'' ORDER BY f.key LIMIT 1)`;
}

export function depotOfferPrioritySql(stage: string, decision: string) {
  const normalized = `lower(trim(COALESCE(${stage},'')))`;
  return `CASE
    WHEN ${decision}='pass' THEN 4
    WHEN ${normalized} IN ('loi pursuit','in loi','loi') THEN 0
    WHEN ${decision}='pursue' OR ${normalized} IN ('shortlist pursuit','lease pursuit','pursue','pursuing') THEN 1
    WHEN ${normalized} IN ('shortlist backup','backup','shortlisted') THEN 2
    WHEN ${decision}='hold' THEN 3
    WHEN ${normalized} IN ('dropped','eliminated','rejected','withdrawn','dead','contracted','under contract','lease signed') THEN 4
    ELSE 3 END`;
}
