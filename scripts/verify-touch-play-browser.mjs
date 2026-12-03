import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';

// Optional local Chromium smoke test. Block external requests and load no project .env.
process.env.VITE_SUPABASE_URL = '';
process.env.VITE_SUPABASE_ANON_KEY = '';
const server = await createServer({ root: fileURLToPath(new URL('../frontend/', import.meta.url)), envFile: false, server: { host: '127.0.0.1', port: 0 } });
let browser;
try {
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    const executablePath = process.env.BROWSER_PATH || [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    ].find(existsSync);
    browser = await puppeteer.launch({ headless: true, timeout: 10000, ...(executablePath ? { executablePath } : {}) });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith(`${origin}/`) || request.url().startsWith('data:') ? request.continue() : request.abort());
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => !!window.game?.onBossPhaseChange, { timeout: 30000 });

    const visible = selector => page.$eval(selector, el => el.getClientRects().length > 0);
    const focusId = () => page.evaluate(() => document.activeElement.id);
    const tap = async selector => {
        await page.waitForSelector(selector, { visible: true });
        await page.tap(selector);
    };
    await page.waitForSelector('#character-creation-menu.active, #start-menu.active', { visible: true });
    if (await visible('#character-creation-menu')) {
        await page.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true });
        await page.focus('#cc-password');
        await page.keyboard.press('Tab');
        assert.equal(await focusId(), 'toggle-password-btn');
        for (const revealed of [true, false]) {
            await page.keyboard.press('Space');
            assert.equal(await page.$eval('#cc-password', el => el.type), revealed ? 'text' : 'password');
            assert.equal(await page.$eval('#toggle-password-btn', el => el.getAttribute('aria-pressed')), String(revealed));
        }
        await page.focus('#cc-toggle-mode');
        await page.keyboard.press('Enter');
        assert.equal(await page.$eval('#cc-password', el => el.autocomplete), 'new-password');
        assert.equal(await page.$$eval('.auth-card input, .auth-card select', fields =>
            fields.every(field => [...field.labels].some(label => label.textContent.trim()))), true);
        assert.doesNotMatch(await page.$eval('meta[name="viewport"]', el => el.content), /maximum-scale|user-scalable=no/i);
        const session = await page.createCDPSession();
        await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
        await page.waitForFunction(() => visualViewport.scale >= 1.99);
        for (const selector of ['#cc-create-btn', '#cc-guest-btn']) {
            assert.equal(await page.$eval(selector, el => {
                el.focus();
                el.scrollIntoView({ block: 'center' });
                const { x, y, width, height } = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
            }), true, selector + ' reachable in zoomed landscape registration');
        }
        await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
        await session.detach();
        await tap('#cc-guest-btn');
        await tap('#cc-guest-cancel-mode');
        assert.equal(await page.$eval('#cc-password', el => el.autocomplete), 'current-password');
        assert.match(await page.$eval('#cc-toggle-mode', el => el.textContent), /register/i);
        await tap('#cc-guest-btn');
        await page.type('#cc-name', 'Touch Test');
        await tap('#cc-create-btn');
    }
    await page.waitForSelector('#start-btn', { visible: true });
    for (const closeKey of ['Escape', 'Enter']) {
        await page.focus('#open-leaderboard-btn');
        await page.keyboard.press('Enter');
        assert.equal(await focusId(), 'leaderboard-title');
        await page.keyboard.down('Shift');
        await page.keyboard.press('Tab');
        await page.keyboard.up('Shift');
        assert.equal(await focusId(), 'close-leaderboard-btn');
        await page.keyboard.press(closeKey);
        assert.equal(await focusId(), 'open-leaderboard-btn');
    }
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    assert.equal(await visible('#gameplay-actions'), false);
    await tap('#start-btn');
    await page.evaluate(() => {
        window.castCalls = 0;
        window.game.combatSystem.castUltimateSpell = () => { window.castCalls++; };
    });
    const animations = () => page.evaluate(() => {
        const stats = window.game.stats;
        const combo = stats.combo;
        stats.combo = 20;
        stats.updateHUD();
        const names = [
            getComputedStyle(document.querySelector('#app'), '::before').animationName,
            getComputedStyle(document.querySelector('.arena-lobby-waiting-copy')).animationName,
            getComputedStyle(document.querySelector('#combo-display')).animationName,
        ];
        stats.combo = combo;
        stats.updateHUD();
        return names;
    });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    assert.deepEqual(await animations(), ['floatUp', 'pulseOpacity', 'pulseCombo']);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    assert.deepEqual(await animations(), ['none', 'none', 'pulseCombo']);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    for (const [width, height] of [[320, 568], [390, 844], [844, 390], [768, 1024], [820, 1180], [1024, 768], [1180, 820]]) {
        await page.setViewport({ width, height, isMobile: true, hasTouch: true });
        assert.equal(await page.$eval('#mobile-nova-btn', el => {
            const { left, right, top, bottom, height } = el.getBoundingClientRect();
            return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && height >= 44;
        }), true, `Cast button fits ${width}x${height}`);
    }
    await tap('#mobile-nova-btn');
    assert.equal(await page.evaluate(() => window.castCalls), 1);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.castCalls), 2);
    await page.keyboard.press('Tab');
    assert.notEqual(await focusId(), 'mobile-input');
    assert.equal(await page.evaluate(() => window.castCalls), 2);
    await page.focus('#gameplay-pause-btn');
    await page.keyboard.press('Enter');
    assert.equal(await focusId(), 'resume-btn');
    assert.equal(await visible('#gameplay-actions'), false);
    assert.equal(await page.evaluate(() => window.game.isPaused && window.game.isRunning), true);
    await tap('#pause-settings-btn');
    await tap('#performance-description');
    assert.equal(await page.evaluate(() => document.activeElement.closest('#settings-dialog') !== null), true);
    await tap('#close-settings-btn');
    await tap('#resume-btn');
    assert.equal(await focusId(), 'mobile-input');
    await page.evaluate(() => window.game.startBossPhase());
    assert.equal(await page.$eval('#gameplay-pause-btn', el => el.disabled), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.game.isPaused), false);
    await page.evaluate(() => window.game.endBossPhase());
    assert.equal(await page.$eval('#gameplay-pause-btn', el => el.disabled), false);
    await page.evaluate(() => window.game.triggerGameOver());
    assert.equal(await visible('#mobile-nova-btn'), false);
    assert.notEqual(await focusId(), 'mobile-input');
    await tap('#return-dashboard-btn');

    await page.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true });
    await page.waitForFunction(() => innerWidth === 844);
    // Enter through the real menu handler without depending on the dashboard's
    // scroll position immediately after a simulated rotation.
    const startScribe = () => page.$eval('#practice-btn', el => el.click());
    await startScribe();
    await page.waitForSelector('#practice-actions:not([hidden])', { visible: true });
    await page.evaluate(() => document.getElementById('mobile-input').blur());
    await tap('#scribe-type-btn');
    assert.equal(await focusId(), 'mobile-input');
    await tap('#scribe-exit-btn');
    assert.equal(await focusId(), 'practice-btn');
    assert.equal(await visible('#practice-actions'), false);
    await startScribe();
    await page.evaluate(() => document.getElementById('toast-container').append(document.createElement('div')));
    await page.keyboard.press('Escape');
    assert.equal(await visible('#practice-actions'), false);
    await page.setViewport({ width: 1280, height: 800, isMobile: false, hasTouch: false });
    await page.click('#start-btn');
    assert.equal(await visible('#gameplay-pause-btn'), true);
    assert.equal(await visible('#mobile-nova-btn'), false);
    assert.equal(await visible('#gameplay-type-btn'), false);
    assert.deepEqual(errors, []);
    console.log('PASS Chromium: auth labels, keyboard reveal, zoomed landscape registration, board focus, reduced motion, seven touch layouts, pause/resume, casting and Scribe exit.');
} finally {
    await browser?.close();
    await server.close();
}
