/**
 * The PKCE handshake's cookie half.
 *
 * `takeVerifier` is the CSRF gate for Spotify sign-in: it is the only thing
 * standing between a forged `/callback?code=…&state=…` and a completed
 * exchange. Worth pinning down, because every one of these cases fails open if
 * the comparison is written slightly wrong.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  beginAuth,
  pkceCookieName,
  takeVerifier,
  PKCE_COOKIE_MAX_AGE,
} from '../services/spotify/session';

const base64Url = (b: Buffer): string =>
  b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

test('a fresh sign-in round-trips', () => {
  const { state, cookieValue } = beginAuth();
  assert.equal(typeof takeVerifier(cookieValue, state), 'string');
});

test('the challenge is the S256 hash of the verifier it hands out', () => {
  const { state, challenge, cookieValue } = beginAuth();
  const verifier = takeVerifier(cookieValue, state);
  assert.ok(verifier);
  // Spotify recomputes exactly this; if it disagrees the exchange is rejected.
  assert.equal(challenge, base64Url(createHash('sha256').update(verifier).digest()));
});

test('every sign-in gets its own state and verifier', () => {
  const a = beginAuth();
  const b = beginAuth();
  assert.notEqual(a.state, b.state);
  assert.notEqual(a.cookieValue, b.cookieValue);
});

test('a state that does not match the cookie is refused', () => {
  const { cookieValue } = beginAuth();
  const attacker = beginAuth();
  // The forged callback carries a state the victim's cookie never agreed to.
  assert.equal(takeVerifier(cookieValue, attacker.state), null);
});

test('a cookie from another sign-in cannot redeem this state', () => {
  const victim = beginAuth();
  const other = beginAuth();
  assert.equal(takeVerifier(other.cookieValue, victim.state), null);
});

test('no cookie means no exchange', () => {
  const { state } = beginAuth();
  assert.equal(takeVerifier(undefined, state), null);
  assert.equal(takeVerifier('', state), null);
});

test('an empty state is refused even against a real cookie', () => {
  const { cookieValue } = beginAuth();
  assert.equal(takeVerifier(cookieValue, ''), null);
});

test('malformed cookies are refused rather than parsed optimistically', () => {
  const { state } = beginAuth();
  for (const junk of [
    'nonsense',
    `${state}.`,
    `${state}.verifier`,
    `.verifier.${Date.now()}`,
    `${state}..${Date.now()}`,
    `${state}.verifier.notanumber`,
    `${state}.verifier.${Date.now()}.extra`,
  ]) {
    assert.equal(takeVerifier(junk, state), null, `accepted: ${junk}`);
  }
});

test('an expired sign-in is refused', () => {
  const now = Date.now();
  const { state, cookieValue } = beginAuth(now);
  const ttl = PKCE_COOKIE_MAX_AGE * 1000;
  assert.ok(takeVerifier(cookieValue, state, now + ttl - 1000));
  assert.equal(takeVerifier(cookieValue, state, now + ttl + 1000), null);
});

test('a cookie issued in the future is refused', () => {
  const now = Date.now();
  const { state, cookieValue } = beginAuth(now);
  // Small skew is tolerated; a wildly future timestamp is not.
  assert.ok(takeVerifier(cookieValue, state, now - 30_000));
  assert.equal(takeVerifier(cookieValue, state, now - 10 * 60_000), null);
});

test('__Host- is used only where it is legal', () => {
  // The prefix requires Secure, so it cannot be used over plain http.
  assert.ok(pkceCookieName(true).startsWith('__Host-'));
  assert.ok(!pkceCookieName(false).startsWith('__Host-'));
});
