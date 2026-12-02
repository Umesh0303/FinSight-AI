/**
 * FinSight AI — Authenticated Document RAG + Customer Financial Orchestrator
 *
 * Powers POST /api/rag-chat for "Document RAG — Groq" mode so BOTH chatbot modes
 * share the exact same CustomerFinancialService and intent routing rules while
 * preserving the deployed Python FastAPI Document RAG service (/api/v1/chat)
 * and its role-based policy retrieval intact.
 */

import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { UserRecord } from './auth.js';
import { classifyFinancialIntent } from './chatIntentRouter.js';
import {
  buildCustomerFinancialContextPrompt,
  fetchAuthorizedCustomerFinancialBundle,
  formatDeterministicCustomerFinancialAnswer,
} from './customerFinancialService.js';

import {
  requireExpressServiceSecret,
  ServiceAuthConfigError,
} from './serviceAuthConfig.js';

export const DEFAULT_DEPLOYED_RAG_API_URL = 'https://finsight-rag-api-xsj0.onrender.com';
export const EXPRESS_SERVICE_AUTH_HEADER = 'X-FinSight-Service-Auth';
const UPSTREAM_TIMEOUT_MS = 90_000;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export interface RagOrchestratorDeps {
  supabaseAdmin: SupabaseClient | null;
  fetchImpl?: typeof fetch;
  ragApiBaseUrl?: string;
  serviceAuthEnv?: Record<string, string | undefined>;
  groqApiKey?: string;
  groqModel?: string;
  now?: () => Date;
}

export interface RagOrchestratorResult {
  statusCode: number;
  body: Record<string, unknown>;
  intent?: string;
  usedCustomerData?: boolean;
  usedPolicyRag?: boolean;
}

interface UpstreamRagResponse {
  ok: boolean;
  status: number;
  code?: string;
  answer?: string;
  session_id?: string;
  sources?: unknown[];
  errorDetail?: string;
}

/**
 * Validates that a token has the structure of a genuine 3-segment Supabase JWT
 * before forwarding it to the Python RAG backend. Never accepts local/demo tokens.
 */
export function isValidForwardableSupabaseJwt(token: unknown): boolean {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('demo') ||
    lower.startsWith('local') ||
    lower.startsWith('mock') ||
    lower.startsWith('finsight_')
  ) {
    return false;
  }
  const parts = trimmed.split('.');
  if (parts.length !== 3) return false;
  return parts.every((seg) => seg.length > 0 && BASE64URL_RE.test(seg));
}

async function callDeployedFastApiRag(
  message: string,
  accessToken: string,
  sessionId: string | null | undefined,
  deps: RagOrchestratorDeps
): Promise<UpstreamRagResponse> {
  // 1. Ensure the caller's actual Supabase JWT is present and well-formed (never substitute service secret)
  if (!isValidForwardableSupabaseJwt(accessToken)) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_USER_TOKEN',
      errorDetail: 'A verified Supabase session is required to use Document RAG. Please sign in again.',
    };
  }

  // 2. Fail closed if server-only EXPRESS_SERVICE_SECRET is missing, empty, or placeholder
  let serviceSecret: string;
  try {
    serviceSecret = requireExpressServiceSecret(deps.serviceAuthEnv ?? process.env);
  } catch (err) {
    const code = err instanceof ServiceAuthConfigError ? err.code : 'SERVICE_SECRET_MISSING';
    return {
      ok: false,
      status: 503,
      code,
      errorDetail: 'The Document RAG service is temporarily unavailable due to server configuration. Please try again shortly.',
    };
  }

  const baseUrl = (
    deps.ragApiBaseUrl ||
    process.env.VITE_RAG_API_BASE_URL ||
    DEFAULT_DEPLOYED_RAG_API_URL
  ).replace(/\/+$/, '');
  const fetchFn = deps.fetchImpl ?? globalThis.fetch;

  // Preserve exact deployed Python ChatRequest contract: ONLY { message } (+ optional session_id)
  const payload: Record<string, unknown> = { message };
  if (typeof sessionId === 'string' && sessionId.trim().length > 0) {
    payload.session_id = sessionId.trim();
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }, UPSTREAM_TIMEOUT_MS);

  try {
    const res = await fetchFn(`${baseUrl}/api/v1/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken.trim()}`,
        [EXPRESS_SERVICE_AUTH_HEADER]: serviceSecret,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const parsed = await res.json().catch(() => null);

    if (!res.ok) {
      return {
        ok: false,
        status: res.status === 401 || res.status === 403 || res.status === 503 ? res.status : 502,
        errorDetail:
          res.status === 401
            ? 'Your session is invalid or expired. Please sign in again to use Document RAG.'
            : res.status === 403
            ? 'Your authenticated account is not authorized to access Document RAG.'
            : res.status === 503
            ? 'The Document RAG service is temporarily unavailable. Please try again shortly.'
            : 'The Document RAG service could not process your request right now.',
      };
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed as Record<string, unknown>).success !== true ||
      typeof (parsed as Record<string, unknown>).answer !== 'string'
    ) {
      return {
        ok: false,
        status: 502,
        errorDetail: 'Received an unexpected response from the Document RAG service.',
      };
    }

    const r = parsed as Record<string, unknown>;
    return {
      ok: true,
      status: 200,
      answer: String(r.answer),
      session_id: typeof r.session_id === 'string' ? r.session_id : undefined,
      sources: Array.isArray(r.sources) ? r.sources : [],
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 504 : 503,
      errorDetail: isAbort
        ? 'The Document RAG service timed out. Please try again in a moment.'
        : 'The Document RAG service could not be reached. Please try again shortly.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function synthesizeWithGroqIfConfigured(
  userMessage: string,
  financialContext: string,
  policyAnswer: string | null,
  deps: RagOrchestratorDeps
): Promise<string | null> {
  const apiKey = (deps.groqApiKey ?? process.env.GROQ_API_KEY ?? '').trim();
  if (!apiKey) return null;

  const model = (deps.groqModel ?? process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile').trim();
  const fetchFn = deps.fetchImpl ?? globalThis.fetch;

  const systemParts = [
    'You are FinSight AI (Groq mode), a strictly grounded financial assistant.',
    'Answer ONLY using the verified masked customer financial records and authorized policy passages provided below.',
    'NEVER invent balances, transaction amounts, dates, or policy rules.',
    'If no matching records exist for a requested period (for example, zero transactions this month), explicitly state that no matching records were found.',
    'Never reveal raw unmasked IDs or discuss any other customer.',
    '',
    financialContext,
  ];

  if (policyAnswer) {
    systemParts.push(
      '',
      '=== BEGIN AUTHORIZED POLICY RAG ANSWER ===',
      policyAnswer,
      '=== END AUTHORIZED POLICY RAG ANSWER ==='
    );
  }

  try {
    const res = await fetchFn('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: systemParts.join('\n') },
          { role: 'user', content: userMessage },
        ],
      }),
    });

    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as any;
    const text = data?.choices?.[0]?.message?.content;
    return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Orchestrates Document RAG — Groq requests using the shared CustomerFinancialService
 * and the deployed FastAPI Document RAG backend.
 */
export async function orchestrateDocumentRagChat(
  params: {
    user: UserRecord;
    accessToken: string;
    message: string;
    sessionId?: string | null;
  },
  deps: RagOrchestratorDeps
): Promise<RagOrchestratorResult> {
  const trimmedMessage = typeof params.message === 'string' ? params.message.trim() : '';
  if (!trimmedMessage) {
    return {
      statusCode: 400,
      body: { success: false, detail: 'A non-empty message is required.' },
    };
  }

  if (!isValidForwardableSupabaseJwt(params.accessToken)) {
    return {
      statusCode: 401,
      body: {
        success: false,
        detail: 'A verified Supabase session is required to use Document RAG. Please sign in again.',
      },
    };
  }

  const now = deps.now ? deps.now() : new Date();
  const intent = classifyFinancialIntent(trimmedMessage, now);

  // 1. Pure policy / general document questions -> preserve existing FastAPI RAG 100%
  if (!intent.needsCustomerData) {
    const upstream = await callDeployedFastApiRag(
      trimmedMessage,
      params.accessToken,
      params.sessionId,
      deps
    );
    if (!upstream.ok) {
      return {
        statusCode: upstream.status,
        body: { success: false, detail: upstream.errorDetail },
        intent: intent.primaryIntent,
        usedCustomerData: false,
        usedPolicyRag: true,
      };
    }
    return {
      statusCode: 200,
      body: {
        success: true,
        answer: upstream.answer,
        session_id: upstream.session_id || params.sessionId || crypto.randomUUID(),
        sources: upstream.sources || [],
      },
      intent: intent.primaryIntent,
      usedCustomerData: false,
      usedPolicyRag: true,
    };
  }

  // 2. Customer financial OR combined intent -> strictly authorize and fetch customer records first
  const customerPromise = fetchAuthorizedCustomerFinancialBundle(
    params.user,
    intent,
    deps.supabaseAdmin
  );

  const policyPromise = intent.needsPolicyRag
    ? callDeployedFastApiRag(trimmedMessage, params.accessToken, params.sessionId, deps)
    : Promise.resolve(null);

  const [customerRes, policyRes] = await Promise.all([customerPromise, policyPromise]);

  if (!customerRes.ok) {
    return {
      statusCode: customerRes.statusCode,
      body: {
        success: false,
        detail: customerRes.message,
        code: customerRes.code,
      },
      intent: intent.primaryIntent,
      usedCustomerData: true,
      usedPolicyRag: intent.needsPolicyRag,
    };
  }

  // If combined policy retrieval failed with auth error (401/403) or missing service secret (503), fail closed
  if (
    policyRes &&
    !policyRes.ok &&
    (policyRes.status === 401 ||
      policyRes.status === 403 ||
      policyRes.code === 'SERVICE_SECRET_MISSING' ||
      policyRes.code === 'SERVICE_SECRET_INVALID')
  ) {
    return {
      statusCode: policyRes.status,
      body: { success: false, detail: policyRes.errorDetail },
      intent: intent.primaryIntent,
      usedCustomerData: true,
      usedPolicyRag: true,
    };
  }

  const financialContext = buildCustomerFinancialContextPrompt(customerRes.bundle, intent);
  const policyAnswer = policyRes?.ok ? policyRes.answer || null : null;

  // Attempt Groq LLM synthesis if GROQ_API_KEY is configured on Express; otherwise use exact deterministic formatting
  const groqSynthesized = await synthesizeWithGroqIfConfigured(
    trimmedMessage,
    financialContext,
    policyAnswer,
    deps
  );

  let finalAnswer: string;
  if (groqSynthesized) {
    finalAnswer = groqSynthesized;
  } else {
    const structuredFinancialAnswer = formatDeterministicCustomerFinancialAnswer(
      customerRes.bundle,
      intent
    );
    if (intent.needsPolicyRag) {
      const policySection = policyAnswer
        ? `### Relevant Policy & Document Guidance\n${policyAnswer}`
        : `### Relevant Policy & Document Guidance\nAuthorized policy documents could not be retrieved right now (${policyRes?.errorDetail || 'service unavailable'}).`;
      finalAnswer = `${structuredFinancialAnswer}\n\n${policySection}`;
    } else {
      finalAnswer = structuredFinancialAnswer;
    }
  }

  return {
    statusCode: 200,
    body: {
      success: true,
      answer: finalAnswer,
      session_id: policyRes?.session_id || params.sessionId || crypto.randomUUID(),
      sources: policyRes?.ok && Array.isArray(policyRes.sources) ? policyRes.sources : [],
    },
    intent: intent.primaryIntent,
    usedCustomerData: true,
    usedPolicyRag: intent.needsPolicyRag,
  };
}
