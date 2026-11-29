import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';

// Local-only smoke. Neither authentication nor score publishing is exercised.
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
    browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    const page = await browser.newPage();
    const errors = [];
    const writes = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
        if (request.method() !== 'GET') writes.push(request.url());
        return request.url().startsWith(`${origin}/`) ? request.continue() : request.abort();
    });
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const text = selector => page.$eval(selector, el => el.textContent.trim());
    const focus = () => page.evaluate(() => document.activeElement.id);
    const tap = async selector => {
        await page.waitForSelector(selector, { visible: true });
        await page.tap(selector);
    };

    await tap('#guest-quick-play-btn');
    assert.equal(await text('#scribe-timer-display'), '30');
    assert.equal(await focus(), 'mobile-input');
    assert.equal(await page.evaluate(() => game.stats.isAuthenticated), false);
    const historyBefore = await page.evaluate(() => ({ xp: game.stats.totalXP, records: game.stats.getWpmHistory() }));
    await new Promise(resolve => setTimeout(resolve, 150));
    await page.waitForFunction(() => document.querySelector('#scribe-timer-display').textContent === '30');
    await page.keyboard.press('Space'); // skip the first word (mark its prompt for the drill)
    const activeWord = await page.$eval('#practice-text-container .word-done', el => el.querySelector('.letter').textContent);
    assert.ok(activeWord);
    await page.waitForSelector('#practice-results:not(.hidden)', { visible: true, timeout: 36000 });
    assert.equal(await focus(), 'practice-retry-btn');
    await tap('#scribe-drill-btn');
    assert.match(await text('#scribe-guide'), /Missed-word drill/);
    assert.equal(await page.$$eval('#practice-text-container .word', words => words.length), 2);
    await new Promise(resolve => setTimeout(resolve, 150));
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await page.waitForSelector('#practice-results:not(.hidden)', { visible: true });
    await tap('#practice-retry-btn');
    assert.match(await text('#scribe-guide'), /Missed-word drill/);
    assert.deepEqual(await page.evaluate(() => ({ xp: game.stats.totalXP, records: game.stats.getWpmHistory() })), historyBefore);
    await tap('#scribe-exit-btn');
    await tap('#first-spell-btn');
    assert.match(await text('#scribe-guide'), /First Spell/);
    assert.equal(await page.$$eval('#practice-text-container .word', words => words.length), 5);
    await tap('#scribe-exit-btn');

    await tap('#start-btn');
    const format = await page.evaluate(() => [game.difficulty, game.gameMode, game.dictionary.activeDictionary]);
    await page.evaluate(() => {
        document.querySelector('#difficulty-select').value = 'hard';
        document.querySelector('#dictionary-select').value = 'coding';
        game.stats.score = 42;
        game.triggerGameOver();
    });
    await page.waitForSelector('#restart-btn', { visible: true });
    assert.equal(await focus(), 'restart-btn');
    assert.match(await text('#survival-best'), /New personal best.*42/);
    await tap('#restart-btn');
    assert.deepEqual(await page.evaluate(() => [game.difficulty, game.gameMode, game.dictionary.activeDictionary]), format);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('PASS guest Quick Play, local drills, First Spell, result focus, personal best and same-format Survival retry');
} finally {
    await browser?.close();
    await server.close();
}