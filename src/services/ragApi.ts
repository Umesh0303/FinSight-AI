/**
 * FinSight AI — Dedicated Deployed Document RAG API Service
 *
 * Connects the main FinSight AI frontend to the deployed FastAPI RAG backend
 * (https://finsight-rag-api-xsj0.onrender.com) for both Document RAG chat
 * (/api/v1/chat) and Admin Document Governance (/api/v1/ingest, /api/v1/documents/*).
 *
 * Security invariants:
 * - Authenticates strictly via supabase.auth.getSession() / refreshSession().
 * - Never reads browser storage token fallbacks.
 * - Never sends user_id, role, customer_id, account identifiers, or API secrets.
 * - Strips internal document_id and chunk_id before returning chat UI sources.
 * - Never falls back silently to Gemini on error or insufficient context.
 */

import { supabase } from '../lib/supabase';
import type {
  DocumentRagErrorCode,
  DocumentRagResponse,
  DocumentRagSource,
  RagAllowedRole,
  RagApprovalActionResult,
  RagApprovalStatus,
  RagApproveSectionsPayload,
  RagDeleteResult,
  RagDocumentSection,
  RagGovernanceDocument,
  RagIndexResult,
  RagIndexingStatus,
  RagIngestResult,
  RagSectionDecisionInput,
} from '../types/rag';

export const DEFAULT_RAG_API_BASE_URL = 'https://finsight-rag-api-xsj0.onrender.com';
export const RAG_CHAT_PATH = '/api/v1/chat';
export const RAG_ORCHESTRATED_CHAT_PATH = '/api/rag-chat';
export const RAG_INGEST_PATH = '/api/v1/ingest';
export const RAG_DOCUMENTS_PATH = '/api/v1/documents';
export const TOKEN_REFRESH_BUFFER_MS = 60_000;
/**
 * Render Free cold starts and LLM synthesis can take up to a minute.
 * Use a generous 90-second request timeout while avoiding indefinite hangs.
 */
export const DEFAULT_RAG_TIMEOUT_MS = 90_000;
export const DEFAULT_RAG_MUTATION_TIMEOUT_MS = 120_000;

export const VALID_RAG_ROLES: readonly RagAllowedRole[] = [
  'admin',
  'business_analyst',
  'risk_analyst',
  'customer',
] as const;

const VALID_APPROVAL_STATUSES: readonly RagApprovalStatus[] = [
  'pending',
  'approved',
  'rejected',
  'revoked',
  'superseded',
] as const;

const VALID_INDEXING_STATUSES: readonly RagIndexingStatus[] = [
  'not_indexed',
  'indexing',
  'indexed',
  'failed',
  'stale',
] as const;

export class DocumentRagError extends Error {
  public readonly code: DocumentRagErrorCode;
  public readonly status?: number;

  constructor(code: DocumentRagErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'DocumentRagError';
    this.code = code;
    this.status = status;
  }
}

export interface SupabaseSessionLike {
  access_token?: string | null;
  expires_at?: number | null;
  user?: { id?: string | null } | null;
}

export interface SupabaseAuthLike {
  getSession: () => Promise<{
    data: { session: SupabaseSessionLike | null };
    error: { message?: string } | null;
  }>;
  refreshSession: () => Promise<{
    data: { session: SupabaseSessionLike | null };
    error: { message?: string } | null;
  }>;
}

export interface DocumentRagRequestOptions {
  /** Override base URL (defaults to VITE_RAG_API_BASE_URL). */
  baseUrl?: string;
  /** Override timeout in milliseconds (defaults to 90s for Render cold starts). */
  timeoutMs?: number;
  /** Dependency-injected Supabase auth client for automated testing. */
  supabaseAuth?: SupabaseAuthLike | null;
  /** Dependency-injected fetch implementation for automated testing. */
  fetchImpl?: typeof fetch;
  /** Dependency-injected clock (ms since epoch) for automated testing. */
  now?: () => number;
}

export interface DocumentRagChatOptions extends DocumentRagRequestOptions {
  /** Optional conversation session_id returned by a previous /api/v1/chat turn. */
  sessionId?: string | null;
  /** Route through Express /api/rag-chat customer+policy orchestrator instead of direct FastAPI. */
  useCustomerOrchestrator?: boolean;
}

const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const LOCAL_DEMO_TOKEN_PREFIXES = ['demo', 'local', 'mock', 'test-token', 'finsight_'];

function decodeBase64UrlToString(segment: string): string | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLength = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLength);

    if (typeof atob === 'function') {
      return atob(padded);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    return null;
  } catch {
    return null;
  }
}

export interface ParsedJwtMetadata {
  sub: string;
  exp: number;
  iss?: string;
}

/**
 * Validates that a token has the structure of a genuine Supabase Auth JWT
 * (3 base64url segments, valid JSON header/payload, non-empty subject and numeric exp).
 * Rejects local/demo tokens, opaque strings, and malformed tokens.
 */
export function validateSupabaseJwtFormat(token: unknown): ParsedJwtMetadata | null {
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  for (const prefix of LOCAL_DEMO_TOKEN_PREFIXES) {
    if (lower.startsWith(prefix)) return null;
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3) return null;
  if (!parts.every((part) => part.length > 0 && BASE64URL_SEGMENT_RE.test(part))) {
    return null;
  }

  const headerRaw = decodeBase64UrlToString(parts[0]);
  const payloadRaw = decodeBase64UrlToString(parts[1]);
  if (!headerRaw || !payloadRaw) return null;

  try {
    const header = JSON.parse(headerRaw);
    const payload = JSON.parse(payloadRaw);
    if (!header || typeof header !== 'object' || typeof header.alg !== 'string' || header.alg.toLowerCase() === 'none') {
      return null;
    }
    if (!payload || typeof payload !== 'object') return null;

    const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    const exp = typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : 0;
    const iss = typeof payload.iss === 'string' ? payload.iss : undefined;

    if (!sub || exp <= 0) return null;

    // Reject obviously synthetic local/demo issuers
    if (iss && /(^local|demo|mock|finsight-local)/i.test(iss)) {
      return null;
    }

    return { sub, exp, iss };
  } catch {
    return null;
  }
}

/**
 * Resolves and validates the Document RAG API base URL from VITE_RAG_API_BASE_URL.
 */
export function resolveRagApiBaseUrl(overrideBaseUrl?: string): string {
  let envUrl = '';
  try {
    const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
    if (metaEnv && typeof metaEnv.VITE_RAG_API_BASE_URL === 'string') {
      envUrl = metaEnv.VITE_RAG_API_BASE_URL;
    }
  } catch {
    // ignore in non-Vite runtimes
  }

  if (!envUrl && typeof process !== 'undefined' && process.env?.VITE_RAG_API_BASE_URL) {
    envUrl = process.env.VITE_RAG_API_BASE_URL;
  }

  const candidate = (overrideBaseUrl ?? envUrl ?? '').trim() || DEFAULT_RAG_API_BASE_URL;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Document RAG service configuration is invalid. Please contact an administrator.'
    );
  }

  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');

  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Document RAG service URL must use HTTPS.'
    );
  }

  return candidate.replace(/\/+$/, '');
}

// Single-flight promise to avoid competing concurrent Supabase refreshSession calls
let activeRagRefreshPromise: Promise<SupabaseSessionLike | null> | null = null;

async function refreshSupabaseSessionOnce(
  authClient: SupabaseAuthLike
): Promise<SupabaseSessionLike | null> {
  if (activeRagRefreshPromise) {
    return activeRagRefreshPromise;
  }

  activeRagRefreshPromise = (async () => {
    try {
      const { data, error } = await authClient.refreshSession();
      if (error || !data?.session) {
        return null;
      }
      return data.session;
    } catch {
      return null;
    } finally {
      activeRagRefreshPromise = null;
    }
  })();

  return activeRagRefreshPromise;
}

/**
 * Obtains a verified, unexpired Supabase access token strictly from Supabase Auth.
 * - Checks supabase.auth.getSession().
 * - Validates genuine JWT format.
 * - Refreshes via supabase.auth.refreshSession() if expired or within 60s of expiry.
 * - Never reads browser storage or demo tokens.
 * - Fails closed with UNAUTHENTICATED if no valid Supabase session exists.
 */
export async function getVerifiedSupabaseAccessToken(
  options?: Pick<DocumentRagRequestOptions, 'supabaseAuth' | 'now'>
): Promise<string> {
  const authClient: SupabaseAuthLike | null =
    options?.supabaseAuth !== undefined
      ? options.supabaseAuth
      : supabase
      ? (supabase.auth as unknown as SupabaseAuthLike)
      : null;

  const nowMs = options?.now ? options.now() : Date.now();

  if (!authClient) {
    throw new DocumentRagError(
      'UNAUTHENTICATED',
      'Sign in with a valid Supabase account is required to use Document RAG.'
    );
  }

  let session: SupabaseSessionLike | null = null;
  try {
    const { data, error } = await authClient.getSession();
    if (error || !data?.session) {
      throw new DocumentRagError(
        'UNAUTHENTICATED',
        'Please sign in with your account to use Document RAG.'
      );
    }
    session = data.session;
  } catch (err) {
    if (err instanceof DocumentRagError) throw err;
    throw new DocumentRagError(
      'UNAUTHENTICATED',
      'Unable to verify your authentication session. Please sign in again to use Document RAG.'
    );
  }

  const rawToken = session.access_token;
  const jwtMeta = validateSupabaseJwtFormat(rawToken);
  if (!rawToken || !jwtMeta) {
    throw new DocumentRagError(
      'UNAUTHENTICATED',
      'A valid Supabase authentication session is required for Document RAG. Please sign in again.'
    );
  }

  // Determine expiration from session.expires_at (seconds) and JWT exp (seconds), using the earliest bound
  const sessionExpMs =
    typeof session.expires_at === 'number' && Number.isFinite(session.expires_at)
      ? session.expires_at * 1000
      : null;
  const jwtExpMs = jwtMeta.exp * 1000;
  const effectiveExpMs = sessionExpMs !== null ? Math.min(sessionExpMs, jwtExpMs) : jwtExpMs;

  const needsRefresh = effectiveExpMs - nowMs <= TOKEN_REFRESH_BUFFER_MS;
  if (!needsRefresh) {
    return rawToken.trim();
  }

  // Session is expired or approaching expiration — refresh through Supabase Auth
  const refreshedSession = await refreshSupabaseSessionOnce(authClient);
  const refreshedToken = refreshedSession?.access_token;
  const refreshedMeta = validateSupabaseJwtFormat(refreshedToken);

  if (!refreshedSession || !refreshedToken || !refreshedMeta) {
    throw new DocumentRagError(
      'UNAUTHENTICATED',
      'Your authentication session has expired and could not be refreshed. Please sign in again.'
    );
  }

  const refreshedSessionExpMs =
    typeof refreshedSession.expires_at === 'number' && Number.isFinite(refreshedSession.expires_at)
      ? refreshedSession.expires_at * 1000
      : null;
  const refreshedJwtExpMs = refreshedMeta.exp * 1000;
  const refreshedEffectiveExpMs =
    refreshedSessionExpMs !== null
      ? Math.min(refreshedSessionExpMs, refreshedJwtExpMs)
      : refreshedJwtExpMs;

  if (refreshedEffectiveExpMs <= nowMs) {
    throw new DocumentRagError(
      'UNAUTHENTICATED',
      'Your refreshed authentication session is already expired. Please sign in again.'
    );
  }

  return refreshedToken.trim();
}

/**
 * Extracts a safe, short user-facing validation message from 4xx FastAPI error bodies
 * without ever exposing JWTs, stack traces, SQL errors, or secrets.
 */
async function extractSafeValidationDetail(response: Response): Promise<string | null> {
  try {
    const body = await response.json();
    if (!body || typeof body !== 'object') return null;

    let rawDetail: string | null = null;
    const rec = body as Record<string, unknown>;
    if (typeof rec.detail === 'string') {
      rawDetail = rec.detail;
    } else if (Array.isArray(rec.detail) && rec.detail.length > 0) {
      const first = rec.detail[0] as Record<string, unknown> | undefined;
      if (first && typeof first.msg === 'string') {
        rawDetail = first.msg;
      }
    } else if (typeof rec.message === 'string') {
      rawDetail = rec.message;
    }

    if (!rawDetail) return null;
    const cleaned = rawDetail.trim();
    if (!cleaned || cleaned.length > 260) return null;

    // Reject anything resembling stack traces, JWTs, secrets, or raw DB internals
    if (
      /traceback|exception|stack|eyJ[A-Za-z0-9_-]+\.|Bearer\s+|postgres|psycopg|sqlalchemy|secret|api_key/i.test(
        cleaned
      )
    ) {
      return null;
    }
    return cleaned;
  } catch {
    return null;
  }
}

/**
 * Shared authenticated fetch helper for all FastAPI RAG API endpoints.
 * Strictly authenticates via getVerifiedSupabaseAccessToken() and maps errors safely.
 */
async function executeAuthenticatedRagRequest(
  path: string,
  init: {
    method: 'GET' | 'POST' | 'DELETE';
    jsonBody?: object;
    formData?: FormData;
    useSameOriginPath?: boolean;
  },
  options?: DocumentRagRequestOptions,
  defaultTimeoutMs = DEFAULT_RAG_TIMEOUT_MS
): Promise<unknown> {
  const accessToken = await getVerifiedSupabaseAccessToken({
    supabaseAuth: options?.supabaseAuth,
    now: options?.now,
  });

  const endpointUrl = init.useSameOriginPath && !options?.baseUrl
    ? path
    : `${resolveRagApiBaseUrl(options?.baseUrl)}${path}`;

  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : defaultTimeoutMs;

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new DocumentRagError(
      'NETWORK_ERROR',
      'Unable to reach the Document RAG service in this environment.'
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  let body: BodyInit | undefined;

  if (init.formData) {
    // Let fetch/browser compute multipart/form-data boundary automatically
    body = init.formData;
  } else if (init.jsonBody !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.jsonBody);
  }

  const controller = new AbortController();
  let didTimeout = false;
  const timeoutId = setTimeout(() => {
    didTimeout = true;
    try {
      controller.abort();
    } catch {
      // ignore abort errors
    }
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(endpointUrl, {
      method: init.method,
      headers,
      body,
      signal: controller.signal,
    });
  } catch (err: unknown) {
    const isAbort =
      didTimeout ||
      (err instanceof Error && err.name === 'AbortError');

    if (isAbort) {
      throw new DocumentRagError(
        'TIMEOUT',
        'The Document RAG service is taking longer than expected to respond. It may be starting up—please try again in a moment.'
      );
    }

    throw new DocumentRagError(
      'NETWORK_ERROR',
      'The Document RAG service could not be reached. Please verify your network connection and try again.'
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    if (response.status === 401) {
      throw new DocumentRagError(
        'UNAUTHORIZED',
        'Your session is invalid or expired. Please sign in again to use Document RAG.',
        401
      );
    }
    if (response.status === 403) {
      let safeForbiddenDetail: string | null = null;
      if (init.useSameOriginPath) {
        try {
          const cloned = response.clone();
          const parsed403 = (await cloned.json()) as Record<string, unknown> | null;
          const allowedCodes = new Set([
            'MISSING_CUSTOMER_MAPPING',
            'INVALID_CUSTOMER_MAPPING',
            'CUSTOMER_INACTIVE',
            'CROSS_CUSTOMER_ACCESS_DENIED',
            'ACCOUNT_INACTIVE',
            'UNASSIGNED_ROLE',
          ]);
          if (parsed403 && typeof parsed403.code === 'string' && allowedCodes.has(parsed403.code)) {
            safeForbiddenDetail = await extractSafeValidationDetail(response);
          }
        } catch {
          safeForbiddenDetail = null;
        }
      }
      throw new DocumentRagError(
        'FORBIDDEN',
        safeForbiddenDetail ||
          'Your authenticated account is not authorized to access this Document RAG operation.',
        403
      );
    }
    if (response.status === 503) {
      throw new DocumentRagError(
        'SERVICE_UNAVAILABLE',
        'The authentication provider or Document RAG backend is temporarily unavailable. Please try again shortly.',
        503
      );
    }
    if (response.status === 400 || response.status === 404 || response.status === 409 || response.status === 422) {
      const safeDetail = await extractSafeValidationDetail(response);
      throw new DocumentRagError(
        'VALIDATION_ERROR',
        safeDetail || 'The Document RAG service rejected the request due to invalid input or document state.',
        response.status
      );
    }

    throw new DocumentRagError(
      'HTTP_ERROR',
      'The Document RAG service could not complete your request right now. Please try again shortly.',
      response.status
    );
  }

  if (response.status === 204) {
    return { success: true };
  }

  try {
    const rawText = await response.text();
    if (rawText.trim().length === 0 && init.method === 'DELETE') {
      return { success: true };
    }
    return JSON.parse(rawText);
  } catch {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received an invalid response from the Document RAG service. Please try again.'
    );
  }
}

function normalizeApprovalStatus(val: unknown): RagApprovalStatus {
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase() as RagApprovalStatus;
    if ((VALID_APPROVAL_STATUSES as readonly string[]).includes(lower)) {
      return lower;
    }
  }
  return 'pending';
}

function normalizeIndexingStatus(val: unknown): RagIndexingStatus {
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase() as RagIndexingStatus;
    if ((VALID_INDEXING_STATUSES as readonly string[]).includes(lower)) {
      return lower;
    }
  }
  return 'not_indexed';
}

function normalizeRoleArray(val: unknown): RagAllowedRole[] {
  if (!Array.isArray(val)) return [];
  const validSet = new Set<string>(VALID_RAG_ROLES);
  const deduped = new Set<RagAllowedRole>();
  for (const item of val) {
    if (typeof item === 'string') {
      const lower = item.trim().toLowerCase();
      if (validSet.has(lower)) {
        deduped.add(lower as RagAllowedRole);
      }
    }
  }
  return Array.from(deduped);
}

function asFiniteNumber(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function asOptionalString(val: unknown): string | null {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

export function normalizeGovernanceDocument(raw: unknown): RagGovernanceDocument {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received malformed document metadata from the Document RAG service.'
    );
  }

  const r = raw as Record<string, unknown>;
  const id = asOptionalString(r.id) ?? asOptionalString(r.document_id);
  if (!id) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received a document record without an identifier from the Document RAG service.'
    );
  }

  const filename =
    asOptionalString(r.filename) ??
    asOptionalString(r.source_filename) ??
    asOptionalString(r.original_filename) ??
    asOptionalString(r.source) ??
    asOptionalString(r.title) ??
    'Untitled Document';

  return {
    id,
    filename,
    title: asOptionalString(r.title) ?? filename,
    file_type: asOptionalString(r.file_type) ?? asOptionalString(r.file_extension),
    file_size_bytes:
      typeof r.file_size_bytes === 'number' && Number.isFinite(r.file_size_bytes)
        ? r.file_size_bytes
        : null,
    approval_status: normalizeApprovalStatus(r.approval_status),
    indexing_status: normalizeIndexingStatus(r.indexing_status),
    approval_version: asFiniteNumber(r.approval_version, 0),
    section_count: asFiniteNumber(r.section_count, 0),
    approved_section_count:
      typeof r.approved_section_count === 'number' ? r.approved_section_count : undefined,
    excluded_section_count:
      typeof r.excluded_section_count === 'number' ? r.excluded_section_count : undefined,
    quarantined_section_count: asFiniteNumber(r.quarantined_section_count, 0),
    chunk_count: typeof r.chunk_count === 'number' ? r.chunk_count : undefined,
    decision_reason: asOptionalString(r.decision_reason),
    error_message: asOptionalString(r.error_message) ?? asOptionalString(r.indexing_error),
    created_at: asOptionalString(r.created_at),
    updated_at: asOptionalString(r.updated_at),
    approved_at: asOptionalString(r.approved_at),
    indexed_at: asOptionalString(r.indexed_at),
  };
}

export function normalizeDocumentSection(raw: unknown, fallbackIndex: number): RagDocumentSection {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received malformed section metadata from the Document RAG service.'
    );
  }

  const r = raw as Record<string, unknown>;
  const id = asOptionalString(r.id) ?? asOptionalString(r.section_id);
  if (!id) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received a section record without an identifier from the Document RAG service.'
    );
  }

  const rawReviewStatus = asOptionalString(r.review_status)?.toLowerCase();
  const review_status: 'pending' | 'approved' | 'excluded' =
    rawReviewStatus === 'approved' || rawReviewStatus === 'excluded'
      ? rawReviewStatus
      : 'pending';

  const pageNumber =
    typeof r.page_number === 'number' && Number.isFinite(r.page_number)
      ? r.page_number
      : typeof r.page_start === 'number' && Number.isFinite(r.page_start)
      ? r.page_start
      : null;

  return {
    id,
    section_index: asFiniteNumber(r.section_index, fallbackIndex),
    section_title: asOptionalString(r.section_title) ?? asOptionalString(r.title),
    page_number: pageNumber,
    page_start:
      typeof r.page_start === 'number' && Number.isFinite(r.page_start) ? r.page_start : null,
    page_end:
      typeof r.page_end === 'number' && Number.isFinite(r.page_end) ? r.page_end : null,
    content:
      typeof r.content === 'string'
        ? r.content
        : typeof r.content_preview === 'string'
        ? r.content_preview
        : typeof r.text === 'string'
        ? r.text
        : '',
    classifier_suggested_roles: normalizeRoleArray(
      r.classifier_suggested_roles ?? r.suggested_roles
    ),
    classifier_quarantined: Boolean(r.classifier_quarantined),
    classifier_quarantine_reason:
      asOptionalString(r.classifier_quarantine_reason) ??
      asOptionalString(r.quarantine_reason),
    classifier_sensitivity: asOptionalString(r.classifier_sensitivity),
    classifier_confidence:
      typeof r.classifier_confidence === 'number' && Number.isFinite(r.classifier_confidence)
        ? r.classifier_confidence
        : null,
    review_status,
    approved_roles: normalizeRoleArray(r.approved_roles),
    quarantine_resolution_reason: asOptionalString(r.quarantine_resolution_reason),
    exclusion_reason: asOptionalString(r.exclusion_reason),
  };
}

/**
 * Validates and sanitizes the JSON payload returned by POST /api/v1/chat.
 * Strips internal identifiers (document_id, chunk_id) before exposing sources to the UI.
 */
export function validateAndSanitizeRagResponse(payload: unknown): DocumentRagResponse {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received an unexpected response format from the Document RAG service. Please try again.'
    );
  }

  const record = payload as Record<string, unknown>;

  if (record.success !== true) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'The Document RAG service did not return a valid answer. Please try again.'
    );
  }

  if (typeof record.answer !== 'string' || record.answer.trim().length === 0) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'The Document RAG service returned an empty or malformed answer. Please try again.'
    );
  }

  const sanitizedSources: DocumentRagSource[] = [];
  if (record.sources !== undefined && record.sources !== null) {
    if (!Array.isArray(record.sources)) {
      throw new DocumentRagError(
        'INVALID_RESPONSE',
        'The Document RAG service returned malformed source metadata. Please try again.'
      );
    }

    for (const entry of record.sources) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new DocumentRagError(
          'INVALID_RESPONSE',
          'The Document RAG service returned an invalid source citation entry. Please try again.'
        );
      }

      const srcRecord = entry as Record<string, unknown>;
      if (typeof srcRecord.source !== 'string' || srcRecord.source.trim().length === 0) {
        throw new DocumentRagError(
          'INVALID_RESPONSE',
          'The Document RAG service returned a source entry without a filename. Please try again.'
        );
      }

      const pageNumber =
        typeof srcRecord.page_number === 'number' && Number.isFinite(srcRecord.page_number)
          ? srcRecord.page_number
          : null;

      const sectionTitle =
        typeof srcRecord.section_title === 'string' && srcRecord.section_title.trim().length > 0
          ? srcRecord.section_title.trim()
          : null;

      // Explicitly omit internal document_id and chunk_id from UI-bound source objects
      sanitizedSources.push({
        source: srcRecord.source.trim(),
        pageNumber,
        sectionTitle,
      });
    }
  }

  const sessionId =
    typeof record.session_id === 'string' && record.session_id.trim().length > 0
      ? record.session_id.trim()
      : null;

  return {
    success: true,
    // Preserve exact returned answer verbatim (including insufficient-context messages)
    answer: record.answer,
    sessionId,
    sources: sanitizedSources,
  };
}

/**
 * Sends a user question to the authenticated Express Document RAG proxy endpoint
 * (POST /api/rag-chat), which forwards both the verified Supabase JWT and the
 * server-only service authentication header to the Python FastAPI RAG backend.
 * Browser clients never call Python /api/v1/chat directly and never handle service secrets.
 * Sends ONLY `{ message }` (plus optional `session_id` on follow-up turns).
 */
export async function sendDocumentRagMessage(
  message: string,
  options?: DocumentRagChatOptions
): Promise<DocumentRagResponse> {
  const trimmedMessage = typeof message === 'string' ? message.trim() : '';
  if (!trimmedMessage) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Please enter a question before querying Document RAG.'
    );
  }

  const jsonBody: Record<string, unknown> = {
    message: trimmedMessage,
  };

  if (typeof options?.sessionId === 'string' && options.sessionId.trim().length > 0) {
    jsonBody.session_id = options.sessionId.trim();
  }

  const parsedJson = await executeAuthenticatedRagRequest(
    RAG_ORCHESTRATED_CHAT_PATH,
    {
      method: 'POST',
      jsonBody,
      useSameOriginPath: !options?.baseUrl,
    },
    options,
    DEFAULT_RAG_TIMEOUT_MS
  );

  return validateAndSanitizeRagResponse(parsedJson);
}

// =============================================================================
// DEPLOYED FASTAPI DOCUMENT GOVERNANCE ENDPOINTS (ADMIN ONLY ON BACKEND)
// =============================================================================

/**
 * POST /api/v1/ingest
 * Uploads a single file (multipart/form-data with field "file" ONLY) for parsing,
 * section splitting, and pending-approval staging.
 */
export async function ingestRagDocument(
  file: File,
  options?: DocumentRagRequestOptions
): Promise<RagIngestResult> {
  if (!file) {
    throw new DocumentRagError('VALIDATION_ERROR', 'Please select a document file to ingest.');
  }

  const formData = new FormData();
  formData.append('file', file);

  const raw = await executeAuthenticatedRagRequest(
    RAG_INGEST_PATH,
    {
      method: 'POST',
      formData,
    },
    options,
    DEFAULT_RAG_MUTATION_TIMEOUT_MS
  );

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received an invalid ingest response from the Document RAG service.'
    );
  }

  const r = raw as Record<string, unknown>;
  const nestedDoc =
    r.document && typeof r.document === 'object' && !Array.isArray(r.document)
      ? normalizeGovernanceDocument(r.document)
      : null;

  const documentId =
    asOptionalString(r.document_id) ??
    asOptionalString(r.id) ??
    nestedDoc?.id ??
    '';

  if (!documentId) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Ingest response did not include a document identifier.'
    );
  }

  const filename =
    asOptionalString(r.filename) ??
    asOptionalString(r.source_filename) ??
    nestedDoc?.filename ??
    file.name;

  return {
    document_id: documentId,
    filename,
    approval_status: normalizeApprovalStatus(r.approval_status ?? nestedDoc?.approval_status),
    indexing_status: normalizeIndexingStatus(r.indexing_status ?? nestedDoc?.indexing_status),
    section_count: asFiniteNumber(r.section_count ?? nestedDoc?.section_count, 0),
    quarantined_section_count: asFiniteNumber(
      r.quarantined_section_count ?? nestedDoc?.quarantined_section_count,
      0
    ),
    duplicate: Boolean(r.duplicate ?? r.is_duplicate),
    message: asOptionalString(r.message),
    document: nestedDoc,
  };
}

/**
 * GET /api/v1/documents
 * Lists all governance documents from the deployed FastAPI RAG backend.
 */
export async function listRagDocuments(
  options?: DocumentRagRequestOptions
): Promise<{ documents: RagGovernanceDocument[] }> {
  const raw = await executeAuthenticatedRagRequest(
    RAG_DOCUMENTS_PATH,
    { method: 'GET' },
    options,
    DEFAULT_RAG_TIMEOUT_MS
  );

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received an invalid document list from the Document RAG service.'
    );
  }

  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.documents)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Document list response is missing the documents array.'
    );
  }

  return {
    documents: r.documents.map((item) => normalizeGovernanceDocument(item)),
  };
}

/**
 * GET /api/v1/documents/{documentId}
 * Fetches document metadata and its parsed sections for Admin review & approval.
 */
export async function getRagDocumentDetails(
  documentId: string,
  options?: DocumentRagRequestOptions
): Promise<{ document: RagGovernanceDocument; sections: RagDocumentSection[] }> {
  const cleanId = typeof documentId === 'string' ? documentId.trim() : '';
  if (!cleanId) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A valid document ID is required.');
  }

  const raw = await executeAuthenticatedRagRequest(
    `${RAG_DOCUMENTS_PATH}/${encodeURIComponent(cleanId)}`,
    { method: 'GET' },
    options,
    DEFAULT_RAG_TIMEOUT_MS
  );

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Received invalid document details from the Document RAG service.'
    );
  }

  const r = raw as Record<string, unknown>;
  if (!r.document || !Array.isArray(r.sections)) {
    throw new DocumentRagError(
      'INVALID_RESPONSE',
      'Document details response is missing document metadata or sections.'
    );
  }

  return {
    document: normalizeGovernanceDocument(r.document),
    sections: r.sections.map((sec, idx) => normalizeDocumentSection(sec, idx)),
  };
}

/**
 * POST /api/v1/documents/{documentId}/approve
 * Submits Admin per-section review decisions (review_status, approved_roles,
 * quarantine_resolution_reason, exclusion_reason) and optional decision_reason.
 */
export async function approveRagDocumentSections(
  documentId: string,
  payload: RagApproveSectionsPayload,
  options?: DocumentRagRequestOptions
): Promise<RagApprovalActionResult> {
  const cleanId = typeof documentId === 'string' ? documentId.trim() : '';
  if (!cleanId) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A valid document ID is required.');
  }

  if (
    !payload ||
    !Array.isArray(payload.section_decisions) ||
    payload.section_decisions.length === 0
  ) {
    throw new DocumentRagError(
      'VALIDATION_ERROR',
      'At least one section review decision is required for approval.'
    );
  }

  const sanitizedSectionDecisions: RagSectionDecisionInput[] = payload.section_decisions.map(
    (sec) => {
      const sectionId = typeof sec.section_id === 'string' ? sec.section_id.trim() : '';
      if (!sectionId) {
        throw new DocumentRagError(
          'VALIDATION_ERROR',
          'Every section decision requires a section_id.'
        );
      }
      if (sec.review_status !== 'approved' && sec.review_status !== 'excluded') {
        throw new DocumentRagError(
          'VALIDATION_ERROR',
          'Section review_status must be either "approved" or "excluded".'
        );
      }

      const approvedRoles =
        sec.review_status === 'approved' ? normalizeRoleArray(sec.approved_roles) : [];

      if (sec.review_status === 'approved' && approvedRoles.length === 0) {
        throw new DocumentRagError(
          'VALIDATION_ERROR',
          'Every approved section must specify at least one permitted role.'
        );
      }

      const exclusionReason =
        typeof sec.exclusion_reason === 'string' ? sec.exclusion_reason.trim() : '';
      if (sec.review_status === 'excluded' && !exclusionReason) {
        throw new DocumentRagError(
          'VALIDATION_ERROR',
          'An exclusion reason is required for every excluded section.'
        );
      }

      const quarantineReason =
        typeof sec.quarantine_resolution_reason === 'string'
          ? sec.quarantine_resolution_reason.trim()
          : '';

      // Construct a fresh object with ONLY the 5 schema-allowed keys so FastAPI
      // ConfigDict(extra="forbid") never receives extra UI/metadata properties.
      return {
        section_id: sectionId,
        review_status: sec.review_status,
        approved_roles: approvedRoles,
        quarantine_resolution_reason:
          sec.review_status === 'approved' && quarantineReason ? quarantineReason : null,
        exclusion_reason: sec.review_status === 'excluded' ? exclusionReason : null,
      };
    }
  );

  const trimmedDecisionReason =
    typeof payload.decision_reason === 'string' ? payload.decision_reason.trim() : '';

  const jsonBody: RagApproveSectionsPayload = {
    section_decisions: sanitizedSectionDecisions,
    decision_reason: trimmedDecisionReason ? trimmedDecisionReason : null,
  };

  const raw = await executeAuthenticatedRagRequest(
    `${RAG_DOCUMENTS_PATH}/${encodeURIComponent(cleanId)}/approve`,
    {
      method: 'POST',
      jsonBody,
    },
    options,
    DEFAULT_RAG_TIMEOUT_MS
  );

  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    success: r.success !== false,
    message: asOptionalString(r.message),
    document:
      r.document && typeof r.document === 'object' && !Array.isArray(r.document)
        ? normalizeGovernanceDocument(r.document)
        : null,
  };
}

/**
 * POST /api/v1/documents/{documentId}/index
 * Indexes an approved document's approved sections into pgvector (no body or file required).
 */
export async function indexRagDocument(
  documentId: string,
  options?: DocumentRagRequestOptions
): Promise<RagIndexResult> {
  const cleanId = typeof documentId === 'string' ? documentId.trim() : '';
  if (!cleanId) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A valid document ID is required.');
  }

  const raw = await executeAuthenticatedRagRequest(
    `${RAG_DOCUMENTS_PATH}/${encodeURIComponent(cleanId)}/index`,
    { method: 'POST' },
    options,
    DEFAULT_RAG_MUTATION_TIMEOUT_MS
  );

  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const nestedDoc =
    r.document && typeof r.document === 'object' && !Array.isArray(r.document)
      ? normalizeGovernanceDocument(r.document)
      : null;

  return {
    success: r.success !== false,
    message: asOptionalString(r.message),
    document_id: asOptionalString(r.document_id) ?? nestedDoc?.id ?? cleanId,
    chunk_count:
      typeof r.chunk_count === 'number'
        ? r.chunk_count
        : typeof nestedDoc?.chunk_count === 'number'
        ? nestedDoc.chunk_count
        : null,
    indexing_status:
      r.indexing_status !== undefined
        ? normalizeIndexingStatus(r.indexing_status)
        : nestedDoc?.indexing_status ?? null,
    document: nestedDoc,
  };
}

/**
 * POST /api/v1/documents/{documentId}/reject
 * Rejects a document with a mandatory decision_reason.
 */
export async function rejectRagDocument(
  documentId: string,
  decisionReason: string,
  options?: DocumentRagRequestOptions
): Promise<RagApprovalActionResult> {
  const cleanId = typeof documentId === 'string' ? documentId.trim() : '';
  const cleanReason = typeof decisionReason === 'string' ? decisionReason.trim() : '';

  if (!cleanId) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A valid document ID is required.');
  }
  if (!cleanReason) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A decision reason is required to reject a document.');
  }

  const raw = await executeAuthenticatedRagRequest(
    `${RAG_DOCUMENTS_PATH}/${encodeURIComponent(cleanId)}/reject`,
    {
      method: 'POST',
      jsonBody: { decision_reason: cleanReason },
    },
    options,
    DEFAULT_RAG_TIMEOUT_MS
  );

  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    success: r.success !== false,
    message: asOptionalString(r.message),
    document:
      r.document && typeof r.document === 'object' && !Array.isArray(r.document)
        ? normalizeGovernanceDocument(r.document)
        : null,
  };
}

/**
 * POST /api/v1/documents/{documentId}/revoke
 * Revokes an approved/indexed document with a mandatory decision_reason.
 */
export async function revokeRagDocument(
  documentId: string,
  decisionReason: string,
  options?: DocumentRagRequestOptions
): Promise<RagApprovalActionResult> {
  const cleanId = typeof documentId === 'string' ? documentId.trim() : '';
  const cleanReason = typeof decisionReason === 'string' ? decisionReason.trim() : '';

  if (!cleanId) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A valid document ID is required.');
  }
  if (!cleanReason) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A decision reason is required to revoke a document.');
  }

  const raw = await executeAuthenticatedRagRequest(
    `${RAG_DOCUMENTS_PATH}/${encodeURIComponent(cleanId)}/revoke`,
    {
      method: 'POST',
      jsonBody: { decision_reason: cleanReason },
    },
    options,
    DEFAULT_RAG_TIMEOUT_MS
  );

  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    success: r.success !== false,
    message: asOptionalString(r.message),
    document:
      r.document && typeof r.document === 'object' && !Array.isArray(r.document)
        ? normalizeGovernanceDocument(r.document)
        : null,
  };
}

/**
 * DELETE /api/v1/documents/{documentId}
 * Permanently deletes a document, its sections, its pgvector chunks, and its stored file.
 * Strictly authenticates via getVerifiedSupabaseAccessToken() with no client-supplied role/user_id.
 */
export async function deleteRagDocument(
  documentId: string,
  options?: DocumentRagRequestOptions
): Promise<RagDeleteResult> {
  const cleanId = typeof documentId === 'string' ? documentId.trim() : '';
  if (!cleanId) {
    throw new DocumentRagError('VALIDATION_ERROR', 'A valid document ID is required.');
  }

  const raw = await executeAuthenticatedRagRequest(
    `${RAG_DOCUMENTS_PATH}/${encodeURIComponent(cleanId)}`,
    {
      method: 'DELETE',
    },
    options,
    DEFAULT_RAG_TIMEOUT_MS
  );

  const r =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    success: r.success !== false,
    document_id: asOptionalString(r.document_id) ?? cleanId,
    message: asOptionalString(r.message),
  };
}
