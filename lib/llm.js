'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');
const ENV_PATH = process.env.OUTGROW_ENV_FILE
  ? path.resolve(process.env.OUTGROW_ENV_FILE)
  : path.join(ROOT_DIR, '.env');
const ENV_EXAMPLE_PATH = path.join(ROOT_DIR, '.env.example');
const DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

const BANNED_BUZZWORDS = [
  'revolutionize', 'revolutionise', 'hyper-growth', 'hypergrowth', 'synergy',
  '10x', 'ai-powered solution', 'game-changer', 'game changer', 'cutting-edge',
  'disruptive', 'unlock your potential', 'hope this finds you well',
  'i wanted to reach out', 'just checking in', 'floating this to the top',
  'us metro presence', 'active hiring page', 'following up on the checklist request'
];

const BANNED_SUBJECTS = new Set([
  'inquiry routing',
  'inquiry follow-up',
  'inquiry handling',
  'quick question',
  'follow-up question',
  'following up',
  'helping hands',
  'checking in'
]);

const WRONG_SENDER_PATTERN = /\b(zain|anwar)\b/i;

const UNAPPROVED_PROOF_NAMES = [
  { id: 'bigdeal', pattern: /\bbig\s*deal(?:\s*ai)?\b/i, label: 'BigDeal AI' },
  { id: 'treasures', pattern: /\btreasures\b/i, label: 'Treasures' },
  { id: 'toros', pattern: /\btoros\b/i, label: 'Toros' },
  { id: 'kefey', pattern: /\bkefey\b/i, label: 'Kefey' }
];

const PRICING_PATTERN = /(\$\s*\d|\busd\s*\d|\bper\s+month\b|\bretainer\b|\bpricing\b|\bguaranteed\s+roi\b|\b\d+%\s+(?:lift|increase|reduction|roi|more|faster|saved)\b)/i;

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
    const wc = countWords(clean);
    if (subj.includes('!')) subjectWarnings.push(`Exclamation mark in subject: "${subj}"`);
    if (wc > 6) subjectWarnings.push(`Subject longer than 6 words (${wc}): "${subj}"`);
    if (BANNED_SUBJECTS.has(clean.toLowerCase())) subjectWarnings.push(`Generic banned subject: "${clean}"`);
  }

  const wrongSenderFound = WRONG_SENDER_PATTERN.test(combinedText);
  const badSelfGreeting = /^hi\s+jay(?:\s+kumar)?\s*,/im.test(initialBody) || /^hi\s+jay(?:\s+kumar)?\s*,/im.test(followUpBody);

  return {
    initialWordCount: initialWords,
    initialWordCountOk: initialWords >= 60 && initialWords <= 115,
    followUpWordCount: followUpWords,
    followUpWordCountOk: followUpWords >= 38 && followUpWords <= 75,
    buzzwordsFound,
    hasPricingOrRoi,
    unapprovedProofsFound,
    subjectWarnings,
    wrongSenderFound,
    badSelfGreeting,
    allChecksPass:
      initialWords >= 60 &&
      initialWords <= 115 &&
      followUpWords >= 38 &&
      followUpWords <= 75 &&
      buzzwordsFound.length === 0 &&
      !hasPricingOrRoi &&
      unapprovedProofsFound.length === 0 &&
      subjectWarnings.length === 0 &&
      !wrongSenderFound &&
      !badSelfGreeting
  };
}

function buildSystemPrompt(approvedProofs = []) {
  const approvedNames = (approvedProofs || [])
    .filter((p) => p?.approved)
    .map((p) => `${p.name} (${p.segment})`)
    .join('; ');

  return `You are writing plain-text B2B cold emails for Jay Kumar at OutGrow Intelligence Studios.
Follow proven peer-to-peer outbound principles (adapted from marketingskills/cold-email) plus OutGrow's strict guardrails.

SENDER IDENTITY (MANDATORY):
- Sender is **Jay Kumar** (OutGrow Intelligence Studios).
- Email 1 and Email 2 MUST end with ONLY the single line "Best," — DO NOT write "Jay", "Jay Kumar", or "OutGrow Intelligence Studios" on the lines after "Best," because the mailer automatically attaches Jay's full HTML signature right underneath.
- NEVER greet the prospect as "Jay" or "Jay Kumar". If the prospect's first name is missing or looks like a company name, greet with "Hi <Company> team," or "Hi there,".
- NEVER use the names Zain or Anwar anywhere.

COPYWRITING CRAFT (NON-NEGOTIABLE):
1. Sound like a sharp peer, never a scraper or salesperson.
   - BANNED phrases: "US metro presence", "active hiring page", "website inquiry form visible", "hope this finds you well", "I wanted to reach out", "just checking in", "floating this to the top", "following up on the checklist request", "different angle than my last note", "revolutionize", "10x", "synergy", "AI-powered solution", "cutting-edge", "game-changer".
   - If using the website text, mention ONE concrete, real detail about what they actually do (service specialty, project type, locations served, or buyer type) in natural spoken English. Never reference live outage/incident banners as a pitch hook.
2. Accurate Business Classification & Fit:
   - Read the actual website copy carefully. Do NOT mislabel a bank as health & fitness, a recruiting firm as real estate, or an agency as a contractor.
   - If the company is outside the 5 core US segments (US real estate, US general / specialty contractors, US B2B distribution, US health & fitness, US other / low-tech services), set detectedSegment to "US other / low-tech services" and note the real business type in fitCheck (e.g., "Low — regional bank, outside core target").
   - Commercial drywall/framing/acoustical/HVAC/electrical/plumbing subcontractors belong to "US general / specialty contractors".
3. Subject Lines (2–4 words, ALL lowercase, natural & UNIQUE to this company's actual work):
   - NEVER output generic subjects like "inquiry routing", "inquiry follow-up", "inquiry handling", "quick question", "follow-up question", "following up", or "helping hands".
   - NEVER use words from an unrelated industry (e.g. never write "estimating" for a recruiting firm or "retrofit" for drywall).
   - Good pattern: "<their actual service> at <short company>" or "<specific workflow> <short company>". No exclamation marks, no fake "Re:" on Email 1.
4. Initial Email (strictly 65–105 words, aim for 75–90 words, zero links):
   - Short 1–2 sentence paragraphs:
     (1) Natural observation tied directly to a real verified fact from their site/profile.
     (2) One plain-English sentence introducing OutGrow Intelligence Studios and separating what stays with people, what runs on simple rules, and what bounded helpers can draft/triage (no buzzwords).
     (3) ONE neutral, freshly written question tailored specifically to *their* actual business (never claim their process is broken, never reuse canned phrasing).
     (4) Soft interest-based CTA (e.g., "Worth swapping notes, or want me to send a 1-page checklist?"). Do not demand a 30-min call in Email 1.
   - End Email 1 with just "Best," (no name/company below it — signature adds them).
5. Day 4–5 Follow-Up Email (strictly 40–70 words, aim for 48–60 words, zero links):
   - Vary the opener every time and bring a **completely fresh angle** — do NOT repeat Email 1's question, and do NOT say "following up on your request" or "different angle than my last note".
   - Offer a concrete 1-page "what to keep manual vs. automate with simple rules" checklist tailored to their exact business, OR ask politely if someone else owns operations.
   - Subject: "Re: <subjectA>" or a fresh 2–4 word lowercase subject. End with just "Best," (no name/company below it).
6. Facts, Proof & Pricing Lock:
   - Use ONLY facts explicitly in the input. Never invent team size, revenue, tech stack, or metrics.
   - Never quote pricing, retainers, dollars, or guaranteed ROI.
   - Never present prior non-US projects (BigDeal AI, Treasures, Toros, Kefey, Dubai) as US deployments or name them unless approved below.
   - Approved proofs: ${approvedNames || 'NONE — do NOT name any past client.'}

[STRUCTURE GUIDE ONLY — INVENT 100% ORIGINAL WORDING MATCHING THIS PROSPECT'S ACTUAL INDUSTRY]
Email 1 flow:
- Greeting ("Hi <FirstName>," or "Hi <Company> team," if no first name)
- 1 sentence: genuine observation from their real services/specialty
- 1 sentence: Jay Kumar / OutGrow Intelligence Studios + plain-English Person / Rule / Agent contrast
- 1 sentence: 1 neutral workflow question specific to THEIR exact services (not HVAC/estimating unless they do HVAC/estimating!)
- 1 sentence: soft CTA (reply or 1-page checklist)
- Sign-off: Best, (STOP there — no name or company below)

Email 2 (Day 4–5) flow:
- Greeting
- 1–2 sentences: fresh practical point specific to their industry (no repeating Email 1's question, no fake prior request)
- 1 sentence: offer the 1-page "keep manual vs. simple rules" sheet OR wrong-person referral ask
- Sign-off: Best, (STOP there — no name or company below)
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

function buildUserPrompt({ lead, voiceOverride, segmentOverride }) {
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
      Array.isArray(ws.channels) && ws.channels.length ? `Contact Channels Seen: ${ws.channels.join(', ')}` : ''
    ].filter(Boolean);
    if (siteFacts.length) parts.push(`Real Public Company Website Copy (read carefully to identify their ACTUAL business):\n${siteFacts.join('\n')}`);
  }

  const seg = segmentOverride && segmentOverride !== 'auto' ? segmentOverride : lead.segment;
  if (seg && seg !== 'auto') parts.push(`Target Segment Hint: ${seg}`);

  if (voiceOverride && voiceOverride !== 'auto') parts.push(`Sender Voice: Jay Kumar (${voiceOverride})`);

  parts.push('Write the JSON response strictly following every rule above. End both Email 1 and Email 2 with ONLY "Best," (no name or company below it, since the HTML signature attaches automatically). Omit missing facts instead of inventing them.');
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
- Word count: Initial ${checks.initialWordCount}w (${checks.initialWordCountOk ? 'OK 60–115' : 'target 65–105'}), Follow-up ${checks.followUpWordCount}w (${checks.followUpWordCountOk ? 'OK 38–75' : 'target 40–70'})`;
}

async function callNvidiaWithModel(cfg, model, messages, { fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  const basePayload = {
    model,
    messages,
    temperature: 0.35,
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

function ensureSignOff(body) {
  let clean = String(body || '').trim();
  if (!clean) return '';
  // Remove any trailing closing line + duplicate sender name/company block
  clean = clean
    .replace(/\n*\s*(?:best|thanks|thank you|cheers|warm regards|regards|kind regards)[,.!]?\s*(?:\n+\s*(?:jay(?:\s+kumar)?|outgrow(?:\s+intelligence\s+studios)?|commercial))*[.\s]*$/i, '')
    .replace(/\n+\s*(?:jay(?:\s+kumar)?|outgrow(?:\s+intelligence\s+studios)?)[.\s]*$/i, '')
    .replace(/\n+\s*(?:jay(?:\s+kumar)?|outgrow(?:\s+intelligence\s+studios)?)[.\s]*$/i, '')
    .trim();
  return `${clean}\n\nBest,`;
}

function buildDraftObject(model, parsed, approvedProofs) {
  const draft = {
    model,
    brief: parsed.brief || {},
    primaryEmail: {
      subjectA: String(parsed.primaryEmail?.subjectA || '').trim(),
      subjectB: String(parsed.primaryEmail?.subjectB || '').trim(),
      body: ensureSignOff(parsed.primaryEmail?.body)
    },
    followUpEmail: {
      subject: String(parsed.followUpEmail?.subject || '').trim(),
      body: ensureSignOff(parsed.followUpEmail?.body)
    },
    selectedSubject: 'A',
    selfCheck: parsed.selfCheck || {},
    generatedAt: new Date().toISOString()
  };
  draft.checks = runGuardrailChecks(draft, approvedProofs);
  draft.markdown = buildMarkdownReport(draft, draft.checks);
  return draft;
}

async function generateEmailSequence(lead, { approvedProofs = [], model: modelOverride = '', voiceOverride = 'auto', segmentOverride = 'auto', fetchImpl = fetch } = {}) {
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
  const userMsg = { role: 'user', content: buildUserPrompt({ lead, voiceOverride, segmentOverride }) };

  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    if (i > 0) await new Promise((r) => setTimeout(r, 1200));
    try {
      const parsed = await callNvidiaWithModel(cfg, model, [systemMsg, userMsg], { fetchImpl, timeoutMs: 30000 });
      let draft = buildDraftObject(model, parsed, approvedProofs);

      if (!draft.checks.initialWordCountOk || !draft.checks.followUpWordCountOk) {
        const retryMessages = [
          systemMsg,
          userMsg,
          { role: 'assistant', content: JSON.stringify(parsed) },
          {
            role: 'user',
            content: `Rewrite ONLY the word lengths in the exact same JSON schema: primaryEmail.body was ${draft.checks.initialWordCount} words (target 70-92 words) and followUpEmail.body was ${draft.checks.followUpWordCount} words (target 45-60 words). End both emails with ONLY "Best," (no name or company below it), never greet as Jay, keep every fact strictly verified, keep subject lines 2-4 specific lowercase words, and include zero buzzwords or pricing.`
          }
        ];
        try {
          const retried = await callNvidiaWithModel(cfg, model, retryMessages, { fetchImpl, timeoutMs: 30000 });
          const retriedDraft = buildDraftObject(model, retried, approvedProofs);
          const dist = (c) =>
            Math.max(0, 60 - c.initialWordCount) + Math.max(0, c.initialWordCount - 115) +
            Math.max(0, 38 - c.followUpWordCount) + Math.max(0, c.followUpWordCount - 75);
          if (dist(retriedDraft.checks) < dist(draft.checks)) {
            draft = retriedDraft;
          }
        } catch {
          // Keep original draft if length-fix retry times out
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
  getEnvValue,
  getConfig,
  getPublicStatus,
  listModels,
  countWords,
  runGuardrailChecks,
  buildMarkdownReport,
  generateEmailSequence
};
