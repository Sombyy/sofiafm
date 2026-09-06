'use client';

/** The room's shared queue. Everything here is everyone's. */

import { clockMs } from '@/lib/ascii';
import type { QueueEntry } from '@/types';
import { Modal } from './Modal';

export interface AsciiQueueProps {
  open: boolean;
  onClose: () => void;
  queue: readonly QueueEntry[];
  you: string;
  recent: ReadonlyArray<{ title: string; artist: string; at: number; playedBy: string }>;
  onRemove: (uid: string) => void;
  onClear: () => void;
}

export function AsciiQueue({
  open,
  onClose,
  queue,
  you,
  recent,
  onRemove,
  onClear,
}: AsciiQueueProps): React.JSX.Element | null {
  return (
    <Modal
      open={open}
      title={`UP NEXT ♥ ${queue.length}`}
      onClose={onClose}
      width="42rem"
    >
      <div className="flex flex-col gap-4">
        {queue.length === 0 ? (
          <p className="m-0 t-dim text-sm">
            Nothing queued yet. Search for a song and press{' '}
            <span className="kbd">A</span> to add it — everyone hears it when it
            comes round.
          </p>
        ) : (
          <>
            <ol className="m-0 list-none p-0 scroll-y" style={{ maxHeight: '22rem' }}>
              {queue.map((entry, index) => (
                <li key={entry.uid} className="m-0">
                  <div className="row-select flex items-baseline gap-2">
                    <span className="shrink-0 tabular-nums t-dimmer" aria-hidden="true">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="shrink-0 t-primary" aria-hidden="true">
                      ♡
                    </span>

                    <span className="grow min-w-0 clip">
                      <span className="t-accent">{entry.track.artist.toUpperCase()}</span>
                      <span className="t-rule"> — </span>
                      <span>{entry.track.title.toUpperCase()}</span>
                    </span>

                    <span className="t-dimmer shrink-0 text-[11px] hidden sm:inline">
                      {entry.addedBy === you ? 'you' : entry.addedBy}
                    </span>
                    <span className="t-dim shrink-0 tabular-nums text-xs">
                      {clockMs(entry.track.durationMs)}
                    </span>

                    <button
                      type="button"
                      className="tbtn tbtn--danger text-xs shrink-0"
                      onClick={() => onRemove(entry.uid)}
                      aria-label={`Remove ${entry.track.title} from the room queue`}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              ))}
            </ol>

            <div className="flex items-center justify-between">
              <span className="text-[11px] t-dimmer">
                Anyone in the room can add or remove.
              </span>
              <button type="button" className="tbtn tbtn--danger text-xs" onClick={onClear}>
                CLEAR QUEUE
              </button>
            </div>
          </>
        )}

        {recent.length > 0 ? (
          <div>
            <p className="label m-0 mb-1">JUST PLAYED</p>
            <ul className="m-0 list-none p-0 text-xs">
              {recent.slice(0, 6).map((entry) => (
                <li key={`${entry.at}-${entry.title}`} className="clip t-dimmer">
                  <span aria-hidden="true">♥ </span>
                  <span className="t-dim">{entry.artist}</span> — {entry.title}
                  <span className="t-dimmer">
                    {' '}
                    · {entry.playedBy === you ? 'you' : entry.playedBy}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
