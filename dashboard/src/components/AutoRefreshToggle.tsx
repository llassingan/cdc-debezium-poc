// ── "use client" directive ─────────────────────────────────────────────────────
// This component is interactive (click handler, state-dependent styling),
// so it must be a Client Component. Without this, onClick and dynamic styles
// would not work in Next.js App Router.
'use client';

import { type FC } from 'react';

// ── Toggle UX pattern: Why callback-based (Inversion of Control) ─────────────
// The toggle does NOT own the refresh state. It receives:
//   • enabled: boolean — current state (read-only)
//   • onToggle: callback — to signal state change intent
//
// This is Inversion of Control (IoC): the parent (DashboardPage) owns the
// state and decides what happens when the toggle changes. The toggle is a
// pure presentational component — it renders the current state and relays
// click events upward. Benefits:
//   • Single source of truth — no duplicated refresh state across components
//   • The parent can add side effects (analytics, persistence) without
//     modifying the toggle
//   • The toggle is reusable: pass any boolean + callback, and it works
//     without knowing what "refresh" means
interface AutoRefreshToggleProps {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}

const AutoRefreshToggle: FC<AutoRefreshToggleProps> = ({ enabled, onToggle }) => {
  // ── Why a handleClick wrapper instead of inline () => onToggle(!enabled) ──
  // Wrapping in a named function makes the event handler testable, debuggable
  // (has a name in React DevTools), and allows adding logic (analytics,
  // confirmation dialogs) without changing the JSX. For a simple toggle this
  // is mostly convention, but it establishes a pattern for consistency.
  const handleClick = (): void => {
    onToggle(!enabled);
  };

  return (
    <button
      onClick={handleClick}
      // ── Dynamic style: semantic color coding ─────────────────────────────
      // The ON state uses green (#22c55e) — universally recognized as "active"
      // or "running". The semi-transparent background creates a subtle glow
      // effect rather than a harsh solid fill. The OFF state uses neutral
      // gray (#8b949e) to signify "idle" or "paused".
      //
      // This is styled as a button, not a native checkbox, because:
      //   • "Auto-refresh ON/OFF" is a setting toggle, not a form input
      //   • The inline layout with dot indicator + label is custom UX
      //   • aria-pressed provides the correct accessibility semantics for
      //     toggle buttons (not aria-checked, which is for checkboxes)
      style={enabled ? styles.buttonOn : styles.buttonOff}
      aria-pressed={enabled}
      aria-label="Toggle auto-refresh"
    >
      {/*
        ── Dot indicator: status LED metaphor ────────────────────────────────
        A small circle whose color changes based on state. This borrows from
        physical hardware UI patterns — green LED = power on, gray LED = off.
        The transition: 'background-color 0.2s ease' creates a smooth color
        shift (not an abrupt jump), which feels polished and professional.
      */}
      <span style={{ ...styles.dotBase, backgroundColor: enabled ? '#22c55e' : '#484f58' }} />
      <span style={styles.label}>
        Auto-refresh: <strong>{enabled ? 'ON' : 'OFF'}</strong>
      </span>
    </button>
  );
};

const styles: Record<string, React.CSSProperties> = {
  // ── ON state: green-tinted background with subtle glow ───────────────────
  buttonOn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    padding: '8px 16px',
    // rgba(34,197,94, 0.12) = green at 12% opacity — creates a subtle glow
    // without overwhelming the dark theme. Solid green would be too harsh.
    backgroundColor: 'rgba(34, 197, 94, 0.12)',
    border: '1px solid rgba(34, 197, 94, 0.3)',
    borderRadius: '6px',
    color: '#22c55e',
    fontSize: '13px',
    fontWeight: 500,
    cursor: 'pointer',
    // all 0.2s ease — animates background, border, and color on toggle.
    // 0.2s is fast enough to feel responsive, slow enough to be visible.
    transition: 'all 0.2s ease',
    fontFamily: 'inherit',
    outline: 'none',
  },
  // ── OFF state: muted gray, visually "at rest" ────────────────────────────
  buttonOff: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    padding: '8px 16px',
    backgroundColor: '#21262d',
    border: '1px solid #30363d',
    borderRadius: '6px',
    color: '#8b949e',
    fontSize: '13px',
    fontWeight: 500,
    cursor: 'pointer',
    transition: 'all 0.2s ease',
    fontFamily: 'inherit',
    outline: 'none',
  },
  dotBase: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    // Only background-color transitions — the dot shape doesn't change,
    // only its color. This is more performant than transitioning box-shadow
    // or transform since background-color is a compositor-only property.
    transition: 'background-color 0.2s ease',
  },
  label: {
    lineHeight: 1,
  },
};

export default AutoRefreshToggle;
