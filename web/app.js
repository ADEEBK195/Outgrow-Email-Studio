'use strict';

let state = null;
let currentLead = null;
let pickSubject = 'A';
let loadedModels = [];
let batchRunning = false;
let batchAbort = false;

const $ = (sel) => document.querySelector(sel);

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 2800);
}

function showError(msg) {
  const el = $('#global-error');
  el.hidden = !msg;
  el.textContent = msg || '';
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function gmailUrl(email, subject, body) {
  const p = new URLSearchParams({ view: 'cm', fs: '1', to: email || '', su: subject || '', body: body || '' });
  return `https://mail.google.com/mail/?${p.toString()}`;
}

function setView(view) {
  $('#tab-quick').setAttribute('aria-selected', String(view === 'quick'));
  $('#tab-saved').setAttribute('aria-selected', String(view === 'saved'));
  $('#tab-followups').setAttribute('aria-selected', String(view === 'followups'));
  $('#view-quick').hidden = view !== 'quick';
  $('#view-saved').hidden = view !== 'saved';
  $('#view-followups').hidden = view !== 'followups';
  if (view === 'saved') renderSaved();
  if (view === 'followups') renderFollowUps();
}

function renderHeader() {
  const leads = state?.leads || [];
  $('#saved-count').textContent = leads.length;
  const dueCount = state?.batchSummary?.followUpsDueCount || 0;
  const badge = $('#fu-due-badge');
  if (badge) {
    badge.textContent = dueCount;
    badge.hidden = dueCount === 0;
  }
  const model = state?.defaultModel || state?.llmStatus?.model || 'nvidia/nemotron-3.5-lightning-30b-a3b';
  const nvOk = state?.llmStatus?.configured;
  const enr = state?.enrichmentStatus;

  const shortModel = model.includes('/') ? model.split('/').slice(1).join('/') : model;
  $('#model-subtitle').textContent = nvOk ? `${shortModel} · failover on` : 'NVIDIA key missing in .env';

  const pillNv = $('#pill-nvidia');
  pillNv.textContent = nvOk ? `NVIDIA ready · ${shortModel}` : 'NVIDIA key missing';
  pillNv.className = `tag ${nvOk ? 'tag--ok' : 'tag--warn'}`;

  const pillEn = $('#pill-enrich');
  if (enr?.configured) {
    pillEn.textContent = `Lookup: ${enr.provider.toUpperCase()} ready`;
    pillEn.className = 'tag tag--ok';
  } else {
    pillEn.textContent = 'Bare LinkedIn lookup off (use email, site, or CSV)';
    pillEn.className = 'tag tag--warn';
  }
}

const AUDIT_FORM_URL = 'https://www.letsoutgrow.com/book-an-audit';

function formatFollowUpText(body) {
  const clean = String(body || '').trim();
  if (!clean || /book-an-audit/i.test(clean)) return clean;
  const parts = clean.split(/\r?\n\s*\r?\n/);
  if (/^best,$/i.test((parts[parts.length - 1] || '').trim())) {
    const signOff = parts.pop();
    return [...parts, `Or answer a few quick questions here: ${AUDIT_FORM_URL}`, signOff].join('\n\n');
  }
  return `${clean}\n\nOr answer a few quick questions here: ${AUDIT_FORM_URL}`;
}

function renderFollowUpPreviewHtml(body) {
  const clean = String(body || '').trim();
  if (!clean || /book-an-audit/i.test(clean)) return esc(clean);
  const parts = clean.split(/\r?\n\s*\r?\n/);
  const linkLine = `Or <a href="${esc(AUDIT_FORM_URL)}" target="_blank" rel="noopener noreferrer">answer a few quick questions here</a>.`;
  if (/^best,$/i.test((parts[parts.length - 1] || '').trim())) {
    const signOff = parts.pop();
    return `${esc(parts.join('\n\n'))}\n\n${linkLine}\n\n${esc(signOff)}`;
  }
  return `${esc(clean)}\n\n${linkLine}`;
}

function renderResult(lead) {
  currentLead = lead;
  const box = $('#quick-result');
  if (!lead?.draft) {
    box.hidden = true;
    return;
  }
  const d = lead.draft;
  const p = d.primaryEmail || {};
  const f = d.followUpEmail || {};
  const c = d.checks || {};
  const b = d.brief || {};

  $('#res-name').textContent = lead.name || lead.linkedinId || lead.company || 'Generated draft';
  $('#res-meta').textContent = `${b.detectedSegment || 'US outreach'} as ${b.recommendedVoice || 'Jay Kumar'} via ${d.model || 'NVIDIA'}`;
  $('#res-status-stamp').textContent = lead.status === 'Sent' ? 'Sent' : 'Saved';

  $('#res-checks').innerHTML = [
    `<li class="fig tag ${c.initialWordCountOk ? 'tag--ok' : 'tag--warn'}">Initial ${c.initialWordCount ?? 0}w</li>`,
    `<li class="fig tag ${c.followUpWordCountOk ? 'tag--ok' : 'tag--warn'}">Follow-up ${c.followUpWordCount ?? 0}w</li>`,
    `<li class="tag ${c.buzzwordsFound?.length ? 'tag--warn' : 'tag--ok'}">${c.buzzwordsFound?.length ? 'Buzzwords found' : 'No buzzwords'}</li>`,
    `<li class="tag ${c.hasPricingOrRoi ? 'tag--warn' : 'tag--ok'}">${c.hasPricingOrRoi ? 'Check pricing' : 'No pricing'}</li>`,
    `<li class="tag ${c.unapprovedProofsFound?.length ? 'tag--warn' : 'tag--ok'}">${c.unapprovedProofsFound?.length ? 'Proof locked' : 'Proof clean'}</li>`,
    `<li class="tag ${(c.formattingIssues?.length || c.fakeReplyFound) ? 'tag--warn' : 'tag--ok'}">${c.formattingIssues?.length ? 'Check spacing' : (c.fakeReplyFound ? 'Check follow-up' : 'Spacing clean')}</li>`
  ].join('');

  pickSubject = d.selectedSubject === 'B' ? 'B' : 'A';
  updateSubjectView();

  $('#res-init-words').textContent = `${c.initialWordCount ?? 0} words`;
  $('#res-fu-words').textContent = `${c.followUpWordCount ?? 0} words`;
  $('#res-body').textContent = p.body || '';
  $('#res-fu-subject').textContent = `Subject: ${f.subject || ''}`;
  $('#res-fu-body').innerHTML = renderFollowUpPreviewHtml(f.body || '');

  $('#res-brief').innerHTML = [
    ['Title & company', b.titleAndCompany || 'Not provided'],
    ['Location', b.locationTimeZone || 'Not provided'],
    ['Source website', lead.companyWebsite || 'None'],
    ['Verified hook', b.verifiedHook || lead.personalizationHook || 'Not provided'],
    ['Workflow note', b.workflowHypothesis || lead.workflowHypothesis || 'Not provided'],
    ['Fit check', b.fitCheck || 'Not provided']
  ].map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');

  box.hidden = false;
}

function updateSubjectView() {
  if (!currentLead?.draft) return;
  const p = currentLead.draft.primaryEmail || {};
  const subj = pickSubject === 'B' ? (p.subjectB || p.subjectA || '') : (p.subjectA || p.subjectB || '');
  $('#res-pick-a').setAttribute('aria-pressed', String(pickSubject === 'A'));
  $('#res-pick-b').setAttribute('aria-pressed', String(pickSubject === 'B'));
  $('#res-subject').textContent = `Subject: ${subj}`;
  $('#btn-res-gmail').href = gmailUrl(currentLead.email, subj, p.body || '');
}

function renderFollowUps() {
  const batches = state?.batchSummary?.batches || [];
  const tbody = $('#followups-tbody');
  if (!tbody) return;
  if (!batches.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="padding:20px; color:var(--color-muted); text-align:center;">No exported batches yet.</td></tr>';
    return;
  }
  const sorted = [...batches].sort((a, b) => {
    const rank = { overdue: 0, due: 1, upcoming: 2, done: 3 };
    return (rank[a.dueState] ?? 4) - (rank[b.dueState] ?? 4) || a.batchNumber - b.batchNumber;
  });
  tbody.innerHTML = sorted.map((b) => {
    let statusHtml = `<span class="tag">In ${b.daysLeft}d</span>`;
    if (b.dueState === 'done') statusHtml = '<span class="tag tag--ok">Done</span>';
    else if (b.dueState === 'overdue') statusHtml = `<span class="tag tag--warn">Overdue ${Math.abs(b.daysLeft)}d</span>`;
    else if (b.dueState === 'due') statusHtml = '<span class="stamp">Due today</span>';
    return `
      <tr>
        <th scope="row">Batch ${esc(b.batchNumber)}</th>
        <td data-label="Contacts"><span class="fig">${esc(b.count)}</span></td>
        <td data-label="Sent"><span class="fig">${esc(b.date)}</span></td>
        <td data-label="Due (+5d)"><span class="fig">${esc(b.followUpDueDate)}</span></td>
        <td data-label="Status">${statusHtml}</td>
        <td data-label="Actions" class="cell-actions">
          <div class="btn-row">
            <button type="button" class="btn btn--card btn--sm" data-export-batch="${esc(b.batchNumber)}">Export CSV</button>
            <button type="button" class="btn ${b.followUpDone ? 'btn--quiet' : 'btn--ink'} btn--sm" data-batch-done="${esc(b.batchNumber)}" data-next-done="${!b.followUpDone}">${b.followUpDone ? 'Undo' : 'Mark done'}</button>
          </div>
        </td>
      </tr>`;
  }).join('');
}

function renderSaved() {
  const leads = state?.leads || [];
  const bs = state?.batchSummary || { nextBatchNumber: 1, unexportedReady: 0, batches: [] };
  const queuedCount = leads.filter((l) => l.status === 'Queued').length;
  $('#btn-draft-queued').textContent = queuedCount ? `Draft queued (${queuedCount})` : 'Draft queued';
  $('#btn-draft-queued').disabled = batchRunning || !queuedCount;

  const unexpDraftedCount = leads.filter((l) => !l.batchNumber && !['Sent', 'Replied', 'DNC'].includes(l.status) && l.draft).length;
  const resetBtn = $('#btn-reset-unexported');
  if (resetBtn) {
    resetBtn.hidden = false;
    resetBtn.disabled = batchRunning || unexpDraftedCount === 0;
    resetBtn.textContent = unexpDraftedCount ? `Reset drafts (${unexpDraftedCount})` : 'Reset drafts';
  }

  const newBatchBtn = $('#btn-export-new-batch');
  if (newBatchBtn) {
    newBatchBtn.textContent = `Export Batch ${bs.nextBatchNumber} (${bs.unexportedReady} new)`;
    newBatchBtn.disabled = bs.unexportedReady === 0;
  }

  const batchFilterEl = $('#saved-batch-filter');
  const prevBatchFilter = batchFilterEl?.value || 'all';
  if (batchFilterEl) {
    batchFilterEl.innerHTML = [
      `<option value="all">All batches (${leads.length})</option>`,
      `<option value="unexported">Not exported yet (${bs.unexportedReady})</option>`,
      ...(bs.batches || []).map((b) => `<option value="${esc(b.batchNumber)}">Batch ${esc(b.batchNumber)} (${esc(b.count)}) · ${esc(b.date)}</option>`)
    ].join('');
    if ([...batchFilterEl.options].some((o) => o.value === prevBatchFilter)) {
      batchFilterEl.value = prevBatchFilter;
    } else {
      batchFilterEl.value = 'all';
    }
  }
  const activeBatchFilter = batchFilterEl?.value || 'all';
  const redownloadBtn = $('#btn-redownload-batch');
  if (redownloadBtn) {
    const isExportedBatch = /^\d+$/.test(activeBatchFilter);
    redownloadBtn.hidden = !isExportedBatch;
    if (isExportedBatch) {
      redownloadBtn.textContent = `Re-download Batch ${activeBatchFilter}`;
    }
  }

  if (!leads.length) {
    $('#saved-empty').hidden = false;
    $('#saved-table-wrap').hidden = true;
  } else {
    $('#saved-empty').hidden = true;
    $('#saved-table-wrap').hidden = false;
    const q = ($('#saved-search').value || '').trim().toLowerCase();
    const filtered = leads.filter((l) => {
      if (activeBatchFilter === 'unexported' && l.batchNumber) return false;
      if (/^\d+$/.test(activeBatchFilter) && String(l.batchNumber || '') !== activeBatchFilter) return false;
      return !q || `${l.name} ${l.company} ${l.email} ${l.linkedinId} ${l.companyWebsite}`.toLowerCase().includes(q);
    });
    $('#saved-tbody').innerHTML = filtered.length
      ? filtered.map((l) => {
          const p = l.draft?.primaryEmail || {};
          const c = l.draft?.checks || {};
          const subj = l.draft?.selectedSubject === 'B' ? p.subjectB : p.subjectA;
          const batchTag = l.batchNumber
            ? `<span class="tag tag--ok">Batch ${esc(l.batchNumber)}</span>`
            : `<span class="tag">New</span>`;
          return `
          <tr>
            <th scope="row">
              <span class="cell-primary">${esc(l.name || l.linkedinId || l.id)}</span>
              <span class="cell-sub">${esc(l.company || l.currentTitle || '')}</span>
            </th>
            <td data-label="LinkedIn ID">${l.linkedinUrl ? `<a class="cell-link" href="${esc(l.linkedinUrl)}" target="_blank" rel="noopener noreferrer">${esc(l.linkedinId)}</a>` : '<span class="cell-sub">None</span>'}</td>
            <td data-label="Email / Site"><span>${esc(l.email || 'No email')}</span>${l.companyWebsite ? `<span class="cell-sub">${esc(l.companyWebsite.replace(/^https?:\/\//, ''))}</span>` : ''}</td>
            <td data-label="Words" class="cell-nowrap"><span class="fig">${l.draft ? `${c.initialWordCount ?? 0}w / ${c.followUpWordCount ?? 0}w` : '—'}</span></td>
            <td data-label="Batch" class="cell-nowrap">${batchTag}</td>
            <td data-label="Status" class="cell-nowrap"><span class="tag">${esc(l.status)}</span></td>
            <td data-label="Actions" class="cell-actions">
              <div class="btn-row">
                ${l.draft ? `<button type="button" class="btn btn--card btn--sm" data-view-lead="${esc(l.id)}">Open</button>` : `<button type="button" class="btn btn--card btn--sm" data-run-one="${esc(l.id)}">Run</button>`}
                ${l.draft ? `<a class="btn btn--card btn--sm" href="${esc(gmailUrl(l.email, subj, p.body || ''))}" target="_blank" rel="noopener noreferrer">Gmail</a>` : ''}
                <button type="button" class="btn btn--quiet btn--sm" data-del-lead="${esc(l.id)}">Delete</button>
              </div>
            </td>
          </tr>`;
        }).join('')
      : '<tr><td colspan="7" style="text-align:center; padding: 24px;">No matches.</td></tr>';
  }

  const badge = $('#settings-llm-badge');
  badge.textContent = state?.llmStatus?.configured ? 'Key ready' : 'Missing .env key';
  badge.className = `tag ${state?.llmStatus?.configured ? 'tag--ok' : 'tag--warn'}`;
  if (!loadedModels.length) {
    $('#settings-model-select').innerHTML = `<option value="${esc(state?.defaultModel || '')}">${esc(state?.defaultModel || state?.llmStatus?.model || 'Default')}</option>`;
  }
  $('#proofs-list').innerHTML = (state?.proofs || [])
    .map((p) => `
      <div class="proof-row">
        <span><strong>${esc(p.name)}</strong></span>
        <button type="button" class="btn btn--card btn--sm" data-toggle-proof="${esc(p.id)}" data-next="${!p.approved}">
          ${p.approved ? 'Approved (click to lock)' : 'Locked (click to approve)'}
        </button>
      </div>`)
    .join('');
}

async function processLeadIds(leadIds) {
  if (!leadIds.length) return;
  batchRunning = true;
  batchAbort = false;
  $('#btn-bulk-go').disabled = true;
  $('#btn-draft-queued').disabled = true;
  $('#batch-bar').hidden = false;

  let done = 0;
  let drafted = 0;
  let needsData = 0;
  let failed = 0;
  const failedItems = [];
  showError('');

  for (const id of leadIds) {
    if (batchAbort) break;
    const item = state.leads.find((l) => l.id === id);
    $('#batch-text').textContent = `Processing ${item?.name || item?.linkedinId || item?.email || id}`;
    $('#batch-count').textContent = `${done} / ${leadIds.length}`;
    let succeeded = false;
    let lastErrMsg = '';
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (batchAbort) break;
      try {
        const res = await api(`/api/leads/${encodeURIComponent(id)}/auto-draft`, { method: 'POST', body: JSON.stringify({}) });
        state = res.state;
        renderHeader();
        if (res.needsData) {
          needsData++;
        } else {
          drafted++;
          renderResult(res.lead);
        }
        succeeded = true;
        break;
      } catch (err) {
        lastErrMsg = err.message;
        if (attempt === 1) {
          $('#batch-text').textContent = `Retrying ${item?.name || item?.linkedinId || id}...`;
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    }
    if (!succeeded && !batchAbort) {
      failed++;
      failedItems.push(`${item?.name || item?.linkedinId || id} (${lastErrMsg})`);
    }
    done++;
    $('#batch-count').textContent = `${done} / ${leadIds.length}`;
  }

  batchRunning = false;
  $('#btn-bulk-go').disabled = false;
  $('#batch-bar').hidden = true;
  renderHeader();
  renderSaved();

  if (failed > 0) {
    showError(`${failed} lead${failed === 1 ? '' : 's'} failed after retry (click "Draft queued" in Saved to retry): ${failedItems.slice(0, 3).join('; ')}`);
  } else if (needsData > 0 && drafted === 0) {
    $('#enrich-help').open = true;
    showError(`Saved ${needsData} bare LinkedIn ID${needsData === 1 ? '' : 's'} with no profile facts yet. Add APOLLO_API_KEY or PDL_API_KEY in .env (zero copy-paste), or include work emails / company websites / CSV export.`);
  } else {
    showError('');
    showToast(`Done: ${drafted} drafted${needsData ? `, ${needsData} need enrichment` : ''}.`);
  }
}

function applyTheme(theme) {
  const mode = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = mode;
  const btn = $('#btn-theme-toggle');
  if (btn) {
    btn.textContent = mode === 'dark' ? 'Light' : 'Dark';
    btn.setAttribute('aria-label', mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  }
  try { localStorage.setItem('outgrow-email-theme', mode); } catch {}
}

function initTheme() {
  let saved = '';
  try { saved = localStorage.getItem('outgrow-email-theme') || ''; } catch {}
  if (saved === 'dark' || saved === 'light') {
    applyTheme(saved);
  } else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    applyTheme('dark');
  } else {
    applyTheme('light');
  }
}

function wireEvents() {
  $('#btn-theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });
  document.querySelectorAll('[role="tab"][data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });
  $('#btn-go-generate').addEventListener('click', () => setView('quick'));

  $('#bulk-csv-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    $('#bulk-input').value = await file.text();
    showToast(`Loaded ${file.name}. Click Generate emails.`);
  });

  $('#btn-bulk-clear').addEventListener('click', () => {
    $('#bulk-input').value = '';
    $('#bulk-csv-file').value = '';
    $('#quick-result').hidden = true;
    showError('');
  });

  $('#btn-batch-stop').addEventListener('click', () => { batchAbort = true; });

  $('#bulk-run-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#bulk-input').value.trim();
    if (!text) {
      showError('Paste at least one LinkedIn ID, work email, website, or CSV.');
      return;
    }
    showError('');
    const btn = $('#btn-bulk-go');
    btn.disabled = true;
    btn.textContent = 'Importing...';
    try {
      const imp = await api('/api/bulk-import-smart', {
        method: 'POST',
        body: JSON.stringify({ text })
      });
      state = imp.state;
      renderHeader();
      const targetIds = imp.addedIds?.length
        ? imp.addedIds
        : state.leads.filter((l) => l.status === 'Queued').map((l) => l.id);
      if (!targetIds.length) {
        showToast(`All rows already exist (${imp.skipped} skipped).`);
        return;
      }
      btn.textContent = 'Generate emails';
      await processLeadIds(targetIds);
    } catch (err) {
      showError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate emails';
    }
  });

  $('#btn-draft-queued').addEventListener('click', async () => {
    const ids = (state?.leads || []).filter((l) => l.status === 'Queued').map((l) => l.id);
    if (!ids.length) return;
    setView('quick');
    await processLeadIds(ids);
  });

  $('#btn-reset-unexported')?.addEventListener('click', async () => {
    const count = (state?.leads || []).filter((l) => !l.batchNumber && !['Sent', 'Replied', 'DNC'].includes(l.status) && l.draft).length;
    if (!count || batchRunning) return;
    if (!confirm(`Reset ${count} unexported draft(s) back to Queued?\n\nExported batches stay untouched, and fetched website data is kept.`)) return;
    try {
      const res = await api('/api/leads/reset-unexported', { method: 'POST' });
      state = res.state;
      renderHeader();
      renderSaved();
      showToast(`Reset ${res.resetCount} draft(s) to Queued.`);
    } catch (err) {
      showError(err.message);
    }
  });

  $('#res-pick-a').addEventListener('click', () => { pickSubject = 'A'; updateSubjectView(); });
  $('#res-pick-b').addEventListener('click', () => { pickSubject = 'B'; updateSubjectView(); });

  $('#btn-copy-email').addEventListener('click', async () => {
    if (!currentLead?.draft) return;
    const p = currentLead.draft.primaryEmail || {};
    const subj = pickSubject === 'B' ? p.subjectB : p.subjectA;
    await navigator.clipboard.writeText(`Subject: ${subj}\n\n${p.body || ''}`);
    showToast('Email copied.');
  });

  $('#btn-copy-followup').addEventListener('click', async () => {
    if (!currentLead?.draft) return;
    const f = currentLead.draft.followUpEmail || {};
    await navigator.clipboard.writeText(`Subject: ${f.subject || ''}\n\n${formatFollowUpText(f.body || '')}`);
    showToast('Follow-up copied.');
  });

  $('#btn-copy-all').addEventListener('click', async () => {
    if (!currentLead?.draft?.markdown) return;
    await navigator.clipboard.writeText(currentLead.draft.markdown);
    showToast('Full draft copied.');
  });

  $('#saved-search').addEventListener('input', renderSaved);
  $('#saved-batch-filter')?.addEventListener('change', renderSaved);

  async function downloadMailerBatch(batchParam) {
    try {
      const res = await fetch(`/api/export-mailer-csv?batch=${encodeURIComponent(batchParam)}`);
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `Export failed (${res.status})` }));
        throw new Error(err.error || `Export failed (${res.status})`);
      }
      const filename = res.headers.get('X-Export-Filename') || `outgrow-mailer-batch-${batchParam}.csv`;
      const count = res.headers.get('X-Export-Count') || '';
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      state = await api('/api/state');
      renderHeader();
      renderSaved();
      showToast(`Downloaded ${filename}${count ? ` (${count} contacts)` : ''}.`);
    } catch (err) {
      showError(err.message);
    }
  }

  $('#btn-export-new-batch')?.addEventListener('click', () => downloadMailerBatch('next'));
  $('#btn-redownload-batch')?.addEventListener('click', () => {
    const val = $('#saved-batch-filter')?.value;
    if (/^\d+$/.test(val)) downloadMailerBatch(val);
  });

  $('#btn-load-models').addEventListener('click', async () => {
    try {
      const res = await api('/api/llm/models');
      loadedModels = res.models || [];
      const sel = $('#settings-model-select');
      sel.innerHTML = loadedModels.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join('');
      sel.value = state.defaultModel && loadedModels.includes(state.defaultModel) ? state.defaultModel : res.recommended;
      showToast(`Loaded ${loadedModels.length} models.`);
    } catch (err) {
      showError(err.message);
    }
  });

  $('#btn-save-model').addEventListener('click', async () => {
    const res = await api('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ defaultModel: $('#settings-model-select').value })
    });
    state = res.state;
    renderHeader();
    showToast('Default model saved.');
  });

  document.body.addEventListener('click', async (e) => {
    const viewBtn = e.target.closest('[data-view-lead]');
    if (viewBtn) {
      const lead = state.leads.find((l) => l.id === viewBtn.dataset.viewLead);
      if (lead) { setView('quick'); renderResult(lead); }
      return;
    }
    const runBtn = e.target.closest('[data-run-one]');
    if (runBtn) {
      setView('quick');
      await processLeadIds([runBtn.dataset.runOne]);
      return;
    }
    const delBtn = e.target.closest('[data-del-lead]');
    if (delBtn) {
      const res = await api(`/api/leads/${encodeURIComponent(delBtn.dataset.delLead)}`, { method: 'DELETE' });
      state = res.state;
      renderHeader();
      renderSaved();
      showToast('Deleted.');
      return;
    }
    const proofBtn = e.target.closest('[data-toggle-proof]');
    if (proofBtn) {
      const res = await api(`/api/proofs/${encodeURIComponent(proofBtn.dataset.toggleProof)}`, {
        method: 'PATCH',
        body: JSON.stringify({ approved: proofBtn.dataset.next === 'true' })
      });
      state = res.state;
      renderSaved();
      showToast('Proof lock updated.');
      return;
    }
    const expBatchBtn = e.target.closest('[data-export-batch]');
    if (expBatchBtn) {
      await downloadMailerBatch(expBatchBtn.dataset.exportBatch);
      renderFollowUps();
      return;
    }
    const doneBtn = e.target.closest('[data-batch-done]');
    if (doneBtn) {
      const res = await api(`/api/batches/${encodeURIComponent(doneBtn.dataset.batchDone)}/followup-done`, {
        method: 'POST',
        body: JSON.stringify({ done: doneBtn.dataset.nextDone === 'true' })
      });
      state = res.state;
      renderHeader();
      renderFollowUps();
      showToast(doneBtn.dataset.nextDone === 'true' ? 'Follow-up marked done.' : 'Follow-up reopened.');
      return;
    }
    const copySnipBtn = e.target.closest('[data-copy-snippet]');
    if (copySnipBtn) {
      const map = {
        'init-subj': $('#snip-init-subj')?.textContent || '',
        'init-html': $('#snip-init-html')?.textContent || '',
        'fu-subj': $('#snip-fu-subj')?.textContent || '',
        'fu-html': $('#snip-fu-html')?.textContent || ''
      };
      await navigator.clipboard.writeText(map[copySnipBtn.dataset.copySnippet] || '');
      showToast('Copied.');
    }
  });
}

(async function init() {
  initTheme();
  wireEvents();
  try {
    state = await api('/api/state');
    renderHeader();
  } catch (err) {
    showError(`Could not load app: ${err.message}`);
  }
})();
