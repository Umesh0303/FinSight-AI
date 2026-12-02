/**
 * FinSight AI — Deployed Document RAG Integration Verification Suite
 *
 * Verifies all functional, authentication, security, rendering, and preservation
 * requirements for integrating the deployed Document RAG API alongside Fin AI Gemini.
 */

import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_RAG_API_BASE_URL,
  DEFAULT_RAG_TIMEOUT_MS,
  DocumentRagError,
  RAG_CHAT_PATH,
  RAG_ORCHESTRATED_CHAT_PATH,
  RAG_DOCUMENTS_PATH,
  RAG_INGEST_PATH,
  approveRagDocumentSections,
  deleteRagDocument,
  getRagDocumentDetails,
  getVerifiedSupabaseAccessToken,
  indexRagDocument,
  ingestRagDocument,
  listRagDocuments,
  rejectRagDocument,
  resolveRagApiBaseUrl,
  revokeRagDocument,
  sendDocumentRagMessage,
  validateAndSanitizeRagResponse,
  validateSupabaseJwtFormat,
  type SupabaseAuthLike,
} from '../src/services/ragApi';
import { DocumentRagSources } from '../src/components/chat/DocumentRagSources';
import { AssistantModeSelector } from '../src/components/chat/AssistantModeSelector';

let passCount = 0;
let failCount = 0;

function assert(description: string, condition: boolean, details?: string) {
  if (condition) {
    console.log(`[PASS] ${description}`);
    passCount++;
  } else {
    console.error(`[FAIL] ${description}${details ? ` — ${details}` : ''}`);
    failCount++;
  }
}

function makeFakeJwt(payload: Record<string, unknown>, header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' }): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${encode(header)}.${encode(payload)}.signature_segment_abc123`;
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

async function runTests() {
  console.log('==============================================================================');
  console.log('FinSight AI — Deployed Document RAG Integration & Security Test Suite');
  console.log('==============================================================================\n');

  const fixedNowMs = 1_800_000_000_000; // Fixed epoch ms for deterministic expiry tests
  const fixedNowSec = Math.floor(fixedNowMs / 1000);
  const validExpSec = fixedNowSec + 600; // 10 minutes ahead
  const nearExpirySec = fixedNowSec + 30; // 30 seconds ahead (inside 60s refresh window)
  const expiredSec = fixedNowSec - 120; // expired 2 minutes ago

  const validJwt = makeFakeJwt({
    sub: '11111111-2222-3333-4444-555555555555',
    aud: 'authenticated',
    iss: 'https://ncfzjltffljconwihvpk.supabase.co/auth/v1',
    exp: validExpSec,
  });

  const refreshedJwt = makeFakeJwt({
    sub: '11111111-2222-3333-4444-555555555555',
    aud: 'authenticated',
    iss: 'https://ncfzjltffljconwihvpk.supabase.co/auth/v1',
    exp: fixedNowSec + 3600,
  });

  const expiringJwt = makeFakeJwt({
    sub: '11111111-2222-3333-4444-555555555555',
    aud: 'authenticated',
    iss: 'https://ncfzjltffljconwihvpk.supabase.co/auth/v1',
    exp: nearExpirySec,
  });

  const expiredJwt = makeFakeJwt({
    sub: '11111111-2222-3333-4444-555555555555',
    aud: 'authenticated',
    iss: 'https://ncfzjltffljconwihvpk.supabase.co/auth/v1',
    exp: expiredSec,
  });

  // ---------------------------------------------------------------------------
  // GROUP 1: Base URL & Timeout Configuration
  // ---------------------------------------------------------------------------
  console.log('--- GROUP 1: Endpoint & Configuration ---');
  assert(
    'Default RAG API base URL matches deployed Render service',
    resolveRagApiBaseUrl() === 'https://finsight-rag-api-xsj0.onrender.com',
    `Got: ${resolveRagApiBaseUrl()}`
  );
  assert(
    'Trailing slashes are stripped cleanly from base URL override',
    resolveRagApiBaseUrl('https://finsight-rag-api-xsj0.onrender.com///') === DEFAULT_RAG_API_BASE_URL
  );
  assert(
    'Default timeout is generous (>= 60s) for Render Free cold starts',
    DEFAULT_RAG_TIMEOUT_MS >= 60_000,
    `Timeout: ${DEFAULT_RAG_TIMEOUT_MS}ms`
  );

  // ---------------------------------------------------------------------------
  // GROUP 2: Request Forwarding, Auth Header, Strict Payload Isolation
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 2: Auth Forwarding & Strict Payload Isolation ---');
  {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: {
          session: {
            access_token: validJwt,
            expires_at: validExpSec,
            user: { id: '11111111-2222-3333-4444-555555555555' },
          },
        },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          success: true,
          answer: 'Accounts require MFA verification within 24 hours.',
          session_id: 'sess-uuid-001',
          sources: [
            {
              source: 'policy.pdf',
              page_number: 3,
              section_title: 'Account Security',
              document_id: 'internal-doc-uuid-999',
              chunk_id: 'internal-chunk-uuid-888',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const res = await sendDocumentRagMessage('  What does the financial policy say?  ', {
      supabaseAuth: mockAuth,
      fetchImpl: mockFetch,
      now: () => fixedNowMs,
    });

    assert(
      'Document RAG chat sends POST through Express /api/rag-chat proxy (never directly to Python /api/v1/chat)',
      capturedUrl === RAG_ORCHESTRATED_CHAT_PATH &&
        !capturedUrl.includes(RAG_CHAT_PATH) &&
        !capturedUrl.includes(DEFAULT_RAG_API_BASE_URL) &&
        capturedInit?.method === 'POST',
      `URL=${capturedUrl}, method=${capturedInit?.method}`
    );

    const headers = (capturedInit?.headers || {}) as Record<string, string>;
    assert(
      'Valid Supabase access token is forwarded in Authorization Bearer header without any browser service secret',
      headers['Authorization'] === `Bearer ${validJwt}` &&
        headers['Content-Type'] === 'application/json' &&
        !('X-FinSight-Service-Auth' in headers)
    );

    const parsedBody = JSON.parse(String(capturedInit?.body || '{}'));
    const bodyKeys = Object.keys(parsedBody);
    assert(
      'Request body contains ONLY { message } and never role, user_id, customer_id, or keys',
      bodyKeys.length === 1 &&
        bodyKeys[0] === 'message' &&
        parsedBody.message === 'What does the financial policy say?' &&
        !('role' in parsedBody) &&
        !('user_id' in parsedBody) &&
        !('customer_id' in parsedBody),
      `Body keys: ${JSON.stringify(bodyKeys)}`
    );

    assert(
      'Validated response preserves exact answer and strips internal document_id & chunk_id',
      res.success === true &&
        res.answer === 'Accounts require MFA verification within 24 hours.' &&
        res.sources.length === 1 &&
        res.sources[0].source === 'policy.pdf' &&
        res.sources[0].pageNumber === 3 &&
        res.sources[0].sectionTitle === 'Account Security' &&
        !('document_id' in res.sources[0]) &&
        !('chunk_id' in res.sources[0])
    );
  }

  // ---------------------------------------------------------------------------
  // GROUP 3: Local/Demo Token Rejection & Missing Session Protection
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 3: Local/Demo Token Rejection & Missing Sessions ---');
  {
    const invalidTokens = [
      'demo-token-admin-123',
      'local-dev-jwt-secret',
      'finsight_local_token_abc',
      'not-a-jwt-at-all',
      makeFakeJwt({ sub: 'u1', exp: validExpSec }, { alg: 'none', typ: 'JWT' }),
      makeFakeJwt({ sub: 'u1', exp: validExpSec, iss: 'finsight-local-demo' }),
      makeFakeJwt({ role: 'admin', exp: validExpSec }), // missing sub
    ];

    for (const badToken of invalidTokens) {
      assert(
        `Rejects non-Supabase / local / demo token (${badToken.slice(0, 22)}...)`,
        validateSupabaseJwtFormat(badToken) === null
      );
    }

    let fetchCalledOnMissingSession = false;
    const missingAuth: SupabaseAuthLike = {
      getSession: async () => ({ data: { session: null }, error: null }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    try {
      await sendDocumentRagMessage('Policy question', {
        supabaseAuth: missingAuth,
        fetchImpl: async () => {
          fetchCalledOnMissingSession = true;
          return new Response('{}', { status: 200 });
        },
        now: () => fixedNowMs,
      });
      assert('Missing Supabase session blocks RAG request', false, 'Expected UNAUTHENTICATED error');
    } catch (err) {
      assert(
        'Missing Supabase session throws UNAUTHENTICATED and never calls fetch',
        err instanceof DocumentRagError && err.code === 'UNAUTHENTICATED' && !fetchCalledOnMissingSession
      );
    }

    let fetchCalledOnDemoToken = false;
    const demoSessionAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: {
          session: {
            access_token: 'demo-local-token-xyz',
            expires_at: validExpSec,
          },
        },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    try {
      await sendDocumentRagMessage('Policy question', {
        supabaseAuth: demoSessionAuth,
        fetchImpl: async () => {
          fetchCalledOnDemoToken = true;
          return new Response('{}', { status: 200 });
        },
        now: () => fixedNowMs,
      });
      assert('Demo token in session blocks RAG request', false, 'Expected UNAUTHENTICATED error');
    } catch (err) {
      assert(
        'Demo token is never sent to the RAG API',
        err instanceof DocumentRagError && err.code === 'UNAUTHENTICATED' && !fetchCalledOnDemoToken
      );
    }
  }

  // ---------------------------------------------------------------------------
  // GROUP 4: Safe Expiration Check & Supabase Session Refresh
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 4: Session Expiration Check & Safe Refresh ---');
  {
    let refreshCount = 0;
    let forwardedAuthHeader = '';

    const nearExpiryAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: {
          session: {
            access_token: expiringJwt,
            expires_at: nearExpirySec,
          },
        },
        error: null,
      }),
      refreshSession: async () => {
        refreshCount++;
        return {
          data: {
            session: {
              access_token: refreshedJwt,
              expires_at: fixedNowSec + 3600,
            },
          },
          error: null,
        };
      },
    };

    await sendDocumentRagMessage('Check policy', {
      supabaseAuth: nearExpiryAuth,
      fetchImpl: async (_url, init) => {
        forwardedAuthHeader = ((init?.headers || {}) as Record<string, string>)['Authorization'] || '';
        return new Response(
          JSON.stringify({ success: true, answer: 'Refreshed answer', sources: [] }),
          { status: 200 }
        );
      },
      now: () => fixedNowMs,
    });

    assert(
      'Near-expiry session triggers refreshSession() and sends refreshed token',
      refreshCount === 1 && forwardedAuthHeader === `Bearer ${refreshedJwt}`
    );

    // Expired token whose refresh fails must fail closed without calling RAG API
    let fetchCalledAfterFailedRefresh = false;
    const failedRefreshAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: {
          session: {
            access_token: expiredJwt,
            expires_at: expiredSec,
          },
        },
        error: null,
      }),
      refreshSession: async () => ({
        data: { session: null },
        error: { message: 'Refresh token revoked' },
      }),
    };

    try {
      await getVerifiedSupabaseAccessToken({
        supabaseAuth: failedRefreshAuth,
        now: () => fixedNowMs,
      });
      assert('Failed refresh on expired session throws UNAUTHENTICATED', false);
    } catch (err) {
      assert(
        'Failed refresh on expired session fails closed with UNAUTHENTICATED',
        err instanceof DocumentRagError && err.code === 'UNAUTHENTICATED' && !fetchCalledAfterFailedRefresh
      );
    }
  }

  // ---------------------------------------------------------------------------
  // GROUP 5: HTTP 401, 403, 503, Network, Timeout, Invalid Response Handling
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 5: Error Handling (401, 403, 503, Network, Timeout, Invalid) ---');
  {
    const validAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: { session: { access_token: validJwt, expires_at: validExpSec } },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    const statusCases: Array<{ status: number; expectedCode: string; expectedPhrase: RegExp }> = [
      { status: 401, expectedCode: 'UNAUTHORIZED', expectedPhrase: /invalid or expired.*sign in/i },
      { status: 403, expectedCode: 'FORBIDDEN', expectedPhrase: /not authorized/i },
      { status: 503, expectedCode: 'SERVICE_UNAVAILABLE', expectedPhrase: /temporarily unavailable/i },
    ];

    for (const tc of statusCases) {
      let attempts = 0;
      try {
        await sendDocumentRagMessage('Test error', {
          supabaseAuth: validAuth,
          fetchImpl: async () => {
            attempts++;
            return new Response(
              JSON.stringify({ detail: 'INTERNAL_SECRET_STACK_TRACE_XYZ', token: validJwt }),
              { status: tc.status }
            );
          },
          now: () => fixedNowMs,
        });
        assert(`HTTP ${tc.status} throws DocumentRagError`, false);
      } catch (err) {
        const ok =
          err instanceof DocumentRagError &&
          err.code === tc.expectedCode &&
          err.status === tc.status &&
          tc.expectedPhrase.test(err.message) &&
          !err.message.includes('INTERNAL_SECRET_STACK_TRACE_XYZ') &&
          !err.message.includes(validJwt) &&
          attempts === 1;
        assert(
          `HTTP ${tc.status} maps to ${tc.expectedCode}, hides internal details/tokens, and does not retry infinitely`,
          ok,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    // Network error
    try {
      await sendDocumentRagMessage('Test network', {
        supabaseAuth: validAuth,
        fetchImpl: async () => {
          throw new TypeError('Failed to fetch');
        },
        now: () => fixedNowMs,
      });
      assert('Network error throws NETWORK_ERROR', false);
    } catch (err) {
      assert(
        'Network error maps to safe NETWORK_ERROR message',
        err instanceof DocumentRagError &&
          err.code === 'NETWORK_ERROR' &&
          /could not be reached/i.test(err.message)
      );
    }

    // Timeout error
    try {
      await sendDocumentRagMessage('Test timeout', {
        supabaseAuth: validAuth,
        timeoutMs: 25,
        fetchImpl: async (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              const abortErr = new Error('Aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            });
          }),
        now: () => fixedNowMs,
      });
      assert('Timeout throws TIMEOUT', false);
    } catch (err) {
      assert(
        'Timeout maps to safe TIMEOUT message',
        err instanceof DocumentRagError &&
          err.code === 'TIMEOUT' &&
          /longer than expected/i.test(err.message)
      );
    }

    // Invalid response payloads
    const malformedPayloads: unknown[] = [
      null,
      'plain text',
      { success: false, answer: 'nope', sources: [] },
      { success: true, answer: '   ', sources: [] },
      { success: true, answer: 'ok', sources: 'not-an-array' },
      { success: true, answer: 'ok', sources: [{ page_number: 2 }] },
    ];
    for (const payload of malformedPayloads) {
      let threwInvalid = false;
      try {
        validateAndSanitizeRagResponse(payload);
      } catch (err) {
        threwInvalid = err instanceof DocumentRagError && err.code === 'INVALID_RESPONSE';
      }
      assert(
        `Invalid response rejected cleanly (${JSON.stringify(payload)})`,
        threwInvalid
      );
    }
  }

  // ---------------------------------------------------------------------------
  // GROUP 6: Empty Sources, Insufficient Context, and Safe UI Rendering
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 6: Empty Sources, Insufficient Context & UI Rendering ---');
  {
    const insufficientContextAnswer =
      'The retrieved documents do not contain sufficient context to answer this question.';
    const validatedEmpty = validateAndSanitizeRagResponse({
      success: true,
      answer: insufficientContextAnswer,
      session_id: 'sess-empty-1',
      sources: [],
    });

    assert(
      'Insufficient-context answer is preserved verbatim with empty sources (no fabrication)',
      validatedEmpty.answer === insufficientContextAnswer && validatedEmpty.sources.length === 0
    );

    const emptyHtml = renderToStaticMarkup(
      React.createElement(DocumentRagSources, { sources: [] })
    );
    assert(
      'DocumentRagSources renders nothing when sources array is empty',
      emptyHtml === ''
    );

    const sanitizedWithIds = validateAndSanitizeRagResponse({
      success: true,
      answer: 'MFA is required for high-risk accounts.',
      sources: [
        {
          source: 'security_policy.pdf',
          page_number: 7,
          section_title: 'Multi-Factor Authentication',
          document_id: 'SECRET_DOC_ID_42',
          chunk_id: 'SECRET_CHUNK_ID_99',
        },
        {
          source: 'operations_handbook.pdf',
          page_number: null,
          section_title: null,
          document_id: 'SECRET_DOC_ID_43',
          chunk_id: 'SECRET_CHUNK_ID_100',
        },
      ],
    });

    const renderedSourcesHtml = renderToStaticMarkup(
      React.createElement(DocumentRagSources, { sources: sanitizedWithIds.sources })
    );

    assert(
      'DocumentRagSources renders filename, page number, and section title when available',
      renderedSourcesHtml.includes('security_policy.pdf') &&
        renderedSourcesHtml.includes('Page 7') &&
        renderedSourcesHtml.includes('Multi-Factor Authentication') &&
        renderedSourcesHtml.includes('operations_handbook.pdf')
    );

    assert(
      'DocumentRagSources never renders internal document_id or chunk_id',
      !renderedSourcesHtml.includes('SECRET_DOC_ID_42') &&
        !renderedSourcesHtml.includes('SECRET_CHUNK_ID_99') &&
        !renderedSourcesHtml.includes('SECRET_DOC_ID_43') &&
        !renderedSourcesHtml.includes('SECRET_CHUNK_ID_100')
    );

    const modeSelectorHtml = renderToStaticMarkup(
      React.createElement(AssistantModeSelector, { mode: 'gemini', onChange: () => {} })
    );
    assert(
      'AssistantModeSelector displays both Fin AI — Gemini and Document RAG — Groq modes',
      modeSelectorHtml.includes('Fin AI — Gemini') &&
        modeSelectorHtml.includes('Document RAG — Groq') &&
        modeSelectorHtml.includes('aria-selected="true"')
    );
  }

  // ---------------------------------------------------------------------------
  // GROUP 7: Architecture Preservation, Mode Isolation & Voice/Gemini Integrity
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 7: Gemini Preservation, Shared Context & Security Static Checks ---');
  {
    const ragApiSrc = readRepoFile('src/services/ragApi.ts');
    const finAiCtxSrc = readRepoFile('src/context/FinAiContext.tsx');
    const assistantPageSrc = readRepoFile('src/pages/app/AssistantPage.tsx');
    const floatingPanelSrc = readRepoFile('src/components/chat/FloatingFinAiPanel.tsx');
    const serverSrc = readRepoFile('server.ts');

    const ragApiCodeOnly = ragApiSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');

    assert(
      'src/services/ragApi.ts never reads localStorage, sessionStorage, or finsight_token fallback',
      !/localStorage|sessionStorage|finsight_token|getValidAuthToken/.test(ragApiCodeOnly)
    );

    assert(
      'src/services/ragApi.ts does not embed service_role keys or secrets',
      !/SUPABASE_SERVICE_ROLE_KEY|GEMINI_API_KEY|GROQ_API_KEY/.test(ragApiCodeOnly)
    );

    assert(
      'FinAiContext defaults to gemini mode and maintains isolated geminiMessages & ragMessages',
      finAiCtxSrc.includes("useState<AssistantMode>('gemini')") &&
        finAiCtxSrc.includes('geminiMessages') &&
        finAiCtxSrc.includes('ragMessages') &&
        finAiCtxSrc.includes('isGeminiTyping') &&
        finAiCtxSrc.includes('isRagTyping') &&
        finAiCtxSrc.includes("fetch('/api/chat'") &&
        finAiCtxSrc.includes('sendDocumentRagMessage(')
    );

    assert(
      'FinAiContext preserves voice, TTS, transcription, and wake-word functions intact',
      finAiCtxSrc.includes('speakMessage') &&
        finAiCtxSrc.includes('stopVoicePlayback') &&
        finAiCtxSrc.includes('toggleWakeWord') &&
        finAiCtxSrc.includes('transcribeAudio') &&
        finAiCtxSrc.includes('openVoiceModal')
    );

    assert(
      'AssistantPage preserves all 3 Gemini models and uses shared FinAiContext + AssistantModeSelector',
      assistantPageSrc.includes('gemini-3.5-flash') &&
        assistantPageSrc.includes('gemini-3.1-flash-lite') &&
        assistantPageSrc.includes('gemini-3.1-pro-preview') &&
        assistantPageSrc.includes('<AssistantModeSelector') &&
        assistantPageSrc.includes('<DocumentRagSources') &&
        !assistantPageSrc.includes('/api/v1/chat')
    );

    assert(
      'FloatingFinAiPanel uses shared FinAiContext + AssistantModeSelector + DocumentRagSources (no duplicate RAG fetch)',
      floatingPanelSrc.includes('<AssistantModeSelector') &&
        floatingPanelSrc.includes('<DocumentRagSources') &&
        floatingPanelSrc.includes('useFinAi()') &&
        !floatingPanelSrc.includes('/api/v1/chat')
    );

    assert(
      'server.ts preserves existing /api/chat Gemini endpoint intact',
      serverSrc.includes("app.post('/api/chat', authenticate")
    );
  }

  // ---------------------------------------------------------------------------
  // GROUP 8: Chat session_id Follow-Up Turns & Reset/Sign-Out Clearing
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 8: Document RAG session_id Follow-Ups & Lifecycle ---');
  {
    const validAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: { session: { access_token: validJwt, expires_at: validExpSec } },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body || '{}')));
      return new Response(
        JSON.stringify({
          success: true,
          answer: 'Follow-up grounded answer.',
          session_id: 'rag-session-uuid-1234',
          sources: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const turn1 = await sendDocumentRagMessage('First policy question', {
      supabaseAuth: validAuth,
      fetchImpl: mockFetch,
      now: () => fixedNowMs,
    });
    await sendDocumentRagMessage('Follow-up question', {
      supabaseAuth: validAuth,
      fetchImpl: mockFetch,
      now: () => fixedNowMs,
      sessionId: turn1.sessionId,
    });

    assert(
      'Turn 1 sends only { message } without session_id, and Turn 2 forwards returned session_id',
      Object.keys(capturedBodies[0]).length === 1 &&
        !('session_id' in capturedBodies[0]) &&
        capturedBodies[1].message === 'Follow-up question' &&
        capturedBodies[1].session_id === 'rag-session-uuid-1234' &&
        Object.keys(capturedBodies[1]).length === 2
    );

    const finAiCtxSrc = readRepoFile('src/context/FinAiContext.tsx');
    assert(
      'FinAiContext passes ragSessionIdRef on follow-up turns and clears it on reset and sign-out',
      finAiCtxSrc.includes('sessionId: ragSessionIdRef.current') &&
        finAiCtxSrc.includes('ragSessionIdRef.current = ragResponse.sessionId') &&
        finAiCtxSrc.includes('ragSessionIdRef.current = null') &&
        finAiCtxSrc.includes('!isAuthenticated || userSwitched')
    );
  }

  // ---------------------------------------------------------------------------
  // GROUP 9: Deployed FastAPI Document Governance API Methods
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 9: FastAPI Document Governance Endpoints ---');
  {
    const validAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: { session: { access_token: validJwt, expires_at: validExpSec } },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    // 9.1 POST /api/v1/ingest (file field ONLY)
    {
      let capturedUrl = '';
      let capturedMethod = '';
      let capturedAuth = '';
      let capturedFormKeys: string[] = [];

      const testFile = new File(['Policy content'], 'compliance_policy.txt', {
        type: 'text/plain',
      });

      const ingestRes = await ingestRagDocument(testFile, {
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async (url, init) => {
          capturedUrl = String(url);
          capturedMethod = init?.method || '';
          capturedAuth = ((init?.headers || {}) as Record<string, string>)['Authorization'] || '';
          const fd = init?.body as FormData;
          capturedFormKeys = Array.from(fd.keys());
          return new Response(
            JSON.stringify({
              document_id: 'doc-uuid-101',
              filename: 'compliance_policy.txt',
              approval_status: 'pending',
              indexing_status: 'not_indexed',
              section_count: 4,
              quarantined_section_count: 1,
              duplicate: false,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      });

      assert(
        'ingestRagDocument sends POST /api/v1/ingest with Bearer JWT and FormData field "file" only',
        capturedUrl === `${DEFAULT_RAG_API_BASE_URL}${RAG_INGEST_PATH}` &&
          capturedMethod === 'POST' &&
          capturedAuth === `Bearer ${validJwt}` &&
          capturedFormKeys.length === 1 &&
          capturedFormKeys[0] === 'file' &&
          ingestRes.approval_status === 'pending' &&
          ingestRes.section_count === 4 &&
          ingestRes.quarantined_section_count === 1 &&
          ingestRes.duplicate === false
      );
    }

    // 9.2 GET /api/v1/documents
    {
      let capturedUrl = '';
      const listRes = await listRagDocuments({
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async (url, init) => {
          capturedUrl = String(url);
          const authHdr = ((init?.headers || {}) as Record<string, string>)['Authorization'];
          if (authHdr !== `Bearer ${validJwt}` || init?.method !== 'GET') {
            return new Response('{}', { status: 401 });
          }
          return new Response(
            JSON.stringify({
              documents: [
                {
                  id: 'doc-uuid-101',
                  filename: 'compliance_policy.txt',
                  approval_status: 'pending',
                  indexing_status: 'not_indexed',
                  approval_version: 1,
                  section_count: 4,
                  quarantined_section_count: 1,
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      });

      assert(
        'listRagDocuments calls GET /api/v1/documents and normalizes governance metadata',
        capturedUrl === `${DEFAULT_RAG_API_BASE_URL}${RAG_DOCUMENTS_PATH}` &&
          listRes.documents.length === 1 &&
          listRes.documents[0].approval_status === 'pending' &&
          listRes.documents[0].indexing_status === 'not_indexed' &&
          listRes.documents[0].approval_version === 1
      );
    }

    // 9.3 GET /api/v1/documents/{documentId}
    {
      let capturedUrl = '';
      const detailRes = await getRagDocumentDetails('doc-uuid-101', {
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async (url) => {
          capturedUrl = String(url);
          return new Response(
            JSON.stringify({
              document: {
                id: 'doc-uuid-101',
                filename: 'compliance_policy.txt',
                approval_status: 'pending',
                indexing_status: 'not_indexed',
                approval_version: 1,
                section_count: 2,
                quarantined_section_count: 1,
              },
              sections: [
                {
                  id: 'sec-1',
                  section_index: 0,
                  section_title: 'Overview',
                  page_number: 1,
                  content: 'Standard policy overview.',
                  classifier_quarantined: false,
                  classifier_suggested_roles: ['admin', 'business_analyst'],
                },
                {
                  id: 'sec-2',
                  section_index: 1,
                  section_title: 'Fraud Escalation',
                  page_number: 2,
                  content: 'Sensitive escalation details.',
                  classifier_quarantined: true,
                  classifier_quarantine_reason: 'Contains internal fraud thresholds.',
                  classifier_suggested_roles: ['admin', 'risk_analyst'],
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      });

      assert(
        'getRagDocumentDetails calls GET /api/v1/documents/{id} and returns document + sections',
        capturedUrl === `${DEFAULT_RAG_API_BASE_URL}${RAG_DOCUMENTS_PATH}/doc-uuid-101` &&
          detailRes.document.id === 'doc-uuid-101' &&
          detailRes.sections.length === 2 &&
          detailRes.sections[1].classifier_quarantined === true
      );
    }

    // 9.4 POST /api/v1/documents/{documentId}/approve
    {
      let capturedBody: Record<string, unknown> = {};
      let capturedUrl = '';

      const payloadWithExtraFields = {
        section_decisions: [
          {
            section_id: 'sec-1',
            review_status: 'approved' as const,
            approved_roles: ['admin', 'business_analyst'] as const,
            quarantine_resolution_reason: null,
            exclusion_reason: null,
            // Extra UI/metadata fields that MUST be stripped for ConfigDict(extra="forbid")
            section_index: 0,
            section_title: 'Overview',
            classifier_quarantined: false,
            content: 'Should never be sent',
          },
          {
            section_id: 'sec-2',
            review_status: 'approved' as const,
            approved_roles: ['admin', 'risk_analyst'] as const,
            quarantine_resolution_reason: 'Verified safe for admin and risk analysts.',
            exclusion_reason: 'Ignored on approved section',
            section_index: 1,
            section_title: 'Fraud Escalation',
            classifier_quarantined: true,
          },
          {
            section_id: 'sec-3',
            review_status: 'excluded' as const,
            approved_roles: ['admin'] as const, // Must be coerced to [] when excluded
            quarantine_resolution_reason: 'Ignored on excluded section',
            exclusion_reason: 'Draft appendix not approved for retrieval.',
            section_index: 2,
            section_title: 'Appendix',
            classifier_quarantined: false,
          },
        ],
        decision_reason: 'Q4 policy review approved by platform admin.',
        // Extra top-level keys that MUST be stripped
        role: 'admin',
        user_id: 'spoofed-user',
        extra_top_level: true,
      };

      const approveRes = await approveRagDocumentSections(
        'doc-uuid-101',
        payloadWithExtraFields as unknown as Parameters<typeof approveRagDocumentSections>[1],
        {
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
          fetchImpl: async (url, init) => {
            capturedUrl = String(url);
            capturedBody = JSON.parse(String(init?.body || '{}'));
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          },
        }
      );

      const expectedRootKeys = ['decision_reason', 'section_decisions'];
      const actualRootKeys = Object.keys(capturedBody).sort();
      const expectedSectionKeys = [
        'approved_roles',
        'exclusion_reason',
        'quarantine_resolution_reason',
        'review_status',
        'section_id',
      ];
      const decisions = Array.isArray(capturedBody.section_decisions)
        ? (capturedBody.section_decisions as Array<Record<string, unknown>>)
        : [];

      const allItemsHaveExactKeys =
        decisions.length === 3 &&
        decisions.every(
          (item) =>
            JSON.stringify(Object.keys(item).sort()) === JSON.stringify(expectedSectionKeys)
        );

      assert(
        'approveRagDocumentSections sends ONLY exact top-level and section_decisions keys and strips extra fields',
        approveRes.success === true &&
          capturedUrl === `${DEFAULT_RAG_API_BASE_URL}${RAG_DOCUMENTS_PATH}/doc-uuid-101/approve` &&
          JSON.stringify(actualRootKeys) === JSON.stringify(expectedRootKeys) &&
          capturedBody.decision_reason === 'Q4 policy review approved by platform admin.' &&
          allItemsHaveExactKeys &&
          decisions[0].quarantine_resolution_reason === null &&
          decisions[0].exclusion_reason === null &&
          decisions[1].quarantine_resolution_reason ===
            'Verified safe for admin and risk analysts.' &&
          decisions[1].exclusion_reason === null &&
          Array.isArray(decisions[2].approved_roles) &&
          (decisions[2].approved_roles as unknown[]).length === 0 &&
          decisions[2].quarantine_resolution_reason === null &&
          decisions[2].exclusion_reason === 'Draft appendix not approved for retrieval.'
      );

      // Approving a classifier_quarantined section WITHOUT quarantine_resolution_reason is valid and sends null
      let blankReasonBody: Record<string, unknown> = {};
      const quarantinedWithoutReasonPayload = {
        section_decisions: [
          {
            section_id: 'sec-quarantined-1',
            review_status: 'approved' as const,
            approved_roles: ['admin'] as const,
            quarantine_resolution_reason: '   ',
            exclusion_reason: null,
            classifier_quarantined: true,
          },
        ],
        decision_reason: '   ',
      };
      const quarantinedRes = await approveRagDocumentSections(
        'doc-uuid-101',
        quarantinedWithoutReasonPayload as unknown as Parameters<
          typeof approveRagDocumentSections
        >[1],
        {
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
          fetchImpl: async (_url, init) => {
            blankReasonBody = JSON.parse(String(init?.body || '{}'));
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          },
        }
      );

      const blankDecisions = Array.isArray(blankReasonBody.section_decisions)
        ? (blankReasonBody.section_decisions as Array<Record<string, unknown>>)
        : [];
      assert(
        'approveRagDocumentSections allows approving a quarantined section without quarantine_resolution_reason and sends null',
        quarantinedRes.success === true &&
          JSON.stringify(Object.keys(blankReasonBody).sort()) ===
            JSON.stringify(expectedRootKeys) &&
          blankReasonBody.decision_reason === null &&
          blankDecisions.length === 1 &&
          JSON.stringify(Object.keys(blankDecisions[0]).sort()) ===
            JSON.stringify(expectedSectionKeys) &&
          blankDecisions[0].quarantine_resolution_reason === null &&
          blankDecisions[0].exclusion_reason === null
      );

      // Verify DocumentsPage treats quarantine_resolution_reason as optional (not blocking submit)
      const documentsPageSrc = fs.readFileSync(
        path.resolve('src/pages/app/DocumentsPage.tsx'),
        'utf-8'
      );
      assert(
        'DocumentsPage makes Quarantine Resolution Reason optional while keeping Exclusion Reason mandatory',
        documentsPageSrc.includes('Quarantine Resolution Reason') &&
          documentsPageSrc.includes('(Optional)') &&
          !documentsPageSrc.includes(
            'quarantine_resolution_reason is required to approve a quarantined section'
          ) &&
          documentsPageSrc.includes('exclusion_reason is required to exclude this section')
      );

      // Client-side validation rejects excluded section without exclusion_reason
      let rejectedMissingReason = false;
      try {
        await approveRagDocumentSections(
          'doc-uuid-101',
          {
            section_decisions: [
              {
                section_id: 'sec-3',
                review_status: 'excluded',
                approved_roles: [],
                quarantine_resolution_reason: null,
                exclusion_reason: null,
              },
            ],
            decision_reason: null,
          },
          { supabaseAuth: validAuth, now: () => fixedNowMs }
        );
      } catch (err) {
        rejectedMissingReason = err instanceof DocumentRagError && err.code === 'VALIDATION_ERROR';
      }
      assert(
        'approveRagDocumentSections rejects excluded section missing exclusion_reason before fetch',
        rejectedMissingReason
      );
    }

    // 9.5 POST /api/v1/documents/{documentId}/index (no body/file required)
    {
      let capturedUrl = '';
      let capturedBody: BodyInit | null | undefined = 'unset';
      const idxRes = await indexRagDocument('doc-uuid-101', {
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async (url, init) => {
          capturedUrl = String(url);
          capturedBody = init?.body;
          return new Response(
            JSON.stringify({ success: true, chunk_count: 12, indexing_status: 'indexed' }),
            { status: 200 }
          );
        },
      });

      assert(
        'indexRagDocument sends POST /api/v1/documents/{id}/index with no body/file',
        capturedUrl === `${DEFAULT_RAG_API_BASE_URL}${RAG_DOCUMENTS_PATH}/doc-uuid-101/index` &&
          capturedBody === undefined &&
          idxRes.chunk_count === 12 &&
          idxRes.indexing_status === 'indexed'
      );
    }

    // 9.6 POST /reject and POST /revoke with mandatory decision_reason
    {
      let rejectBody: Record<string, unknown> = {};
      let revokeBody: Record<string, unknown> = {};

      await rejectRagDocument('doc-uuid-101', 'Superseded draft policy', {
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async (_url, init) => {
          rejectBody = JSON.parse(String(init?.body || '{}'));
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        },
      });

      await revokeRagDocument('doc-uuid-101', 'Policy retired by compliance committee', {
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async (_url, init) => {
          revokeBody = JSON.parse(String(init?.body || '{}'));
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        },
      });

      assert(
        'rejectRagDocument and revokeRagDocument send ONLY { decision_reason }',
        Object.keys(rejectBody).length === 1 &&
          rejectBody.decision_reason === 'Superseded draft policy' &&
          Object.keys(revokeBody).length === 1 &&
          revokeBody.decision_reason === 'Policy retired by compliance committee'
      );

      let blockedEmptyReject = false;
      try {
        await rejectRagDocument('doc-uuid-101', '   ', {
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
        });
      } catch (err) {
        blockedEmptyReject = err instanceof DocumentRagError && err.code === 'VALIDATION_ERROR';
      }
      assert(
        'rejectRagDocument blocks blank decision_reason before calling API',
        blockedEmptyReject
      );
    }

    // 9.7 403 Forbidden handling on governance endpoints
    {
      let gotForbidden = false;
      try {
        await listRagDocuments({
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
          fetchImpl: async () => new Response(JSON.stringify({ detail: 'Admin only' }), { status: 403 }),
        });
      } catch (err) {
        gotForbidden = err instanceof DocumentRagError && err.code === 'FORBIDDEN' && err.status === 403;
      }
      assert('Governance endpoints map HTTP 403 to FORBIDDEN cleanly', gotForbidden);
    }

    // 9.8 DELETE /api/v1/documents/{documentId}
    {
      let capturedUrl = '';
      let capturedMethod = '';
      let capturedAuth = '';
      let capturedBody: BodyInit | null | undefined = 'unset';

      const deleteRes = await deleteRagDocument('doc-uuid/with space', {
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async (url, init) => {
          capturedUrl = String(url);
          capturedMethod = init?.method || '';
          capturedAuth = ((init?.headers || {}) as Record<string, string>)['Authorization'] || '';
          capturedBody = init?.body;
          return new Response(
            JSON.stringify({
              success: true,
              document_id: 'doc-uuid/with space',
              message: 'Document permanently deleted.',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      });

      assert(
        'deleteRagDocument sends DELETE /api/v1/documents/{encodedId} with Bearer JWT and no body',
        capturedUrl ===
          `${DEFAULT_RAG_API_BASE_URL}${RAG_DOCUMENTS_PATH}/${encodeURIComponent('doc-uuid/with space')}` &&
          capturedMethod === 'DELETE' &&
          capturedAuth === `Bearer ${validJwt}` &&
          capturedBody === undefined &&
          deleteRes.success === true &&
          deleteRes.document_id === 'doc-uuid/with space'
      );

      // Handles 204 No Content cleanly
      const deleteNoContentRes = await deleteRagDocument('doc-uuid-204', {
        supabaseAuth: validAuth,
        now: () => fixedNowMs,
        fetchImpl: async () => new Response(null, { status: 204 }),
      });

      assert(
        'deleteRagDocument handles HTTP 204 No Content response cleanly',
        deleteNoContentRes.success === true && deleteNoContentRes.document_id === 'doc-uuid-204'
      );

      // Rejects blank documentId before calling fetch
      let deleteFetchCalled = false;
      let rejectedBlankDeleteId = false;
      try {
        await deleteRagDocument('   ', {
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
          fetchImpl: async () => {
            deleteFetchCalled = true;
            return new Response('{}', { status: 200 });
          },
        });
      } catch (err) {
        rejectedBlankDeleteId = err instanceof DocumentRagError && err.code === 'VALIDATION_ERROR';
      }
      assert(
        'deleteRagDocument rejects blank documentId before calling fetch',
        rejectedBlankDeleteId && !deleteFetchCalled
      );

      // Rejects unauthenticated session before calling fetch
      let unauthDeleteFetchCalled = false;
      let unauthDeleteError = false;
      try {
        await deleteRagDocument('doc-uuid-101', {
          supabaseAuth: {
            getSession: async () => ({ data: { session: null }, error: null }),
            refreshSession: async () => ({ data: { session: null }, error: null }),
          },
          now: () => fixedNowMs,
          fetchImpl: async () => {
            unauthDeleteFetchCalled = true;
            return new Response('{}', { status: 200 });
          },
        });
      } catch (err) {
        unauthDeleteError = err instanceof DocumentRagError && err.code === 'UNAUTHENTICATED';
      }
      assert(
        'deleteRagDocument fails closed with UNAUTHENTICATED when Supabase session is missing',
        unauthDeleteError && !unauthDeleteFetchCalled
      );

      // Error handling: 403, 404, 409 conflict, 500 without leaking tokens or stack traces
      let deleteForbiddenOk = false;
      try {
        await deleteRagDocument('doc-uuid-101', {
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ detail: `Forbidden for token ${validJwt} Traceback: stack` }),
              { status: 403 }
            ),
        });
      } catch (err) {
        deleteForbiddenOk =
          err instanceof DocumentRagError &&
          err.code === 'FORBIDDEN' &&
          err.status === 403 &&
          !err.message.includes(validJwt) &&
          !err.message.includes('Traceback');
      }

      let deleteConflictOk = false;
      try {
        await deleteRagDocument('doc-uuid-101', {
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ detail: 'Cannot delete a document while indexing is in progress.' }),
              { status: 409 }
            ),
        });
      } catch (err) {
        deleteConflictOk =
          err instanceof DocumentRagError &&
          err.code === 'VALIDATION_ERROR' &&
          err.status === 409 &&
          err.message.includes('indexing');
      }

      let deleteServerErrorOk = false;
      try {
        await deleteRagDocument('doc-uuid-101', {
          supabaseAuth: validAuth,
          now: () => fixedNowMs,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                detail: `Internal error with Bearer ${validJwt} File "/app/main.py", line 42`,
              }),
              { status: 500 }
            ),
        });
      } catch (err) {
        deleteServerErrorOk =
          err instanceof DocumentRagError &&
          err.code === 'HTTP_ERROR' &&
          err.status === 500 &&
          !err.message.includes(validJwt) &&
          !err.message.includes('/app/main.py');
      }

      assert(
        'deleteRagDocument maps HTTP 403, 409, and 500 safely without exposing tokens or stack traces',
        deleteForbiddenOk && deleteConflictOk && deleteServerErrorOk
      );
    }
  }

  // ---------------------------------------------------------------------------
  // GROUP 10: Admin-Only Route/Sidebar Enforcement & Legacy ragService Removal
  // ---------------------------------------------------------------------------
  console.log('\n--- GROUP 10: Admin-Only Access & Legacy Express Endpoint Removal ---');
  {
    const documentsPageSrc = readRepoFile('src/pages/app/DocumentsPage.tsx');
    const appSrc = readRepoFile('src/App.tsx');
    const sidebarSrc = readRepoFile('src/components/layout/Sidebar.tsx');
    const ragApiSrc = readRepoFile('src/services/ragApi.ts');

    assert(
      'DocumentsPage uses src/services/ragApi exclusively and does not import ragService or call /api/rag/*',
      documentsPageSrc.includes("from '../../services/ragApi'") &&
        !documentsPageSrc.includes('ragService') &&
        !/\/api\/rag\//.test(documentsPageSrc)
    );

    assert(
      'App.tsx restricts /app/documents route strictly to ADMIN role',
      /if \(currentPath === '\/app\/documents'\)[\s\S]*?if \(currentRole !== 'ADMIN'\)/.test(appSrc)
    );

    assert(
      'Sidebar.tsx restricts Knowledge / Docs navigation item strictly to ADMIN',
      /id:\s*'documents'[\s\S]*?allowedRoles:\s*\['ADMIN'\]/.test(sidebarSrc)
    );

    assert(
      'DocumentsPage wires deleteRagDocument with indexing disable guard and permanent deletion confirmation modal',
      documentsPageSrc.includes('deleteRagDocument') &&
        documentsPageSrc.includes("doc.indexing_status === 'indexing'") &&
        documentsPageSrc.includes('DeleteDocumentModal') &&
        documentsPageSrc.includes('pgvector chunks')
    );

    assert(
      'No backend secrets (SUPABASE_SERVICE_ROLE_KEY, GROQ_API_KEY, GOOGLE_API_KEY) exist in frontend RAG files',
      !/SUPABASE_SERVICE_ROLE_KEY|GROQ_API_KEY|GOOGLE_API_KEY/.test(
        `${ragApiSrc}\n${documentsPageSrc}`
      )
    );
  }

  console.log('\n==============================================================================');
  console.log(`SUMMARY: ${passCount} PASSED, ${failCount} FAILED`);
  console.log('==============================================================================');

  if (failCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
