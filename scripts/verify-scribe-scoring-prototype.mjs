/**
 * Run with node scripts/verify-scribe-scoring-prototype.mjs.
 *
 * The proposal uses a 30-second clock starting at run issuance. It accepts
 * canonical key events observed from 0ms through 29999ms and always computes
 * WPM over 30 seconds. Live Scribe starts its clock on the first non-Backspace
 * key, stops when its final interval callback runs, and uses elapsed wall time
 * for WPM. An idle start and a delayed callback exercise those differences.
 *
 * Fixtures use synthetic observed times and finite prompts. Prompt issuance,
 * input transport, eligibility, consistency, and submission are outside this
 * prototype. No app entry point imports this script.
 *
 * Live mobile input lowercases its keys while desktop Scribe compares them
 * case-sensitively. A shared case policy or a lowercase-only prompt set is
 * still needed if the same ranked prompt must be typeable on both.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock } from 'node:test';
import { Scribe } from '../frontend/Scribe.js';

const DURATION_MS = 30_000;

function scoreFixedTrial(paragraph, inputs) {
    const words = Scribe.tokenizeParagraph(paragraph);
    let wordIndex = 0;
    let letterIndex = 0;
    let extras = 0;
    let correct = 0;
    let raw = 0;
    let attempts = 0;
    let streak = 0;
    let maxStreak = 0;

    for (const { at, key } of inputs) {
        if (at < 0 || at >= DURATION_MS) continue;
        const word = words[wordIndex];
        if (!word) break;

        if (key === 'Backspace') {
            // A correction changes the caret. Historical attempts stay counted.
            if (extras > 0) extras--;
            else if (letterIndex > 0) letterIndex--;
            continue;
        }
        if (key === ' ') {
            const remaining = word.length - letterIndex;
            attempts += remaining;
            if (remaining > 0) streak = 0;
            wordIndex++;
            letterIndex = 0;
            extras = 0;
            continue;
        }

        raw++;
        attempts++;
        // Extra characters count toward accuracy and raw WPM. Live Scribe
        // preserves the current streak when the attempt is beyond word length.
        if (letterIndex === word.length) {
            extras++;
            continue;
        }
        if (key === word[letterIndex]) {
            correct++;
            streak++;
            maxStreak = Math.max(maxStreak, streak);
        } else {
            streak = 0;
        }
        letterIndex++;
    }

    const minutes = DURATION_MS / 60_000;
    const wpm = Math.round((correct / 5) / minutes);
    const rawWpm = Math.round((raw / 5) / minutes);
    const accuracy = attempts ? Math.round((correct / attempts) * 100) : 100;
    const score = Math.floor(wpm * (accuracy / 100));
    return { correct, raw, attempts, wordsLocked: wordIndex, wpm, rawWpm, accuracy, score, maxStreak };
}

function runLiveTrial(paragraph, inputs, { finishAt = DURATION_MS, delayFinalTick = false } = {}) {
    const epoch = 100_000;
    const originalDocument = globalThis.document;
    const element = () => ({
        classList: { add() {}, remove() {} },
        dataset: {},
        style: { setProperty() {} },
        appendChild() {},
        remove() {},
        scrollIntoView() {},
    });
    globalThis.document = { getElementById: element, createElement: element };
    mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: epoch - 100 });

    try {
        const scribe = new Scribe({ getRandomParagraph: () => paragraph });
        let result = null;
        scribe.onTrialComplete = (wpm, rawWpm, accuracy, _consistency, _samples, maxStreak, score) => {
            assert.equal(result, null, 'Live trial finalized more than once');
            result = {
                correct: scribe.correctKeystrokes, raw: scribe.rawKeystrokes, attempts: scribe.keystrokes,
                wordsLocked: scribe.currentWordIdx, wpm, rawWpm, accuracy, score, maxStreak,
            };
            assert.equal(Date.now() - epoch, finishAt);
        };
        scribe.start('timed', DURATION_MS / 1000, [], true);
        mock.timers.tick(100);

        const advanceTo = (at) => {
            if (delayFinalTick && at >= DURATION_MS) mock.timers.setTime(epoch + at);
            else mock.timers.tick(epoch + at - Date.now());
        };
        for (const { at, key } of inputs) {
            advanceTo(at);
            scribe.handleKeyDown({ key });
        }
        advanceTo(finishAt);
        if (delayFinalTick) mock.timers.tick(0);
        return result;
    } finally {
        mock.timers.reset();
        globalThis.document = originalDocument;
    }
}

function mobileKeys(events) {
    // Use the shipped listener as verify-mobile-input.mjs does. Its app-scoped
    // closure is unavailable as an import, so bind its three dependencies here.
    const source = readFileSync(new URL('../frontend/main.js', import.meta.url), 'utf8');
    const body = source.match(/mobileInput\.addEventListener\('input', \(e\) => \{([\s\S]*?)^  \}\);/m)?.[1];
    assert.ok(body, 'Cannot find the live mobile input listener');
    const dispatch = new Function('e', 'mobileInput', 'game', 'scribe', body);
    const keys = [];
    const scribe = { isRunning: true, handleKeyDown: ({ key }) => keys.push(key) };
    for (const { inputType = 'insertText', data = null, value = ' ', isComposing = false } of events) {
        const input = { value };
        dispatch({ inputType, data, isComposing }, input, { isRunning: false, isPaused: false }, scribe);
        assert.equal(input.value, ' ');
    }
    return keys;
}

const cases = [
    {
        name: 'correcting a typo preserves its attempt and Backspace cannot reopen a locked word',
        paragraph: 'arc rune',
        keys: ['a', 'x', 'Backspace', 'r', 'c', ' ', 'Backspace', 'r', 'u', 'n', 'e'],
        expected: { correct: 7, raw: 8, attempts: 8, wordsLocked: 1, wpm: 3, rawWpm: 3, accuracy: 88, score: 2, maxStreak: 6 },
    },
    {
        name: 'removing an overtype keeps the penalty and the correct-letter streak',
        paragraph: 'arc rune',
        keys: ['a', 'r', 'c', 'x', 'Backspace', ' ', 'r', 'u'],
        expected: { correct: 5, raw: 6, attempts: 6, wordsLocked: 1, wpm: 2, rawWpm: 2, accuracy: 83, score: 1, maxStreak: 5 },
    },
    {
        name: 'space locks incomplete words and charges skipped letters to accuracy only',
        paragraph: 'arc rune arc',
        keys: ['a', ' ', 'r', ' ', 'a'],
        expected: { correct: 3, raw: 3, attempts: 8, wordsLocked: 2, wpm: 1, rawWpm: 1, accuracy: 38, score: 0, maxStreak: 1 },
    },
    {
        name: 'round WPM and accuracy before flooring the score',
        paragraph: 'abcdefg',
        keys: [...'abcdefg', ...'x'.repeat(14)],
        expected: { correct: 7, raw: 21, attempts: 21, wordsLocked: 0, wpm: 3, rawWpm: 8, accuracy: 33, score: 0, maxStreak: 7 },
    },
    {
        name: 'normalized mobile input and prompt whitespace produce the same score',
        paragraph: '\t arc\n   rune  ',
        keys: mobileKeys([
            { inputType: 'insertFromPaste', data: 'arc' },
            { data: 'A' },
            { value: ' R' },
            { inputType: 'insertCompositionText', data: 'X', isComposing: true },
            { inputType: 'insertCompositionText', data: 'RC' },
            {},
            { data: ' ' },
            { data: 'R' },
            { data: 'U' },
        ]),
        expectedKeys: ['a', 'r', 'c', ' ', 'r', 'u'],
        expected: { correct: 5, raw: 5, attempts: 5, wordsLocked: 1, wpm: 2, rawWpm: 2, accuracy: 100, score: 2, maxStreak: 5 },
    },
    {
        name: 'desktop preserves capitalization on a mixed-case prompt',
        paragraph: 'Arc',
        keys: ['A', 'r', 'c'],
        expected: { correct: 3, raw: 3, attempts: 3, wordsLocked: 0, wpm: 1, rawWpm: 1, accuracy: 100, score: 1, maxStreak: 3 },
    },
    {
        name: 'the mobile bridge lowercases that same uppercase keystroke',
        paragraph: 'Arc',
        keys: mobileKeys([{ data: 'A' }, { data: 'r' }, { data: 'c' }]),
        expectedKeys: ['a', 'r', 'c'],
        expected: { correct: 2, raw: 3, attempts: 3, wordsLocked: 0, wpm: 1, rawWpm: 1, accuracy: 67, score: 0, maxStreak: 2 },
    },
    {
        name: 'the exact deadline excludes inputs even when the live final tick is delayed',
        paragraph: 'arc rune',
        keys: ['a', 'r', 'c', ' ', 'r'],
        times: [0, 29_999, 30_000, 30_001, 30_200],
        clock: { finishAt: 30_500, delayFinalTick: true },
        expected: { correct: 2, raw: 2, attempts: 2, wordsLocked: 0, wpm: 1, rawWpm: 1, accuracy: 100, score: 1, maxStreak: 2 },
        liveExpected: { correct: 4, raw: 4, attempts: 4, wordsLocked: 1, wpm: 2, rawWpm: 2, accuracy: 100, score: 2, maxStreak: 4 },
    },
    {
        name: 'waiting to type consumes the proposed run clock',
        paragraph: 'arc rune',
        keys: ['a', 'r', 'c', ' '],
        times: [5000, 29_000, 30_000, 34_000],
        clock: { finishAt: 35_000 },
        expected: { correct: 2, raw: 2, attempts: 2, wordsLocked: 0, wpm: 1, rawWpm: 1, accuracy: 100, score: 1, maxStreak: 2 },
        liveExpected: { correct: 3, raw: 3, attempts: 3, wordsLocked: 1, wpm: 1, rawWpm: 1, accuracy: 100, score: 1, maxStreak: 3 },
    },
    {
        name: 'an untouched run reaches the proposed deadline with zero score',
        paragraph: 'arc rune',
        keys: [],
        expected: { correct: 0, raw: 0, attempts: 0, wordsLocked: 0, wpm: 0, rawWpm: 0, accuracy: 100, score: 0, maxStreak: 0 },
        liveExpected: null,
    },
];

for (const fixture of cases) {
    if (fixture.expectedKeys) assert.deepEqual(fixture.keys, fixture.expectedKeys, 'Mobile normalized keys');
    const inputs = fixture.keys.map((key, index) => ({ key, at: fixture.times?.[index] ?? index * 100 }));
    const fixed = scoreFixedTrial(fixture.paragraph, inputs);
    assert.deepEqual(fixed, fixture.expected, `Prototype: ${fixture.name}`);
    const live = runLiveTrial(fixture.paragraph, inputs, fixture.clock);
    const liveExpected = 'liveExpected' in fixture ? fixture.liveExpected : fixture.expected;
    assert.deepEqual(live, liveExpected, `Live Scribe: ${fixture.name}`);
    console.log(`PASS ${fixture.name} (prototype score ${fixed.score}, live ${live?.score ?? 'still running'})`);
}
