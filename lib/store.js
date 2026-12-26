'use strict';

const fs = require('fs');
const path = require('path');
const { SEGMENTS, INITIAL_PROOFS } = require('./data');
const llm = require('./llm');

const DATA_DIR = process.env.OUTGROW_DATA_DIR
  ? path.resolve(process.env.OUTGROW_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com',
  'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com',
  'proton.me', 'protonmail.com', 'zoho.com', 'mail.com'
]);

const VALID_STATUSES = ['Queued', 'Drafted', 'Approved', 'Sent', 'Replied', 'DNC'];

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function addCalendarDays(isoDate, days) {
  const date = isoDate ? new Date(`${isoDate}T12:00:00Z`) : new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function createInitialDb() {
  return {
    meta: { nextLeadSeq: 1, nextBatchSeq: 1, batches: [], defaultModel: '' },
    proofs: INITIAL_PROOFS.map((p) => ({ ...p })),
    leads: []
  };
}

function loadDb() {
  if (!fs.existsSync(DB_PATH)) {
    const db = createInitialDb();
    saveDb(db);
    return db;
  }
  const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  db.meta = db.meta || { nextLeadSeq: (db.leads?.length || 0) + 1, defaultModel: '' };
  if (!Number.isInteger(db.meta.nextBatchSeq) || db.meta.nextBatchSeq < 1) db.meta.nextBatchSeq = 1;
  if (!Array.isArray(db.meta.batches)) db.meta.batches = [];
  db.proofs = Array.isArray(db.proofs) && db.proofs.length ? db.proofs : INITIAL_PROOFS.map((p) => ({ ...p }));
  db.leads = Array.isArray(db.leads) ? db.leads : [];
  return db;
}

function saveDb(db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_PATH);
}

function normalizeLinkedInInput(raw) {
  const val = String(raw || '').trim();
  if (!val) return { linkedinId: '', linkedinUrl: '' };
  const urlMatch = val.match(/linkedin\.com\/in\/([^/?#\s]+)/i);
  if (urlMatch) {
    const id = decodeURIComponent(urlMatch[1]).replace(/\/+$/, '');
    return { linkedinId: id, linkedinUrl: `https://www.linkedin.com/in/${encodeURIComponent(id)}/` };
  }
  // Treat bare handle / ID (strip leading @ or /in/)
  const bare = val
    .replace(/^@+/, '')
    .replace(/^\/?in\//i, '')
    .replace(/\/+$/, '')
    .trim();
  if (/^[A-Za-z0-9][A-Za-z0-9._%-]{1,120}$/.test(bare)) {
    return { linkedinId: bare, linkedinUrl: `https://www.linkedin.com/in/${encodeURIComponent(bare)}/` };
  }
  return { linkedinId: bare, linkedinUrl: /^https?:\/\//i.test(val) ? val : '' };
}

function slugToDisplayName(slug) {
  if (!slug) return '';
  return String(slug)
    .replace(/-[a-f0-9]{6,}$/i, '')
    .replace(/-\d{3,}$/i, '')
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function deriveCompanyDomainFromEmail(email) {
  const str = String(email || '').trim().toLowerCase();
  const at = str.lastIndexOf('@');
  if (at === -1) return '';
  const domain = str.slice(at + 1).trim();
  if (!domain || !domain.includes('.') || FREE_EMAIL_DOMAINS.has(domain)) return '';
  return `https://${domain}`;
}

function normalizeLead(input = {}, existing = null, seq = 1, proofs = []) {
  const now = new Date().toISOString();
  const rawLi = input.linkedinUrl !== undefined ? input.linkedinUrl : input.linkedinId !== undefined ? input.linkedinId : existing?.linkedinUrl || existing?.linkedinId || '';
  const { linkedinId, linkedinUrl } = normalizeLinkedInInput(rawLi);
  const email = String(input.email ?? existing?.email ?? '').trim().toLowerCase();
  const rawName = String(input.name ?? existing?.name ?? '').trim();
  const name = rawName || (linkedinId ? slugToDisplayName(linkedinId) : '');
  const rawSite = String(input.companyWebsite ?? existing?.companyWebsite ?? '').trim();
  const companyWebsite = rawSite || deriveCompanyDomainFromEmail(email);

  let status = input.status ?? existing?.status ?? 'Queued';
  if (!VALID_STATUSES.includes(status)) status = 'Queued';

  const lead = {
    id: existing?.id || `EC-${String(seq).padStart(4, '0')}`,
    name,
    email,
    company: String(input.company ?? existing?.company ?? '').trim(),
    currentTitle: String(input.currentTitle ?? existing?.currentTitle ?? '').trim(),
    linkedinId,
    linkedinUrl,
    companyWebsite,
    stateMetro: String(input.stateMetro ?? existing?.stateMetro ?? '').trim(),
    segment: SEGMENTS[input.segment] ? input.segment : existing?.segment || 'auto',
    founderSender: ['Zain', 'Anwar'].includes(input.founderSender) ? input.founderSender : existing?.founderSender || 'auto',
    profileText: String(input.profileText ?? existing?.profileText ?? '').trim(),
    personalizationHook: String(input.personalizationHook ?? existing?.personalizationHook ?? '').trim(),
    workflowHypothesis: String(input.workflowHypothesis ?? existing?.workflowHypothesis ?? '').trim(),
    websiteSummary: input.websiteSummary !== undefined ? input.websiteSummary : existing?.websiteSummary || null,
    notes: String(input.notes ?? existing?.notes ?? '').trim(),
    replyNote: String(input.replyNote ?? existing?.replyNote ?? '').trim(),
    status,
    sentDate: String(input.sentDate ?? existing?.sentDate ?? '').trim(),
    followUpDate: String(input.followUpDate ?? existing?.followUpDate ?? '').trim(),
    batchNumber: input.batchNumber !== undefined ? input.batchNumber : (existing?.batchNumber ?? null),
    exportedAt: String(input.exportedAt ?? existing?.exportedAt ?? '').trim(),
    draft: existing?.draft || null,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  if (input.draft !== undefined) {
    if (input.draft === null) {
      lead.draft = null;
    } else {
      const merged = {
        ...(existing?.draft || {}),
        ...input.draft,
        primaryEmail: {
          ...(existing?.draft?.primaryEmail || {}),
          ...(input.draft.primaryEmail || {})
        },
        followUpEmail: {
          ...(existing?.draft?.followUpEmail || {}),
          ...(input.draft.followUpEmail || {})
        }
      };
      merged.checks = llm.runGuardrailChecks(merged, proofs);
      merged.markdown = llm.buildMarkdownReport(merged, merged.checks);
      lead.draft = merged;
    }
  }

  return lead;
}

function isDuplicateLead(existingLeads, candidate) {
  const cId = String(candidate.linkedinId || '').toLowerCase();
  const cEmail = String(candidate.email || '').toLowerCase();
  return existingLeads.some((l) => {
    if (cId && l.linkedinId && l.linkedinId.toLowerCase() === cId) return true;
    if (cEmail && l.email && l.email.toLowerCase() === cEmail) return true;
    return false;
  });
}

function computeStats(leads) {
  const today = todayISO();
  const counts = {
    total: leads.length,
    queued: 0,
    drafted: 0,
    approved: 0,
    sent: 0,
    followUpDue: 0,
    replied: 0,
    dnc: 0,
    guardrailIssues: 0
  };
  for (const l of leads) {
    if (l.status === 'Queued') counts.queued++;
    else if (l.status === 'Drafted') counts.drafted++;
    else if (l.status === 'Approved') counts.approved++;
    else if (l.status === 'Sent') {
      counts.sent++;
      if (l.followUpDate && l.followUpDate <= today) counts.followUpDue++;
    } else if (l.status === 'Replied') counts.replied++;
    else if (l.status === 'DNC') counts.dnc++;
    if (l.draft?.checks && !l.draft.checks.allChecksPass && l.status !== 'DNC') {
      counts.guardrailIssues++;
    }
  }
  return counts;
}

function parseCsvRows(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field.trim());
        if (row.some(Boolean)) rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field.trim());
        if (row.some(Boolean)) rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function mapCsvHeader(rawHeader) {
  const h = String(rawHeader || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (/^(linkedin|linkedin_id|linkedin_url|linkedin_profile|linkedin_profile_url|profile_url|li_url|handle|slug)$/.test(h)) return 'linkedinUrl';
  if (/^(email|work_email|email_address|business_email)$/.test(h)) return 'email';
  if (/^(name|full_name|contact_name|prospect_name)$/.test(h)) return 'name';
  if (/^(first_name|firstname)$/.test(h)) return 'firstName';
  if (/^(last_name|lastname)$/.test(h)) return 'lastName';
  if (/^(company|company_name|organization|account)$/.test(h)) return 'company';
  if (/^(title|job_title|current_title|role)$/.test(h)) return 'currentTitle';
  if (/^(website|company_website|domain|url|site)$/.test(h)) return 'companyWebsite';
  if (/^(location|metro|state|state_metro|city)$/.test(h)) return 'stateMetro';
  if (/^(segment|industry|vertical)$/.test(h)) return 'segment';
  if (/^(voice|sender|founder_sender)$/.test(h)) return 'founderSender';
  if (/^(profile_text|about|bio|summary|headline|linkedin_text)$/.test(h)) return 'profileText';
  if (/^(hook|personalization_hook)$/.test(h)) return 'personalizationHook';
  if (/^(notes|note)$/.test(h)) return 'notes';
  return '';
}

function parseCsvLeads(csvText) {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];
  const headers = rows[0].map(mapCsvHeader);
  const out = [];
  for (const row of rows.slice(1)) {
    const obj = {};
    headers.forEach((key, idx) => {
      if (!key) return;
      const val = row[idx] || '';
      if (!val) return;
      obj[key] = obj[key] ? `${obj[key]} ${val}` : val;
    });
    if (!obj.name && (obj.firstName || obj.lastName)) {
      obj.name = [obj.firstName, obj.lastName].filter(Boolean).join(' ').trim();
    }
    delete obj.firstName;
    delete obj.lastName;
    if (obj.linkedinUrl || obj.email || obj.name || obj.company) {
      out.push(obj);
    }
  }
  return out;
}

function parseIdLines(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (const line of lines) {
    if (line.startsWith('#')) continue;
    const parts = line.includes('|')
      ? line.split('|').map((s) => s.trim())
      : line.includes('\t')
        ? line.split('\t').map((s) => s.trim())
        : line.includes(',')
          ? line.split(',').map((s) => s.trim())
          : [line];
    const seed = {};
    for (const part of parts) {
      if (!part) continue;
      if (!seed.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(part)) {
        seed.email = part;
      } else if (!seed.linkedinUrl && /linkedin\.com\/in\//i.test(part)) {
        seed.linkedinUrl = part;
      } else if (!seed.companyWebsite && /^https?:\/\//i.test(part) && !/linkedin\.com/i.test(part)) {
        seed.companyWebsite = part;
      } else if (!seed.companyWebsite && /^[a-z0-9-]+\.(com|net|org|io|co|biz|us|ai|info)$/i.test(part)) {
        seed.companyWebsite = `https://${part}`;
      } else if (!seed.linkedinUrl) {
        seed.linkedinUrl = part;
      } else if (!seed.name) {
        seed.name = part;
      } else if (!seed.company) {
        seed.company = part;
      } else if (!seed.currentTitle) {
        seed.currentTitle = part;
      }
    }
    if (seed.linkedinUrl || seed.email || seed.companyWebsite || seed.name) out.push(seed);
  }
  return out;
}

function parseSmartBulkInput(text) {
  const trimmed = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) return [];
  const firstLine = trimmed.split(/\r?\n/, 1)[0] || '';
  const looksLikeCsvHeader =
    firstLine.includes(',') &&
    /\b(linkedin|email|name|company|title|website|domain|profile|about|handle|slug)\b/i.test(firstLine);
  if (looksLikeCsvHeader) {
    const csvItems = parseCsvLeads(trimmed);
    if (csvItems.length) return csvItems;
  }
  return parseIdLines(trimmed);
}

function csvEscape(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function splitParagraphs(text, maxSlots = 5) {
  const parts = String(text || '')
    .split(/\r?\n\s*\r?\n/)
    .map((s) => s.replace(/\s*\r?\n\s*/g, ' ').trim())
    .filter(Boolean);
  if (parts.length > maxSlots) {
    // Never merge a standalone "Best," sign-off into the previous body paragraph
    const last = parts[parts.length - 1];
    if (/^best,$/i.test(last) && maxSlots >= 2) {
      const bodyParts = parts.slice(0, -1);
      const bodyLimit = maxSlots - 1;
      const head = bodyParts.slice(0, bodyLimit - 1);
      head.push(bodyParts.slice(bodyLimit - 1).join(' '));
      head.push(last);
      return head;
    }
    const head = parts.slice(0, maxSlots - 1);
    head.push(parts.slice(maxSlots - 1).join(' '));
    return head;
  }
  while (parts.length < maxSlots) parts.push('');
  return parts;
}

function getBatchSummary(db) {
  const today = todayISO();
  const todayMs = Date.parse(`${today}T12:00:00Z`);
  const unexportedReady = db.leads.filter((l) => l.email && l.draft && l.status !== 'DNC' && !l.batchNumber).length;
  let followUpsDueCount = 0;

  const batches = (db.meta.batches || []).map((b) => {
    const dueDate = b.followUpDueDate || addCalendarDays(b.date, 5);
    const dueMs = Date.parse(`${dueDate}T12:00:00Z`);
    const daysLeft = Math.round((dueMs - todayMs) / 86400000);
    const followUpDone = Boolean(b.followUpDone);
    let dueState = 'upcoming';
    if (followUpDone) dueState = 'done';
    else if (daysLeft < 0) { dueState = 'overdue'; followUpsDueCount++; }
    else if (daysLeft === 0) { dueState = 'due'; followUpsDueCount++; }
    return {
      ...b,
      followUpDueDate: dueDate,
      followUpDone,
      daysLeft,
      dueState,
      count: db.leads.filter((l) => l.batchNumber === b.batchNumber).length
    };
  });

  return {
    nextBatchNumber: db.meta.nextBatchSeq || (batches.length + 1),
    unexportedReady,
    followUpsDueCount,
    batches
  };
}

function setBatchFollowUpDone(db, batchNumber, done) {
  const target = (db.meta.batches || []).find((b) => b.batchNumber === Number(batchNumber));
  if (!target) {
    const err = new Error('Batch not found.');
    err.status = 404;
    throw err;
  }
  target.followUpDone = Boolean(done);
  target.followUpDoneAt = target.followUpDone ? new Date().toISOString() : '';
  saveDb(db);
  return target;
}

function buildMailerCsvFromLeads(eligible, batchLabel = '') {
  // Strictly lock CSV slots to match the Mailer HTML snippet (initialP1..P5, followUpP1..P4)
  const maxInit = llm.MAX_INITIAL_PARAGRAPHS;
  const maxFu = llm.MAX_FOLLOWUP_PARAGRAPHS;

  const initCols = Array.from({ length: maxInit }, (_, i) => `initialP${i + 1}`);
  const fuCols = Array.from({ length: maxFu }, (_, i) => `followUpP${i + 1}`);
  const headers = [
    'email', 'subscribed', 'batch', 'firstName', 'name', 'company', 'role',
    'initialSubject', 'initialSubjectB', 'initialBody', ...initCols,
    'followUpSubject', 'followUpBody', ...fuCols,
    'segment', 'senderVoice', 'linkedinUrl'
  ];

  const rows = eligible.map((l) => {
    const p = l.draft?.primaryEmail || {};
    const f = l.draft?.followUpEmail || {};
    const cleanInitBody = llm.normalizeEmailBody(p.body || '', { maxParagraphs: maxInit, isFollowUp: false });
    const cleanFuBody = llm.normalizeEmailBody(f.body || '', { maxParagraphs: maxFu, isFollowUp: true });
    const selectedSubject = l.draft?.selectedSubject === 'B' ? (p.subjectB || p.subjectA || '') : (p.subjectA || p.subjectB || '');
    const firstName = String(l.name || '').trim().split(/\s+/)[0] || '';
    const initParas = splitParagraphs(cleanInitBody, maxInit);
    // Reserve followUpP4 strictly for "Best," so the Mailer snippet places the audit link cleanly above the sign-off
    const fuPartsRaw = cleanFuBody.split(/\r?\n\s*\r?\n/).map((s) => s.replace(/\s*\r?\n\s*/g, ' ').trim()).filter(Boolean);
    const hasFuBest = /^best,$/i.test(fuPartsRaw[fuPartsRaw.length - 1] || '');
    const fuBodyOnly = hasFuBest ? fuPartsRaw.slice(0, -1).join('\n\n') : cleanFuBody;
    const fuParas = [...splitParagraphs(fuBodyOnly, maxFu - 1), hasFuBest ? 'Best,' : ''];
    const segment = l.segment !== 'auto' ? l.segment : (l.draft?.brief?.detectedSegment || '');
    const senderVoice = l.founderSender !== 'auto' ? l.founderSender : (l.draft?.brief?.recommendedVoice || '');
    const label = batchLabel || (l.batchNumber ? `Batch ${l.batchNumber}` : '');
    return [
      l.email, 'true', label, firstName, l.name, l.company, l.currentTitle,
      selectedSubject, p.subjectB || '', cleanInitBody, ...initParas,
      f.subject || '', cleanFuBody, ...fuParas,
      segment, senderVoice, l.linkedinUrl
    ];
  });

  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
}

function exportOutgrowMailerCsv(db, batchParam = 'next') {
  if (batchParam === 'all') {
    const eligible = db.leads.filter((l) => l.email && l.draft && l.status !== 'DNC');
    return {
      csv: buildMailerCsvFromLeads(eligible),
      filename: `outgrow-mailer-all-${todayISO()}.csv`,
      count: eligible.length,
      createdBatch: false
    };
  }

  const parsedNum = Number(batchParam);
  if (Number.isInteger(parsedNum) && parsedNum >= 1) {
    const eligible = db.leads.filter((l) => l.batchNumber === parsedNum);
    const meta = (db.meta.batches || []).find((b) => b.batchNumber === parsedNum);
    return {
      csv: buildMailerCsvFromLeads(eligible, `Batch ${parsedNum}`),
      filename: meta?.filename || `outgrow-mailer-batch-${parsedNum}-${todayISO()}.csv`,
      count: eligible.length,
      batchNumber: parsedNum,
      createdBatch: false
    };
  }

  // Default: export ONLY unexported drafted leads into a brand-new numbered batch!
  const eligible = db.leads.filter((l) => l.email && l.draft && l.status !== 'DNC' && !l.batchNumber);
  if (!eligible.length) {
    const err = new Error('No new unexported drafted leads to export. Choose an earlier batch to re-download, or draft new leads first.');
    err.status = 400;
    throw err;
  }

  const batchNumber = db.meta.nextBatchSeq || 1;
  const date = todayISO();
  const filename = `outgrow-mailer-batch-${batchNumber}-${date}.csv`;
  const exportedAt = new Date().toISOString();

  for (const lead of eligible) {
    lead.batchNumber = batchNumber;
    lead.exportedAt = exportedAt;
  }
  db.meta.batches = Array.isArray(db.meta.batches) ? db.meta.batches : [];
  db.meta.batches.push({
    batchNumber,
    label: `Batch ${batchNumber}`,
    filename,
    count: eligible.length,
    date,
    followUpDueDate: addCalendarDays(date, 5),
    followUpDone: false,
    followUpDoneAt: '',
    createdAt: exportedAt
  });
  db.meta.nextBatchSeq = batchNumber + 1;
  saveDb(db);

  return {
    csv: buildMailerCsvFromLeads(eligible, `Batch ${batchNumber}`),
    filename,
    count: eligible.length,
    batchNumber,
    createdBatch: true
  };
}

function exportCampaignCsv(db, statusFilter = '') {
  const headers = [
    'Lead ID', 'Status', 'Email', 'First Name', 'Full Name', 'Company', 'Title',
    'LinkedIn ID', 'LinkedIn URL', 'Website', 'Location', 'Segment', 'Sender Voice',
    'Subject A', 'Subject B', 'Selected Subject', 'Initial Email Body', 'Initial Words',
    'Follow-Up Subject', 'Follow-Up Body', 'Follow-Up Words', 'Guardrails Passed',
    'Sent Date', 'Follow-Up Due Date', 'Reply Note', 'Notes'
  ];
  const filtered = statusFilter && statusFilter !== 'all'
    ? db.leads.filter((l) => l.status === statusFilter)
    : db.leads;

  const rows = filtered.map((l) => {
    const p = l.draft?.primaryEmail || {};
    const f = l.draft?.followUpEmail || {};
    const c = l.draft?.checks || {};
    const selectedSubject = l.draft?.selectedSubject === 'B' ? p.subjectB : p.subjectA;
    const first = String(l.name || '').trim().split(/\s+/)[0] || '';
    const detectedSeg = l.segment !== 'auto' ? l.segment : (l.draft?.brief?.detectedSegment || '');
    const detectedVoice = l.founderSender !== 'auto' ? l.founderSender : (l.draft?.brief?.recommendedVoice || '');
    return [
      l.id, l.status, l.email, first, l.name, l.company, l.currentTitle,
      l.linkedinId, l.linkedinUrl, l.companyWebsite, l.stateMetro, detectedSeg, detectedVoice,
      p.subjectA || '', p.subjectB || '', selectedSubject || '', p.body || '', c.initialWordCount ?? '',
      f.subject || '', f.body || '', c.followUpWordCount ?? '', c.allChecksPass === undefined ? '' : (c.allChecksPass ? 'Yes' : 'Review'),
      l.sentDate, l.followUpDate, l.replyNote, l.notes
    ];
  });

  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractReadableText(html, maxChars = 1400) {
  const cleaned = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|template|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|footer)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/section|\/article)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const decoded = decodeHtmlEntities(cleaned)
    .replace(/[ \t]+/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 25 && !/^(cookie|privacy policy|terms of service|accept all|all rights reserved|©)/i.test(l));
  const deduped = [...new Set(decoded)];
  return deduped.join(' | ').slice(0, maxChars).trim();
}

function extractHeadings(html) {
  const matches = [...String(html || '').matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)];
  const out = [];
  for (const m of matches) {
    const text = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (text.length >= 6 && text.length <= 140 && !out.includes(text)) out.push(text);
    if (out.length >= 8) break;
  }
  return out;
}

function findSubpageUrls(html, baseUrl) {
  const base = new URL(baseUrl);
  const links = [...String(html || '').matchAll(/href=["']([^"'#]+)["']/gi)];
  const scored = [];
  const seen = new Set([base.pathname.replace(/\/+$/, '') || '/']);
  for (const m of links) {
    const raw = m[1].trim();
    if (/^(mailto:|tel:|javascript:)/i.test(raw)) continue;
    let u;
    try { u = new URL(raw, base); } catch { continue; }
    if (u.hostname !== base.hostname || u.hostname.toLowerCase().includes('linkedin.com')) continue;
    const p = u.pathname.replace(/\/+$/, '') || '/';
    if (seen.has(p) || /\.(pdf|jpg|jpeg|png|svg|webp|zip|css|js)$/i.test(p)) continue;
    seen.add(p);
    let score = 0;
    if (/\/(about|about-us|who-we-are|our-story|company)\b/i.test(p)) score = 3;
    else if (/\/(services|what-we-do|solutions|capabilities|specialties|industries|markets)\b/i.test(p)) score = 2;
    else if (/\/(locations|areas-served|offices|contact)\b/i.test(p)) score = 1;
    if (score > 0) scored.push({ url: u.toString(), score, path: p });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 2);
}

async function analyzeCompanyWebsite(rawUrl) {
  let targetUrl = String(rawUrl || '').trim();
  if (!targetUrl) {
    const err = new Error('Add a company website URL or work email first.');
    err.status = 400;
    throw err;
  }
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `https://${targetUrl}`;
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    const err = new Error('Invalid website URL.');
    err.status = 400;
    throw err;
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    const err = new Error('Only http and https URLs are supported.');
    err.status = 400;
    throw err;
  }
  if (parsed.hostname.toLowerCase().includes('linkedin.com')) {
    const err = new Error('Guardrail block: LinkedIn URLs cannot be fetched or scraped. Enter the company public website instead.');
    err.status = 400;
    throw err;
  }

  const res = await fetch(parsed.toString(), {
    signal: AbortSignal.timeout(6000),
    headers: { 'User-Agent': 'OutGrowEmailStudio/1.0 (Manual Research Helper)' }
  });
  if (!res.ok) {
    const err = new Error(`Website responded with HTTP ${res.status}.`);
    err.status = 502;
    throw err;
  }
  const finalUrl = res.url || parsed.toString();
  const homeHtml = await res.text();
  const fetchedPages = [finalUrl];

  const titleMatch = homeHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ')).trim().slice(0, 140) : parsed.hostname;
  const descMatch = homeHtml.match(/<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["']/i)
    || homeHtml.match(/<meta[^>]+content=["']([\s\S]*?)["'][^>]+name=["']description["']/i);
  const metaDesc = descMatch ? decodeHtmlEntities(descMatch[1].replace(/\s+/g, ' ')).trim().slice(0, 280) : '';

  const headings = extractHeadings(homeHtml);
  let bodyExcerpt = extractReadableText(homeHtml, 1100);
  let combinedLower = homeHtml.toLowerCase();

  // Fetch up to 2 relevant internal pages (/about, /services, etc.) for real context
  const subpages = findSubpageUrls(homeHtml, finalUrl);
  for (const sub of subpages) {
    try {
      const subRes = await fetch(sub.url, {
        signal: AbortSignal.timeout(4000),
        headers: { 'User-Agent': 'OutGrowEmailStudio/1.0 (Manual Research Helper)' }
      });
      if (!subRes.ok) continue;
      const subHtml = await subRes.text();
      fetchedPages.push(sub.url);
      combinedLower += '\n' + subHtml.toLowerCase();
      const subText = extractReadableText(subHtml, 750);
      if (subText) bodyExcerpt = `${bodyExcerpt} || [${sub.path}] ${subText}`.slice(0, 2200);
    } catch {
      // Non-fatal fallback
    }
  }

  const channels = [];
  if (combinedLower.includes('<form') || /request a quote|contact-us|contact us|get a quote|schedule a consultation|book a call/i.test(combinedLower)) {
    channels.push('website inquiry/quote form');
  }
  if (combinedLower.includes('tel:') || /\(\d{3}\)\s*\d{3}-\d{4}/.test(combinedLower)) {
    channels.push('phone line');
  }
  if (combinedLower.includes('mailto:')) channels.push('direct email');
  if (/live chat|intercom|drift|hubspot|podium|sms|text us/i.test(combinedLower)) {
    channels.push('chat/SMS widget');
  }

  // Operational cues to match OutGrow's 5 real pillars (Sales/CRM, Support/Comms, Finance/Admin, Ops/Logistics, Reporting)
  const opsSignals = [];
  if (/\b(?:rfp|rfq|request a quote|bid|submittal|estimate|proposal|spec sheet|application form|intake form|portal)\b/i.test(combinedLower) || /\.pdf\b/i.test(combinedLower)) {
    opsSignals.push('document/PDF or quote/RFP intake');
  }
  if (/\b(?:24\/7|after[- ]hours|emergency|rapid response|on[- ]call|dispatch|same[- ]day)\b/i.test(combinedLower)) {
    opsSignals.push('24/7 or urgent dispatch/response');
  }
  if (/\b(?:multiple locations|multi[- ]location|multi[- ]state|\d+\s+states|\d+\s+locations|\d+\s+offices|nationwide|regional offices|branches)\b/i.test(combinedLower)) {
    opsSignals.push('multi-location or multi-state operations');
  }
  if (/\b(?:invoice|billing|purchase order|\bpo\b|accounting|accounts payable|renewal|contract|subscription|recurring)\b/i.test(combinedLower)) {
    opsSignals.push('billing, PO, or recurring contract renewals');
  }
  if (/\b(?:inventory|warehouse|fleet|stock|delivery|shipping|supply chain|distribution|material handling)\b/i.test(combinedLower)) {
    opsSignals.push('inventory, order, or logistics coordination');
  }
  if (/\b(?:seasonal|winter|summer|storm|snow|holiday|maintenance plan|service agreement)\b/i.test(combinedLower)) {
    opsSignals.push('seasonal demand or maintenance agreements');
  }

  const toolsMentioned = [];
  const toolChecks = [
    ['HubSpot', /\bhubspot\b/i],
    ['Salesforce', /\bsalesforce\b/i],
    ['Zoho', /\bzoho\b/i],
    ['QuickBooks', /\bquickbooks\b/i],
    ['Procore', /\bprocore\b/i],
    ['Buildertrend', /\bbuildertrend\b/i],
    ['ServiceTitan', /\bservicetitan\b/i],
    ['Jobber', /\bjobber\b/i],
    ['Mindbody', /\bmindbody\b/i],
    ['Shopify', /\bshopify\b/i],
    ['NetSuite', /\bnetsuite\b/i]
  ];
  for (const [label, rx] of toolChecks) {
    if (rx.test(combinedLower)) toolsMentioned.push(label);
  }

  return {
    website: finalUrl,
    title,
    metaDesc,
    headings,
    bodyExcerpt,
    channels,
    opsSignals,
    toolsMentioned,
    fetchedPages,
    personalizationHook: '',
    workflowHypothesis: '',
    fetchedAt: new Date().toISOString()
  };
}

function getCompanyKey(lead) {
  const emailDomain = deriveCompanyDomainFromEmail(lead?.email || '');
  if (emailDomain) {
    try { return new URL(emailDomain).hostname.replace(/^www\./, '').toLowerCase(); } catch { /* ignore */ }
  }
  const site = String(lead?.companyWebsite || '').trim();
  if (site) {
    try {
      const u = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`);
      const h = u.hostname.replace(/^www\./, '').toLowerCase();
      if (h && !h.includes('linkedin.com')) return h;
    } catch { /* ignore */ }
  }
  const comp = String(lead?.company || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return comp.length >= 4 ? `name:${comp}` : '';
}

function getColleagueContext(leads, targetLead, limit = 4) {
  const key = getCompanyKey(targetLead);
  if (!key) return [];
  const out = [];
  for (const l of leads || []) {
    if (!l || l.id === targetLead.id || !l.draft?.primaryEmail) continue;
    if (getCompanyKey(l) !== key) continue;
    const body = String(l.draft.primaryEmail.body || '');
    const paras = body.split(/\r?\n\s*\r?\n/).map((s) => s.trim()).filter(Boolean);
    const outgrowPara = paras.find((p) => /\boutgrow\b/i.test(p)) || '';
    const qMatch = body.match(/[^.!?\n]*\?/);
    out.push({
      name: l.name || l.email || '',
      subject: l.draft.primaryEmail.subjectA || '',
      focus: outgrowPara.slice(0, 160),
      question: qMatch ? qMatch[0].trim().slice(0, 140) : ''
    });
    if (out.length >= limit) break;
  }
  return out;
}

function resetUnexportedDrafts(db) {
  let resetCount = 0;
  for (const lead of db.leads) {
    if (lead.batchNumber) continue;
    if (['Sent', 'Replied', 'DNC'].includes(lead.status)) continue;
    if (lead.draft || lead.status !== 'Queued') {
      lead.draft = null;
      lead.status = 'Queued';
      lead.updatedAt = new Date().toISOString();
      resetCount++;
    }
  }
  saveDb(db);
  return resetCount;
}

module.exports = {
  VALID_STATUSES,
  todayISO,
  addCalendarDays,
  loadDb,
  saveDb,
  normalizeLinkedInInput,
  deriveCompanyDomainFromEmail,
  normalizeLead,
  isDuplicateLead,
  computeStats,
  parseCsvLeads,
  parseIdLines,
  parseSmartBulkInput,
  getBatchSummary,
  setBatchFollowUpDone,
  resetUnexportedDrafts,
  getColleagueContext,
  exportCampaignCsv,
  exportOutgrowMailerCsv,
  analyzeCompanyWebsite
};
