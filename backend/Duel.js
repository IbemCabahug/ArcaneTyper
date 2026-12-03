/**
 * Duel.js — Manages 1v1 Mage Duel real-time state via Supabase Realtime.
 *
 * Usage:
 *   const duel = new Duel(supabase, playerName);
 *   await duel.create();               // Host: creates room, returns roomCode
 *   await duel.join(roomCode);         // Guest: joins existing room
 *   duel.broadcast({ score, wpm, barriers, status }); // Send state
 *   duel.onOpponentUpdate = (state) => { ... };
 *   duel.disconnect();
 */
export class Duel {
    constructor(supabase, playerName) {
        this.supabase = supabase;
        this.playerName = playerName || 'Anonymous Mage';
        // Use a UUID as the unique presence key — display names are not guaranteed unique
        this.presenceKey = crypto.randomUUID();
        this.roomCode = null;
        this.channel = null;
        this.isHost = false;
        this._publishesPresence = true;
        // Room lock (AT-F9): flipped by markInMatch() when a match starts;
        // join() refuses codes whose presences carry this flag.
        this.inMatch = false;
        this.character = 'wizard'; // shared-canvas mage identity (AT-F9 P2)
        this.wandColor = '#00e5ff';
        // AT-F10: this player's Discipline, published with the same presence
        // that already carries character/wand, so the arena score bar can show
        // BOTH mages' active (a skill you cannot see coming is not readable).
        this.mageClass = 'Novice';

        // Callbacks
        this.onOpponentUpdate = null;   // (opponentState) => void
        this.onOpponentAttack = null;   // (type) => void
        this.onOpponentJoined = null;   // () => void
        this.onOpponentLeft = null;     // () => void
        // AT-F19: rematch consent frames. (payload) => void
        this.onRematch = null;
    }

    /**
     * Generate a short, readable room code.
     */
    _generateCode() {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let code = '';
        for (let i = 0; i < 6; i++) {
            code += chars[Math.floor(Math.random() * chars.length)];
        }
        return code;
    }

    /**
     * HOST: Create a new Duel room and start listening for an opponent.
     * @returns {string} The generated Room Code.
     */
    async create() {
        this.isHost = true;
        this.roomCode = this._generateCode();
        await this._subscribe();
        return this.roomCode;
    }

    /**
     * GUEST: Join an existing Duel room by code.
     * @param {string} roomCode
     * Check the host's room before publishing guest presence, which starts
     * the host's countdown and locks the room.
     */
    async join(roomCode) {
        this.isHost = false;
        this.roomCode = roomCode.toUpperCase().trim();
        this._publishesPresence = false;
        await this._subscribe();

        const channel = this.channel;
        if (!channel) return { status: 'unavailable' };

        const result = await new Promise((resolve) => {
            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            };

            const onSync = () => {
                if (settled) return;
                const host = Object.values(channel.presenceState())
                    .map(presences => presences[0])
                    .find(presence => presence && presence.is_host !== false);
                if (!host) return;
                if (host.in_match) finish({ status: 'locked' });
                else finish({ status: 'joined', hostName: host.player_name || 'Unknown Mage' });
            };
            const timer = setTimeout(() => finish({ status: 'missing' }), 1500);
            channel.on('presence', { event: 'sync' }, onSync);
            onSync();
        });

        if (result.status !== 'joined') return result;
        if (this.channel !== channel) return { status: 'unavailable' };
        this._publishesPresence = true;
        const tracked = await this.refreshPresence();
        return tracked === 'ok' ? result : { status: 'unavailable' };
    }

    _removeVisibilityHandler() {
        if (this._visibilityHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', this._visibilityHandler);
        }
        this._visibilityHandler = null;
    }

    /**
     * AT-F19 rematch: announce a rematch step to the opponent.
     *
     * Separate from broadcastRace because a rematch negotiation happens AFTER
     * the race controller has been stopped, and because these frames are
     * consumed by the consent UI rather than by DuelRace.
     *
     * @param {'request'|'accept'|'decline'|'start'} action
     * @param {object} data - e.g. { roomCode } on 'start'
     */
    broadcastRematch(action, data = {}) {
        if (!this.channel) return null;
        return this.channel.send({
            type: 'broadcast',
            event: 'rematch',
            payload: { player_key: this.presenceKey, player_name: this.playerName, action, ...data }
        });
    }

    /** Mint a room code for a rematch without subscribing to it yet. */
    newRoomCode() {
        return this._generateCode();
    }

    /**
     * AT-F19 rematch: move this player onto a fresh room code, keeping the
     * existing channel callbacks (onRace/onRematch/onOpponent*) intact so the
     * re-entered match is wired exactly like the first one.
     *
     * `inMatch` is reset because the room lock (markInMatch) belongs to the
     * match that just ENDED; carrying it over would make the brand-new code
     * refuse its own challenger in join().
     *
     * @param {string} newRoomCode
     * @param {boolean} asHost - true for the player who minted the code
     */
    async rehome(newRoomCode, asHost) {
        this.isHost = !!asHost;
        this.roomCode = String(newRoomCode || '').toUpperCase().trim();
        this.inMatch = false;
        await this._subscribe();
        return this.roomCode;
    }

    /**
     * Subscribe to the Supabase Realtime channel for this room.
     */
    async _subscribe() {
        const channelName = `duel:${this.roomCode}`;

        this._removeVisibilityHandler();

        // A browser tab can be throttled in the background. Re-publish presence
        // when it becomes visible again; the peer still has to pass its normal
        // five-second leave grace, so this cannot mask a real disconnect.
        this._visibilityHandler = () => {
            if (typeof document !== 'undefined' && !document.hidden) {
                this.refreshPresence();
            }
        };
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', this._visibilityHandler);
        }

        const previousChannel = this.channel;
        const channel = this.supabase.channel(channelName, {
            config: { presence: { key: this.presenceKey } }
        });
        this.channel = channel;

        // Listen for real-time game state broadcasts
        channel.on('broadcast', { event: 'state' }, ({ payload }) => {
            if (this.channel !== channel) return;
            if (payload.player_key !== this.presenceKey && this.onOpponentUpdate) {
                this.onOpponentUpdate(payload);
            }
        });

        // Listen for attacks
        channel.on('broadcast', { event: 'attack' }, ({ payload }) => {
            if (this.channel !== channel) return;
            if (payload.player_key !== this.presenceKey && this.onOpponentAttack) {
                this.onOpponentAttack(payload.type);
            }
        });

        // AT-F9 race events (issue/claim/result/state/match_over). Local host
        // actions run directly — ignore echoes of our own payloads.
        channel.on('broadcast', { event: 'race' }, ({ payload }) => {
            if (this.channel !== channel) return;
            if (payload.player_key === this.presenceKey) return;
            if (this.onRace) this.onRace(payload);
        });

        // AT-F19 rematch negotiation (request/accept/decline/start). Local actions
        // run directly — ignore echoes of our own payloads.
        channel.on('broadcast', { event: 'rematch' }, ({ payload }) => {
            if (this.channel !== channel) return;
            if (payload.player_key === this.presenceKey) return;
            if (this.onRematch) this.onRematch(payload);
        });

        // Presence tracking: detect when opponent joins or leaves
        channel.on('presence', { event: 'join' }, ({ key }) => {
            if (this.channel !== channel) return;
            if (key !== this.presenceKey && this.onOpponentJoined) {
                this.onOpponentJoined();
            }
        });

        channel.on('presence', { event: 'leave' }, ({ key }) => {
            if (this.channel !== channel) return;
            if (key !== this.presenceKey && this.onOpponentLeft) {
                this.onOpponentLeft();
            }
        });

        await channel.subscribe(async (status) => {
            if (status === 'SUBSCRIBED' && this.channel === channel) await this.refreshPresence();
        });

        // Removing the last channel closes the socket. Keep it open while
        // a rematch subscribes to its new room.
        if (previousChannel && previousChannel !== channel) {
            await this.supabase.removeChannel(previousChannel);
        }
    }

    _presencePayload() {
        return {
            player_name: this.playerName,
            online_at: new Date().toISOString(),
            is_host: this.isHost,
            in_match: this.inMatch,
            race_ready: true,
            character: this.character,
            wand: this.wandColor,
            mage_class: this.mageClass
        };
    }

    /**
     * Re-publish the local presence after a browser visibility transition.
     * Supabase may emit a transient leave while a backgrounded tab is throttled;
     * this does not suppress a real opponent disconnect, it restores our own
     * presence state so the normal presence confirmation can observe it.
     */
    async refreshPresence() {
        if (!this.channel || !this._publishesPresence) return false;
        try {
            return await this.channel.track(this._presencePayload());
        } catch (err) {
            return false;
        }
    }

    /**
     * Publish this player's mage identity for the shared canvas (AT-F9 P2).
     * Call BEFORE create()/join() so the initial presence carries it.
     * AT-F10 adds the Discipline (optional, so older callers keep working).
     */
    setCharacter(character, wandColor, mageClass) {
        this.character = character || 'wizard';
        if (wandColor) this.wandColor = wandColor;
        if (mageClass) this.mageClass = mageClass;
    }

    /**
     * AT-F9 room lock: flag this presence as mid-match. New join() callers
     * see the flag and refuse the code; re-subscribes preserve it.
     */
    async markInMatch() {
        this.inMatch = true;
        if (this.channel) {
            await this.channel.track(this._presencePayload());
        }
    }

    /**
     * Broadcast the local player's current game state to the opponent.
     * @param {{ score: number, wpm: number, barriers: number, status: string }} payload
     */
    broadcast(payload) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'state',
            payload: { player_key: this.presenceKey, player_name: this.playerName, ...payload }
        });
    }

    /**
     * Broadcast an interactive sabotage event to the opponent.
     * @param {string} type - e.g. 'blind', 'swarm'
     */
    broadcastAttack(type) {
        if (!this.channel) return;
        this.channel.send({
            type: 'broadcast',
            event: 'attack',
            payload: { player_key: this.presenceKey, type }
        });
    }

    /**
     * AT-F9: send a race event ({ raceType, ... }) to the other player.
     * @param {string} raceType - 'issue' | 'claim' | 'result' | 'state' | 'match_over'
     * @param {object} data
     */
    broadcastRace(raceType, data = {}) {
        if (!this.channel) return null;
        return this.channel.send({
            type: 'broadcast',
            event: 'race',
            payload: { player_key: this.presenceKey, player_name: this.playerName, raceType, ...data }
        });
    }

    /**
     * Disconnect from the duel channel.
     */
    async disconnect() {
        this._removeVisibilityHandler();
        const channel = this.channel;
        this.channel = null;
        this.roomCode = null;
        if (channel && this.supabase) await this.supabase.removeChannel(channel);
    }
}
