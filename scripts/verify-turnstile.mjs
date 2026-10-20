import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Execute the real AuthUI class with fake browser/SDK boundaries. No network,
// credentials, real CAPTCHA solving or copied implementation is involved.
const source = readFileSync(new URL('../frontend/ui/AuthUI.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace('export class AuthUI', 'class AuthUI')
    .replaceAll('import.meta.env', 'buildEnv');
const calls = [];
let response = { data: {}, error: { code: 'captcha_failed', message: 'captcha rejected' } };
const context = vm.createContext({
    buildEnv: {}, window: {}, document: {}, console,
    setTimeout, setInterval, clearInterval, Date,
    DEFAULT_MAGE_CLASS: 'novice', normalizeMageClass: value => value,
    sessionStorage: { setItem() {}, removeItem() {} },
    supabase: { auth: {
        signInWithPassword: async payload => { calls.push(['login', payload]); return response; },
        signUp: async payload => { calls.push(['signup', payload]); return response; },
    } },
});
vm.runInContext(`${source}\nglobalThis.AuthUI = AuthUI;`, context);
const proto = context.AuthUI.prototype;
function fixture(login = true) {
    const ui = Object.create(proto);
    Object.assign(ui, {
        isLoginMode: login, isGuestMode: false, authSubmitting: false,
        lockoutUntil: 0, failedAttempts: 0, turnstileSiteKey: 'production-key',
        turnstileWidgetId: null, turnstileToken: '',
        ccUsername: { value: 'audit@example.invalid' }, ccName: { value: 'Audit' },
        ccPassword: { value: 'test-only' }, ccEmail: { value: 'audit@example.invalid' },
        ccClass: { value: 'novice' }, ccCreateBtn: { disabled: false }, ccErrorMsg: { innerText: '' },
        game: { stats: { isAuthenticated: false } },
        resets: 0,
        _resetTurnstile() { this.turnstileToken = ''; this.resets++; },
    });
    calls.length = 0;
    return ui;
}
let passed = 0;
async function check(name, run) {
    await run();
    passed++;
    console.log(`PASS ${name}`);
}
for (const login of [true, false]) {
    const mode = login ? 'login' : 'signup';
    for (const failure of ['missing-key', 'empty-token', 'widget-error']) {
        await check(`${mode}: ${failure} sends no auth request`, async () => {
            const ui = fixture(login);
            if (failure === 'missing-key') ui.turnstileSiteKey = '';
            ui._getTurnstileToken = async () => {
                if (failure === 'widget-error') throw Error('blocked script');
                return '';
            };
            await ui.handleAuthSubmit();
            assert.equal(calls.length, 0);
            assert.equal(ui.game.stats.isAuthenticated, false);
            assert.equal(ui.ccCreateBtn.disabled, false);
            assert.ok(ui.ccErrorMsg.innerText);
        });
    }
    await check(`${mode}: token forwarded; server CAPTCHA failure resets without password penalty`, async () => {
        const ui = fixture(login);
        ui._getTurnstileToken = async () => 'single-use-token';
        await ui.handleAuthSubmit();
        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], mode);
        assert.equal(calls[0][1].options.captchaToken, 'single-use-token');
        assert.equal(ui.resets, 1);
        assert.equal(ui.failedAttempts, 0);
        assert.equal(ui.ccCreateBtn.disabled, false);
    });
}
await check('overlapping submissions send only one request', async () => {
    const ui = fixture();
    let resolve;
    ui._getTurnstileToken = () => new Promise(r => { resolve = r; });
    const first = ui.handleAuthSubmit();
    await ui.handleAuthSubmit();
    assert.equal(calls.length, 0);
    resolve('one-token');
    await first;
    assert.equal(calls.length, 1);
});
for (const outcome of ['success', 'error', 'throw']) {
    await check(`SDK ${outcome} clears the consumed token`, async () => {
        const ui = fixture();
        ui.turnstileToken = 'old-token';
        const submit = async () => {
            if (outcome === 'throw') throw Error('network');
            return outcome === 'success' ? { data: {} } : { error: {} };
        };
        if (outcome === 'throw') await assert.rejects(ui._submitVerifiedAuth(submit));
        else await ui._submitVerifiedAuth(submit);
        assert.equal(ui.turnstileToken, '');
        assert.equal(ui.resets, 1);
    });
}
await check('unexpected failure releases submit lock and button', async () => {
    const ui = fixture();
    ui._handleAuthSubmit = async () => { ui.ccCreateBtn.disabled = true; throw Error('network'); };
    await ui.handleAuthSubmit();
    assert.equal(ui.authSubmitting, false);
    assert.equal(ui.ccCreateBtn.disabled, false);
    assert.match(ui.ccErrorMsg.innerText, /connection/);
});
await check('submission cleanup does not unlock an active lockout', async () => {
    const ui = fixture();
    ui._handleAuthSubmit = async () => { ui.lockoutUntil = Date.now() + 60000; };
    await ui.handleAuthSubmit();
    assert.equal(ui.ccCreateBtn.disabled, true);
});
await check('email-confirmation signup does not grant authenticated UI access', async () => {
    const ui = fixture(false);
    ui._getTurnstileToken = async () => 'token';
    response = { data: { user: { id: 'pending-confirmation' }, session: null }, error: null };
    await ui.handleAuthSubmit();
    assert.equal(ui.game.stats.isAuthenticated, false);
    assert.match(ui.ccErrorMsg.innerText, /confirm/);
});
await check('reset clears cached token even when script is unavailable', () => {
    const ui = fixture();
    ui.turnstileToken = 'stale';
    proto._resetTurnstile.call(ui);
    assert.equal(ui.turnstileToken, '');
});
await check('guest play remains local and does not request CAPTCHA', async () => {
    const ui = fixture();
    ui.isGuestMode = true;
    ui.turnstileSiteKey = '';
    ui.game.stats.saveProgression = () => {};
    const menu = () => ({ classList: { add() {}, remove() {} } });
    ui.ccMenu = menu(); ui.startMenu = menu();
    ui._getTurnstileToken = () => { throw Error('guest must never challenge'); };
    await ui.handleAuthSubmit();
    assert.equal(calls.length, 0);
    assert.equal(ui.isGuest, true);
    assert.equal(ui.game.stats.isAuthenticated, false);
});
console.log(`All ${passed} Turnstile behavior checks passed.`);