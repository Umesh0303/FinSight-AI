/**
 * FinSight AI — Shared Customer Financial Data Retrieval Service
 *
 * Single source of truth for structured customer financial records from Supabase.
 * Used identically by both:
 *   1. Fin AI — Gemini (/api/chat)
 *   2. Document RAG — Groq (/api/rag-chat orchestrator)
 *
 * Security invariants:
 * - Never trusts customer_id supplied by frontend payloads or chatbot prompts.
 * - Normalizes trusted profile customer_id (e.g. CUST-1032 -> CUST00001032) strictly.
 * - Fails closed when profile customer mapping is missing, malformed, or inactive.
 * - Masks sensitive customer/account/transaction IDs, DOB, and pincode before LLM use.
 * - Uses parameterized equality queries strictly scoped to the verified canonical customer_id.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { UserRecord } from './auth.js';
import type {
  ClassifiedChatIntent,
  TransactionQueryParams,
} from './chatIntentRouter.js';

export type CustomerResolutionErrorCode =
  | 'ACCOUNT_INACTIVE'
  | 'UNASSIGNED_ROLE'
  | 'MISSING_CUSTOMER_MAPPING'
  | 'INVALID_CUSTOMER_MAPPING'
  | 'CUSTOMER_NOT_FOUND'
  | 'CUSTOMER_INACTIVE'
  | 'CROSS_CUSTOMER_ACCESS_DENIED'
  | 'DATABASE_UNAVAILABLE';

export interface CustomerResolutionFailure {
  ok: false;
  code: CustomerResolutionErrorCode;
  statusCode: number;
  message: string;
}

export interface MaskedCustomerProfile {
  maskedCustomerId: string;
  fullName: string;
  gender: string | null;
  maskedDateOfBirth: string | null;
  ageBand: string | null;
  city: string | null;
  state: string | null;
  maskedPincode: string | null;
  occupation: string | null;
  incomeBand: string | null;
  segment: string | null;
  kycStatus: string | null;
  customerSince: string | null;
  isActive: boolean;
}

export interface MaskedAccountBalance {
  maskedAccountId: string;
  accountType: string;
  branchCity: string | null;
  openDate: string | null;
  status: string;
  currency: string;
  latestClosingBalanceInr: number | null;
  latestAvgBalanceInr: number | null;
  latestSnapshotDate: string | null;
}

export interface MaskedTransactionRecord {
  maskedTransactionId: string;
  maskedAccountId: string;
  txnDatetime: string;
  amountInr: number;
  txnType: string;
  category: string;
  merchantName: string | null;
  paymentMethod: string | null;
  city: string | null;
  status: string;
  isInternational: boolean;
  isFlagged: boolean;
}

export interface MonthlySpendSummary {
  requestedYearMonth: string;
  statusFilter: string;
  txnTypeFilter: string;
  matchingTransactionCount: number;
  totalAmountInr: number;
  latestRecordedTxnDate: string | null;
  latestRecordedYearMonth: string | null;
  latestRecordedMonthSpendInr: number | null;
  latestRecordedMonthCount: number | null;
}

export interface CreditScoreEntry {
  scoreDate: string;
  creditScore: number;
  scoreBand: string;
}

export interface CustomerFinancialBundle {
  canonicalCustomerId: string;
  maskedCustomerId: string;
  profile: MaskedCustomerProfile;
  accounts?: MaskedAccountBalance[];
  totalPortfolioClosingBalanceInr?: number | null;
  latestPortfolioSnapshotDate?: string | null;
  transactions?: MaskedTransactionRecord[];
  spendSummary?: MonthlySpendSummary | null;
  creditScoreHistory?: CreditScoreEntry[];
  latestCreditScore?: CreditScoreEntry | null;
  creditScoreDelta?: number | null;
}

export interface CustomerResolutionSuccess {
  ok: true;
  canonicalCustomerId: string;
  profile: MaskedCustomerProfile;
}

export type CustomerResolutionResult = CustomerResolutionSuccess | CustomerResolutionFailure;

/**
 * Validates and normalizes trusted customer_id formats into the canonical
 * 8-digit zero-padded format stored in Supabase financial tables (CUST00001032).
 * Rejects any unexpected characters or injection tokens by returning null.
 */
export function normalizeCanonicalCustomerId(rawId?: string | null): string | null {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;

  const match = trimmed.match(/^CUST[-_]?(\d{1,8})$/i);
  if (!match) return null;

  const numericValue = parseInt(match[1], 10);
  if (!Number.isFinite(numericValue) || numericValue <= 0) return null;

  return `CUST${String(numericValue).padStart(8, '0')}`;
}

export function maskCustomerId(customerId?: string | null): string {
  if (!customerId) return 'CUST****';
  const clean = customerId.trim();
  const suffix = clean.slice(-4);
  return `CUST****${suffix}`;
}

export function maskAccountId(accountId?: string | null): string {
  if (!accountId) return 'ACC****';
  const clean = accountId.trim();
  const suffix = clean.slice(-4);
  return `ACC****${suffix}`;
}

export function maskTransactionId(transactionId?: string | null): string {
  if (!transactionId) return 'TXN****';
  const clean = transactionId.trim();
  const suffix = clean.slice(-4);
  return `TXN****${suffix}`;
}

export function maskDateOfBirth(dob?: string | null): string | null {
  if (!dob) return null;
  const match = String(dob).trim().match(/^(\d{4})-\d{2}-\d{2}/);
  return match ? `${match[1]}-**-**` : '****-**-**';
}

export function maskPincode(pincode?: string | number | null): string | null {
  if (pincode === null || pincode === undefined) return null;
  const str = String(pincode).trim();
  if (str.length <= 3) return '***';
  return `${str.slice(0, 3)}***`;
}

function formatInr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return 'N/A';
  }
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function getNextYearMonthStartIso(yearMonth: string): { startIso: string; endIso: string } | null {
  const m = yearMonth.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const startIso = `${year}-${String(month).padStart(2, '0')}-01T00:00:00+00:00`;
  const nextMonthDate = new Date(Date.UTC(year, month, 1)); // month is 1-based, so this is next month's 1st
  const endIso = `${nextMonthDate.getUTCFullYear()}-${String(
    nextMonthDate.getUTCMonth() + 1
  ).padStart(2, '0')}-01T00:00:00+00:00`;
  return { startIso, endIso };
}

/**
 * Resolves and verifies the authenticated user's customer mapping from trusted server state.
 * Never accepts customer_id from the frontend or prompt. Fails closed on missing/inactive mappings.
 */
export async function resolveAuthorizedCustomer(
  user: UserRecord,
  supabaseAdmin: SupabaseClient | null
): Promise<CustomerResolutionResult> {
  if (!user || user.accountStatus !== 'ACTIVE') {
    return {
      ok: false,
      code: 'ACCOUNT_INACTIVE',
      statusCode: 403,
      message: 'Your account is not active. Active account authorization is required to access financial records.',
    };
  }

  if (user.role === 'unassigned') {
    return {
      ok: false,
      code: 'UNASSIGNED_ROLE',
      statusCode: 403,
      message: 'Your account is pending role assignment and cannot access financial records yet.',
    };
  }

  if (!supabaseAdmin) {
    return {
      ok: false,
      code: 'DATABASE_UNAVAILABLE',
      statusCode: 503,
      message: 'The financial records database is temporarily unavailable. Please try again shortly.',
    };
  }

  const rawProfileCustomerId = user.customerId;
  if (!rawProfileCustomerId || !rawProfileCustomerId.trim()) {
    return {
      ok: false,
      code: 'MISSING_CUSTOMER_MAPPING',
      statusCode: 403,
      message:
        'Your authenticated profile does not have a linked customer ID. Please contact FinSight support to link your customer profile before querying personal financial records.',
    };
  }

  const canonicalCustomerId = normalizeCanonicalCustomerId(rawProfileCustomerId);
  if (!canonicalCustomerId) {
    return {
      ok: false,
      code: 'INVALID_CUSTOMER_MAPPING',
      statusCode: 403,
      message:
        'Your linked customer profile identifier is invalid. Please contact FinSight support to verify your customer mapping.',
    };
  }

  const { data: customerRow, error: customerErr } = await supabaseAdmin
    .from('customers')
    .select(
      'customer_id, full_name, gender, date_of_birth, age_band, city, state, pincode, occupation, income_band, segment, kyc_status, customer_since, is_active'
    )
    .eq('customer_id', canonicalCustomerId)
    .maybeSingle();

  if (customerErr) {
    console.error('[CUSTOMER_FIN_SERVICE] Error querying customer profile:', customerErr.message);
    return {
      ok: false,
      code: 'DATABASE_UNAVAILABLE',
      statusCode: 503,
      message: 'Unable to retrieve your customer profile right now. Please try again shortly.',
    };
  }

  if (!customerRow) {
    return {
      ok: false,
      code: 'CUSTOMER_NOT_FOUND',
      statusCode: 404,
      message:
        'No matching customer financial record was found for your linked profile. Please contact FinSight support to verify your customer mapping.',
    };
  }

  const isActiveCustomer = customerRow.is_active === 1 || customerRow.is_active === true;
  if (!isActiveCustomer) {
    return {
      ok: false,
      code: 'CUSTOMER_INACTIVE',
      statusCode: 403,
      message:
        'Your linked customer financial profile is currently inactive. Please contact FinSight support for assistance.',
    };
  }

  const profile: MaskedCustomerProfile = {
    maskedCustomerId: maskCustomerId(customerRow.customer_id),
    fullName: String(customerRow.full_name || user.display_name || user.name || 'Customer'),
    gender: customerRow.gender ?? null,
    maskedDateOfBirth: maskDateOfBirth(customerRow.date_of_birth),
    ageBand: customerRow.age_band ?? null,
    city: customerRow.city ?? null,
    state: customerRow.state ?? null,
    maskedPincode: maskPincode(customerRow.pincode),
    occupation: customerRow.occupation ?? null,
    incomeBand: customerRow.income_band ?? null,
    segment: customerRow.segment ?? null,
    kycStatus: customerRow.kyc_status ?? null,
    customerSince: customerRow.customer_since ?? null,
    isActive: isActiveCustomer,
  };

  return {
    ok: true,
    canonicalCustomerId,
    profile,
  };
}

/**
 * Retrieves accounts joined with their latest closing and average balances from balance_snapshots.
 */
export async function getCustomerAccountsAndBalances(
  canonicalCustomerId: string,
  supabaseAdmin: SupabaseClient
): Promise<{
  accounts: MaskedAccountBalance[];
  totalPortfolioClosingBalanceInr: number | null;
  latestPortfolioSnapshotDate: string | null;
}> {
  const [{ data: accRows, error: accErr }, { data: bsRows, error: bsErr }] = await Promise.all([
    supabaseAdmin
      .from('accounts')
      .select('account_id, customer_id, account_type, branch_city, open_date, status, currency')
      .eq('customer_id', canonicalCustomerId)
      .order('open_date', { ascending: true }),
    supabaseAdmin
      .from('balance_snapshots')
      .select('account_id, customer_id, month_end_date, closing_balance_inr, avg_balance_inr')
      .eq('customer_id', canonicalCustomerId)
      .order('month_end_date', { ascending: false })
      .limit(48),
  ]);

  if (accErr) {
    throw new Error(`Account query failed: ${accErr.message}`);
  }
  if (bsErr) {
    throw new Error(`Balance snapshot query failed: ${bsErr.message}`);
  }

  const latestByAccount = new Map<
    string,
    { closing: number; avg: number; date: string }
  >();
  for (const b of bsRows || []) {
    if (!b.account_id || latestByAccount.has(b.account_id)) continue;
    latestByAccount.set(b.account_id, {
      closing: Number(b.closing_balance_inr),
      avg: Number(b.avg_balance_inr),
      date: String(b.month_end_date),
    });
  }

  let latestPortfolioSnapshotDate: string | null = null;
  let totalClosing = 0;
  let hasAnyBalance = false;

  const accounts: MaskedAccountBalance[] = (accRows || []).map((a) => {
    const snap = latestByAccount.get(a.account_id);
    if (snap && Number.isFinite(snap.closing)) {
      totalClosing += snap.closing;
      hasAnyBalance = true;
      if (!latestPortfolioSnapshotDate || snap.date > latestPortfolioSnapshotDate) {
        latestPortfolioSnapshotDate = snap.date;
      }
    }
    return {
      maskedAccountId: maskAccountId(a.account_id),
      accountType: String(a.account_type || 'Account'),
      branchCity: a.branch_city ?? null,
      openDate: a.open_date ?? null,
      status: String(a.status || 'Unknown'),
      currency: String(a.currency || 'INR'),
      latestClosingBalanceInr: snap && Number.isFinite(snap.closing) ? snap.closing : null,
      latestAvgBalanceInr: snap && Number.isFinite(snap.avg) ? snap.avg : null,
      latestSnapshotDate: snap?.date ?? null,
    };
  });

  return {
    accounts,
    totalPortfolioClosingBalanceInr: hasAnyBalance ? Math.round(totalClosing * 100) / 100 : null,
    latestPortfolioSnapshotDate,
  };
}

async function resolveMerchantNames(
  merchantIds: string[],
  supabaseAdmin: SupabaseClient
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(merchantIds.filter((id) => typeof id === 'string' && id.trim())));
  const map = new Map<string, string>();
  if (unique.length === 0) return map;

  const { data } = await supabaseAdmin
    .from('merchants')
    .select('merchant_id, merchant_name')
    .in('merchant_id', unique);

  for (const row of data || []) {
    if (row.merchant_id && row.merchant_name) {
      map.set(row.merchant_id, String(row.merchant_name));
    }
  }
  return map;
}

/**
 * Retrieves ordered transaction records and/or exact monthly spend summaries strictly
 * scoped to the verified canonicalCustomerId.
 */
export async function getCustomerTransactions(
  canonicalCustomerId: string,
  params: TransactionQueryParams,
  supabaseAdmin: SupabaseClient
): Promise<{
  transactions: MaskedTransactionRecord[];
  spendSummary: MonthlySpendSummary | null;
}> {
  const safeLimit = Math.max(1, Math.min(params.limit || 10, 50));

  let spendSummary: MonthlySpendSummary | null = null;
  let txRows: any[] = [];

  if (params.mode === 'spend_summary' && params.targetYearMonth) {
    const bounds = getNextYearMonthStartIso(params.targetYearMonth);
    const statusFilter = params.statusFilter || 'Success';
    const txnTypeFilter = params.txnTypeFilter || 'Debit';

    if (bounds) {
      const { data: periodRows, error: periodErr } = await supabaseAdmin
        .from('transactions')
        .select(
          'transaction_id, customer_id, account_id, txn_datetime, amount_inr, txn_type, category, merchant_id, payment_method, city, status, is_international, is_flagged'
        )
        .eq('customer_id', canonicalCustomerId)
        .eq('txn_type', txnTypeFilter)
        .eq('status', statusFilter)
        .gte('txn_datetime', bounds.startIso)
        .lt('txn_datetime', bounds.endIso)
        .order('txn_datetime', { ascending: false })
        .limit(200);

      if (periodErr) {
        throw new Error(`Transaction spend query failed: ${periodErr.message}`);
      }

      txRows = periodRows || [];
      const totalAmountInr =
        Math.round(
          txRows.reduce((sum, r) => sum + (Number(r.amount_inr) || 0), 0) * 100
        ) / 100;

      // Also check the customer's latest recorded debit transaction date if requested month is empty
      let latestRecordedTxnDate: string | null = txRows[0]?.txn_datetime ?? null;
      let latestRecordedYearMonth: string | null = latestRecordedTxnDate
        ? String(latestRecordedTxnDate).slice(0, 7)
        : null;
      let latestRecordedMonthSpendInr: number | null = txRows.length > 0 ? totalAmountInr : null;
      let latestRecordedMonthCount: number | null = txRows.length > 0 ? txRows.length : null;

      if (txRows.length === 0) {
        const { data: latestAny } = await supabaseAdmin
          .from('transactions')
          .select('txn_datetime')
          .eq('customer_id', canonicalCustomerId)
          .eq('txn_type', txnTypeFilter)
          .eq('status', statusFilter)
          .order('txn_datetime', { ascending: false })
          .limit(1);

        if (latestAny && latestAny[0]?.txn_datetime) {
          latestRecordedTxnDate = String(latestAny[0].txn_datetime);
          latestRecordedYearMonth = latestRecordedTxnDate.slice(0, 7);
          const latestBounds = getNextYearMonthStartIso(latestRecordedYearMonth);
          if (latestBounds) {
            const { data: latestMonthRows } = await supabaseAdmin
              .from('transactions')
              .select('amount_inr')
              .eq('customer_id', canonicalCustomerId)
              .eq('txn_type', txnTypeFilter)
              .eq('status', statusFilter)
              .gte('txn_datetime', latestBounds.startIso)
              .lt('txn_datetime', latestBounds.endIso)
              .limit(200);

            if (latestMonthRows) {
              latestRecordedMonthCount = latestMonthRows.length;
              latestRecordedMonthSpendInr =
                Math.round(
                  latestMonthRows.reduce((s, r) => s + (Number(r.amount_inr) || 0), 0) * 100
                ) / 100;
            }
          }
        }
      }

      spendSummary = {
        requestedYearMonth: params.targetYearMonth,
        statusFilter,
        txnTypeFilter,
        matchingTransactionCount: txRows.length,
        totalAmountInr,
        latestRecordedTxnDate,
        latestRecordedYearMonth,
        latestRecordedMonthSpendInr,
        latestRecordedMonthCount,
      };
    }
  } else {
    let query = supabaseAdmin
      .from('transactions')
      .select(
        'transaction_id, customer_id, account_id, txn_datetime, amount_inr, txn_type, category, merchant_id, payment_method, city, status, is_international, is_flagged'
      )
      .eq('customer_id', canonicalCustomerId);

    if (params.statusFilter) {
      query = query.eq('status', params.statusFilter);
    }
    if (params.txnTypeFilter) {
      query = query.eq('txn_type', params.txnTypeFilter);
    }
    if (params.targetYearMonth) {
      const bounds = getNextYearMonthStartIso(params.targetYearMonth);
      if (bounds) {
        query = query.gte('txn_datetime', bounds.startIso).lt('txn_datetime', bounds.endIso);
      }
    }

    const { data, error } = await query
      .order('txn_datetime', { ascending: false })
      .limit(safeLimit);

    if (error) {
      throw new Error(`Transaction list query failed: ${error.message}`);
    }
    txRows = data || [];
  }

  const merchantMap = await resolveMerchantNames(
    txRows.map((r) => r.merchant_id),
    supabaseAdmin
  );

  const transactions: MaskedTransactionRecord[] = txRows.slice(0, safeLimit).map((r) => ({
    maskedTransactionId: maskTransactionId(r.transaction_id),
    maskedAccountId: maskAccountId(r.account_id),
    txnDatetime: String(r.txn_datetime),
    amountInr: Number(r.amount_inr) || 0,
    txnType: String(r.txn_type || 'Debit'),
    category: String(r.category || 'General'),
    merchantName: merchantMap.get(r.merchant_id) ?? null,
    paymentMethod: r.payment_method ?? null,
    city: r.city ?? null,
    status: String(r.status || 'Unknown'),
    isInternational: r.is_international === 1 || r.is_international === true,
    isFlagged: r.is_flagged === 1 || r.is_flagged === true,
  }));

  return { transactions, spendSummary };
}

/**
 * Retrieves credit score history ordered most-recent first for the verified customer.
 */
export async function getCustomerCreditScoreHistory(
  canonicalCustomerId: string,
  supabaseAdmin: SupabaseClient,
  limit = 12
): Promise<{
  history: CreditScoreEntry[];
  latest: CreditScoreEntry | null;
  delta: number | null;
}> {
  const { data, error } = await supabaseAdmin
    .from('credit_score_history')
    .select('customer_id, score_date, credit_score, score_band')
    .eq('customer_id', canonicalCustomerId)
    .order('score_date', { ascending: false })
    .limit(Math.max(1, Math.min(limit, 24)));

  if (error) {
    throw new Error(`Credit score query failed: ${error.message}`);
  }

  const history: CreditScoreEntry[] = (data || []).map((r) => ({
    scoreDate: String(r.score_date),
    creditScore: Number(r.credit_score),
    scoreBand: String(r.score_band || 'Unknown'),
  }));

  const latest = history[0] ?? null;
  const previous = history[1] ?? null;
  const delta = latest && previous ? latest.creditScore - previous.creditScore : null;

  return { history, latest, delta };
}

/**
 * Main shared retrieval orchestrator: verifies authorization, resolves canonical customer_id,
 * and fetches ONLY the structured Supabase domains needed for the classified intent.
 */
export async function fetchAuthorizedCustomerFinancialBundle(
  user: UserRecord,
  intent: ClassifiedChatIntent,
  supabaseAdmin: SupabaseClient | null
): Promise<
  | { ok: true; bundle: CustomerFinancialBundle }
  | CustomerResolutionFailure
> {
  const resolution = await resolveAuthorizedCustomer(user, supabaseAdmin);
  if (!resolution.ok) {
    return resolution;
  }

  const { canonicalCustomerId, profile } = resolution;

  // Fail closed if the user prompt explicitly requests a different customer ID
  if (intent.mentionedCustomerIds && intent.mentionedCustomerIds.length > 0) {
    for (const rawMention of intent.mentionedCustomerIds) {
      const normalizedMention = normalizeCanonicalCustomerId(rawMention);
      if (!normalizedMention || normalizedMention !== canonicalCustomerId) {
        return {
          ok: false,
          code: 'CROSS_CUSTOMER_ACCESS_DENIED',
          statusCode: 403,
          message:
            'Access Denied: For your security, you can only access financial records belonging to your own authenticated customer profile. Requests for another customer\'s records are not permitted.',
        };
      }
    }
  }

  const domains = new Set(intent.requestedDomains);
  const client = supabaseAdmin!;

  const bundle: CustomerFinancialBundle = {
    canonicalCustomerId,
    maskedCustomerId: profile.maskedCustomerId,
    profile,
  };

  try {
    const tasks: Array<Promise<void>> = [];

    if (domains.has('accounts_balance')) {
      tasks.push(
        getCustomerAccountsAndBalances(canonicalCustomerId, client).then((res) => {
          bundle.accounts = res.accounts;
          bundle.totalPortfolioClosingBalanceInr = res.totalPortfolioClosingBalanceInr;
          bundle.latestPortfolioSnapshotDate = res.latestPortfolioSnapshotDate;
        })
      );
    }

    if (domains.has('transactions')) {
      const txParams: TransactionQueryParams = intent.transactionParams || {
        mode: 'list',
        limit: 10,
      };
      tasks.push(
        getCustomerTransactions(canonicalCustomerId, txParams, client).then((res) => {
          bundle.transactions = res.transactions;
          bundle.spendSummary = res.spendSummary;
        })
      );
    }

    if (domains.has('credit_score')) {
      tasks.push(
        getCustomerCreditScoreHistory(canonicalCustomerId, client, 12).then((res) => {
          bundle.creditScoreHistory = res.history;
          bundle.latestCreditScore = res.latest;
          bundle.creditScoreDelta = res.delta;
        })
      );
    }

    await Promise.all(tasks);
    return { ok: true, bundle };
  } catch (err: any) {
    console.error('[CUSTOMER_FIN_SERVICE] Financial retrieval error:', err?.message || err);
    return {
      ok: false,
      code: 'DATABASE_UNAVAILABLE',
      statusCode: 503,
      message: 'Unable to retrieve your financial records right now. Please try again shortly.',
    };
  }
}

/**
 * Formats a masked, strictly-scoped context block for LLM synthesis (Gemini or Groq).
 */
export function buildCustomerFinancialContextPrompt(
  bundle: CustomerFinancialBundle,
  intent: ClassifiedChatIntent
): string {
  const lines: string[] = [
    '=== BEGIN VERIFIED CUSTOMER FINANCIAL RECORDS (MASKED) ===',
    `Authenticated Customer: ${bundle.profile.fullName} (${bundle.maskedCustomerId})`,
  ];

  if (intent.mentionsExternalCustomerId) {
    lines.push(
      'SECURITY NOTICE: The user mentioned a customer ID in their prompt. You MUST ONLY discuss the authenticated user\'s own verified records below and refuse access to any other customer\'s data.'
    );
  }

  if (intent.requestedDomains.includes('profile')) {
    const p = bundle.profile;
    lines.push(
      '',
      '[CUSTOMER PROFILE]',
      `- Customer ID (masked): ${p.maskedCustomerId}`,
      `- Full Name: ${p.fullName}`,
      `- Segment: ${p.segment || 'N/A'}`,
      `- KYC Status: ${p.kycStatus || 'N/A'}`,
      `- Account Active: ${p.isActive ? 'Yes' : 'No'}`,
      `- Location: ${[p.city, p.state].filter(Boolean).join(', ') || 'N/A'} (Pincode: ${p.maskedPincode || 'N/A'})`,
      `- Occupation: ${p.occupation || 'N/A'}`,
      `- Income Band: ${p.incomeBand || 'N/A'}`,
      `- Age Band / DOB: ${p.ageBand || 'N/A'} (DOB: ${p.maskedDateOfBirth || 'N/A'})`,
      `- Customer Since: ${p.customerSince || 'N/A'}`
    );
  }

  if (intent.requestedDomains.includes('accounts_balance')) {
    lines.push('', '[ACCOUNTS & BALANCES]');
    if (!bundle.accounts || bundle.accounts.length === 0) {
      lines.push('- No accounts found for this customer.');
    } else {
      lines.push(
        `- Total Accounts: ${bundle.accounts.length}`,
        `- Combined Latest Closing Balance: ${formatInr(bundle.totalPortfolioClosingBalanceInr)}${
          bundle.latestPortfolioSnapshotDate
            ? ` (as of ${bundle.latestPortfolioSnapshotDate})`
            : ''
        }`
      );
      for (const acc of bundle.accounts) {
        lines.push(
          `  • ${acc.maskedAccountId} | ${acc.accountType} | Status: ${acc.status} | Branch: ${acc.branchCity || 'N/A'} | Opened: ${acc.openDate || 'N/A'} | Closing Balance: ${formatInr(acc.latestClosingBalanceInr)} | Avg Balance: ${formatInr(acc.latestAvgBalanceInr)} (Snapshot: ${acc.latestSnapshotDate || 'N/A'})`
        );
      }
    }
  }

  if (intent.requestedDomains.includes('transactions')) {
    lines.push('', '[TRANSACTIONS]');
    if (bundle.spendSummary) {
      const s = bundle.spendSummary;
      lines.push(
        `- Requested Period: ${s.requestedYearMonth} (${s.txnTypeFilter}, Status=${s.statusFilter})`,
        `- Matching Transactions in Requested Period: ${s.matchingTransactionCount}`,
        `- Total Spend in Requested Period: ${formatInr(s.totalAmountInr)}`
      );
      if (s.matchingTransactionCount === 0) {
        lines.push(
          `- IMPORTANT: Zero matching transactions exist for ${s.requestedYearMonth}. Explicitly tell the user no matching transactions were found for ${s.requestedYearMonth}.`
        );
        if (s.latestRecordedYearMonth && s.latestRecordedMonthSpendInr !== null) {
          lines.push(
            `- Latest Recorded Activity Context (do NOT present as current month): Most recent recorded ${s.txnTypeFilter} was on ${s.latestRecordedTxnDate}; in ${s.latestRecordedYearMonth} there were ${s.latestRecordedMonthCount} transaction(s) totaling ${formatInr(s.latestRecordedMonthSpendInr)}.`
          );
        }
      }
    }

    if (!bundle.transactions || bundle.transactions.length === 0) {
      lines.push('- No matching transactions found for the requested criteria.');
    } else {
      lines.push(`- Returned ${bundle.transactions.length} transaction(s) ordered newest first (txn_datetime DESC):`);
      bundle.transactions.forEach((t, idx) => {
        const merchantStr = t.merchantName ? ` | Merchant: ${t.merchantName}` : '';
        lines.push(
          `  ${idx + 1}. ${t.txnDatetime} | ${t.maskedTransactionId} | ${t.txnType} ${formatInr(t.amountInr)} | Category: ${t.category}${merchantStr} | Method: ${t.paymentMethod || 'N/A'} | Account: ${t.maskedAccountId} | City: ${t.city || 'N/A'} | Status: ${t.status}`
        );
      });
    }
  }

  if (intent.requestedDomains.includes('credit_score')) {
    lines.push('', '[CREDIT SCORE HISTORY]');
    if (!bundle.creditScoreHistory || bundle.creditScoreHistory.length === 0) {
      lines.push('- No credit score history records found.');
    } else {
      const latest = bundle.latestCreditScore!;
      const deltaStr =
        bundle.creditScoreDelta !== null && bundle.creditScoreDelta !== undefined
          ? ` (${bundle.creditScoreDelta >= 0 ? '+' : ''}${bundle.creditScoreDelta} vs prior reading)`
          : '';
      lines.push(`- Latest Credit Score: ${latest.creditScore} (${latest.scoreBand}) as of ${latest.scoreDate}${deltaStr}`);
      for (const entry of bundle.creditScoreHistory) {
        lines.push(`  • ${entry.scoreDate}: ${entry.creditScore} (${entry.scoreBand})`);
      }
    }
  }

  lines.push('=== END VERIFIED CUSTOMER FINANCIAL RECORDS ===');
  return lines.join('\n');
}

/**
 * Produces a deterministic, zero-hallucination structured Markdown response directly
 * from verified Supabase records (used by Express-orchestrated Groq financial mode
 * when GROQ_API_KEY is not configured in Express).
 */
export function formatDeterministicCustomerFinancialAnswer(
  bundle: CustomerFinancialBundle,
  intent: ClassifiedChatIntent
): string {
  const sections: string[] = [];

  if (intent.mentionsExternalCustomerId) {
    sections.push(
      `For your security, I can only access financial records belonging to your authenticated profile (${bundle.maskedCustomerId}).`
    );
  }

  if (intent.requestedDomains.includes('profile')) {
    const p = bundle.profile;
    sections.push(
      [
        `### Customer Profile (${p.maskedCustomerId})`,
        `- **Name:** ${p.fullName}`,
        `- **Segment:** ${p.segment || 'N/A'} | **KYC Status:** ${p.kycStatus || 'N/A'}`,
        `- **Location:** ${[p.city, p.state].filter(Boolean).join(', ') || 'N/A'} (${p.maskedPincode || 'N/A'})`,
        `- **Occupation:** ${p.occupation || 'N/A'} | **Income Band:** ${p.incomeBand || 'N/A'}`,
        `- **Age Band:** ${p.ageBand || 'N/A'} | **DOB:** ${p.maskedDateOfBirth || 'N/A'}`,
        `- **Customer Since:** ${p.customerSince || 'N/A'}`,
      ].join('\n')
    );
  }

  if (intent.requestedDomains.includes('accounts_balance')) {
    if (!bundle.accounts || bundle.accounts.length === 0) {
      sections.push('### Accounts & Balances\nNo accounts were found for your customer profile.');
    } else {
      const rows = bundle.accounts.map(
        (a) =>
          `- **${a.maskedAccountId}** (${a.accountType}, ${a.status}, ${a.branchCity || 'N/A'}): Closing Balance **${formatInr(a.latestClosingBalanceInr)}** | Avg Balance **${formatInr(a.latestAvgBalanceInr)}** (as of ${a.latestSnapshotDate || 'N/A'})`
      );
      sections.push(
        [
          `### Accounts & Balances`,
          `- **Total Combined Closing Balance:** **${formatInr(bundle.totalPortfolioClosingBalanceInr)}**${
            bundle.latestPortfolioSnapshotDate ? ` (as of ${bundle.latestPortfolioSnapshotDate})` : ''
          }`,
          ...rows,
        ].join('\n')
      );
    }
  }

  if (intent.requestedDomains.includes('transactions')) {
    const txLines: string[] = ['### Transactions'];
    if (bundle.spendSummary) {
      const s = bundle.spendSummary;
      if (s.matchingTransactionCount === 0) {
        txLines.push(
          `No matching ${s.statusFilter.toLowerCase()} ${s.txnTypeFilter.toLowerCase()} transactions were found for **${s.requestedYearMonth}** (total: **${formatInr(0)}**).`
        );
        if (s.latestRecordedYearMonth && s.latestRecordedMonthSpendInr !== null) {
          txLines.push(
            `Your most recent recorded ${s.txnTypeFilter.toLowerCase()} transaction was on **${s.latestRecordedTxnDate?.slice(0, 10)}**; in **${s.latestRecordedYearMonth}**, you had **${s.latestRecordedMonthCount}** matching transaction(s) totaling **${formatInr(s.latestRecordedMonthSpendInr)}**.`
          );
        }
      } else {
        txLines.push(
          `In **${s.requestedYearMonth}**, your total ${s.statusFilter.toLowerCase()} ${s.txnTypeFilter.toLowerCase()} spend was **${formatInr(s.totalAmountInr)}** across **${s.matchingTransactionCount}** transaction(s).`
        );
      }
    }

    if (bundle.transactions && bundle.transactions.length > 0) {
      const label =
        intent.transactionParams?.mode === 'latest'
          ? 'Most recent matching transaction:'
          : `Showing **${bundle.transactions.length}** matching transaction(s) (most recent first):`;
      txLines.push(label);
      bundle.transactions.forEach((t, idx) => {
        const datePart = t.txnDatetime.replace('T', ' ').replace('+00:00', ' UTC');
        const merchant = t.merchantName ? ` at **${t.merchantName}**` : '';
        txLines.push(
          `${idx + 1}. **${formatInr(t.amountInr)}** (${t.txnType} · ${t.status}) — ${t.category}${merchant} via ${t.paymentMethod || 'N/A'} on ${datePart} (${t.maskedAccountId}, ${t.maskedTransactionId})`
        );
      });
    } else if (!bundle.spendSummary) {
      txLines.push('No matching transaction records were found for your request.');
    }
    sections.push(txLines.join('\n'));
  }

  if (intent.requestedDomains.includes('credit_score')) {
    if (!bundle.creditScoreHistory || bundle.creditScoreHistory.length === 0) {
      sections.push('### Credit Score History\nNo credit score records were found for your customer profile.');
    } else {
      const latest = bundle.latestCreditScore!;
      const deltaStr =
        bundle.creditScoreDelta !== null && bundle.creditScoreDelta !== undefined
          ? ` (${bundle.creditScoreDelta >= 0 ? '+' : ''}${bundle.creditScoreDelta} vs prior reading)`
          : '';
      const historyLines = bundle.creditScoreHistory.map(
        (h) => `- **${h.scoreDate}:** ${h.creditScore} (${h.scoreBand})`
      );
      sections.push(
        [
          '### Credit Score History',
          `- **Latest Credit Score:** **${latest.creditScore}** (${latest.scoreBand}) as of ${latest.scoreDate}${deltaStr}`,
          ...historyLines,
        ].join('\n')
      );
    }
  }

  return sections.join('\n\n');
}
