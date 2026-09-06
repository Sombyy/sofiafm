import { Terminal } from '@/components/Terminal';

/**
 * The whole app is one screen. Rendering the shell as a client component keeps
 * playback state, keyboard routing and the search stream in a single place.
 */
export default function HomePage(): React.JSX.Element {
  return <Terminal />;
}
