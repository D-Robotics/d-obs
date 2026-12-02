import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readOntologyQueryStream, SemanticQueryError } from './semantic-engine-query.js';

const statement = 'SELECT SUM(fallback_executed_count) FROM public.gateway_route_metrics';
const result = (sql: string, rows: unknown) => ({
  type:'result',
  answer:{response:'确认执行 2 次。',sql_code:sql,sql_response_from_db:rows,thoughts:'internal'},
});

function stream(events: unknown[], ending=true) {
  const payload = events.map(event=>'data: '+JSON.stringify(event)+'\r\n\r\n').join('') +
    (ending?'data: [DONE]\r\n\r\n':'');
  const bytes = new TextEncoder().encode(payload);
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for(let i=0;i<bytes.length;i+=11) controller.enqueue(bytes.slice(i,i+11));
      controller.close();
    },
  }),{headers:{'content-type':'text/event-stream'}});
}

test('ontology receipts require an execution event and formatted result rows', async () => {
  const actual = await readOntologyQueryStream(stream([
    {type:'step',thought:'internal reasoning'},
    {type:'sql',sql:statement+';'},
    result(statement,[JSON.stringify([{confirmed:2,missing:null}])]),
  ]));
  assert.deepEqual(actual,{
    status:'executed',answer:'确认执行 2 次。',sql:statement,
    columns:['confirmed','missing'],rows:[[2,null]],totalRows:1,
  });
});

test('a result with SQL but no matching execution event is rejected', async () => {
  for (const events of [
    [result(statement,[{confirmed:2}])],
    [{type:'sql',sql:statement+' LIMIT 1'},result(statement,[{confirmed:2}])],
  ]) {
    await assert.rejects(readOntologyQueryStream(stream(events)),
      (e)=>e instanceof SemanticQueryError && e.code==='semantic_execution_unverified');
  }
});

test('non-answer, empty result, and truncated transport stay distinct', async () => {
  const abstention = await readOntologyQueryStream(stream([{type:'result',answer:{response:'没有足够数据。',sql_code:''}}]));
  assert.deepEqual(abstention,{status:'not_answerable',answer:'没有足够数据。'});
  assert.deepEqual(await readOntologyQueryStream(stream([{type:'sql',sql:statement},result(statement,['[]'])])),{
    status:'executed',answer:'确认执行 2 次。',sql:statement,columns:[],rows:[],totalRows:0,
  });
  await assert.rejects(readOntologyQueryStream(stream([{type:'sql',sql:statement},result(statement,[{n:1}])],false)),
    (e)=>e instanceof SemanticQueryError && e.code==='semantic_engine_invalid_response');
});

test('row display is bounded while retaining the actual returned count', async () => {
  const rows = Array.from({length:75},(_,index)=>({n:index}));
  const receipt = await readOntologyQueryStream(stream([{type:'sql',sql:statement},result(statement,rows)]));
  assert.equal(receipt.status,'executed');
  if (receipt.status === 'executed') {
    assert.equal(receipt.totalRows,75);
    assert.equal(receipt.rows.length,50);
  }
});
