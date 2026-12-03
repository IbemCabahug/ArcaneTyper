import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { WebSocketServer } from 'ws';
import { createServer as createViteServer } from '../frontend/node_modules/vite/dist/node/index.js';

// Run with node scripts/verify-arena-two-player-browser.mjs. This loopback fixture
// covers browser gameplay through the Supabase SDK and a small Phoenix relay.
// It uses synthetic sessions and does not test Supabase auth or room admission.
const service = createHttpServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] || '*');
    if (request.method === 'OPTIONS' || request.method === 'HEAD' || request.method === 'POST') {
        response.writeHead(request.method === 'POST' ? 201 : 204).end();
        return;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(request.url.startsWith('/rest/v1/profiles?') ? '{}' : '[]');
});
const relay = new WebSocketServer({ server: service, path: '/realtime/v1/websocket' });
const rooms = new Map();
const issued = [];
const channelEvents = [];
const relayErrors = [];
let presenceRef = 0;

// Phoenix v2 uses JSON arrays and encodes broadcasts in binary envelopes.
// Each length byte bounds one field of the envelope before its JSON payload.
function readFrame(raw, binary) {
    if (!binary) return JSON.parse(raw.toString());
    assert.equal(raw[0], 3, 'expected a broadcast push');
    assert.equal(raw[6], 1, 'expected a JSON payload');
    let offset = 7;
    const fields = [...raw.subarray(1, 6)].map(length => {
        const value = raw.toString('utf8', offset, offset + length);
        offset += length;
        return value;
    });
    const [joinRef, ref, topic, event] = fields;
    return [joinRef, ref, topic, 'broadcast', { type: 'broadcast', event, payload: JSON.parse(raw.toString('utf8', offset)) }];
}

function send(socket, topic, event, payload, { joinRef = null, ref = null } = {}) {
    if (socket.readyState === 1) socket.send(JSON.stringify([joinRef, ref, topic, event, payload]));
}

function leave(socket, topic) {
    const room = rooms.get(topic);
    const member = room?.get(socket);
    if (!member) return;
    room.delete(socket);
    if (room.size === 0) rooms.delete(topic);
    if (!member.meta) return;
    const diff = { joins: {}, leaves: { [member.key]: { metas: [member.meta] } } };
    for (const peer of room.keys()) send(peer, topic, 'presence_diff', diff);
}

relay.on('connection', socket => {
    socket.on('message', (raw, binary) => {
        try {
            const [joinRef, ref, topic, event, payload] = readFrame(raw, binary);
            const reply = (data = {}) => send(socket, topic, 'phx_reply', { status: 'ok', response: data }, { joinRef, ref });
            if (event === 'heartbeat' || event === 'access_token') {
                reply();
                return;
            }
            if (event === 'phx_join') {
                channelEvents.push(`${event} ${topic}`);
                if (!rooms.has(topic)) rooms.set(topic, new Map());
                const room = rooms.get(topic);
                room.set(socket, { key: payload.config.presence.key, meta: null });
                const state = Object.fromEntries([...room.values()]
                    .filter(member => member.meta)
                    .map(member => [member.key, { metas: [member.meta] }]));
                reply({ postgres_changes: [] });
                send(socket, topic, 'presence_state', state, { joinRef });
                return;
            }
            const room = rooms.get(topic);
            const member = room?.get(socket);
            assert.ok(member, `unjoined channel ${topic} sent ${event}`);
            if (event === 'phx_leave') {
                channelEvents.push(`${event} ${topic}`);
                leave(socket, topic);
            } else if (event === 'presence') {
                assert.equal(payload.event, 'track');
                const previous = member.meta;
                member.meta = { ...payload.payload, phx_ref: String(++presenceRef) };
                const joins = { [member.key]: { metas: [member.meta] } };
                const leaves = previous ? { [member.key]: { metas: [previous] } } : {};
                for (const peer of room.keys()) send(peer, topic, 'presence_diff', { joins, leaves });
            } else if (event === 'broadcast') {
                if (payload.event === 'rematch') channelEvents.push(`rematch:${payload.payload.action} ${topic}`);
                if (payload.event === 'race' && payload.payload.raceType === 'issue') {
                    issued.push({ topic, ...payload.payload });
                }
                for (const peer of room.keys()) {
                    if (peer !== socket) send(peer, topic, 'broadcast', payload);
                }
            } else {
                throw new Error(`Unexpected Phoenix event ${event}`);
            }
            reply();
        } catch (error) {
            relayErrors.push(error.message);
        }
    });
    socket.on('close', () => {
        for (const topic of rooms.keys()) leave(socket, topic);
    });
});

let vite;
let browser;
const browserErrors = [];
const text = (page, selector) => page.$eval(selector, element => element.textContent.trim());
const visible = (page, selector) => page.waitForSelector(selector, { visible: true, timeout: 10000 });

async function click(page, selector) {
    await visible(page, selector);
    await page.click(selector);
}

async function player(name, id, origin, serviceOrigin, countdownDelay = 0) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.on('pageerror', error => browserErrors.push(`${name}: ${error.message}`));
    await page.setViewport({ width: 1440, height: 950 });
    await page.setRequestInterception(true);
    page.on('request', request => {
        const local = [origin, serviceOrigin].some(prefix => request.url().startsWith(`${prefix}/`));
        return local ? request.continue() : request.abort();
    });
    await page.evaluateOnNewDocument((name, id, countdownDelay) => {
        localStorage.setItem('sb-127-auth-token', JSON.stringify({
            access_token: 'loopback-test-token',
            refresh_token: 'loopback-test-token',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id, email: `${name}@example.test`, user_metadata: { mage_title: name } }
        }));
        if (!countdownDelay) return;
        // Only slow the guest's Arena countdown. The host can send its first
        // prompt while the guest is still starting, just as on a slower tab.
        const originalInterval = window.setInterval.bind(window);
        window.setInterval = (callback, delay, ...args) => {
            const lastChild = document.getElementById('game-container')?.lastElementChild;
            const countdown = lastChild?.firstElementChild?.textContent === '3'
                && lastChild.style.zIndex === '2000';
            return originalInterval(callback, delay === 1000 && countdown ? delay + countdownDelay : delay, ...args);
        };
    }, name, id, countdownDelay);
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await visible(page, '#start-menu.active #duel-mage .duel-silhouette-img');
    assert.equal(await page.evaluate(() => game.stats.isAuthenticated), true);
    return page;
}

async function openingWord(host, guest, topic) {
    await visible(host, '#duel-scorebar:not(.hidden)');
    assert.equal(await guest.$eval('#duel-scorebar', bar => bar.classList.contains('hidden')), true,
        'the fixture should let the host finish the countdown first');
    await visible(guest, '#duel-scorebar:not(.hidden)');
    await guest.waitForFunction(() => game.words.some(word => !word.dying && !word.isDead), { timeout: 3500 });
    const first = issued.find(frame => frame.topic === topic && frame.idx === 1);
    assert.ok(first, 'the host did not issue the first prompt');
    for (const [page, names] of [
        [host, ['Host Mage (YOU)', 'Guest Mage']],
        [guest, ['Host Mage', 'Guest Mage (YOU)']]
    ]) {
        assert.deepEqual(await Promise.all([text(page, '#sb-name-a'), text(page, '#sb-name-b')]), names);
        await page.waitForFunction(prompt => game.words.some(word => word.text === prompt && !word.dying && !word.isDead),
            { timeout: 3000 }, first.text);
    }
    return first.text;
}

async function scores(page) {
    return Promise.all(['#duel-res-my-score', '#duel-res-opp-score'].map(selector => text(page, selector)));
}

async function claimWord(winner, peer, word, winSlot, hpSlot) {
    await winner.keyboard.type(word);
    for (const page of [winner, peer]) {
        await page.waitForFunction((winSlot, hpSlot, expectedHp) =>
            document.getElementById(`sb-hpval-${hpSlot}`).textContent === String(expectedHp)
            && document.getElementById(`sb-wins-${winSlot}`).textContent === '1',
        { timeout: 4000 }, winSlot, hpSlot, 100 - word.length);
    }
}

try {
    await new Promise((resolve, reject) => service.listen(0, '127.0.0.1', resolve).once('error', reject));
    const serviceOrigin = `http://127.0.0.1:${service.address().port}`;
    process.env.VITE_SUPABASE_URL = serviceOrigin;
    process.env.VITE_SUPABASE_ANON_KEY = 'loopback-test-key';
    process.env.VITE_TURNSTILE_SITE_KEY = '';
    vite = await createViteServer({
        root: fileURLToPath(new URL('../frontend/', import.meta.url)),
        envFile: false,
        server: { host: '127.0.0.1', port: 0, hmr: false }
    });
    await vite.listen();
    const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
    const executablePath = process.env.BROWSER_PATH || [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    ].find(existsSync);
    browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    const [host, guest] = await Promise.all([
        player('Host Mage', '00000000-0000-4000-8000-000000000001', origin, serviceOrigin),
        player('Guest Mage', '00000000-0000-4000-8000-000000000002', origin, serviceOrigin, 250)
    ]);
    for (const page of [host, guest]) {
        await click(page, '#duel-mage .duel-silhouette-img');
        await visible(page, '#duel-lobby-menu.active');
    }

    await guest.type('#duel-room-input', 'AAAAAA');
    await click(guest, '#duel-join-btn');
    await guest.waitForFunction(() => {
        const error = document.getElementById('duel-lobby-error').textContent;
        return document.getElementById('duel-lobby-menu').classList.contains('active') && /could not find a room/i.test(error);
    }, { timeout: 5000 });
    assert.equal(rooms.size, 0, 'an unsuccessful join must release its channel');
    console.log('PASS an unknown code keeps the challenger in the Arena lobby');

    await click(host, '#duel-create-btn');
    await visible(host, '#duel-room-code-display');
    const roomCode = await text(host, '#duel-room-code-display');
    assert.match(roomCode, /^[A-Z2-9]{6}$/);
    await guest.click('#duel-room-input', { clickCount: 3 });
    await guest.keyboard.type(roomCode);
    await click(guest, '#duel-join-btn');

    const initialTopic = `realtime:duel:${roomCode}`;
    const word = await openingWord(host, guest, initialTopic);
    await claimWord(guest, host, word, 'b', 'a');
    console.log('PASS both players see the opening prompt with a slower challenger countdown and mirror a typed guest claim');

    await click(host, '#forfeit-btn');
    await Promise.all([host, guest].map(page => visible(page, '#duel-result-menu:not(.hidden)')));
    assert.match(await text(host, '#duel-result-title'), /DEFEATED/);
    assert.equal(await text(guest, '#duel-result-title'), 'VICTORY!');
    assert.match(await text(guest, '#duel-result-subtitle'), /yielded/);
    assert.deepEqual(await scores(host), ['0', '1']);
    assert.deepEqual(await scores(guest), ['1', '0']);
    console.log('PASS yielding produces mirrored results and preserves the claimed-word score');

    await click(host, '#duel-rematch-btn');
    await Promise.all([visible(host, '#duel-rematch-pending'), visible(guest, '#duel-rematch-inbound')]);
    assert.deepEqual([...rooms.keys()], [initialTopic]);
    await click(guest, '#duel-rematch-accept-btn');
    await visible(host, '#duel-scorebar:not(.hidden)');
    const [newTopic] = rooms.keys();
    assert.equal(rooms.size, 1, 'both players must leave the old room for one new room');
    assert.notEqual(newTopic, initialTopic);
    const rematchWord = await openingWord(host, guest, newTopic);
    for (const page of [host, guest]) {
        assert.equal(await page.$eval('#duel-result-menu', menu => menu.classList.contains('hidden')), true,
            'the previous result must not cover the rematch');
        assert.deepEqual(await Promise.all([text(page, '#sb-wins-a'), text(page, '#sb-wins-b'), text(page, '#sb-hpval-a')]), ['0', '0', '100']);
    }
    await claimWord(host, guest, rematchWord, 'a', 'b');
    console.log('PASS mutual consent starts a fresh rematch with the same roles and mirrors a typed host claim');

    await guest.browserContext().close();
    await visible(host, '#duel-result-menu:not(.hidden)');
    assert.equal(await text(host, '#duel-result-title'), 'VICTORY!');
    assert.match(await text(host, '#duel-result-subtitle'), /vanished mid-cast/i);
    assert.deepEqual(await scores(host), ['1', '0']);
    await click(host, '#duel-result-close-btn');
    await visible(host, '#start-menu.active #duel-mage');
    assert.equal(rooms.size, 0);
    console.log('PASS a closed challenger reaches the disconnect result and releases the room');
} catch (error) {
    console.error('Loopback channel events', channelEvents);
    if (relayErrors.length) console.error('Loopback relay errors', relayErrors);
    if (browserErrors.length) console.error('Browser errors', browserErrors);
    throw error;
} finally {
    await browser?.close();
    await vite?.close();
    for (const socket of relay.clients) socket.terminate();
    relay.close();
    service.close();
}
assert.deepEqual(relayErrors, []);
assert.deepEqual(browserErrors, []);
