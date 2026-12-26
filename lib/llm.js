'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const ENV_PATH = process.env.OUTGROW_ENV_FILE
  ? path.resolve(process.env.OUTGROW_ENV_FILE)
  : path.join(ROOT_DIR, '.env');
const ENV_EXAMPLE_PATH = path.join(ROOT_DIR, '.env.example');
const DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

const MAX_INITIAL_PARAGRAPHS = 5;
const MAX_FOLLOWUP_PARAGRAPHS = 4;
const MAX_PARAGRAPH_CHARS = 360;

const FAKE_REPLY_PATTERN = /\b(?:since you (?:said|mentioned|noted|replied|shared|asked)|as you (?:said|mentioned|noted)|thanks for (?:replying|getting back|your note)|good to hear from you|following up on (?:your|the checklist) request)\b/i;
const GREETING_ONLY_PATTERN = /^(?:hi|hey|hello)\s+[^,\n]{1,45},$/i;
const MERGED_GREETING_PATTERN = /^((?:hi|hey|hello)\s+[^,\n]{1,45},)[ \t]+([\s\S]+)$/i;
const STANDALONE_SIGNOFF_PATTERN = /^best,$/i;
const LOWER_AFTER_GREETING_PATTERN = /^(?:[Hh]i|[Hh]ey|[Hh]ello)\s+[^,\n]{1,45},\n\n([a-z])/;

const BANNED_BUZZWORDS = [
  'revolutionize', 'revolutionise', 'hyper-growth', 'hypergrowth', 'synergy',
  '10x', 'ai-powered solution', 'game-changer', 'game changer', 'cutting-edge',
  'disruptive', 'unlock your potential', 'hope this finds you well',
  'i wanted to reach out', 'just checking in', 'floating this to the top',
  'us metro presence', 'active hiring page', 'following up on the checklist request',
  // Internal OutGrow jargon & defensive anti-AI clichés (must translate into buyer tasks instead)
  'separate what stays with people', 'what bounded helpers', 'bounded helpers',
  'bounded helper', 'bounded triage', 'person / rule / agent', 'automation overreach',
  'without ai hype', 'noise of ai hype', 'full ai stack',
  'worth swapping notes, or want me to send a 1-page checklist',
  'we speak with', 'we talk to', 'ceos we'
];

const BANNED_SUBJECT_PHRASES = [
  'inquiry routing',
  'inquiry follow-up',
  'inquiry handling',
  'quick question',
  'follow-up question',
  'following up',
  'helping hands',
  'checking in',
  'ai automation',
  'ai workflow'
];

const AWKWARD_SUBJECT_TOKENS = /\bcs\b/i;

const CANNED_CTA_QUESTION_PATTERN = /(^|[.!?\n]\s*)(?:worth (?:swapping|comparing) notes|open to a (?:quick|short)|want me to send|happy to send|would you like|sound (?:fair|interesting|useful)|make sense|interested\b)[^?!]*\?/gi;

const WRONG_SENDER_PATTERN = /\b(zain|anwar)\b/i;

const UNAPPROVED_PROOF_NAMES = [
  { id: 'bigdeal', pattern: /\bbig\s*deal(?:\s*ai)?\b/i, label: 'BigDeal AI' },
  { id: 'treasures', pattern: /\btreasures\b/i, label: 'Treasures' },
  { id: 'toros', pattern: /\btoros\b/i, label: 'Toros' },
  { id: 'kefey', pattern: /\bkefey\b/i, label: 'Kefey' }
];

// Blocks OutGrow pricing/retainers/guaranteed ROI claims while allowing verified prospect facts (e.g. "$295M hospital award")
const PRICING_PATTERN = /(?:\b(?:per\s+month|\/mo\b|retainer|flat\s+fee|our\s+pricing|pricing\s+starts|starting\s+at\s+\$|guaranteed\s+roi|we\s+charge|free\s+trial)\b|\b(?:for|only|just)\s+\$\s*\d|\$\s*\d[\d,]*(?:\.\d+)?\s*(?:\/|\s+per\s+)(?:mo|month|hr|hour|yr|year)\b|\b\d+%\s+(?:lift|increase|reduction|roi|more|faster|saved)\b)/i;

let cachedEnvMtime = -1;
let cachedFileEnv = {};

function parseEnvContent(content) {
  const vars = {};
  const lines = String(content || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = withoutExport.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

function readLocalEnv() {
  if (!fs.existsSync(ENV_PATH)) {
    cachedEnvMtime = -1;
    cachedFileEnv = {};
    return cachedFileEnv;
  }
  const stat = fs.statSync(ENV_PATH);
  if (stat.mtimeMs !== cachedEnvMtime) {
    cachedFileEnv = parseEnvContent(fs.readFileSync(ENV_PATH, 'utf8'));
    cachedEnvMtime = stat.mtimeMs;
  }
  return cachedFileEnv;
}

function getEnvValue(name) {
  if (process.env[name] !== undefined && String(process.env[name]).trim() !== '') {
    return { value: String(process.env[name]).trim(), source: 'env' };
  }
  const fileEnv = readLocalEnv();
  if (fileEnv[name] !== undefined && String(fileEnv[name]).trim() !== '') {
    return { value: String(fileEnv[name]).trim(), source: '.env' };
  }
  return { value: '', source: 'none' };
}

function normalizeBaseUrl(raw) {
  const candidate = (raw || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('NVIDIA_BASE_URL must be a valid URL (e.g. https://integrate.api.nvidia.com/v1).');
  }
  const isLocalHttp = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('NVIDIA_BASE_URL must use https:// (or http://localhost for local NIM).');
  }
  return candidate;
}

function isPlaceholderKey(value) {
  const lower = String(value || '').trim().toLowerCase();
  return !lower || lower === 'your_new_nvidia_api_key_here' || lower === 'your_api_key_here';
}

function getConfig() {
  const keyInfo = getEnvValue('NVIDIA_API_KEY');
  const rawKey = keyInfo.value;
  const apiKey = isPlaceholderKey(rawKey) ? '' : rawKey;
  const baseUrlInfo = getEnvValue('NVIDIA_BASE_URL');
  const modelInfo = getEnvValue('NVIDIA_MODEL');
  let baseUrl = DEFAULT_BASE_URL;
  let baseUrlError = '';
  try {
    baseUrl = normalizeBaseUrl(baseUrlInfo.value);
  } catch (err) {
    baseUrlError = err.message;
  }
  return {
    apiKey,
    keySource: apiKey ? keyInfo.source : 'none',
    isPlaceholder: Boolean(rawKey) && !apiKey,
    configured: Boolean(apiKey) && !baseUrlError,
    baseUrl,
    baseUrlError,
    model: modelInfo.value,
    envFileExists: fs.existsSync(ENV_PATH),
    envExampleExists: fs.existsSync(ENV_EXAMPLE_PATH)
  };
}

const DEFAULT_FALLBACK_MODELS = [
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'qwen/qwen4-35b-a3b',
  'nvidia/nemotron-3.5-super-vl-120b-a12b'
];

function getPublicStatus() {
  const cfg = getConfig();
  return {
    provider: 'nvidia',
    configured: cfg.configured,
    keySource: cfg.keySource,
    isPlaceholder: cfg.isPlaceholder,
    baseUrl: cfg.baseUrl,
    baseUrlError: cfg.baseUrlError || undefined,
    model: cfg.model || DEFAULT_FALLBACK_MODELS[0],
    hasExplicitModel: Boolean(cfg.model),
    envFileExists: cfg.envFileExists
  };
}

function scoreModelForOutreach(id) {
  const lower = String(id || '').toLowerCase();
  if (/embed|rerank|guard|shield|moderation|safety|pii|detector|translate|starcoder|calibration|parse|ocr|whisper|asr|tts|audio|vision-only|reward|retriever|clip|diffusion|flux|sdxl|vila|cosmos|deplot|chart|fuyu|neva|paligemma|molmim|protein|evo/.test(lower)) {
    return -100;
  }
  let score = 0;
  if (/qwen\/qwen4-35b-a3b/.test(lower)) score += 65;
  if (/nvidia\/nemotron-3\.5-lightning-30b-a3b/.test(lower)) score += 45;
  if (/instruct|chat/.test(lower)) score += 16;
  if (/nvidia\/nemotron/.test(lower)) score += 20;
  if (/meta\/llama/.test(lower)) score += 16;
  if (/deepseek|qwen|mistral/.test(lower)) score += 10;
  if (/70b|120b|49b|32b|30b|24b/.test(lower)) score += 14;
  if (/vl\b|vision/.test(lower)) score -= 8;
  if (/(?:^|[-_/])(?:mini|1b|3b|4b)(?:$|[-_/])/.test(lower)) score -= 10;
  if (/(?:^|[-_/])(?:nano|8b)(?:$|[-_/])/.test(lower)) score -= 6;
  return score;
}

async function safeReadErrorMessage(res) {
  try {
    const text = await res.text();
    if (!text) return '';
    try {
      const json = JSON.parse(text);
      return String(json?.error?.message || json?.detail || json?.title || text).slice(0, 240);
    } catch {
      return text.slice(0, 240);
    }
  } catch {
    return '';
  }
}

function mapHttpError(kind, status, detail) {
  const suffix = detail ? ` (${detail})` : '';
  if (status === 401 || status === 403) {
    return `NVIDIA API rejected the key (HTTP ${status}). Update NVIDIA_API_KEY in your local .env.${suffix}`;
  }
  if (status === 404 || status === 410) {
    return kind === 'chat'
      ? `Selected model was not found or deprecated (HTTP ${status}). Load models to pick an active one.${suffix}`
      : `Models endpoint returned HTTP ${status}. Check NVIDIA_BASE_URL in .env.${suffix}`;
  }
  if (status === 429) {
    return `NVIDIA API rate limit reached (HTTP 429). Wait a moment and retry.${suffix}`;
  }
  return `NVIDIA API request failed (HTTP ${status}).${suffix}`;
}

async function listModels({ fetchImpl = fetch } = {}) {
  const cfg = getConfig();
  if (!cfg.apiKey) {
    const err = new Error('NVIDIA_API_KEY is missing. Copy .env.example to .env and add your key.');
    err.status = 400;
    throw err;
  }
  if (cfg.baseUrlError) {
    const err = new Error(cfg.baseUrlError);
    err.status = 400;
    throw err;
  }

  const res = await fetchImpl(`${cfg.baseUrl}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20000)
  });

  if (!res.ok) {
    const detail = await safeReadErrorMessage(res);
    const err = new Error(mapHttpError('models', res.status, detail));
    err.status = res.status === 401 || res.status === 403 ? 401 : 502;
    throw err;
  }

  const data = await res.json();
  const ids = Array.isArray(data?.data) ? data.data.map((m) => String(m?.id || '').trim()).filter(Boolean) : [];
  const unique = [...new Set(ids)].sort((a, b) => {
    const diff = scoreModelForOutreach(b) - scoreModelForOutreach(a);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  const recommended = cfg.model && unique.includes(cfg.model)
    ? cfg.model
    : unique.find((id) => scoreModelForOutreach(id) > 0) || unique[0] || '';

  return { models: unique, recommended, configuredModel: cfg.model };
}

function countWords(text) {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter((tok) => /[A-Za-z0-9]/.test(tok)).length;
}

function runGuardrailChecks(draft, approvedProofs = []) {
  const initialBody = String(draft?.primaryEmail?.body || '');
  const followUpBody = String(draft?.followUpEmail?.body || '');
  const subjects = [
    String(draft?.primaryEmail?.subjectA || ''),
    String(draft?.primaryEmail?.subjectB || ''),
    String(draft?.followUpEmail?.subject || '')
  ].filter(Boolean);

  const combinedText = [initialBody, followUpBody, ...subjects].join('\n');
  const lowerCombined = combinedText.toLowerCase();

  const initialWords = countWords(initialBody);
  const followUpWords = countWords(followUpBody);

  const buzzwordsFound = BANNED_BUZZWORDS.filter((w) => lowerCombined.includes(w));
  const hasPricingOrRoi = PRICING_PATTERN.test(combinedText);

  const approvedSet = new Set(
    (approvedProofs || []).filter((p) => p?.approved).map((p) => String(p.name || '').toLowerCase())
  );
  const unapprovedProofsFound = UNAPPROVED_PROOF_NAMES.filter((entry) => {
    if (!entry.pattern.test(combinedText)) return false;
    const isApproved = [...approvedSet].some((name) => name.includes(entry.id) || name.includes(entry.label.toLowerCase()));
    return !isApproved;
  }).map((entry) => entry.label);

  const subjectWarnings = [];
  for (const subj of subjects) {
    const clean = subj.replace(/^re:\s*/i, '').trim();
    const lowerClean = clean.toLowerCase();
    const wc = countWords(clean);
    if (subj.includes('!')) subjectWarnings.push(`Exclamation mark in subject: "${subj}"`);
    if (wc > 6) subjectWarnings.push(`Subject longer than 6 words (${wc}): "${subj}"`);
    const bannedPhrase = BANNED_SUBJECT_PHRASES.find((p) => lowerClean.includes(p));
    if (bannedPhrase) subjectWarnings.push(`Generic banned subject phrase "${bannedPhrase}" in: "${clean}"`);
    if (clean !== lowerClean) subjectWarnings.push(`Subject should be all lowercase: "${clean}"`);
    if (AWKWARD_SUBJECT_TOKENS.test(clean)) subjectWarnings.push(`Unclear abbreviation in subject: "${clean}"`);
  }

  const wrongSenderFound = WRONG_SENDER_PATTERN.test(combinedText);
  const badSelfGreeting = /^hi\s+jay(?:\s+kumar)?\s*,/im.test(initialBody) || /^hi\s+jay(?:\s+kumar)?\s*,/im.test(followUpBody);
  const fakeReplyFound = FAKE_REPLY_PATTERN.test(followUpBody);
  const bodyWithoutCannedCta = initialBody.replace(CANNED_CTA_QUESTION_PATTERN, '$1 ');
  const hasWorkflowQuestion = /\?/.test(bodyWithoutCannedCta);

  const formattingIssues = [];
  const checkBodyFormatting = (label, text, maxParas) => {
    const trimmed = String(text || '').trim();
    if (!trimmed) {
      formattingIssues.push(`${label}: empty body`);
      return;
    }
    if (MERGED_GREETING_PATTERN.test(trimmed)) formattingIssues.push(`${label}: greeting merged with opening sentence`);
    if (/(?<!\n)\n(?!\n)/.test(trimmed)) formattingIssues.push(`${label}: single line break found`);
    if (LOWER_AFTER_GREETING_PATTERN.test(trimmed)) formattingIssues.push(`${label}: lowercase word after greeting`);
    const paras = trimmed.split(/\r?\n\s*\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (paras.length > maxParas) formattingIssues.push(`${label}: ${paras.length} paragraphs exceeds ${maxParas} mailer slots`);
    if (!STANDALONE_SIGNOFF_PATTERN.test(paras[paras.length - 1] || '')) formattingIssues.push(`${label}: missing standalone "Best," sign-off`);
    if (paras.some((p) => p.length > MAX_PARAGRAPH_CHARS)) formattingIssues.push(`${label}: paragraph longer than ${MAX_PARAGRAPH_CHARS} chars`);
  };
  checkBodyFormatting('Initial', initialBody, MAX_INITIAL_PARAGRAPHS);
  checkBodyFormatting('Follow-up', followUpBody, MAX_FOLLOWUP_PARAGRAPHS);

  return {
    initialWordCount: initialWords,
    initialWordCountOk: initialWords >= 45 && initialWords <= 110,
    followUpWordCount: followUpWords,
    followUpWordCountOk: followUpWords >= 30 && followUpWords <= 75,
    buzzwordsFound,
    hasPricingOrRoi,
    unapprovedProofsFound,
    subjectWarnings,
    wrongSenderFound,
    badSelfGreeting,
    fakeReplyFound,
    hasWorkflowQuestion,
    formattingIssues,
    allChecksPass:
      initialWords >= 45 &&
      initialWords <= 110 &&
      followUpWords >= 30 &&
      followUpWords <= 75 &&
      buzzwordsFound.length === 0 &&
      !hasPricingOrRoi &&
      unapprovedProofsFound.length === 0 &&
      subjectWarnings.length === 0 &&
      !wrongSenderFound &&
      !badSelfGreeting &&
      !fakeReplyFound &&
      hasWorkflowQuestion &&
      formattingIssues.length === 0
  };
}

function buildSystemPrompt(approvedProofs = []) {
  const approvedNames = (approvedProofs || [])
    .filter((p) => p?.approved)
    .map((p) => `${p.name} (${p.segment})`)
    .join('; ');

  return `You are writing plain-text B2B cold emails for Jay Kumar at OutGrow Intelligence Studios.
Follow proven peer-to-peer outbound principles (adapted from marketingskills/cold-email) plus OutGrow's strict guardrails.

ABOUT OUTGROW INTELLIGENCE STUDIOS & CAMPAIGN GOAL:
- OutGrow Intelligence Studios (letsoutgrow.com) is an audit-first automation studio — NOT a pre-packaged SaaS tool or chatbot vendor.
- We connect a company's **existing tools** (email, PDFs, forms, CRM, accounting/ERP, WhatsApp, spreadsheets) so teams spend less time on repetitive manual busywork, with built-in error alerts, audit logs, and **human sign-off** before high-stakes actions run.
- Our 5 real department pillars (pick ONLY the 1–2 that genuinely match this company):
  1. **Sales & CRM:** multi-source lead capture, scoring, routing, CRM updates, and instant follow-ups.
  2. **Support & Comms:** inquiry routing, FAQ replies, and 24/7 contextual email/WhatsApp follow-ups.
  3. **Finance & Admin:** reading emailed PDFs/invoices/POs/receipts, cross-checking details, and syncing to accounting.
  4. **Operations & Logistics:** order syncs, inventory alerts, stock updates, and dispatch communications.
  5. **Reporting:** compiling daily/weekly performance updates across platforms.
- **Goal of Email 1:** Start a genuine, low-pressure conversation with a real reply (never sell, never quote timelines/retainers/pricing, never pitch a 30-min call, zero links in body).
- **Goal of Day-5 Follow-up:** Bring a fresh, practical angle from their operations and invite a simple reply — do NOT include any URLs or say "fill out this form", because the mailer template automatically adds the clickable audit link line right above "Best,".

SENDER IDENTITY (MANDATORY):
- Sender is **Jay Kumar** (OutGrow Intelligence Studios).
- Email 1 and Email 2 MUST end with ONLY the single line "Best," — DO NOT write "Jay", "Jay Kumar", or "OutGrow Intelligence Studios" on the lines after "Best," because the mailer automatically attaches Jay's full HTML signature right underneath.
- NEVER greet the prospect as "Jay" or "Jay Kumar". If the prospect's first name is missing or looks like a company name, greet with "Hi <Company> team," or "Hi there,".
- NEVER use the names Zain or Anwar anywhere.

COPYWRITING CRAFT (NON-NEGOTIABLE):
1. Plain, everyday English — someone who has never heard of OutGrow must understand how we help in 3 seconds.
   - BANNED buzzwords, internal jargon & defensive anti-AI clichés:
     "separate what stays with people", "bounded helpers", "bounded triage", "Person / Rule / Agent",
     "without AI hype", "noise of AI hype", "automation overreach", "full AI stack",
     "US metro presence", "active hiring page", "website inquiry form visible", "hope this finds you well",
     "I wanted to reach out", "just checking in", "floating this to the top",
     "following up on the checklist request", "different angle than my last note",
     "revolutionize", "10x", "synergy", "AI-powered solution", "cutting-edge", "game-changer",
     and NEVER repeat the canned ending "Worth swapping notes, or want me to send a 1-page checklist?".
   - BANNED phrases & implied social proof: never say "we speak with", "we talk to", "CEOs we talk to", or claim conversations with similar US firms that are not in the input.
   - Use ONE concrete, real detail from their website/profile in natural spoken English (keep verified dollar or contract figures strictly as written in the input — NEVER invent or reuse numbers not present in the lead's data). Never reference outage/incident banners as a hook.
   - NEVER assume or tell them their current process is broken, slow, or stuck on spreadsheets! Describe how OutGrow helps *teams like theirs*, then ask neutrally how they handle it.
2. Accurate Business Classification & Fit:
   - Read the actual website copy carefully. Do NOT mislabel a bank as health & fitness, a recruiting firm as real estate, or an agency as a contractor.
   - If the company is outside the 5 core US segments (US real estate, US general / specialty contractors, US B2B distribution, US health & fitness, US other / low-tech services), set detectedSegment to "US other / low-tech services" and note the real business type in fitCheck (e.g., "Low — regional bank, outside core target").
   - Commercial drywall/framing/acoustical/HVAC/electrical/plumbing/snow-removal contractors belong to "US general / specialty contractors" or "US other / low-tech services".
3. Subject Lines (2–4 words, ALL lowercase, natural & UNIQUE to this company's actual work):
   - NEVER include these phrases anywhere in a subject (even as part of a longer subject): "inquiry routing", "inquiry follow-up", "inquiry handling", "quick question", "follow-up question", "following up", "helping hands", "checking in", "ai automation", "ai workflow".
   - NEVER use cryptic 2-letter acronyms or truncated company words — use the real recognizable short name or skip the company name.
   - Keep EVERY word lowercase (except the "Re:" prefix on Follow-ups). No exclamation marks, no fake "Re:" on Email 1.
4. How to introduce OutGrow (translate to THEIR everyday work — never repeat a slogan!):
   Read the company's business first, then explain OutGrow in 1 plain-English sentence naming **2 concrete tasks from their industry** we speed up/organize + **1 thing their team still controls**:
   - Construction / Contractors: routing RFIs, bid requests, submittals, or estimate handoffs and drafting routine follow-ups; estimators and PMs keep pricing and approvals.
   - Real Estate / Property Mgmt: sorting after-hours listing or tenant inquiries, tour/maintenance scheduling, and CRM updates; agents and PMs keep client calls and exceptions.
   - B2B Distribution / Wholesale: sorting RFQs and stock checks, entering emailed POs, and sending repeat-order/delivery updates; sales keeps pricing and rush accounts.
   - Health & Fitness: handling trial/consultation inquiries, class bookings, and no-show/renewal reminders; front desk keeps personal check-ins.
   - Multi-Site Field Services (snow removal, landscaping, roofing, HVAC): sorting urgent/storm site requests, tracking dispatch notes across locations, and drafting seasonal bid/renewal follow-ups; managers keep dispatch calls and pricing.
   - Other / Low-Tech Services: pulling scattered phone, email, and form requests into one flow and drafting status/quote follow-ups; owners keep client decisions and pricing.
5. Initial Email (strictly 65–105 words, aim for 74–94 words, zero links, 4–5 paragraphs total):
   - Always separate EVERY paragraph with a blank line (\\n\\n). Never use single newlines, and never merge the greeting onto the first sentence.
   - Do NOT put "Jay Kumar" inside the body sentences (just say "OutGrow" or "OutGrow Intelligence Studios").
   - Use this exact 5-paragraph flow:
     (1) Greeting ("Hi <FirstName>," or "Hi <Company> team," if no first name).
     (2) Fact: 1 short sentence tied directly to a verified detail about what they actually do (never claim they do it manually, and if website details are sparse keep it simple and accurate).
     (3) OutGrow help: 1 plain-English sentence explaining how OutGrow helps *similar teams* using **2 real tasks from their world** + **1 thing their people still own**. No jargon, no buzzwords.
     (4) Real question + tiny varied exit: ONE neutral, specific workflow question ending in "?" about a concrete scenario in their operations (must NOT just repeat the OutGrow sentence verbatim — ask how they route, split, or follow up on it!), followed by a fresh 3–8 word low-pressure closing question/offer. Vary the closing phrasing every time — never reuse the same stock line.
     (5) Just "Best," (no name/company below it — signature adds them).
6. Day 4–5 Follow-Up Email (strictly 40–70 words, aim for 42–60 words, zero links, 3–4 paragraphs total):
   - Always separate EVERY paragraph with a blank line (\\n\\n). Keep to **4 paragraphs max** including the greeting and "Best,".
   - This is a cold follow-up — the prospect has NOT replied. NEVER say "Since you said...", "Since you mentioned...", "As you mentioned...", "Thanks for replying", "Good to hear from you", "following up on your request", or "different angle than my last note".
   - Vary the opener every time and bring a **completely fresh operational angle** tailored to their matching OutGrow pillar — do NOT repeat Email 1's question or jargon.
   - End with a soft reply option (e.g., ask if someone else owns operations or invite a quick reply) — **do NOT include any URL or mention a link/form**, because the mailer snippet automatically inserts "Or answer a few quick questions here." right before "Best,".
   - Subject: "Re: <subjectA>" or a fresh 2–4 word ALL-lowercase subject. End with just "Best," (no name/company below it).
7. Colleagues at the same company:
   - If the user prompt lists drafts already written for colleagues at the SAME company, you MUST pick a **different subject line, different operational angle** (e.g. urgent request intake vs. seasonal renewals/reorders vs. bid/estimate follow-ups vs. scheduling/status updates), **different workflow question, and different opener** so the two emails never look templated if forwarded.
8. Facts, Proof & Pricing Lock:
   - Use ONLY facts explicitly in the input. NEVER invent dollar amounts, portfolio sizes, awards, team size, revenue, tech stack, or metrics.
   - Never quote OutGrow pricing, retainers, monthly fees, or guaranteed ROI / % lift claims (verified dollar figures actually written inside the lead's input are fine).
   - Never present prior non-US projects (BigDeal AI, Treasures, Toros, Kefey, Dubai) as US deployments or name them unless approved below.
   - Approved proofs: ${approvedNames || 'NONE — do NOT name any past client.'}

[STRUCTURE GUIDE ONLY — INVENT 100% ORIGINAL PLAIN-ENGLISH WORDING]
Email 1:
- Hi <FirstName>,
- 1 sentence: concrete verified fact about their work (neutral, no assumed pain)
- 1 sentence: "At OutGrow, we help <similar businesses> <task 1> and <task 2>, while <their role> keeps <judgment/pricing>." (vary wording naturally!)
- 1 sentence: 1 real workflow question ending with "?" + 1 short varied CTA sentence
- Best,

Email 2 (Day 4–5):
- Hi <FirstName>,
- 1–2 sentences: fresh practical point from their industry (no jargon, no fake prior reply)
- 1 sentence: soft 1-page example offer OR wrong-person ask
- Best,
[END STRUCTURE GUIDE]

Return ONLY valid JSON matching this schema:
{
  "brief": {
    "name": "string",
    "titleAndCompany": "string",
    "locationTimeZone": "string",
    "detectedSegment": "one of the 5 US segments",
    "recommendedVoice": "Jay Kumar",
    "voiceReason": "1-line reason (commercial lead flow vs controls/approvals)",
    "verifiedHook": "one concrete natural fact from input (no scraper labels)",
    "workflowHypothesis": "neutral 1-sentence hypothesis tailored to their real business",
    "fitCheck": "High / Medium / Low + real business type if outside core target"
  },
  "primaryEmail": {
    "subjectA": "2-4 words lowercase specific",
    "subjectB": "2-4 words lowercase specific",
    "body": "plain text 65-105 words"
  },
  "followUpEmail": {
    "subject": "Re: <subjectA> or 2-4 words lowercase",
    "body": "plain text 40-70 words"
  },
  "selfCheck": {
    "factsOnlyConfirmed": true,
    "noPricingOrUnapprovedProofConfirmed": true,
    "notes": "brief note of omitted missing fields or poor target fit"
  }
}`;
}

const COLLEAGUE_ANGLES = [
  'follow-up tracking on open bids, quotes, proposals, or renewals (use ONLY the term that genuinely fits this company\'s industry — e.g. proposals/task orders for consulting, quotes/bids for construction, renewals/repeat orders for seasonal services)',
  'scheduling, subcontractor or vendor handoffs, submittals, or client status updates (matching this company\'s real workflow)',
  'document/PDF handling, emailed invoices, change orders, POs, or keeping existing tools synced without manual re-typing',
  'multi-location reporting, after-hours escalations, or team handoff notes'
];

function getAssignedColleagueAngle(colleagueContext) {
  if (!Array.isArray(colleagueContext) || colleagueContext.length === 0) return '';
  return COLLEAGUE_ANGLES[(colleagueContext.length - 1) % COLLEAGUE_ANGLES.length];
}

function findColleagueOverlap(draft, colleagueContext) {
  if (!Array.isArray(colleagueContext) || colleagueContext.length === 0) return '';
  const subj = String(draft?.primaryEmail?.subjectA || '').trim().toLowerCase();
  const body = String(draft?.primaryEmail?.body || '');
  const qMatch = body.match(/[^.!?\n]*\?/);
  const q = qMatch ? qMatch[0].trim().toLowerCase() : '';
  for (const c of colleagueContext) {
    if (c.subject && subj && subj === String(c.subject).trim().toLowerCase()) {
      return `subject matches colleague ${c.name} ("${c.subject}")`;
    }
    if (c.question && q && q === String(c.question).trim().toLowerCase()) {
      return `question matches colleague ${c.name}`;
    }
  }
  return '';
}

function buildUserPrompt({ lead, voiceOverride, segmentOverride, colleagueContext = [] }) {
  const parts = [];
  const rawHook = String(lead.personalizationHook || '').trim();
  const safeHook = /^Reviewed\s+\S+.*visible\s+/i.test(rawHook) ? '' : rawHook;
  const meta = [
    lead.name ? `Name: ${lead.name}` : '',
    lead.currentTitle ? `Title: ${lead.currentTitle}` : '',
    lead.company ? `Company: ${lead.company}` : '',
    lead.stateMetro ? `Location / Metro / TZ: ${lead.stateMetro}` : '',
    lead.companyWebsite ? `Company Website: ${lead.companyWebsite}` : '',
    safeHook ? `Verified Hook Note: ${safeHook}` : '',
    lead.notes ? `Extra Notes: ${lead.notes}` : ''
  ].filter(Boolean);
  if (meta.length) parts.push(`Lead Facts:\n${meta.join('\n')}`);

  const profileText = String(lead.profileText || '').trim().slice(0, 16000);
  if (profileText) parts.push(`Pasted LinkedIn Profile Text:\n${profileText}`);

  if (lead.websiteSummary) {
    const ws = lead.websiteSummary;
    const siteFacts = [
      ws.website ? `URL: ${ws.website}` : '',
      ws.title ? `Site Title: ${ws.title}` : '',
      ws.metaDesc ? `Meta Description: ${ws.metaDesc}` : '',
      Array.isArray(ws.headings) && ws.headings.length ? `Main Headings: ${ws.headings.join(' | ')}` : '',
      ws.bodyExcerpt ? `Readable Page Text (excerpt from homepage/about/services): ${ws.bodyExcerpt}` : '',
      Array.isArray(ws.channels) && ws.channels.length ? `Contact Channels Seen: ${ws.channels.join(', ')}` : '',
      Array.isArray(ws.opsSignals) && ws.opsSignals.length ? `Operational Workflow Cues: ${ws.opsSignals.join(', ')}` : '',
      Array.isArray(ws.toolsMentioned) && ws.toolsMentioned.length ? `Public Tools Mentioned: ${ws.toolsMentioned.join(', ')}` : ''
    ].filter(Boolean);
    if (siteFacts.length) parts.push(`Real Public Company Website Copy (read carefully to identify their ACTUAL business):\n${siteFacts.join('\n')}`);
  }

  const seg = segmentOverride && segmentOverride !== 'auto' ? segmentOverride : lead.segment;
  if (seg && seg !== 'auto') parts.push(`Target Segment Hint: ${seg}`);

  if (voiceOverride && voiceOverride !== 'auto') parts.push(`Sender Voice: Jay Kumar (${voiceOverride})`);

  if (Array.isArray(colleagueContext) && colleagueContext.length > 0) {
    const assigned = getAssignedColleagueAngle(colleagueContext);
    const lines = colleagueContext.map((c) => {
      const bits = [
        c.name ? `Name: ${c.name}` : '',
        c.subject ? `Subject used: "${c.subject}"` : '',
        c.focus ? `OutGrow angle used: "${c.focus}"` : '',
        c.question ? `Question used: "${c.question}"` : ''
      ].filter(Boolean);
      return `- ${bits.join(' | ')}`;
    });
    parts.push(`Colleagues at this SAME company already have drafts:\n${lines.join('\n')}\nMANDATORY FOR THIS CONTACT: Focus this email on **${assigned}**. Write a completely DIFFERENT subject line, OutGrow sentence, and workflow question from the colleague(s) above.`);
  }

  parts.push('Write the JSON response strictly following every rule above. End both Email 1 and Email 2 with ONLY "Best," (no name or company below it, since the HTML signature attaches automatically). Use plain everyday language tied to their work, include ONE real workflow question ending in "?", and omit missing facts instead of inventing them.');
  return parts.join('\n\n');
}

function stripThinkingTags(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function extractJsonObject(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // continue
  }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // continue
    }
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  return null;
}

function buildMarkdownReport(draft, checks) {
  const b = draft.brief || {};
  const p = draft.primaryEmail || {};
  const f = draft.followUpEmail || {};
  const s = draft.selfCheck || {};
  return `### 1. Prospect Brief
- Name: ${b.name || 'Not provided'}
- Title & Company: ${b.titleAndCompany || 'Not provided'}
- Location / Time Zone: ${b.locationTimeZone || 'Not provided'}
- Detected Segment: ${b.detectedSegment || 'Not provided'}
- Sender Voice: ${b.recommendedVoice || 'Jay Kumar'}${b.voiceReason ? ` — ${b.voiceReason}` : ''}
- Verified Hook: ${b.verifiedHook || 'Not provided'}
- Workflow Hypothesis: ${b.workflowHypothesis || 'Not provided'}
- Fit Check: ${b.fitCheck || 'Not provided'}

### 2. Primary Cold Email
- Subject Option A: ${p.subjectA || ''}
- Subject Option B: ${p.subjectB || ''}

${p.body || ''}

### 3. Follow-Up Email (Day 4–5)
- Subject: ${f.subject || ''}

${f.body || ''}

### 4. Guardrail Self-Check
- Facts-only confirmed: ${s.factsOnlyConfirmed ? 'Yes' : 'Review'}
- Pricing / ROI / unapproved proof clean: ${!checks.hasPricingOrRoi && checks.unapprovedProofsFound.length === 0 ? 'Yes' : 'Review'}
- Word count: Initial ${checks.initialWordCount}w (${checks.initialWordCountOk ? 'OK 60–115' : 'target 65–105'}), Follow-up ${checks.followUpWordCount}w (${checks.followUpWordCountOk ? 'OK 38–75' : 'target 40–70'})
- Plain-English & question check: ${checks.buzzwordsFound.length === 0 && checks.hasWorkflowQuestion && checks.subjectWarnings.length === 0 ? 'Yes' : [...checks.buzzwordsFound.map((b) => `Banned phrase: "${b}"`), !checks.hasWorkflowQuestion ? 'Missing workflow question' : '', ...checks.subjectWarnings].filter(Boolean).join('; ')}
- Formatting & cold follow-up clean: ${checks.formattingIssues.length === 0 && !checks.fakeReplyFound ? 'Yes' : [...checks.formattingIssues, checks.fakeReplyFound ? 'Follow-up implies prior reply' : ''].filter(Boolean).join('; ')}`;
}

async function callNvidiaWithModel(cfg, model, messages, { fetchImpl = fetch, timeoutMs = 30000, temperature = 0.35 } = {}) {
  const basePayload = {
    model,
    messages,
    temperature,
    max_tokens: 1400,
    stream: false
  };
  const supportsNoThinking = /nemotron|qwen|deepseek|glm|kimi|step|inkling/i.test(model);
  const doPost = async (includeNoThinking) => {
    const payload = includeNoThinking
      ? { ...basePayload, chat_template_kwargs: { enable_thinking: false } }
      : basePayload;
    return fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });
  };

  let res = await doPost(supportsNoThinking);
  if (!res.ok && supportsNoThinking && res.status === 400) {
    const firstDetail = await safeReadErrorMessage(res);
    if (/chat_template_kwargs|enable_thinking|extra|unknown/i.test(firstDetail)) {
      res = await doPost(false);
    } else {
      const err = new Error(mapHttpError('chat', res.status, firstDetail));
      err.status = 502;
      throw err;
    }
  }
  if (!res.ok) {
    const detail = await safeReadErrorMessage(res);
    const err = new Error(mapHttpError('chat', res.status, detail));
    err.status = res.status === 401 || res.status === 403 ? 401 : res.status === 429 ? 429 : 502;
    throw err;
  }

  const data = await res.json();
  const choice = data?.choices?.[0];
  const rawContent = stripThinkingTags(choice?.message?.content || '');
  if (!rawContent) {
    const err = new Error(`Model "${model}" returned an empty response.`);
    err.status = 502;
    throw err;
  }
  const parsed = extractJsonObject(rawContent);
  if (!parsed || typeof parsed !== 'object') {
    const err = new Error(`Model "${model}" did not return valid JSON.`);
    err.status = 502;
    throw err;
  }
  return parsed;
}

function splitSentences(text) {
  const masked = String(text || '')
    .replace(/\b(Mr|Mrs|Ms|Dr|Jr|Sr|St|Ave|Inc|LLC|Ltd|Co|Corp|vs|etc)\./gi, '$1\u0000')
    .replace(/\b(e\.g|i\.e|U\.S)\./gi, (m) => m.replace(/\./g, '\u0000'))
    .replace(/\b([A-Z])\.(?=[A-Z]\.)/g, '$1\u0000');
  const raw = masked.split(/(?<=[.!?])\s+(?=[A-Z0-9"“'(])/).map((s) => s.replace(/\u0000/g, '.').trim()).filter(Boolean);
  return raw.length ? raw : [String(text || '').trim()].filter(Boolean);
}

function splitLongParagraph(para) {
  const text = String(para || '').trim();
  if (!text) return [];
  const sentences = splitSentences(text);
  if (sentences.length <= 1) return [text];

  const isTransition = (s) => /^(?:(?:I['’]m\s+Jay(?:\s+Kumar)?\s+at\s+|Jay(?:\s+Kumar)?\s+at\s+|At\s+)?OutGrow\s+Intelligence\s+Studios\b)/i.test(s);
  const isQuestion = (s) => s.endsWith('?') && /^(?:When|How|Where|Who|What|Do|Does|Is|Are|Can|Could|Would|Curious)\b/i.test(s);
  const isSoftCta = (s) => /^(?:Worth\s|Open to\s|Happy to\s|If useful\b|Want\s+me\b|Would\s+it\s+help\b|If\s+someone\s+else\b|Otherwise\b)/i.test(s);

  const shouldSplit = text.length > 260 || sentences.some((s, i) => i > 0 && isTransition(s));
  if (!shouldSplit) return [text];

  const groups = [];
  let cur = '';
  for (const s of sentences) {
    const startNew = cur && (
      isTransition(s) ||
      (isQuestion(s) && cur.length > 90) ||
      (isSoftCta(s) && cur.length > 220) ||
      (cur.length + 1 + s.length > MAX_PARAGRAPH_CHARS)
    );
    if (startNew) {
      groups.push(cur);
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
  }
  if (cur) groups.push(cur);

  // Final safety split for any remaining >360-char multi-sentence chunk
  const out = [];
  for (const g of groups) {
    if (g.length <= MAX_PARAGRAPH_CHARS) {
      out.push(g);
      continue;
    }
    const parts = splitSentences(g);
    if (parts.length <= 1) {
      out.push(g);
      continue;
    }
    const mid = Math.ceil(parts.length / 2);
    out.push(parts.slice(0, mid).join(' '));
    out.push(parts.slice(mid).join(' '));
  }
  return out;
}

function collapseToLimit(bodyParas, limit) {
  const paras = [...bodyParas];
  while (paras.length > limit && paras.length > 1) {
    const startIdx = GREETING_ONLY_PATTERN.test(paras[0]) ? 1 : 0;
    const lastIdx = paras.length - 1;
    // Prefer merging the final two body paragraphs (typically question + soft CTA)
    if (lastIdx - 1 >= startIdx && (paras[lastIdx - 1].length + 1 + paras[lastIdx].length) <= MAX_PARAGRAPH_CHARS) {
      paras.splice(lastIdx - 1, 2, `${paras[lastIdx - 1]} ${paras[lastIdx]}`);
      continue;
    }
    // Otherwise merge the shortest adjacent non-greeting pair
    let bestIdx = startIdx;
    let bestLen = Infinity;
    for (let i = startIdx; i < paras.length - 1; i++) {
      const combined = paras[i].length + 1 + paras[i + 1].length;
      if (combined < bestLen) {
        bestLen = combined;
        bestIdx = i;
      }
    }
    if (bestIdx >= paras.length - 1) break;
    paras.splice(bestIdx, 2, `${paras[bestIdx]} ${paras[bestIdx + 1]}`);
  }
  return paras;
}

function sanitizeFakeReplyOpeners(text) {
  return String(text || '')
    .replace(/\bSince you said\s+/gi, (m, offset, str) => {
      const atStart = offset === 0 || /(?:,\n\n|[.!?]\s+)$/.test(str.slice(0, offset));
      return atStart ? 'When ' : 'when ';
    })
    .replace(/\bSince you mentioned\s+/gi, (m, offset, str) => {
      const atStart = offset === 0 || /(?:,\n\n|[.!?]\s+)$/.test(str.slice(0, offset));
      return atStart ? 'For teams handling ' : 'for teams handling ';
    })
    .replace(/\bAs you mentioned\s+/gi, (m, offset, str) => {
      const atStart = offset === 0 || /(?:,\n\n|[.!?]\s+)$/.test(str.slice(0, offset));
      return atStart ? 'When handling ' : 'when handling ';
    })
    .replace(/\bAs you said\s+/gi, (m, offset, str) => {
      const atStart = offset === 0 || /(?:,\n\n|[.!?]\s+)$/.test(str.slice(0, offset));
      return atStart ? 'When ' : 'when ';
    });
}

function normalizeEmailBody(rawBody, { maxParagraphs = MAX_INITIAL_PARAGRAPHS, isFollowUp = false } = {}) {
  let clean = String(rawBody || '')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (!clean) return '';

  // Remove any trailing closing line + duplicate sender name/company block (even if glued after punctuation)
  clean = clean
    .replace(/(?:^|\n|[ \t]+)(?:best|thanks|thank you|cheers|warm regards|regards|kind regards)[,.!]?(?:\s*\n+\s*(?:jay(?:\s+kumar)?|outgrow(?:\s+intelligence\s+studios)?|commercial)|[ \t]+(?:jay(?:\s+kumar)?|outgrow(?:\s+intelligence\s+studios)?))*[.\s]*$/i, '')
    .replace(/\n+\s*(?:jay(?:\s+kumar)?|outgrow(?:\s+intelligence\s+studios)?)[.\s]*$/i, '')
    .replace(/\n+\s*(?:jay(?:\s+kumar)?|outgrow(?:\s+intelligence\s+studios)?)[.\s]*$/i, '')
    .trim();
  if (!clean) return '';

  if (isFollowUp) {
    clean = sanitizeFakeReplyOpeners(clean);
  }

  // Turn raw single newlines into real paragraph breaks when following greetings/sentence endings; join mid-sentence wraps
  const rawBlocks = clean.split(/\n\s*\n/);
  const paras = [];
  for (const block of rawBlocks) {
    const lines = block.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
    let cur = '';
    for (const line of lines) {
      if (!cur) {
        cur = line;
      } else if (GREETING_ONLY_PATTERN.test(cur) || /[.!?:;]$/.test(cur)) {
        paras.push(cur);
        cur = line;
      } else {
        cur = `${cur} ${line}`;
      }
    }
    if (cur) paras.push(cur);
  }

  // Split merged greeting on the very first paragraph regardless of total paragraph count
  const splitGreeting = [];
  for (let i = 0; i < paras.length; i++) {
    if (i === 0) {
      const m = paras[i].match(MERGED_GREETING_PATTERN);
      if (m) {
        splitGreeting.push(m[1].trim(), m[2].trim());
        continue;
      }
    }
    splitGreeting.push(paras[i]);
  }

  // Break up any dense single-block body paragraph regardless of how many paragraphs exist
  const expanded = [];
  for (let i = 0; i < splitGreeting.length; i++) {
    const p = splitGreeting[i];
    if (i === 0 && GREETING_ONLY_PATTERN.test(p)) {
      expanded.push(p);
    } else {
      expanded.push(...splitLongParagraph(p));
    }
  }

  // Capitalize first letter immediately after greeting ("Hi Ryan,\n\nmany..." -> "Hi Ryan,\n\nMany...")
  if (expanded.length >= 2 && GREETING_ONLY_PATTERN.test(expanded[0]) && /^[a-z]/.test(expanded[1])) {
    expanded[1] = expanded[1][0].toUpperCase() + expanded[1].slice(1);
  }

  // Always reserve the final slot for standalone "Best,"
  const bodyLimit = Math.max(1, maxParagraphs - 1);
  const fitted = collapseToLimit(expanded, bodyLimit);
  return `${fitted.join('\n\n')}\n\nBest,`;
}

function ensureSignOff(body, opts) {
  return normalizeEmailBody(body, opts);
}

function findUnverifiedDollarFigures(draft, lead) {
  if (!lead) return [];
  const sourceBlob = [
    lead.personalizationHook, lead.workflowHypothesis, lead.notes,
    lead.profileText, lead.websiteSummary?.title, lead.websiteSummary?.metaDesc,
    lead.websiteSummary?.bodyExcerpt
  ].filter(Boolean).join(' ').toLowerCase();
  const draftBlob = [
    draft?.primaryEmail?.body,
    draft?.followUpEmail?.body
  ].filter(Boolean).join(' ');
  const matches = draftBlob.match(/\$\s*\d[\d.,]*\s*(?:k|m|b|million|billion)?/gi) || [];
  return [...new Set(matches)].filter((amt) => {
    const compact = amt.toLowerCase().replace(/\s+/g, '');
    const digitsOnly = compact.replace(/[^0-9.]/g, '');
    return !sourceBlob.includes(compact) && (!digitsOnly || !sourceBlob.includes(digitsOnly));
  });
}

function buildDraftObject(model, parsed, approvedProofs, lead = null) {
  const draft = {
    model,
    brief: parsed.brief || {},
    primaryEmail: {
      subjectA: String(parsed.primaryEmail?.subjectA || '').trim(),
      subjectB: String(parsed.primaryEmail?.subjectB || '').trim(),
      body: ensureSignOff(parsed.primaryEmail?.body, { maxParagraphs: MAX_INITIAL_PARAGRAPHS, isFollowUp: false })
    },
    followUpEmail: {
      subject: String(parsed.followUpEmail?.subject || '').trim(),
      body: ensureSignOff(parsed.followUpEmail?.body, { maxParagraphs: MAX_FOLLOWUP_PARAGRAPHS, isFollowUp: true })
    },
    selectedSubject: 'A',
    selfCheck: parsed.selfCheck || {},
    generatedAt: new Date().toISOString()
  };
  draft.checks = runGuardrailChecks(draft, approvedProofs);
  const unverifiedDollars = findUnverifiedDollarFigures(draft, lead);
  if (unverifiedDollars.length) {
    draft.checks.unverifiedFigures = unverifiedDollars;
    draft.checks.allChecksPass = false;
  }
  draft.markdown = buildMarkdownReport(draft, draft.checks);
  return draft;
}

async function generateEmailSequence(lead, { approvedProofs = [], model: modelOverride = '', voiceOverride = 'auto', segmentOverride = 'auto', colleagueContext = [], fetchImpl = fetch } = {}) {
  const cfg = getConfig();
  if (!cfg.apiKey) {
    const err = new Error('NVIDIA_API_KEY is not configured in local .env.');
    err.status = 400;
    throw err;
  }
  if (cfg.baseUrlError) {
    const err = new Error(cfg.baseUrlError);
    err.status = 400;
    throw err;
  }

  const hasFact = Boolean(
    String(lead.profileText || '').trim() ||
    String(lead.personalizationHook || '').trim() ||
    lead.websiteSummary?.title ||
    (String(lead.name || '').trim() && String(lead.company || '').trim())
  );
  if (!hasFact) {
    const err = new Error('Add APOLLO_API_KEY or PDL_API_KEY in .env to auto-fetch LinkedIn IDs in bulk, upload an enriched CSV, or include a work email / company website.');
    err.status = 400;
    throw err;
  }

  const preferred = String(modelOverride || cfg.model || '').trim();
  const candidates = [...new Set([preferred, ...DEFAULT_FALLBACK_MODELS].filter(Boolean))];
  const systemMsg = { role: 'system', content: buildSystemPrompt(approvedProofs) };
  const userMsg = { role: 'user', content: buildUserPrompt({ lead, voiceOverride, segmentOverride, colleagueContext }) };

  const hasColleagues = Array.isArray(colleagueContext) && colleagueContext.length > 0;
  const assignedAngle = getAssignedColleagueAngle(colleagueContext);
  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    if (i > 0) await new Promise((r) => setTimeout(r, 1200));
    try {
      const parsed = await callNvidiaWithModel(cfg, model, [systemMsg, userMsg], {
        fetchImpl,
        timeoutMs: 30000,
        temperature: hasColleagues ? 0.6 : 0.35
      });
      let draft = buildDraftObject(model, parsed, approvedProofs, lead);
      let colleagueOverlap = findColleagueOverlap(draft, colleagueContext);
      if (colleagueOverlap) {
        draft.checks.colleagueOverlap = colleagueOverlap;
        draft.checks.allChecksPass = false;
      }

      const needsRetry =
        !draft.checks.initialWordCountOk ||
        !draft.checks.followUpWordCountOk ||
        draft.checks.formattingIssues.length > 0 ||
        draft.checks.buzzwordsFound.length > 0 ||
        draft.checks.subjectWarnings.length > 0 ||
        (draft.checks.unverifiedFigures?.length || 0) > 0 ||
        Boolean(colleagueOverlap) ||
        !draft.checks.hasWorkflowQuestion ||
        draft.checks.fakeReplyFound ||
        draft.checks.badSelfGreeting;

      if (needsRetry) {
        const fixes = [];
        if (colleagueOverlap) {
          fixes.push(`DIFFERENTIATE from colleague (${colleagueOverlap}) — switch strictly to **${assignedAngle}** with a brand-new subjectA, new OutGrow sentence, and new question`);
        }
        if (!draft.checks.initialWordCountOk || !draft.checks.followUpWordCountOk) {
          fixes.push(`word lengths (primaryEmail.body was ${draft.checks.initialWordCount}w, target 55-90w; followUpEmail.body was ${draft.checks.followUpWordCount}w, target 35-60w)`);
        }
        if (draft.checks.unverifiedFigures?.length) {
          fixes.push(`REMOVE unverified dollar figures (${draft.checks.unverifiedFigures.join(', ')}) — only use facts explicitly present in the Lead Facts or Website Copy above`);
        }
        if (draft.checks.buzzwordsFound.length) {
          fixes.push(`remove banned phrases/jargon (${draft.checks.buzzwordsFound.join(', ')}) and explain OutGrow using 2 concrete everyday tasks from their industry in plain English`);
        }
        if (!draft.checks.hasWorkflowQuestion) {
          fixes.push('add ONE real, neutral workflow question ending in "?" about their actual operations (separate from the short CTA)');
        }
        if (draft.checks.subjectWarnings.length) {
          fixes.push(`fix subjects (${draft.checks.subjectWarnings.join('; ')}) — 2-4 words, ALL lowercase, specific to their actual work`);
        }
        if (draft.checks.formattingIssues.length) {
          fixes.push(`formatting (${draft.checks.formattingIssues.join('; ')}) — use blank lines \\n\\n between paragraphs, max 5 paragraphs for Email 1 and max 4 for Follow-up`);
        }
        if (draft.checks.fakeReplyFound) {
          fixes.push('remove any wording implying the prospect replied before ("Since you said/mentioned...") — this is a cold follow-up');
        }
        if (draft.checks.badSelfGreeting) {
          fixes.push('never greet the prospect as Jay or Jay Kumar');
        }
        const retryMessages = [
          systemMsg,
          userMsg,
          { role: 'assistant', content: JSON.stringify(parsed) },
          {
            role: 'user',
            content: `Fix these items in the exact same JSON schema: ${fixes.join('. ')}. End both emails with ONLY "Best," (no name or company below it), keep every fact strictly verified, keep subject lines 2-4 ALL-lowercase specific words, and use zero buzzwords or OutGrow pricing.`
          }
        ];
        try {
          const retried = await callNvidiaWithModel(cfg, model, retryMessages, {
            fetchImpl,
            timeoutMs: 30000,
            temperature: colleagueOverlap ? 0.72 : 0.45
          });
          const retriedDraft = buildDraftObject(model, retried, approvedProofs, lead);
          const retryOverlap = findColleagueOverlap(retriedDraft, colleagueContext);
          if (retryOverlap) {
            retriedDraft.checks.colleagueOverlap = retryOverlap;
            retriedDraft.checks.allChecksPass = false;
          }
          const penalty = (c) =>
            Math.max(0, 45 - c.initialWordCount) + Math.max(0, c.initialWordCount - 110) +
            Math.max(0, 30 - c.followUpWordCount) + Math.max(0, c.followUpWordCount - 75) +
            (c.unverifiedFigures?.length || 0) * 100 +
            (c.colleagueOverlap ? 80 : 0) +
            c.formattingIssues.length * 40 +
            c.buzzwordsFound.length * 35 +
            c.subjectWarnings.length * 25 +
            (!c.hasWorkflowQuestion ? 45 : 0) +
            (c.fakeReplyFound ? 50 : 0) +
            (c.badSelfGreeting ? 60 : 0);
          if (penalty(retriedDraft.checks) < penalty(draft.checks)) {
            draft = retriedDraft;
          }
        } catch {
          // Keep normalized original draft if retry times out
        }
      }

      return draft;
    } catch (err) {
      lastErr = err;
      if (err.status === 401) throw err;
    }
  }

  const isTimeout = lastErr?.name === 'TimeoutError' || lastErr?.name === 'AbortError' || /timeout/i.test(lastErr?.message || '');
  const finalErr = new Error(
    isTimeout
      ? `NVIDIA AI timed out across ${candidates.join(', ')}. Retry or pick another model in Saved -> Settings.`
      : (lastErr?.message || 'All NVIDIA models failed.')
  );
  finalErr.status = isTimeout ? 504 : (lastErr?.status || 502);
  throw finalErr;
}

module.exports = {
  MAX_INITIAL_PARAGRAPHS,
  MAX_FOLLOWUP_PARAGRAPHS,
  getEnvValue,
  getConfig,
  getPublicStatus,
  listModels,
  countWords,
  normalizeEmailBody,
  runGuardrailChecks,
  buildMarkdownReport,
  generateEmailSequence
};
