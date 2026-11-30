// Service-history import (CARFAX PDF): normalising + checking the AI's records against the report text, chunking,
// schedule matching of CARFAX phrases, duplicate detection, email classification, and upload -> import -> re-import
// (no duplicates) against a real SQLite copy of the schema (D1 shim) with a fake Workers AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeHistory, dateInText, numberInText, chunkText, matchEntryItems, findDuplicate, entryKey, entryTitle,
  createHistoryImport, importHistory, importView, discardHistoryImport, listPendingImports, historyReplyText,
} from '../src/history-import.js';
import { emailKind, matchItems } from '../src/receipts.js';
import { historyJson } from '../src/ai-mock.js';

const VIN = '1G2ZH58N574999901';   // synthetic (valid check digit), same as test/fixtures/history/make_carfax.py
const REPORT = `CARFAX Vehicle History Report
2007 PONTIAC G6 GT  VIN: ${VIN}  Report date: 11/28/2026
| Date | Mileage | Source | Comments |
| 03/14/2007 | 12 | Pinecrest Pontiac Buick GMC Sandy, UT | Vehicle sold - Title issued or updated - First owner reported |
| 09/02/2007 | 5,104 | Pinecrest Pontiac Buick GMC Sandy, UT | Vehicle serviced - Oil and filter changed - Tire(s) rotated |
| 04/18/2008 | 11,872 | Utah Motor Vehicle Division | Registration issued or renewed - Passed emissions inspection |
| 06/21/2011 |  | Utah Police Report | Accident reported: minor damage |
| 02/11/2014 | 70,215 | Valley Auto Care Midvale, UT | Vehicle serviced - Transmission fluid/filter changed - Coolant flushed |
| 03/03/2022 | 148,730 | Sugar House Auto Repair | Spark plugs replaced - Brake fluid flushed - Brakes checked |
| 11/01/2026 | 157,350 | Quick Lane Tire & Auto Center Murray, UT | Vehicle serviced - Oil and filter changed - Tire(s) rotated |`;

const AI = {
  vin: VIN, vehicle: { year: 2007, make: 'Pontiac', model: 'G6', trim: 'GT' }, report_date: '2026-11-28',
  entries: [
    { date: '2007-03-14', date_text: '03/14/2007', odometer: 12, source: 'Pinecrest Pontiac Buick GMC', location: 'Sandy, UT', type: 'owner', items: ['Vehicle sold', 'Title issued or updated', 'First owner reported'] },
    { date: '2007-09-02', date_text: '09/02/2007', odometer: 5104, source: 'Pinecrest Pontiac Buick GMC', location: 'Sandy, UT', type: 'service', items: ['Vehicle serviced', 'Oil and filter changed', 'Tire(s) rotated'] },
    { date: '2008-04-18', odometer: 11872, source: 'Utah Motor Vehicle Division', type: 'registration', items: ['Registration issued or renewed', 'Passed emissions inspection'] },
    { date: '2011-06-21', odometer: null, source: 'Utah Police Report', type: 'accident', items: ['Accident reported: minor damage'] },
    { date: '2014-02-11', odometer: 70215, source: 'Valley Auto Care', location: 'Midvale, UT', type: 'service', items: ['Vehicle serviced', 'Transmission fluid/filter changed', 'Coolant flushed'] },
    { date: '2022-03-03', odometer: 148730, source: 'Sugar House Auto Repair', type: 'service', items: ['Spark plugs replaced', 'Brake fluid flushed', 'Brakes checked'] },
    { date: '2026-11-01', odometer: 157350, source: 'Quick Lane Tire & Auto Center', location: 'Murray, UT', type: 'service', items: ['Oil and filter changed', 'Tire(s) rotated'] },
    { date: '2019-05-05', odometer: 120000, source: 'Made Up Garage', type: 'service', items: ['Oil and filter changed'] },     // not in the text: dropped
    { date: '2026-11-01', odometer: 999999, source: 'Ghost Lube', type: 'service', items: ['Oil changed'] },                      // odometer not printed: blanked
    { date: null, source: 'No date shop', type: 'service', items: ['Oil changed'] },                                              // no date: dropped
  ],
};

test('dateInText / numberInText accept the printed forms only', () => {
  assert.ok(dateInText('2026-11-01', 'on 11/01/2026 at'));
  assert.ok(dateInText('2026-11-01', 'on 11/1/26 at'));
  assert.ok(dateInText('2026-11-01', 'Nov 1, 2026'));
  assert.ok(dateInText('2026-11-01', '2026-11-01'));
  assert.ok(!dateInText('2026-11-01', '11/10/2026 and 1/11/2026'));
  assert.ok(numberInText(157350, 'Mileage 157,350 mi')); assert.ok(numberInText(157350, '157350'));
  assert.ok(!numberInText(157350, '1157,350')); assert.ok(!numberInText(999999, REPORT));
});

test('normalizeHistory: drops invented dates, blanks unprinted odometers, splits notes, VIN checked, newest first', () => {
  const d = normalizeHistory([AI], REPORT, { today: '2026-11-30' });
  assert.equal(d.vin, VIN); assert.equal(d.vehicle.make, 'Pontiac'); assert.equal(d.report_date, '2026-11-28'); assert.equal(d.provider, 'carfax');
  assert.deepEqual(d.entries.map(e => e.date), ['2026-11-01', '2026-11-01', '2022-03-03', '2014-02-11', '2008-04-18', '2007-09-02']);
  const ghost = d.entries.find(e => e.shop === 'Ghost Lube'); assert.equal(ghost.mileage, null);
  assert.ok(!d.entries.some(e => e.shop === 'Made Up Garage'));
  assert.equal(d.dropped.length, 2);
  // the DMV record keeps the emissions inspection as an inspection; its registration line is a note
  const dmv = d.entries.find(e => e.date === '2008-04-18'); assert.equal(dmv.type, 'inspection'); assert.deepEqual(dmv.items, ['Passed emissions inspection']);
  assert.ok(d.notes.some(n => n.date === '2008-04-18' && n.type === 'registration'));
  assert.ok(d.notes.some(n => n.date === '2011-06-21' && n.type === 'accident'));
  assert.ok(d.notes.some(n => n.date === '2007-03-14' && (n.type === 'owner' || n.type === 'title')));
  // "Vehicle serviced" boilerplate isn't an item
  assert.deepEqual(d.entries.find(e => e.date === '2007-09-02').items, ['Oil and filter changed', 'Tire(s) rotated']);
  // a bad VIN from the model is replaced by the one in the text
  assert.equal(normalizeHistory([{ ...AI, vin: '1G2ZH58N574999902' }], REPORT).vin, VIN);
  // the model left the vehicle empty: year/make/model from the header text
  assert.deepEqual(normalizeHistory([{ ...AI, vehicle: { year: null, make: null } }], REPORT).vehicle, { year: 2007, make: 'PONTIAC', model: 'G6', trim: null });
  // a future record is dropped
  assert.ok(!normalizeHistory([{ entries: [{ date: '2026-11-01', items: ['Oil changed'] }] }], REPORT, { today: '2026-10-01' }).entries.length);
});

test('chunking: long text splits at line breaks with an overlap; the same record from two chunks is merged', () => {
  const lines = Array.from({ length: 400 }, (_, i) => `| 0${(i % 9) + 1}/0${(i % 9) + 1}/2010 | ${1000 + i} | Shop ${i} | Oil and filter changed |`);
  const text = lines.join('\n');
  const chunks = chunkText(text, 5000, 600);
  assert.ok(chunks.length > 3);
  assert.ok(chunks.every(c => c.length <= 5000));
  for (const l of lines) assert.ok(chunks.some(c => c.includes(l)), 'every line is whole in some chunk');
  const e = { date: '2007-09-02', odometer: 5104, source: 'Pinecrest Pontiac Buick GMC', type: 'service' };
  const d = normalizeHistory([{ entries: [{ ...e, items: ['Oil and filter changed'] }] }, { entries: [{ ...e, items: ['Oil and filter changed', 'Tire(s) rotated'] }] }], REPORT);
  assert.equal(d.entries.length, 1); assert.deepEqual(d.entries[0].items, ['Oil and filter changed', 'Tire(s) rotated']);
});

test('schedule matching of CARFAX phrases (receipt rules); checks never mark a job done', () => {
  const items = [{ id: 'oil', name: 'Engine oil and filter' }, { id: 'rot', name: 'Tire rotation' }, { id: 'atf', name: 'Automatic transmission fluid and filter' },
    { id: 'cool', name: 'Coolant flush/replace' }, { id: 'bf', name: 'Brake fluid' }, { id: 'plug', name: 'Spark plugs' }, { id: 'air', name: 'Engine air filter' }];
  const ids = its => matchEntryItems({ items: its }, items).map(m => m.id).sort();
  assert.deepEqual(ids(['Oil and filter changed', 'Tire(s) rotated']), ['oil', 'rot']);
  assert.deepEqual(ids(['Transmission fluid/filter changed', 'Coolant flushed']), ['atf', 'cool']);
  assert.deepEqual(ids(['Spark plugs replaced', 'Brake fluid flushed', 'Brakes checked']), ['bf', 'plug']);
  assert.deepEqual(ids(['Air filter replaced']), ['air']);
  assert.deepEqual(matchEntryItems({ items: ['Cabin air filter replaced'] }, [...items, { id: 'cab', name: 'Cabin air filter' }]).map(m => m.id), ['cab']);
  assert.deepEqual(ids(['Air filter checked', 'Fluids checked', 'Passed emissions inspection']), []);
  assert.equal(entryTitle({ items: ['Oil and filter changed', 'Tire(s) rotated'] }), 'Oil and filter changed + Tire(s) rotated');
});

test('duplicates: an earlier import of the record, within 3 days and 500 mi, or the same items on the same date', () => {
  const e = { date: '2026-11-01', mileage: 157350, shop: 'Quick Lane', items: ['Oil and filter changed'] };
  e.key = entryKey(e);
  assert.equal(findDuplicate(e, ['oil'], [{ id: 's1', date: '2020-01-01', mileage: 1, import_key: e.key }]).why, 'imported');
  assert.equal(findDuplicate(e, ['oil'], [{ id: 's2', date: '2026-10-30', mileage: 157100, title: 'Oil change' }]).why, 'near');
  assert.equal(findDuplicate(e, ['oil'], [{ id: 's3', date: '2026-10-28', mileage: 157350 }]), null);        // 4 days
  assert.equal(findDuplicate(e, ['oil'], [{ id: 's4', date: '2026-11-02', mileage: 158000 }]), null);        // 650 mi
  assert.equal(findDuplicate(e, ['oil'], [{ id: 's5', date: '2026-11-01', mileage: null, item_ids: ['oil'] }]).why, 'same items');
  assert.equal(findDuplicate(e, ['oil'], [{ id: 's6', date: '2026-11-01', mileage: null, item_ids: ['rot'] }]), null);
});

test('email kind: CARFAX report is history; Topdon still a scan; receipts (even "reported to CARFAX") still receipts', () => {
  assert.equal(emailKind({ subject: 'Fwd: Your CARFAX Report', attachments: [{ filename: 'CARFAX_Report_G6.pdf', mimeType: 'application/pdf' }] }), 'history');
  assert.equal(emailKind({ subject: 'g6', text: 'see attached', attachments: [{ filename: 'report.pdf', mimeType: 'application/pdf' }], extraText: REPORT }), 'history');
  assert.equal(emailKind({ subject: '', text: '', extraText: 'Vehicle History Report ... Detailed History 09/02/2007 Vehicle serviced Oil and filter changed' }), 'history');
  assert.equal(emailKind({ subject: 'Service history for the van' }), 'history');
  assert.equal(emailKind({ subject: 'TopScan report', attachments: [{ filename: 'report.pdf', mimeType: 'application/pdf' }] }), 'scan');
  assert.equal(emailKind({ subject: '', text: 'see attached', attachments: [{ filename: 'Health_Report.pdf', mimeType: 'application/pdf' }], extraText: 'TOPDON Diagnostic Report  DTC P0128 freeze frame' }), 'scan');
  assert.equal(emailKind({ subject: 'Fwd: RockAuto Order Confirmation 312884517', html: '<p>Order Total: $86.15</p>' }), 'receipt');
  assert.equal(emailKind({ subject: 'van', text: 'Jiffy Lube subtotal 150.46 sales tax 10.18 total $150.64. Your service was reported to CARFAX.' }), 'receipt');
});

// ---------- D1 shim + fake AI
function makeEnv(script) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) db.exec(readFileSync(`migrations/${f}`, 'utf8'));
  db.exec(readFileSync(new URL('./fixtures/garage.sql', import.meta.url), 'utf8'));
  // a synthetic 2007 G6 for the CARFAX-style sample report
  db.exec(`INSERT INTO cars (id, nickname, year, make, model, body_type, color, mileage, sort_order, created_at, updated_at) VALUES ('car-g6', 'G6', 2007, 'Pontiac', 'G6', 'sedan', '#8a8f98', 150000, 9, 0, 0);
    INSERT INTO schedule_items (id, car_id, name, sort_order, created_at) VALUES ('g-oil', 'car-g6', 'Engine oil and filter', 1, 0), ('g-rot', 'car-g6', 'Tire rotation', 2, 0),
      ('g-atf', 'car-g6', 'Automatic transmission fluid and filter', 3, 0), ('g-cool', 'car-g6', 'Coolant flush/replace', 4, 0), ('g-bf', 'car-g6', 'Brake fluid', 5, 0),
      ('g-plug', 'car-g6', 'Spark plugs', 6, 0), ('g-air', 'car-g6', 'Engine air filter', 7, 0), ('g-cab', 'car-g6', 'Cabin air filter', 8, 0);`);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  const kv = new Map(), calls = [];
  const AIenv = {
    calls,
    async run(model, body) { calls.push({ model, body }); const s = script.shift(); if (!s) throw new Error('no more'); return { choices: [{ message: { content: s }, finish_reason: 'stop' }] }; },
    async toMarkdown(files) { return files.map(() => ({ format: 'markdown', data: REPORT })); },
  };
  return { db, kv, env: { DB: { prepare: sql => stmt(sql), batch: async list => Promise.all(list.map(s => s.all())) },
    FILES: { put: async (k, v) => kv.set(k, v), get: async (k, t) => { const v = kv.get(k); if (v == null) return null; if (t === 'stream') return new Response(v).body; if (t === 'arrayBuffer') return v instanceof ArrayBuffer ? v : new TextEncoder().encode(v).buffer; if (t === 'text') return typeof v === 'string' ? v : new TextDecoder().decode(v); return v; }, delete: async k => kv.delete(k) },
    AI: AIenv } };
}
const quiet = fn => async (...a) => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; try { return await fn(...a); } finally { Object.assign(console, { log: l, warn: w, error: e }); } };
const member = { id: 'm-household', name: 'Household' };

test('upload -> review -> import -> re-import makes no duplicates; schedule, mileage_log, odometer, VIN', quiet(async () => {
  const { env, db, kv } = makeEnv([JSON.stringify(AI), JSON.stringify(AI)]);
  db.exec("UPDATE cars SET mileage = 157000, vin = NULL WHERE id = 'car-g6'");
  const oil = { id: 'g-oil' };
  db.exec(`UPDATE schedule_items SET last_done_date = '2026-11-20', last_done_miles = 157300 WHERE id = '${oil.id}'`);   // newer than CARFAX: must stay
  // a receipt-logged oil change 2 days and 150 mi from the CARFAX record -> flagged duplicate
  db.exec("INSERT INTO services (id, car_id, date, mileage, title, created_at) VALUES ('s-receipt', 'car-g6', '2026-10-30', 157200, 'Oil change (receipt)', 1)");
  const pdf = new TextEncoder().encode('%PDF-1.4 fake carfax').buffer;
  const r1 = await createHistoryImport(env, { source: 'app', files: [{ name: 'CARFAX.pdf', mime: 'application/pdf', data: pdf }], carRef: { id: 'car-g6' }, member });
  const v = r1.import;
  assert.equal(r1.duplicate, false); assert.equal(v.parse_status, 'done'); assert.equal(v.car.id, 'car-g6');
  assert.equal(env.AI.calls[0].model, '@cf/zai-org/glm-5.3'); assert.equal(env.AI.calls[0].body.reasoning_effort, 'low'); assert.ok(env.AI.calls[0].body.max_tokens >= 12000);
  assert.equal(v.offer_vin, true); assert.equal(v.vin, VIN);
  assert.equal(v.counts.entries, 6); assert.ok(v.notes.some(n => n.type === 'accident'));
  const quick = v.entries.find(e => e.shop === 'Quick Lane Tire & Auto Center');
  assert.equal(quick.duplicate?.service_id, 's-receipt');
  assert.ok(quick.matched.some(m => m.id === oil.id));
  assert.equal(v.files.length, 1);
  assert.match(historyReplyText(r1), /Review what to import/);
  assert.equal((await listPendingImports(env, { carId: 'car-g6' })).length, 1);

  // import everything except the duplicate, and save the VIN
  const keys = v.entries.filter(e => !e.duplicate).map(e => e.key);
  const out = await importHistory(env, v.id, { keys, save_vin: true }, member);
  assert.equal(out.imported, 5); assert.equal(out.vin_saved, true);
  const svcs = db.prepare("SELECT * FROM services WHERE car_id = 'car-g6' AND source = 'carfax' ORDER BY date").all();
  assert.equal(svcs.length, 5);
  assert.ok(svcs.every(s => s.import_id === v.id && s.import_key && s.cost_cents == null && s.diy === 0));
  assert.equal(svcs.find(s => s.date === '2014-02-11').shop, 'Valley Auto Care, Midvale, UT');
  assert.match(svcs.find(s => s.date === '2014-02-11').details, /CARFAX/);
  // the oil item's newer hand-set date is kept; items with no newer data take the CARFAX date
  assert.equal(db.prepare('SELECT last_done_date d FROM schedule_items WHERE id = ?').get(oil.id).d, '2026-11-20');
  const ml = db.prepare("SELECT date, miles FROM mileage_log WHERE car_id = 'car-g6' AND source = 'carfax' ORDER BY date").all();
  assert.deepEqual(ml.map(r => r.date), ['2007-09-02', '2008-04-18', '2014-02-11', '2022-03-03', '2026-11-01'].filter(d => svcs.some(s => s.date === d && s.mileage != null)));
  const car = db.prepare("SELECT mileage, vin FROM cars WHERE id = 'car-g6'").get();
  assert.equal(car.mileage, 157000);    // the only reading above it (157,350) was the duplicate, not imported
  assert.equal(car.vin, VIN);
  assert.equal(db.prepare('SELECT car_id FROM files WHERE history_import_id = ?').get(v.id).car_id, 'car-g6');
  // importing again does nothing
  assert.equal((await importHistory(env, v.id, { keys }, member)).already_imported, true);
  // the same PDF again returns the same import
  const r2 = await createHistoryImport(env, { source: 'email', files: [{ name: 'again.pdf', mime: 'application/pdf', data: pdf }], member });
  assert.equal(r2.duplicate, true); assert.equal(r2.import.id, v.id);
  assert.ok(r2.import.entries.filter(e => e.imported).length === 5);
  // a newer report (different file) with the same records: they show as already imported, and importing skips them
  const pdf2 = new TextEncoder().encode('%PDF-1.4 newer carfax').buffer;
  const r3 = await createHistoryImport(env, { source: 'app', files: [{ name: 'CARFAX-2.pdf', mime: 'application/pdf', data: pdf2 }], carRef: { id: 'car-g6' }, member });
  assert.equal(r3.duplicate, false);
  const old = r3.import.entries.filter(e => e.duplicate?.why === 'imported');
  assert.equal(old.length, 5);
  const out3 = await importHistory(env, r3.import.id, { keys: r3.import.entries.map(e => e.key) }, member);
  assert.equal(out3.imported, 1);   // only the receipt-duplicate the person ticked this time; the 5 are skipped
  assert.equal(out3.skipped.length, 5);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM services WHERE car_id = 'car-g6' AND source = 'carfax'").get().n, 6);
  assert.equal(db.prepare("SELECT mileage FROM cars WHERE id = 'car-g6'").get().mileage, 157350);
  assert.ok([...kv.keys()].some(k => k.startsWith(`history/${v.id}/`)));
}));

test('discard deletes the stored PDF and text; a VIN on another car warns; a failed read is kept for Try again', quiet(async () => {
  const { env, db, kv } = makeEnv(['sorry, no JSON', 'still nothing', 'nope']);
  const r = await createHistoryImport(env, { source: 'app', files: [{ name: 'x.pdf', mime: 'application/pdf', data: new TextEncoder().encode('%PDF x').buffer }], carRef: { id: 'car-minivan' }, member });
  assert.equal(r.import.parse_status, 'failed'); assert.match(r.import.error, /couldn't read/i);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM ai_failures WHERE kind = 'history'").get().n >= 1);
  await assert.rejects(importHistory(env, r.import.id, { keys: ['nope'] }, member), /Tick at least one/);
  const d = await discardHistoryImport(env, r.import.id);
  assert.equal(d.files_deleted, 1); assert.ok(![...kv.keys()].some(k => k.startsWith(`history/${r.import.id}/`)));
  // VIN mismatch warning
  const { env: env2 } = makeEnv([JSON.stringify(AI)]);
  (await env2.DB.prepare("UPDATE cars SET vin = '5FNRL5H60EB000001' WHERE id = 'car-minivan'").run());   // synthetic
  const r2 = await createHistoryImport(env2, { source: 'app', files: [{ name: 'y.pdf', mime: 'application/pdf', data: new TextEncoder().encode('%PDF y').buffer }], carRef: { id: 'car-minivan' }, member });
  assert.ok(r2.import.flags.some(f => f.field === 'vin'));
  assert.equal(r2.import.offer_vin, false);
  // the view for another car recomputes matches
  const other = await importView(env2, r2.import.id, { carId: 'car-g6' });
  assert.equal(other.car.id, 'car-g6');
}));

test('receipt matching: a cabin air filter never marks the engine air filter done (and the reverse still works)', () => {
  const items = [{ id: 'air', name: 'Engine air filter' }, { id: 'cab', name: 'Cabin air filter' }, { id: 'oil', name: 'Oil & filter change' }];
  const ids = desc => matchItems({ kind: 'service', line_items: desc.map(d => ({ description: d, type: 'service', completes: [] })), schedule_items: [] }, items).map(m => m.id).sort();
  assert.deepEqual(ids(['Cabin air filter replaced']), ['cab']);
  assert.deepEqual(ids(['CABIN AIR FILTER CF10285']), ['cab']);
  assert.deepEqual(ids(['Air filter replaced']), ['air']);
  assert.deepEqual(ids(['Engine air filter and cabin air filter']), ['air', 'cab']);
  assert.deepEqual(ids(['Air filter and cabin filter replaced']), ['air', 'cab']);
  // CARFAX phrases through the history matcher too
  assert.deepEqual(matchEntryItems({ items: ['Cabin air filter replaced'] }, items).map(m => m.id), ['cab']);
});

test('mock AI (demo / CI) reads the synthetic report text: only printed records, normalised and checked', () => {
  const text = readFileSync(new URL('./fixtures/history/carfax-sample.txt', import.meta.url), 'utf8');
  const out = JSON.parse(historyJson([{ role: 'system', content: 'x' }, { role: 'user', content: `Report part 1 of 1:\n${text}` }]));
  const d = normalizeHistory([out], text, { today: '2026-11-30' });
  assert.equal(d.vin, VIN);
  assert.deepEqual(d.vehicle, { year: 2007, make: 'PONTIAC', model: 'G6', trim: null });
  assert.ok(d.entries.length >= 8, `${d.entries.length} entries`);
  assert.equal(d.dropped.length, 0);
  assert.ok(d.notes.some(n => n.type === 'accident'));
  const last = d.entries[0];
  assert.equal(last.date, '2026-11-01'); assert.equal(last.mileage, 157350); assert.equal(last.location, 'Murray, UT');
});
