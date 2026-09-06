'use client';

/**
 * SofiaFM — the application shell.
 *
 * The important structural change from a normal player: this component does not
 * own playback. The room does. Searching is local, but the moment you pick a
 * song it becomes everyone's song — the client posts an action, the server
 * changes the truth, and every browser (this one included) follows the snapshot
 * that comes back.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AsciiBackdrop } from '@/components/ascii/AsciiBackdrop';
import { AsciiBoot } from '@/components/ascii/AsciiBoot';
import { AsciiCommandLine, type CommandLogEntry } from '@/components/ascii/AsciiCommandLine';
import { AsciiError } from '@/components/ascii/AsciiError';
import { AsciiHeader } from '@/components/ascii/AsciiHeader';
import {
  AsciiReactionBar,
  AsciiReactionLayer,
} from '@/components/ascii/AsciiHearts';
import { AsciiHelpPanel } from '@/components/ascii/AsciiHelpPanel';
import { AsciiPlayer } from '@/components/ascii/AsciiPlayer';
import { AsciiQueue } from '@/components/ascii/AsciiQueue';
import { AsciiSideStage } from '@/components/ascii/AsciiSideStage';
import { AsciiResultList } from '@/components/ascii/AsciiResultList';
import {
  AsciiSearchBox,
  type SearchBoxHandle,
} from '@/components/ascii/AsciiSearchBox';
import { AsciiSettings } from '@/components/ascii/AsciiSettings';
import { AsciiStatusBar } from '@/components/ascii/AsciiStatusBar';
import { AsciiToastStack, useToasts } from '@/components/ascii/AsciiToast';
import { AsciiTrace } from '@/components/ascii/AsciiTrace';
import { AsciiTuneIn } from '@/components/ascii/AsciiTuneIn';
import { Frame, KeyHint, Rule } from '@/components/ascii/Frame';
import { useAudioReactive } from '@/hooks/useAudioReactive';
import { useKeyboard } from '@/hooks/useKeyboard';
import { useRatings } from '@/hooks/useRatings';
import { useRoom } from '@/hooks/useRoom';
import { useSearch } from '@/hooks/useSearch';
import { useHistoryLog } from '@/hooks/useHistoryLog';
import { useSettings } from '@/hooks/useSettings';
import { useSpotifyAuth } from '@/hooks/useSpotifyAuth';
import { useSyncedPlayer } from '@/hooks/useSyncedPlayer';
import { bar, heartRule, indexForKey, pct } from '@/lib/ascii';
import { parseCommand } from '@/lib/commands';
import type { SearchCandidate, SystemStatus, Track } from '@/types';

const CONFIDENCE_CLASS: Record<string, string> = {
  certain: 't-primary',
  high: 't-primary',
  medium: 't-warn',
  low: 't-error',
};

type Panel = 'none' | 'help' | 'queue' | 'settings';

let logId = 0;

export function Terminal(): React.JSX.Element {
  /* ── local state ───────────────────────────────────────────────────── */
  const { settings, setSetting, toggle } = useSettings();
  const { history, record } = useHistoryLog();
  const search = useSearch(history, settings.personalizeRanking);
  const spotify = useSpotifyAuth();
  const { toasts, push, dismiss } = useToasts();

  /* ── the shared room ───────────────────────────────────────────────── */
  const room = useRoom();
  // Destructured so hook dependency arrays name exactly what they use, and so
  // these are initialised before the hooks below consume them.
  const { actions: roomActions, getPosition: getRoomPosition } = room;

  const spotifyAccess = useMemo(
    () => ({
      configured: spotify.configured,
      connected: spotify.connected,
      premium: spotify.premium,
      getToken: spotify.getToken,
    }),
    [spotify.configured, spotify.connected, spotify.premium, spotify.getToken],
  );

  const player = useSyncedPlayer(
    room.snapshot,
    getRoomPosition,
    spotifyAccess,
    settings.sourcePreference,
  );

  const reactive = useAudioReactive(
    player.getSpectrum,
    player.status === 'playing',
    getRoomPosition,
  );

  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState<Panel>('none');
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandLog, setCommandLog] = useState<CommandLogEntry[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [online, setOnline] = useState(true);
  const [booted, setBooted] = useState(false);
  const [sending, setSending] = useState(false);

  const searchBoxRef = useRef<SearchBoxHandle>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const result = search.result;
  const candidates = useMemo(() => result?.candidates ?? [], [result]);
  const hasResults = candidates.length > 0;
  const anyPanelOpen = panel !== 'none' || commandOpen;

  const nowPlaying = room.snapshot?.nowPlaying ?? null;
  const roomQueue = room.snapshot?.queue ?? [];
  const paused = nowPlaying?.pausedAt !== null && nowPlaying !== null;

  const ratings = useRatings(nowPlaying?.track.id ?? null, {
    title: nowPlaying?.track.title ?? '',
    artist: nowPlaying?.track.artist ?? '',
    by: room.you || 'SOMEONE',
  });

  /* ── theme + CRT ───────────────────────────────────────────────────── */
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    root.style.setProperty('--glow-strength', settings.glow ? '' : '0');
    root.style.colorScheme = settings.theme === 'paper' ? 'light' : 'dark';
  }, [settings.theme, settings.glow]);

  useEffect(() => {
    const update = (): void => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/status')
      .then((response) => (response.ok ? response.json() : null))
      .then((data: SystemStatus | null) => {
        if (!cancelled && data) setStatus(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  /* Surface room-level failures (no playable source, rate limits) once. */
  useEffect(() => {
    if (room.lastError) push(room.lastError, 'warn');
  }, [room.lastError, push]);

  /* ── putting a song on for everybody ───────────────────────────────── */
  const putOn = useCallback(
    async (track: Track, mode: 'play' | 'queue') => {
      setSending(true);
      try {
        const ok =
          mode === 'play'
            ? await roomActions.play(track)
            : await roomActions.enqueue(track);

        if (ok) {
          push(
            mode === 'play'
              ? `♥ Now playing for everyone — ${track.title}`
              : `♡ Queued for the room — ${track.title}`,
            'ok',
          );
          record({
            query: search.query || query,
            pickedTrackId: track.id,
            pickedLabel: `${track.artist} — ${track.title}`,
          });
        }
      } finally {
        setSending(false);
      }
    },
    [push, query, record, roomActions, search.query],
  );

  const selectCandidate = useCallback(
    (index: number, mode: 'play' | 'queue' = 'play') => {
      const candidate: SearchCandidate | undefined = candidates[index];
      if (!candidate) return;
      setActiveIndex(index);
      void putOn(candidate.track, mode);
    },
    [candidates, putOn],
  );

  /* ── search ────────────────────────────────────────────────────────── */
  const runSearch = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (trimmed.length === 0) return;

      setQuery(trimmed);
      setActiveIndex(0);
      setShowAllCandidates(false);

      const outcome = await search.run(trimmed);
      if (!outcome) return;

      record({ query: trimmed });

      const best = outcome.candidates[0];
      if (!best) return;

      if (outcome.confidence.autoSelect && settings.autoplayBestMatch) {
        void putOn(best.track, 'play');
      } else {
        setShowAllCandidates(true);
        window.setTimeout(() => {
          resultsRef.current
            ?.querySelector<HTMLElement>('[role="option"][data-active="true"]')
            ?.focus();
        }, 40);
      }
    },
    [putOn, record, search, settings.autoplayBestMatch],
  );

  /* ── command line ──────────────────────────────────────────────────── */
  const appendLog = useCallback(
    (output: string, tone: CommandLogEntry['tone'], input?: string) => {
      logId += 1;
      setCommandLog((previous) => [...previous.slice(-24), { id: logId, output, tone, input }]);
    },
    [],
  );

  const runCommand = useCallback(
    (input: string) => {
      const command = parseCommand(input);

      switch (command.kind) {
        case 'search':
          appendLog(`searching "${command.query}"`, 'dim', input);
          setCommandOpen(false);
          void runSearch(command.query);
          return;

        case 'play':
          if (command.index === undefined) {
            roomActions.resume();
            appendLog('resumed for the room', 'ok', input);
          } else if (candidates[command.index]) {
            appendLog(`playing result ${command.index + 1} for everyone`, 'ok', input);
            selectCandidate(command.index, 'play');
          } else {
            appendLog(`no result ${command.index + 1}`, 'error', input);
          }
          return;

        case 'resume':
          roomActions.resume();
          appendLog('resumed for the room', 'ok', input);
          return;
        case 'pause':
          roomActions.pause();
          appendLog('paused for the room', 'ok', input);
          return;
        case 'next':
          roomActions.next();
          appendLog('skipped for the room', 'ok', input);
          return;
        case 'prev':
          roomActions.previous();
          appendLog('restarted', 'ok', input);
          return;

        case 'queue':
          setPanel('queue');
          setCommandOpen(false);
          appendLog(`${roomQueue.length} in the room queue`, 'dim', input);
          return;

        case 'queue-add': {
          const candidate = candidates[command.index];
          if (!candidate) {
            appendLog(`no result ${command.index + 1}`, 'error', input);
            return;
          }
          void putOn(candidate.track, 'queue');
          appendLog(`queued ${candidate.track.title}`, 'ok', input);
          return;
        }

        case 'clear':
          roomActions.clear();
          appendLog('room queue cleared', 'ok', input);
          return;

        case 'volume':
          player.setVolume(command.value);
          appendLog(`your volume ${Math.round(command.value * 100)}%`, 'ok', input);
          return;

        case 'seek':
          roomActions.seek(command.seconds);
          appendLog(`seeked the room to ${command.seconds}s`, 'ok', input);
          return;

        case 'source':
          setSetting('sourcePreference', command.source);
          appendLog(`your source preference: ${command.source}`, 'ok', input);
          return;

        case 'theme':
          setSetting('theme', command.theme);
          appendLog(`theme ${command.theme}`, 'ok', input);
          return;

        case 'history':
          appendLog(
            history.length > 0
              ? history.slice(0, 10).map((entry) => entry.query).join(' | ')
              : 'no history yet',
            'dim',
            input,
          );
          return;

        case 'forget':
          // History is a record of the room now, not a browser cache.
          appendLog('history is kept on the server and cannot be erased', 'dim', input);
          return;

        case 'login':
          if (!spotify.configured) appendLog('spotify is not configured here', 'error', input);
          else void spotify.connect();
          return;

        case 'logout':
          void spotify.disconnect();
          appendLog('spotify disconnected', 'ok', input);
          return;

        case 'status':
          appendLog(
            `${room.listeners} listening · ${
              status
                ? status.subsystems.map((s) => `${s.label}${s.online ? '+' : '-'}`).join(' ')
                : 'probing…'
            }`,
            'dim',
            input,
          );
          return;

        case 'help':
          setPanel('help');
          setCommandOpen(false);
          return;

        case 'error':
          appendLog(command.message, 'error', input);
      }
    },
    [
      appendLog,
      candidates,
      history,
      player,
      putOn,
      roomActions,
      room.listeners,
      roomQueue.length,
      runSearch,
      selectCandidate,
      setSetting,
      spotify,
      status,
    ],
  );

  /* ── keyboard ──────────────────────────────────────────────────────── */
  useKeyboard(
    useCallback(
      (event) => {
        if (anyPanelOpen) {
          if (event.key === 'Escape') {
            event.preventDefault();
            setPanel('none');
            setCommandOpen(false);
          }
          return;
        }

        if (event.key === 'Escape') {
          event.preventDefault();
          if (search.status === 'searching') {
            search.cancel();
            push('Search cancelled.', 'info');
          }
          return;
        }

        if (hasResults && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          setActiveIndex((current) => {
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            return Math.max(0, Math.min(candidates.length - 1, current + delta));
          });
          setShowAllCandidates(true);
          return;
        }

        if (event.inInput) {
          if (event.key === 'Enter' && hasResults && showAllCandidates) {
            if (query.trim() === search.query.trim()) {
              event.preventDefault();
              selectCandidate(activeIndex, 'play');
            }
          }
          return;
        }

        if (event.ctrl || event.meta || event.alt) return;

        switch (event.key) {
          case '/':
            event.preventDefault();
            if (event.shift) setPanel('help');
            else searchBoxRef.current?.focus();
            return;
          case ';':
            if (!event.shift) return;
            event.preventDefault();
            setCommandOpen(true);
            return;
          case ':':
          case '>':
            event.preventDefault();
            setCommandOpen(true);
            return;
          case '?':
            event.preventDefault();
            setPanel('help');
            return;
          case ' ':
            event.preventDefault();
            if (nowPlaying) {
              if (paused) roomActions.resume();
              else roomActions.pause();
            }
            return;
          case 'ArrowRight':
            event.preventDefault();
            roomActions.seek(getRoomPosition() + (event.shift ? 30 : 5));
            return;
          case 'ArrowLeft':
            event.preventDefault();
            roomActions.seek(Math.max(0, getRoomPosition() - (event.shift ? 30 : 5)));
            return;
          case '+':
          case '=':
            event.preventDefault();
            player.nudgeVolume(0.05);
            return;
          case '-':
          case '_':
            event.preventDefault();
            player.nudgeVolume(-0.05);
            return;
          case 'Enter':
            if (hasResults) {
              event.preventDefault();
              selectCandidate(activeIndex, 'play');
            }
            return;
          default:
            break;
        }

        const lower = event.key.toLowerCase();

        if (lower === 'm') player.toggleMute();
        else if (lower === 'n') roomActions.next();
        else if (lower === 'p') roomActions.previous();
        else if (lower === 'q') setPanel('queue');
        else if (lower === 's') setPanel('settings');
        else if (lower === 'd') setShowAllCandidates((current) => !current);
        else if (lower === 'h') roomActions.react('♥');
        else if (lower === 'r' && search.error) void runSearch(search.query);
        else if (lower === 'a' && hasResults) selectCandidate(activeIndex, 'queue');
        else {
          const index = indexForKey(lower);
          if (index !== null && index < candidates.length) {
            event.preventDefault();
            selectCandidate(index, 'play');
          }
        }
      },
      [
        activeIndex,
        anyPanelOpen,
        candidates,
        hasResults,
        nowPlaying,
        paused,
        player,
        push,
        query,
        roomActions,
        getRoomPosition,
        runSearch,
        search,
        selectCandidate,
        showAllCandidates,
      ],
    ),
    booted && player.tunedIn,
  );

  /* ── derived view data ─────────────────────────────────────────────── */
  const landing = search.status === 'idle' && !nowPlaying;
  const confidence = result?.confidence;
  const visibleCandidates = showAllCandidates ? candidates : candidates.slice(0, 1);
  const recent = useMemo(
    () => history.filter((entry) => entry.query.trim().length > 0).slice(0, 5),
    [history],
  );

  return (
    <div
      className={[
        'relative flex min-h-dvh flex-col',
        settings.scanlines ? 'crt-scanlines' : '',
        settings.glow ? 'crt-vignette' : '',
        settings.crtFlicker ? 'crt-flicker' : '',
        // Disco is a class, not a timer: every rule under it reads --level and
        // --beat, so the room lights up with the music and settles when it stops.
        player.status === 'playing' ? 'disco' : '',
      ].join(' ')}
    >
      {settings.noise ? <AsciiBackdrop /> : null}
      {settings.noise ? <div className="crt-noise" aria-hidden="true" /> : null}
      <div className="love-glow" aria-hidden="true" />
      <div className="disco-wash" aria-hidden="true" />
      <AsciiReactionLayer reactions={room.reactions} />

      {!booted ? <AsciiBoot onDone={() => setBooted(true)} /> : null}
      {booted && !player.tunedIn ? (
        <AsciiTuneIn
          snapshot={room.snapshot}
          listeners={room.listeners}
          connected={room.connected}
          onTuneIn={player.tuneIn}
        />
      ) : null}

      <a href="#main" className="sr-only focusable">
        Skip to the search prompt
      </a>

      <div className="stage">
        {/*
          Half the screen is the portrait. It holds a single still frame while
          the room is quiet and animates on the beat once something is playing —
          see AsciiPortrait, which watches the same --beat the rest of the
          interface reacts to.
        */}
        <aside className="stage__side">
          <AsciiSideStage
            playing={player.status === 'playing'}
            ratable={nowPlaying !== null}
            summary={ratings.summary}
            yours={ratings.yours}
            allowedAt={ratings.allowedAt}
            loading={ratings.loading}
            saving={ratings.saving}
            error={ratings.error}
            onSubmit={ratings.submit}
          />
        </aside>

      <main
        id="main"
        className="stage__main relative z-10 flex w-full grow flex-col gap-4 px-3 py-5 sm:px-5 sm:py-8"
      >
        {/* ── header ────────────────────────────────────────────────── */}
        {landing ? (
          <div className="mt-[4vh] mb-2 sm:mt-[7vh]">
            <AsciiHeader />
            <p
              className="mt-3 text-center text-[10px] t-rule"
              aria-hidden="true"
              style={{ letterSpacing: '0.3em' }}
            >
              {heartRule(21)}
            </p>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                search.reset();
                setQuery('');
                setShowAllCandidates(false);
                searchBoxRef.current?.focus();
              }}
              aria-label="Back to the start screen"
            >
              <AsciiHeader compact />
            </button>
            <span className="hidden text-[10px] sm:flex sm:items-center sm:gap-3">
              <KeyHint keyLabel="/" action="SEARCH" />
              <KeyHint keyLabel="H" action="♥" />
              <KeyHint keyLabel="?" action="HELP" />
            </span>
          </div>
        )}

        {/* ── the room banner ───────────────────────────────────────── */}
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px]">
          <span className={room.connected ? 't-primary' : 't-warn'}>
            <span className="beat-scale" aria-hidden="true">
              ♥
            </span>{' '}
            {room.connected ? 'LIVE ROOM' : 'RECONNECTING…'}
          </span>
          <span className="t-rule" aria-hidden="true">
            │
          </span>
          <span className="t-dim">
            {room.listeners} {room.listeners === 1 ? 'PERSON' : 'PEOPLE'} LISTENING
            TOGETHER
          </span>
          {room.you ? (
            <>
              <span className="t-rule" aria-hidden="true">
                │
              </span>
              <span className="t-dimmer">YOU ARE {room.you}</span>
            </>
          ) : null}
        </div>

        {/* ── search prompt ─────────────────────────────────────────── */}
        <Frame label={landing ? 'WHAT SHOULD EVERYONE HEAR? ♥' : 'SEARCH'}>
          <AsciiSearchBox
            ref={searchBoxRef}
            value={query}
            onChange={setQuery}
            onSubmit={runSearch}
            busy={search.status === 'searching' || sending}
          />
        </Frame>

        {landing ? (
          <div className="grid gap-4">
            <Frame label={recent.length > 0 ? 'RECENT ♡' : 'STATUS ♡'} as="div">
              {recent.length > 0 ? (
                <ul className="m-0 list-none p-0 text-xs">
                  {/* Index is part of the key because the log keeps every row,
                      and two searches for the same thing inside one millisecond
                      are not only possible — a double submit produces them. */}
                  {recent.map((entry, index) => (
                    <li key={`${entry.at}-${entry.query}-${index}`}>
                      <button
                        type="button"
                        className="row-select w-full text-left"
                        onClick={() => void runSearch(entry.query)}
                      >
                        <span className="t-dimmer" aria-hidden="true">
                          ♡{' '}
                        </span>
                        <span className="t-dim">{entry.query}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex flex-col gap-1.5 text-xs">
                  {status ? (
                    status.subsystems.map((subsystem) => (
                      <div key={subsystem.id} className="flex items-baseline gap-2">
                        <span className={subsystem.online ? 't-primary' : 't-dimmer'}>
                          {subsystem.online ? '♥' : '♡'}
                        </span>
                        <span style={{ minWidth: '9ch' }}>{subsystem.label}</span>
                        <span className="t-dim clip">{subsystem.detail}</span>
                      </div>
                    ))
                  ) : (
                    <span className="t-dimmer">PROBING SUBSYSTEMS…</span>
                  )}
                  {status && !status.capabilities.fullPlayback ? (
                    <p className="m-0 mt-1 t-warn text-[11px]">
                      Full songs need a free YOUTUBE_API_KEY in .env.local — record
                      labels block embedding on official music videos, so the keyless
                      route only works for some tracks.
                    </p>
                  ) : null}
                </div>
              )}
            </Frame>
          </div>
        ) : null}

        {/* ── pipeline log ──────────────────────────────────────────── */}
        {search.status !== 'idle' && search.query ? (
          <Frame
            label="PIPELINE"
            meta={result ? `${Math.round(result.tookMs)}ms` : undefined}
            as="div"
          >
            <AsciiTrace
              events={search.trace}
              busy={search.status === 'searching'}
              query={search.query}
            />
          </Frame>
        ) : null}

        {search.error ? (
          <AsciiError
            error={search.error}
            onRetry={() => void runSearch(search.query)}
            onDismiss={() => search.reset()}
          />
        ) : null}

        {player.error ? (
          <AsciiError
            error={player.error}
            onRetry={player.resync}
            onDismiss={player.dismissError}
            action={
              player.error.code === 'E_AUTH_REQUIRED' && spotify.configured
                ? {
                    label: 'CONNECT SPOTIFY',
                    keyLabel: 'S',
                    run: () => void spotify.connect(),
                  }
                : undefined
            }
          />
        ) : null}

        {/* ── results ───────────────────────────────────────────────── */}
        {hasResults && confidence ? (
          <div ref={resultsRef}>
            <Frame
              label={showAllCandidates ? 'DID YOU MEAN? ♡' : 'BEST MATCH ♥'}
              variant={confidence.level === 'low' ? 'error' : 'default'}
              meta={`${candidates.length} candidates`}
            >
              <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                <span className="flex items-center gap-2">
                  <span className="label">MATCH CONFIDENCE</span>
                  <span className="t-rule" aria-hidden="true">
                    {bar(confidence.value, 12)}
                  </span>
                  <span className={CONFIDENCE_CLASS[confidence.level] ?? 't-dim'}>
                    {pct(confidence.value)}
                  </span>
                </span>
                <span className="grow" />
                <button
                  type="button"
                  className="tbtn text-xs"
                  onClick={() => setShowAllCandidates((current) => !current)}
                  aria-expanded={showAllCandidates}
                >
                  <span className="kbd">D</span>
                  {showAllCandidates ? 'HIDE ALTERNATIVES' : 'DID YOU MEAN?'}
                </button>
              </div>

              <Rule />

              <div className="mt-2">
                <AsciiResultList
                  candidates={visibleCandidates}
                  activeIndex={showAllCandidates ? activeIndex : 0}
                  onActiveChange={setActiveIndex}
                  onSelect={(index) => selectCandidate(index, 'play')}
                  onEnqueue={(index) => selectCandidate(index, 'queue')}
                  showScores={showAllCandidates}
                />
              </div>

              <p className="m-0 mt-2 text-xs t-dimmer">
                <span className="kbd">ENTER</span> plays it for the whole room ·{' '}
                <span className="kbd">A</span> adds it to the shared queue
              </p>
            </Frame>
          </div>
        ) : null}

        {/* ── the player ────────────────────────────────────────────── */}
        <AsciiPlayer
          nowPlaying={nowPlaying}
          position={room.position}
          status={player.status}
          paused={paused}
          settings={settings}
          listeners={room.listeners}
          you={room.you}
          queueLength={roomQueue.length}
          drift={player.drift}
          activeKind={player.activeKind}
          usingFallback={player.usingFallback}
          sourceNotice={player.sourceNotice}
          volume={player.volume}
          muted={player.muted}
          getSpectrum={player.getSpectrum}
          ytHostRef={player.ytHostRef}
          onTogglePlay={() => (paused ? roomActions.resume() : roomActions.pause())}
          onNext={roomActions.next}
          onPrevious={roomActions.previous}
          onSeek={roomActions.seek}
          onVolume={player.setVolume}
          onToggleMute={player.toggleMute}
          onOpenQueue={() => setPanel('queue')}
          onResync={player.resync}
        />

        {/*
          Reactions live in their own box rather than tucked into the bottom of
          the player. They are the one control here that is aimed at the other
          people in the room instead of at the song, and burying them under six
          readouts made them read as more player furniture.
        */}
        <Frame label="SAY SOMETHING ♥" as="section">
          <AsciiReactionBar onReact={roomActions.react} />
        </Frame>
      </main>
      </div>

      <AsciiStatusBar
        status={status}
        online={online}
        listeners={room.listeners}
        connected={room.connected}
        nowPlayingLabel={nowPlaying ? nowPlaying.track.title : null}
        playing={player.status === 'playing'}
        analyserLive={reactive.live}
        onOpenHelp={() => setPanel('help')}
        onOpenSettings={() => setPanel('settings')}
      />

      <AsciiHelpPanel open={panel === 'help'} onClose={() => setPanel('none')} />

      <AsciiQueue
        open={panel === 'queue'}
        onClose={() => setPanel('none')}
        queue={roomQueue}
        you={room.you}
        recent={room.snapshot?.recent ?? []}
        onRemove={roomActions.remove}
        onClear={roomActions.clear}
      />

      <AsciiSettings
        open={panel === 'settings'}
        onClose={() => setPanel('none')}
        settings={settings}
        setSetting={setSetting}
        toggle={toggle}
        status={status}
        spotify={spotify}
        historyCount={history.length}
      />

      <AsciiCommandLine
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onSubmit={runCommand}
        log={commandLog}
      />

      <AsciiToastStack toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
