export const CATEGORIES = Object.freeze([
  'Accounts',
  'Cards',
  'Payments & Transfers',
  'Digital Banking',
  'Fraud & Security',
  'Disputes & Chargebacks',
  'Loans & Mortgages',
  'Fees & Charges',
  'KYC & Compliance',
  'ATM & Branch',
  'Other',
]);

export const STATUSES = Object.freeze(['Open', 'In Progress', 'Resolved', 'Closed']);

// SLA label -> hours (informational only).
export const SLA_HOURS = Object.freeze({
  Critical: 4,
  High: 8,
  Medium: 24,
  Low: 72,
});

export const USERS = Object.freeze([
  Object.freeze({ id: 'u1', name: 'Alice Nguyen' }),
  Object.freeze({ id: 'u2', name: 'Bao Tran' }),
  Object.freeze({ id: 'u3', name: 'Chloe Lim' }),
  Object.freeze({ id: 'u4', name: 'Daniel Tan' }),
  Object.freeze({ id: 'u5', name: 'Elena Park' }),
]);

export const PAGE_SIZE = 20;
