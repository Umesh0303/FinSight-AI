/**
 * FinSight AI — Phase 2B Express Document RAG Proxy Integration Test Suite
 *
 * Verifies:
 *  1. Authenticated Document RAG request routes through Express /api/rag-chat and forwards BOTH
 *     X-FinSight-Service-Auth and Authorization: Bearer <user Supabase JWT> with exact { message, session_id } body.
 *  2. Missing user session is rejected before calling Python.
 *  3. Invalid / demo / expired user token is rejected and NEVER replaced with EXPRESS_SERVICE_SECRET or another credential.
 *  4. Missing / empty / placeholder EXPRESS_SERVICE_SECRET fails closed (HTTP 503) without calling Python.
 *  5. Python service errors (401, 403, 500, 503, network error, timeout) are handled safely without leaking secrets/JWTs.
 *  6. No secret or JWT is exposed in frontend responses, errors, logs, or browser code.
 *  7. Fin AI — Gemini (/api/chat) behavior remains completely unchanged.
 *  8. No browser request calls the Python /api/v1/chat service directly.
 */

import fs from 'fs';
import path from 'path';
import type { UserRecord } from '../src/server/auth';
import {
  orchestrateDocumentRagChat,
  EXPRESS_SERVICE_AUTH_HEADER,
  DEFAULT_DEPLOYED_RAG_API_URL,
  isValidForwardableSupabaseJwt,
} from '../src/server/ragChatOrchestrator';
import { orchestrateGeminiChat } from '../src/server/geminiChatOrchestrator';
import {
  sendDocumentRagMessage,
  DocumentRagError,
  RAG_ORCHESTRATED_CHAT_PATH,
  type SupabaseAuthLike,
} from '../src/services/ragApi';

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

// Synthetic mock test secret ONLY — never uses real production .env credentials
const MOCK_SERVICE_SECRET = '9f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0';

function makeMockSupabaseJwt(expSec: number, sub = 'user-uuid-phase2b'): string {
  const b64 = (obj: object) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub,
    aud: 'authenticated',
    iss: 'https://example-project.supabase.co/auth/v1',
    exp: expSec,
  })}.mock_sig_segment_phase2b`;
}

function makeActiveUser(): UserRecord {
  return {
    id: 'user-uuid-phase2b',
    name: 'Policy User',
    display_name: 'Policy User',
    email: 'policy.user@finsight.ai',
    role: 'business_analyst',
    roleTitle: 'Business Analyst',
    avatarInitials: 'PU',
    accountStatus: 'ACTIVE',
    authProviders: ['email'],
    auth_provider: 'email',
    emailVerified: true,
    createdDate: '2026-01-01',
    lastLogin: '2026-12-01',
    customerId: 'CUST-1032',
  };
}

async function runTests() {
  console.log('==============================================================================');
  console.log('FinSight AI — Phase 2B Express Document RAG Proxy Integration Tests');
  console.log('==============================================================================\n');

  const fixedNow = new Date('2026-12-01T12:00:00.000Z');
  const nowSec = Math.floor(fixedNow.getTime() / 1000);
  const userJwt = makeMockSupabaseJwt(nowSec + 900);
  const expiredJwt = makeMockSupabaseJwt(nowSec - 120);
  const user = makeActiveUser();

  // Capture logs to prove neither secret nor JWT is ever logged
  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const interceptLogs = () => {
    console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
  };
  const restoreLogs = () => {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  };

  // ---------------------------------------------------------------------------
  // 1. Authenticated Document RAG request forwards BOTH required headers & exact body
  // ---------------------------------------------------------------------------
  console.log('--- TEST 1: Dual-Header Forwarding & Exact Python Payload Preservation ---');
  {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const res = await orchestrateDocumentRagChat(
      {
        user,
        accessToken: userJwt,
        message: 'What does the compliance policy say?',
        sessionId: 'sess-phase2b-01',
      },
      {
        supabaseAdmin: null,
        serviceAuthEnv: { EXPRESS_SERVICE_SECRET: MOCK_SERVICE_SECRET },
        now: () => fixedNow,
        fetchImpl: async (url, init) => {
          capturedUrl = String(url);
          capturedHeaders = (init?.headers || {}) as Record<string, string>;
          capturedBody = JSON.parse(String(init?.body || '{}'));
          return new Response(
            JSON.stringify({
              success: true,
              answer: 'Compliance reviews occur quarterly.',
              session_id: 'sess-phase2b-01',
              sources: [
                {
                  source: 'Compliance_Manual.pdf',
                  page_number: 4,
                  section_title: 'Quarterly Reviews',
                  document_id: 'doc-id-internal',
                  chunk_id: 'chunk-id-internal',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      }
    );

    const bodyKeys = Object.keys(capturedBody).sort();
    assert(
      'Express forwards POST to Python /api/v1/chat with BOTH Authorization Bearer JWT and X-FinSight-Service-Auth',
      res.statusCode === 200 &&
        capturedUrl === `${DEFAULT_DEPLOYED_RAG_API_URL}/api/v1/chat` &&
        capturedHeaders['Authorization'] === `Bearer ${userJwt}` &&
        capturedHeaders[EXPRESS_SERVICE_AUTH_HEADER] === MOCK_SERVICE_SECRET &&
        capturedHeaders['Authorization'] !== `Bearer ${MOCK_SERVICE_SECRET}`
    );

    assert(
      'Forwarded JSON body preserves ONLY { message, session_id } (no intent or customer_context)',
      bodyKeys.length === 2 &&
        bodyKeys[0] === 'message' &&
        bodyKeys[1] === 'session_id' &&
        !('intent' in capturedBody) &&
        !('customer_context' in capturedBody)
    );

    const serializedRes = JSON.stringify(res.body);
    assert(
      'Response preserves contract and never exposes EXPRESS_SERVICE_SECRET or user JWT',
      res.body.success === true &&
        res.body.answer === 'Compliance reviews occur quarterly.' &&
        !serializedRes.includes(MOCK_SERVICE_SECRET) &&
        !serializedRes.includes(userJwt)
    );
  }

  // ---------------------------------------------------------------------------
  // 2. Missing user session rejected (both frontend and Express orchestrator)
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 2: Missing User Session Rejected ---');
  {
    let fetchCalled = false;
    const missingAuth: SupabaseAuthLike = {
      getSession: async () => ({ data: { session: null }, error: null }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    let frontendRejected = false;
    try {
      await sendDocumentRagMessage('What does the policy say?', {
        supabaseAuth: missingAuth,
        fetchImpl: async () => {
          fetchCalled = true;
          return new Response('{}', { status: 200 });
        },
        now: () => fixedNow.getTime(),
      });
    } catch (err) {
      if (err instanceof DocumentRagError && err.code === 'UNAUTHENTICATED') {
        frontendRejected = true;
      }
    }
    assert('Browser rejects missing user session without calling Express or Python', frontendRejected && !fetchCalled);

    let pythonCalled = false;
    const orchRes = await orchestrateDocumentRagChat(
      {
        user,
        accessToken: '',
        message: 'What does the policy say?',
      },
      {
        supabaseAdmin: null,
        serviceAuthEnv: { EXPRESS_SERVICE_SECRET: MOCK_SERVICE_SECRET },
        fetchImpl: async () => {
          pythonCalled = true;
          return new Response('{}', { status: 200 });
        },
      }
    );
    assert(
      'Express orchestrator rejects empty accessToken with HTTP 401 and never calls Python',
      orchRes.statusCode === 401 && !pythonCalled
    );
  }

  // ---------------------------------------------------------------------------
  // 3. Invalid / demo / expired user token is NEVER substituted with service secret
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 3: Invalid / Demo / Expired Token Rejected Without Credential Substitution ---');
  {
    const badTokens = ['demo-token-123', 'local-session-hex', 'finsight_demo_abc', 'not-a-jwt'];
    let pythonCalled = false;

    for (const bad of badTokens) {
      assert(`isValidForwardableSupabaseJwt rejects non-Supabase token (${bad})`, !isValidForwardableSupabaseJwt(bad));
      const res = await orchestrateDocumentRagChat(
        {
          user,
          accessToken: bad,
          message: 'What does the policy say?',
        },
        {
          supabaseAdmin: null,
          serviceAuthEnv: { EXPRESS_SERVICE_SECRET: MOCK_SERVICE_SECRET },
          fetchImpl: async () => {
            pythonCalled = true;
            return new Response('{}', { status: 200 });
          },
        }
      );
      assert(
        `Express rejects bad token (${bad}) with 401 without calling Python or substituting secret`,
        res.statusCode === 401 && !pythonCalled && !JSON.stringify(res.body).includes(MOCK_SERVICE_SECRET)
      );
    }

    // Expired token with failed refresh in browser never calls Express or substitutes credentials
    const expiredAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: { session: { access_token: expiredJwt, expires_at: nowSec - 120 } },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: { message: 'Expired' } }),
    };
    let calledOnExpired = false;
    let expiredRejected = false;
    try {
      await sendDocumentRagMessage('What does the policy say?', {
        supabaseAuth: expiredAuth,
        fetchImpl: async () => {
          calledOnExpired = true;
          return new Response('{}', { status: 200 });
        },
        now: () => fixedNow.getTime(),
      });
    } catch (err) {
      if (err instanceof DocumentRagError && err.code === 'UNAUTHENTICATED') {
        expiredRejected = true;
      }
    }
    assert('Expired unrefreshable user JWT fails closed in browser without calling backend', expiredRejected && !calledOnExpired);

    // Verify server.ts explicitly requires authSource === 'supabase' on /api/rag-chat
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    assert(
      'server.ts /api/rag-chat rejects local/demo sessions via authSource !== "supabase" check',
      serverSrc.includes("(req as any).authSource = 'local'") &&
        serverSrc.includes("(req as any).authSource = 'supabase'") &&
        serverSrc.includes("authSource !== 'supabase' || !isValidForwardableSupabaseJwt(accessToken)")
    );
  }

  // ---------------------------------------------------------------------------
  // 4. Missing / empty / placeholder EXPRESS_SERVICE_SECRET fails closed
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 4: Missing / Invalid EXPRESS_SERVICE_SECRET Fails Closed ---');
  {
    const badEnvs: Array<[string, Record<string, string | undefined>]> = [
      ['missing env var', {}],
      ['empty string', { EXPRESS_SERVICE_SECRET: '' }],
      ['placeholder value', { EXPRESS_SERVICE_SECRET: '<your-secret>' }],
      ['short weak secret', { EXPRESS_SERVICE_SECRET: 'short123' }],
    ];

    for (const [label, env] of badEnvs) {
      let pythonCalled = false;
      const res = await orchestrateDocumentRagChat(
        {
          user,
          accessToken: userJwt,
          message: 'What does the policy say?',
        },
        {
          supabaseAdmin: null,
          serviceAuthEnv: env,
          fetchImpl: async () => {
            pythonCalled = true;
            return new Response('{}', { status: 200 });
          },
        }
      );
      const serialized = JSON.stringify(res.body);
      assert(
        `Fails closed (503) on ${label} without calling Python or leaking secret/JWT`,
        res.statusCode === 503 &&
          !pythonCalled &&
          !serialized.includes(userJwt) &&
          !serialized.includes('short123')
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Python service errors & timeout handled safely without leaking credentials
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 5: Safe Python Upstream Error & Log Hygiene ---');
  {
    interceptLogs();
    try {
      for (const [upstreamStatus, expectedStatus] of [
        [401, 401],
        [403, 403],
        [500, 502],
        [503, 503],
      ] as const) {
        const res = await orchestrateDocumentRagChat(
          {
            user,
            accessToken: userJwt,
            message: 'What does the policy say?',
          },
          {
            supabaseAdmin: null,
            serviceAuthEnv: { EXPRESS_SERVICE_SECRET: MOCK_SERVICE_SECRET },
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  detail: `Traceback leaked secret=${MOCK_SERVICE_SECRET} jwt=${userJwt}`,
                }),
                { status: upstreamStatus }
              ),
          }
        );
        const bodyStr = JSON.stringify(res.body);
        assert(
          `Python HTTP ${upstreamStatus} maps cleanly to ${expectedStatus} and strips secrets/JWTs/tracebacks`,
          res.statusCode === expectedStatus &&
            !bodyStr.includes(MOCK_SERVICE_SECRET) &&
            !bodyStr.includes(userJwt) &&
            !bodyStr.includes('Traceback')
        );
      }

      // Network failure
      const netRes = await orchestrateDocumentRagChat(
        {
          user,
          accessToken: userJwt,
          message: 'What does the policy say?',
        },
        {
          supabaseAdmin: null,
          serviceAuthEnv: { EXPRESS_SERVICE_SECRET: MOCK_SERVICE_SECRET },
          fetchImpl: async () => {
            throw new Error(`ECONNREFUSED secret=${MOCK_SERVICE_SECRET}`);
          },
        }
      );
      assert(
        'Python network failure maps to 503 safely without exposing raw error or secret',
        netRes.statusCode === 503 &&
          !JSON.stringify(netRes.body).includes(MOCK_SERVICE_SECRET) &&
          !JSON.stringify(netRes.body).includes('ECONNREFUSED')
      );

      // Timeout failure
      const abortRes = await orchestrateDocumentRagChat(
        {
          user,
          accessToken: userJwt,
          message: 'What does the policy say?',
        },
        {
          supabaseAdmin: null,
          serviceAuthEnv: { EXPRESS_SERVICE_SECRET: MOCK_SERVICE_SECRET },
          fetchImpl: async () => {
            const err = new Error('Request aborted');
            err.name = 'AbortError';
            throw err;
          },
        }
      );
      assert(
        'Python timeout maps to 504 safely without exposing credentials',
        abortRes.statusCode === 504 && !JSON.stringify(abortRes.body).includes(MOCK_SERVICE_SECRET)
      );
    } finally {
      restoreLogs();
    }

    const joinedLogs = capturedLogs.join('\n');
    assert(
      'No logs emitted during proxy errors contain EXPRESS_SERVICE_SECRET or user JWT',
      !joinedLogs.includes(MOCK_SERVICE_SECRET) && !joinedLogs.includes(userJwt)
    );
  }

  // ---------------------------------------------------------------------------
  // 6. Browser NEVER calls Python /api/v1/chat directly & Fin AI Gemini unchanged
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 6: Zero Direct Browser-to-Python Chat Calls & Gemini Preservation ---');
  {
    let browserTargetUrl = '';
    let browserHeaders: Record<string, string> = {};
    const validAuth: SupabaseAuthLike = {
      getSession: async () => ({
        data: { session: { access_token: userJwt, expires_at: nowSec + 900 } },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    };

    // Even WITHOUT passing useCustomerOrchestrator, sendDocumentRagMessage MUST hit /api/rag-chat
    const chatRes = await sendDocumentRagMessage('Summarize account security guidelines', {
      supabaseAuth: validAuth,
      now: () => fixedNow.getTime(),
      fetchImpl: async (url, init) => {
        browserTargetUrl = String(url);
        browserHeaders = (init?.headers || {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            success: true,
            answer: 'Enable MFA on all accounts.',
            session_id: 'sess-browser-01',
            sources: [{ source: 'Security.pdf', page_number: 1 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });

    assert(
      'Browser sendDocumentRagMessage ALWAYS routes to /api/rag-chat (never Render /api/v1/chat) and never sends service secret',
      chatRes.success === true &&
        browserTargetUrl === RAG_ORCHESTRATED_CHAT_PATH &&
        !browserTargetUrl.includes('finsight-rag-api') &&
        !browserTargetUrl.includes('/api/v1/chat') &&
        browserHeaders['Authorization'] === `Bearer ${userJwt}` &&
        !(EXPRESS_SERVICE_AUTH_HEADER in browserHeaders)
    );

    // Fin AI — Gemini remains unaffected
    const gemRes = await orchestrateGeminiChat(
      {
        user,
        messages: [{ role: 'user', content: 'Explain diversification simply.' }],
        model: 'gemini-3.5-flash',
      },
      {
        supabaseAdmin: null,
        retrieveGroundedDocumentsImpl: async () => ({
          chunks: [],
          citations: [],
          groundingContextText: '',
          hasSufficientEvidence: false,
        }),
        aiClient: {
          models: {
            async generateContent() {
              return { text: 'Diversification spreads risk across asset classes.' };
            },
          },
        },
      }
    );
    assert(
      'Fin AI — Gemini orchestrator continues functioning independently without EXPRESS_SERVICE_SECRET',
      gemRes.statusCode === 200 &&
        gemRes.body.text === 'Diversification spreads risk across asset classes.' &&
        gemRes.body.modelUsed === 'gemini-3.5-flash'
    );
  }

  console.log(`\n==============================================================================`);
  console.log(`Phase 2B Express Proxy Auth Tests: ${pass} passed, ${fail} failed`);
  console.log(`==============================================================================`);
  if (fail > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});
