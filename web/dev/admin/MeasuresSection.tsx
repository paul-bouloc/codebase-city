import { useState } from 'react'
import { Button } from '../../src/ui/actions/Button'
import { SegmentedControl } from '../../src/ui/actions/SegmentedControl'
import { Switch } from '../../src/ui/actions/Switch'
import { AlertBanner, AlertBanners } from '../../src/ui/admin/AlertBanner'
import { LineChart } from '../../src/ui/admin/LineChart'
import { StatTile } from '../../src/ui/admin/StatTile'
import styles from './AdminPage.module.css'
import { ANALYSES_PER_DAY, CHART_TICKS, CPU_PER_DAY, FAILURES_PER_DAY } from './measure-samples'

type Day = 'alerts' | 'calm'

export function MeasuresSection() {
  const [day, setDay] = useState<Day>('alerts')
  const [maintenance, setMaintenance] = useState(false)
  const [hidden, setHidden] = useState(true)
  const [tableOpen, setTableOpen] = useState(false)
  // Only the button shows it here: this page has no table.
  const table = { id: 'days', open: tableOpen, onToggle: () => setTableOpen(!tableOpen) }
  const alerts = day === 'alerts'

  return (
    <>
      <section className={styles.section} aria-labelledby="banners-title">
        <h2 id="banners-title" className="eyebrow-mono">
          Alert banners, stat tiles and charts
        </h2>
        <div className={styles.devTools}>
          <SegmentedControl
            label="Day (development)"
            options={[
              { value: 'alerts', label: 'With alerts' },
              { value: 'calm', label: 'Calm day' },
            ]}
            value={day}
            onChange={setDay}
            size="sm"
          />
          <span className={styles.hint}>Calm: no banner and no empty box.</span>
        </div>
        <AlertBanners>
          {alerts && (
            <AlertBanner
              tone="error"
              fact="Queue stuck for 12 minutes."
              action={<Button size="sm">Open analysis</Button>}
            >
              rust-lang/rust has been waiting since 3:58 PM.
            </AlertBanner>
          )}
          {alerts && (
            <AlertBanner
              tone="error"
              fact="Failure rate above 10%."
              action={<Button size="sm">See failures</Button>}
            >
              6 of the last 50 analyses failed, 3 of them “too large”.
            </AlertBanner>
          )}
          {alerts && (
            <AlertBanner
              tone="warning"
              fact="Daily limit reached at 3:12 PM."
              action={<Button size="sm">Settings</Button>}
            >
              New builds are refused until 1:00 AM; 4 are still queued.
            </AlertBanner>
          )}
        </AlertBanners>

        <p className="eyebrow-mono">Today · Tue Oct 29</p>
        <div className={styles.tiles}>
          <StatTile
            label="Analyses today"
            value={alerts ? '200' : '143'}
            unit="/ 200"
            context={alerts ? 'None left · resets at 1:00 AM' : '57 left · resets at 1:00 AM'}
            meter={{
              value: alerts ? 200 : 143,
              max: 200,
              label: 'Analyses today, of the daily site limit',
            }}
          />
          <StatTile
            label="In progress"
            value="2"
            unit="building"
            context="4 queued · oldest waits 2 min"
          />
          <StatTile
            label="Failed today"
            value="6"
            breakdown={[
              { label: 'too large', count: 3 },
              { label: 'timeout', count: 1 },
              { label: 'GitHub', count: 1 },
              { label: 'internal', count: 1 },
            ]}
            context="4.2% of today’s analyses"
          />
          <StatTile label="CPU today" value="41 min" />
          <StatTile label="Users today" value="58" unit="active" context="12 new sign-ups" />
        </div>

        <p className="eyebrow-mono">Last 30 days</p>
        <div className={styles.charts}>
          <LineChart
            title="Analyses per day"
            current="today 143"
            points={ANALYSES_PER_DAY}
            ticks={CHART_TICKS}
            reference={{ value: 200, label: 'site limit 200' }}
            summary="Analyses per day, last 30 days. Today 143."
            table={table}
          />
          <LineChart
            title="CPU time per day"
            current="today 41 min"
            points={CPU_PER_DAY}
            ticks={CHART_TICKS}
            summary="CPU time per day in minutes, last 30 days. Today 41."
            table={table}
          />
          <LineChart
            title="Failures per day"
            current="today 6"
            points={FAILURES_PER_DAY}
            ticks={CHART_TICKS}
            annotation="Oct 18: 21 failures, GitHub outage (12 GitHub unavailable)."
            summary="Failures per day, last 30 days. Today 6."
            table={table}
          />
        </div>
      </section>

      <section className={styles.section} aria-labelledby="switch-title">
        <h2 id="switch-title" className="eyebrow-mono">
          Switches
        </h2>
        <div className={styles.row}>
          <span id="maintenance-name" className={styles.hint}>
            Maintenance mode (admin, 40 × 24)
          </span>
          <Switch
            size="sm"
            checked={maintenance}
            onChange={setMaintenance}
            labelledBy="maintenance-name"
            describedBy="maintenance-state"
          />
          <span id="maintenance-state" className={styles.hint}>
            {maintenance ? 'On · shown to everyone who tries to build' : 'Off'}
          </span>
        </div>
        <div className={styles.row}>
          <Switch size="sm" checked={hidden} onChange={setHidden} label="Hidden from the gallery" />
          <span className={styles.hint}>Own label, as in a table cell</span>
          <Switch checked={hidden} onChange={setHidden} label="Hidden (public size, 44 × 26)" />
          <span className={styles.hint}>Public size, for comparison</span>
        </div>
      </section>
    </>
  )
}
