# Deploying SofiaFM to Vercel

A walkthrough, start to finish. About fifteen minutes, most of it waiting.

Run every command from the project folder:

```
C:\Users\ronen\Documents\website player
```

---

## Before you start

**You need a Vercel account.** Sign up at <https://vercel.com/signup> — the
Hobby plan is free and enough for this. Signing in with GitHub is the least
friction. I cannot create this for you; you have to do it yourself.

**You do not need git.** The Vercel CLI uploads the folder directly. This
project is not a git repo and that is fine.

**You do not need the API keys to deploy.** The build succeeds without any of
them — they are read at runtime, not build time. Without keys the app still
searches (iTunes and Deezer need no credentials) and still plays 30-second
previews. Keys unlock full-length playback; add them in step 5.

---

## Step 1 — Check the build works locally

```bash
npm run build
```

Expect `✓ Compiled successfully` and a route table. If this fails, the deploy
will fail the same way, so fix it here where the feedback is faster.

The build runs TypeScript but not ESLint — Next 16 dropped the built-in lint
step. Lint is a separate command, and a lint failure will not stop a deploy:

```bash
npm run lint
```

This builds into `.next-build`, deliberately, so it cannot disturb a running
dev server. On Vercel it builds into `.next` instead — the script detects the
build server and skips the redirect. Nothing to configure.

---

## Step 2 — Log in

```bash
npx vercel login
```

Pick your sign-in method. A browser opens; approve it there and return to the
terminal. It should print `> Success! GitHub authentication complete`.

---

## Step 3 — Link the project

```bash
npx vercel
```

This is the *preview* deploy — it creates the project and gives you a test URL.
It asks a handful of questions:

| Prompt | Answer |
| --- | --- |
| Set up and deploy …? | **y** |
| Which scope should contain your project? | your own name |
| Link to existing project? | **n** |
| What's your project's name? | **sofiafm** |
| In which directory is your code located? | **./** (press enter) |
| Want to modify these settings? | **n** |

Say **no** to modifying build settings. Vercel detects Next.js on its own and
its defaults are correct here.

> **Answer `n` to "Link to existing project?"** Answering `y` attaches this
> folder to a project you already own, and every later `npx vercel` silently
> deploys SofiaFM over *that* one instead. See *Unlinking the wrong project*
> below if it has already happened.

When it finishes you get a preview URL like
`https://sofiafm-abc123.vercel.app`. Open it. The interface should come up and
search should work — playback will be previews only until step 5.

---

## Step 4 — Deploy to production

```bash
npx vercel --prod
```

This publishes to **https://sofiafm.vercel.app** — that name was unclaimed when
this was written. If it is taken by the time you run it, Vercel will say so and
you can pick another in the dashboard under *Settings → Domains*.

---

## Step 5 — Add your API keys

Without these the app works but plays previews only.

Open **<https://vercel.com/dashboard>** → your `sofiafm` project → **Settings**
→ **Environment Variables**, and add each of these with the value from your
local `.env.local`:

| Name | What it unlocks | Required? |
| --- | --- | --- |
| `YOUTUBE_API_KEY` | full-length playback for everyone | strongly recommended |
| `SPOTIFY_CLIENT_ID` | Spotify catalogue in search results | optional |
| `SPOTIFY_CLIENT_SECRET` | same | optional |
| `NEXT_PUBLIC_SPOTIFY_CLIENT_ID` | the in-browser Spotify player | optional |

Set each for **Production**, **Preview** and **Development**.

Or from the terminal, one at a time:

```bash
npx vercel env add YOUTUBE_API_KEY production
```

**Do not set `NEXT_PUBLIC_SPOTIFY_REDIRECT_URI`.** The server works out the
right redirect from the request it receives, so it is correct on whatever
address the app ends up at. Setting it pins it to one host and breaks sign-in
everywhere else.

`.env.local` is gitignored and is **not** uploaded. The values only exist on
Vercel once you put them there.

### Then redeploy

Environment variables are read at build time as well as runtime, so they do not
apply to a deployment that already exists:

```bash
npx vercel --prod
```

---

## Step 6 — Let Spotify sign-in work (optional)

Only needed if you want the **CONNECT SPOTIFY** button to work. Search and
playback do not depend on it.

1. Go to <https://developer.spotify.com/dashboard> and open your app
2. **Settings** → **Redirect URIs** → **Add**
3. Enter `https://sofiafm.vercel.app/callback`
4. **Save**

Keep `http://127.0.0.1:3000/callback` in the list too, or local development
stops working.

---

## Step 7 — Check it actually works

Open **https://sofiafm.vercel.app** and confirm:

- [ ] the opening animation plays and the page assembles
- [ ] search returns results — try `daft punk one more time`
- [ ] picking a result starts it playing
- [ ] the status bar at the bottom shows `YOUTUBE+` (if you added the key)
- [ ] opening the site in a second tab shows **2 listening**, and both hear the
      same moment of the same song

If search works but everything is a preview, the YouTube key did not take —
check step 5 and redeploy.

---

## What will not work, and why

> **Vercel is the wrong host for this app.** Three separate features — the
> shared room, Spotify sign-in, and ratings/history — all assume one server
> process holding state between requests. Vercel runs many interchangeable
> instances, so all three break intermittently. See RENDER.md; that move is the
> fix, and it is not optional if you want synchronised listening.

**The room splits in two.** Room state lives in `globalThis`, so each instance
serves a different room. Two devices can get two different answers to "what is
playing", and one will report an empty room.

**Spotify sign-in fails with "that sign-in link has expired".** The PKCE
verifier is stored in memory by `begin` and redeemed by `exchange` — two
requests, usually two instances, so the second finds nothing.

**Ratings and history do not persist.** They are written to
`data/ratings.json` and `data/history.json`, and serverless hosts give every
request a read-only, disposable filesystem. Ratings will appear to save and be
gone on the next request.

Everything else is unaffected: search, the shared room, playback, synchronised
listening, reactions, the animations.

Fixing it means storing them somewhere that is not the local disk — Vercel KV,
Upstash Redis, Postgres, Turso. `lib/store.ts` is deliberately a two-method
interface (`all()` and `append()`), so only that file changes. You would need to
create the store; I can write the adapter. Ask when you want it.

---

## If something goes wrong

**"Vulnerable version of Next.js detected, please update immediately"** —
Vercel refuses to deploy a Next.js release with a known security advisory
against it, and it checks before it builds, so nothing you change in the
project will get past it. The fix is to upgrade. This project is on **16.3.4**,
which is clear; if a new advisory lands later:

```bash
npm audit
```

That names the vulnerable package and the version that fixes it. Then upgrade
and re-verify before trying the deploy again:

```bash
npm install next@latest eslint-config-next@latest
```

```bash
npm audit
```

Expect `found 0 vulnerabilities`. **Stop the dev server first** — on Windows the
install fails with `EBUSY` on `next-swc.win32-x64-msvc.node` if Next is running,
because the file is locked. Then re-run `npx tsc --noEmit`, `npm test` and
`npm run build`; a major-version jump can change more than the version number.

**"No Next.js version detected"** — you ran the command outside the project
folder. `cd` into it and retry.

**Build fails on Vercel but works locally** — open the failing deployment in
the dashboard and read the build log; it names the file. Reproduce it with
`npm run build` locally.

**Site loads but search returns nothing** — the API routes are running but the
providers are unreachable, or you are rate-limited. Check
`https://sofiafm.vercel.app/api/status`, which reports each subsystem.

**Spotify sign-in fails with `INVALID_CLIENT`** — the redirect URI is not
registered. Step 6, and make sure it is exactly
`https://sofiafm.vercel.app/callback` with no trailing slash.

**A change is not showing up** — deployments are immutable. Run
`npx vercel --prod` again.

### Unlinking the wrong project

`npx vercel` keeps deploying to some other project of yours? The link is a
single file — `.vercel/project.json` — holding the project and team ids it was
bound to. Delete the folder and the binding is gone:

```bash
rm -rf .vercel      # PowerShell: Remove-Item -Recurse -Force .vercel
npx vercel
```

The next run asks the setup questions again. Answer **n** to "Link to existing
project?" and name it **sofiafm**.

Nothing is destroyed by this — it only forgets which project this folder points
at. The other project, and any deployment already made to it, are untouched.
If you did deploy SofiaFM over it by accident, roll it back in that project's
dashboard under *Deployments* → the previous one → **Promote to Production**.

---

## Updating it later

After any change:

```bash
npm run build      # catch problems locally first
npx vercel --prod  # publish
```
