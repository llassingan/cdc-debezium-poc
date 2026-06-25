'use client';

import { useState, useEffect, useRef } from 'react';
import KPICards from '@/components/KPICards';
import AutoRefreshToggle from '@/components/AutoRefreshToggle';
import TimeSeriesChart from '@/components/TimeSeriesChart';
import ZScoreChart from '@/components/ZScoreChart';
import FunnelChart from '@/components/FunnelChart';
import CardinalityChart from '@/components/CardinalityChart';
import PerformancePanel from '@/components/PerformancePanel';

export default function DashboardPage() {
  const [refreshEnabled, setRefreshEnabled] = useState<boolean>(false);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (refreshEnabled) {
      intervalRef.current = setInterval(() => {
        setRefreshEnabled((prev) => prev);
      }, 30000);
    }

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
        <AutoRefreshToggle
          enabled={refreshEnabled}
          onToggle={setRefreshEnabled}
        />
      </header>

      <main style={styles.main}>
        <section style={styles.kpiSection}>
          <KPICards refreshEnabled={refreshEnabled} />
        </section>

        <section style={styles.chartGrid}>
          <TimeSeriesChart refreshEnabled={refreshEnabled} />
          <ZScoreChart refreshEnabled={refreshEnabled} />
          <FunnelChart refreshEnabled={refreshEnabled} />
          <CardinalityChart refreshEnabled={refreshEnabled} />
        </section>

        <section style={styles.performanceSection}>
          <PerformancePanel refreshEnabled={refreshEnabled} />
        </section>
      </main>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    minHeight: '100vh',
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
    maxWidth: '1400px',
    margin: '0 auto',
  },
  kpiSection: {
    marginBottom: '24px',
  },
  chartGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(400px, 1fr))',
    gap: '20px',
    marginBottom: '24px',
  },
  performanceSection: {
    marginTop: '8px',
  },
};
