# ArcaneTyper

> A typing game staged as wizardry — defend an enchanted library from word
> waves, grow your mage, and duel other typists in real time.

**Play now:** [arcane-typer.vercel.app](https://arcane-typer.vercel.app)

## Game modes

- **Arcane Defense (Survival)** — words spawn as incoming threats; type them
  down before they breach your barriers. Score, combo multipliers and mana
  for a Nova spell are all in play.
- **The Scribe's Trial (Practice)** — pure typing measurement: WPM, raw WPM,
  accuracy and consistency, with a WPM-over-time graph at the end. Word and
  timed variants.
- **The Arena (Duels)** — real-time mage duels. Host a room, share the
  6-digit code, and race an opponent's live score/WPM/barriers on a 90-second
  clock.

## Depth

- **The Workshop** — spend XP in three talent trees (Scholar, Pyromancer,
  Oracle) and equip wand styles.
- **Hall of Fame** — per-difficulty leaderboards across score, speed and
  accuracy boards.
- **Trophy Room** — unlockable achievements and mage titles.
- **Spellbooks** — two word packs: Classic (English) and Incantation
  (coding terms).
- Difficulty ladder from Novice to Cataclysm, plus Chaos (scrambled) and
  Blind (hidden text) modifiers.

## Tech

| Layer      | Choice                                            |
|------------|---------------------------------------------------|
| Frontend   | JavaScript SPA built with Vite                    |
| Backend    | Supabase — accounts, scores, duels                |
| Charts     | Canvas                                            |

## Run locally

Prerequisite: Node.js `^20.19.0 || >=22.12.0`. A Supabase project is
optional for guest play and required for cloud accounts.

```bash
git clone https://github.com/IbemCabahug/ArcaneTyper
cd ArcaneTyper
cp .env.example .env
npm ci --prefix frontend
npm run dev
```

Open the local URL printed by Vite. Choose **Quick Play · 30s practice**
or **Play as Guest** to play without cloud configuration. On PowerShell,
use `Copy-Item .env.example .env` in place of `cp` if preferred.

### Configuration

For cloud sign-in and registration, set these public values in the repository
root `.env` file:

| Variable                 | Description                              |
|--------------------------|------------------------------------------|
| `VITE_SUPABASE_URL`      | Your Supabase project URL               |
| `VITE_SUPABASE_ANON_KEY` | Your Supabase anonymous (public) key    |
| `VITE_TURNSTILE_SITE_KEY` | Your Cloudflare Turnstile public site key |

Enable CAPTCHA protection in Supabase Auth with the matching Turnstile secret.
Keep the secret in the Supabase dashboard, not in the Vite environment file.
Restart the dev server after changing environment values.

## Building for production

```bash
npm run build    # outputs to frontend/dist/
npm run preview  # serve the build locally
```
