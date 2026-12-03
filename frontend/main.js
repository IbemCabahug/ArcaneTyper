import './style.css';
import './critical.css';
import { Game } from './Game.js';
import { Scribe } from './Scribe.js';
import { WordDictionary } from './WordDictionary.js';
import { recordPersonalBest } from './PersonalBests.js';
import { MagicalToast } from './ui/MagicalToast.js';
import { ProfileUI } from './ui/ProfileUI.js';
import { AuthUI } from './ui/AuthUI.js';
import { MenuUI } from './ui/MenuUI.js';
import { Leaderboard } from '../backend/Leaderboard.js';
import { Duel } from '../backend/Duel.js';
import { supabase } from '../backend/supabaseClient.js';
import { dbHealth } from '../backend/dbHealth.js';
import { syncQueue } from '../backend/syncQueue.js';
import { DuelRace } from './game/DuelRace.js';
import { isGameplayControl } from './game/InputHandler.js';
import { mageClassInfo, classesForCharacter, DISCIPLINE_SWITCH_COST, scrollCostFor, activeForClass } from '../backend/MageClasses.js';
import { characterInfo } from '../backend/Characters.js';
import { CharacterRenderer } from './game/CharacterRenderer.js';
import { initSettingsUI } from './ui/SettingsUI.js';


document.addEventListener('DOMContentLoaded', async () => {
  // Global error routing: ANY uncaught error or rejected promise anywhere in
  // the app is surfaced in the on-screen banner instead of dying silently in
  // some handler (e.g. keydown) where it could break gameplay invisibly.
  const routeToBanner = (msg) => {
    console.error('[ArcaneTyper] global:', msg);
    const gameRef = window.game;
    if (gameRef && gameRef._reportError) {
      gameRef._reportError(msg instanceof Error ? msg : new Error(String(msg)), 'global');
    }
  };
  window.addEventListener('error', (e) => routeToBanner(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => routeToBanner(e.reason));

  // Canvas Font Readiness
  // Ensures Google Fonts Cinzel is ready without failing or stalling page initialization
  try {
    if (document.fonts) {
      await Promise.race([
        document.fonts.load('bold 32px Cinzel'),
        document.fonts.ready,
        new Promise(resolve => setTimeout(resolve, 600))
      ]);
    }
  } catch (e) {
    console.warn("[ArcaneTyper] Font preload fallback active:", e);
  }

  const game = new Game('game-canvas');
  window.game = game; // global error router + Stats.js combo-sound hook rely on this
  const leaderboard = new Leaderboard();
  const leaderboardMenu = document.getElementById('leaderboard-menu');
  const leaderboardDifficultyFilter = document.getElementById('leaderboard-difficulty-filter');
  const scribe = new Scribe(new WordDictionary(), game.stats);

  MagicalToast.init();
  const profileUI = new ProfileUI(game);
  const authUI = new AuthUI(game, document.getElementById('start-menu'), document.getElementById('profile-menu'));
  const menuUI = new MenuUI(game, document.getElementById('start-menu'));

  menuUI.init();
  initSettingsUI();

  // ── Cloud sync wiring ──────────────────────────────────────────────────────
  // Before 2026-09-23 every Supabase failure ended as a console.warn, so a
  // paused project looked exactly like "my progress vanished". Now:
  //   dbHealth  → probes the project and shows an on-screen status chip
  //   syncQueue → replays writes that failed while it was unreachable
  syncQueue.onChange = (items) => {
    dbHealth.setPendingCount(items.length);
    if (leaderboardMenu.classList.contains('active')) {
      renderLeaderboardBrowserScores(leaderboardDifficultyFilter.value, activeLeaderboardCategory());
    }
  };
  dbHealth.setPendingCount(syncQueue.count());
  dbHealth.onChange((status) => {
    if (status === 'online') syncQueue.flush();
  });
  dbHealth.startWatch();
  syncQueue.start();

  // AT-M8: confirm the previous pageload's unload-banked run survived. The
  // one-shot flag is consumed here (removed BEFORE parsing, so a corrupt value
  // can never toast twice) and is also purged by logout via PROGRESSION_KEYS.
  try {
    const bankedFlag = localStorage.getItem('typerMaster_lastRunBanked');
    if (bankedFlag) {
      localStorage.removeItem('typerMaster_lastRunBanked');
      const banked = JSON.parse(bankedFlag);
      MagicalToast.show(
        `⌛ Run banked — your ${banked.score}-point run survived the refresh and is syncing.`,
        5000
      );
    }
  } catch (e) { /* ignore — the flag is an extra, never a source of truth */ }

  // UI Elements
  const hud = document.getElementById('hud');
  const startMenu = document.getElementById('start-menu');
  const gameOverMenu = document.getElementById('game-over-menu');
  const practiceUi = document.getElementById('practice-ui');
  const workshopMenu = document.getElementById('workshop-menu');
  const achievementsMenu = document.getElementById('achievements-menu');
  const pauseMenu = document.getElementById('pause-menu');
  const resumeBtn = document.getElementById('resume-btn');
  const pauseReturnBtn = document.getElementById('pause-return-btn');
  const pauseVolumeSlider = document.getElementById('pause-volume-slider');
  const pauseVolumeVal = document.getElementById('pause-volume-val');
  const pauseMuteBtn = document.getElementById('pause-mute-btn');
  const hudSoundBtn = document.getElementById('hud-sound-btn');

  const menuMageTitle = document.getElementById('menu-mage-title');
  const openAchievementsBtn = document.getElementById('open-achievements-icon-btn');
  const closeAchievementsBtn = document.getElementById('close-achievements-btn');
  const achievementsList = document.getElementById('achievements-list');
  // Profile (rebuilt 2026-09-26): the compact trophy pips. Declared here with the
  // other overlay refs because the tab controller and populateTrophyStrip()
  // below close over it.
  const trophyStrip = document.getElementById('profile-trophy-strip');

  // Duel UI
  const duelLobbyMenu = document.getElementById('duel-lobby-menu');
  const duelLobbyIdlePanel = document.getElementById('duel-lobby-idle');
  const duelLobbyWaitingPanel = document.getElementById('duel-lobby-waiting');
  const duelResultMenu = document.getElementById('duel-result-menu');
  const duelRoomInput = document.getElementById('duel-room-input');
  const duelRoomCodeDisplay = document.getElementById('duel-room-code-display');
  const duelLobbyError = document.getElementById('duel-lobby-error');
  const duelLobbyClassName = document.getElementById('duel-lobby-class-name');
  const duelLobbyActiveName = document.getElementById('duel-lobby-active-name');
  const duelLobbyActiveCost = document.getElementById('duel-lobby-active-cost');
  const duelLobbyActiveEffect = document.getElementById('duel-lobby-active-effect');
  const duelLobbyClassInfo = document.getElementById('duel-lobby-class-info');

  // AT-F19 rematch consent UI
  const rematchConsent = document.getElementById('duel-rematch-consent');
  const rematchPending = document.getElementById('duel-rematch-pending');
  const rematchInbound = document.getElementById('duel-rematch-inbound');
  const rematchAsker = document.getElementById('duel-rematch-asker');
  const rematchPendingText = document.getElementById('duel-rematch-pending-text');
  const rematchBtn = document.getElementById('duel-rematch-btn');
  const rematchCancelBtn = document.getElementById('duel-rematch-cancel-btn');
  const rematchAcceptBtn = document.getElementById('duel-rematch-accept-btn');
  const rematchDeclineBtn = document.getElementById('duel-rematch-decline-btn');
  const duelResultCloseBtn = document.getElementById('duel-result-close-btn');
  const duelResultTitle = document.getElementById('duel-result-title');
  const duelResultSubtitle = document.getElementById('duel-result-subtitle');
  const duelResMyScore = document.getElementById('duel-res-my-score');
  const duelResOppScore = document.getElementById('duel-res-opp-score');

  // Game Over Stats
  const goScore = document.getElementById('go-score');
  const goWords = document.getElementById('go-words');
  const goWpm = document.getElementById('go-wpm');
  const goAcc = document.getElementById('go-acc');
  const goStreak = document.getElementById('go-streak');

  // Highscore Forms
  const newHighscoreForm = document.getElementById('new-highscore-form');
  const playerNameInput = document.getElementById('player-name-input');
  const submitScoreBtn = document.getElementById('submit-score-btn');

  const scribeNameInput = document.getElementById('scribe-name-input');
  const scribeSubmitBtn = document.getElementById('scribe-submit-btn');

  // Buttons
  const startBtn = document.getElementById('start-btn');
  const practiceBtn = document.getElementById('practice-btn');
  const practiceReturnBtn = document.getElementById('practice-return-btn');
  const practiceRetryBtn = document.getElementById('practice-retry-btn');
  const scribeDrillBtn = document.getElementById('scribe-drill-btn');
  const scribeGuide = document.getElementById('scribe-guide');
  const scribeBest = document.getElementById('scribe-best');
  const survivalBest = document.getElementById('survival-best');
  const restartBtn = document.getElementById('restart-btn');
  const returnDashboardBtn = document.getElementById('return-dashboard-btn');
  const forfeitBtn = document.getElementById('forfeit-btn');
  const openLeaderboardBtn = document.getElementById('open-leaderboard-btn');
  const closeLeaderboardBtn = document.getElementById('close-leaderboard-btn');
  const leaderboardTitle = document.getElementById('leaderboard-title');
  let leaderboardOpener = null;
  let leaderboardRequest = 0;
  const workshopBtn = document.getElementById('workshop-btn');
  const closeWorkshopBtn = document.getElementById('close-workshop-btn');
  const tabBtns = leaderboardMenu.querySelectorAll('.tab-btn');

  // Workshop Elements
  const workshopXp = document.getElementById('workshop-xp');
  const workshopLevel = document.getElementById('workshop-level');
  const skillNodes = document.querySelectorAll('.skill-node');
  const wandBtns = document.querySelectorAll('.wand-style-btn');

  // Scribe mode controls
  const scribeModeSelect = document.getElementById('scribe-mode-select');
  const scribeDurationSelect = document.getElementById('scribe-duration-select');
  const scribeTimerContainer = document.getElementById('scribe-timer-container');

  // Difficulty & Mode Select
  const difficultySelect = document.getElementById('difficulty-select');
  const modeSelect = document.getElementById('mode-select');
  const dictionarySelect = document.getElementById('dictionary-select');
  let survivalRun = null;
  let scribeRun = null;
  const firstSpell = ['spark', 'rune', 'mage', 'light', 'spell'];

  // WPM Graph
  const wpmGraphCanvas = document.getElementById('wpm-graph-canvas');

  // Mobile Support
  const mobileInput = document.getElementById('mobile-input');
  const mobileNovaBtn = document.getElementById('mobile-nova-btn');
  const gameplayActions = document.getElementById('gameplay-actions');
  const gameplayPauseBtn = document.getElementById('gameplay-pause-btn');
  const practiceActions = document.getElementById('practice-actions');
  const practiceText = document.getElementById('practice-text-container');
  const touchPointer = window.matchMedia('(any-pointer: coarse)');

  // AT-M9: two `pendingStats` / `pendingScribeStats` locals used to sit here,
  // declared and never read once. They are gone along with the dead `isGuest`
  // flag further down — dead state in this file is not harmless: it is what a
  // later reader trusts (that is how the gate below rotted).

  // Duel State
  let duel = null;
  let duelActive = false;
  let race = null; // AT-F9 shared-arena race controller
  // AT-F9: the 3..2..1 FIGHT countdown's bookkeeping, owned here (not inside
  // startDuel) so endDuel can kill a countdown that is still running when a
  // match ends before FIGHT — otherwise the interval reaches its last tick and
  // dereferences the already-cleared `duel` (owner-reported TypeError).
  let duelCountdown = null; // { interval, overlay }
  // AT-F9: the survival death-screen hook that startDuel swaps out for the duel
  // forfeit path. endDuel hands it back, or every later survival death stalls.
  let survivalGameOver = null;
  // AT-F19 rematch: the channel kept ALIVE after the match ends, so a consent
  // handshake has a transport. Deliberately NOT stored in `duel` — a dozen
  // guards read `duel === null` to mean "no match in progress", and reusing it
  // here would silently un-tear-down every one of them. `duel` is still nulled
  // exactly as before; this holds only the retained handle.
  let rematchLink = null;
  // 'idle' | 'pending' (we asked) | 'inbound' (they asked) | 'starting'
  let rematchState = 'idle';
  // The last name the opponent announced on a rematch frame, for the prompt.
  let rematchOpponentName = '';

  // AT-F19: how long a rematch offer stays open before it lapses. Without a
  // deadline a player who walked away leaves the other staring at a spinner
  // forever. Same spirit as PRESENCE_SETTLE_MS — bounded, not indefinite.
  const REMATCH_OFFER_TTL_MS = 20000;
  let rematchTimer = null;

  // ── AT-F9 presence hardening ──────────────────────────────────────────────
  // Supabase presence emits `leave` (+`join`) for the SAME key whenever a client
  // re-tracks it: Duel.markInMatch() re-sends our presence at FIGHT start, and
  // sockets re-track after a reconnect. Acting on the raw `leave` ended the duel
  // mid-countdown on the other browser and then crashed that browser's running
  // countdown. Presence *state*, not the event, decides who is really gone.
  const PRESENCE_SETTLE_MS = 1200;

  /**
   * Resolves true only when the opponent's presence key is genuinely absent,
   * giving a re-track one settle beat to re-appear. Never touches a newer
   * duel/match that took over while we waited.
   */
  function opponentConfirmedGone() {
    return new Promise((resolve) => {
      const watched = duel;
      if (!watched || !watched.channel) { resolve(true); return; }
      setTimeout(() => {
        if (duel !== watched || !duelActive || race) { resolve(false); return; }
        let others = 0;
        try {
          others = Object.keys(watched.channel.presenceState())
            .filter(k => k !== watched.presenceKey).length;
        } catch (err) { others = 0; }
        resolve(others === 0);
      }, PRESENCE_SETTLE_MS);
    });
  }

  /**
   * AT-F19: has the opponent genuinely gone from a RETAINED post-match channel?
   *
   * This mirrors `opponentConfirmedGone` above for the same reason that helper
   * exists. Supabase emits `leave` (+`join`) for the SAME presence key whenever a
   * client re-tracks — and a re-track is routine here: `Duel.refreshPresence()`
   * fires on every `visibilitychange`, so a player merely alt-tabbing back to
   * the result screen re-tracks and emits a transient `leave`.
   *
   * Acting on that raw event (as the first version of this handler did) tore
   * down the retained channel on a tab switch, so pressing REMATCH afterwards
   * reported "your opponent is no longer connected" about an opponent who was
   * sitting right there. Presence STATE, after a settle beat, is the only safe
   * signal — the same lesson as AT-F9.
   *
   * @param {object} watched - the retained handle to inspect
   * @returns {Promise<boolean>} true only when the opponent is truly absent
   */
  function rematchOpponentConfirmedGone(watched) {
    return new Promise((resolve) => {
      if (!watched || !watched.channel) { resolve(true); return; }
      setTimeout(() => {
        // Never act on a handle that has since been replaced or promoted into a
        // live match — that decision now belongs to the rematch flow.
        if (rematchLink !== watched || rematchState === 'starting') {
          resolve(false);
          return;
        }
        let others = 0;
        try {
          others = Object.keys(watched.channel.presenceState())
            .filter(k => k !== watched.presenceKey).length;
        } catch (err) { others = 0; }
        resolve(others === 0);
      }, PRESENCE_SETTLE_MS);
    });
  }

  /**
   * Pre-FIGHT `leave` handling, shared by both lobby paths (AT-F9). DuelRace owns
   * the in-match 5 s grace, so this bows out once a race exists.
   */
  function onLobbyOpponentLeft() {
    if (!duelActive || race) return;
    opponentConfirmedGone().then((gone) => { if (gone) endDuel(true, 'disconnect'); });
  }

  // Global State
  // AT-M9: this used to be `let isGuest = false;` — read by four guards (the
  // Workshop, the Arena lobby, the Forge and the profile label) and assigned by
  // NOTHING, so all four were dead code: a guest could open the Workshop and the
  // Arena lobby, and forge AT-F16's 12,000 XP character out of local XP.
  // The truth is `Stats.isAuthenticated`, which AuthUI maintains on password
  // login, registration and session restore (and clears on guest entry), so this
  // is DERIVED at use time — the cached copy is what went stale.
  const isGuest = () => !game.stats.isAuthenticated;
  // Gate for the entitlement menus: on a configured deployment a guest is
  // prompted instead of let in; with no backend there is nothing to sign in as,
  // so the local sandbox stays open (Stats.requiresMageCard owns that rule).
  const needsMageCard = () => game.stats.requiresMageCard(!!supabase);

  // AT-F4: the cloud Hall of Fame now requires a signed-in player, so a guest
  // must not attempt the insert — the RLS policy is `TO authenticated` and the
  // request would come back 403. A guest keeps their run and their LOCAL score
  // board; they simply do not reach the shared one. This mirrors the AT-M9
  // guest gates (Workshop / Arena / Forge) rather than inventing a new rule.
  //
  // `once` because this is reached at the end of EVERY run: a toast on each
  // game over would be nagging, and saying it once per page load is enough for
  // a player to understand why their name is missing from the boards.
  const GUEST_HINT_KEY = 'typerMaster_guestLeaderboardHinted';
  const noteGuestScoreNotShared = () => {
    try {
      if (localStorage.getItem(GUEST_HINT_KEY)) return;
      localStorage.setItem(GUEST_HINT_KEY, '1');
    } catch (e) { /* private mode: fall through and just say it */ }
    MagicalToast.show('🏆 Sign in to publish your score to the Hall of Fame.', 4500);
  };

  authUI.init(() => {
    profileUI.updateMenuStats();
  });

  // ========== ACHIEVEMENTS SYSTEM ==========
  const initTitle = localStorage.getItem('typerMaster_equippedTitle') || 'Apprentice';
  if (menuMageTitle) menuMageTitle.innerText = initTitle;

  openAchievementsBtn.addEventListener('click', () => {
    startMenu.classList.remove('active');
    startMenu.classList.add('hidden');
    achievementsMenu.classList.remove('hidden');
    populateAchievements();
    setTimeout(() => achievementsMenu.classList.add('active'), 10);
  });

  closeAchievementsBtn.addEventListener('click', () => {
    achievementsMenu.classList.remove('active');
    achievementsMenu.classList.add('hidden');
    startMenu.classList.remove('hidden');
    startMenu.classList.add('active');
  });

  function populateAchievements() {
    if (!achievementsList) return;
    achievementsList.innerHTML = '';
    const allDefs = game.achievements.definitions;
    const unlocked = game.achievements.unlocked;
    const equippedTitle = localStorage.getItem('typerMaster_equippedTitle') || null;

    if (equippedTitle && menuMageTitle) {
      menuMageTitle.innerText = equippedTitle;
    }

    for (const id in allDefs) {
      const def = allDefs[id];
      const isUnlocked = unlocked.has(id);
      const isEquipped = equippedTitle === def.title;
      // A secret counter achievement is the ONE card that shows a bare number
      // while locked. The goal denominator is the entire clue — the condition,
      // the character it grants, and the word "achievement" are all withheld on
      // purpose, so the count climbing is the only thing that teaches the
      // player something happened.
      const isCounter = !!(def && def.counter);
      const progressText = isCounter
        ? `${game.achievements.getProgress(id)}/${def.counter.goal}`
        : null;

      const card = document.createElement('div');
      card.style.background = isUnlocked ? 'linear-gradient(135deg, rgba(20,10,40,0.8), rgba(40,20,60,0.9))' : 'rgba(10,5,20,0.8)';
      card.style.border = isUnlocked ? '1px solid #f9a825' : '1px solid #333';
      card.style.borderRadius = '8px';
      card.style.padding = '15px';
      card.style.display = 'flex';
      card.style.flexDirection = 'column';
      card.style.gap = '8px';

      card.innerHTML = `
          <h3 style="color: ${isUnlocked ? '#f9a825' : '#666'}; margin: 0; font-family: Cinzel, serif; letter-spacing: 1px;">${isUnlocked ? def.name : '???'}</h3>
          ${isUnlocked
            ? `<p style="color: #ccc; font-size: 0.85rem; margin: 0; line-height: 1.4;">${def.description}</p>`
            : progressText !== null
              ? `<p style="color: #7c6b95; font-size: 1.05rem; margin: 0; font-family: monospace; letter-spacing: 1px;">${progressText}</p>`
              : `<p style="color: #444; font-size: 0.85rem; margin: 0; line-height: 1.4;">Locked Achievement</p>`}
          ${isUnlocked ? `<div style="margin-top: auto; padding-top: 10px; border-top: 1px solid rgba(255,215,0,0.2);"><p style="color: #b892b0; font-size: 0.8rem; margin: 0;">Unlocks Title: <span style="color: #fff; font-weight: bold;">${def.title}</span></p></div>` : ''}
      `;

      if (isUnlocked) {
        const equipBtn = document.createElement('button');
        equipBtn.className = 'primary-btn';
        equipBtn.style.padding = '5px 10px';
        equipBtn.style.fontSize = '0.8rem';
        equipBtn.style.width = '100%';
        equipBtn.style.marginTop = '10px';
        equipBtn.innerText = isEquipped ? 'EQUIPPED' : 'EQUIP TITLE';
        if (isEquipped) {
          equipBtn.style.background = 'rgba(76, 175, 80, 0.2)';
          equipBtn.style.border = '1px solid #4CAF50';
          equipBtn.style.color = '#4CAF50';
        } else {
          equipBtn.style.background = 'linear-gradient(45deg, #1b0a2a, #3a155c)';
          equipBtn.style.border = '1px solid #d500f9';
        }
        equipBtn.onclick = () => {
          localStorage.setItem('typerMaster_equippedTitle', def.title);
          populateAchievements(); // re-render list to update buttons
        };
        card.appendChild(equipBtn);
      }

      achievementsList.appendChild(card);
    }
  }

  // Hook into in-game toasts
  game.achievements.onUnlockCallback = (def) => {
    MagicalToast.show(`🏆 <b>Achievement Unlocked</b><br><span style="color: #f9a825;">${def.name}</span><br><span style="font-size: 0.8rem; color: var(--text-muted);">${def.title}</span>`, 4000);
  };

  // ── Profile tabs (2026-09-26) ────────────────────────────────────────────
  // The profile is now header / tabs / body / footer. Tabs exist so the tall
  // Record panels cannot push RETURN and SEVER BOND below the fold.
  // Badges were their own tab until 2026-09-26; they now sit inside the Forge
  // panel, so the tab bar is FORGE / RECORD.
  const profileTabs = Array.from(document.querySelectorAll('[data-profile-tab]'));
  const profilePanels = Array.from(document.querySelectorAll('[data-profile-panel]'));
  const selectProfileTab = (name) => {
    profileTabs.forEach(t => {
      const on = t.dataset.profileTab === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    profilePanels.forEach(p => p.classList.toggle('is-active', p.dataset.profilePanel === name));
    // Re-render the pips on entry, not only when the profile opens: an
    // achievement can unlock mid-session (a boss kill in the arena), and a
    // strip that still shows a stale 0/10 would be a lie. The strip moved into
    // the FORGE panel, so that is the tab that refreshes it.
    if (name === 'forge') populateTrophyStrip();
    // Each panel has its own content height; a stale scroll offset from the
    // previous tab would otherwise open the next one half-scrolled.
    const body = document.querySelector('#profile-menu .profile-body');
    if (body) body.scrollTop = 0;
  };
  profileTabs.forEach(t => t.addEventListener('click', () => selectProfileTab(t.dataset.profileTab)));

  // AT-F16: the profile has NO Trophy Room button any more. It used to carry an
  // "OPEN TROPHY ROOM" button that closed the profile, restored the start menu
  // and opened the full achievements overlay — a second route to a screen the
  // start menu already offers, reached by tearing down the panel you were in.
  // The badge strip above is the in-profile summary; the full room is one click
  // from the start menu. The main-menu trophy button and the overlay itself are
  // untouched.

  /**
   * Compact trophy pips for the profile's TROPHIES tab, rendered from the SAME
   * `game.achievements.definitions` the full Trophy Room reads — one source,
   * two surfaces. A locked counter pip prints only its n/goal, matching the
   * secret contract; an unlocked one shows its name.
   */
  function populateTrophyStrip() {
    if (!trophyStrip) return;
    trophyStrip.innerHTML = '';
    const unlocked = game.achievements.unlocked;
    for (const id in game.achievements.definitions) {
      const def = game.achievements.definitions[id];
      const got = unlocked.has(id);
      const pip = document.createElement('div');
      pip.className = `trophy-pip${got ? ' is-unlocked' : ''}`;
      if (def.counter) {
        const n = game.achievements.getProgress(id);
        pip.innerHTML = got
          ? `<span class="trophy-pip-name">${def.name}</span>`
          : `<span class="trophy-pip-name">???</span><span class="trophy-pip-sub">${n}/${def.counter.goal}</span>`;
      } else {
        pip.innerHTML = got
          ? `<span class="trophy-pip-name">${def.name}</span>`
          : `<span class="trophy-pip-name">???</span><span class="trophy-pip-sub">LOCKED</span>`;
      }
      trophyStrip.appendChild(pip);
    }
  }

  profileUI.updateMenuStats();

  // ── Scribe mode selector ───────────────────────────────────────────────────

  function applyModeUI() {
    const isTimed = scribeModeSelect.value === 'timed';
    scribeDurationSelect.classList.toggle('hidden', !isTimed);
    scribeTimerContainer.classList.toggle('hidden', !isTimed);
    // Sync the initial timer label to the selected duration
    const timerDisplay = document.getElementById('scribe-timer-display');
    if (timerDisplay) timerDisplay.textContent = scribeDurationSelect.value;
  }
  applyModeUI(); // Set correct initial state

  scribeModeSelect.addEventListener('change', () => {
    applyModeUI();
    // Restart if practice is already active (skipFocus = true to avoid dropdown losing focus)
    if (scribe.isRunning) startPractice(true);
  });

  scribeDurationSelect.addEventListener('change', () => {
    const timerDisplay = document.getElementById('scribe-timer-display');
    if (timerDisplay) timerDisplay.textContent = scribeDurationSelect.value;
    // Restart if practice is already active (skipFocus = true)
    if (scribe.isRunning) startPractice(true);
  });

  // ── Game Flow ─────────────────────────────────────────────────────────────

  function startGame(retry = false) {
    // AT-F20: refuse while an Arena room is live. Without this the survival loop
    // and the duel loop both run, and the match that eventually starts inherits
    // this run's words and score.
    if (blockedByLiveDuelRoom()) return;
    startBtn.blur();
    restartBtn.blur();

    startMenu.classList.remove('active');
    startMenu.classList.add('hidden');
    gameOverMenu.classList.remove('active');
    gameOverMenu.classList.add('hidden');
    leaderboardMenu.classList.remove('active');
    leaderboardMenu.classList.add('hidden');
    practiceUi.classList.remove('active');
    practiceUi.classList.add('hidden');

    hud.classList.remove('hidden');

    if (retry !== true || !survivalRun) {
      survivalRun = { difficulty: difficultySelect.value, mode: modeSelect.value, dictionary: dictionarySelect.value };
    }
    game.start(survivalRun.difficulty, survivalRun.mode, survivalRun.dictionary);

    syncPlayActions();
    focusTyping();
  }

  function updateAudioUI() {
    const vol = game.audio.getMasterVolume();
    const muted = game.audio.isMuted();
    const pctStr = `${Math.round(vol * 100)}%`;

    if (pauseVolumeSlider) pauseVolumeSlider.value = vol;
    if (pauseVolumeVal) pauseVolumeVal.textContent = muted ? 'MUTED' : pctStr;

    const syncBtn = (btn) => {
      if (!btn) return;
      btn.classList.toggle('is-muted', muted);
      const iconOn = btn.querySelector('.sound-icon-on');
      const iconOff = btn.querySelector('.sound-icon-off');
      if (iconOn && iconOff) {
        iconOn.classList.toggle('hidden', muted);
        iconOff.classList.toggle('hidden', !muted);
      }
    };

    syncBtn(pauseMuteBtn);
    syncBtn(hudSoundBtn);
  }

  function togglePause() {
    if (!game.isRunning) return;

    if (game.isPaused) {
      game.resume();
      if (pauseMenu) {
        pauseMenu.classList.remove('active');
        pauseMenu.classList.add('hidden');
      }
      syncPlayActions();
      focusTyping();
    } else {
      if (duelActive) {
        MagicalToast.show("Temporal magic is distorted in the Arena! You cannot freeze time in multiplayer.");
        return;
      }
      if (game.isBossPhase) {
        MagicalToast.show("Temporal magic is distorted during Boss fights! You cannot freeze time.");
        return;
      }
      game.pause();
      syncPlayActions();
      updateAudioUI();
      if (pauseMenu) {
        pauseMenu.classList.remove('hidden');
        pauseMenu.classList.add('active');
      }
      resumeBtn?.focus({ preventScroll: true });
    }
  }

  function startPractice(skipFocus = false, format = null) {
    // AT-F20: Practice drives its own loop but shares `game`'s canvas and stats,
    // so an open Arena room blocks it for the same reason it blocks Survival.
    if (blockedByLiveDuelRoom()) return;
    startMenu.classList.remove('active');
    startMenu.classList.add('hidden');

    practiceUi.classList.remove('hidden');
    practiceUi.classList.add('active');

    practiceRetryBtn.classList.remove('hidden');
    practiceReturnBtn.classList.remove('hidden');

    practiceBtn.blur();
    practiceRetryBtn.blur();

    scribeRun = format || {
      kind: 'regular', mode: scribeModeSelect.value,
      duration: Number(scribeDurationSelect.value), dictionary: dictionarySelect.value
    };
    const { kind, mode, duration, dictionary, words } = scribeRun;

    // Show/hide timer element and the associated duration dropdown
    const isTimed = mode === 'timed';
    scribeTimerContainer.classList.toggle('hidden', !isTimed);
    scribeModeSelect.hidden = kind !== 'regular';
    scribeDurationSelect.classList.toggle('hidden', !isTimed || kind !== 'regular');
    scribeGuide.textContent = {
      quick: 'Quick Play · 30 seconds · local practice. The timer starts when you type.',
      lesson: 'First Spell · Type the highlighted word, then press Space. Use Backspace to correct before moving on.',
      drill: 'Missed-word drill · Type each prompt word, then press Space. No XP or public score.'
    }[kind] || '';
    scribeGuide.hidden = !scribeGuide.textContent;
    scribeDrillBtn.hidden = true;
    scribeBest.hidden = true;

    scribe.dictionary.setDictionary(dictionary);
    scribe.start(mode, duration, words, kind !== 'regular');

    syncPlayActions();
    // Focus the native input to trigger the software keyboard,
    // but skip it if we're just refreshing settings via dropdown
    if (!skipFocus && typeof skipFocus !== 'object') {
      focusTyping();
    }
  }

  function startQuickPlay() {
    startPractice(false, { kind: 'quick', mode: 'timed', duration: 30, dictionary: 'classic' });
  }

  function showPersonalBest(element, format, value, unit) {
    element.textContent = '';
    try {
      const owner = game.stats.isAuthenticated ? game.stats.authUserId : 'guest';
      if (owner) element.textContent = recordPersonalBest(window.localStorage, owner, format, value, unit);
    } catch { /* Storage may be blocked by the browser. */ }
    element.hidden = !element.textContent;
  }

  function quitPractice() {
    scribe.stop();
    game.stop();
    syncPlayActions();
    game.reset(); // Clear underlying canvas elements

    // Clear the physical canvas frame to remove static drawings
    const ctx = game.canvas.getContext('2d');
    ctx.clearRect(0, 0, game.canvas.width, game.canvas.height);

    practiceUi.classList.remove('active');
    practiceUi.classList.add('hidden');
    document.getElementById('practice-results').classList.add('hidden');
    startMenu.classList.remove('hidden');
    startMenu.classList.add('active');
    practiceBtn.focus({ preventScroll: true });
  }

  // ── Game Over ─────────────────────────────────────────────────────────────

  game.onGameOver = async (finalStats) => {
    const { score, wordsTyped, maxCombo = 0, mageName, authUserId } = finalStats;
    const wpm = finalStats.getSessionWPM();
    const accuracy = finalStats.getAccuracy();
    const { difficulty, gameMode } = game;
    hud.classList.add('hidden');
    syncPlayActions();

    goScore.innerText = score;
    goWords.innerText = wordsTyped;
    goWpm.innerText = wpm;
    goAcc.innerText = accuracy + '%';
    if (goStreak) goStreak.innerText = maxCombo;
    showPersonalBest(survivalBest, ['survival', gameMode, difficulty, game.dictionary.activeDictionary], score);

    gameOverMenu.classList.remove('hidden');
    gameOverMenu.classList.add('active');
    restartBtn.classList.remove('hidden');
    restartBtn.focus({ preventScroll: true });
    profileUI.updateMenuStats();

    if (gameMode === 'daily') {
      const todayStr = new Date().toISOString().split('T')[0];
      const lastCompleted = localStorage.getItem('typerMaster_dailyCompleted');
      if (lastCompleted !== todayStr) {
        localStorage.setItem('typerMaster_dailyCompleted', todayStr);
        game.stats.addXP(500); // Generous daily reward!
        MagicalToast.show("🌟 Daily Challenge Complete! +500 XP Awarded 🌟", 5000);
      } else {
        MagicalToast.show("Daily Challenge Replayed. (Rewards already claimed today)", 3000);
      }
    }

    // The result and retry are ready before the optional network lookup. Guests
    // do not need a public qualification query for a run they cannot publish.
    if (isGuest()) {
      if (score > 0) noteGuestScoreNotShared();
    } else if (mageName && await leaderboard.isTop10(difficulty, score, wpm, accuracy, maxCombo)) {
      if (!isGuest() && game.stats.authUserId === authUserId) {
        await leaderboard.addScore(difficulty, mageName, score, wpm, accuracy, maxCombo);
      }
    }
  };

  // ── Unload banking (AT-M8) ───────────────────────────────────────────────
  // A refresh or closed tab used to silently discard an in-flight arena run:
  // no death, no save, nothing in the database. `pagehide` is the modern
  // substitute for `beforeunload` (fires on refresh/close/navigate on desktop
  // AND mobile; beforeunload fires on neither mobile nor bfcache restores).
  //
  // Every write below is a SYNCHRONOUS localStorage enqueue — an unload
  // handler cannot await a network round trip — and the refresh itself
  // reloads the page, which flushes the outbox on load (syncQueue.start()), so
  // the run_history row reaches Supabase ~1s after the reload. Closing the
  // browser instead lands it on the next visit.
  //
  // Scope decisions (documented in PROJECT_STATUS AT-M8):
  //   - Arena (classic/daily/chaos): banked as a death — high score, XP, WPM
  //     ring, local run row, cloud run row, deferred Hall of Fame check.
  //   - Duel: mirrors endDuel's REAL writes exactly (high score + WPM only,
  //     no run_history) — the AT-L5 rule: don't invent writes one path lacks.
  //   - Scribe/practice: NOT banked — game.isRunning is false there anyway.
  //     Its WPM is a rate: banking a 10-second hot streak would let refreshes
  //     farm the boards, while an arena score can never exceed what finishing
  //     the run would have paid.
  //   - bfcache restores (persisted=true): skipped — the page resumes with the
  //     run alive, so there is nothing to bank.
  //   - The daily +500 bonus is not granted here; it still waits for the next
  //     natural death in a daily run (replays are allowed, nothing is lost).
  let unloadBanked = false;

  function bankRunOnUnload() {
    if (unloadBanked) return;

    // Duel ends have their own persistence contract (endDuel): high score +
    // WPM ring only — the shared finaliser encodes exactly that (AT-L5).
    if (duelActive) {
      unloadBanked = true;
      if (game.isRunning) game.stop();
      game.finalizeRun();
      if (game.stats.isAuthenticated) game.stats.queueProfileInsurance();
      return;
    }

    // Menu, results screen, or Scribe's Trial — nothing in flight to bank.
    if (!game.isRunning) return;
    unloadBanked = true;

    const stats = game.stats;
    const wpm = stats.getSessionWPM();
    const accuracy = stats.getAccuracy();
    const score = stats.score;

    game.stop();
    stats.saveHighScore(); // local bests + XP conversion (localStorage first)
    stats.recordWpm(wpm);  // WPM-history ring (AT-M2)
    stats.recordRun({ mode: 'arena', wpm, accuracy, score }); // Recent Runs buffer

    // Cloud half rides the outbox — synchronous enqueue only, no fetch.
    if (stats.isAuthenticated) {
      stats.queueAbandonedRun('arena', wpm, accuracy, score); // run + profile insurance
    }
    // AT-F4: the Hall of Fame is no longer name-keyed — it requires a session,
    // so the same `isGuest()` gate as onGameOver applies here. Queueing a guest
    // score would only fill the outbox with entries the replay can never land.
    if (stats.mageName) {
      if (isGuest()) {
        noteGuestScoreNotShared();
      } else {
        leaderboard.queuePendingScore(
          game.difficulty, stats.mageName, score, wpm, accuracy, stats.maxCombo || 0
        );
      }
    }

    // One-shot flag consumed on the next page load: the confirmation toast is
    // the player-visible proof that the refresh did not eat their run.
    try {
      localStorage.setItem('typerMaster_lastRunBanked', JSON.stringify({ score, wpm }));
    } catch (e) { /* ignore */ }
  }

  window.addEventListener('pagehide', (e) => {
    if (e.persisted) return; // bfcache: page resumes with the run intact
    bankRunOnUnload();
  });

  // ── Scribe Trial ──────────────────────────────────────────────────────────

  scribe.onTrialComplete = (wpm, _rawWpm, accuracy, consistency, wpmSamples) => {
    syncPlayActions();
    practiceRetryBtn.focus({ preventScroll: true });
    const { kind, mode, duration, dictionary } = scribeRun;
    scribeGuide.hidden = true;
    scribeDrillBtn.hidden = kind === 'lesson' || kind === 'drill' || scribe.missedWords.size === 0;
    if (kind === 'regular' || kind === 'quick') {
      showPersonalBest(scribeBest, ['scribe', mode, mode === 'timed' ? duration : 0, dictionary], wpm, ' WPM');
    }

    // Update accuracy display (already has % in the span)
    const resAcc = document.getElementById('practice-res-acc');
    const resConsistency = document.getElementById('practice-res-consistency');
    if (resAcc) resAcc.innerText = accuracy + '%';
    if (resConsistency) resConsistency.innerText = consistency + '%';

    // Draw WPM graph
    drawWpmGraph(wpmSamples);

    if (!scribe.localOnly) game.stats.recordWpm(wpm);
  };

  // ── WPM Graph ─────────────────────────────────────────────────────────────

  function drawWpmGraph(samples) {
    if (!wpmGraphCanvas) return;
    const ctx = wpmGraphCanvas.getContext('2d');
    const W = wpmGraphCanvas.width;
    const H = wpmGraphCanvas.height;

    ctx.clearRect(0, 0, W, H);

    // Background
    ctx.fillStyle = 'rgba(15,10,20,0.9)';
    ctx.fillRect(0, 0, W, H);

    if (!samples || samples.length < 2) {
      ctx.fillStyle = 'rgba(184,146,176,0.4)';
      ctx.font = '12px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Not enough data', W / 2, H / 2);
      return;
    }

    const pad = { top: 12, right: 12, bottom: 22, left: 36 };
    const chartW = W - pad.left - pad.right;
    const chartH = H - pad.top - pad.bottom;

    const maxWpm = Math.max(...samples, 10);
    const minWpm = Math.max(0, Math.min(...samples) - 5);

    const xStep = chartW / (samples.length - 1);
    const toX = (i) => pad.left + i * xStep;
    const toY = (v) => pad.top + chartH - ((v - minWpm) / (maxWpm - minWpm || 1)) * chartH;

    // Grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const y = pad.top + (g / 4) * chartH;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + chartW, y);
      ctx.stroke();

      const label = Math.round(maxWpm - (g / 4) * (maxWpm - minWpm));
      ctx.fillStyle = 'rgba(184,146,176,0.6)';
      ctx.font = '9px monospace';
      ctx.textAlign = 'right';
      ctx.fillText(label, pad.left - 4, y + 3);
    }

    // X-axis: time labels
    ctx.fillStyle = 'rgba(184,146,176,0.5)';
    ctx.font = '9px monospace';
    ctx.textAlign = 'center';
    const labelEvery = Math.ceil(samples.length / 6);
    samples.forEach((_, i) => {
      if (i % labelEvery === 0 || i === samples.length - 1) {
        ctx.fillText(`${i + 1}s`, toX(i), H - 4);
      }
    });

    // Gradient fill under the line
    const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + chartH);
    grad.addColorStop(0, 'rgba(255,215,0,0.25)');
    grad.addColorStop(1, 'rgba(255,215,0,0)');
    ctx.beginPath();
    ctx.moveTo(toX(0), toY(samples[0]));
    samples.forEach((v, i) => ctx.lineTo(toX(i), toY(v)));
    ctx.lineTo(toX(samples.length - 1), pad.top + chartH);
    ctx.lineTo(toX(0), pad.top + chartH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Gold line
    ctx.beginPath();
    ctx.moveTo(toX(0), toY(samples[0]));
    samples.forEach((v, i) => ctx.lineTo(toX(i), toY(v)));
    ctx.strokeStyle = '#ffd700';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(255,215,0,0.5)';
    ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Dots at each data point
    ctx.fillStyle = '#ffd700';
    samples.forEach((v, i) => {
      ctx.beginPath();
      ctx.arc(toX(i), toY(v), 2.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // ── Leaderboard ───────────────────────────────────────────────────────────

  function openLeaderboard(opener, category = 'score', forceDifficulty = null) {
    leaderboardOpener = opener;
    startMenu.classList.remove('active');
    startMenu.classList.add('hidden');
    leaderboardMenu.classList.remove('hidden');
    leaderboardMenu.classList.add('active');
    leaderboardTitle.focus();

    if (forceDifficulty) {
      leaderboardDifficultyFilter.value = forceDifficulty;
    } else if (game.difficulty) {
      leaderboardDifficultyFilter.value = game.difficulty;
    }

    renderLeaderboard(category);
  }

  function closeLeaderboard() {
    leaderboardRequest++;
    leaderboardMenu.classList.remove('active');
    leaderboardMenu.classList.add('hidden');
    startMenu.classList.remove('hidden');
    startMenu.classList.add('active');
    leaderboardOpener?.focus();
    leaderboardOpener = null;
  }

  function activeLeaderboardCategory() {
    return leaderboardMenu.querySelector('.tab-btn.active')?.dataset.category ?? 'score';
  }

  function renderLeaderboardBrowserScores(difficulty, category) {
    const { local, pending } = leaderboard.getBrowserScores(difficulty, category);
    const localList = document.getElementById('leaderboard-local-list');
    const pendingList = document.getElementById('leaderboard-pending-list');
    const makeItem = (entry) => {
      const item = document.createElement('li');
      item.textContent = `${entry.name || 'Anonymous Mage'} · ${entry.score ?? 0} score · ${entry.wpm ?? 0} WPM · ${entry.accuracy ?? 0}% accuracy · ${entry.streak ?? 0} streak`;
      return item;
    };

    localList.replaceChildren(...local.map(makeItem));
    pendingList.replaceChildren(...pending.map(({ kind, payload }) => {
      const item = makeItem(payload);
      const state = kind === 'leaderboard' ? 'Awaiting upload' : 'Awaiting eligibility check';
      item.dataset.kind = kind;
      item.append(` · ${state}`);
      return item;
    }));
    document.getElementById('leaderboard-local').hidden = local.length === 0;
    document.getElementById('leaderboard-pending').hidden = pending.length === 0;
  }

  async function renderLeaderboard(category) {
    const request = ++leaderboardRequest;
    tabBtns.forEach(btn => {
      const selected = btn.dataset.category === category;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });

    const status = document.getElementById('leaderboard-status');
    const table = document.getElementById('leaderboard-public');
    const tbody = document.getElementById('leaderboard-body');
    table.hidden = true;
    tbody.replaceChildren();
    status.dataset.state = 'loading';
    status.textContent = 'Loading public scores…';

    const difficulty = leaderboardDifficultyFilter.value;
    renderLeaderboardBrowserScores(difficulty, category);
    const scores = await leaderboard.getTopScores(difficulty, category);
    if (request !== leaderboardRequest || !leaderboardMenu.classList.contains('active')) return;

    if (scores === null) {
      status.dataset.state = 'unavailable';
      status.textContent = 'Public scores are unavailable.';
      return;
    }
    if (scores.length === 0) {
      status.dataset.state = 'empty';
      status.textContent = 'No public scores for this realm and category.';
      return;
    }
    scores.forEach((entry, index) => {
      const tr = document.createElement('tr');
      const rankClass = index === 0 ? 'top-rank' : '';
      const streakVal = entry.streak !== undefined ? entry.streak : 0;

      const tdRank = document.createElement('td');
      tdRank.className = `col-rank rank-text ${rankClass}`.trim();
      tdRank.textContent = `#${index + 1}`;

      const tdName = document.createElement('td');
      tdName.className = `col-name ${rankClass}`.trim();
      tdName.textContent = entry.name || 'Anonymous Mage';

      const tdScore = document.createElement('td');
      tdScore.className = `col-score ${category === 'score' ? 'category-highlight' : ''}`.trim();
      tdScore.textContent = String(entry.score ?? 0);

      const tdWpm = document.createElement('td');
      tdWpm.className = `col-wpm ${category === 'wpm' ? 'category-highlight' : ''}`.trim();
      tdWpm.textContent = `${entry.wpm}`;

      const tdAcc = document.createElement('td');
      tdAcc.className = `col-accuracy ${category === 'accuracy' ? 'category-highlight' : ''}`.trim();
      tdAcc.textContent = `${entry.accuracy ?? 0}%`;

      const tdStreak = document.createElement('td');
      tdStreak.className = `col-streak ${category === 'streak' ? 'category-highlight' : ''}`.trim();
      tdStreak.textContent = String(streakVal);

      tr.appendChild(tdRank);
      tr.appendChild(tdName);
      tr.appendChild(tdScore);
      tr.appendChild(tdWpm);
      tr.appendChild(tdAcc);
      tr.appendChild(tdStreak);

      tbody.appendChild(tr);
    });
    table.hidden = false;
    status.dataset.state = 'available';
    status.textContent = `${scores.length} public ${scores.length === 1 ? 'score' : 'scores'} shown.`;
  }

  // ── Event Listeners ───────────────────────────────────────────────────────

  startBtn.addEventListener('click', () => startGame());
  restartBtn.addEventListener('click', () => startGame(true));
  if (resumeBtn) {
    resumeBtn.addEventListener('click', togglePause);
  }
  gameplayPauseBtn.addEventListener('click', togglePause);
  if (pauseReturnBtn) {
    pauseReturnBtn.addEventListener('click', () => {
      togglePause();
      game.stats.lives = 0;
      game.triggerGameOver();
    });
  }

  // Audio Control Event Listeners
  if (pauseVolumeSlider) {
    pauseVolumeSlider.addEventListener('input', (e) => {
      game.audio.setMasterVolume(parseFloat(e.target.value));
      updateAudioUI();
    });
  }
  if (pauseMuteBtn) {
    pauseMuteBtn.addEventListener('click', () => {
      game.audio.toggleMute();
      updateAudioUI();
    });
  }
  if (hudSoundBtn) {
    hudSoundBtn.addEventListener('click', () => {
      game.audio.toggleMute();
      updateAudioUI();
    });
  }
  updateAudioUI();
  if (returnDashboardBtn) {
    returnDashboardBtn.addEventListener('click', () => {
      game.stop();
      game.reset();
      const ctx = game.canvas.getContext('2d');
      ctx.clearRect(0, 0, game.canvas.width, game.canvas.height);

      gameOverMenu.classList.add('hidden');
      gameOverMenu.classList.remove('active');
      startMenu.classList.remove('hidden');
      startMenu.classList.add('active');
    });
  }
  practiceBtn.addEventListener('click', () => startPractice());
  practiceReturnBtn.addEventListener('click', quitPractice);
  document.getElementById('scribe-exit-btn').addEventListener('click', quitPractice);
  practiceRetryBtn.addEventListener('click', () => startPractice(false, scribeRun));
  document.getElementById('quick-play-btn').addEventListener('click', startQuickPlay);
  document.getElementById('guest-quick-play-btn').addEventListener('click', () => {
    if (authUI.authSubmitting || !authUI.ccMenu.classList.contains('active')) return;
    if (authUI.enterGuest(game.stats.mageName?.startsWith('Guest ') ? game.stats.mageName.slice(6) : 'Scribe')) startQuickPlay();
  });
  document.getElementById('first-spell-btn').addEventListener('click', () => {
    startPractice(false, { kind: 'lesson', mode: 'lesson', dictionary: 'classic', words: firstSpell });
  });
  scribeDrillBtn.addEventListener('click', () => {
    const words = [...scribe.missedWords];
    if (words.length) startPractice(false, { kind: 'drill', mode: 'drill', dictionary: scribeRun.dictionary, words: [...words, ...words] });
  });

  openLeaderboardBtn.addEventListener('click', (e) => {
    openLeaderboard(e.currentTarget);
  });

  closeLeaderboardBtn.addEventListener('click', closeLeaderboard);

  leaderboardMenu.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    if (e.shiftKey && (e.target === leaderboardTitle || e.target === leaderboardDifficultyFilter)) {
      e.preventDefault();
      closeLeaderboardBtn.focus();
    } else if (!e.shiftKey && e.target === closeLeaderboardBtn) {
      e.preventDefault();
      leaderboardDifficultyFilter.focus();
    }
  });

  const mageAvatarBg = document.getElementById('background-mage');

  /**
   * AT-F13: dim #start-menu when a submenu is open over it, without an ancestor
   * `filter`. The old code wrote `startMenu.style.filter = 'blur(4px)'`, and a
   * CSS filter on the ancestor of a composited panel forces the browser to
   * re-rasterise the WHOLE start menu — plus the arena panel sliding in over it —
   * on every frame of the transition. That is the owner's "still too laggy in
   * production" report; `.menu-behind` is an opacity + scrim treatment the
   * compositor handles for free.
   *
   * The inline `filter` is also explicitly cleared: a cached build could have
   * left one set, and `filter: none` alone did not always win over it.
   *
   * NOTE: main.js's keyboard quick-start guard used to detect "a submenu is open"
   * by string-comparing `startMenu.style.filter`; it now checks this class (the
   * string check is kept as a belt-and-braces fallback — see the keydown handler).
   */
  function setMenuBehind(behind) {
    startMenu.classList.toggle('menu-behind', behind);
    startMenu.style.pointerEvents = behind ? 'none' : 'auto';
    startMenu.style.opacity = behind ? '0.5' : '';
    startMenu.style.filter = '';
  }

  if (mageAvatarBg) {
    mageAvatarBg.addEventListener('click', () => {
      // Populate profile display using local variables already in scope
      if (authUI.profileUsernameUI) {
        authUI.profileUsernameUI.innerText = isGuest() ? 'Wandering Guest' : (authUI.profileUsernameUI.innerText || 'Unknown Mage');
      }
      if (authUI.profileNickname) {
        authUI.profileNickname.innerText = game.stats.mageName || 'Unknown Mage';
      }

      profileUI.updateMenuStats();
      paintSkinPreviews(); // a font swap can invalidate the baked previews
      updateForgeUI();
      populateTrophyStrip(); // the secret counter may have moved since last open
      selectProfileTab('forge');

      setMenuBehind(true);

      authUI.profileMenu.classList.remove('hidden');
      setTimeout(() => authUI.profileMenu.classList.add('active'), 10);
    });
  }

  // ── AT-F16: the Forge — characters bought with Arcane XP ──────────────────
  // Prices, names and colours come from `Characters.js` (the same table
  // CharacterRenderer switches on) and the previews are painted by the very call
  // the arena makes, so a card can never sell art the game does not have.
  const skinCards = Array.from(document.querySelectorAll('#character-skin-grid .skin-card'));

  function paintSkinPreview(canvas, characterId) {
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    // The sprite spans ~67px around its anchor; this 0.8 scale and anchor keep the
    // whole silhouette (halo included) inside the strip at 0 combo. The anchor is
    // expressed as a FRACTION of the canvas height (52/72) so the framing is
    // identical on the small strip and the 2× stage rather than drifting when the
    // canvas size changes.
    ctx.translate(canvas.width / 2, canvas.height * (52 / 72));
    ctx.scale(0.8, 0.8);
    CharacterRenderer.draw(ctx, 0, 0, characterId, 0, { combo: 0, wandColor: '#ffd700', hasSkill: () => false }, 0);
    ctx.restore();
  }

  function paintSkinPreviews() {
    // The card grew from a 38px strip to a 150px stage, so the backing canvas is
    // 2× the old strip rather than being upscaled from it. Every card canvas is
    // resized BEFORE painting, and paintSkinPreview derives its anchor from the
    // canvas height, so one framing rule covers both sizes.
    skinCards.forEach(card => {
      card.querySelectorAll('canvas.skin-preview').forEach(c => { c.width = 320; c.height = 144; });
    });
    skinCards.forEach(card => paintSkinPreview(card.querySelector('.skin-preview'), card.dataset.char));
  }

  /**
   * Repaints the Forge from the roster + Stats: owned → selectable, equipped →
   * `.active`, unowned → its price read from the table (never from markup).
   */
  function updateForgeUI() {
    skinCards.forEach(card => {
      const id = card.dataset.char;
      const info = characterInfo(id);
      const owned = game.stats.isCharacterUnlocked(id);
      const equipped = game.stats.selectedCharacter === id;
      const status = card.querySelector('.skin-status');

      card.classList.toggle('locked', !owned);
      card.classList.toggle('active', equipped);
      card.classList.toggle('available', owned && !equipped);
      // Markup carries neutral border colors. Repaint the complete selection
      // state so the previous character's glow cannot survive a re-render —
      // and so an UNLOCKED-but-unpicked card is not still wearing the "coming
      // soon" paint it shipped with. The cards carry their own inline
      // background/status colour (dark plate + grey label when locked, lit
      // plate + gold label once owned), and the Forge is the only writer, so
      // both must be reset here or a purchased character stays visually dim
      // forever. Border alone was not enough: ownership changes three of them.
      card.style.borderColor = equipped ? info.color : owned ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.10)';
      card.style.background = owned
        ? (equipped ? 'rgba(255, 255, 255, 0.07)' : 'rgba(255, 255, 255, 0.035)')
        : 'rgba(0, 0, 0, 0.35)';
      card.style.removeProperty('box-shadow');
      card.style.cursor = owned ? 'pointer' : 'not-allowed';
      // A locked card says ONE thing on hover: "Locked".
      //
      // This used to be `Coming Soon: ${info.blurb}`, which printed the teaser
      // for BOTH locked cards — and the Bloodseeker's teaser is "Ancient Blood
      // Runes & Netherblade", i.e. its whole identity, on a card whose label
      // deliberately reads `???`. It was then overridden one block down with
      // 'An unrecorded skin.', so the Voidweaver kept its teaser while the
      // secret was patched; the two rules disagreed and the leak survived on
      // the card that has a visible route.
      //
      // One rule, no override: ownership gets a real tooltip, anything locked
      // gets the same two words. Nothing about a locked card is disclosed by
      // hovering it, and the status line below still carries the real teaser
      // for characters that have one (`0/10`).
      card.title = owned
        ? (equipped ? `${info.title} — equipped` : `Equip ${info.title}`)
        : 'Locked';

      if (status) {
        // A character can be earned two ways (see Characters.js
        // `unlockAchievement`). The old label only ever printed the price, so a
        // player who had already done the secret thing still saw
        // "FORGE 12,000 XP" and clicking did nothing — purchaseCharacter
        // correctly refused, so the card lied. Print the route the player is
        // actually on instead. Read only from the roster + definitions.
        const achId = info.unlockAchievement || null;
        const achDef = achId ? game.achievements.definitions[achId] : null;
        const count = achId ? game.achievements.getProgress(achId) : 0;
        // AT-F16 (owner decision 2026-09-26): a character WITH a counter route
        // always shows n/goal, including 0/goal.
        //
        // This used to require `count > 0`, on the reasoning that a fresh
        // account should not be shown a bare "0/10" with no context for. That
        // was wrong on both counts: it made every locked card fall through to
        // "FORGE 12,000 XP", so the two locked skins read identically and
        // indistinguishable; and it advertised an XP price for a character whose
        // real route is the silent counter, contradicting the very secret the
        // counter exists to hide. The goal is the hook — 0/10 is a promise that
        // the card is a goal, which is strictly more information than a price.
        const counterRoute = !owned && !!achDef?.counter;
        // A character with NO route at all (the Bloodseeker) is unrevealed, and
        // its status must not print a price either — `???` over "FORGE 12,000 XP"
        // is the same contradiction the label was invented to prevent, one line
        // lower. It reads `???` so the card gives away nothing.
        const noRoute = !owned && !counterRoute;
        status.innerText = equipped ? 'Equipped'
          : owned ? 'Unlocked'
            : counterRoute ? `${count}/${achDef.counter.goal}`
              : noRoute ? '???'
                : `FORGE ${info.unlockPrice.toLocaleString()} XP`;
        // A grey "Unlocked" label read as still-locked, so ownership state is
        // carried by the label colour too, not only by its text. The counter
        // gets its own violet so a partially-earned secret is visibly alive.
        status.style.color = owned ? '#ffd700' : counterRoute ? '#c7d2fe' : noRoute ? '#7c6b95' : '#64748b';

        // An unearned character with NO visible route reads as `???`. The
        // Bloodseeker is the case this exists for: it is neither free, nor
        // priced-to-a-counter, so before it has any unlock path of its own the
        // card would otherwise announce it in full. A character that DOES have
        // a route (the Voidweaver, at n/10) keeps its name — the counter is
        // the teaser, and hiding the name there would throw away the hook.
        //
        // `secretIdentity` is the third state, added 2026-09-26: the Bloodseeker
        // HAS a counter route (n/100) but its NAME stays `???` anyway, so
        // winning duels is the only thing that reveals which card it is. The
        // Voidweaver reveals itself through its counter; this one does not, and
        // the difference is declared in the roster rather than hard-coded here.
        const label = card.querySelector('span');
        const revealed = owned || (!!info.unlockAchievement && !info.secretIdentity);
        if (label) {
          label.textContent = revealed ? info.short : '???';
          card.classList.toggle('is-unrevealed', !revealed);
        }
        // No tooltip override here any more. The card title is now set ONCE
        // above, where locked and unrevealed collapse to the same "Locked".
        // This block used to re-assign `card.title` for the secret only, which
        // meant the two rules had to be kept in agreement by hand — and the
        // guard below is what caught them disagreeing.
      }
    });
  }

  skinCards.forEach(card => {
    card.addEventListener('click', () => {
      const id = card.dataset.char;
      const info = characterInfo(id);
      // AT-F16: a character the player has NOT unlocked may still be a SECRET
      // (the Bloodseeker). Its label, tooltip and status all read `???`, and this
      // handler used to undo all three the moment the card was clicked: the guest
      // branch said "…to forge <real name>" and the purchase branch said "Not
      // enough Arcane XP for <real name>. 12,000 XP required." — printing the
      // secret's name AND its price from a card that had just hidden them.
      //
      // So the reveal rule is resolved ONCE, here, and every message below
      // routes through it. It mirrors `updateForgeUI`'s `revealed` exactly — a
      // character with a visible unlock route keeps its name, one without is
      // never named in a toast.
      const revealed = game.stats.isCharacterUnlocked(id) || !!info.unlockAchievement;
      const name = revealed ? info.title : '???';

      if (needsMageCard()) {
        // Never name a secret here, even in a login prompt. `name` is `???` for
        // an unrevealed character, and "Log in or register to forge ???." read
        // as a broken sentence AND leaked that the card is XP-forgeable — the
        // same route hint the click refusal was fixed for. A prompt that cannot
        // name its subject just asks for the card.
        MagicalToast.locked(
            '🔒 A sealed Mage Card is required',
            revealed
              ? `Log in or register to forge ${name}.`
              : 'Log in or register to continue your journey.'
        );
        return;
      }

      if (!game.stats.isCharacterUnlocked(id)) {
        // The price is enforced inside Stats.purchaseCharacter (from the table),
        // so a tampered card price buys nothing.
        if (!game.stats.purchaseCharacter(id)) {
          // Owner decision 2026-09-26: the refusal names the ROUTE, not the
          // price. A character with a counter route is asking to be EARNED, so
          // the toast points at that counter ("0/10") instead of quoting an XP
          // figure the card deliberately stopped showing.
          const achId = info.unlockAchievement || null;
          const achDef = achId ? game.achievements.definitions[achId] : null;
          if (achDef?.counter) {
            const n = game.achievements.getProgress(achId);
            MagicalToast.show(`${name} is not forged with XP.<br><span style='font-size: 0.8em; color: var(--text-muted);'>A hidden Discipline awaits — ${n}/${achDef.counter.goal}.</span>`);
          } else if (revealed) {
            MagicalToast.show(`Not enough Arcane XP for ${name}.<br><span style='font-size: 0.8em; color: var(--text-muted);'>${info.unlockPrice.toLocaleString()} XP required.</span>`);
          } else {
            // A secret says only `???` — the same token as its card label and
            // status, and nothing else.
            //
            // Two earlier lines here were both wrong. "Not enough Arcane XP for
            // ???." states that the card IS XP-forgeable, which is a hint about a
            // route the player is meant to discover. And "Some things are not
            // forged at all." then CONTRADICTED that in the next breath while
            // still spending a sentence on it. Silence is the whole answer: the
            // refusal has nothing to add over the card the player just clicked.
            MagicalToast.show(name);
          }
          return;
        }
        game.audio.playExplosion();
        MagicalToast.show(`${name} forged!<br><span style='font-size: 0.8em; color: var(--text-muted);'>Click the card again to equip it.</span>`);
        updateForgeUI();
        return;
      }

      if (game.stats.setSelectedCharacter(id)) {
        profileUI.refreshClassSelection?.();
        MagicalToast.show(`${name} equipped.`);
        updateForgeUI();
        game.audio?.prepareCharacterProfile?.(id, game.stats.mageClass);
        const activeSkill = activeForClass(game.stats?.mageClass);
        game.audio?.playSigilSound?.(activeSkill?.id, id, { stage: 'preview', gainScale: 0.85 });
      }
    });
  });

  // AT-M9b: paint at BOOT. `paintSkinPreviews` existed but nothing ever called
  // it, so the shipped Forge showed three blank strips until the profile was
  // opened — a painter without a caller is a promise the player never sees. The
  // source-level guards could not see this (the code was correct and unused); a
  // live Chrome pass read the canvases and found zero painted pixels.
  // `updateForgeUI` runs here too, so the prices are on the cards before the
  // panel is ever opened.
  paintSkinPreviews();
  updateForgeUI();

  const closeProfileBtn = document.getElementById('close-profile-btn');
  if (closeProfileBtn) {
    closeProfileBtn.addEventListener('click', () => {
      authUI.profileMenu.classList.remove('active');
      authUI.profileMenu.classList.add('hidden');

      setMenuBehind(false);
    });
  }

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      // Every key that belongs to THIS mage, including the ones the old
      // hand-written list missed (best streak, daily reward, level) plus the
      // offline outbox and the per-browser Hall of Fame cache. Without this the
      // next account on this browser inherited the previous mage's identity.
      game.stats.clearLocalProgression();

      try {
        if (supabase) {
          await supabase.auth.signOut();
        }
      } catch (e) {
        console.warn("Failed to sign out from Supabase", e);
      }

      // Reload window to return to fresh state
      window.location.reload();
    });
  }


  forfeitBtn.addEventListener('click', () => {
    // Instantly drain lives and trigger game over logic
    game.stats.lives = 0;
    game.triggerGameOver();
  });




  // Workshop Listeners
  workshopBtn.addEventListener('click', () => {
    if (needsMageCard()) {
      MagicalToast.locked(
        '🔒 A sealed Mage Card is required',
        'Log in or register to unlock upgrades.'
      );
      return;
    }
    startMenu.classList.remove('active');
    startMenu.classList.add('hidden');
    workshopMenu.classList.remove('hidden');
    workshopMenu.classList.add('active');
    updateWorkshopUI();
  });

  closeWorkshopBtn.addEventListener('click', () => {
    workshopMenu.classList.remove('active');
    workshopMenu.classList.add('hidden');
    startMenu.classList.remove('hidden');
    startMenu.classList.add('active');

    // AT-F13: hand the menu back (there is no ancestor filter to unwind now)
    setMenuBehind(false);
  });

  // ── Mage Duels ─────────────────────────────────────────────────────────────

  // AT-F20: Survival / Practice and the Arena were never mutually exclusive.
  // Both drive the SAME `game` object, so opening a room and then starting a
  // run left two game loops alive at once: the arena's `onOpponentJoined` still
  // fired, `startDuel` called `game.start()` on top of a live survival run, and
  // the duel inherited the abandoned run's words, stats and score. Nothing
  // looked connected because the match HAD started — over corrupted state.
  //
  /**
   * Is the Arena currently OCCUPYING the screen?
   *
   * AT-F20: this must be true whenever the lobby PANEL is on screen, not only
   * once a room exists. The panel is a 45vw side panel (not a fullscreen
   * overlay), so the game canvas and its HUD stay visible and clickable beside
   * it — which is exactly how a player ends up running Survival *behind* an
   * open Arena. With no room created yet there is no `duel` handle at all, so
   * a channel-only check reports "nothing is live" while the panel is plainly
   * on screen. `active` is the class the panel actually uses to be shown.
   */
  function duelLobbyOpen() {
    return duelLobbyMenu.classList.contains('active') ||
           !duelLobbyMenu.classList.contains('hidden');
  }

  // A live duel CHANNEL is the other half of the signal: a room can outlive the
  // panel that showed it (quitting a run stops the game but never touched the
  // lobby), so a hidden-but-waiting room is exactly the state that must block a
  // new run. Panel OR channel — neither alone is sufficient.
  function liveDuelRoom() {
    return !!(duel || rematchLink);
  }

  /** Anything that means "the Arena is in play" and a new run must not start. */
  function arenaInPlay() {
    return duelLobbyOpen() || liveDuelRoom();
  }

  /**
   * Refuse to start a Survival / Practice run while the Arena is in play.
   * @returns {boolean} true when the caller may proceed
   */
  function blockedByLiveDuelRoom() {
    if (!arenaInPlay()) return false;
    MagicalToast.show(
      '🔒 The Arena is already open',
      'Close it first — press Escape or choose Return to Library.'
    );
    return true;
  }

  function openDuelLobby() {
    // AT-F20: the reverse direction. Starting a duel over a live survival run
    // stacks two loops just as badly, and here it is invisible — the player
    // thinks they are opening a menu, not replacing a running game.
    if (game.isRunning) {
      MagicalToast.show(
        '🔒 A run is already in progress',
        'Finish or abandon your current run before entering the Arena.'
      );
      return;
    }
    setMenuBehind(true);

    // The Arena active is a class contract, not a Workshop perk. Paint the
    // bound Discipline before the player creates or joins a room so the PvP-only
    // ability is never a surprise when the first word appears.
    const classInfo = mageClassInfo(game.stats?.mageClass);
    if (duelLobbyClassInfo && classInfo) {
      duelLobbyClassName.textContent = classInfo.title;
      duelLobbyActiveName.textContent = classInfo.active.title;
      duelLobbyActiveCost.textContent = `${classInfo.active.cost} MANA`;
      duelLobbyActiveEffect.textContent = classInfo.active.effect;
      duelLobbyClassInfo.style.setProperty('--discipline-accent', classInfo.color);
    }

    // Using a setTimeout allows display: flex to apply before we trigger the CSS transition
    setTimeout(() => {
      duelLobbyMenu.classList.add('active');
    }, 10);

    duelLobbyIdlePanel.style.display = 'flex';
    duelLobbyWaitingPanel.style.display = 'none';
    duelLobbyError.innerText = '';
  }

  // Duel button on Start Menu
  const duelMageSilhouette = document.getElementById('duel-mage');
  if (duelMageSilhouette) {
    duelMageSilhouette.addEventListener('click', () => {
      if (needsMageCard()) {
        MagicalToast.locked(
          '🔒 A sealed Mage Card is required',
          'Log in or register to duel other mages.'
        );
        return;
      }
      if (!supabase) {
        MagicalToast.show("The Arena requires a Supabase connection.<br><span style='font-size: 0.8em; color: var(--text-muted);'>Please configure your environment variables.</span>");
        return;
      }
      // AT-F20: the `isRunning` guard lives in `openDuelLobby`, but the panel is
      // un-hidden on the NEXT line. Revealing first and guarding second meant
      // the Arena appeared over a live run and then refused to initialise —
      // visible, inert, and impossible to reason about. Gate the REVEAL.
      if (game.isRunning) {
        MagicalToast.show(
          '🔒 A run is already in progress',
          'Finish or abandon your current run before entering the Arena.'
        );
        return;
      }
      duelLobbyMenu.classList.remove('hidden');
      openDuelLobby();
    });
  }
  function closeDuelLobby() {
    if (duel) { duel.disconnect(); duel = null; }
    setMenuBehind(false);

    duelLobbyMenu.classList.remove('active');
    duelLobbyMenu.classList.add('hidden');
    startMenu.classList.remove('hidden');
    startMenu.classList.add('active');
  }

  function startDuel(opponentName) {
    // AT-F20: defence in depth. The entry points (startGame / startPractice /
    // openDuelLobby) already refuse to overlap, and Game.start() now stops a
    // live run before starting. This is the last line: if a duel is somehow
    // entered while a run is still live, end that run FIRST so the match cannot
    // inherit its words, score or stats. The owner's report was that the arena
    // "didn't connect" — in fact it connected onto a live survival run.
    if (game.isRunning && !duelActive) {
      game.stop();
      game.reset();
      const ctx = game.canvas.getContext('2d');
      ctx.clearRect(0, 0, game.canvas.width, game.canvas.height);
    }
    duelActive = true;
    // Room lock (AT-F9): flag this presence so a third client cannot join
    // a match that is already running.
    if (duel) duel.markInMatch();
    // AT-F19: install the rematch consent handler on the live match handle. It
    // is a no-op until the match ends and the channel is retained, but binding
    // it here means a rematch never needs to re-wire the channel — and the
    // handler outlives the match on the very same object.
    if (duel) duel.onRematch = (payload) => onRematchFrame(payload);

    // Dimension shift immediately
    document.body.classList.add('duel-dimension');

    // Close the lobby or the previous result before the new countdown.
    duelLobbyMenu.classList.remove('active');
    duelLobbyMenu.classList.add('hidden');
    duelResultMenu.classList.remove('active');
    duelResultMenu.classList.add('hidden');
    startMenu.classList.remove('active');
    startMenu.classList.add('hidden');
    // Score bar is shown by DuelRace.start() when the countdown hits FIGHT.

    // Override game over: in duel mode, forfeit ends the match (AT-F9).
    // Keep the survival death screen so endDuel can hand it back.
    if (!survivalGameOver) survivalGameOver = game.onGameOver;
    game.onGameOver = () => endDuel(false, 'forfeit');

    // Sabotage (blind/swarm) is OUT of the arena — AT-F9 v1.

    // 3.. 2.. 1.. FIGHT overlay
    const countdownOverlay = document.createElement('div');
    countdownOverlay.style.position = 'absolute';
    countdownOverlay.style.inset = '0';
    countdownOverlay.style.display = 'flex';
    countdownOverlay.style.alignItems = 'center';
    countdownOverlay.style.justifyContent = 'center';
    countdownOverlay.style.background = 'rgba(0,0,0,0.7)';
    countdownOverlay.style.zIndex = '2000';
    document.getElementById('game-container').appendChild(countdownOverlay);

    const countdownText = document.createElement('h1');
    countdownText.style.fontSize = '8rem';
    countdownText.style.color = '#fff';
    countdownText.style.textShadow = '0 0 30px #29b6f6';
    countdownOverlay.appendChild(countdownText);

    let count = 3;
    countdownText.innerText = count;

    const countInterval = setInterval(() => {
      count--;
      if (count > 0) {
        countdownText.innerText = count;
      } else if (count === 0) {
        countdownText.innerText = 'FIGHT!';
        countdownText.style.color = '#ff4b4b';
        countdownText.style.textShadow = '0 0 40px #ff4b4b';
      } else {
        clearInterval(countInterval);
        countdownOverlay.remove();
        duelCountdown = null;

        // The duel can already be over before FIGHT — endDuel ran mid-count and
        // cleared `duel`. Abort instead of building a race against null (the
        // owner-reported `Cannot read properties of null (reading 'isHost')`).
        if (!duel || !duelActive) return;

        // --- START THE REAL MATCH HERE ---
        // AT-F9: difficulty/mode/dictionary pinned — both clients identical.
        // AT-L7 (decided 2026-09-23: PINNED, intentional fairness). The host's
        // selectors would silently govern BOTH players' word pool — the host
        // could pick easy words/difficulty and the challenger has no say — so
        // the arena draws from neutral 'normal'/'classic' for everyone. mode
        // MUST stay 'duel': it gates the race hooks and the spawn path. A frame
        // already carries the word text, so nothing else needs to match. Do not
        // "fix" this by passing difficultySelect/selectedMode/selectedDictionary
        // here — `npm run verify:polish` locks it.
        game.start('normal', 'duel', 'classic');
        hud.classList.remove('hidden');
        // Survival boxes with no arena meaning (HP lives in the score bar) —
        // also clears overlap room. There is no SPEED box to hide any more:
        // AT-F12 deleted it from the markup outright (Survival and PvP alike).
        document.querySelector('.stat-barriers')?.classList.add('hidden');
        document.getElementById('wave-stat')?.classList.add('hidden');

        race = new DuelRace({
          game,
          duel,
          isHost: duel.isHost,
          opponentName,
          onMatchEnd: (won, reason) => endDuel(won, reason)
        });
        race.start();
        syncPlayActions();
        // The countdown isn't a user gesture; touch users can open the keyboard
        // with Tap to type. Desktop players are ready to type at FIGHT.
        if (!touchPointer.matches) focusTyping();
      }
    }, 1000);

    // Registered after setInterval: the first tick cannot fire before this line
    // runs (single-threaded), and endDuel needs the handle to kill it.
    duelCountdown = { interval: countInterval, overlay: countdownOverlay };
  }

  function endDuel(isWinner, reason = '') {
    if (!duelActive) return;
    duelActive = false;

    // Kill a live countdown: endDuel can fire mid-count (the opponent left while
    // 3..2..1 ran), and the interval would otherwise reach FIGHT and dereference
    // the cleared `duel` — the owner-reported TypeError at `duel.isHost`.
    if (duelCountdown) {
      clearInterval(duelCountdown.interval);
      duelCountdown.overlay.remove();
      duelCountdown = null;
    }

    // Race controller: capture its summary, tell the opponent when WE quit,
    // then tear down timers/hooks (presence grace covers their quit).
    let raceWins = { mine: 0, theirs: 0 };
    let forfeitFlush = null;
    if (race) {
      raceWins = race.summary();
      if (!race.over) forfeitFlush = race.announceForfeit(); // Promise → flush below
      race.stop();
      race = null;
    }
    game.onAttackCast = null;
    // AT-F10: the race owns the arena's cast press and nulls this in stop();
    // clearing it here too means a duel that ends before stop() can never leave
    // Enter routed into a dead race (the survival ultimate must keep working).
    game.onDuelCast = null;

    // Hand the survival death screen back to the menu path (AT-F9): startDuel
    // swapped the hook, and a hook left pointing at endDuel would silently stall
    // every survival death from here on (endDuel early-returns when idle).
    if (survivalGameOver) game.onGameOver = survivalGameOver;

    // Stop underlying game if still running
    if (game.isRunning) game.stop();

    // Shared persistence (AT-L5): high score + WPM, exactly once — the same
    // writes triggerGameOver and the unload bank route through.
    game.finalizeRun();

    // Flush the forfeit/match_over frame before tearing the channel down —
    // removeChannel can kill an unsent broadcast, leaving the opponent
    // narrating 'vanished' for a clean UI quit (owner-reported AT-F9 bug).
    const parting = duel;
    duel = null;
    if (parting) {
      // AT-F19: a match that ended WITH the opponent still present keeps its
      // channel, so a rematch offer has a transport to travel on. The forfeit
      // flush ordering below is preserved exactly — only the terminal
      // disconnect() is swapped for retention.
      //
      // A 'disconnect' end is the exception: the opponent is GONE, so retaining
      // would leak a channel nobody can answer and leave REMATCH promising a
      // match that can never happen. Those matches disconnect as before.
      const retainable = reason !== 'disconnect';
      const finish = () => {
        if (retainable) {
          rematchLink = parting;
          rematchState = 'idle';
          rematchOpponentName = '';
          // Clear any rematch UI left over from a previous negotiation.
          rematchPending.hidden = true;
          rematchInbound.hidden = true;
          rematchConsent.hidden = true;
          rematchBtn.disabled = false;
          rematchBtn.textContent = 'REMATCH';
          clearRematchTimer();
          // AT-F19: the opponent leaving the result screen drops the retained
          // channel. This must consult presence STATE after a settle beat, not
          // the raw `leave` EVENT — see the note below; acting on the event is
          // the exact AT-F9 bug this codebase already paid for once.
          parting.onOpponentLeft = () => {
            if (rematchState === 'starting') return;
            rematchOpponentConfirmedGone(parting).then((gone) => {
              if (!gone) return;
              const held = rematchLink;
              if (!held) return;
              // Tell the asker WHY the offer vanished. Silently resetting the
              // panel would leave a player who pressed REMATCH staring at a
              // button that stopped responding for no visible reason.
              const wasAsking = rematchState === 'pending';
              rematchLink = null;
              resetRematchUI(wasAsking
                ? 'Your opponent left before answering.'
                : 'Your opponent has left the Arena.');
              held.disconnect();
            });
          };
        } else {
          parting.disconnect();
        }
      };
      if (forfeitFlush) {
        Promise.race([forfeitFlush, new Promise(res => setTimeout(res, 250))])
          .then(finish, finish);
      } else {
        finish();
      }
    }

    // Hide game UI & revert dimensions; restore survival-only boxes
    // (no SPEED box to restore — AT-F12 removed it from the markup)
    document.body.classList.remove('duel-dimension');
    hud.classList.add('hidden');
    syncPlayActions();
    document.querySelector('.stat-barriers')?.classList.remove('hidden');
    document.getElementById('wave-stat')?.classList.remove('hidden');
    document.getElementById('duel-scorebar')?.classList.add('hidden');

    // Secret achievement route for the Bloodseeker (owner decision 2026-09-26):
    // 100 Arena wins. Counted HERE, in endDuel, because this is the single
    // place every duel funnels through — host and guest alike, whatever ended
    // it (claimed a word, time, overtime, forfeit, disconnect). Bumping from the
    // race's own resolution would miss the endings that never reach a word.
    //
    // A LOSS deliberately does not count: the goal is wins, and counting
    // participation would let a mage farm it by feeding.
    //
    // Read from the roster rather than hard-coded, so the counter's key and goal
    // stay in ONE place (Achievements.js) and the card's n/100 and this bump
    // cannot disagree about what is being counted.
    if (isWinner) {
        const bloodseekerRoute = characterInfo('bloodseeker').unlockAchievement;
        if (bloodseekerRoute) {
            const reached = game.achievements.bumpProgress(bloodseekerRoute, 1);
            const n = game.achievements.getProgress(bloodseekerRoute);
            if (reached) {
                // The card must stop reading `0/100` the moment it is earned, and
                // the duel result screen is where the player already is.
                updateForgeUI();
            } else {
                // A quiet, non-modal nudge. The number on the card is the real
                // clue, so this only has to mark the duel as one that counted.
                MagicalToast.show(
                  `<span style="color:#ff1744; font-weight:bold;">Victory counted.</span>` +
                  `<br><span style="font-size: 0.8em; color: var(--text-muted);">${n}/100</span>`
                );
            }
        }
    }

    // Result screen — race wins as the headline numbers (AT-F9)
    duelResMyScore.innerText = raceWins.mine;
    duelResOppScore.innerText = raceWins.theirs;

    if (isWinner) {
      duelResultTitle.innerText = 'VICTORY!';
      duelResultTitle.style.color = '#ffd700';
      duelResultSubtitle.innerText =
        reason === 'disconnect' ? 'Your opponent vanished mid-cast!' :
        reason === 'forfeit'   ? 'Your opponent yielded the duel!' :
        reason === 'time'      ? 'Time! Your ward outlasted theirs.' :
        reason === 'overtime'  ? 'Sudden death — the final strike landed!' :
                                 'You have vanquished your foe!';
    } else {
      duelResultTitle.innerText = '💀 DEFEATED';
      duelResultTitle.style.color = '#ff4b4b';
      duelResultSubtitle.innerText =
        reason === 'disconnect' ? 'Connection lost — the duel is conceded.' :
        reason === 'forfeit'   ? 'You yielded the duel.' :
        reason === 'time'      ? 'Time expired — their ward held.' :
        reason === 'overtime'  ? 'Sudden death — the final strike found you.' :
                                 'Your arcane ward has shattered...';
    }

    duelResultMenu.classList.remove('hidden');
    duelResultMenu.classList.add('active');
  }

  // Duel button on Start Menu (duplicate listener block — removed, handled by duelMageSilhouette above)

  // Close lobby
  document.getElementById('duel-lobby-close-btn').addEventListener('click', closeDuelLobby);

  // Create room
  document.getElementById('duel-create-btn').addEventListener('click', async () => {
    if (duel) return;
    if (!game.stats.mageName) {
      duelLobbyError.innerText = 'You must be logged in to create a duel.';
      return;
    }
    duelLobbyError.innerText = '';
    const room = new Duel(supabase, game.stats.mageName);
    duel = room;
    duel.setCharacter(game.stats.selectedCharacter, game.stats.wandColor, game.stats.mageClass);

    duel.onOpponentJoined = () => {
      // Room lock belt-and-suspenders: a third presence joining mid-match
      // must never re-fire startDuel (AT-F9). A presence re-track pairs a
      // `leave` with this `join`, so refuse once `duel` has been torn down too.
      if (!duel || duelActive) return;
      // Read the opponent's display name from the presence payload
      const state = duel.channel.presenceState();
      const opponentPresenceKey = Object.keys(state).find(k => k !== duel.presenceKey);
      let opponentName = 'Unknown Mage';
      if (opponentPresenceKey) {
        const presences = state[opponentPresenceKey];
        opponentName = presences?.[0]?.player_name || 'Unknown Mage';
      }
      startDuel(opponentName);
    };

    // Opponent STATE is owned by DuelRace during the match (AT-F9); pre-FIGHT
    // departures go through the shared presence check (a re-track's transient
    // `leave` must not end the duel mid-countdown).
    duel.onOpponentLeft = () => onLobbyOpponentLeft();

    const code = await room.create();
    if (duel !== room || duelActive) return;
    duelRoomCodeDisplay.innerText = code;
    duelLobbyIdlePanel.style.display = 'none';
    duelLobbyWaitingPanel.style.display = 'flex';
  });

  // Join room
  document.getElementById('duel-join-btn').addEventListener('click', async () => {
    if (duel) return;
    const code = duelRoomInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      duelLobbyError.innerText = 'Please enter a valid 6-character room code.';
      return;
    }
    if (!game.stats.mageName) {
      duelLobbyError.innerText = 'You must be logged in to join a duel.';
      return;
    }
    duelLobbyError.innerText = 'Joining room ' + code + '...';
    const room = new Duel(supabase, game.stats.mageName);
    duel = room;
    duel.setCharacter(game.stats.selectedCharacter, game.stats.wandColor, game.stats.mageClass);

    // Opponent STATE is owned by DuelRace during the match (AT-F9); pre-FIGHT
    // departures go through the shared presence check (a re-track's transient
    // `leave` must not end the duel mid-countdown).
    duel.onOpponentLeft = () => onLobbyOpponentLeft();

    const result = await room.join(code);
    if (duel !== room) return;
    if (result.status !== 'joined') {
      await room.disconnect();
      if (duel !== room) return;
      duel = null;
      const messages = {
        locked: 'That match is already in progress. Try again after it ends.',
        missing: 'Could not find a room with that code.',
        unavailable: 'Could not connect to the room. Try again.',
      };
      duelLobbyError.innerText = messages[result.status];
      return;
    }
    duelLobbyError.innerText = '';

    startDuel(result.hostName);
  });

  // ═══════════════════════════════════════════════════════════════════════
  // AT-F19 — Rematch is a MUTUAL agreement
  //
  // The shipped handler opened the lobby on a single local click: no frame was
  // sent and the opponent was never asked, so "REMATCH" quietly meant "I would
  // like another match" and only the clicker acted on it. A rematch must now be
  // agreed by BOTH players before anything starts.
  //
  // Handshake, over the channel retained at match end:
  //   request  — the asker proposes. Only the ASKER may send it.
  //   accept   — the other side agrees. The HOST alone may then mint the next
  //              room code, so both players land in the same room.
  //   decline  — refused; both return to a clean result screen.
  //   start    — host-only, carries the new roomCode; both rehome and re-enter.
  //
  // The HOST generates the code (not the asker) so there is exactly ONE code and
  // exactly one authority for it. A challenger-generated code would need a second
  // frame to learn it; a code generated by both would race.
  // ═══════════════════════════════════════════════════════════════════════

  /** Drop the retained channel for good. Safe to call more than once. */
  function releaseRematchLink() {
    const link = rematchLink;
    rematchLink = null;
    if (rematchState === 'starting') return; // a rematch is mid-flight; leave it
    if (link) link.disconnect();
  }

  function clearRematchTimer() {
    if (rematchTimer) clearTimeout(rematchTimer);
    rematchTimer = null;
  }

  /** Reset every piece of rematch UI + state back to "no negotiation". */
  function resetRematchUI(note) {
    clearRematchTimer();
    rematchState = 'idle';
    rematchPending.hidden = true;
    rematchInbound.hidden = true;
    rematchConsent.hidden = true;
    rematchBtn.disabled = false;
    rematchBtn.textContent = 'REMATCH';
    if (note) MagicalToast.show(note);
  }

  /** Show "we asked, waiting for them". */
  function showRematchPending() {
    rematchState = 'pending';
    rematchPendingText.textContent = rematchOpponentName
      ? `Awaiting ${rematchOpponentName}...`
      : 'Awaiting your opponent...';
    rematchPending.hidden = false;
    rematchInbound.hidden = true;
    rematchConsent.hidden = false;
    rematchBtn.disabled = true;   // one live offer at a time
    rematchBtn.textContent = 'REQUESTED';
    clearRematchTimer();
    rematchTimer = setTimeout(() => {
      // The offer lapsed. We must NOT tear the channel down — the opponent may
      // still be reading their own prompt — but we stop waiting.
      rematchState = 'idle';
      rematchPending.hidden = true;
      rematchConsent.hidden = true;
      rematchBtn.disabled = false;
      rematchBtn.textContent = 'REMATCH';
    }, REMATCH_OFFER_TTL_MS);
  }

  /** Show "they asked, you answer". */
  function showRematchInbound(askerName) {
    rematchOpponentName = askerName || rematchOpponentName;
    rematchState = 'inbound';
    rematchAsker.textContent = rematchOpponentName || 'Your opponent';
    rematchInbound.hidden = false;
    rematchPending.hidden = true;
    rematchConsent.hidden = false;
    rematchBtn.disabled = true;   // answering happens below, not by re-requesting
    rematchBtn.textContent = 'REMATCH';
    clearRematchTimer();
    rematchTimer = setTimeout(() => resetRematchUI(), REMATCH_OFFER_TTL_MS);
  }
  /**
   * Enter the new room on BOTH sides. Host rehomes as host; the challenger
   * rehomes as guest, so `duel.isHost` keeps meaning exactly what it always
   * meant for the countdown, the room lock and the forfeit paths.
   */
  async function enterRematchRoom(code, asHost, opponentName) {
    rematchState = 'starting';
    clearRematchTimer();
    const link = rematchLink;
    if (!link) return;

    await link.rehome(code, asHost);

    // Promote the retained handle back to the live match handle. This is the
    // one moment `duel` becomes non-null again outside a lobby join, so the
    // callbacks the first match installed are reused verbatim.
    duel = link;
    rematchLink = null;
    rematchState = 'idle';
    rematchPending.hidden = true;
    rematchInbound.hidden = true;
    rematchConsent.hidden = true;
    rematchBtn.disabled = false;
    rematchBtn.textContent = 'REMATCH';

    startDuel(opponentName);
  }

  /** Handle a rematch frame from the opponent. */
  function onRematchFrame(payload) {
    const link = rematchLink;
    if (!link) return;                       // no match to rematch
    rematchOpponentName = payload.player_name || rematchOpponentName;

    switch (payload.action) {
      case 'request':
        // Two offers at once: the earliest stands and the second is a no-op, so
        // a double-click cannot stack two prompts.
        if (rematchState !== 'idle') return;
        showRematchInbound(payload.player_name);
        break;

      case 'accept':
        // Only the host mints the next room. A guest that receives an accept
        // simply waits — the host's `start` frame is what moves it.
        if (!link.isHost) return;
        {
          const code = link.newRoomCode();
          link.broadcastRematch('start', { roomCode: code });
          enterRematchRoom(code, true, rematchOpponentName);
        }
        break;

      case 'decline':
        resetRematchUI('Your opponent declined the rematch.');
        break;

      case 'start':
        if (link.isHost) return;             // we mint; we never follow one
        enterRematchRoom(payload.roomCode, false, rematchOpponentName);
        break;
    }
  }

  // Propose a rematch. This no longer starts anything on its own.
  rematchBtn.addEventListener('click', () => {
    if (rematchState !== 'idle') return;
    const link = rematchLink;
    if (!link) {
      // No retained channel — the opponent already left, or never was there.
      // Say so rather than silently doing nothing.
      MagicalToast.show('Your opponent is no longer connected.<br>Start a new duel from the Arena.');
      return;
    }
    showRematchPending();
    link.broadcastRematch('request');
  });

  rematchCancelBtn.addEventListener('click', () => {
    const link = rematchLink;
    resetRematchUI('Rematch request withdrawn.');
    if (link) link.broadcastRematch('decline');
  });

  rematchAcceptBtn.addEventListener('click', () => {
    const link = rematchLink;
    if (!link) return;
    clearRematchTimer();
    rematchState = 'starting';
    rematchPending.hidden = true;
    rematchInbound.hidden = true;
    rematchConsent.hidden = true;
    link.broadcastRematch('accept');
    // A guest waits for the host's `start` frame; a host that accepted its
    // opponent's request mints the room immediately.
    if (link.isHost) {
      const code = link.newRoomCode();
      link.broadcastRematch('start', { roomCode: code });
      enterRematchRoom(code, true, rematchOpponentName);
    }
  });

  rematchDeclineBtn.addEventListener('click', () => {
    const link = rematchLink;
    resetRematchUI('You declined the rematch.');
    if (link) link.broadcastRematch('decline');
  });



  // Return to Library from result screen
  duelResultCloseBtn.addEventListener('click', () => {
    game.stop();
    game.reset(); // Clear underlying canvas elements

    // Clear the physical canvas frame to remove static drawings
    const ctx = game.canvas.getContext('2d');
    ctx.clearRect(0, 0, game.canvas.width, game.canvas.height);

    // AT-F19: leaving the result screen is an implicit DECLINE. Without this
    // the retained channel would outlive the match it belonged to, and the
    // opponent would keep a REMATCH offer on screen that can never be answered.
    const held = rematchLink;
    const wasNegotiating = rematchState !== 'idle';
    if (held) {
      rematchLink = null;
      resetRematchUI();
      if (wasNegotiating) held.broadcastRematch('decline');
      held.disconnect();
    } else {
      resetRematchUI();
    }

    duelResultMenu.classList.remove('active');
    duelResultMenu.classList.add('hidden');
    startMenu.classList.remove('hidden');
    startMenu.classList.add('active');

    // AT-F13: hand the menu back (there is no ancestor filter to unwind now)
    setMenuBehind(false);

    profileUI.updateMenuStats();
  });

  // ── Mystic Arts talent tree (AT-L8 / AT-F10) ──────────────────────────────
  const talentBranches = document.querySelectorAll('.talent-branch');

  /**
   * Paint the four Discipline branch headers from the ONE roster
   * (backend/MageClasses.js) and mark which one the mage has actually bound.
   * The tree's three headers used to be hand-written HTML naming Scholar /
   * Pyromancer / Oracle, and only Pyromancer existed anywhere else in the
   * project — so the Workshop disagreed with the profile picker (AT-L8).
   *
   * Node ids and XP costs stay in index.html: this only writes the header text,
   * the accent colour and the `bound` class, and it re-writes the text only when
   * the bound class changed, so a purchase click stays cheap.
   */
  function buildTalentTree() {
    const boundInfo = mageClassInfo(game.stats ? game.stats.mageClass : null);

    talentBranches.forEach(branch => {
      const head = branch.querySelector('.talent-branch-head');
      if (!head) return;
      const info = mageClassInfo(branch.dataset.class);

      const stale = head.dataset.class !== info.id;
      if (stale) {
        head.innerHTML =
          `<span class="talent-branch-title">The ${info.title}</span>` +
          `<span class="talent-branch-tagline">${info.tagline}</span>`;
        head.style.setProperty('--branch-accent', info.color);
        head.style.setProperty('--branch-glow', `${info.color}80`);
        head.dataset.class = info.id;
      }

      branch.classList.toggle('bound', info.id === boundInfo.id);
      branch.title = info.blurb;
    });
  }

  // ── Discipline Scrolls: the gate on class selection (owner 2026-09-26) ──
  // The Workshop is where a Discipline is actually BOUGHT. The profile picker
  // only binds what is owned here, so the two must read the same roster — this
  // is built from `classesForCharacter(selectedCharacter)`, never a hand-kept
  // list, because a second list is exactly how registration drifted to
  // Scholar/Pyromancer/Oracle once.
  const scrollShop = document.getElementById('discipline-scroll-list');
  const scrollSwitchCostEl = document.getElementById('scroll-switch-cost');

  function buildScrollShop() {
    if (!scrollShop) return;
    if (scrollSwitchCostEl) scrollSwitchCostEl.textContent = DISCIPLINE_SWITCH_COST.toLocaleString('en-US');
    scrollShop.innerHTML = '';
    classesForCharacter(game.stats.selectedCharacter).forEach((cls) => {
      const cost = scrollCostFor(cls.id);
      const owned = game.stats.ownsDiscipline(cls.id);
      const bound = game.stats.mageClass === cls.id;

      const card = document.createElement('div');
      card.className = 'scroll-shop-card';
      card.style.borderColor = cls.color;
      // The free one is not a purchase — it is the floor every account stands on.
      card.innerHTML =
        `<div class="scroll-shop-title" style="color:${cls.color};">${cls.title}</div>` +
        `<div class="scroll-shop-tagline">${cls.tagline}</div>` +
        `<div class="scroll-shop-blurb">${cls.blurb}</div>`;
      const btn = document.createElement('button');
      btn.className = 'scroll-shop-buy';
      btn.dataset.class = cls.id;
      if (bound) {
        btn.textContent = 'BOUND';
        btn.classList.add('bound');
        btn.disabled = true;
      } else if (owned) {
        btn.textContent = 'OWNED — BIND IN PROFILE';
        btn.classList.add('owned');
      } else if (cost === 0) {
        btn.textContent = 'FREE';
      } else {
        btn.textContent = `BUY SCROLL — ${cost.toLocaleString('en-US')} XP`;
        btn.classList.toggle('unaffordable', game.stats.totalXP < cost);
      }
      card.appendChild(btn);
      scrollShop.appendChild(card);
    });
  }

  scrollShop?.addEventListener('click', (e) => {
    const btn = e.target.closest('.scroll-shop-buy');
    if (!btn || btn.disabled) return;
    const id = btn.dataset.class;
    const info = mageClassInfo(id);
    if (game.stats.buyDisciplineScroll(id)) {
      game.audio.playExplosion();
      MagicalToast.show(
        `<span style="color:${info.color}; font-weight:bold;">${info.title}</span> scroll acquired.` +
        `<br><span style="font-size: 0.8em; color: var(--text-muted);">Bind it from your Discipline picker — ${info.blurb}</span>`
      );
    } else {
      MagicalToast.show(
        `Not enough Arcane XP for the ${info.title} scroll.` +
        `<br><span style="font-size: 0.8em; color: var(--text-muted);">${scrollCostFor(id).toLocaleString('en-US')} XP required.</span>`
      );
    }
    updateWorkshopUI();
    profileUI.refreshClassSelection?.();
  });

  function updateWorkshopUI() {
    buildTalentTree();
    buildScrollShop();

    workshopXp.innerText = game.stats.totalXP;
    workshopLevel.innerText = game.stats.playerLevel;

    // Update skills
    skillNodes.forEach(node => {
      const skillId = node.id.replace('skill-', '').replace('-btn', '');
      if (game.stats.hasSkill(skillId)) {
        node.classList.remove('locked');
        node.classList.add('unlocked');
      } else {
        node.classList.remove('unlocked');
        const cost = parseInt(node.dataset.cost, 10);
        if (game.stats.totalXP >= cost) {
          node.classList.remove('locked');
        } else {
          node.classList.add('locked');
        }
      }
    });
    paintSkillPrices();

    // Update wands
    wandBtns.forEach(btn => {
      if (btn.dataset.color === game.stats.wandColor) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
  }

  /**
   * The price a Workshop node SHOWS must be the price it CHARGES.
   *
   * The 2026-09-26 rebalance repriced all 12 nodes to 15,000-120,000 XP by
   * updating `data-cost` only. The visible `<span class="skill-cost">` labels
   * were static markup that nothing ever wrote to, so the Workshop advertised
   * the PRE-rebalance prices while charging the post-rebalance ones — the
   * cheapest node read "1000 XP" and cost 15,000. Those old values are kept
   * verbatim in verify-class-roster's `PRE_REBALANCE_TREE`, which is how the
   * drift was identified.
   *
   * The markup is now correct too, but a correct snapshot is still a second
   * copy: the next rebalance would move `data-cost` and leave the labels behind
   * exactly as this one did. So the label is RENDERED from the same number the
   * purchase reads (`spendXP(cost)` on the same `dataset.cost`), which makes
   * the disagreement structurally impossible rather than merely fixed.
   */
  function paintSkillPrices() {
    skillNodes.forEach(node => {
      const cost = parseInt(node.dataset.cost, 10);
      const label = node.querySelector('.skill-cost');
      if (label && Number.isFinite(cost)) {
        label.textContent = `${cost.toLocaleString('en-US')} XP`;
      }
    });
  }

  // Paint once at startup as well as on every update, so the price is right in
  // the markup a player would see if this never ran.
  paintSkillPrices();

  // Headers are static per class, so paint them once at startup (the menu is
  // hidden until then); updateWorkshopUI() only re-marks the bound branch.
  buildTalentTree();

  skillNodes.forEach(node => {
    node.addEventListener('click', () => {
      const skillId = node.id.replace('skill-', '').replace('-btn', '');
      if (game.stats.hasSkill(skillId)) return; // Already unlocked

      const cost = parseInt(node.dataset.cost, 10);
      if (game.stats.spendXP(cost)) {
        game.stats.unlockSkill(skillId);
        updateWorkshopUI();

        // Play purchase sound
        game.audio.playExplosion();
      }
    });
  });

  wandBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const color = btn.dataset.color;
      game.stats.setWandColor(color);
      updateWorkshopUI();
    });
  });

  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => renderLeaderboard(btn.dataset.category));
  });

  leaderboardDifficultyFilter.addEventListener('change', () => {
    renderLeaderboard(activeLeaderboardCategory());
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && leaderboardMenu.classList.contains('active')) {
      e.preventDefault();
      closeLeaderboard();
      return;
    }

    // Keyboard quick-start: Enter to begin from start menu
    if (e.key === 'Enter' && startMenu.classList.contains('active') && !startMenu.classList.contains('hidden') && !startMenu.classList.contains('menu-behind') && startMenu.style.filter !== 'blur(4px)') {
      const activeTag = document.activeElement ? document.activeElement.tagName : '';
      if (activeTag !== 'BUTTON' && activeTag !== 'SELECT' && activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
        e.preventDefault();
        startGame();
        return;
      }
    }

    // A notification shouldn't swallow an active run's pause or exit shortcut.
    if (e.key === 'Escape' && !game.isRunning && !scribe.isRunning) {
      const toastContainer = MagicalToast.toastContainer;
      if (toastContainer && toastContainer.children.length > 0) {
        MagicalToast.clearAll();
        return;
      }
    }

    // If the Duel Lobby is active, Escape closes it and unblurs the dashboard
    if (e.key === 'Escape' && duelLobbyMenu.classList.contains('active')) {
      closeDuelLobby();
      return;
    }

    // Toggle pause/resume during active gameplay
    if (e.key === 'Escape' && game.isRunning) {
      togglePause();
      return;
    }

    if (scribe.isRunning) {
      if (e.key === 'Escape') {
        quitPractice();
        return;
      }

      if (e.defaultPrevented || isGameplayControl(e.target)) return;
      // Stop the event from propagating to the hidden mobile input on Desktop
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.preventDefault) e.preventDefault();
      }

      scribe.handleKeyDown(e);
    }
  });

  // ── Mobile Support ────────────────────────────────────────────────────────

  function canTypeInGame() {
    return game.isRunning && !game.isPaused && !hud.classList.contains('hidden')
      && (game.gameMode !== 'duel' || !!game.onDuelCast);
  }

  function syncPlayActions() {
    const gameActive = canTypeInGame();
    const duelMode = game.gameMode === 'duel';
    gameplayActions.hidden = !gameActive;
    gameplayPauseBtn.hidden = !gameActive || duelMode;
    gameplayPauseBtn.disabled = game.isBossPhase;
    mobileNovaBtn.hidden = !gameActive;
    practiceActions.hidden = !scribe.isRunning;
    hud.inert = game.isPaused;
    if (!gameActive && !scribe.isRunning && document.activeElement === mobileInput) mobileInput.blur();
    updatePlayViewport();
  }
  game.onBossPhaseChange = syncPlayActions;

  function focusTyping() {
    if ((!canTypeInGame() && !scribe.isRunning) || document.querySelector('dialog[open]')) return;
    if (document.activeElement !== mobileInput) {
      mobileInput.value = ' ';
      // Synchronous with the tap so Safari can open its software keyboard.
      mobileInput.focus({ preventScroll: true });
    }
  }

  function updatePlayViewport() {
    if (gameplayActions.hidden) return;
    const viewport = window.visualViewport;
    const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
    const inset = Math.max(0, game.canvas.parentElement.getBoundingClientRect().bottom - bottom);
    gameplayActions.style.setProperty('--play-viewport-inset', `${inset}px`);
  }
  window.addEventListener('resize', updatePlayViewport);
  window.visualViewport?.addEventListener('resize', updatePlayViewport);
  window.visualViewport?.addEventListener('scroll', updatePlayViewport);

  document.getElementById('gameplay-type-btn').addEventListener('click', focusTyping);
  document.getElementById('scribe-type-btn').addEventListener('click', focusTyping);
  game.canvas.addEventListener('click', () => {
    if (canTypeInGame()) focusTyping();
  });
  practiceText.addEventListener('click', (e) => {
    if (scribe.isRunning && !isGameplayControl(e.target)) focusTyping();
  });

  // ── AT-M6 input-bridge hardening (2026-09-28) ────────────────────────────
  // This bridge used to derive a keystroke in this order:
  //
  //   e.inputType === 'deleteContentBackward'  ->  'Backspace'
  //   else e.data && e.data.length === 1      ->  that character
  //   else                                     ->  value.slice(-1)
  //
  // and `slice(-1)` returns the WRONG character whenever `e.data` is null or
  // multi-character. PROJECT_STATUS recorded that as "derived from reading, not
  // reproduced", which is the weakest evidence this project accepts. It is now
  // reproduced: scratch/probe-mobile-input.mjs dispatches real InputEvents with a
  // controlled inputType/data/isComposing and records the keys the game actually
  // receives. Against the shipped build it found three real defects, each of
  // which a soft keyboard genuinely does:
  //
  //   IME mid-composition   'insertCompositionText', isComposing true
  //                          -> the game received the PARTIAL character 'に'
  //   phantom space         'insertText', data null, value still just the padding
  //                          -> the game received a SPACE the player never typed
  //   paste                 'insertFromPaste', data 'hello'
  //                          -> the game received a single 'o'
  //
  // The phantom space is the serious one: a space terminates a word in this game,
  // so a spurious space completes or breaks a word and counts as a wrong
  // keystroke. Its cause is the padding trick below — soft keyboards only emit
  // `deleteContentBackward` when there is something to delete, so the field is
  // force-reset to a single space after every event. That means `value` is ' '
  // when the next event arrives, and on an event that added nothing
  // `slice(-1)` returns that padding. Hence the test below is `length > 1` and
  // not `length > 0`: exactly one character of padding is ALWAYS present, so
  // anything beyond it is a real character the player typed.
  mobileInput.addEventListener('input', (e) => {
    // 1. IME composition in progress -> dispatch NOTHING. Partial composition
    //    text is not a keystroke. The committed text arrives later with
    //    isComposing === false and is handled by the multi-character branch
    //    below, which takes the character the player actually finished. This
    //    costs an IME user one keystroke per committed word instead of typing
    //    every intermediate character, which is the best a one-character-per-
    //    event bridge can do.
    const composing = e.isComposing === true;

    // 2. A typing game must not accept pasted text. Before this, a paste was
    //    multi-character so it fell through to slice(-1) and typed the paste's
    //    LAST character — a paste of "hello" scored a keystroke for 'o'.
    const pasted = e.inputType === 'insertFromPaste';

    let char = null;
    if (!composing && !pasted) {
      if (e.inputType === 'deleteContentBackward') {
        char = 'Backspace';
      } else if (e.data && e.data.length === 1) {
        char = e.data.toLowerCase();
      } else if (e.data && e.data.length > 1) {
        // A committed composition, an autocomplete expansion, or any other
        // multi-character insert. One keystroke per event is this bridge's
        // contract, so take the character the player just completed.
        char = e.data.slice(-1).toLowerCase();
      } else if (mobileInput.value && mobileInput.value.length > 1) {
        // e.data is missing but the value GREW past the single padding space.
        // This is the case the fallback exists for, and it is now safe.
        char = mobileInput.value.slice(-1).toLowerCase();
      }
      // Anything left is an event that added nothing (data null, value still
      // exactly the padding). Dispatching here is what produced the phantom
      // space; there is nothing to type, so nothing is typed.
    }

    if (char && !game.isPaused && (game.isRunning || scribe.isRunning)) {
      const syntheticEvent = {
        key: char,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        preventDefault: () => { }
      };

      if (game.isRunning) {
        game.inputHandler.handleKeyDown(syntheticEvent);
      } else {
        scribe.handleKeyDown(syntheticEvent);
      }
    }

    // Always restore the padding, INCLUDING while idle. The old handler
    // returned before this when no run was active, so characters accumulated in
    // the field between runs and the fallback above was left with no fixed
    // reference to measure against.
    mobileInput.value = ' ';
  });

  // Mobile Ultimate Button
  const castNovaMobile = (e) => {
    if (canTypeInGame()) {
      game.combatSystem.castUltimateSpell();
      // A keyboard-activated button keeps focus for continued navigation.
      if (e.detail > 0) focusTyping();
    }
  };

  mobileNovaBtn.addEventListener('click', castNovaMobile);

});
