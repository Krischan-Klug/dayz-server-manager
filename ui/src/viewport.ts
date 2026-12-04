import { useSyncExternalStore } from 'react';

/** Up to this width the window is narrow; the stylesheets switch at the same width. */
const NARROW = '(max-width: 900px)';

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia(NARROW);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
};

/**
 * Whether the window is narrow, a phone or a small tablet: the sidebar is then a menu behind a
 * button, which also holds the server's controls.
 */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches);
}
