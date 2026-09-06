#!/usr/bin/env node
/**
 * SofiaFM guided setup.
 *
 *   npm run setup
 *
 * Paste a key, and this VALIDATES it against the live API before writing
 * anything. That matters because every common failure here looks identical from
 * inside the app — a typo, a key restricted to the wrong referrer, and "you
 * enabled the wrong API" all just produce silence. Each one gets its own
 * message instead.
 *
 * Non-interactive use:
 *   node scripts/setup.mjs --youtube AIza...
 *   node scripts/setup.mjs --spotify-id abc --spotify-secret def
 *   node scripts/setup.mjs --anthropic sk-ant-...
 *   node scripts/setup.mjs --check          (validate what is already saved)
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const ROOT = process.cwd();
const ENV_PATH = path.join(ROOT, '.env.local');
const EXAMPLE_PATH = path.join(ROOT, '.env.example');

const C = {
  reset: '[0m',
  dim: '[2m',
  bold: '[1m',
  pink: '[38;5;205m',
  green: '[32m',
  red: '[31m',
  yellow: '[33m',
};

const say = (s = '') => console.log(s);
const ok = (s) => say(`  ${C.green}✓${C.reset} ${s}`);
const bad = (s) => say(`  ${C.red}✗${C.reset} ${s}`);
const warn = (s) => say(`  ${C.yellow}!${C.reset} ${s}`);
const dim = (s) => say(`  ${C.dim}${s}${C.reset}`);

/* ────────────────────────────  .env.local I/O  ─────────────────────────── */

function readEnvFile() {
  if (fs.existsSync(ENV_PATH)) return fs.readFileSync(ENV_PATH, 'utf8');
  if (fs.existsSync(EXAMPLE_PATH)) {
    const seeded = fs.readFileSync(EXAMPLE_PATH, 'utf8');
    fs.writeFileSync(ENV_PATH, seeded);
    say(`  ${C.dim}created .env.local from .env.example${C.reset}`);
    return seeded;
  }
  return '';
}

function getValue(text, key) {
  const match = new RegExp(`^${key}=(.*)$`, 'm').exec(text);
  return match?.[1]?.trim() ?? '';
}

/** Set a key in-place, preserving comments, order and every other value. */
function setValue(text, key, value) {
  const line = `${key}=${value}`;
  if (new RegExp(`^${key}=.*$`, 'm').test(text)) {
    return text.replace(new RegExp(`^${key}=.*$`, 'm'), line);
  }
  return `${text.replace(/\n*$/, '')}\n${line}\n`;
}

/* ─────────────────────────────  validation  ────────────────────────────── */

async function validateYouTube(key) {
  // videos.list costs 1 quota unit and proves key + API-enabled + restrictions.
  const probe =
    `https://www.googleapis.com/youtube/v3/videos` +
    `?part=id&id=jNQXAC9IVRw&key=${encodeURIComponent(key)}`;

  let res;
  try {
    res = await fetch(probe);
  } catch {
    return { valid: false, why: 'Could not reach googleapis.com. Check your connection.' };
  }

  const body = await res.json().catch(() => ({}));

  if (res.ok && Array.isArray(body.items)) {
    // Now prove the operation we actually depend on. Costs 100 units, once.
    const search =
      `https://www.googleapis.com/youtube/v3/search` +
      `?part=snippet&type=video&maxResults=1&videoEmbeddable=true` +
      `&q=${encodeURIComponent('a-ha take on me')}&key=${encodeURIComponent(key)}`;
    const sres = await fetch(search).catch(() => null);
    const sbody = sres ? await sres.json().catch(() => ({})) : {};

    if (sres?.ok && Array.isArray(sbody.items) && sbody.items.length > 0) {
      return { valid: true, sample: sbody.items[0]?.snippet?.title ?? '' };
    }
    const reason = sbody?.error?.errors?.[0]?.reason ?? '';
    // YouTube reports an exhausted daily allowance as BOTH quotaExceeded and
    // rateLimitExceeded. Either one means the key is fine and the day is spent.
    if (/quota|rateLimit|dailyLimit/i.test(reason)) {
      return {
        valid: true,
        quotaSpent: true,
        why: 'Key works, but the daily search quota is already spent. It resets at midnight Pacific.',
      };
    }
    return { valid: false, why: `search.list was refused (${reason || sres?.status}).` };
  }

  const reason = body?.error?.errors?.[0]?.reason ?? '';
  const message = body?.error?.message ?? '';

  if (/API key not valid|keyInvalid|badRequest/i.test(reason + message)) {
    return {
      valid: false,
      why: 'That key was rejected as invalid.',
      fix: 'Re-copy it from Credentials — it should start with "AIza" and have no spaces.',
    };
  }
  if (/accessNotConfigured|has not been used|is disabled/i.test(reason + message)) {
    return {
      valid: false,
      why: 'The key is real, but YouTube Data API v3 is not enabled on that project.',
      fix: 'APIs & Services → Library → "YouTube Data API v3" → ENABLE, then wait ~1 minute.',
    };
  }
  if (/ipRefererBlocked|referer|restricted/i.test(reason + message)) {
    return {
      valid: false,
      why: 'The key exists but its restrictions block this request.',
      fix: 'Credentials → your key → Application restrictions → set to "None" for local use.',
    };
  }
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/i.test(reason)) {
    return { valid: true, quotaSpent: true, why: 'Key works; quota already spent today.' };
  }
  return { valid: false, why: message || `Unexpected response (HTTP ${res.status}).` };
}

async function validateSpotify(id, secret) {
  const basic = Buffer.from(`${id}:${secret}`).toString('base64');
  let res;
  try {
    res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
  } catch {
    return { valid: false, why: 'Could not reach accounts.spotify.com.' };
  }
  const body = await res.json().catch(() => ({}));
  if (res.ok && body.access_token) return { valid: true };
  return {
    valid: false,
    why: body.error_description || body.error || `HTTP ${res.status}`,
    fix: 'Check the Client ID and Secret are from the same app in the Spotify dashboard.',
  };
}

async function validateAnthropic(key) {
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: 4,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    });
  } catch {
    return { valid: false, why: 'Could not reach api.anthropic.com.' };
  }
  if (res.ok) return { valid: true };
  const body = await res.json().catch(() => ({}));
  const message = body?.error?.message ?? `HTTP ${res.status}`;
  if (res.status === 401) {
    return { valid: false, why: 'That API key was rejected.', fix: 'Copy it again from console.anthropic.com → API keys.' };
  }
  if (res.status === 400 && /model/i.test(message)) {
    // Key is fine; the model name just is not available to this account.
    return { valid: true, note: 'Key works. Set ANTHROPIC_MODEL to a model your account can use.' };
  }
  return { valid: false, why: message };
}

/* ──────────────────────────────────  UI  ───────────────────────────────── */

function banner() {
  say();
  say(`${C.pink}${C.bold}  SofiaFM setup  ♥${C.reset}`);
  say(`${C.dim}  Validates each key against the live API before saving it.${C.reset}`);
  say();
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a.startsWith('--') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      out[a.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

async function main() {
  banner();
  const args = parseArgs(process.argv.slice(2));
  let env = readEnvFile();
  let changed = false;

  const interactive = stdin.isTTY && !args.check && Object.keys(args).length === 0;
  const rl = interactive ? readline.createInterface({ input: stdin, output: stdout }) : null;

  /* ── YouTube ─────────────────────────────────────────────────────────── */
  say(`${C.bold}1. YouTube Data API v3${C.reset}  ${C.dim}— unlocks FULL-LENGTH songs${C.reset}`);

  let ytKey = args.youtube ?? getValue(env, 'YOUTUBE_API_KEY');

  if (!ytKey && rl) {
    say();
    dim('Get one free (about 3 minutes):');
    dim('  1. https://console.cloud.google.com/  → create any project');
    dim('  2. APIs & Services → Library → "YouTube Data API v3" → ENABLE');
    dim('  3. APIs & Services → Credentials → Create credentials → API key');
    say();
    const answer = await rl.question(
      `  Paste your YouTube API key ${C.dim}(or press Enter to skip)${C.reset}: `,
    );
    ytKey = answer.trim();
  }

  if (ytKey) {
    process.stdout.write('  checking against the live API… ');
    const result = await validateYouTube(ytKey);
    say();
    if (result.valid) {
      ok(`YouTube key works${result.sample ? ` — found "${result.sample}"` : ''}`);
      if (result.quotaSpent) warn(result.why);
      env = setValue(env, 'YOUTUBE_API_KEY', ytKey);
      changed = true;
    } else {
      bad(result.why);
      if (result.fix) dim(`↳ ${result.fix}`);
      dim('Not saved. Fix the above and run `npm run setup` again.');
    }
  } else {
    dim('skipped — the room will keep sharing 30-second previews');
  }

  /* ── Spotify ─────────────────────────────────────────────────────────── */
  say();
  say(`${C.bold}2. Spotify${C.reset}  ${C.dim}— better matching, open links, Premium playback${C.reset}`);

  let spId = args['spotify-id'] ?? getValue(env, 'SPOTIFY_CLIENT_ID');
  let spSecret = args['spotify-secret'] ?? getValue(env, 'SPOTIFY_CLIENT_SECRET');

  if ((!spId || !spSecret) && rl) {
    say();
    dim('From https://developer.spotify.com/dashboard → Create app.');
    dim('Add this EXACT redirect URI (Spotify rejects "localhost"):');
    dim('  http://127.0.0.1:3000/callback');
    say();
    spId = (await rl.question(`  Spotify Client ID ${C.dim}(Enter to skip)${C.reset}: `)).trim();
    if (spId) {
      spSecret = (await rl.question('  Spotify Client Secret: ')).trim();
    }
  }

  if (spId && spSecret) {
    process.stdout.write('  checking… ');
    const result = await validateSpotify(spId, spSecret);
    say();
    if (result.valid) {
      ok('Spotify credentials work');
      env = setValue(env, 'SPOTIFY_CLIENT_ID', spId);
      env = setValue(env, 'SPOTIFY_CLIENT_SECRET', spSecret);
      // The browser needs the client id to start the PKCE sign-in. It is a
      // public identifier by design; the secret never leaves the server.
      env = setValue(env, 'NEXT_PUBLIC_SPOTIFY_CLIENT_ID', spId);
      changed = true;
    } else {
      bad(result.why);
      if (result.fix) dim(`↳ ${result.fix}`);
    }
  } else {
    dim('skipped — Spotify will show as links only');
  }

  /* ── Anthropic ───────────────────────────────────────────────────────── */
  say();
  say(`${C.bold}3. Semantic search${C.reset}  ${C.dim}— understands "that song from stranger things"${C.reset}`);

  let aiKey = args.anthropic ?? getValue(env, 'ANTHROPIC_API_KEY');
  if (!aiKey && rl) {
    say();
    dim('From https://console.anthropic.com/settings/keys');
    say();
    aiKey = (await rl.question(`  Anthropic API key ${C.dim}(Enter to skip)${C.reset}: `)).trim();
  }

  if (aiKey) {
    process.stdout.write('  checking… ');
    const result = await validateAnthropic(aiKey);
    say();
    if (result.valid) {
      ok('Anthropic key works');
      if (result.note) warn(result.note);
      env = setValue(env, 'ANTHROPIC_API_KEY', aiKey);
      env = setValue(env, 'AI_PROVIDER', 'anthropic');
      changed = true;
    } else {
      bad(result.why);
      if (result.fix) dim(`↳ ${result.fix}`);
    }
  } else {
    dim('skipped — the heuristic parser still handles typos and artist+title');
  }

  await rl?.close();

  /* ── save + summary ──────────────────────────────────────────────────── */
  if (changed) {
    fs.writeFileSync(ENV_PATH, env);
    say();
    ok(`saved to ${C.bold}.env.local${C.reset}`);
  }

  say();
  say(`${C.bold}  What you have now${C.reset}`);
  const finalYt = getValue(env, 'YOUTUBE_API_KEY');
  const finalSp = getValue(env, 'SPOTIFY_CLIENT_ID') && getValue(env, 'SPOTIFY_CLIENT_SECRET');
  const finalAi = getValue(env, 'ANTHROPIC_API_KEY');

  say(`  ${finalYt ? C.green + '♥' : C.dim + '♡'}${C.reset} full-length songs        ${finalYt ? '' : C.dim + '(30s previews without a YouTube key)' + C.reset}`);
  say(`  ${finalSp ? C.green + '♥' : C.dim + '♡'}${C.reset} spotify metadata         ${finalSp ? '' : C.dim + '(links only)' + C.reset}`);
  say(`  ${finalAi ? C.green + '♥' : C.dim + '♡'}${C.reset} natural-language search  ${finalAi ? '' : C.dim + '(heuristics only)' + C.reset}`);
  say(`  ${C.green}♥${C.reset} search, sync room, previews, reactions  ${C.dim}(always on)${C.reset}`);

  say();
  say(`  ${C.bold}Next:${C.reset} stop the server (Ctrl+C) and run ${C.pink}npm run dev${C.reset}`);
  say(`  ${C.dim}then open ${C.reset}${C.pink}http://localhost:3000${C.reset}`);
  say(`  ${C.dim}(use localhost, NOT 127.0.0.1 — YouTube blocks music embeds there)${C.reset}`);
  say();
}

main().catch((error) => {
  bad(String(error?.message ?? error));
  process.exit(1);
});
