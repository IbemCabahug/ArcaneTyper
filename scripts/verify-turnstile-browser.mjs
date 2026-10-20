import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';
import puppeteer from 'puppeteer';

// Existing browser tooling, real DOM + modules; external traffic is blocked.
const server = await createServer({
    root: fileURLToPath(new URL('../frontend/', import.meta.url)),
    server: { port: 4193, strictPort: true, host: '127.0.0.1', fs: { allow: [fileURLToPath(new URL('../', import.meta.url))] } },
});
let browser;
try {
    await server.listen();
    const executablePath = process.env.BROWSER_PATH || [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ].find(existsSync);
    browser = await puppeteer.launch({ headless: true, timeout: 8000, ...(executablePath ? { executablePath } : {}) });
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(60000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith('http://127.0.0.1:') || request.url().startsWith('data:')
        ? request.continue() : request.abort());
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`, { waitUntil: 'domcontentloaded' });
    // Read Vite's resolved import URL so Windows drive-letter casing cannot
    // accidentally create a second SDK module instead of mocking AuthUI's one.
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    const transformed = await (await fetch(`${origin}/ui/AuthUI.js`)).text();
    const backendUrl = transformed.match(/from\s+["']([^"']*supabaseClient\.js[^"']*)["']/)?.[1];
    assert.ok(backendUrl, 'Cannot resolve AuthUI SDK dependency');
    const results = await page.evaluate(async (backendUrl) => {
        const { AuthUI } = await import('/ui/AuthUI.js');
        const { supabase } = await import(backendUrl);
        if (!supabase) throw Error('Local cloud config required for this browser test');
        const ui = new AuthUI({ stats: { isAuthenticated: false } }, document.getElementById('start-menu'), null);
        ui.ccUsername.value = 'audit@example.invalid'; ui.ccPassword.value = 'test-only';
        ui.ccName.value = 'Audit'; ui.ccEmail.value = 'audit@example.invalid';
        ui.turnstileSiteKey = 'test-only';
        let requests = 0;
        supabase.auth.signInWithPassword = supabase.auth.signUp = async () => {
            requests++;
            return { data: {}, error: { code: 'captcha_failed', message: 'test rejection' } };
        };
        const checks = [];
        for (const login of [true, false]) {
            ui.isLoginMode = login;
            ui._getTurnstileToken = async () => '';
            await ui.handleAuthSubmit();
            checks.push(requests === 0 && !ui.ccCreateBtn.disabled && ui.ccErrorMsg.innerText.includes('security check'));
        }
        ui.isLoginMode = true;
        ui._getTurnstileToken = async () => 'test-token';
        await ui.handleAuthSubmit();
        checks.push(requests === 1 && ui.ccErrorMsg.innerText.includes('Verification failed') && !ui.game.stats.isAuthenticated);
        return checks;
    }, backendUrl);
    assert.deepEqual(results, [true, true, true]);
    assert.deepEqual(errors, []);
    console.log('PASS Chromium real AuthUI/DOM: tokenless login/signup blocked; CAPTCHA rejection shown; no authenticated access or page exceptions');
} finally {
    await browser?.close();
    await server.close();
}