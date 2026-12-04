import { useSyncExternalStore } from 'react';

import { FIXTURE_MODES, getFixtureMode, setFixtureMode, subscribeFixtureMode } from './fixtures';

/**
 * Dev-only switch between the real vault and the worst-case fixtures, fixed at the bottom
 * centre, above the phone tab bar. Plain chrome on purpose: it isn't part of the design.
 */
export default function FixtureToggle() {
  const mode = useSyncExternalStore(subscribeFixtureMode, getFixtureMode);
  return (
    <div
      role="radiogroup"
      aria-label="Fixture data (dev only)"
      className="fixed bottom-[calc(var(--keys-phone-tabbar)+env(safe-area-inset-bottom)+var(--space-xs))] left-1/2 z-[60] flex -translate-x-1/2 rounded-pill bg-track p-0.5 whitespace-nowrap font-sans text-micro shadow-menu md:bottom-(--space-s)"
    >
      {FIXTURE_MODES.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={mode === option.value}
          onClick={() => setFixtureMode(option.value)}
          className={
            mode === option.value
              ? 'rounded-pill bg-pill px-2 py-1 text-primary shadow-knob'
              : 'rounded-pill px-2 py-1 text-secondary'
          }
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
