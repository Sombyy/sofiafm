# Moving SofiaFM to Render

Why: the room is one in-memory object shared by everyone listening. Vercel runs
many instances and load-balances between them, so listeners were being split
across several rooms — one device would show a song playing while another
showed an empty room. Render runs **one** persistent process, which is what
this design needs.

Roughly fifteen minutes.

---

## Before you start

You need a **GitHub account** and a **Render account**
(<https://dashboard.render.com/register> — the free plan is enough, and signing
in with GitHub makes step 2 one click). I cannot create either for you.

The project is now a git repository with one commit. Nothing secret is in it:
`.env.local`, `.vercel` and `data/` are all excluded.

---

## Step 1 — Push to GitHub

Create an empty repository at <https://github.com/new>. Name it `sofiafm`.
**Do not** let it add a README, .gitignore or licence — the repo must be empty.

Then, from the project folder, using the URL GitHub shows you:

```bash
git remote add origin https://github.com/YOUR-USERNAME/sofiafm.git
```

```bash
git push -u origin main
```

Make it **private** if you would rather not have the code public. Render can
deploy from private repositories on the free plan.

---

## Step 2 — Create the service

1. <https://dashboard.render.com> → **New** → **Web Service**
2. Connect your GitHub account and pick the `sofiafm` repository
3. Render reads `render.yaml` and fills in the build command, start command,
   Node version and health check by itself — leave them alone
4. Confirm the plan says **Free**
5. **Create Web Service**

The first build takes a few minutes. You get a URL like
`https://sofiafm.onrender.com`.

---

## Step 3 — Add the keys

Render will have asked for four values as it created the service, because
`render.yaml` marks them `sync: false` so no secret is ever committed. If you
skipped them, add them under **Environment** on the service:

| Name | Value |
| --- | --- |
| `YOUTUBE_API_KEY` | your Google API key |
| `SPOTIFY_CLIENT_ID` | Spotify client id |
| `NEXT_PUBLIC_SPOTIFY_CLIENT_ID` | the same client id again |
| `SPOTIFY_CLIENT_SECRET` | Spotify client secret |

`NEXT_PUBLIC_SPOTIFY_CLIENT_ID` is compiled into the browser bundle, so
changing it needs a rebuild — **Manual Deploy** → **Clear build cache & deploy**.

Leave `NEXT_PUBLIC_SPOTIFY_REDIRECT_URI` unset. The server works the redirect
out from the request it receives, so it stays correct on every host.

---

## Step 4 — Tell Spotify about the new address

<https://developer.spotify.com/dashboard> → your app → **Settings** →
**Redirect URIs** → add:

```
https://sofiafm.onrender.com/callback
```

Keep `http://127.0.0.1:3000/callback` so local development still works.

---

## Step 5 — Check the sync is actually fixed

```bash
curl -s https://sofiafm.onrender.com/api/status
```

Then the real test — open it on two devices, start a song on one, and confirm
the other picks it up within a second or so. That is the bug this move exists
to fix, so it is worth doing properly rather than trusting the status endpoint.

---

## Two things to know about the free plan

**It sleeps after 15 minutes of no traffic.** The next visitor waits roughly
fifty seconds while it wakes. Fine for listening with friends, since it stays
awake for as long as anyone is connected. $7/month removes it.

**The disk is wiped when it sleeps or redeploys.** `data/ratings.json` and
`data/history.json` survive while the instance is up — far better than Vercel,
where they never survived a single request — but they are not durable. For that
you need somewhere that is not the instance's own disk: a free Neon Postgres,
Turso or Upstash Redis. `lib/store.ts` is deliberately two methods, `all()` and
`append()`, so only that file changes. Ask when you want it.

---

## Never run two instances

`render.yaml` pins this to one web service on purpose. Scaling to two gives you
two rooms — exactly the bug you just left Vercel to escape. If you ever need
more than one instance, the room has to move to Redis first; the note at the
top of `lib/room/state.ts` says the same thing.

Spotify sign-in used to depend on this too — the PKCE verifier was held in
memory between `begin` and `exchange`, so across two instances the second
request found nothing and every sign-in died with *"That sign-in link has
expired"*. The verifier now travels in an httpOnly cookie, so sign-in works on
any number of instances. The room does not, and still pins this to one.

---

## Retiring the Vercel deployment

Nothing breaks if you leave it up, but it will keep showing the split-room bug
to anyone with the old link. When you are happy with Render:

<https://vercel.com/dashboard> → `sofiafm` → **Settings** → **Delete Project**.

Delete the two malformed environment variables there either way — they are
named after your credentials, and variable names are not secret.
