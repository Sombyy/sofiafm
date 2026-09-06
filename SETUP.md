# SofiaFM — full setup walkthrough ♥

Everything here is optional except **Part 1**, and Part 1 is the one that turns
30-second previews into **full-length songs**.

There is a guided command that does all the file editing and checks every key
against the live API before saving it:

```bash
npm run setup
```

Run that and follow the prompts. The rest of this document is the same thing
written out, plus what to do when something goes wrong.

---

## Why a key is needed at all (30 seconds of context)

SofiaFM plays full songs through **YouTube's IFrame player**, which needs no key
— only a video ID. The key is needed purely to *find* that ID.

I tried to avoid it. Wikidata publishes YouTube video IDs as open data, and it
works: 19 of 22 test tracks resolved to the correct **official** video. But
those are official *music videos*, and record labels disable embedding on them:

- 12 chart singles tested → **12/12 blocked** (YouTube error 150)
- 3 Creative-Commons controls → **3/3 played fine**

Same browser, same code. It is a licensing restriction, not a bug.

The YouTube Data API can filter `videoEmbeddable=true`, which surfaces the
auto-generated **"Artist - Topic"** audio uploads that labels *do* allow. That is
the supported route, and it is why the key matters.

---

## Part 1 — YouTube key (free, ~3 minutes) → **FULL SONGS**

### 1.1 Open the Google Cloud Console

Go to **<https://console.cloud.google.com/>** and sign in with any Google
account. A personal Gmail is fine.

> First time here? It may ask you to accept the Terms of Service and pick a
> country. There is **no credit card required** for what we are doing.

### 1.2 Create a project

- Click the **project dropdown** in the top bar (left of the search box — it may
  say *"Select a project"*).
- Click **NEW PROJECT** (top right of the dialog).
- Name: anything, e.g. `sofiafm`. Leave Location as *No organisation*.
- Click **CREATE**, then wait a few seconds and make sure the top bar now shows
  your new project. **This matters** — the next steps apply to whichever project
  is selected.

### 1.3 Enable the YouTube Data API

- In the left sidebar (☰ if hidden): **APIs & Services → Library**.
- Search for `YouTube Data API v3`.
- Click the result, then click the blue **ENABLE** button.
- Wait for it to finish. Enabling can take up to a minute to propagate.

> This is the step people skip. A key created without it looks perfectly valid
> and then fails with *"YouTube Data API v3 has not been used in project…"*.

### 1.4 Create the key

- Left sidebar: **APIs & Services → Credentials**.
- Top of the page: **+ CREATE CREDENTIALS → API key**.
- A dialog shows your key. It starts with `AIza`. Click the copy icon.
- Click **CLOSE**.

### 1.5 (Recommended) Leave restrictions off for local use

If you clicked *Edit API key*:

- **Application restrictions** → set to **None** while running locally.
  `http://127.0.0.1:3000` is not a valid HTTP-referrer restriction and will
  cause `ipRefererBlocked` errors.
- **API restrictions** → *Restrict key* → tick only **YouTube Data API v3**.
  This is the safe one to enable.

### 1.6 Give it to SofiaFM

```bash
npm run setup
```

Paste the key when asked. It will check it against the real API and tell you
immediately whether it works. Or do it in one line:

```bash
npm run setup -- --youtube AIzaYOUR_KEY_HERE
```

Or edit `.env.local` by hand and set:

```
YOUTUBE_API_KEY=AIzaYOUR_KEY_HERE
```

### 1.7 Restart and confirm

```bash
# Ctrl+C to stop the running server, then:
npm run dev
```

Open <http://127.0.0.1:3000>. The status bar at the bottom should now read
**`FULL TRACKS`** instead of `30s PREVIEWS`, and `YOUTUBE+` instead of
`YOUTUBE-`.

### About the quota

`search.list` costs **100 units** against a default **10,000 per day** — roughly
**100 new songs per day** for the whole room. SofiaFM only spends quota when
someone actually puts a song on, and caches every result for 24 hours, so
repeats are free. The quota resets at **midnight Pacific Time**.

---

## Part 2 — Spotify (optional)

**What it gives you:** noticeably better matching (Spotify's popularity score is
one of the strongest ranking signals), official open links, and — with a Premium
account — the option to make Spotify *your personal* audio source while staying
in sync with the room.

**What it does not do:** Spotify is deliberately never the *room's* source. Its
Web Playback SDK only works for Premium accounts, so choosing it for everyone
would leave every free listener in silence.

### 2.1 Create an app

- Go to **<https://developer.spotify.com/dashboard>** and log in.
- Click **Create app**.
- **App name:** `SofiaFM` · **App description:** anything.
- **Redirect URI:** paste this **exactly**, then click **Add**:

  ```
  http://127.0.0.1:3000/callback
  ```

  > Spotify **rejects `localhost`** for apps created since 2025. It must be
  > `127.0.0.1`. If you deploy somewhere else, add that origin too.

- **Which API/SDKs are you planning to use?** tick **Web API** and
  **Web Playback SDK**.
- Accept the terms → **Save**.

### 2.2 Copy the credentials

- On the app page click **Settings**.
- Copy the **Client ID**.
- Click **View client secret** and copy that too.

### 2.3 Give them to SofiaFM

```bash
npm run setup
```

…and paste both when prompted, or:

```bash
npm run setup -- --spotify-id YOUR_ID --spotify-secret YOUR_SECRET
```

The setup script writes the Client ID to **both** `SPOTIFY_CLIENT_ID` and
`NEXT_PUBLIC_SPOTIFY_CLIENT_ID` — the browser needs it to start the sign-in, and
a Client ID is a public identifier by design. **The secret stays server-side.**

### 2.4 Connecting your account (only for Premium playback)

In the app: press **S** → **CONNECT SPOTIFY**. You will be sent to Spotify,
asked to authorise, and returned. Settings will then show your name and whether
the account is **PREMIUM** or **FREE**.

---

## Part 3 — Semantic search (optional)

**What it gives you:** queries that need world knowledge, like
*"that song from stranger things with kate bush"* or
*"the one that goes im blinded by the lights"*. Without it, typos, partial
titles and artist+title all still work through the built-in parser — it is only
cultural references and lyric fragments that need a model.

- Get a key at **<https://console.anthropic.com/settings/keys>** (requires
  credits on the account).
- Then:

```bash
npm run setup -- --anthropic sk-ant-YOUR_KEY
```

The model never produces the answer: its guesses are re-searched against the
real catalogues, so it cannot invent a song that does not exist.

---

## Troubleshooting

Run this any time to re-check what is saved:

```bash
npm run setup:check
```

| What you see | What it means | Fix |
|---|---|---|
| `That key was rejected as invalid` | Typo, or extra whitespace | Re-copy from Credentials. It starts with `AIza` |
| `YouTube Data API v3 is not enabled` | Key created, API not switched on | APIs & Services → Library → enable it → wait 1 min |
| `restrictions block this request` | Key has an HTTP-referrer restriction | Credentials → your key → Application restrictions → **None** |
| `quota already spent today` | 10,000 units used | Resets midnight Pacific. Previews still work meanwhile |
| Status bar still says `30s PREVIEWS` | Server not restarted | Ctrl+C, `npm run dev` |
| `Invalid client` (Spotify) | ID and secret from different apps | Re-copy both from the same app's Settings |
| `INVALID_CLIENT: Invalid redirect URI` | Redirect URI mismatch | Must be exactly `http://127.0.0.1:3000/callback` |
| Song plays as preview despite a key | That specific track had no embeddable upload | Expected occasionally; the room falls back automatically |
| Nothing plays at all | Browser blocked autoplay | Press **TUNE IN** |

### Checking it end to end

```bash
npm run dev          # terminal 1
npm run test:search  # terminal 2 — prints what each query resolved to
```

Look for `♥ FULL` rather than `· 30s` in the output.

---

## Sharing the room with other people

The whole point is that everyone hears the same thing. On the same Wi-Fi:

1. Find your machine's local IP — on Windows run `ipconfig` and look for
   *IPv4 Address*, e.g. `192.168.1.42`.
2. Start the server so it listens on all interfaces:

   ```bash
   npx next dev -H 0.0.0.0 -p 3000
   ```

3. Others open `http://192.168.1.42:3000` and press **TUNE IN**.

> Spotify sign-in will not work from that address unless you also add
> `http://192.168.1.42:3000/callback` to the app's Redirect URIs. Everything
> else — search, sync, queue, reactions — works fine.

For the public internet you would deploy it (Vercel, Fly, a VPS) and set the
same environment variables there. Note that room state lives in memory per
server instance, so run a **single** instance, or move `lib/room/state.ts` onto
Redis first.

---

## What is stored where

| Thing | Where | Notes |
|---|---|---|
| API keys | `.env.local` on your machine | Never committed (`.gitignore`), never sent to the browser |
| Spotify refresh token | httpOnly cookie | JavaScript cannot read it |
| Room state (song, queue) | Server memory | Cleared on restart |
| Your volume, theme | Your browser | Never shared |
| Search history | Your browser, **off by default** | Turn on in Settings → Privacy |
