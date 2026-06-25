'use client';

import { type FC } from 'react';

interface AutoRefreshToggleProps {
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}

const AutoRefreshToggle: FC<AutoRefreshToggleProps> = ({ enabled, onToggle }) => {
  const handleClick = (): void => {
    onToggle(!enabled);
  };

  return (
    <button
      onClick={handleClick}
      style={enabled ? styles.buttonOn : styles.buttonOff}
      aria-pressed={enabled}
      aria-label="Toggle auto-refresh"
    >
      <span style={{ ...styles.dotBase, backgroundColor: enabled ? '#22c55e' : '#484f58' }} />
      <span style={styles.label}>
        Auto-refresh: <strong>{enabled ? 'ON' : 'OFF'}</strong>
      </span>
    </button>
  );
};

const styles: Record<string, React.CSSProperties> = {
  buttonOn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '8px',
    padding: '8px 16px',
    backgroundColor: 'rgba(34, 197, 94, 0.12)',
    border: '1px solid rgba(34, 197, 94, 0.3)',
    borderRadius: '6px',
    color: '#22c55e',
    fontSize: '13px',
    fontWeight: 500,
    cursor: 'pointer',
    transition: 'all 0.2s ease',
    fontFamily: 'inherit',
    outline: 'none',
  },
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
    transition: 'background-color 0.2s ease',
  },
  label: {
    lineHeight: 1,
  },
};

export default AutoRefreshToggle;
