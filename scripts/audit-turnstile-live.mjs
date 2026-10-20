import assert from 'node:assert/strict';

// Explicit opt-in: four negative auth requests, no signup, email, database write,
// real credentials, or attempt to obtain a valid CAPTCHA token. Not a load test.
if (!process.argv.includes('--confirm-live')) {
    console.log('Usage: node scripts/audit-turnstile-live.mjs --confirm-live');
    process.exit(1);
}
const origin = 'https://arcane-typer.vercel.app';
async function get(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    assert.ok(res.ok, `Public asset returned HTTP ${res.status}`);
    return res.text();
}
const html = await get(origin);
const asset = html.match(/<script[^>]*src="([^"]+)"/)?.[1];
assert.ok(asset, 'Cannot locate deployed JavaScript entry');
assert.equal(new URL(asset, origin).origin, origin);
const js = await get(new URL(asset, origin));
const hosts = [...new Set(js.match(/https:\/\/[a-z0-9]+\.supabase\.co/g) || [])];
assert.equal(hosts.length, 1, 'Ambiguous deployment backend; stop rather than guess');
const keys = [...new Set(js.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) || [])]
    .map(key => ({ key, role: JSON.parse(Buffer.from(key.split('.')[1], 'base64url')).role }));
assert.ok(!keys.some(item => item.role === 'service_role'), 'Privileged key in public bundle: investigate immediately');
const key = keys.find(item => item.role === 'anon')?.key;
assert.ok(key, 'Cannot identify public anon key; stop rather than use a privileged credential');
assert.ok(/0x[A-Za-z0-9_-]{20,}/.test(js), 'Expected production Turnstile sitekey not found');
console.log(`Deployment: ${asset}; backend: ${new URL(hosts[0]).hostname}; public key role: anon`);
for (const endpoint of ['token?grant_type=password', 'signup']) {
    for (const token of [undefined, 'audit-invalid-token']) {
        // Missing signup fields are intentional: if CAPTCHA is disabled this
        // must fail validation, never create an account or send a real email.
        const payload = endpoint === 'signup' ? {} : {
            email: 'turnstile-audit-nonexistent@example.invalid',
            password: 'NotARealAccount-AuditOnly-2026',
        };
        if (token) payload.gotrue_meta_security = { captcha_token: token };
        const res = await fetch(`${hosts[0]}/auth/v1/${endpoint}`, {
            method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
        });
        const body = await res.json();
        assert.equal(Boolean(body.access_token || body.session), false, 'Unexpected session response');
        assert.equal(body.error_code, 'captcha_failed', `${endpoint}: HTTP ${res.status}; CAPTCHA rejection not proven`);
        assert.equal(res.status, 400);
        console.log(`PASS ${endpoint.split('?')[0]} ${token ? 'invalid' : 'missing'} token: HTTP 400 captcha_failed; no session`);
    }
}
console.log('Negative auth checks passed. Does NOT prove bot detection, replay rejection, RLS, or deployed DB throttles.');