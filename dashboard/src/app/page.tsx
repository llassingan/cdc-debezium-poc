// ── "use client" directive ─────────────────────────────────────────────────────
// Next.js App Router components are Server Components by default.
// This directive is REQUIRED because the dashboard uses:
//   • useState / useEffect / useRef — React hooks that need a browser runtime
//   • setInterval — browser-only timer APIs
//   • Client-side state (refreshEnabled) that cannot exist on the server
//   • Interactive child components that all expect browser-side reactivity
// Without this, Next.js would attempt to render the shell on the server
// and hooks/event handlers would throw runtime errors.
'use client';

import { useState, useEffect, useRef } from 'react';
import KPICards from '@/components/KPICards';
import AutoRefreshToggle from '@/components/AutoRefreshToggle';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import ZScoreChart from '@/components/ZScoreChart';
import FunnelChart from '@/components/FunnelChart';
import CardinalityChart from '@/components/CardinalityChart';
import PerformancePanel from '@/components/PerformancePanel';

// ── Dashboard Shell (Lifting State Up pattern) ─────────────────────────────────
// This is the single owner of the refreshEnabled boolean — a classic
// "lifting state up" pattern. All 7 child components receive it as a prop
// rather than each managing their own timer. Benefits:
//   • Single source of truth — one toggle controls all panels uniformly
//   • No prop-drilling depth issues — the shell is only one level deep
//   • Easy to add persistence (localStorage, URL param) later at one point
export default function DashboardPage() {
  // ── Why refreshEnabled is a boolean, not a timestamp ─────────────────────────
  // A common mistake is passing a "lastFetched" timestamp. But timestamps force
  // every consumer to diff-then-refetch, duplicating logic across 7 components.
  // A boolean is simpler: child components check "if (refreshEnabled)" and
  // start/stop their own setInterval. The shell doesn't need to know *when*
  // data was fetched — it only signals *whether* to poll.
  //
  // Default is false — auto-refresh is opt-in. For a CDC dashboard showing
  // real-time pipeline data, continuous polling is a deliberate choice, not
  // a surprise. The user should consciously enable it.
  const [refreshEnabled, setRefreshEnabled] = useState<boolean>(false);

  // useRef stores the interval ID without triggering re-renders when it changes.
  // This is critical — if we used useState for the interval ID, every interval
  // creation/cleanup would cause an unnecessary render cycle.
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  // ── WHY this particular useEffect pattern ────────────────────────────────────
  // This effect synchronizes a 30-second "heartbeat" with the refreshEnabled state.
  // The setRefreshEnabled((prev) => prev) call is intentionally a no-op setter:
  //   • It triggers a React state update (same value), which causes re-render
  //   • Re-render causes the child components' own useEffect([refreshEnabled])
  //     dependencies to re-evaluate
  //   • But wait — if the value is the same, React's bail-out optimization
  //     may skip children. So each child independently runs its own setInterval
  //     (5 seconds for data panels) and merely checks refreshEnabled as a guard.
  //
  // The cleanup function (return) clears the interval when:
  //   • refreshEnabled changes (the effect re-runs and cleans up the old interval)
  //   • The component unmounts (prevents memory leaks from orphaned timers)
  //
  // This is a canonical React cleanup pattern — every resource allocation
  // must have a corresponding deallocation in the cleanup function.
  useEffect(() => {
    if (refreshEnabled) {
      intervalRef.current = setInterval(() => {
        setRefreshEnabled((prev) => prev);
      }, 30000);
    }

    // ── useEffect cleanup ───────────────────────────────────────────────────────
    // The returned function is React's cleanup mechanism. It runs:
    //   1. Before the effect re-executes (when deps change)
    //   2. When the component unmounts
    // Without this, each toggle would create a new interval while the old one
    // keeps running — a classic memory leak in React dashboards.
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [refreshEnabled]);

  return (
    <div style={styles.container}>
      <header style={styles.header}>
        <h1 style={styles.title}>Logistics CDC Dashboard</h1>
        {/*
          ── Why callback-based (inversion of control) ───────────────────────
          AutoRefreshToggle receives onToggle={setRefreshEnabled} — it doesn't
          own the state. The toggle is a "dumb" UI component that calls back to
          the parent. This is Inversion of Control: the shell decides what happens
          when the toggle changes, not the toggle itself. This makes the toggle
          reusable in any context without modification.
        */}
        <AutoRefreshToggle
          enabled={refreshEnabled}
          onToggle={setRefreshEnabled}
        />
      </header>

      <main style={styles.main}>
        {/*
          ── Visual hierarchy: KPI section comes first ───────────────────────
          KPI cards are the top-level summary. They answer "how is the system
          doing?" at a glance. Placing them first follows the information-seeking
          pattern: summary → detail. A logistics operator first needs to know
          total/delivered/in-transit counts before drilling into charts.
        */}
        <section style={styles.kpiSection}>
          <KPICards refreshEnabled={refreshEnabled} />
        </section>

        {/*
          ── CSS Grid layout for charts ──────────────────────────────────────
          Using CSS Grid with auto-fit + minmax(400px, 1fr) creates a responsive
          2-column layout that collapses to 1 column on narrow screens.
          This is preferred over flexbox because:
            • Equal column widths are guaranteed (flexbox needs hacks)
            • Items align in both dimensions automatically
            • No media query needed — auto-fit handles breakpoints naturally
            • minmax prevents charts from squishing below 400px readability
        */}
        <section style={styles.chartGrid}>
          <TimeSeriesChart refreshEnabled={refreshEnabled} />
          <ZScoreChart refreshEnabled={refreshEnabled} />
          <FunnelChart refreshEnabled={refreshEnabled} />
          <CardinalityChart refreshEnabled={refreshEnabled} />
        </section>

        {/*
          ── Performance panel is full-width, below the grid ────────────────
          Unlike the 4 charts above (which form a logical group), the performance
          table shows system-level ClickHouse query_log data. It's a different
          concern (operational health, not business analytics), so it gets its own
          full-width section below.
        */}
        <section style={styles.performanceSection}>
          <PerformancePanel refreshEnabled={refreshEnabled} />
        </section>
      </main>
    </div>
  );
}

// ── Why inline styles (not CSS modules or Tailwind) ────────────────────────
// For a PoC dashboard, inline styles keep everything colocated: the component
// behavior, structure, and appearance are in one file. No CSS-in-JS runtime
// overhead, no build-step dependency. In production, these would migrate to
// CSS modules or Tailwind classes, but the colocation principle remains.
const styles: Record<string, React.CSSProperties> = {
  container: {
    minHeight: '100vh',
    // Dark theme background (#0f1117) — reduces eye strain for operators
    // watching dashboards for extended periods. Dark backgrounds also make
    // colored charts and status indicators pop visually.
    backgroundColor: '#0f1117',
    color: '#e1e4e8',
    padding: '24px',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '24px',
    paddingBottom: '16px',
    borderBottom: '1px solid #21262d',
  },
  title: {
    fontSize: '24px',
    fontWeight: 600,
    margin: 0,
  },
  main: {
    // maxWidth constrains content on ultrawide monitors.
    // Without this, charts stretch to absurd widths and become unreadable.
    maxWidth: '1400px',
    margin: '0 auto',
  },
  kpiSection: {
    marginBottom: '24px',
  },
  chartGrid: {
    display: 'grid',
    // auto-fit: creates as many tracks as will fit
    // minmax(400px, 1fr): each chart gets at least 400px, then grows equally
    // This yields a 2-column grid on most screens, 1-column on narrow ones.
    gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))',
    gap: '20px',
    marginBottom: '24px',
  },
  performanceSection: {
    marginTop: '8px',
  },
};
