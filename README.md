# SofiaFM ♥

A shared ASCII radio. **One room, one song, everybody at once.** Whatever anyone
puts on plays for every listener at the same second — search, queue, skip and
seek are all shared.

```
███████╗ ██████╗ ███████╗██╗ █████╗    ███████╗███╗   ███╗
██╔════╝██╔═══██╗██╔════╝██║██╔══██╗   ██╔════╝████╗ ████║
███████╗██║   ██║█████╗  ██║███████║   █████╗  ██╔████╔██║
╚════██║██║   ██║██╔══╝  ██║██╔══██║   ██╔══╝  ██║╚██╔╝██║
███████║╚██████╔╝██║     ██║██║  ██║██╗██║     ██║ ╚═╝ ██║
╚══════╝ ╚═════╝ ╚═╝     ╚═╝╚═╝  ╚═╝╚═╝╚═╝     ╚═╝     ╚═╝
```

---

## Quick start

```bash
npm install
npm run setup    # optional, guided — validates each API key before saving
npm run dev
```

**[→ SETUP.md](SETUP.md) is the full click-by-click walkthrough** for the
YouTube, Spotify and AI keys, including a troubleshooting table.

Open <http://127.0.0.1:3000>, press **TUNE IN**, and search for something. Open a
second tab (or send the link to a friend on your network) and you will both hear
the same thing at the same moment.

---

## ⚠ Full-length songs: why the YouTube key is genuinely required

Without a key SofiaFM shares **official 30-second previews**. Everyone still
hears the same clip at the same second, but it stops at 0:30.

I tried hard to avoid needing a key, and the result is worth knowing.

**The idea.** YouTube's IFrame Player needs *no* API key — only a video id. The
key is required solely to *search* for that id. Wikidata publishes video ids as
CC0 open data (property P1651), so SofiaFM looks them up there. It works: 19 of
22 test tracks resolved to a **correct official video id**, including new
releases like *Espresso* and *Anti-Hero*.

**The wall.** Those ids point at official *music videos*, and record labels
disable embedding on them. Measured in one browser:

| Videos | Result |
|---|---|
| 12 chart singles (Bohemian Rhapsody, bad guy, Africa, Blinding Lights, …) | **12/12 blocked**, YouTube error 150 |
| 3 Creative-Commons controls (Big Buck Bunny, Me at the zoo, …) | **3/3 embeddable** |

So it is a licensing restriction, not a bug and not the browser.

**Why a key fixes it.** The Data API can filter `videoEmbeddable=true`, which
surfaces the auto-generated *"Artist - Topic"* audio uploads that labels **do**
allow to be embedded. That is the supported path to full-length playback, and
there is no legitimate way around it.

The Wikidata route is still wired in as a free fallback — it wins on tracks whose
owners permit embedding — and when a video turns out to be blocked, the first
listener to hit it reports back and the whole room switches to the preview
instantly instead of everyone stalling on the same dead end.

### Getting the YouTube key (free, ~3 minutes)

1. Go to <https://console.cloud.google.com/>
2. Create a project (any name).
3. **APIs & Services → Library →** search "YouTube Data API v3" → **Enable**.
4. **APIs & Services → Credentials → Create credentials → API key**.
5. Copy the key.

Then hand it over — this checks the key against the live API before saving, and
tells you exactly what is wrong if it does not work:

```bash
npm run setup
```

or in one line:

```bash
npm run setup -- --youtube AIzaYOUR_KEY_HERE
```

Restart (`Ctrl+C`, then `npm run dev`). The status bar flips from
`30s PREVIEWS` to `FULL TRACKS`.

See **[SETUP.md](SETUP.md)** for screenshots-level detail and every failure mode.

> **Quota:** `search.list` costs 100 units against a default 10,000/day — about
> **100 songs per day** for the whole room. SofiaFM only spends quota when
> somebody actually puts a song on, and caches every resolution for 24 hours.

### Spotify (optional — better matching, and Premium playback)

From <https://developer.spotify.com/dashboard>: create an app, copy the Client ID
and Secret, and add **exactly** this Redirect URI (Spotify rejects `localhost`):

```
http://127.0.0.1:3000/callback
```

Then in `.env.local`:

```
SPOTIFY_CLIENT_ID=...
SPOTIFY_CLIENT_SECRET=...
NEXT_PUBLIC_SPOTIFY_CLIENT_ID=...same client id...
```

**Spotify is deliberately never the room's source.** Its Web Playback SDK only
works for Premium accounts, so choosing it would leave every free listener in
silence. What it does give you: much better metadata and the popularity signal
that drives ranking, official open links, and — if you connect a Premium account
— the option to make Spotify *your personal* source while staying in sync with
the room.

### Semantic search (optional)

Unlocks queries like *"that song from stranger things with kate bush"*. Get a key
at <https://console.anthropic.com/settings/keys>, then:

```
ANTHROPIC_API_KEY=sk-ant-...
```

Every variable is documented in [.env.example](.env.example). **No secret ever
reaches the browser** — they are read only inside server route handlers.

---

## How the shared room works

The server owns **what** is playing and **where** in the track everyone is.
Clients never decide those; they receive a snapshot and steer their own player to
match. That inversion is the whole trick — if clients owned position, ten
browsers would drift ten different ways within a minute.

Position is never a number that ticks. It is derived:

```
playing  ->  (now - startedAt) / 1000
paused   ->  pausedAt
```

so a listener who joins late, reloads, or closes their laptop lid computes the
correct position from a single timestamp instead of replaying history.

### Keeping clocks honest

A browser's `Date.now()` can sit seconds away from the server's. Each client
samples `/api/room/time` five times and keeps the reading with the lowest round
trip:

```
offset = serverNow - (t0 + t1) / 2
```

From then on it treats `Date.now() + offset` as server time. Measured across two
clients on one machine, positions agree to **under a millisecond**. Every two
seconds each client compares its engine's real position to the room's and
re-seeks only if it has drifted past 1.75s — small deltas are left alone, because
correcting them constantly would stutter.

### The pieces

| Endpoint | Role |
|---|---|
| `GET /api/room/stream` | SSE. Full snapshot on every change, heartbeat every 15s |
| `POST /api/room/action` | play · enqueue · pause · resume · seek · next · previous · remove · clear · react |
| `GET /api/room/time` | Clock sampling |

SSE rather than WebSockets because the traffic is entirely server→client, it
needs no extra dependency or custom server, and it reconnects by itself.

Two details that matter and are easy to get wrong:

- **The server advances the queue at end-of-track**, not whichever client notices
  first. Otherwise N clients race to skip and the queue eats several songs.
- **Departures are detected three ways** — the request's abort signal, the
  stream's `cancel()`, and a null `desiredSize`. `controller.enqueue()` does *not*
  throw on a dead socket, so a write failure is useless as a liveness signal, and
  relying on it alone leaks listeners forever.

### Shared vs. yours

| Shared with everyone | Yours alone |
|---|---|
| Current track, position, play/pause | Volume and mute |
| The queue (with who added what) | Theme, scanlines, glow |
| Skips and seeks | Search results before you pick one |
| Reactions (♥ press `H`) | Search history |

You get a throwaway handle like `ROSE-04` so the queue can show who added what.
Nothing identifies you.

### Autoplay

Browsers refuse to start audio without a gesture, which is unusually visible in a
shared room — the music is already going for everyone else while your tab sits
silent. Rather than failing quietly, SofiaFM asks for the gesture explicitly with
the **TUNE IN** screen, and tells you what is already playing behind it.

---

## The reactive interface

A `requestAnimationFrame` loop writes two CSS custom properties on `<html>`:

```
--level   0..1   smoothed loudness
--beat    0..1   an impulse that spikes on a transient and decays
```

Everything decorative reads them — frame borders brighten on transients, the
block heart swells, the title glow pulses, the heart rain thickens with the
music. Writing CSS variables rather than React state is deliberate: re-rendering
the tree sixty times a second to move a glow would be absurd.

**Where the numbers come from is stated honestly.** Real beat detection needs
real samples, which only the preview engine can provide — YouTube and Spotify
both decode inside cross-origin contexts that expose nothing. When samples exist
the status bar shows `[FFT]`; when they don't it shows `[SWAY]` and the interface
moves to a slow time-based curve instead of faking a spectrum.

---

## Keyboard

| Changes the room | | Just for you | |
|---|---|---|---|
| `ENTER` | Play highlighted result for everyone | `/` | Focus search |
| `A` | Add to the shared queue | `1`–`9` | Jump to result |
| `SPACE` | Play / pause the room | `↑` `↓` | Move through results |
| `←` `→` | Seek 5s (`SHIFT` = 30s) | `+` `-` | Your volume |
| `N` / `P` | Skip / restart | `M` | Mute yourself |
| `Q` | Shared queue | `D` | Show all candidates |
| `H` | Send a ♥ to everyone | `S` `?` `:` `ESC` | Settings · Help · Command line · Close |

---

## Search

Type a title, an artist, a misspelling, or a lyric you half remember. Several
catalogues are searched at once, every candidate is scored, and the room only
gets a song automatically when the match is confident — otherwise you get
`DID YOU MEAN?`.

Seven weighted signals, renormalised per query, then additive evidence, then
multiplicative category penalties (karaoke ×0.45 — a karaoke track can match the
title perfectly and still be categorically wrong). Two weights were calibrated
against the live APIs rather than guessed:

- **Popularity is a first-class signal (0.20).** On Deezer the canonical
  "Blinding Lights" scores 984,833 while five same-titled covers sit between
  495,126 and 660,340.
- **Provider rank was demoted (0.06).** iTunes returns Teddy Swims above The
  Weeknd for "blinding lights".

Confidence is not the score: a 0.90 top with a 0.89 runner-up is a tie, not
confidence, so margin over second place is a first-class term.

Full detail lives in [lib/search/score.ts](lib/search/score.ts).

---

## Testing

```bash
npm test          # 52 offline unit tests
npm run typecheck
npm run build
npm run test:search   # live match-quality probe (needs the dev server running)
```

### Testing the room by hand

1. Open the app in **two** browser windows (or two devices on your network).
2. Press TUNE IN on both.
3. Search and play in window A → window B starts the same song at the same point.
4. Pause in B → A pauses.
5. Queue something in B → it appears in A's queue with B's handle.
6. Press `H` in A → a heart floats up in B.
7. Close A → B's listener count drops.

An automated version of exactly that lives in
`scripts/` territory during development; the unit suite covers the pure logic.

Search quality with **zero API keys** (14/15 correct top match; the two hardest
are the documented AI cases):

```
"blinding lights"           → The Weeknd — Blinding Lights          99% AUTO
"bohemian rapsody queen"    → Queen — Bohemian Rhapsody             79% ASK
"smells like teen sprit"    → Nirvana — Smells Like Teen Spirit     97% AUTO
"take on me a-ha 1985"      → a-ha — Take On Me                    100% AUTO
"asdkjhaskdjhaksjdh"        → (no candidates)
```

---

## Project structure

```
app/
  api/room/stream     SSE — the room pushes snapshots
  api/room/action     the room's only write path
  api/room/time       clock sampling
  api/search          NDJSON streaming search (all provider secrets live here)
  api/spotify/token   PKCE exchange; refresh token in an httpOnly cookie
  api/status          capability report
components/
  Terminal.tsx        shell: view state, keyboard routing, wiring
  ascii/              Frame · Header · SearchBox · ResultList · Player ·
                      ProgressBar · Visualizer · Hearts · TuneIn · Queue ·
                      StatusBar · HelpPanel · Settings · Toast · Error · Boot
hooks/
  useRoom             SSE + clock offset + actions
  useSyncedPlayer     drives one engine to match the room
  useAudioReactive    --level / --beat at 60fps
  useSearch · useKeyboard · useSettings · useSpotifyAuth · useLocalStorage
lib/
  room/state.ts       the room: server-owned truth, in-memory
  search/             intent · aggregate · score · pipeline · personalize
  text/               normalize · similarity  (hand-written, no deps)
  player/             youtube · spotify · preview  (three PlaybackAdapters)
services/
  itunes · deezer · spotify · youtube · lyrics · ai
```

---

## Known limitations

- **Room state is in-memory and per-instance.** Perfect for one server; if you
  ever run several, back `lib/room/state.ts` with Redis. The interface is small.
- **Everyone shares one room.** There is no room-code / multi-room concept yet —
  the whole point was that everybody on the site hears the same thing.
- **YouTube quota is ~100 songs/day** on the default allowance.
- **Spotify playback needs Premium**, and is never the room's source for that
  reason.
- **Lyric search is weak without an AI key.** No free catalogue indexes lyric
  text — LRCLIB (verified against the live API) matches metadata only, so it is
  used to *confirm* a remembered line against a candidate's real lyrics rather
  than to find songs. Lyric queries therefore never auto-play without AI.
