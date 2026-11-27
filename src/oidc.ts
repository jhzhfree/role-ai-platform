import { Fault, check, env, project, tenant, type Actor } from './common';
type Jose = typeof import('jose', { with: { 'resolution-mode': 'import' } });
let keys: ReturnType<Jose['createRemoteJWKSet']> | undefined;
export async function employee(bearer: string): Promise<Actor> {
  const { jwtVerify, createRemoteJWKSet } = await import('jose');
  const issuer = env('OIDC_ISSUER'),
    uri = new URL(env('OIDC_JWKS_URL'));
  check(uri.protocol === 'https:', 503, 'OIDC_HTTPS_REQUIRED');
  keys ??= createRemoteJWKSet(uri, { timeoutDuration: 3000 });
  let subject;
  try {
    const verified = await jwtVerify(bearer, keys, {
      issuer,
      audience: env('OIDC_AUDIENCE'),
      algorithms: ['RS256', 'ES256'],
      requiredClaims: ['sub', 'exp'],
    });
    subject = verified.payload.sub!;
  } catch {
    throw new Fault(401, 'INVALID_EMPLOYEE_TOKEN');
  }
  const map = JSON.parse(env('OIDC_SUBJECT_ROLES'));
  const role = Object.hasOwn(map, subject) ? map[subject] : null;
  check(
    role === 'owner' || role === 'finance' || role === 'requester',
    403,
    'PROJECT_FORBIDDEN',
  );
  return { id: 'oidc/' + subject, role, project, tenant };
}
