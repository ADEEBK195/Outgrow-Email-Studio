'use strict';

const SEGMENTS = {
  'US real estate': {
    id: 'US real estate',
    friction: 'Listing-site and website inquiries, agent lead assignment, after-hours response, showing follow-ups, CRM updates, duplicate leads.',
    defaultVoice: 'Jay Kumar',
    defaultHypothesis: 'Listing-site and website inquiries may rely on manual assignment before agent follow-up and CRM updates.'
  },
  'US general / specialty contractors': {
    id: 'US general / specialty contractors',
    friction: 'Web/phone/email project inquiries, lead qualification, estimating handoff, bid/quote follow-up, change-order routing.',
    defaultVoice: 'Jay Kumar',
    defaultHypothesis: 'Inbound project inquiries across website, phone, and email may rely on manual coordination before estimating and bid follow-up.'
  },
  'US B2B distribution': {
    id: 'US B2B distribution',
    friction: 'Quote requests, SKU/stock checks, manual entry of emailed POs, repeat-order follow-ups, delivery updates across sales and warehouse.',
    defaultVoice: 'Jay Kumar',
    defaultHypothesis: 'Quote requests, stock checks, and repeat-order updates may rely on manual chasing across sales, warehouse, and customer service.'
  },
  'US health & fitness': {
    id: 'US health & fitness',
    friction: 'Web/social/phone lead inquiries, trial/consultation booking, no-show follow-ups, membership renewals, front-desk chasing across DMs and spreadsheets.',
    defaultVoice: 'Jay Kumar',
    defaultHypothesis: 'New trial inquiries, no-shows, and renewals may rely on manual front-desk follow-up across calls, DMs, and spreadsheets.'
  },
  'US other / low-tech services': {
    id: 'US other / low-tech services',
    friction: 'Inquiries scattered across phone, email, forms, and messaging; manual quoting/scheduling; status updates tracked in spreadsheets.',
    defaultVoice: 'Jay Kumar',
    defaultHypothesis: 'Inbound requests, scheduling or quoting, and follow-ups may rely on manual chasing across phone, email, and spreadsheets.'
  }
};

const INITIAL_PROOFS = [
  {
    id: 'bigdeal-ai',
    name: 'BigDeal AI property agent (non-US)',
    segment: 'US real estate',
    evidence: '30 tools in the agent; max 8 steps per run; explicit stop/approval before payment, client message, or record deletion.',
    safeWording: 'An agent can have bounded tools and clear stop points before sensitive actions run.',
    verificationNeeded: 'Confirm geography and written client permission before naming.',
    approved: false,
    approvedBy: '',
    approvedDate: ''
  },
  {
    id: 'treasures-hub',
    name: 'Treasures inquiry hub (Dubai — non-US)',
    segment: 'US general / specialty contractors',
    evidence: 'One inbox, duplicate checks, deal board and audit log. First deploy cycle 6 days; 215/215 tests passed.',
    safeWording: 'Centralized intake with duplicate checks, a deal board, and an audit log.',
    verificationNeeded: 'Dubai contracting project, not a US deployment. Written permission required before naming.',
    approved: false,
    approvedBy: '',
    approvedDate: ''
  },
  {
    id: 'treasures-data-audit',
    name: 'Treasures contact data audit (non-US)',
    segment: 'US general / specialty contractors',
    evidence: '229,314 contact records reviewed; 193,771 retained against audit criteria.',
    safeWording: 'Prior non-US data cleanup example retained only records meeting agreed criteria.',
    verificationNeeded: 'Confirm source, criteria, geography, and permission before citing.',
    approved: false,
    approvedBy: '',
    approvedDate: ''
  },
  {
    id: 'treasures-channels',
    name: 'Treasures channel rollout (Dubai — non-US)',
    segment: 'US general / specialty contractors',
    evidence: 'Website forms and manual entry fed the workflow; Meta and WhatsApp were staged next.',
    safeWording: 'Staged rollout starting from website forms and manual entry.',
    verificationNeeded: 'Recheck live system status and written permission before citing.',
    approved: false,
    approvedBy: '',
    approvedDate: ''
  },
  {
    id: 'toros-dist',
    name: 'Toros Distribution (non-US)',
    segment: 'US B2B distribution',
    evidence: 'Distribution project referenced in campaign brief; no approved numeric outcome supplied.',
    safeWording: 'Describe workflow controls only without attaching unverified numbers.',
    verificationNeeded: 'Confirm geography, founder quote, attribution, and written permission.',
    approved: false,
    approvedBy: '',
    approvedDate: ''
  },
  {
    id: 'kefey-ops',
    name: 'Kefey (non-US)',
    segment: 'US other / low-tech services',
    evidence: 'Prior non-US project referenced in campaign brief; written permission not recorded.',
    safeWording: 'Keep anonymized unless written client approval is toggled on.',
    verificationNeeded: 'Verify geography, approved wording, and written permission.',
    approved: false,
    approvedBy: '',
    approvedDate: ''
  }
];

module.exports = { SEGMENTS, INITIAL_PROOFS };
