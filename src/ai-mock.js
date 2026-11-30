// Stand-in for the Workers AI binding in local end-to-end tests (`npm run configure -- --local --mock-ai` sets
// AI_MOCK=1 and drops the AI binding, so `wrangler dev` never needs a Cloudflare login). Answers are canned and
// clearly labelled; nothing leaves the machine.
const TEXT = '**(AI mock: local test mode, no real model was called.)**\n\n1. **First things to check, cheapest first**: look, listen, check the obvious ($0).\n2. **OK to drive?** Probably, if nothing is leaking or warning.\n3. **Tell me next**: when does it happen?';
/** A scan analysis (src/scan-analysis.js) for the codes in the report, as JSON, clearly labelled. */
function scanAnalysisJson(messages) {
  const user = String(messages?.find(m => m.role === 'user')?.content || '');
  const line = user.split('\n').find(l => l.startsWith('Codes (')) || '';
  const codes = [...new Set(line.match(/\b[PBCU][0-9A-F]{4}\b/g) || [])];
  return JSON.stringify({
    headline: `(AI mock) ${codes.length ? `${codes.length} code${codes.length > 1 ? 's' : ''} on this scan` : 'No codes on this scan'}; no real model was called.`,
    safe_to_drive: codes.length ? 'caution' : 'yes', verdict_why: 'Local test mode answer.',
    connection: codes.length > 1 ? 'Mock: treat them as possibly related.' : '',
    codes: codes.map(code => ({ code, meaning: 'Mock meaning', likely_causes: ['mock cause'], urgency: 'medium' })),
    check_first: ['Look for anything obvious ($0)'], freeze_frame: '', readiness: '', since_last: '',
  });
}
const isScanAnalysis = body => String(body.messages?.[0]?.content || '').includes('reading an OBD/scan-tool report');   // SCAN_PROMPT

/**
 * A service-history extraction (src/history-import.js HISTORY_PROMPT) read from the report text without a model: every
 * line that starts with a MM/DD/YYYY date begins a record (date, odometer, source, then "City, ST", phone and comment
 * lines). Only what is printed, so the import's checks pass; the demo and CI exercise the whole import with it.
 */
const isHistory = body => String(body.messages?.[0]?.content || '').includes('You read vehicle history reports');   // HISTORY_PROMPT
export function historyJson(messages) {
  const user = String(messages?.find(m => m.role === 'user')?.content || '');
  const lines = user.split('\n').map(l => l.trim());
  const vin = (user.toUpperCase().match(/\b[A-HJ-NPR-Z0-9]{17}\b/) || [null])[0];
  const entries = [];
  let cur = null;
  const close = () => { if (cur && cur.items.length) entries.push(cur); cur = null; };
  for (const l of lines) {
    const m = l.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(?:(\d{1,3}(?:,\d{3})+|\d{1,7})\s+)?(.*)$/);
    if (m) {
      close();
      cur = { date: `${m[3]}-${m[1]}-${m[2]}`, date_text: `${m[1]}/${m[2]}/${m[3]}`, odometer: m[4] ? Number(m[4].replace(/,/g, '')) : null, source: m[5] || null, location: null, type: 'service', items: [] };
      continue;
    }
    if (!cur) continue;
    if (!l || l.length > 90 || /·|^date mileage|^glossary|^owner \d/i.test(l)) { close(); continue; }
    if (!cur.location && /^[A-Za-z .'-]+, [A-Z]{2}$/.test(l)) { cur.location = l; continue; }
    if (/^\(?\d{3}\)?[-. ]\d{3}-\d{4}$/.test(l)) continue;
    cur.items.push(l.replace(/^-\s*/, ''));
  }
  close();
  for (const e of entries) {
    const all = e.items.join(' ');
    e.type = /accident|damage/i.test(all) ? 'accident' : /\b(sold|owner|title)\b/i.test(all) && !/changed|replaced|rotated|serviced/i.test(all) ? 'owner'
      : /registration/i.test(all) ? 'registration' : 'service';
  }
  return JSON.stringify({ vin, vehicle: { year: null, make: null, model: null, trim: null }, report_date: null, entries, note: '(AI mock: read by pattern, no real model was called)' });
}

export const mockAi = {
  async run(model, body = {}) {
    if (body.stream) {
      const enc = new TextEncoder();
      const text = isScanAnalysis(body) ? scanAnalysisJson(body.messages) : TEXT;
      return new ReadableStream({ start(c) {
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
        c.close();
      } });
    }
    const content = isScanAnalysis(body) ? scanAnalysisJson(body.messages) : isHistory(body) ? historyJson(body.messages) : '{}';
    return { choices: [{ message: { content }, finish_reason: 'stop' }] };
  },
  // plain text passes through as it is; anything else gets a placeholder (Docker's mock uses unpdf for PDFs instead)
  async toMarkdown(files) {
    return Promise.all((Array.isArray(files) ? files : [files]).map(async f => /^text\/(plain|markdown)/i.test(f.blob?.type || '')
      ? { name: f.name, mimeType: 'text/markdown', format: 'markdown', data: await f.blob.text() }
      : { name: f.name, mimeType: 'text/markdown', format: 'markdown', data: '(AI mock: no conversion in local test mode)' }));
  },
};
