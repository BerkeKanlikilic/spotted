import { describe, expect, it } from 'vitest';
import { errorMessage, redactSecrets } from '../src/lib/errors.js';

describe('errorMessage', () => {
  it('scrubs credentials from Twurple-style token errors and flattens to one line', () => {
    const err = new Error(
      'Encountered HTTP status code 400: Bad Request\n\nURL: token?grant_type=client_credentials&client_id=abc123&client_secret=s3cr3t\nMethod: POST\nBody:\n{\n  "message": "invalid client"\n}',
    );
    const message = errorMessage(err);
    expect(message).not.toContain('s3cr3t');
    expect(message).not.toContain('abc123');
    expect(message).not.toContain('\n');
    expect(message).toContain('client_secret=[redacted]');
    expect(message).toContain('invalid client');
  });

  it('leaves ordinary words alone', () => {
    expect(errorMessage(new Error('OAuth Error: Client credentials token request failed: 401 Unauthorized'))).toBe(
      'OAuth Error: Client credentials token request failed: 401 Unauthorized',
    );
  });

  it('handles non-Error values', () => {
    expect(errorMessage('boom')).toBe('boom');
  });

  it('prefixes the error code when the message leaves it out', () => {
    // Prisma's driver-adapter errors carry the cause only in `code`; the message is just a code frame.
    const err = Object.assign(new Error('Invalid `db.sighting.findMany()` invocation in\naccuracy.ts:53:17'), {
      code: 'ECONNREFUSED',
    });
    expect(errorMessage(err)).toBe('[ECONNREFUSED] Invalid `db.sighting.findMany()` invocation in accuracy.ts:53:17');
  });

  it('does not repeat a code the message already contains', () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
    expect(errorMessage(err)).toBe('connect ECONNREFUSED 127.0.0.1:5432');
  });
});

describe('redactSecrets', () => {
  it('scrubs bearer tokens, access tokens and Discord webhook tokens', () => {
    const text =
      'Authorization: Bearer abc.def-ghi https://x/cb?access_token=tok123&x=1 https://discord.com/api/webhooks/123/WeBhOoK-tOkEn_1';
    const redacted = redactSecrets(text);
    expect(redacted).toBe(
      'Authorization: Bearer [redacted] https://x/cb?access_token=[redacted]&x=1 https://discord.com/api/webhooks/123/[redacted]',
    );
  });

  it('scrubs Discord bot tokens', () => {
    // A fake token, assembled at runtime so secret scanners don't flag the literal.
    const fakeToken = [Buffer.from('123456789012345678').toString('base64url'), 'GaBcDe', 'abcdefghijklmnopqrstuvwxyz_0123456789'].join('.');
    expect(redactSecrets(`401 for Bot ${fakeToken}`)).toBe('401 for Bot [redacted]');
    expect(redactSecrets('Discord bot connected; channel 1290000000000000000')).toBe('Discord bot connected; channel 1290000000000000000');
  });

  it('scrubs the password from Postgres connection strings', () => {
    expect(redactSecrets('connect failed: postgresql://postgres:pA55-w0rd@postgres.railway.internal:5432/railway')).toBe(
      'connect failed: postgresql://postgres:[redacted]@postgres.railway.internal:5432/railway',
    );
  });
});
