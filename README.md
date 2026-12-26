<div align="center">

# OutGrow Email Studio

**Local cold-email drafting, batching, and Day-5 follow-up workbench.**

<p>
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/Dependencies-zero-111111?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/AI-NVIDIA%20API-76B900?style=flat-square&logo=nvidia&logoColor=white" alt="NVIDIA API" />
  <img src="https://img.shields.io/badge/CSV%20Export-24%20columns-E06D53?style=flat-square" alt="24-Column CSV Export" />
  <img src="https://img.shields.io/badge/License-Private-555555?style=flat-square" alt="Private License" />
</p>

<p>
  <a href="#quick-start">Quick Start</a> ·
  <a href="#input--csv-requirements">CSV Format</a> ·
  <a href="#mailer-export--follow-ups">Export &amp; Follow-ups</a> ·
  <a href="#api-reference">API</a> ·
  <a href="#license">License</a>
</p>

</div>

---

```mermaid
flowchart LR
  A["CSV / Emails / Websites"] --> B["Website Reader"]
  B --> C["AI Drafting + Failover"]
  C --> D["Formatting & Guardrails"]
  D --> E["Batch CSV (24 cols)"]
  E --> F["Day-5 Follow-up"]
```

## Highlights

| Capability | What it does |
| --- | --- |
| **Bulk Run** | Paste lines, work emails, websites, or upload a `.csv`. Duplicates by email or LinkedIn ID are skipped automatically. |
| **Website Research** | Extracts the domain from work emails (skipping free providers like `gmail.com`/`yahoo.com`) and reads `/` plus up to 2 internal pages (`/about`, `/services`, `/locations`). LinkedIn URLs are never fetched. |
| **Multi-Model Failover** | Calls NVIDIA's OpenAI-compatible API with automatic fallback across backup models if one times out. |
| **Deterministic Formatting** | Enforces blank-line spacing (`\n\n`), splits dense blocks, caps Email 1 at 5 paragraphs and follow-ups at 4, keeps `Best,` alone on the last line, and blocks fake-reply follow-up wording. |
| **Guardrail Checks** | Flags banned buzzwords, pricing/ROI claims, unapproved proofs, generic subject lines, and spacing issues—with automatic single retry when needed. |
| **Daily Batches** | Exports only newly drafted contacts to `outgrow-mailer-batch-N-YYYY-MM-DD.csv` so earlier contacts are never exported twice. |
| **Follow-up Reminders** | Shows a due badge in the **Follow-ups** tab at `+5 days`, lets you export that batch or mark it done, and stores copyable merge-tag snippets. |

---

## Quick Start

```bash
# 1. Create your local environment file
cp .env.example .env

# 2. Add your API keys to .env (see table below)

# 3. Start the server (or double-click start-email-studio.bat on Windows)
node server.js
```

Open **`http://127.0.0.1:3848`** in your browser.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NVIDIA_API_KEY` | Yes | Powers email drafting and website analysis |
| `NVIDIA_MODEL` | No | Defaults to `nvidia/nemotron-3.5-lightning-30b-a3b` with automatic failover |
| `APOLLO_API_KEY` / `PDL_API_KEY` | No | Only needed to enrich bare LinkedIn IDs with no email, company, or website |
| `PORT` | No | Defaults to `3848` |
| `OUTGROW_DATA_DIR` | No | Custom directory for `db.json` (defaults to `./data`) |
| `OUTGROW_ENV_FILE` | No | Custom path to `.env` |

---

## Input & CSV Requirements

> **Minimum per row** (without manual profile copy-pasting): include **at least one** of a **work email** (`name@company.com`), a **non-LinkedIn website URL** (`https://company.com`), **name + company**, or pasted profile text (`profile_text` / `about`).

Free email domains (`gmail.com`, `yahoo.com`, `outlook.com`, `hotmail.com`, `icloud.com`, `proton.me`, etc.) are skipped during website lookup. Rows with only a bare LinkedIn ID remain queued unless `APOLLO_API_KEY` or `PDL_API_KEY` is configured.

### Accepted CSV headers

Header matching is case-insensitive:

| Field | Accepted Header Names | Notes |
| --- | --- | --- |
| **Work Email** | `email`, `work_email`, `email_address`, `business_email` | Recommended; required for Mailer export |
| **Company** | `company`, `company_name`, `organization`, `account` | Recommended |
| **Name** | `name`, `full_name`, `contact_name`, `prospect_name` | Or split into `first_name` + `last_name` |
| **Role / Title** | `title`, `job_title`, `current_title`, `role` | Optional |
| **Website** | `website`, `company_website`, `domain`, `url`, `site` | Auto-derived from work email if blank |
| **LinkedIn** | `linkedin`, `linkedin_id`, `linkedin_url`, `profile_url`, `handle`, `slug` | Bare ID or full `/in/` URL |
| **Location** | `location`, `metro`, `state`, `state_metro`, `city` | Optional |
| **Profile Text** | `profile_text`, `about`, `bio`, `summary`, `headline`, `linkedin_text` | Optional pasted copy |
| **Segment** | `segment`, `industry`, `vertical` | Optional; auto-detected if omitted |
| **Notes / Hook** | `notes`, `note`, `hook`, `personalization_hook` | Optional |

### Example CSV

```csv
email,first_name,last_name,company,title,website,linkedin_id
jordan@lonestarrealty.com,Jordan,Miller,Lone Star Realty,Managing Broker,https://lonestarrealty.com,jordan-miller-123
priya@austinbuild.com,Priya,Shah,Austin Build,Owner,,priya-shah-456
```

<details>
<summary><strong>Quick paste without CSV headers (pipe-separated)</strong></summary>

```text
jordan-miller-123 | jordan@lonestarrealty.com
priya-shah-456 | https://austinbuild.com | Priya Shah | Austin Build
```

</details>

---

## Mailer Export & Follow-ups

In **Saved**, click **Export Batch N** to download `outgrow-mailer-batch-N-YYYY-MM-DD.csv` containing only newly drafted, non-DNC contacts with valid emails. Every export is strictly locked to **24 columns** matching the Mailer HTML templates:

```text
email, subscribed, batch, firstName, name, company, role,
initialSubject, initialSubjectB, initialBody, initialP1..initialP5,
followUpSubject, followUpBody, followUpP1..followUpP4,
segment, senderVoice, linkedinUrl
```

| Email | Subject Tag | Paragraph Slots |
| --- | --- | --- |
| **Email 1** | `{{data.initialSubject}}` | `{{data.initialP1}}` – `{{data.initialP5}}` |
| **Follow-up (Day 5)** | `{{data.followUpSubject}}` | `{{data.followUpP1}}` – `{{data.followUpP4}}` |

<details>
<summary><strong>Copyable Mailer HTML snippets (also inside the Follow-ups tab)</strong></summary>

**Email 1**
```html
<p style="margin:0 0 12px 0">{{data.initialP1}}</p>
<p style="margin:0 0 12px 0">{{data.initialP2}}</p>
<p style="margin:0 0 12px 0">{{data.initialP3}}</p>
<p style="margin:0 0 12px 0">{{data.initialP4}}</p>
<p style="margin:0 0 4px 0">{{data.initialP5}}</p>
```

**Follow-up (Day 5)**
```html
<p style="margin:0 0 12px 0">{{data.followUpP1}}</p>
<p style="margin:0 0 12px 0">{{data.followUpP2}}</p>
<p style="margin:0 0 12px 0">{{data.followUpP3}}</p>
<p style="margin:0 0 4px 0">{{data.followUpP4}}</p>
```

</details>

> **Day-5 workflow:** When a batch turns due in **Follow-ups**, click **Export CSV**, remove anyone who already replied, send the follow-up campaign, and click **Mark done**.

---

## Project Structure

```text
├── server.js               # HTTP server (127.0.0.1:3848) and API routes
├── start-email-studio.bat  # Windows quick launcher
├── lib/
│   ├── llm.js              # .env loader, NVIDIA failover, formatter, guardrails
│   ├── store.js            # JSON DB, CSV parser, website reader, batch exports
│   ├── enrich.js           # Optional Apollo.io / PDL enrichment connectors
│   └── data.js             # Target segments and proof lock defaults
└── web/                    # UI (index.html, app.js, styles.css, tokens.css, base.css)
```

<details>
<summary><strong>API Reference</strong></summary>

| Method & Path | Purpose |
| --- | --- |
| `GET /api/health` | Server health check |
| `GET /api/state` | Leads, batch summary, proof locks, and config status |
| `GET /api/llm/status` · `GET /api/llm/models` | Check `.env` status and list active NVIDIA models |
| `POST /api/bulk-import-smart` | Import CSV rows or line-separated inputs (deduplicated) |
| `POST /api/leads/:id/auto-draft` | Enrich (if configured), read website, and generate draft |
| `GET /api/export-mailer-csv?batch=next\|<num>\|all` | Download 24-column Mailer batch CSV |
| `GET /api/export-csv?status=all` | Download full tracker CSV |
| `POST /api/batches/:num/followup-done` | Mark or unmark a batch's Day-5 follow-up as done |
| `PATCH /api/proofs/:id` | Toggle proof approval lock |
| `PATCH /api/settings` | Save default model |

</details>

---

## Privacy & Security

- Local secrets and runtime files (`.env`, `data/`, `*.csv`, `*.backup*.json`) are gitignored and stay on your machine.
- Automated fetching strictly blocks `linkedin.com` URLs.
- All drafts are stored locally in `data/db.json`.

---

## License

This repository is **private and proprietary** (`"license": "PRIVATE"` in `package.json`).  
Unauthorized copying, redistribution, or public sharing is not permitted without written permission from OutGrow Intelligence Studios.

<div align="center">
  <br />
  <sub>© 2026 OutGrow Intelligence Studios · All Rights Reserved</sub>
</div>
