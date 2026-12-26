'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { SEGMENTS } = require('./lib/data');
const store = require('./lib/store');
const llm = require('./lib/llm');
const enrich = require('./lib/enrich');

const PORT = Number(process.env.PORT || 3848);
const HOST = '127.0.0.1';
const WEB_DIR = path.join(__dirname, 'web');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function sendText(res, status, contentType, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 4 * 1024 * 1024) {
      const err = new Error('Request body too large (max 4 MB).');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function buildState(db) {
  return {
    segments: Object.keys(SEGMENTS),
    leads: db.leads,
    proofs: db.proofs,
    stats: store.computeStats(db.leads),
    batchSummary: store.getBatchSummary(db),
    llmStatus: llm.getPublicStatus(),
    enrichmentStatus: enrich.getEnrichmentStatus(),
    defaultModel: db.meta.defaultModel || '',
    today: store.todayISO()
  };
}

function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' ? '/index.html' : reqPath;
  const fullPath = path.normalize(path.join(WEB_DIR, safePath));
  if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    sendText(res, 404, 'text/plain; charset=utf-8', 'Not found');
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  sendText(res, 200, MIME_TYPES[ext] || 'application/octet-stream', fs.readFileSync(fullPath));
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, service: 'outgrow-email-campaign-studio', port: PORT, today: store.todayISO() });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    const db = store.loadDb();
    sendJson(res, 200, buildState(db));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/llm/status') {
    sendJson(res, 200, { ok: true, llm: llm.getPublicStatus(), enrichment: enrich.getEnrichmentStatus() });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/llm/models') {
    const result = await llm.listModels();
    sendJson(res, 200, { ok: true, ...result, llm: llm.getPublicStatus() });
    return;
  }

  if (req.method === 'PATCH' && pathname === '/api/settings') {
    const body = await readBody(req);
    const db = store.loadDb();
    if (body.defaultModel !== undefined) db.meta.defaultModel = String(body.defaultModel || '').trim();
    store.saveDb(db);
    sendJson(res, 200, { ok: true, state: buildState(db) });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/export-csv') {
    const db = store.loadDb();
    const statusFilter = urlObj.searchParams.get('status') || 'all';
    const csv = store.exportCampaignCsv(db, statusFilter);
    const suffix = statusFilter === 'all' ? 'all' : statusFilter.toLowerCase();
    sendText(res, 200, 'text/csv; charset=utf-8', csv, {
      'Content-Disposition': `attachment; filename="outgrow-email-campaign-${suffix}-${store.todayISO()}.csv"`
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/export-mailer-csv') {
    const db = store.loadDb();
    const batchParam = urlObj.searchParams.get('batch') || 'next';
    const result = store.exportOutgrowMailerCsv(db, batchParam);
    sendText(res, 200, 'text/csv; charset=utf-8', result.csv, {
      'Content-Disposition': `attachment; filename="${result.filename}"`,
      'X-Export-Filename': result.filename,
      'X-Export-Count': String(result.count)
    });
    return;
  }

  const batchFollowUpMatch = pathname.match(/^\/api\/batches\/(\d+)\/followup-done$/);
  if (req.method === 'POST' && batchFollowUpMatch) {
    const body = await readBody(req);
    const db = store.loadDb();
    const batch = store.setBatchFollowUpDone(db, Number(batchFollowUpMatch[1]), body.done !== false);
    sendJson(res, 200, { ok: true, batch, state: buildState(db) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/quick-generate') {
    const body = await readBody(req);
    const rawLi = String(body.linkedinInput || body.linkedinUrl || body.linkedinId || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    let profileText = String(body.profileText || '').trim();
    const rawWebsite = String(body.website || '').trim();
    const db = store.loadDb();

    let seed = store.normalizeLead(
      {
        linkedinUrl: rawLi,
        email,
        companyWebsite: rawWebsite || store.deriveCompanyDomainFromEmail(email),
        profileText,
        segment: 'auto',
        founderSender: 'auto'
      },
      null,
      db.meta.nextLeadSeq || db.leads.length + 1,
      db.proofs
    );

    // 1. Optional licensed enrichment (Apollo / PDL) — zero manual copy-paste!
    let enrichedBy = '';
    if (!profileText && enrich.getEnrichmentStatus().configured && (seed.linkedinUrl || seed.email)) {
      const enriched = await enrich.enrichLeadProfile({ linkedinUrl: seed.linkedinUrl, email: seed.email });
      if (enriched) {
        enrichedBy = enriched.provider;
        profileText = enriched.profileText || '';
        seed = store.normalizeLead(
          {
            name: enriched.name || seed.name,
            email: enriched.email || seed.email,
            currentTitle: enriched.currentTitle || seed.currentTitle,
            company: enriched.company || seed.company,
            companyWebsite: enriched.companyWebsite || seed.companyWebsite,
            stateMetro: enriched.stateMetro || seed.stateMetro,
            linkedinUrl: enriched.linkedinUrl || seed.linkedinUrl,
            profileText
          },
          seed,
          1,
          db.proofs
        );
      }
    }

    // 2. Public company website check (non-LinkedIn)
    const websiteInput = seed.companyWebsite || store.deriveCompanyDomainFromEmail(seed.email);
    let websiteSummary = null;
    if (websiteInput) {
      try {
        websiteSummary = await store.analyzeCompanyWebsite(websiteInput, 'US other / low-tech services');
      } catch (err) {
        if (!profileText && !seed.company) throw err;
      }
    }

    if (!profileText && !websiteSummary && !(seed.name && seed.company)) {
      const err = new Error(
        'Cannot fetch bare LinkedIn IDs without an enrichment key. Add APOLLO_API_KEY or PDL_API_KEY in .env for automatic bulk lookup, upload an enriched CSV, or include a work email / company website.'
      );
      err.status = 400;
      throw err;
    }

    seed = store.normalizeLead(
      {
        companyWebsite: websiteSummary?.website || seed.companyWebsite,
        websiteSummary,
        personalizationHook: seed.personalizationHook || websiteSummary?.personalizationHook || '',
        workflowHypothesis: seed.workflowHypothesis || websiteSummary?.workflowHypothesis || '',
        notes: enrichedBy ? `Auto-enriched via ${enrichedBy}` : seed.notes
      },
      seed,
      1,
      db.proofs
    );

    const draft = await llm.generateEmailSequence(seed, {
      approvedProofs: db.proofs,
      model: body.model || db.meta.defaultModel || '',
      voiceOverride: 'auto',
      segmentOverride: 'auto'
    });

    const lead = store.normalizeLead(
      {
        name: draft.brief?.name && draft.brief.name !== 'Not provided' ? draft.brief.name : seed.name,
        company: (() => {
          const tc = String(draft.brief?.titleAndCompany || '');
          const m = tc.match(/(?:at|,|—|@)\s*(.+)$/i);
          return m ? m[1].trim() : seed.company;
        })(),
        currentTitle: (() => {
          const tc = String(draft.brief?.titleAndCompany || '');
          const m = tc.match(/^(.+?)\s+(?:at|,|—|@)\s+/i);
          return m ? m[1].trim() : seed.currentTitle;
        })(),
        stateMetro: draft.brief?.locationTimeZone && draft.brief.locationTimeZone !== 'Not provided' ? draft.brief.locationTimeZone : seed.stateMetro,
        draft,
        status: 'Drafted'
      },
      seed,
      1,
      db.proofs
    );

    db.leads.unshift(lead);
    db.meta.nextLeadSeq = (db.meta.nextLeadSeq || db.leads.length) + 1;
    store.saveDb(db);
    sendJson(res, 201, { ok: true, lead, enrichedBy, state: buildState(db) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/bulk-import-smart') {
    const body = await readBody(req);
    const items = store.parseSmartBulkInput(body.text || '');
    if (!items.length) {
      sendJson(res, 400, { error: 'Paste LinkedIn IDs, URLs, emails, websites, or CSV rows first.' });
      return;
    }
    const db = store.loadDb();
    const added = [];
    let skipped = 0;
    for (const raw of items.slice(0, 500)) {
      const candidate = store.normalizeLead(raw, null, db.meta.nextLeadSeq || db.leads.length + 1, db.proofs);
      if (!candidate.linkedinId && !candidate.email && !candidate.companyWebsite && !candidate.name) {
        skipped++;
        continue;
      }
      if (store.isDuplicateLead(db.leads, candidate)) {
        skipped++;
        continue;
      }
      db.leads.unshift(candidate);
      db.meta.nextLeadSeq = (db.meta.nextLeadSeq || db.leads.length) + 1;
      added.push(candidate);
    }
    store.saveDb(db);
    sendJson(res, 201, {
      ok: true,
      added: added.length,
      skipped,
      addedIds: added.map((l) => l.id),
      enrichmentStatus: enrich.getEnrichmentStatus(),
      state: buildState(db)
    });
    return;
  }

  const autoDraftMatch = pathname.match(/^\/api\/leads\/([^/]+)\/auto-draft$/);
  if (req.method === 'POST' && autoDraftMatch) {
    const id = decodeURIComponent(autoDraftMatch[1]);
    const db = store.loadDb();
    const idx = db.leads.findIndex((l) => l.id === id);
    if (idx === -1) {
      sendJson(res, 404, { error: 'Lead not found.' });
      return;
    }
    let lead = db.leads[idx];
    let enrichedBy = '';

    // 1. Auto-enrich via Apollo / PDL if key configured and profileText missing
    if (!lead.profileText && enrich.getEnrichmentStatus().configured && (lead.linkedinUrl || lead.email)) {
      try {
        const enriched = await enrich.enrichLeadProfile({ linkedinUrl: lead.linkedinUrl, email: lead.email });
        if (enriched) {
          enrichedBy = enriched.provider;
          lead = store.normalizeLead(
            {
              name: enriched.name || lead.name,
              email: enriched.email || lead.email,
              currentTitle: enriched.currentTitle || lead.currentTitle,
              company: enriched.company || lead.company,
              companyWebsite: enriched.companyWebsite || lead.companyWebsite,
              stateMetro: enriched.stateMetro || lead.stateMetro,
              linkedinUrl: enriched.linkedinUrl || lead.linkedinUrl,
              profileText: enriched.profileText || lead.profileText,
              notes: lead.notes || `Auto-enriched via ${enrichedBy}`
            },
            lead,
            1,
            db.proofs
          );
        }
      } catch (err) {
        // Record error cleanly only if no fallback exists
        if (!lead.companyWebsite && !store.deriveCompanyDomainFromEmail(lead.email) && !lead.company) {
          throw err;
        }
      }
    }

    // 2. Auto-fetch public non-LinkedIn company website
    const siteUrl = lead.companyWebsite || store.deriveCompanyDomainFromEmail(lead.email);
    if (!lead.websiteSummary && siteUrl) {
      try {
        const ws = await store.analyzeCompanyWebsite(siteUrl, lead.segment);
        lead = store.normalizeLead(
          {
            companyWebsite: ws.website,
            websiteSummary: ws,
            personalizationHook: lead.personalizationHook || ws.personalizationHook,
            workflowHypothesis: lead.workflowHypothesis || ws.workflowHypothesis
          },
          lead,
          1,
          db.proofs
        );
      } catch {
        // Non-fatal if we still have profileText / company
      }
    }

    // Check if we have enough real facts to avoid hallucination
    const hasRealFacts = Boolean(
      lead.profileText ||
      lead.websiteSummary?.title ||
      lead.personalizationHook ||
      (lead.name && lead.company)
    );
    if (!hasRealFacts) {
      db.leads[idx] = lead;
      store.saveDb(db);
      sendJson(res, 200, {
        ok: true,
        needsData: true,
        reason: 'No profile data, work email domain, company website, or Apollo/PDL enrichment key.',
        lead,
        state: buildState(db)
      });
      return;
    }

    const colleagueContext = store.getColleagueContext(db.leads, lead);
    const draft = await llm.generateEmailSequence(lead, {
      approvedProofs: db.proofs,
      model: db.meta.defaultModel || '',
      voiceOverride: lead.founderSender || 'auto',
      segmentOverride: lead.segment || 'auto',
      colleagueContext
    });
    lead = store.normalizeLead(
      {
        name: draft.brief?.name && draft.brief.name !== 'Not provided' ? draft.brief.name : lead.name,
        draft,
        status: ['Sent', 'Replied', 'DNC'].includes(lead.status) ? lead.status : 'Drafted'
      },
      lead,
      1,
      db.proofs
    );
    db.leads[idx] = lead;
    store.saveDb(db);
    sendJson(res, 200, { ok: true, needsData: false, enrichedBy, lead, state: buildState(db) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/leads/reset-unexported') {
    const db = store.loadDb();
    const resetCount = store.resetUnexportedDrafts(db);
    sendJson(res, 200, { ok: true, resetCount, state: buildState(db) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/leads') {
    const body = await readBody(req);
    if (!body.linkedinUrl && !body.linkedinId && !body.email && !body.name && !body.company) {
      sendJson(res, 400, { error: 'Enter at least a LinkedIn ID/URL, email, or name.' });
      return;
    }
    const db = store.loadDb();
    const lead = store.normalizeLead(body, null, db.meta.nextLeadSeq || db.leads.length + 1, db.proofs);
    db.leads.unshift(lead);
    db.meta.nextLeadSeq = (db.meta.nextLeadSeq || db.leads.length) + 1;
    store.saveDb(db);
    sendJson(res, 201, { ok: true, lead, state: buildState(db) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/leads/import') {
    const body = await readBody(req);
    let items = [];
    if (body.mode === 'csv') {
      items = store.parseCsvLeads(body.text || '');
    } else if (body.mode === 'ids') {
      items = store.parseIdLines(body.text || '');
    } else if (Array.isArray(body.leads)) {
      items = body.leads;
    }
    if (!items.length) {
      sendJson(res, 400, { error: 'No valid leads found to import.' });
      return;
    }
    const db = store.loadDb();
    const added = [];
    let skipped = 0;
    for (const raw of items.slice(0, 500)) {
      const candidate = store.normalizeLead(raw, null, db.meta.nextLeadSeq || db.leads.length + 1, db.proofs);
      if (!candidate.linkedinId && !candidate.email && !candidate.name && !candidate.company) {
        skipped++;
        continue;
      }
      if (store.isDuplicateLead(db.leads, candidate)) {
        skipped++;
        continue;
      }
      db.leads.unshift(candidate);
      db.meta.nextLeadSeq = (db.meta.nextLeadSeq || db.leads.length) + 1;
      added.push(candidate);
    }
    store.saveDb(db);
    sendJson(res, 201, { ok: true, added: added.length, skipped, state: buildState(db) });
    return;
  }

  const researchMatch = pathname.match(/^\/api\/leads\/([^/]+)\/research-website$/);
  if (req.method === 'POST' && researchMatch) {
    const id = decodeURIComponent(researchMatch[1]);
    const body = await readBody(req);
    const db = store.loadDb();
    const idx = db.leads.findIndex((l) => l.id === id);
    if (idx === -1) {
      sendJson(res, 404, { error: 'Lead not found.' });
      return;
    }
    const lead = db.leads[idx];
    const urlToCheck = String(body.url || lead.companyWebsite || store.deriveCompanyDomainFromEmail(lead.email)).trim();
    const analysis = await store.analyzeCompanyWebsite(urlToCheck, lead.segment);
    db.leads[idx] = store.normalizeLead(
      {
        companyWebsite: analysis.website,
        websiteSummary: analysis,
        personalizationHook: lead.personalizationHook || analysis.personalizationHook,
        workflowHypothesis: lead.workflowHypothesis || analysis.workflowHypothesis
      },
      lead,
      1,
      db.proofs
    );
    store.saveDb(db);
    sendJson(res, 200, { ok: true, analysis, lead: db.leads[idx], state: buildState(db) });
    return;
  }

  const generateMatch = pathname.match(/^\/api\/leads\/([^/]+)\/generate$/);
  if (req.method === 'POST' && generateMatch) {
    const id = decodeURIComponent(generateMatch[1]);
    const body = await readBody(req);
    const db = store.loadDb();
    const idx = db.leads.findIndex((l) => l.id === id);
    if (idx === -1) {
      sendJson(res, 404, { error: 'Lead not found.' });
      return;
    }
    const current = db.leads[idx];
    const patched = body.profileText !== undefined || body.segment !== undefined || body.founderSender !== undefined
      ? store.normalizeLead(
          {
            profileText: body.profileText ?? current.profileText,
            segment: body.segment ?? current.segment,
            founderSender: body.founderSender ?? current.founderSender
          },
          current,
          1,
          db.proofs
        )
      : current;

    const colleagueContext = store.getColleagueContext(db.leads, patched);
    const draft = await llm.generateEmailSequence(patched, {
      approvedProofs: db.proofs,
      model: body.model || db.meta.defaultModel || '',
      voiceOverride: body.founderSender || 'auto',
      segmentOverride: body.segment || 'auto',
      colleagueContext
    });
    const nextStatus = ['Sent', 'Replied', 'DNC'].includes(patched.status) ? patched.status : 'Drafted';
    db.leads[idx] = store.normalizeLead({ draft, status: nextStatus }, patched, 1, db.proofs);
    store.saveDb(db);
    sendJson(res, 200, { ok: true, lead: db.leads[idx], state: buildState(db) });
    return;
  }

  const statusMatch = pathname.match(/^\/api\/leads\/([^/]+)\/status$/);
  if (req.method === 'POST' && statusMatch) {
    const id = decodeURIComponent(statusMatch[1]);
    const body = await readBody(req);
    const status = String(body.status || '');
    if (!store.VALID_STATUSES.includes(status)) {
      sendJson(res, 400, { error: 'Invalid status.' });
      return;
    }
    const db = store.loadDb();
    const idx = db.leads.findIndex((l) => l.id === id);
    if (idx === -1) {
      sendJson(res, 404, { error: 'Lead not found.' });
      return;
    }
    const patch = { status };
    if (status === 'Sent') {
      const sentDate = body.sentDate || store.todayISO();
      patch.sentDate = sentDate;
      patch.followUpDate = store.addCalendarDays(sentDate, 4);
    } else if (status === 'Replied' && body.replyNote !== undefined) {
      patch.replyNote = body.replyNote;
      patch.followUpDate = '';
    } else if (status === 'DNC') {
      patch.followUpDate = '';
    }
    db.leads[idx] = store.normalizeLead(patch, db.leads[idx], 1, db.proofs);
    store.saveDb(db);
    sendJson(res, 200, { ok: true, lead: db.leads[idx], state: buildState(db) });
    return;
  }

  const leadMatch = pathname.match(/^\/api\/leads\/([^/]+)$/);
  if (leadMatch) {
    const id = decodeURIComponent(leadMatch[1]);
    const db = store.loadDb();
    const idx = db.leads.findIndex((l) => l.id === id);
    if (idx === -1) {
      sendJson(res, 404, { error: 'Lead not found.' });
      return;
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req);
      db.leads[idx] = store.normalizeLead(body, db.leads[idx], 1, db.proofs);
      store.saveDb(db);
      sendJson(res, 200, { ok: true, lead: db.leads[idx], state: buildState(db) });
      return;
    }
    if (req.method === 'DELETE') {
      db.leads.splice(idx, 1);
      store.saveDb(db);
      sendJson(res, 200, { ok: true, state: buildState(db) });
      return;
    }
  }

  const proofMatch = pathname.match(/^\/api\/proofs\/([^/]+)$/);
  if (req.method === 'PATCH' && proofMatch) {
    const id = decodeURIComponent(proofMatch[1]);
    const body = await readBody(req);
    const db = store.loadDb();
    const proof = db.proofs.find((p) => p.id === id);
    if (!proof) {
      sendJson(res, 404, { error: 'Proof asset not found.' });
      return;
    }
    proof.approved = Boolean(body.approved);
    proof.approvedBy = proof.approved ? String(body.approvedBy || 'Founder') : '';
    proof.approvedDate = proof.approved ? store.todayISO() : '';
    // Re-evaluate guardrail checks across existing drafts
    db.leads = db.leads.map((l) => {
      if (!l.draft) return l;
      const checks = llm.runGuardrailChecks(l.draft, db.proofs);
      return { ...l, draft: { ...l.draft, checks, markdown: llm.buildMarkdownReport(l.draft, checks) } };
    });
    store.saveDb(db);
    sendJson(res, 200, { ok: true, proof, state: buildState(db) });
    return;
  }

  sendJson(res, 404, { error: 'API route not found.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
    } else {
      serveStatic(urlObj.pathname, res);
    }
  } catch (err) {
    console.error('Server error:', err);
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    sendJson(res, status, { error: err.message || 'Internal server error' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const st = llm.getPublicStatus();
    console.log(`OutGrow Email Campaign Studio running at http://${HOST}:${PORT}`);
    console.log(`NVIDIA LLM: ${st.configured ? `ready (${st.keySource}, model: ${st.model})` : 'not configured — copy .env.example to .env'}`);
  });
}

module.exports = { server, PORT, HOST };
