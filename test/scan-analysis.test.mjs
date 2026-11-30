// Scan analysis (src/scan-analysis.js) and first checks for scan-code to-dos (src/ops.js).
// AI is faked (SSE streams like Workers AI); D1 is node:sqlite with the real migrations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  MAX_ANALYSIS_ATTEMPTS, STALE_ANALYSIS_SEC, analysisReplyLines, markAnalysisRunning, parseAnalysisJson, queueAnalysis,
  SCAN_PROMPT, runQueuedAi, runQueuedAnalyses, validateAnalysis, verdictOf,
} from '../src/scan-analysis.js';
import { runQueuedFirstChecks } from '../src/ops.js';
import { processReport, replyText } from '../src/email.js';

const codes = [{ code: 'P0171' }, { code: 'P0174' }];

test('validateAnalysis keeps the expected shape and drops codes not on the scan', () => {
  const a = validateAnalysis({
    headline: 'Both banks running lean', safe_to_drive: 'caution', verdict_why: 'Fine short term.',
    connection: 'Both lean codes point to one vacuum leak.',
    codes: [{ code: 'p0171', meaning: 'Bank 1 lean', likely_causes: ['vacuum leak'], urgency: 'HIGH' }, { code: 'P0420', meaning: 'invented' }, { code: 'P0171', meaning: 'dupe' }],
    check_first: ['Listen for a hiss at the intake'], extra: 'ignored',
  }, codes);
  assert.equal(a.safe_to_drive, 'caution');
  assert.deepEqual(a.codes.map(c => c.code), ['P0171']);
  assert.equal(a.codes[0].urgency, 'high');
  assert.equal(a.extra, undefined);
  assert.match(a.warning, /AI-generated/);
});

test('validateAnalysis rejects answers without a headline or a usable verdict', () => {
  assert.equal(validateAnalysis({ headline: 'x', safe_to_drive: 'maybe' }, codes), null);
  assert.equal(validateAnalysis({ safe_to_drive: 'yes' }, codes), null);
  assert.equal(validateAnalysis(null, codes), null);
  assert.equal(validateAnalysis([], codes), null);
});

test('local-model shapes: verdict words, codes keyed by code, lone strings and object items', () => {
  assert.equal(verdictOf('Yes'), 'yes'); assert.equal(verdictOf(true), 'yes'); assert.equal(verdictOf('Do not drive'), 'no');
  assert.equal(verdictOf('CAUTION.'), 'caution'); assert.equal(verdictOf(false), 'no'); assert.equal(verdictOf('perhaps'), null);
  const a = validateAnalysis({ headline: 'Lean', safe_to_drive: 'No', check_first: 'Check the PCV hose',
    codes: { P0174: { meaning: 'Bank 2 lean', likely_causes: [{ cause: 'intake leak' }, 'MAF'] }, P0300: 'not on the scan' } }, codes);
  assert.equal(a.safe_to_drive, 'no');
  assert.deepEqual(a.check_first, ['Check the PCV hose']);
  assert.deepEqual(a.codes, [{ code: 'P0174', meaning: 'Bank 2 lean', likely_causes: ['intake leak', 'MAF'], urgency: 'medium' }]);
});

test('parseAnalysisJson tolerates think blocks, fences, prose, trailing commas and curly quotes', () => {
  const want = { headline: 'Lean', safe_to_drive: 'yes' };
  assert.deepEqual(parseAnalysisJson('<think>maybe {"headline": nope} or {"x": 1}</think>\n{"headline": "Lean", "safe_to_drive": "yes"}'), want);
  assert.deepEqual(parseAnalysisJson('Here you go:\n```json\n{"headline": "Lean", "safe_to_drive": "yes",}\n```\nHope that helps.'), want);
  assert.deepEqual(parseAnalysisJson('{“headline”: “Lean”, “safe_to_drive”: “yes”}'), want);
  assert.deepEqual(parseAnalysisJson('reasoning ends here</think>{"headline": "Lean", "safe_to_drive": "yes"}'), want);
  assert.deepEqual(parseAnalysisJson('{"note": "first"} then {"headline": "Lean", "safe_to_drive": "yes"}'), want, 'the object with a headline wins');
  assert.equal(parseAnalysisJson('I could not read the report.'), null);
  assert.equal(parseAnalysisJson(''), null);
});

test('reply lines: verdict, checks, research note; queued and failed runs', () => {
  const a = { ...validateAnalysis({ headline: 'Lean', safe_to_drive: 'yes', check_first: ['a', 'b'] }, codes), research_job_id: 'j1' };
  const t = analysisReplyLines(a).join('\n');
  assert.match(t, /Safe to drive: yes/);
  assert.match(t, /1\. a/);
  assert.match(t, /Deep research is queued/);
  assert.match(analysisReplyLines({ error: 'timeout' }).join('\n'), /retries in the background/);
  assert.match(analysisReplyLines({ queued: true }).join('\n'), /running in the background/);
  assert.deepEqual(analysisReplyLines(null), []);
});

// ---------- end to end over the queue: fake AI + D1 shim
const enc = new TextEncoder();
const sse = text => new ReadableStream({ start(c) {
  c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
  c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
  c.close();
} });
const GOOD = JSON.stringify({ headline: 'Both banks lean: look for one vacuum leak', safe_to_drive: 'caution', verdict_why: 'OK for short trips.', connection: 'Same cause.',
  codes: [{ code: 'P0171', meaning: 'Bank 1 lean', likely_causes: ['vacuum leak'], urgency: 'medium' }, { code: 'P0300', meaning: 'Random misfire', likely_causes: ['lean misfire'], urgency: 'high' }],
  check_first: ['Listen for a hiss'] });
const FIRST = '1. **First things to check, cheapest first**: listen for a vacuum hiss at the intake ($0).\n2. **OK to drive?** Short trips.';

function fakeAi({ scan = [] } = {}) {
  const calls = [];
  return { calls, async run(model, body) {
    const sys = String(body.messages?.[0]?.content || '');
    const kind = sys === SCAN_PROMPT ? 'scan' : body.stream ? 'first_checks' : 'extract';
    calls.push({ model, kind, body });
    const text = kind === 'scan' ? (scan.length ? scan.shift() : 'Sorry, I could not work out what this report means for the car.') : kind === 'first_checks' ? FIRST : '{}';
    return body.stream ? sse(text) : { choices: [{ message: { content: text }, finish_reason: 'stop' }] };
  } };
}
function makeEnv(ai, extra = {}) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) db.exec(readFileSync(`migrations/${f}`, 'utf8'));
  db.exec(readFileSync(new URL('./fixtures/garage.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  const kv = new Map();
  return { db, env: { DB: { prepare: sql => stmt(sql), batch: async list => Promise.all(list.map(s => s.all())) },
    FILES: { put: async (k, v) => kv.set(k, v), get: async k => kv.get(k) ?? null, delete: async k => kv.delete(k) }, AI: ai, ...extra } };
}
const sedan = db => db.prepare("SELECT * FROM cars WHERE id = 'car-sedan'").get();
const report = (env, db, analyze) => processReport(env, { from: 'me@example.com', subject: 'scan', text: 'Topdon report. Codes: P0171 System too lean bank 1, P0300 Random misfire.', html: '', attachments: [], forceCar: sedan(db), analyze });

test('uploaded scan: queued; code to-dos wait for the analysis, then get code-specific first checks', async () => {
  const ai = fakeAi({ scan: [GOOD] });
  const { env, db } = makeEnv(ai);
  const r = await report(env, db);
  assert.deepEqual(r.analysis, { queued: true });
  assert.deepEqual(r.new_todos.sort(), ['P0171', 'P0300']);
  assert.equal(db.prepare('SELECT analysis_status FROM scans WHERE id = ?').get(r.scan_id).analysis_status, 'queued');
  const todos = () => db.prepare("SELECT dtc_code, ai_status, ai_note, priority FROM todos WHERE car_id = 'car-sedan' AND dtc_code IS NOT NULL ORDER BY dtc_code").all();
  assert.deepEqual(todos().map(t => t.ai_status), ['queued', 'queued']);
  assert.match(replyText(r), /running in the background/);

  assert.equal(await runQueuedFirstChecks(env), 0, 'first checks wait while the scan is queued');
  const out = await runQueuedAi(env);
  assert.deepEqual(out, { analyses: 1, first_checks: 2 });
  const scan = db.prepare('SELECT * FROM scans WHERE id = ?').get(r.scan_id);
  assert.equal(scan.analysis_status, 'done', scan.analysis_error);
  assert.deepEqual(JSON.parse(scan.analysis).codes.map(c => c.code), ['P0171', 'P0300']);
  const job = db.prepare('SELECT j.*, t.dtc_code FROM research_jobs j JOIN todos t ON t.id = j.todo_id WHERE j.id = ?').get(scan.research_job_id);
  assert.equal(job.dtc_code, 'P0300', 'deep research goes to the most urgent code');
  assert.ok(todos().every(t => t.ai_status === 'done' && /vacuum hiss/.test(t.ai_note)));
  const ask = ai.calls.find(c => c.kind === 'first_checks').body.messages.at(-1).content;
  assert.match(ask, /Scan code P0\d+ came up on a scan/);
  assert.match(ask, /From the scan analysis \(AI\): Both banks lean/);
  const scanCall = ai.calls.find(c => c.kind === 'scan');
  assert.equal(scanCall.body.reasoning_effort, 'low'); assert.equal(scanCall.body.max_tokens, 12000);
  assert.deepEqual(await runQueuedAi(env), { analyses: 0, first_checks: 0 }, 'an idle pass does nothing');
});

test('emailed scan on Cloudflare: inline analysis lands in the reply; a re-analysis does not queue more research', async () => {
  const { env, db } = makeEnv(fakeAi({ scan: ['<think>lean {both}</think>' + GOOD, GOOD] }));
  const r = await report(env, db, 'inline');
  assert.equal(r.analysis.safe_to_drive, 'caution');
  assert.match(replyText(r), /Safe to drive: caution/);
  const scan = db.prepare('SELECT * FROM scans WHERE id = ?').get(r.scan_id);
  assert.equal(scan.analysis_status, 'done'); assert.equal(scan.analysis_attempts, 1);
  assert.equal(await queueAnalysis(env, r.scan_id), true);
  await runQueuedAi(env);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM research_jobs').get().n, 1);
});

test('a model that never answers usable JSON: failed with a reason, and the code first checks go ahead', async () => {
  const { env, db } = makeEnv(fakeAi());
  const r = await report(env, db);
  await runQueuedAi(env);
  const scan = db.prepare('SELECT * FROM scans WHERE id = ?').get(r.scan_id);
  assert.equal(scan.analysis_status, 'failed');
  assert.match(scan.analysis_error, /missing a headline or a verdict/);
  assert.equal(scan.analysis, null);
  assert.ok(db.prepare("SELECT ai_status FROM todos WHERE dtc_code IS NOT NULL").all().every(t => t.ai_status === 'done'));
  assert.ok(db.prepare("SELECT COUNT(*) n FROM ai_failures WHERE kind = 'scan_analysis'").get().n >= 1, 'the bad answers are logged');
});

test('claims: one scan per run, never re-queue a running one, stale runs retried at most 3 times', async () => {
  const { env, db } = makeEnv(fakeAi({ scan: [GOOD, GOOD, GOOD] }));
  const a = await report(env, db), b = await report(env, db);
  db.prepare('UPDATE scans SET received_at = received_at - 60 WHERE id = ?').run(a.scan_id);   // a is the older one
  assert.equal(await runQueuedAnalyses(env), 1, 'one per run');
  const status = id => ({ ...db.prepare('SELECT analysis_status s, analysis_attempts n FROM scans WHERE id = ?').get(id) });
  assert.equal(status(a.scan_id).s, 'queued'); // newest first: b went first
  assert.equal(status(b.scan_id).s, 'done');

  await markAnalysisRunning(env, a.scan_id);
  assert.equal(await queueAnalysis(env, a.scan_id), false, 'a running analysis is not re-queued');
  assert.equal(status(a.scan_id).s, 'running');
  assert.equal(await runQueuedAnalyses(env), 0, 'a fresh running one is left alone');

  // cut off mid-run (stale) -> claimed again
  db.prepare('UPDATE scans SET analysis_started = ? WHERE id = ?').run(Math.floor(Date.now() / 1000) - STALE_ANALYSIS_SEC - 5, a.scan_id);
  assert.equal(await runQueuedAnalyses(env), 1);
  assert.deepEqual(status(a.scan_id), { s: 'done', n: 2 });

  // stale again after the last allowed attempt -> failed, not retried
  db.prepare("UPDATE scans SET analysis_status = 'running', analysis = NULL, analysis_attempts = ?, analysis_started = ? WHERE id = ?").run(MAX_ANALYSIS_ATTEMPTS, Math.floor(Date.now() / 1000) - STALE_ANALYSIS_SEC - 5, a.scan_id);
  assert.equal(await runQueuedAnalyses(env), 0);
  const s = db.prepare('SELECT analysis_status, analysis_error FROM scans WHERE id = ?').get(a.scan_id);
  assert.equal(s.analysis_status, 'failed'); assert.match(s.analysis_error, /Gave up after 3 tries/);
  // Analyze again resets the count
  assert.equal(await queueAnalysis(env, a.scan_id), true);
  assert.deepEqual(status(a.scan_id), { s: 'queued', n: 0 });
});

test('AI turned off: nothing is queued and code to-dos get no first-checks box', async () => {
  const { env, db } = makeEnv(fakeAi(), { AI_PROVIDER: 'none' });
  const r = await report(env, db);
  assert.equal(r.analysis, null);
  assert.equal(db.prepare('SELECT analysis_status FROM scans WHERE id = ?').get(r.scan_id).analysis_status, null);
  assert.ok(db.prepare("SELECT ai_status FROM todos WHERE dtc_code IS NOT NULL").all().every(t => t.ai_status === null));
  assert.equal(await queueAnalysis(env, r.scan_id), false);
  assert.deepEqual(await runQueuedAi(env), { analyses: 0, first_checks: 0 });
});
