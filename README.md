# OutGrow Email Studio

Local cold-email drafting and batching workbench (`http://127.0.0.1:3848`). Zero npm dependencies; runs on Node 18+.

## Setup

1. Copy the environment template:
   ```bash
   cp .env.example .env
   ```
2. Add your API key in `.env`:
   - `NVIDIA_API_KEY` (required) — used for drafting emails and analyzing website text.
   - `NVIDIA_MODEL` (optional) — defaults to `nvidia/nemotron-3.5-lightning-30b-a3b` with automatic failover.
   - `APOLLO_API_KEY` or `PDL_API_KEY` (optional) — only needed if you import bare LinkedIn IDs with no email, company, or website.
3. Run the server:
   ```bash
   node server.js
   ```
   On Windows, you can also run `start-email-studio.bat`.
4. Open `http://127.0.0.1:3848`.

## Input & CSV Requirements

You can paste lines directly into **Bulk Run** or upload a `.csv` file. Duplicates matching an existing LinkedIn ID or email are skipped automatically.

### What works as a minimum
To generate a tailored email without manual copy-pasting, each row needs **at least one** of these:
- **A work email** (e.g., `name@company.com`) — the app automatically extracts `company.com` and reads the public website (`/` plus up to 2 linked pages such as `/about` or `/services`).
- **A company website URL** (e.g., `https://company.com`) — non-LinkedIn public websites only.
- **Name + company** — or pasted LinkedIn profile text (`profile_text` / `about`).

Free email domains (`gmail.com`, `yahoo.com`, `outlook.com`, `hotmail.com`, `icloud.com`, `proton.me`, etc.) are skipped during automatic website lookup. If a row only has a bare LinkedIn ID/URL with no email, website, or company, it stays queued unless `APOLLO_API_KEY` or `PDL_API_KEY` is configured in `.env`.

### Accepted CSV column headers
Column matching is case-insensitive and supports common variations:

| Field | Accepted Header Names | Notes |
| --- | --- | --- |
| Work Email | `email`, `work_email`, `email_address`, `business_email` | Recommended; required for Mailer export |
| Company | `company`, `company_name`, `organization`, `account` | Recommended |
| Name | `name`, `full_name`, `contact_name`, `prospect_name` | Or split into `first_name` + `last_name` |
| Role / Title | `title`, `job_title`, `current_title`, `role` | Optional |
| Website | `website`, `company_website`, `domain`, `url`, `site` | Auto-derived from work email if blank |
| LinkedIn | `linkedin`, `linkedin_id`, `linkedin_url`, `profile_url`, `handle`, `slug` | Bare ID or full `/in/` URL |
| Location | `location`, `metro`, `state`, `state_metro`, `city` | Optional |
| Profile Text | `profile_text`, `about`, `bio`, `summary`, `headline`, `linkedin_text` | Optional pasted profile copy |
| Segment | `segment`, `industry`, `vertical` | Optional; auto-detected if omitted |
| Notes / Hook | `notes`, `note`, `hook`, `personalization_hook` | Optional |

### Example CSV
```csv
email,first_name,last_name,company,title,website,linkedin_id
jordan@lonestarrealty.com,Jordan,Miller,Lone Star Realty,Managing Broker,https://lonestarrealty.com,jordan-miller-123
priya@austinbuild.com,Priya,Shah,Austin Build,Owner,,priya-shah-456
```

### Pipe-separated quick paste (no CSV header)
```text
jordan-miller-123 | jordan@lonestarrealty.com
priya-shah-456 | https://austinbuild.com | Priya Shah | Austin Build
```

## Batches & Mailer Export

In the **Saved** tab, clicking **Export Batch N** downloads `outgrow-mailer-batch-N-YYYY-MM-DD.csv` containing only newly drafted leads (with valid emails and not marked DNC), stamps them with that batch number, and increments the next batch so earlier contacts are never exported twice.

Output columns: `email`, `subscribed`, `batch`, `firstName`, `name`, `company`, `role`, `initialSubject`, `initialSubjectB`, `initialBody`, `initialP1`–`initialP5`, `followUpSubject`, `followUpBody`, `followUpP1`–`followUpP4`, `segment`, `senderVoice`, `linkedinUrl`.

### Using the export with merge tags
- Subject: `{{data.initialSubject}}` (follow-up: `{{data.followUpSubject}}`)
- Body (HTML):
  ```html
  <p style="margin:0 0 12px 0">{{data.initialP1}}</p>
  <p style="margin:0 0 12px 0">{{data.initialP2}}</p>
  <p style="margin:0 0 12px 0">{{data.initialP3}}</p>
  <p style="margin:0 0 12px 0">{{data.initialP4}}</p>
  <p style="margin:0 0 4px 0">{{data.initialP5}}</p>
  ```

Drafts end with `Best,` only so an attached HTML signature does not duplicate the sender name or company.

## Project Structure

- `server.js` — HTTP server (`127.0.0.1:3848`) and JSON API.
- `lib/store.js` — local JSON DB (`data/db.json`), CSV/line parser, website text extractor, batch tracker, and CSV exporters.
- `lib/llm.js` — `.env` loader, NVIDIA OpenAI-compatible client with model failover, email prompt, sign-off normalization, and guardrail checks.
- `lib/enrich.js` — optional Apollo.io / People Data Labs lookup connectors.
- `lib/data.js` — target segments and non-US proof lock defaults.
- `web/` — frontend UI (`index.html`, `styles.css`, `app.js`, `tokens.css`, `base.css`).

## API Endpoints

- `GET /api/health` — server health check
- `GET /api/state` — leads, batch summary, proof locks, and config status
- `GET /api/llm/status` · `GET /api/llm/models` — check `.env` status and list active NVIDIA models
- `POST /api/bulk-import-smart` — import CSV rows or line-separated inputs (deduplicated)
- `POST /api/leads/:id/auto-draft` — enrich (if configured), read public website, and generate draft
- `GET /api/export-mailer-csv?batch=next|<number>|all` — download Mailer-formatted batch CSV
- `GET /api/export-csv?status=all` — download full tracker CSV
- `PATCH /api/proofs/:id` — toggle proof approval
- `PATCH /api/settings` — save default model

## Environment & Privacy

- `.env`, `data/`, `*.csv`, and `*.backup*.json` are gitignored.
- LinkedIn URLs are blocked from automated fetching.
- Optional overrides: `PORT`, `OUTGROW_DATA_DIR`, `OUTGROW_ENV_FILE`.
