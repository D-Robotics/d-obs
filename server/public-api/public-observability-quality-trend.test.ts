import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensurePublicObservabilityQualitySchema } from './public-observability-quality-store.js';
import { qualityDefinitionsQuery, readPairedQuality, readQualityTrend } from './public-observability-quality-trend.js';

test('legacy score tables only select optional columns that are present', () => {
  const query = qualityDefinitionsQuery({ studio_public_observability_scores: ['name', 'source'] });
  assert.match(query ?? '', /null::text as model_version/);
  assert.match(query ?? '', /'manual'::text as evaluator/);
  assert.doesNotMatch(query ?? '', /from public\.studio_public_observability_evaluations/);
  assert.equal(qualityDefinitionsQuery({}), null);
});

const database = process.env.DOBS_QUALITY_TEST_PG;
test('Postgres separates definitions and compares recorded cohorts without exporting case identifiers', { skip: !database }, async () => {
  const { default: pg } = await import('pg' as string);
  const pool = new pg.Pool({ connectionString: database });
  try {
    const distinct = await pool.query('select current_database() as name');
    assert.match(distinct.rows[0].name, /^dobs_quality_fixture/);
    const empty = await readQualityTrend(pool, 7);
    assert.equal(empty.configured, true);
    assert.equal(empty.series.length, 7);
    assert.deepEqual(empty.definitions, []);
    await ensurePublicObservabilityQualitySchema(pool);
    const fixtures: Array<[string,string,string,string,number,string,string,string,string,number,string,object,number]> = [
      ['a-old','acct-a','production','one',0.2,'review-v1','case-set-v1','base','p1',0.7,'failed',{},90],
      ['a-new','acct-a','production','one',0.8,'review-v1','case-set-v1','base','p1',0.7,'passed',{groundTruthRef:'private-case-reference'},60],
      ['b','acct-b','production','one',0.5,'review-v1','case-set-v1','base','p1',0.7,'failed',{},30],
      ['c','acct-a','production','two',0.9,'review-v1','case-set-v1','candidate','p2',0.7,'passed',{},30],
      ['d','acct-a','staging','two',0.1,'review-v1','case-set-v1','candidate','p2',0.7,'failed',{},30],
      ['e','acct-a','production','two',0.1,'review-v1','case-set-v1','candidate','p2',0.6,'failed',{},30],
    ];
    for (const row of fixtures) {
      await pool.query(`insert into public.studio_public_observability_evaluations
        (evaluation_id, account_scope_id, environment, run_id, name, value, evaluator, dataset,
         model_version,prompt_version,threshold,status,metadata,created_at)
        values ($1,$2,$3,$4,'correctness',$5,$6,$7,$8,$9,$10,$11,$12::jsonb,now()-make_interval(secs=>$13::int))`, row);
    }
    const result = await readQualityTrend(pool, 7);
    assert.equal(result.totals.evaluationCount, fixtures.length);
    assert.equal(result.totals.avgScore, null);
    assert.equal(result.definitionCount, 3);
    const main = result.definitions.find((row) => row.environment === 'production' && row.threshold === 0.7);
    assert.ok(main);
    assert.equal(main.samples, 3);
    assert.equal(main.versionedSamples, 3);
    assert.deepEqual(main.variants.map(({ modelVersion, samples, passed, rated, caseReferences }) =>
      [modelVersion, samples, passed, rated, caseReferences]), [
      ['base', 2, 1, 2, 1], ['candidate', 1, 1, 1, 0],
    ]);
    assert.doesNotMatch(JSON.stringify(result), /private-case-reference|acct-a|acct-b/);
    // Same name, environment and dataset are required before the latest outcome per
    // account/case/version is chosen. Run IDs alone are never used for pairing.
    const cases: Array<[string, string, string, string, string, number, string, string, string|number|null, number]> = [
      ['r1','owner-a','production','base','pair-v1',0.7,'passed','first','private-regression',120],
      ['r2','owner-a','production','candidate','pair-v1',0.7,'passed','second','private-regression',120],
      ['r3','owner-a','production','candidate','pair-v1',0.7,'failed','retry','private-regression',30],
      ['r4','owner-a','production','base','pair-v1',0.7,'failed','third','private-recovered',30],
      ['r5','owner-a','production','candidate','pair-v1',0.7,'passed','fourth','private-recovered',30],
      ['r6','owner-a','production','base','pair-v1',0.7,'passed','cross-1','private-shared',30],
      ['r7','owner-b','production','candidate','pair-v1',0.7,'failed','cross-2','private-shared',30],
      ['r8','owner-a','production','base','pair-v1',0.7,'passed','unidentified',null,30],
      ['r9','owner-b','production','candidate','pair-v1',0.7,'failed','unidentified',2,30],
      ['r10','owner-a','staging','candidate','pair-v1',0.7,'failed','different-env','private-regression',30],
      ['r11','owner-a','production','candidate','pair-v2',0.7,'passed','different-dataset','private-regression',30],
      ['r12','owner-a','production','candidate','pair-v1',0.6,'passed','different-rule','private-regression',30],
      ['r13','owner-a','production','base','pair-v1',0.7,'unrated','unrated-base','private-unrated',30],
      ['r14','owner-a','production','candidate','pair-v1',0.7,'failed','unrated-candidate','private-unrated',30],
    ];
    for (const [id,owner,environment,variant,dataset,threshold,status,runId,ref,seconds] of cases) {
      await pool.query(`insert into public.studio_public_observability_evaluations
        (evaluation_id,account_scope_id,environment,run_id,name,value,evaluator,dataset,model_version,threshold,status,metadata,created_at)
        values ($1,$2,$3,$4,'paired-rubric',0.5,'paired-evaluator',$5,$6,$7,$8,$9::jsonb,now()-make_interval(secs=>$10::int))`,
        [id,owner,environment,runId,dataset,variant,threshold,status,{groundTruthRef:ref},seconds]);
    }
    const next = await readQualityTrend(pool, 7);
    const def = next.definitions.find(row=>row.name==='paired-rubric'&&row.environment==='production'&&row.dataset==='pair-v1'&&row.threshold===0.7);
    assert.ok(def);
    assert.match(def.id,/^[a-f0-9]{64}$/);
    const base = def.variants.find(row=>row.modelVersion==='base');
    const candidate = def.variants.find(row=>row.modelVersion==='candidate');
    assert.ok(base&&candidate);
    const selected = {days:7,definitionId:def.id,baselineId:base.id,candidateId:candidate.id};
    const pairs = await readPairedQuality(pool,selected);
    assert.equal(pairs.state,'ready');
    assert.equal(pairs.caseCount,5);
    assert.equal(pairs.pairedCount,3);
    assert.deepEqual(pairs.counts,{new_failure:1,fixed:1,candidate_missing:1,baseline_missing:1,unrated:1,unchanged:0});
    assert.equal(pairs.baselineUnidentified,1);
    assert.equal(pairs.candidateUnidentified,1);
    assert.deepEqual(pairs.details[0],{caseNumber:1,state:'new_failure',baseline:'passed',candidate:'failed'});
    assert.doesNotMatch(JSON.stringify(pairs),/private-|owner-|unidentified|first|retry/);
    assert.equal((await readPairedQuality(pool,{...selected,candidateId:'f'.repeat(64)})).state,'comparable_records_missing');

  } finally { await pool.end(); }
});
