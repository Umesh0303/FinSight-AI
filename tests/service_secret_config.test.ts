/**
 * FinSight AI — Validation Tests for Server-Only EXPRESS_SERVICE_SECRET Configuration
 *
 * Strictly validates without ever printing, returning, or logging the actual secret.
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import {
  getExpressServiceSecretStatus,
  requireExpressServiceSecret,
  ServiceAuthConfigError,
} from '../src/server/serviceAuthConfig';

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

console.log('==============================================================================');
console.log('FinSight AI — Server-Only EXPRESS_SERVICE_SECRET Configuration Validation');
console.log('==============================================================================\n');

// 1. Validate secret parser/loader with a valid 64-hex fixture + inspect live runtime .env without ever printing secrets
const validFixtureEnv = {
  EXPRESS_SERVICE_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
};
const fixtureStatus = getExpressServiceSecretStatus(validFixtureEnv);
assert(
  'Server secret validator accepts a 64-hex (32-byte) secret and reports configured + validFormat',
  fixtureStatus.configured === true && fixtureStatus.validFormat === true && fixtureStatus.lengthSatisfied === true
);
const fixtureLoaded = requireExpressServiceSecret(validFixtureEnv);
assert(
  'requireExpressServiceSecret returns validated 64-hex secret cleanly',
  /^[0-9a-f]{64}$/.test(fixtureLoaded)
);

const runtimeStatus = getExpressServiceSecretStatus();
let loadedRuntimeSecret: string | null = null;
if (runtimeStatus.configured) {
  loadedRuntimeSecret = requireExpressServiceSecret();
  assert(
    'Live runtime EXPRESS_SERVICE_SECRET in .env is 64 hex characters and validFormat',
    runtimeStatus.validFormat === true &&
      runtimeStatus.lengthSatisfied === true &&
      /^[0-9a-f]{64}$/.test(loadedRuntimeSecret)
  );
} else {
  let runtimeFailedClosed = false;
  try {
    requireExpressServiceSecret();
  } catch (err) {
    runtimeFailedClosed = err instanceof ServiceAuthConfigError && err.code === 'SERVICE_SECRET_MISSING';
  }
  console.log('[INFO] EXPRESS_SERVICE_SECRET is not injected in this sandbox .env — verified runtime fail-closed (503 SERVICE_SECRET_MISSING).');
  assert(
    'When EXPRESS_SERVICE_SECRET is absent from runtime env, requireExpressServiceSecret fails closed with SERVICE_SECRET_MISSING',
    runtimeFailedClosed
  );
}

// 2. Verify fail-closed behavior when secret is missing or placeholder
for (const [label, envObj, expectedCode] of [
  ['undefined secret', { EXPRESS_SERVICE_SECRET: undefined }, 'SERVICE_SECRET_MISSING'],
  ['empty string secret', { EXPRESS_SERVICE_SECRET: '   ' }, 'SERVICE_SECRET_MISSING'],
  ['<placeholder> value', { EXPRESS_SERVICE_SECRET: '<generated-secret>' }, 'SERVICE_SECRET_INVALID'],
  ['changeme value', { EXPRESS_SERVICE_SECRET: 'changeme-1234567890123456789012345678' }, 'SERVICE_SECRET_INVALID'],
  ['short weak string', { EXPRESS_SERVICE_SECRET: 'too-short-secret' }, 'SERVICE_SECRET_INVALID'],
  ['low entropy repeated char', { EXPRESS_SERVICE_SECRET: 'a'.repeat(64) }, 'SERVICE_SECRET_INVALID'],
] as const) {
  let caughtCode = '';
  let errorLeaksInput = false;
  try {
    requireExpressServiceSecret(envObj as Record<string, string | undefined>);
  } catch (err) {
    if (err instanceof ServiceAuthConfigError) {
      caughtCode = err.code;
      const rawVal = String(envObj.EXPRESS_SERVICE_SECRET || '').trim();
      if (rawVal.length > 8 && err.message.includes(rawVal)) {
        errorLeaksInput = true;
      }
    }
  }
  assert(
    `Fails safely with ${expectedCode} on ${label} without leaking secret value`,
    caughtCode === expectedCode && !errorLeaksInput
  );
}

// 3. Verify .gitignore, .env.example, and zero VITE_ client exposure
const gitignoreSrc = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
assert(
  '.gitignore excludes .env and .env*.local',
  /^\s*\.env\s*$/m.test(gitignoreSrc) && /^\s*\.env\*\.local\s*$/m.test(gitignoreSrc)
);

const envExampleSrc = fs.readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8');
assert(
  '.env.example contains ONLY empty placeholder for EXPRESS_SERVICE_SECRET (never actual secret)',
  /^\s*EXPRESS_SERVICE_SECRET=\s*$/m.test(envExampleSrc) &&
    (!loadedRuntimeSecret || !envExampleSrc.includes(loadedRuntimeSecret)) &&
    !/VITE_EXPRESS_SERVICE_SECRET/.test(envExampleSrc)
);

const envRawSrc = fs.existsSync(path.resolve(process.cwd(), '.env'))
  ? fs.readFileSync(path.resolve(process.cwd(), '.env'), 'utf8')
  : '';
assert(
  '.env does not expose VITE_EXPRESS_SERVICE_SECRET',
  !/VITE_EXPRESS_SERVICE_SECRET/.test(envRawSrc)
);

// 4. Verify client source and built dist bundle never contain the secret or VITE_EXPRESS_SERVICE_SECRET
const srcDir = path.resolve(process.cwd(), 'src');
const serverTsSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
const ragOrchestratorSrc = fs.readFileSync(path.resolve(srcDir, 'server/ragChatOrchestrator.ts'), 'utf8');
const ragApiSrc = fs.readFileSync(path.resolve(srcDir, 'services/ragApi.ts'), 'utf8');

assert(
  'X-FinSight-Service-Auth and EXPRESS_SERVICE_SECRET exist ONLY server-side (ragChatOrchestrator via requireExpressServiceSecret) and NEVER in browser ragApi.ts',
  ragOrchestratorSrc.includes('X-FinSight-Service-Auth') &&
    ragOrchestratorSrc.includes('requireExpressServiceSecret') &&
    !ragApiSrc.includes('X-FinSight-Service-Auth') &&
    !ragApiSrc.includes('EXPRESS_SERVICE_SECRET') &&
    !serverTsSrc.includes('X-FinSight-Service-Auth')
);

assert(
  'server.ts does not log process.env.EXPRESS_SERVICE_SECRET or expose it in any response',
  !/console\.(log|info|warn|error).*process\.env\.EXPRESS_SERVICE_SECRET/.test(serverTsSrc) &&
    !/res\.json\([\s\S]*EXPRESS_SERVICE_SECRET/.test(serverTsSrc)
);

// Check built dist directory if present
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  let foundInDist = false;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(js|css|html|json)$/i.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        if (
          (loadedRuntimeSecret && text.includes(loadedRuntimeSecret)) ||
          text.includes('EXPRESS_SERVICE_SECRET') ||
          text.includes('X-FinSight-Service-Auth')
        ) {
          foundInDist = true;
        }
      }
    }
  };
  walk(distDir);
  assert('Built production client bundle (dist/) never contains the secret, EXPRESS_SERVICE_SECRET, or X-FinSight-Service-Auth', !foundInDist);
}

console.log(`\n==============================================================================`);
console.log(`Service Secret Config Validation: ${pass} passed, ${fail} failed`);
console.log(`==============================================================================`);
if (fail > 0) process.exit(1);
