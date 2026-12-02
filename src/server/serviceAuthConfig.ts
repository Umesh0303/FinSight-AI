/**
 * FinSight AI — Server-Only Service Authentication Secret Configuration
 *
 * Loads and validates EXPRESS_SERVICE_SECRET exclusively on the Express server.
 * Security invariants:
 * - Never reads or falls back to any VITE_* client-exposed variable.
 * - Rejects empty values, known placeholders, and low-entropy short strings.
 * - Fails closed when required via requireExpressServiceSecret().
 * - Never logs, serializes, or returns the secret value in status objects or errors.
 */

const KNOWN_PLACEHOLDER_PATTERNS = [
  /^$/,
  /^<.*>$/,
  /^your[-_ ]?/i,
  /placeholder/i,
  /changeme/i,
  /replace[-_ ]?me/i,
  /^example/i,
  /^test[-_ ]?secret$/i,
  /^demo/i,
  /^default/i,
  /^secret$/i,
  /^password$/i,
];

const MIN_SECRET_LENGTH = 32; // Minimum 32 chars (64 hex chars for 32 random bytes)

export class ServiceAuthConfigError extends Error {
  public readonly code: 'SERVICE_SECRET_MISSING' | 'SERVICE_SECRET_INVALID';
  public readonly statusCode = 503;

  constructor(
    code: 'SERVICE_SECRET_MISSING' | 'SERVICE_SECRET_INVALID',
    message: string
  ) {
    super(message);
    this.name = 'ServiceAuthConfigError';
    this.code = code;
  }
}

export interface ExpressServiceSecretStatus {
  configured: boolean;
  validFormat: boolean;
  lengthSatisfied: boolean;
}

function validateRawSecretValue(
  rawValue: unknown
): { ok: true; secret: string } | { ok: false; code: 'SERVICE_SECRET_MISSING' | 'SERVICE_SECRET_INVALID' } {
  if (typeof rawValue !== 'string') {
    return { ok: false, code: 'SERVICE_SECRET_MISSING' };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, code: 'SERVICE_SECRET_MISSING' };
  }

  for (const pattern of KNOWN_PLACEHOLDER_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { ok: false, code: 'SERVICE_SECRET_INVALID' };
    }
  }

  if (trimmed.length < MIN_SECRET_LENGTH) {
    return { ok: false, code: 'SERVICE_SECRET_INVALID' };
  }

  // Reject single-character or trivial repetitive secrets
  if (new Set(trimmed).size < 8) {
    return { ok: false, code: 'SERVICE_SECRET_INVALID' };
  }

  return { ok: true, secret: trimmed };
}

/**
 * Inspects EXPRESS_SERVICE_SECRET readiness safely without ever returning
 * or logging the secret string.
 */
export function getExpressServiceSecretStatus(
  env: Record<string, string | undefined> = process.env
): ExpressServiceSecretStatus {
  const raw = env.EXPRESS_SERVICE_SECRET;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const validation = validateRawSecretValue(raw);
  return {
    configured: trimmed.length > 0,
    validFormat: validation.ok,
    lengthSatisfied: trimmed.length >= MIN_SECRET_LENGTH,
  };
}

/**
 * Retrieves the validated server-only EXPRESS_SERVICE_SECRET when a service-to-service
 * operation requires it. Fails closed with ServiceAuthConfigError if missing or invalid.
 */
export function requireExpressServiceSecret(
  env: Record<string, string | undefined> = process.env
): string {
  const result = validateRawSecretValue(env.EXPRESS_SERVICE_SECRET);
  if (!result.ok) {
    if (result.code === 'SERVICE_SECRET_MISSING') {
      throw new ServiceAuthConfigError(
        'SERVICE_SECRET_MISSING',
        'Service-to-service authentication is unavailable because EXPRESS_SERVICE_SECRET is not configured on the Express server.'
      );
    }
    throw new ServiceAuthConfigError(
      'SERVICE_SECRET_INVALID',
      'Service-to-service authentication configuration is invalid (placeholder or insufficient length).'
    );
  }
  return result.secret;
}
