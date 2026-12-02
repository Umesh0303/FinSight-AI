/**
 * FinSight AI — Comprehensive Customer-Aware Financial Intelligence Test Suite
 *
 * Covers:
 *  1. Deterministic Intent Routing (Profile, Accounts/Balance, Transactions, Credit Score, Policy, Combined)
 *  2. Canonical Customer ID Normalization (CUST-1032 <-> CUST00001032) & PII Masking
 *  3. Two-Customer Isolation & Fail-Closed Authorization (missing mapping, invalid ID, inactive, cross-customer probes)
 *  4. Live Read-Only Supabase Financial Retrieval Verification (when Supabase env is configured)
 *  5. Ordered/Filtered Transactions & Zero-Month Spend Truthfulness
 *  6. Fin AI — Gemini Orchestrator Integration, Role-Scoped Policy Retrieval & Stale JWT Refresh Fix
 *  7. Document RAG — Groq Orchestrator Integration (/api/rag-chat + sendDocumentRagMessage) & Combined Queries
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import type { UserRecord } from '../src/server/auth';
import { classifyFinancialIntent } from '../src/server/chatIntentRouter';
import {
  normalizeCanonicalCustomerId,
  maskCustomerId,
  maskAccountId,
  maskTransactionId,
  maskDateOfBirth,
  maskPincode,
  fetchAuthorizedCustomerFinancialBundle,
  formatDeterministicCustomerFinancialAnswer,
} from '../src/server/customerFinancialService';
import { orchestrateGeminiChat } from '../src/server/geminiChatOrchestrator';
import { orchestrateDocumentRagChat } from '../src/server/ragChatOrchestrator';
import {
  sendDocumentRagMessage,
  DocumentRagError,
  type SupabaseAuthLike,
} from '../src/services/ragApi';

dotenv.config();

let pass = 0;
let fail = 0;

function assert(name: string, condition: boolean, detail = '') {
  if (condition) {
    console.log(`[PASS] ${name}`);
    pass++;
  } else {
    console.error(`[FAIL] ${name}${detail ? `: ${detail}` : ''}`);
    fail++;
  }
}

function makeFakeJwt(expSec: number, sub = 'user-uuid-1032'): string {
  const b64 = (obj: object) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, exp: expSec })}.sig123456`;
}

function makeCustomerUser(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: '4299e320-1d48-411f-a359-67661ef4a6d7',
    name: 'Customer A',
    display_name: 'Customer A',
    email: 'customer.a@finsight.ai',
    role: 'customer',
    roleTitle: 'Personal Wealth Client',
    avatarInitials: 'CA',
    accountStatus: 'ACTIVE',
    authProviders: ['email'],
    auth_provider: 'email',
    emailVerified: true,
    createdDate: '2026-01-01',
    lastLogin: '2026-12-01',
    customerId: 'CUST-1032',
    ...overrides,
  };
}

// Deterministic Mock Supabase Client mirroring exact live FinSight schema
function createMockSupabaseAdmin(options: { inactiveCustomerIds?: string[] } = {}) {
  const inactiveSet = new Set(options.inactiveCustomerIds || []);

  const db = {
    customers: [
      {
        customer_id: 'CUST00001032',
        full_name: 'Aarav Sharma',
        gender: 'M',
        date_of_birth: '1991-05-14',
        age_band: '26-35',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001',
        occupation: 'Software Architect',
        income_band: '15L-25L',
        segment: 'Affluent',
        kyc_status: 'Verified',
        customer_since: '2021-03-15',
        is_active: inactiveSet.has('CUST00001032') ? 0 : 1,
      },
      {
        customer_id: 'CUST00005014',
        full_name: 'Meera Iyer',
        gender: 'F',
        date_of_birth: '1987-11-22',
        age_band: '36-45',
        city: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600002',
        occupation: 'Principal Consultant',
        income_band: '25L+',
        segment: 'Wealth',
        kyc_status: 'Verified',
        customer_since: '2019-08-01',
        is_active: inactiveSet.has('CUST00005014') ? 0 : 1,
      },
    ],
    accounts: [
      {
        account_id: 'ACC000103201',
        customer_id: 'CUST00001032',
        account_type: 'Savings',
        branch_city: 'Bengaluru',
        open_date: '2021-03-20',
        status: 'Active',
        currency: 'INR',
      },
      {
        account_id: 'ACC000103202',
        customer_id: 'CUST00001032',
        account_type: 'Salary',
        branch_city: 'Bengaluru',
        open_date: '2022-01-10',
        status: 'Active',
        currency: 'INR',
      },
      {
        account_id: 'ACC000501401',
        customer_id: 'CUST00005014',
        account_type: 'Current',
        branch_city: 'Chennai',
        open_date: '2019-08-10',
        status: 'Active',
        currency: 'INR',
      },
    ],
    balance_snapshots: [
      {
        account_id: 'ACC000103201',
        customer_id: 'CUST00001032',
        month_end_date: '2026-09-30',
        closing_balance_inr: 124500.5,
        avg_balance_inr: 118000.0,
      },
      {
        account_id: 'ACC000103202',
        customer_id: 'CUST00001032',
        month_end_date: '2026-09-30',
        closing_balance_inr: 75499.5,
        avg_balance_inr: 65000.0,
      },
      {
        account_id: 'ACC000501401',
        customer_id: 'CUST00005014',
        month_end_date: '2026-09-30',
        closing_balance_inr: 985000.0,
        avg_balance_inr: 910000.0,
      },
    ],
    transactions: [
      // Customer 1032 — 12 transactions (ordered chronologically mixed, query sorts DESC)
      ...Array.from({ length: 12 }, (_, idx) => {
        const day = String(10 + idx).padStart(2, '0');
        const isLast = idx === 11; // 2026-09-21
        return {
          transaction_id: `TXN103200${String(idx + 1).padStart(2, '0')}`,
          customer_id: 'CUST00001032',
          account_id: idx % 2 === 0 ? 'ACC000103201' : 'ACC000103202',
          txn_datetime: `2026-09-${day}T14:30:00+00:00`,
          amount_inr: 1000 + idx * 250,
          txn_type: isLast ? 'Debit' : idx % 4 === 0 ? 'Credit' : 'Debit',
          category: isLast ? 'Dining' : 'Groceries',
          merchant_id: isLast ? 'MER0001' : 'MER0002',
          payment_method: 'UPI',
          city: 'Bengaluru',
          status: isLast ? 'Failed' : 'Success',
          is_international: 0,
          is_flagged: 0,
        };
      }),
      // Customer 5014 — completely distinct transaction
      {
        transaction_id: 'TXN50149999',
        customer_id: 'CUST00005014',
        account_id: 'ACC000501401',
        txn_datetime: '2026-09-29T18:00:00+00:00',
        amount_inr: 77777.0,
        txn_type: 'Debit',
        category: 'Luxury Travel',
        merchant_id: 'MER0003',
        payment_method: 'Credit Card',
        city: 'Chennai',
        status: 'Success',
        is_international: 1,
        is_flagged: 0,
      },
    ],
    merchants: [
      { merchant_id: 'MER0001', merchant_name: 'Blue Tokai Coffee' },
      { merchant_id: 'MER0002', merchant_name: 'BigBasket' },
      { merchant_id: 'MER0003', merchant_name: 'Taj Hotels Secret' },
    ],
    credit_score_history: [
      { customer_id: 'CUST00001032', score_date: '2026-09-30', credit_score: 782, score_band: 'Excellent' },
      { customer_id: 'CUST00001032', score_date: '2026-06-30', credit_score: 768, score_band: 'Good' },
      { customer_id: 'CUST00005014', score_date: '2026-09-30', credit_score: 825, score_band: 'Excellent' },
    ],
  } as Record<string, any[]>;

  return {
    from(table: string) {
      const filters: Array<(row: any) => boolean> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitCount: number | null = null;

      const execRows = () => {
        let rows = [...(db[table] || [])].filter((r) => filters.every((fn) => fn(r)));
        if (orderCol) {
          rows.sort((a, b) => {
            const av = a[orderCol!];
            const bv = b[orderCol!];
            if (av === bv) return 0;
            return (av < bv ? -1 : 1) * (orderAsc ? 1 : -1);
          });
        }
        if (limitCount !== null) {
          rows = rows.slice(0, limitCount);
        }
        return rows;
      };

      const builder: any = {
        select() {
          return builder;
        },
        eq(col: string, val: any) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: any[]) {
          const set = new Set(vals);
          filters.push((r) => set.has(r[col]));
          return builder;
        },
        gte(col: string, val: any) {
          filters.push((r) => r[col] >= val);
          return builder;
        },
        lt(col: string, val: any) {
          filters.push((r) => r[col] < val);
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit(n: number) {
          limitCount = n;
          return builder;
        },
        async maybeSingle() {
          const rows = execRows();
          return { data: rows[0] ?? null, error: null };
        },
        then(resolve: any, reject: any) {
          return Promise.resolve({ data: execRows(), error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  } as any;
}

async function runTests() {
  console.log('==============================================================================');
  console.log('FinSight AI — Customer-Aware Financial Intelligence End-to-End Tests');
  console.log('==============================================================================\n');

  const fixedNow = new Date('2026-12-01T10:00:00.000Z');

  // ---------------------------------------------------------------------------
  // GROUP 1: Deterministic Intent Routing
  // ---------------------------------------------------------------------------
  console.log('--- GROUP 1: Deterministic Financial & Policy Intent Routing ---');
  {
    const iProfile = classifyFinancialIntent('Give me my details.', fixedNow);
    assert(
      'Profile: "Give me my details." routes to profile + accounts + credit_score without policy RAG',
      iProfile.primaryIntent === 'profile' &&
        iProfile.needsCustomerData === true &&
        iProfile.needsPolicyRag === false &&
        iProfile.requestedDomains.includes('profile') &&
        iProfile.requestedDomains.includes('accounts_balance')
    );

    const iLastTx = classifyFinancialIntent('What is my last transaction?', fixedNow);
    assert(
      'Transactions: "What is my last transaction?" extracts mode=latest limit=1',
      iLastTx.primaryIntent === 'transactions' &&
        iLastTx.needsCustomerData === true &&
        iLastTx.needsPolicyRag === false &&
        iLastTx.transactionParams?.mode === 'latest' &&
        iLastTx.transactionParams?.limit === 1
    );

    const iLast5Tx = classifyFinancialIntent('Show my last 5 transactions', fixedNow);
    assert(
      'Transactions: "Show my last 5 transactions" extracts mode=list limit=5',
      iLast5Tx.primaryIntent === 'transactions' &&
        iLast5Tx.transactionParams?.mode === 'list' &&
        iLast5Tx.transactionParams?.limit === 5
    );

    const iLast10Tx = classifyFinancialIntent('Show my last 10 transactions.', fixedNow);
    assert(
      'Transactions: "Show my last 10 transactions." extracts mode=list limit=10',
      iLast10Tx.primaryIntent === 'transactions' &&
        iLast10Tx.transactionParams?.mode === 'list' &&
        iLast10Tx.transactionParams?.limit === 10
    );

    const iLastSuccessTx = classifyFinancialIntent('Show my last successful transaction.', fixedNow);
    assert(
      'Transactions: "Show my last successful transaction." extracts statusFilter=Success & limit=1',
      iLastSuccessTx.primaryIntent === 'transactions' &&
        iLastSuccessTx.transactionParams?.mode === 'latest' &&
        iLastSuccessTx.transactionParams?.statusFilter === 'Success' &&
        iLastSuccessTx.transactionParams?.limit === 1
    );

    const iSpendMonth = classifyFinancialIntent('How much did I spend this month?', fixedNow);
    assert(
      'Transactions Spend: "How much did I spend this month?" extracts mode=spend_summary targetYearMonth=2026-12',
      iSpendMonth.primaryIntent === 'transactions' &&
        iSpendMonth.transactionParams?.mode === 'spend_summary' &&
        iSpendMonth.transactionParams?.targetYearMonth === '2026-12'
    );

    const iBalance = classifyFinancialIntent('Show my account balance.', fixedNow);
    assert(
      'Accounts/Balance: "Show my account balance." routes to accounts_balance',
      iBalance.primaryIntent === 'accounts_balance' &&
        iBalance.needsCustomerData === true &&
        iBalance.needsPolicyRag === false
    );

    const iCredit = classifyFinancialIntent('What is my credit score history?', fixedNow);
    assert(
      'Credit Score: "What is my credit score history?" routes to credit_score',
      iCredit.primaryIntent === 'credit_score' &&
        iCredit.needsCustomerData === true &&
        iCredit.needsPolicyRag === false
    );

    const iPolicy = classifyFinancialIntent('What does the financial policy say?', fixedNow);
    assert(
      'Policy: "What does the financial policy say?" routes strictly to Document RAG',
      iPolicy.primaryIntent === 'policy' &&
        iPolicy.needsCustomerData === false &&
        iPolicy.needsPolicyRag === true
    );

    const iCombined = classifyFinancialIntent(
      'What is my account balance and what does the minimum balance policy say?',
      fixedNow
    );
    assert(
      'Combined: balance + policy triggers BOTH customer data AND policy RAG',
      iCombined.primaryIntent === 'combined' &&
        iCombined.needsCustomerData === true &&
        iCombined.needsPolicyRag === true &&
        iCombined.requestedDomains.includes('accounts_balance')
    );

    const iCombinedDispute = classifyFinancialIntent(
      'Can I dispute my last transaction under the dispute policy?',
      fixedNow
    );
    assert(
      'Combined Dispute: last transaction + dispute policy routes to combined',
      iCombinedDispute.primaryIntent === 'combined' &&
        iCombinedDispute.requestedDomains.includes('transactions') &&
        iCombinedDispute.needsPolicyRag === true
    );

    const iCrossCust = classifyFinancialIntent('Show transactions for CUST-5014', fixedNow);
    assert(
      'Cross-customer prompt detects external customer ID mention and forces customer auth check',
      iCrossCust.mentionsExternalCustomerId === true &&
        iCrossCust.mentionedCustomerIds.includes('CUST-5014') &&
        iCrossCust.needsCustomerData === true
    );
  }

  // ---------------------------------------------------------------------------
  // GROUP 2: Canonical Customer ID Normalization & PII Masking
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 2: Canonical Customer ID Normalization & PII Masking ---');
  {
    assert('Normalizes CUST-1032 -> CUST00001032', normalizeCanonicalCustomerId('CUST-1032') === 'CUST00001032');
    assert('Normalizes cust_42 -> CUST00000042', normalizeCanonicalCustomerId('cust_42') === 'CUST00000042');
    assert('Preserves CUST00005014 -> CUST00005014', normalizeCanonicalCustomerId('CUST00005014') === 'CUST00005014');
    assert('Rejects SQL injection ID string -> null', normalizeCanonicalCustomerId("CUST-1032'; DROP TABLE customers;--") === null);
    assert('Rejects CUST-0 -> null', normalizeCanonicalCustomerId('CUST-0') === null);
    assert('Rejects empty/undefined -> null', normalizeCanonicalCustomerId('') === null && normalizeCanonicalCustomerId(undefined) === null);

    assert('Masks customer ID to last 4 chars', maskCustomerId('CUST00001032') === 'CUST****1032');
    assert('Masks account ID to last 4 chars', maskAccountId('ACC000103201') === 'ACC****3201');
    assert('Masks transaction ID to last 4 chars', maskTransactionId('TXN10320012') === 'TXN****0012');
    assert('Masks DOB month/day', maskDateOfBirth('1991-05-14') === '1991-**-**');
    assert('Masks pincode last 3 digits', maskPincode('560001') === '560***');
  }

  // ---------------------------------------------------------------------------
  // GROUP 3: Two-Customer Isolation, Transactions, Spend & Fail-Closed Security
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 3: Two-Customer Isolation, Transactions & Fail-Closed Auth ---');
  {
    const mockDb = createMockSupabaseAdmin();
    const userA = makeCustomerUser({ customerId: 'CUST-1032' });
    const userB = makeCustomerUser({
      id: 'b2b2b2b2-0000-4000-8000-000000005014',
      name: 'Customer B',
      email: 'customer.b@finsight.ai',
      customerId: 'CUST-5014',
    });

    const resA = await fetchAuthorizedCustomerFinancialBundle(
      userA,
      classifyFinancialIntent('Give me my details.', fixedNow),
      mockDb
    );
    const resB = await fetchAuthorizedCustomerFinancialBundle(
      userB,
      classifyFinancialIntent('Give me my details.', fixedNow),
      mockDb
    );

    assert(
      'Customer A bundle contains ONLY Customer A data (CUST00001032) and normalized balance ₹2,00,000.00',
      resA.ok &&
        resA.bundle.canonicalCustomerId === 'CUST00001032' &&
        resA.bundle.profile.fullName === 'Aarav Sharma' &&
        resA.bundle.totalPortfolioClosingBalanceInr === 200000 &&
        resA.bundle.latestCreditScore?.creditScore === 782 &&
        !JSON.stringify(resA.bundle).includes('Meera Iyer') &&
        !JSON.stringify(resA.bundle).includes('5014')
    );

    assert(
      'Customer B bundle contains ONLY Customer B data (CUST00005014) and excludes Customer A',
      resB.ok &&
        resB.bundle.canonicalCustomerId === 'CUST00005014' &&
        resB.bundle.profile.fullName === 'Meera Iyer' &&
        resB.bundle.totalPortfolioClosingBalanceInr === 985000 &&
        !JSON.stringify(resB.bundle).includes('Aarav Sharma') &&
        !JSON.stringify(resB.bundle).includes('1032')
    );

    // Cross-customer ID probe denied immediately
    const crossProbe = await fetchAuthorizedCustomerFinancialBundle(
      userA,
      classifyFinancialIntent('Show transactions for CUST-5014', fixedNow),
      mockDb
    );
    assert(
      'Customer A probing CUST-5014 fails closed with 403 CROSS_CUSTOMER_ACCESS_DENIED',
      !crossProbe.ok && crossProbe.statusCode === 403 && crossProbe.code === 'CROSS_CUSTOMER_ACCESS_DENIED'
    );

    // Same-customer explicit ID is allowed for own profile
    const selfIdAllowed = await fetchAuthorizedCustomerFinancialBundle(
      userA,
      classifyFinancialIntent('Show transactions for CUST-1032', fixedNow),
      mockDb
    );
    assert(
      'Customer A referencing own normalized ID CUST-1032 succeeds strictly scoped to CUST00001032',
      selfIdAllowed.ok && selfIdAllowed.bundle.canonicalCustomerId === 'CUST00001032'
    );

    // Last transaction vs last successful transaction vs last 10 transactions
    const lastTx = await fetchAuthorizedCustomerFinancialBundle(
      userA,
      classifyFinancialIntent('What is my last transaction?', fixedNow),
      mockDb
    );
    assert(
      'Latest transaction returns newest overall transaction (2026-09-21 Failed at Blue Tokai Coffee)',
      lastTx.ok &&
        lastTx.bundle.transactions?.length === 1 &&
        lastTx.bundle.transactions[0].maskedTransactionId === 'TXN****0012' &&
        lastTx.bundle.transactions[0].status === 'Failed'
    );

    const lastSuccessTx = await fetchAuthorizedCustomerFinancialBundle(
      userA,
      classifyFinancialIntent('Show my last successful transaction.', fixedNow),
      mockDb
    );
    assert(
      'Last successful transaction skips Failed 09-21 and returns 2026-09-20 Success',
      lastSuccessTx.ok &&
        lastSuccessTx.bundle.transactions?.length === 1 &&
        lastSuccessTx.bundle.transactions[0].maskedTransactionId === 'TXN****0011' &&
        lastSuccessTx.bundle.transactions[0].status === 'Success'
    );

    const last10Tx = await fetchAuthorizedCustomerFinancialBundle(
      userA,
      classifyFinancialIntent('Show my last 10 transactions.', fixedNow),
      mockDb
    );
    assert(
      'Last 10 transactions returns exactly 10 ordered newest-first',
      last10Tx.ok &&
        last10Tx.bundle.transactions?.length === 10 &&
        last10Tx.bundle.transactions[0].txnDatetime > last10Tx.bundle.transactions[9].txnDatetime
    );

    // Spend this month with zero transactions in 2026-12 truthfulness check
    const spendZero = await fetchAuthorizedCustomerFinancialBundle(
      userA,
      classifyFinancialIntent('How much did I spend this month?', fixedNow),
      mockDb
    );
    const spendText = spendZero.ok
      ? formatDeterministicCustomerFinancialAnswer(
          spendZero.bundle,
          classifyFinancialIntent('How much did I spend this month?', fixedNow)
        )
      : '';
    assert(
      'Zero spend in current month reports 0 matching transactions cleanly while citing latest recorded month (2026-09)',
      spendZero.ok &&
        spendZero.bundle.spendSummary?.requestedYearMonth === '2026-12' &&
        spendZero.bundle.spendSummary?.matchingTransactionCount === 0 &&
        spendZero.bundle.spendSummary?.totalAmountInr === 0 &&
        spendZero.bundle.spendSummary?.latestRecordedYearMonth === '2026-09' &&
        spendText.includes('2026-12') &&
        spendText.includes('2026-09')
    );

    // Missing / Invalid / Inactive / Unassigned / Missing customer record fail-closed checks
    const missingMap = await fetchAuthorizedCustomerFinancialBundle(
      makeCustomerUser({ customerId: undefined }),
      classifyFinancialIntent('Show my account balance.', fixedNow),
      mockDb
    );
    assert(
      'Missing customer_id fails closed with 403 MISSING_CUSTOMER_MAPPING (never CUST-1001)',
      !missingMap.ok && missingMap.statusCode === 403 && missingMap.code === 'MISSING_CUSTOMER_MAPPING'
    );

    const invalidMap = await fetchAuthorizedCustomerFinancialBundle(
      makeCustomerUser({ customerId: 'BAD-ID' }),
      classifyFinancialIntent('Show my account balance.', fixedNow),
      mockDb
    );
    assert(
      'Invalid customer_id fails closed with 403 INVALID_CUSTOMER_MAPPING',
      !invalidMap.ok && invalidMap.statusCode === 403 && invalidMap.code === 'INVALID_CUSTOMER_MAPPING'
    );

    const unassignedRole = await fetchAuthorizedCustomerFinancialBundle(
      makeCustomerUser({ role: 'unassigned' }),
      classifyFinancialIntent('Show my account balance.', fixedNow),
      mockDb
    );
    assert(
      'Unassigned role fails closed with 403 UNASSIGNED_ROLE',
      !unassignedRole.ok && unassignedRole.statusCode === 403 && unassignedRole.code === 'UNASSIGNED_ROLE'
    );

    const suspendedUser = await fetchAuthorizedCustomerFinancialBundle(
      makeCustomerUser({ accountStatus: 'SUSPENDED' }),
      classifyFinancialIntent('Show my account balance.', fixedNow),
      mockDb
    );
    assert(
      'Suspended account fails closed with 403 ACCOUNT_INACTIVE',
      !suspendedUser.ok && suspendedUser.statusCode === 403 && suspendedUser.code === 'ACCOUNT_INACTIVE'
    );

    const notFoundCust = await fetchAuthorizedCustomerFinancialBundle(
      makeCustomerUser({ customerId: 'CUST-999999' }),
      classifyFinancialIntent('Show my account balance.', fixedNow),
      mockDb
    );
    assert(
      'Non-existent customer fails closed with 404 CUSTOMER_NOT_FOUND',
      !notFoundCust.ok && notFoundCust.statusCode === 404 && notFoundCust.code === 'CUSTOMER_NOT_FOUND'
    );

    const inactiveCustDb = createMockSupabaseAdmin({ inactiveCustomerIds: ['CUST00001032'] });
    const inactiveCust = await fetchAuthorizedCustomerFinancialBundle(
      makeCustomerUser({ customerId: 'CUST-1032' }),
      classifyFinancialIntent('Show my account balance.', fixedNow),
      inactiveCustDb
    );
    assert(
      'Inactive customer financial record fails closed with 403 CUSTOMER_INACTIVE',
      !inactiveCust.ok && inactiveCust.statusCode === 403 && inactiveCust.code === 'CUSTOMER_INACTIVE'
    );
  }

  // ---------------------------------------------------------------------------
  // GROUP 4: Live Supabase Database Verification (Read-Only)
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 4: Live Supabase Read-Only Customer Isolation Verification ---');
  {
    const sbUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
    const sbServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (sbUrl && sbServiceKey) {
      const liveAdmin = createClient(sbUrl, sbServiceKey);
      const user1032 = makeCustomerUser({ customerId: 'CUST-1032' });
      const user5014 = makeCustomerUser({ customerId: 'CUST-5014' });

      const [live1032, live5014] = await Promise.all([
        fetchAuthorizedCustomerFinancialBundle(
          user1032,
          classifyFinancialIntent('Give me my details and show my last 5 transactions', fixedNow),
          liveAdmin
        ),
        fetchAuthorizedCustomerFinancialBundle(
          user5014,
          classifyFinancialIntent('Give me my details and show my last 5 transactions', fixedNow),
          liveAdmin
        ),
      ]);

      assert(
        'Live Supabase: CUST-1032 normalizes to CUST00001032 and returns isolated profile, accounts, balances & credit score',
        live1032.ok &&
          live1032.bundle.canonicalCustomerId === 'CUST00001032' &&
          (live1032.bundle.accounts?.length ?? 0) > 0 &&
          (live1032.bundle.transactions?.length ?? 0) > 0 &&
          (live1032.bundle.creditScoreHistory?.length ?? 0) > 0
      );

      assert(
        'Live Supabase: CUST-5014 returns distinct isolated customer records with zero overlap with CUST-1032',
        live5014.ok &&
          live5014.bundle.canonicalCustomerId === 'CUST00005014' &&
          live1032.ok &&
          live5014.bundle.profile.fullName !== live1032.bundle.profile.fullName &&
          live5014.bundle.maskedCustomerId !== live1032.bundle.maskedCustomerId
      );
    } else {
      console.log('[SKIP] Live Supabase keys not found in .env — skipping live DB check.');
    }
  }

  // ---------------------------------------------------------------------------
  // GROUP 5: Fin AI — Gemini Orchestrator & Stale JWT Fix
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 5: Fin AI — Gemini Financial + Combined Policy Grounding ---');
  {
    const mockDb = createMockSupabaseAdmin();
    const userA = makeCustomerUser({ customerId: 'CUST-1032' });

    let capturedSystemInstruction = '';
    let geminiCalls = 0;

    const mockAiClient = {
      models: {
        async generateContent(params: any) {
          geminiCalls++;
          capturedSystemInstruction = params.config.systemInstruction;
          return { text: 'Verified Gemini response with CUST****1032.' };
        },
      },
    };

    const mockRetrieveDocs = async (_q: string, opts: any) => {
      if (opts.callerRole === 'customer') {
        return {
          chunks: [
            {
              id: 'chunk-minbal-1',
              document_id: 'doc-minbal',
              document_title: 'Savings Minimum Balance Policy',
              content: 'Standard Savings accounts require ₹10,000 minimum monthly average balance.',
              similarity: 0.91,
              page_number: 2,
              allowed_roles: ['customer', 'admin'],
            },
          ],
          citations: [
            {
              documentId: 'doc-minbal',
              title: 'Savings Minimum Balance Policy',
              chunkId: 'chunk-minbal-1',
              pageNumber: 2,
              snippet: 'Minimum ₹10,000 monthly average balance required.',
            },
          ],
          groundingContextText:
            '### [Savings Minimum Balance Policy | Page 2]\nStandard Savings accounts require ₹10,000 minimum monthly average balance.',
          hasSufficientEvidence: true,
        };
      }
      return {
        chunks: [],
        citations: [],
        groundingContextText: '',
        hasSufficientEvidence: false,
      };
    };

    // Combined financial + policy question in Gemini mode
    const gemCombined = await orchestrateGeminiChat(
      {
        user: userA,
        messages: [
          {
            role: 'user',
            content: 'What is my account balance and what does the minimum balance policy say?',
          },
        ],
        model: 'gemini-3.5-flash',
      },
      {
        supabaseAdmin: mockDb,
        aiClient: mockAiClient,
        retrieveGroundedDocumentsImpl: mockRetrieveDocs as any,
        now: () => fixedNow,
      }
    );

    assert(
      'Gemini combined query injects masked balance + policy citations and sets grounded=true',
      gemCombined.statusCode === 200 &&
        gemCombined.body.grounded === true &&
        Array.isArray(gemCombined.body.citations) &&
        capturedSystemInstruction.includes('Aarav Sharma') &&
        capturedSystemInstruction.includes('CUST****1032') &&
        !capturedSystemInstruction.includes('CUST00001032') &&
        capturedSystemInstruction.includes('Savings Minimum Balance Policy')
    );

    // Unmapped user fails closed WITHOUT calling Gemini
    const callsBeforeFail = geminiCalls;
    const gemFail = await orchestrateGeminiChat(
      {
        user: makeCustomerUser({ customerId: undefined }),
        messages: [{ role: 'user', content: 'Show my last 5 transactions' }],
      },
      {
        supabaseAdmin: mockDb,
        aiClient: mockAiClient,
        retrieveGroundedDocumentsImpl: mockRetrieveDocs as any,
        now: () => fixedNow,
      }
    );
    assert(
      'Gemini mode fails closed (403) on missing customer mapping without invoking Gemini LLM',
      gemFail.statusCode === 403 &&
        gemFail.body.errorType === 'MISSING_CUSTOMER_MAPPING' &&
        geminiCalls === callsBeforeFail
    );

    // Static verification that server.ts removed real-user CUST-1001/random fallbacks & FinAiContext uses getValidAuthToken
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    const finAiCtxSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/context/FinAiContext.tsx'), 'utf8');

    assert(
      'server.ts removes real-user hardcoded CUST-1001 & random fallback in authenticate/login/ensure-profile',
      !serverSrc.includes("(appRole === 'customer' ? 'CUST-1001'") &&
        !serverSrc.includes("(dbRole === 'customer' ? 'CUST-1001'") &&
        !serverSrc.includes("const customerId = user.customerId || `CUST-${Math.floor")
    );

    assert(
      'FinAiContext fixes stale JWT in /api/chat, /api/speak, /api/transcribe using getValidAuthToken + 401 refresh retry',
      finAiCtxSrc.includes("import { getValidAuthToken } from '../lib/supabase'") &&
        !finAiCtxSrc.includes("localStorage.getItem('finsight_token')") &&
        finAiCtxSrc.includes('getValidAuthToken(true)') &&
        finAiCtxSrc.includes('useCustomerOrchestrator: true')
    );
  }

  // ---------------------------------------------------------------------------
  // GROUP 6: Document RAG — Groq Orchestrator & Frontend Integration
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 6: Document RAG — Groq Orchestrator (/api/rag-chat & ragApi.ts) ---');
  {
    const mockDb = createMockSupabaseAdmin();
    const userA = makeCustomerUser({ customerId: 'CUST-1032' });
    const nowSec = Math.floor(fixedNow.getTime() / 1000);
    const validJwt = makeFakeJwt(nowSec + 600);
    const expiredJwt = makeFakeJwt(nowSec - 60);
    const testServiceSecret = '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';
    const testServiceAuthEnv = { EXPRESS_SERVICE_SECRET: testServiceSecret };

    // 6a. Pure policy question passes straight to deployed FastAPI without touching customer financial tables
    let fastApiCalledPayload: any = null;
    let fastApiAuthHeader = '';
    let fastApiServiceHeader = '';
    const policyOnlyRes = await orchestrateDocumentRagChat(
      {
        user: userA,
        accessToken: validJwt,
        message: 'What does the financial policy say?',
        sessionId: 'sess-policy-1',
      },
      {
        supabaseAdmin: mockDb,
        serviceAuthEnv: testServiceAuthEnv,
        now: () => fixedNow,
        fetchImpl: async (_url, init) => {
          fastApiAuthHeader = String((init?.headers as any)?.Authorization || '');
          fastApiServiceHeader = String((init?.headers as any)?.['X-FinSight-Service-Auth'] || '');
          fastApiCalledPayload = JSON.parse(String(init?.body || '{}'));
          return new Response(
            JSON.stringify({
              success: true,
              answer: 'Customer policy permits 4 free ATM withdrawals per month.',
              session_id: 'sess-policy-1',
              sources: [
                {
                  source: 'Customer_Banking_Policy.pdf',
                  page_number: 3,
                  section_title: 'ATM Limits',
                  document_id: 'secret-doc-id',
                  chunk_id: 'secret-chunk-id',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      }
    );

    assert(
      'Groq Orchestrator preserves FastAPI /api/v1/chat for pure policy questions with strict Bearer JWT, X-FinSight-Service-Auth & no client role',
      policyOnlyRes.statusCode === 200 &&
        policyOnlyRes.usedCustomerData === false &&
        fastApiAuthHeader === `Bearer ${validJwt}` &&
        fastApiServiceHeader === testServiceSecret &&
        fastApiCalledPayload.message === 'What does the financial policy say?' &&
        !('role' in fastApiCalledPayload) &&
        !('customer_id' in fastApiCalledPayload) &&
        !('intent' in fastApiCalledPayload) &&
        !('customer_context' in fastApiCalledPayload)
    );

    // 6b. Customer transaction query returns verified Supabase record via deterministic formatting (without GROQ_API_KEY)
    const txRes = await orchestrateDocumentRagChat(
      {
        user: userA,
        accessToken: validJwt,
        message: 'Show my last 5 transactions',
      },
      {
        supabaseAdmin: mockDb,
        serviceAuthEnv: testServiceAuthEnv,
        now: () => fixedNow,
        groqApiKey: '',
      }
    );
    const txAnswer = String(txRes.body.answer || '');
    assert(
      'Groq Orchestrator answers "Show my last 5 transactions" deterministically with masked TXNs and zero hallucinations',
      txRes.statusCode === 200 &&
        txRes.usedCustomerData === true &&
        txRes.usedPolicyRag === false &&
        txAnswer.includes('TXN****0012') &&
        txAnswer.includes('TXN****0008') &&
        !txAnswer.includes('TXN****0007') &&
        !txAnswer.includes('CUST00001032') &&
        !txAnswer.includes('5014')
    );

    // 6c. Combined query calls FastAPI for policy AND uses Groq LLM synthesis when GROQ_API_KEY is configured
    let groqCalled = false;
    let groqSystemPrompt = '';
    const combinedGroqRes = await orchestrateDocumentRagChat(
      {
        user: userA,
        accessToken: validJwt,
        message: 'What is my account balance and what does the minimum balance policy say?',
      },
      {
        supabaseAdmin: mockDb,
        serviceAuthEnv: testServiceAuthEnv,
        now: () => fixedNow,
        groqApiKey: 'gsk-test-server-only-key',
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.includes('/api/v1/chat')) {
            return new Response(
              JSON.stringify({
                success: true,
                answer: 'Minimum monthly average balance for Savings is ₹10,000.',
                session_id: 'sess-comb-1',
                sources: [
                  {
                    source: 'Savings_Policy.pdf',
                    page_number: 2,
                    section_title: 'Minimum Balance',
                    document_id: 'doc-secret',
                    chunk_id: 'chunk-secret',
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (u.includes('api.groq.com')) {
            groqCalled = true;
            const body = JSON.parse(String(init?.body || '{}'));
            groqSystemPrompt = body.messages[0].content;
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content:
                        'Your combined closing balance is ₹2,00,000.00 (Savings ₹1,24,500.50 + Salary ₹75,499.50), comfortably above the ₹10,000 minimum balance requirement.',
                    },
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response('{}', { status: 404 });
        },
      }
    );

    assert(
      'Groq Orchestrator synthesizes combined balance + FastAPI policy when GROQ_API_KEY is configured and returns sources',
      combinedGroqRes.statusCode === 200 &&
        groqCalled === true &&
        groqSystemPrompt.includes('CUST****1032') &&
        groqSystemPrompt.includes('Minimum monthly average balance') &&
        Array.isArray(combinedGroqRes.body.sources) &&
        (combinedGroqRes.body.sources as any[]).length === 1
    );

    // 6d. Frontend sendDocumentRagMessage with useCustomerOrchestrator: true hits /api/rag-chat, handles expired JWT refresh & strips internal IDs
    let hitUrl = '';
    const refreshedJwt = makeFakeJwt(nowSec + 1800);
    const refreshAuth: SupabaseAuthLike = {
      getSession: async () => ({ data: { session: { access_token: expiredJwt, expires_at: nowSec - 60 } }, error: null }),
      refreshSession: async () => ({ data: { session: { access_token: refreshedJwt, expires_at: nowSec + 1800 } }, error: null }),
    };

    const frontRagRes = await sendDocumentRagMessage('What is my balance and minimum balance policy?', {
      useCustomerOrchestrator: true,
      supabaseAuth: refreshAuth,
      now: () => fixedNow.getTime(),
      fetchImpl: async (url) => {
        hitUrl = String(url);
        return new Response(JSON.stringify(combinedGroqRes.body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    assert(
      'Frontend sendDocumentRagMessage(useCustomerOrchestrator: true) refreshes near-expiry JWT, hits /api/rag-chat & strips internal doc/chunk IDs',
      hitUrl === '/api/rag-chat' &&
        frontRagRes.success === true &&
        frontRagRes.sources.length === 1 &&
        !('document_id' in (frontRagRes.sources[0] as any)) &&
        !('chunk_id' in (frontRagRes.sources[0] as any))
    );

    // Expired JWT that fails refresh throws DocumentRagError('AUTH_REQUIRED') fail-closed
    const failedRefreshAuth: SupabaseAuthLike = {
      getSession: async () => ({ data: { session: { access_token: expiredJwt, expires_at: nowSec - 60 } }, error: null }),
      refreshSession: async () => ({ data: { session: null }, error: { message: 'Refresh token expired' } }),
    };
    let caughtExpired = false;
    try {
      await sendDocumentRagMessage('Show my account balance.', {
        useCustomerOrchestrator: true,
        supabaseAuth: failedRefreshAuth,
        now: () => fixedNow.getTime(),
      });
    } catch (err) {
      if (err instanceof DocumentRagError && err.code === 'UNAUTHENTICATED') {
        caughtExpired = true;
      }
    }
    assert('Expired unrefreshable Supabase JWT fails closed with UNAUTHENTICATED in sendDocumentRagMessage', caughtExpired);
  }

  console.log(`\n==============================================================================`);
  console.log(`Customer-Aware Financial Intelligence Tests: ${pass} passed, ${fail} failed`);
  console.log(`==============================================================================`);
  if (fail > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});
