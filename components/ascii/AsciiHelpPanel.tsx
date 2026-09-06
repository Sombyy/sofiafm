'use client';

/** How the shared room works, the keyboard map, and the command reference. */

import { Rule } from './Frame';
import { Modal } from './Modal';

const SHARED: ReadonlyArray<readonly [string, string]> = [
  ['ENTER', 'Play the highlighted result — for everyone'],
  ['A', 'Add it to the shared queue'],
  ['SPACE', 'Play / pause the room'],
  ['← →', 'Seek the room 5 seconds (SHIFT = 30)'],
  ['N / P', 'Skip / restart for the room'],
  ['Q', 'Open the shared queue'],
  ['H', 'Send a ♥ everyone can see'],
];

const PERSONAL: ReadonlyArray<readonly [string, string]> = [
  ['/', 'Focus the search prompt'],
  ['1 – 9', 'Jump straight to that result'],
  ['↑ ↓', 'Move through results'],
  ['+ / -', 'Your volume'],
  ['M', 'Mute yourself'],
  ['D', 'Show all candidate matches'],
  ['S', 'Settings'],
  ['?', 'This panel'],
  [':', 'Open the command line'],
  ['ESC', 'Close a panel, or cancel a search'],
];

const COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['search <query>', 'Run a search'],
  ['play [n]', 'Play result n for the room, or resume'],
  ['pause', 'Pause the room'],
  ['next / prev', 'Skip / restart for the room'],
  ['queue', 'Show the shared queue'],
  ['queue add <n>', 'Add result n to the shared queue'],
  ['clear', 'Empty the shared queue'],
  ['vol <0-100>', 'Set YOUR volume'],
  ['seek <m:ss>', 'Move the room to a position'],
  ['theme <rose|phosphor|amber|ice|paper>', 'Switch palette'],
  ['history', 'Show your recent searches'],
  ['forget', 'Erase local history'],
  ['login / logout', 'Connect or disconnect Spotify'],
  ['status', 'Show room and subsystem status'],
  ['help', 'Show this panel'],
];

function Table({
  rows,
  keyWidth = '12rem',
}: {
  rows: ReadonlyArray<readonly [string, string]>;
  keyWidth?: string;
}): React.JSX.Element {
  return (
    <dl className="m-0 grid gap-x-4 gap-y-1" style={{ gridTemplateColumns: `${keyWidth} 1fr` }}>
      {rows.map(([key, description]) => (
        <div key={key} className="contents">
          <dt className="m-0">
            <span className="kbd">{key}</span>
          </dt>
          <dd className="m-0 t-dim">{description}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AsciiHelpPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): React.JSX.Element | null {
  return (
    <Modal open={open} title="HELP ♥" onClose={onClose}>
      <div className="flex flex-col gap-4 text-sm">
        <p className="m-0 t-dim">
          SofiaFM is <span className="t-accent">one shared radio</span>. There is a single
          room, and whatever is playing is playing for everybody in it — same song,
          same second. Anyone can search, queue, skip, pause or seek.
        </p>
        <p className="m-0 t-dimmer text-xs">
          The server keeps the time. Your browser measures how far its own clock is from
          the server&apos;s and steers your player to match, re-seeking if it drifts more
          than a second and a half. Join late and you land mid-song, exactly where
          everyone else is.
        </p>

        <Rule label="CHANGES THE ROOM" />
        <Table rows={SHARED} keyWidth="7rem" />

        <Rule label="JUST FOR YOU" />
        <Table rows={PERSONAL} keyWidth="7rem" />

        <Rule label="COMMANDS" />
        <p className="m-0 t-dimmer text-xs">
          Press <span className="kbd">:</span> to open the command line.
        </p>
        <Table rows={COMMANDS} keyWidth="15rem" />

        <Rule label="ABOUT PLAYBACK" />
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs t-dim">
          <li>
            <span className="t-primary">♥ YOUTUBE</span> — full-length audio through the
            official IFrame player, and what the room uses whenever a key is configured.
            The video panel is shown because YouTube&apos;s terms require an embedded
            player to be visible.
          </li>
          <li>
            <span className="t-primary">♥ PREVIEW</span> — the official 30-second clip
            from Apple or Deezer. The fallback with no YouTube key, and the only source
            that can drive a real frequency analyser.
          </li>
          <li>
            <span className="t-primary">♥ SPOTIFY</span> — never chosen for the room,
            because its SDK only works for <strong>Premium</strong> accounts and picking
            it would leave free listeners in silence. Connect an account and it improves
            matching, gives you open links, and can be your personal source while staying
            in sync with everyone.
          </li>
        </ul>

        <Rule label="PRIVACY" />
        <p className="m-0 text-xs t-dimmer">
          You are given a throwaway handle like ROSE-04 so the queue can show who added
          what. Nothing identifies you. Search history is off by default and never leaves
          your browser.
        </p>
      </div>
    </Modal>
  );
}
