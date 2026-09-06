# Putting SofiaFM on the internet

Two ways, depending on whether you want it up **now** or up **always**.

The name `sofiafm` was unclaimed on every free host when this was written.

---

## 1. Now — a public URL in one command

Serves straight from this machine. Nothing to sign up for.

```bash
npx localtunnel --port 3000 --subdomain sofiafm
```

That gives you **https://sofiafm.loca.lt** while the command is running. Keep
`npm run dev` (or `npm start`) running in another terminal.

First-time visitors see a localtunnel interstitial asking them to continue —
that is localtunnel's, not ours.

A no-interstitial alternative, but with a random name:

```bash
npx cloudflared tunnel --url http://localhost:3000
```

### Know what you are opening

This app has **no accounts and no authentication**, by design — it is one
shared room. Once the link is public:

- **anyone with it controls playback for everyone** — play, pause, skip, queue;
- **your YouTube API quota is theirs to spend** (100 searches/day);
- ratings and history are written to `data/*.json` **on your disk**;
- it is your home connection serving the traffic.

Fine for showing friends. Not something to post publicly and walk away from.

Stop it by pressing Ctrl-C in the tunnel terminal.

---

## 2. Always — a real deployment

From this folder — there is no git repo, and the CLI does not need one:

```bash
npx vercel login      # opens a browser; use GitHub/Google/email
npx vercel            # links the project — name it "sofiafm"
npx vercel --prod     # the real deploy
```

The first `vercel` run asks a few questions. The answers:

| Prompt | Answer |
| --- | --- |
| Set up and deploy? | **y** |
| Which scope? | your personal account |
| Link to existing project? | **n** |
| Project name | **sofiafm** |
| In which directory is your code? | **./** (just press enter) |
| Modify build settings? | **n** — it detects Next.js correctly |

Gives **https://sofiafm.vercel.app**. Cloudflare Pages (`sofiafm.pages.dev`)
and Netlify (`sofiafm.netlify.app`) were also free.

You have to run this yourself — I will not create accounts on your behalf.

### Vercel checks your Next.js version before it builds

It refuses to deploy a release with a known security advisory against it, with
`Error: Vulnerable version of Next.js detected`. That check runs before the
build, so it cannot be worked around from inside the project — the only fix is
to upgrade. This project is on Next 16, which is clear; `npm audit` will name
the fix if that ever changes. See DEPLOY.md for the full recovery.

### A build-script fix this needed

`npm run build` used to force its output into `.next-build`, so that building
never clobbered a running dev server. Vercel runs `npm run build` and then looks
in `.next` — so the deploy would have failed on a workaround that only exists to
make local life nicer. The script now skips the redirect when `CI`, `VERCEL`,
`NETLIFY` or `RENDER` is set. Nothing to do; just know it was there.

### Set these in the host's environment

Copy the values out of `.env.local`:

| Variable | Why |
| --- | --- |
| `YOUTUBE_API_KEY` | full-length playback |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | catalogue search |
| `NEXT_PUBLIC_SPOTIFY_CLIENT_ID` | the browser SDK |

Either paste them in the dashboard under **Settings → Environment Variables**,
or from the terminal:

```bash
npx vercel env add YOUTUBE_API_KEY production
```

`.env.local` is gitignored and is not uploaded — the values have to be set on
the host explicitly.

Leave `NEXT_PUBLIC_SPOTIFY_REDIRECT_URI` **unset**. The server now derives the
redirect from the request it actually received, so it is correct on whatever
host it ends up on.

### One thing that will not survive as-is

`data/ratings.json` and `data/history.json` are real files. Serverless hosts
give each request a **read-only, disposable** filesystem, so on Vercel or
Netlify ratings and history will appear to save and then vanish.

Everything else — search, the room, playback, sync — works unchanged.

To make them stick you need a store that is not the local disk (Vercel KV,
Upstash Redis, Postgres, Turso). `lib/store.ts` is deliberately a small
interface — `all()` and `append()` — so swapping the backing is a contained
change. Ask and I will do it.

The tunnel in option 1 has no such problem: it is your own disk.

---

## Spotify sign-in on a public URL

Spotify only accepts redirect URIs **registered on the app itself**, so add the
one you end up with:

1. <https://developer.spotify.com/dashboard> → your app → **Settings**
2. **Redirect URIs** → add `https://sofiafm.loca.lt/callback` (or your
   deployment's `/callback`)
3. **Save**

Keep `http://127.0.0.1:3000/callback` in the list so local development
continues to work. Search and playback work without this; only *signing in* to
Spotify needs it.
