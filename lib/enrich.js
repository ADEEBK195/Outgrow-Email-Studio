'use strict';

const llm = require('./llm');

function getEnrichmentStatus() {
  const apolloKey = llm.getEnvValue('APOLLO_API_KEY');
  const pdlKey = llm.getEnvValue('PDL_API_KEY');
  const apolloConfigured = Boolean(apolloKey.value && !apolloKey.value.toLowerCase().includes('your_'));
  const pdlConfigured = Boolean(pdlKey.value && !pdlKey.value.toLowerCase().includes('your_'));
  return {
    apolloConfigured,
    pdlConfigured,
    configured: apolloConfigured || pdlConfigured,
    provider: apolloConfigured ? 'apollo' : pdlConfigured ? 'pdl' : 'none'
  };
}

function getApiKey(name) {
  const info = llm.getEnvValue(name);
  if (!info.value || info.value.toLowerCase().includes('your_')) return '';
  return info.value;
}

async function enrichWithApollo(linkedinUrl, email, { fetchImpl = fetch } = {}) {
  const apiKey = getApiKey('APOLLO_API_KEY');
  if (!apiKey) return null;

  const payload = {};
  if (linkedinUrl) payload.linkedin_url = linkedinUrl.replace(/\/+$/, '');
  if (email) payload.email = email;
  if (!payload.linkedin_url && !payload.email) return null;

  const res = await fetchImpl('https://api.apollo.io/api/v1/people/match', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-api-key': apiKey
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`Apollo enrichment failed (HTTP ${res.status})${errText ? `: ${errText.slice(0, 140)}` : ''}`);
    err.status = res.status === 401 || res.status === 403 ? 401 : 502;
    throw err;
  }

  const data = await res.json();
  const person = data?.person;
  if (!person) return null;

  const org = person.organization || {};
  const location = [person.city, person.state, person.country].filter(Boolean).join(', ');
  const profileParts = [
    person.name ? `Name: ${person.name}` : '',
    person.title ? `Title: ${person.title}` : '',
    person.headline ? `Headline: ${person.headline}` : '',
    org.name ? `Company: ${org.name}` : '',
    org.industry ? `Industry: ${org.industry}` : '',
    org.estimated_num_employees ? `Employees: ${org.estimated_num_employees}` : '',
    location ? `Location: ${location}` : '',
    org.short_description ? `About company: ${org.short_description}` : ''
  ].filter(Boolean);

  return {
    provider: 'apollo',
    name: person.name || '',
    email: person.email || email || '',
    currentTitle: person.title || '',
    company: org.name || '',
    companyWebsite: org.website_url || '',
    stateMetro: location || '',
    linkedinUrl: person.linkedin_url || linkedinUrl || '',
    profileText: profileParts.join('\n')
  };
}

async function enrichWithPdl(linkedinUrl, email, { fetchImpl = fetch } = {}) {
  const apiKey = getApiKey('PDL_API_KEY');
  if (!apiKey) return null;

  const url = new URL('https://api.peopledatalabs.com/v5/person/enrich');
  if (linkedinUrl) url.searchParams.set('profile', linkedinUrl.replace(/\/+$/, ''));
  else if (email) url.searchParams.set('email', email);
  else return null;

  const res = await fetchImpl(url.toString(), {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Api-Key': apiKey
    },
    signal: AbortSignal.timeout(12000)
  });

  if (res.status === 404) return null;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`People Data Labs enrichment failed (HTTP ${res.status})${errText ? `: ${errText.slice(0, 140)}` : ''}`);
    err.status = res.status === 401 || res.status === 403 ? 401 : 502;
    throw err;
  }

  const data = await res.json();
  const p = data?.data || data;
  if (!p || (!p.full_name && !p.job_title)) return null;

  const location = p.location_name || [p.location_locality, p.location_region, p.location_country].filter(Boolean).join(', ');
  const companyWebsite = p.job_company_website ? (/^https?:\/\//i.test(p.job_company_website) ? p.job_company_website : `https://${p.job_company_website}`) : '';
  const profileParts = [
    p.full_name ? `Name: ${p.full_name}` : '',
    p.job_title ? `Title: ${p.job_title}` : '',
    p.job_company_name ? `Company: ${p.job_company_name}` : '',
    p.job_company_industry ? `Industry: ${p.job_company_industry}` : '',
    p.job_company_size ? `Company size: ${p.job_company_size}` : '',
    location ? `Location: ${location}` : '',
    p.summary ? `Summary: ${String(p.summary).slice(0, 900)}` : ''
  ].filter(Boolean);

  return {
    provider: 'pdl',
    name: p.full_name || '',
    email: p.work_email || (Array.isArray(p.emails) ? p.emails[0]?.address : '') || email || '',
    currentTitle: p.job_title || '',
    company: p.job_company_name || '',
    companyWebsite,
    stateMetro: location || '',
    linkedinUrl: p.linkedin_url ? (/^https?:\/\//i.test(p.linkedin_url) ? p.linkedin_url : `https://${p.linkedin_url}`) : (linkedinUrl || ''),
    profileText: profileParts.join('\n')
  };
}

async function enrichLeadProfile({ linkedinUrl = '', email = '' }, opts = {}) {
  const status = getEnrichmentStatus();
  if (!status.configured) return null;
  if (status.apolloConfigured) {
    return enrichWithApollo(linkedinUrl, email, opts);
  }
  if (status.pdlConfigured) {
    return enrichWithPdl(linkedinUrl, email, opts);
  }
  return null;
}

module.exports = {
  getEnrichmentStatus,
  enrichWithApollo,
  enrichWithPdl,
  enrichLeadProfile
};
