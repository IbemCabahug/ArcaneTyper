// Run locally with Node, Puppeteer and Chromium, as for verify-touch-play-browser.mjs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';

process.env.VITE_SUPABASE_URL = '';
process.env.VITE_SUPABASE_ANON_KEY = '';
const server = await createServer({
    root: fileURLToPath(new URL('../frontend/', import.meta.url)),
    envFile: false,
    server: { host: '127.0.0.1', port: 0 },
});
let browser;
let phase = 'launch Chromium';
const errors = [];
try {
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    const executablePath = process.env.BROWSER_PATH || [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ].find(existsSync);
    browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    phase = 'load the offline app';
    const page = await browser.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith(origin + '/') ? request.continue() : request.abort());
    await page.evaluateOnNewDocument(() => {
        localStorage.setItem('typerMaster_mageName', 'Board tester');
        const cached = { name: 'Device mage', score: 840, wpm: 70, accuracy: 90 };
        const realm = { score: [cached], wpm: [cached], accuracy: [cached] };
        localStorage.setItem('typermaster_hall_of_fame_v2', JSON.stringify({ easy: realm, normal: realm }));
        localStorage.setItem('typerMaster_runHistory', JSON.stringify([{ score: 840 }]));
    });
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const open = () => page.click('#open-leaderboard-btn');
    const textOf = selector => page.$eval(selector, el => el.innerText);
    const state = name => page.waitForSelector(`#leaderboard-status[data-state="${name}"]`);
    const snapshot = () => page.evaluate(() => ['typerMaster_syncQueue_v1', 'typerMaster_runHistory',
        'typermaster_hall_of_fame_v2'].map(key => localStorage.getItem(key)));
    await page.waitForFunction(() => !!window.game?.onBossPhaseChange);
    await page.waitForSelector('#open-leaderboard-btn', { visible: true });
    phase = 'show cached and pending scores while offline';
    await page.evaluate(async () => {
        const moduleUrl = name => performance.getEntriesByType('resource')
            .find(entry => new URL(entry.name).pathname.endsWith('/backend/' + name + '.js')).name;
        const { syncQueue } = await import(moduleUrl('syncQueue'));
        // Hold the background replay timer still while checking read-only navigation.
        syncQueue.stop();
        const draft = { difficulty: 'normal', name: 'Device mage', score: 600, wpm: 60, accuracy: 90, streak: 2 };
        syncQueue.enqueue('leaderboard', draft);
        syncQueue.enqueue('pending-score', { ...draft, name: 'Awaiting check' });
        syncQueue.enqueue('pending-score', { ...draft, difficulty: 'hard', name: 'Another realm' });
        syncQueue.enqueue('run', { score: 840 });
        window.boardFixture = { syncQueue, Leaderboard: (await import(moduleUrl('Leaderboard'))).Leaderboard };
    });
    const before = await snapshot();
    await open();
    assert.equal(await page.$('#leaderboard-difficulty-filter option[value="scribe"]'), null);
    await page.select('#leaderboard-difficulty-filter', 'normal');
    await state('unavailable');
    assert.equal(await page.$eval('#leaderboard-public', el => el.hidden), true);
    assert.doesNotMatch(await textOf('#leaderboard-body'), /Device mage|Awaiting check|#1/);
    assert.match(await textOf('#leaderboard-local-list'), /Device mage/);
    assert.match(await textOf('#leaderboard-pending-list'), /Awaiting check/);
    assert.match(await textOf('#leaderboard-pending-list'), /Device mage/);
    assert.doesNotMatch(await textOf('#leaderboard-pending-list'), /Another realm/);
    await page.keyboard.press('Escape');

    // Control only the remote read. Keep the real queue, cache, filters and renderer.
    phase = 'distinguish empty and successful public responses';
    await page.evaluate(() => {
        window.boardReads = [];
        window.boardFixture.Leaderboard.prototype._fetchTop = (realm, category) =>
            new Promise(resolve => window.boardReads.push({ realm, category, resolve }));
    });
    const settle = async (index, rows) => {
        await page.waitForFunction(i => !!window.boardReads[i], {}, index);
        await page.evaluate((i, result) => window.boardReads[i].resolve(result), index, rows);
    };
    const row = name => ({ name, score: 2, wpm: 35, accuracy: 89, streak: 7 });
    await open();
    await state('loading');
    await settle(0, []);
    await state('empty');
    assert.equal(await page.$eval('#leaderboard-public', el => el.hidden), true);
    assert.doesNotMatch(await textOf('#leaderboard-body'), /Device mage|Awaiting check|#1/);
    phase = 'ignore responses from superseded realm and category requests';
    await page.click('.tab-btn[data-category="wpm"]');
    await state('loading');
    assert.deepEqual(await page.$$eval('.tab-btn[aria-pressed="true"]', buttons =>
        buttons.map(button => button.dataset.category)), ['wpm']);
    await page.select('#leaderboard-difficulty-filter', 'hard');
    await settle(2, [row('Selected realm')]);
    await state('available');
    await settle(1, [row('Stale realm')]);
    assert.equal(await page.$eval('#leaderboard-public', el => el.hidden), false);
    assert.match(await textOf('#leaderboard-body'), /Selected realm/);
    assert.doesNotMatch(await textOf('#leaderboard-body'), /Stale realm|Another realm/);
    assert.match(await textOf('#leaderboard-pending-list'), /Another realm/);

    await page.click('.tab-btn[data-category="accuracy"]');
    await page.click('.tab-btn[data-category="score"]');
    await settle(4, [row('Selected category')]);
    await state('available');
    await settle(3, []);
    assert.match(await textOf('#leaderboard-body'), /Selected category/);
    phase = 'ignore responses after close and preserve the cache, queue and history';
    await page.click('.tab-btn[data-category="accuracy"]');
    await page.keyboard.press('Escape');
    await open();
    await settle(6, [row('New visit')]);
    await state('available');
    await settle(5, [row('Closed visit')]);
    assert.match(await textOf('#leaderboard-body'), /New visit/);
    assert.doesNotMatch(await textOf('#leaderboard-body'), /Closed visit/);
    assert.match(await textOf('#leaderboard-menu'), /unverified/i);
    assert.deepEqual(await snapshot(), before);

    phase = 'refresh the pending section while the board is open';
    await page.evaluate(() => {
        window.boardFixture.syncQueue.enqueue('leaderboard', {
            difficulty: document.querySelector('#leaderboard-difficulty-filter').value,
            name: 'Queued while open', score: 150, wpm: 20, accuracy: 80,
        });
    });
    assert.match(await textOf('#leaderboard-pending-list'), /Queued while open.*Awaiting upload/);
    assert.match(await textOf('#leaderboard-body'), /New visit/);
    assert.equal(await page.evaluate(() => window.boardReads.length), 7);

    phase = 'discard retired Scribe uploads without touching personal history';
    const legacyReplay = await page.evaluate(async () => {
        const { syncQueue, Leaderboard } = window.boardFixture;
        syncQueue.clear();
        Leaderboard.prototype.isTop10 = () => { throw new Error('Legacy Scribe scores must not query the board'); };
        syncQueue.enqueue('leaderboard', { difficulty: 'scribe', score: 80 });
        syncQueue.enqueue('pending-score', { difficulty: 'scribe', score: 80 });
        return syncQueue.flush();
    });
    assert.deepEqual(legacyReplay, { flushed: 2, remaining: 0 });
    assert.deepEqual((await snapshot()).slice(1), before.slice(1));
    assert.deepEqual(errors, []);
    console.log('PASS Hall of Fame states, queue updates, reversed reads, storage preservation and retired Scribe uploads');
} catch (error) {
    throw new Error(`Hall of Fame browser check failed while trying to ${phase}${errors.length ? `: ${errors.join(', ')}` : ''}`, { cause: error });
} finally {
    await browser?.close();
    await server.close();
}
