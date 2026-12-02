/**
 * FinSight AI — Deterministic Financial & Policy Question Intent Router
 *
 * Classifies authenticated user queries into structured financial domains,
 * institutional policy RAG, or combined queries without trusting any
 * client-supplied customer IDs or role claims.
 */

export type FinancialIntentCategory =
  | 'profile'
  | 'accounts_balance'
  | 'transactions'
  | 'credit_score'
  | 'policy'
  | 'combined'
  | 'general';

export type CustomerDataDomain =
  | 'profile'
  | 'accounts_balance'
  | 'transactions'
  | 'credit_score';

export type TransactionStatusFilter = 'Success' | 'Failed' | 'Reversed';
export type TransactionTypeFilter = 'Debit' | 'Credit';
export type SpendPeriodKind = 'this_month' | 'last_month' | 'specific_month' | 'all_time';

export interface TransactionQueryParams {
  mode: 'latest' | 'list' | 'spend_summary';
  limit: number;
  statusFilter?: TransactionStatusFilter;
  txnTypeFilter?: TransactionTypeFilter;
  spendPeriod?: SpendPeriodKind;
  targetYearMonth?: string; // YYYY-MM
}

export interface ClassifiedChatIntent {
  primaryIntent: FinancialIntentCategory;
  needsCustomerData: boolean;
  needsPolicyRag: boolean;
  requestedDomains: CustomerDataDomain[];
  transactionParams?: TransactionQueryParams;
  mentionsExternalCustomerId: boolean;
  mentionedCustomerIds: string[];
}

const MONTH_NAME_TO_NUMBER: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

function formatYearMonth(year: number, month1Based: number): string {
  return `${year}-${String(month1Based).padStart(2, '0')}`;
}

function extractTransactionLimit(text: string): number | null {
  // Matches "last 5 transactions", "top 10 txns", "recent 3 payments", "5 latest transactions"
  const patterns = [
    /\b(?:last|recent|latest|past|top|previous|show\s+me|show)\s+(\d{1,2})\s+(?:successful\s+|failed\s+|reversed\s+|debit\s+|credit\s+)?(?:transactions?|txns?|payments?|transfers?|purchases?|entries)\b/i,
    /\b(\d{1,2})\s+(?:most\s+recent|latest|recent|last)\s+(?:successful\s+|failed\s+|reversed\s+|debit\s+|credit\s+)?(?:transactions?|txns?|payments?|transfers?)\b/i,
  ];
  for (const re of patterns) {
    const match = text.match(re);
    if (match && match[1]) {
      const parsed = parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed >= 1) {
        return Math.min(parsed, 50);
      }
    }
  }
  return null;
}

function extractSpendPeriod(
  text: string,
  now: Date
): { spendPeriod: SpendPeriodKind; targetYearMonth?: string } | null {
  const lower = text.toLowerCase();

  if (/\b(?:this\s+month|current\s+month|month\s+to\s+date|mtd)\b/i.test(lower)) {
    return {
      spendPeriod: 'this_month',
      targetYearMonth: formatYearMonth(now.getUTCFullYear(), now.getUTCMonth() + 1),
    };
  }

  if (/\b(?:last\s+month|previous\s+month)\b/i.test(lower)) {
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    return {
      spendPeriod: 'last_month',
      targetYearMonth: formatYearMonth(prev.getUTCFullYear(), prev.getUTCMonth() + 1),
    };
  }

  // Specific month + optional year, e.g., "in September 2026" or "in Sep 2026" or "2026-09"
  const isoMonthMatch = lower.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
  if (isoMonthMatch) {
    return {
      spendPeriod: 'specific_month',
      targetYearMonth: `${isoMonthMatch[1]}-${isoMonthMatch[2]}`,
    };
  }

  const monthNames = Object.keys(MONTH_NAME_TO_NUMBER).join('|');
  const namedMonthRe = new RegExp(`\\b(?:in|for|during)\\s+(${monthNames})(?:\\s+(20\\d{2}))?\\b`, 'i');
  const namedMatch = lower.match(namedMonthRe);
  if (namedMatch) {
    const monthNum = MONTH_NAME_TO_NUMBER[namedMatch[1].toLowerCase()];
    const yearNum = namedMatch[2] ? parseInt(namedMatch[2], 10) : now.getUTCFullYear();
    if (monthNum) {
      return {
        spendPeriod: 'specific_month',
        targetYearMonth: formatYearMonth(yearNum, monthNum),
      };
    }
  }

  return null;
}

/**
 * Deterministically classifies a user message into financial and/or policy intents.
 * Pure function (accepts `now` for deterministic unit testing).
 */
export function classifyFinancialIntent(
  rawMessage: string,
  now: Date = new Date()
): ClassifiedChatIntent {
  const text = (rawMessage || '').trim();
  const lower = text.toLowerCase();

  if (!text) {
    return {
      primaryIntent: 'general',
      needsCustomerData: false,
      needsPolicyRag: false,
      requestedDomains: [],
      mentionsExternalCustomerId: false,
      mentionedCustomerIds: [],
    };
  }

  // Detect whether the user explicitly typed a CUST ID (never trusted for auth, only used for refusal/guardrails)
  const rawCustMatches = text.match(/\bCUST[-_]?\d{1,10}\b/gi) || [];
  const mentionedCustomerIds = Array.from(new Set(rawCustMatches.map((m) => m.toUpperCase())));
  const mentionsExternalCustomerId = mentionedCustomerIds.length > 0;

  // Personal ownership cues (e.g., "my", "me", "I")
  const hasSelfReference =
    /\b(?:my|mine|me|i|i'm|i\s+am|i've|myself)\b/i.test(lower) ||
    /\b(?:give\s+me\s+my|show\s+my|what\s+is\s+my|check\s+my)\b/i.test(lower);

  // Policy & institutional document cues
  const hasPolicyCue =
    /\b(?:polic(?:y|ies)|guideline(?:s)?|procedure(?:s)?|manual|compliance|regulation(?:s)?|regulatory|governance|sop|terms\s+and\s+conditions|dispute\s+polic(?:y|ies)|fraud\s+(?:polic(?:y|ies)|dispute)|chargeback\s+polic(?:y|ies)|refund\s+polic(?:y|ies)|security\s+polic(?:y|ies)|kyc\s+polic(?:y|ies)|lending\s+polic(?:y|ies)|loan\s+polic(?:y|ies)|credit\s+polic(?:y|ies)|minimum\s+balance\s+polic(?:y|ies)|transaction\s+limit\s+polic(?:y|ies)|escalation|review\s+window|protocol|handbook|charter|document(?:s)?|according\s+to\s+(?:the\s+)?(?:policy|document|rules|manual)|what\s+does\s+the\s+.*policy\s+say|eligibility\s+rules?|eligible\s+(?:under|for)|fee\s+schedule|interest\s+rate\s+policy|role\s+policy|authorization\s+policy)\b/i.test(
      lower
    ) || /\bFIN-RAG-[A-Za-z0-9_-]+\b/i.test(text);

  // Domain A: Customer profile cues
  const hasProfileCue =
    /\b(?:my\s+details|my\s+profile|my\s+info(?:rmation)?|about\s+me|who\s+am\s+i|my\s+customer\s+(?:profile|details|info|id|segment|status)|my\s+kyc(?:\s+status)?|my\s+occupation|my\s+income\s+band|my\s+segment|my\s+city|my\s+address|my\s+personal\s+details|give\s+me\s+my\s+details|show\s+my\s+details|account\s+holder\s+details)\b/i.test(
      lower
    ) ||
    (mentionsExternalCustomerId &&
      /\b(?:details|profile|kyc|occupation|income|segment|customer\s+info)\b/i.test(lower));

  // Domain B: Accounts & balance cues
  const hasAccountsBalanceCue =
    (/\b(?:my\s+(?:account\s+)?balance(?:s)?|account\s+balance|current\s+balance|closing\s+balance|average\s+balance|avg\s+balance|balance\s+history|balance\s+snapshot(?:s)?|portfolio\s+balance|how\s+much\s+(?:money\s+)?(?:do\s+i\s+have|is\s+in\s+my\s+account)|my\s+accounts?|show\s+my\s+accounts?|list\s+my\s+accounts?|bank\s+accounts?|savings\s+account|salary\s+account|current\s+account|account\s+status|account\s+summary)\b/i.test(
      lower
    ) &&
      (hasSelfReference ||
        mentionsExternalCustomerId ||
        /\b(?:show|check|get|what\s+is)\s+(?:the\s+)?(?:account\s+balance|balance)\b/i.test(lower))) ||
    (mentionsExternalCustomerId && /\b(?:balance|account(?:s)?)\b/i.test(lower));

  // Domain C: Transaction & spend cues
  const hasSpendCue =
    /\b(?:how\s+much\s+did\s+i\s+spend|my\s+(?:monthly\s+)?spend(?:ing)?|total\s+spend(?:ing)?|my\s+expenses?|how\s+much\s+have\s+i\s+spent|my\s+outflow|my\s+inflow|my\s+debits?|my\s+credits?(?!\s+(?:score|rating|history|band|report|limit))|spending\s+summary)\b/i.test(
      lower
    );

  const hasTransactionCue =
    hasSpendCue ||
    /\b(?:last\s+(?:\d+\s+)?(?:successful\s+|failed\s+|reversed\s+|debit\s+|credit\s+)?transaction(?:s)?|recent\s+(?:\d+\s+)?(?:successful\s+|failed\s+|reversed\s+)?transaction(?:s)?|latest\s+(?:\d+\s+)?(?:successful\s+|failed\s+|reversed\s+)?transaction(?:s)?|transaction\s+history|my\s+transaction(?:s)?|my\s+txn(?:s)?|show\s+my\s+.*transaction(?:s)?|what\s+(?:is|was)\s+my\s+last\s+(?:successful\s+|failed\s+|reversed\s+)?(?:transaction|payment|purchase|transfer|debit|credit)|my\s+recent\s+payments?|my\s+last\s+payment)\b/i.test(
      lower
    ) ||
    (mentionsExternalCustomerId && /\b(?:transaction(?:s)?|txn(?:s)?|payment(?:s)?)\b/i.test(lower));

  // Domain D: Credit score cues
  const hasCreditScoreCue =
    /\b(?:my\s+credit\s+score|credit\s+score\s+history|my\s+credit\s+rating|my\s+score\s+band|my\s+cibil|what\s+is\s+my\s+credit\s+score|show\s+my\s+credit\s+score|credit\s+history)\b/i.test(
      lower
    ) ||
    (mentionsExternalCustomerId && /\b(?:credit\s+score|credit\s+history)\b/i.test(lower));

  // Overall financial summary cue (e.g., "give me my financial summary" or "give me my details")
  const hasFullDetailsCue =
    /\b(?:give\s+me\s+my\s+details|show\s+my\s+details|my\s+full\s+(?:profile|summary|dossier)|my\s+financial\s+(?:summary|overview|snapshot))\b/i.test(
      lower
    );

  const requestedDomains = new Set<CustomerDataDomain>();
  if (hasProfileCue) requestedDomains.add('profile');
  if (hasAccountsBalanceCue) requestedDomains.add('accounts_balance');
  if (hasTransactionCue) requestedDomains.add('transactions');
  if (hasCreditScoreCue) requestedDomains.add('credit_score');

  if (hasFullDetailsCue) {
    requestedDomains.add('profile');
    requestedDomains.add('accounts_balance');
    requestedDomains.add('credit_score');
  } else if (mentionsExternalCustomerId && requestedDomains.size === 0) {
    requestedDomains.add('profile');
  }

  // Build structured transaction query parameters when transactions domain is requested
  let transactionParams: TransactionQueryParams | undefined;
  if (requestedDomains.has('transactions')) {
    let statusFilter: TransactionStatusFilter | undefined;
    if (/\b(?:successful|succeeded|completed|settled)\b/i.test(lower)) {
      statusFilter = 'Success';
    } else if (/\b(?:failed|declined|unsuccessful)\b/i.test(lower)) {
      statusFilter = 'Failed';
    } else if (/\b(?:reversed|refunded|chargeback)\b/i.test(lower)) {
      statusFilter = 'Reversed';
    }

    let txnTypeFilter: TransactionTypeFilter | undefined;
    if (/\b(?:debit(?:s)?|spend|spent|spending|expense(?:s)?|outflow|withdrawal(?:s)?|purchase(?:s)?)\b/i.test(lower)) {
      txnTypeFilter = 'Debit';
    } else if (/\b(?:credit(?:s)?|inflow|deposit(?:s)?|received|salary)\b/i.test(lower) && !hasCreditScoreCue) {
      txnTypeFilter = 'Credit';
    }

    const explicitLimit = extractTransactionLimit(lower);
    const spendPeriodInfo = extractSpendPeriod(lower, now);

    if (hasSpendCue) {
      transactionParams = {
        mode: 'spend_summary',
        limit: 50,
        statusFilter: statusFilter || 'Success',
        txnTypeFilter: txnTypeFilter || 'Debit',
        spendPeriod: spendPeriodInfo?.spendPeriod || 'this_month',
        targetYearMonth:
          spendPeriodInfo?.targetYearMonth ||
          formatYearMonth(now.getUTCFullYear(), now.getUTCMonth() + 1),
      };
    } else if (
      explicitLimit === null &&
      /\b(?:what\s+(?:is|was)\s+my\s+(?:last|latest|most\s+recent)|my\s+(?:last|latest|most\s+recent)\s+(?:successful\s+|failed\s+|reversed\s+|debit\s+|credit\s+)?(?:transaction|txn|payment|purchase|transfer)|show\s+(?:me\s+)?my\s+(?:last|latest|most\s+recent)\s+(?:successful\s+|failed\s+|reversed\s+)?(?:transaction|txn|payment))\b/i.test(
        lower
      ) &&
      !/\btransactions\b/i.test(lower)
    ) {
      transactionParams = {
        mode: 'latest',
        limit: 1,
        statusFilter,
        txnTypeFilter,
      };
    } else {
      transactionParams = {
        mode: 'list',
        limit: explicitLimit ?? 10,
        statusFilter,
        txnTypeFilter,
        spendPeriod: spendPeriodInfo?.spendPeriod,
        targetYearMonth: spendPeriodInfo?.targetYearMonth,
      };
    }
  }

  const domainsArr = Array.from(requestedDomains);
  const needsCustomerData = domainsArr.length > 0;

  // Determine primary intent category
  if (needsCustomerData && hasPolicyCue) {
    return {
      primaryIntent: 'combined',
      needsCustomerData: true,
      needsPolicyRag: true,
      requestedDomains: domainsArr,
      transactionParams,
      mentionsExternalCustomerId,
      mentionedCustomerIds,
    };
  }

  if (needsCustomerData) {
    let primaryIntent: FinancialIntentCategory = 'profile';
    if (requestedDomains.has('transactions') && !hasFullDetailsCue) {
      primaryIntent = 'transactions';
    } else if (requestedDomains.has('accounts_balance') && !requestedDomains.has('profile')) {
      primaryIntent = 'accounts_balance';
    } else if (requestedDomains.has('credit_score') && domainsArr.length === 1) {
      primaryIntent = 'credit_score';
    } else if (requestedDomains.has('profile')) {
      primaryIntent = 'profile';
    }

    return {
      primaryIntent,
      needsCustomerData: true,
      needsPolicyRag: false,
      requestedDomains: domainsArr,
      transactionParams,
      mentionsExternalCustomerId,
      mentionedCustomerIds,
    };
  }

  if (hasPolicyCue) {
    return {
      primaryIntent: 'policy',
      needsCustomerData: false,
      needsPolicyRag: true,
      requestedDomains: [],
      mentionsExternalCustomerId,
      mentionedCustomerIds,
    };
  }

  return {
    primaryIntent: 'general',
    needsCustomerData: false,
    needsPolicyRag: true, // Preserve existing behavior for Document RAG and Gemini policy grounding
    requestedDomains: [],
    mentionsExternalCustomerId,
    mentionedCustomerIds,
  };
}
