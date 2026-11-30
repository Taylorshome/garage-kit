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
    return { choices: [{ message: { content: isScanAnalysis(body) ? scanAnalysisJson(body.messages) : '{}' }, finish_reason: 'stop' }] };
  },
  async toMarkdown(files) { return (Array.isArray(files) ? files : [files]).map(f => ({ name: f.name, mimeType: 'text/markdown', format: 'markdown', data: '(AI mock: no conversion in local test mode)' })); },
};
