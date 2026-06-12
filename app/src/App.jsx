import { useEffect, useMemo, useRef, useState } from 'react'
import embed from 'vega-embed'
import {
  TAB_NAMES,
  tabCsvUrl,
  buildModel,
  differentialAppliesToRole,
  computeYear,
  formatMoney as fmt,
} from './data.js'

// ID of the "BDS Site Data" Google Sheet (File > Share > Anyone with the link).
const SHEET_ID = '12Yl_4roUPenr1sppHd9qa1dYwAc0I4zysiKJZK-Do_o'

const ADMIN_TITLES =
  'Administrative Assistant, File Clerk, Legal Assistant, Mail Services, Receptionist'

async function loadModel() {
  const entries = await Promise.all(
    Object.entries(TAB_NAMES).map(async ([key, tabName]) => {
      const res = await fetch(tabCsvUrl(SHEET_ID, tabName))
      if (!res.ok) throw new Error(`Failed to fetch tab "${tabName}" (${res.status})`)
      return [key, await res.text()]
    })
  )
  return buildModel(Object.fromEntries(entries))
}

function Chart({ results }) {
  const ref = useRef(null)
  useEffect(() => {
    if (!ref.current) return
    const values = results.flatMap((r) => [
      { year: String(r.year), proposal: 'BDS', salary: r.bds },
      { year: String(r.year), proposal: 'Union', salary: r.union },
    ]).filter((d) => d.salary != null)
    const spec = {
      $schema: 'https://vega.github.io/schema/vega-lite/v6.json',
      width: 'container',
      height: 200,
      background: 'transparent',
      data: { values },
      encoding: {
        x: { field: 'year', type: 'nominal', axis: { labelAngle: 0, title: null } },
        y: {
          field: 'salary',
          type: 'quantitative',
          axis: { format: '$,.0f', title: null },
          // Headroom above the highest point so the value labels don't clip
          scale: { domainMax: Math.max(...values.map((d) => d.salary)) * 1.08 },
        },
        color: {
          field: 'proposal',
          // Colorblind-safe Okabe-Ito pair: BDS orange, Union blue
          scale: { domain: ['BDS', 'Union'], range: ['#e69f00', '#0072b2'] },
          legend: { title: null, orient: 'top', labelFontSize: 14, symbolSize: 180 },
        },
      },
      layer: [
        {
          mark: { type: 'line', strokeWidth: 2.5, point: { size: 60 }, tooltip: true },
          encoding: {
            tooltip: [
              { field: 'proposal', title: 'Proposal' },
              { field: 'year', title: 'Year' },
              { field: 'salary', title: 'Salary', format: '$,.0f' },
            ],
          },
        },
        // Union labels above the line, BDS labels below, so they never collide
        {
          transform: [{ filter: "datum.proposal === 'Union'" }],
          mark: { type: 'text', dy: -14, fontSize: 11, fontWeight: 600, fill: '#71717a' },
          encoding: { text: { field: 'salary', type: 'quantitative', format: '$,.0f' } },
        },
        {
          transform: [{ filter: "datum.proposal === 'BDS'" }],
          mark: { type: 'text', dy: 16, fontSize: 11, fontWeight: 600, fill: '#71717a' },
          encoding: { text: { field: 'salary', type: 'quantitative', format: '$,.0f' } },
        },
      ],
      config: {
        font: 'system-ui, sans-serif',
        axis: {
          gridColor: '#efefec',
          domainColor: '#e7e7e2',
          tickColor: '#e7e7e2',
          labelColor: '#71717a',
        },
        view: { stroke: null },
        legend: { layout: { top: { anchor: 'middle' } }, labelColor: '#1c1c1c' },
      },
    }
    const result = embed(ref.current, spec, { actions: false })
    return () => result.then((r) => r.finalize())
  }, [results])
  return <div ref={ref} style={{ width: '100%' }} />
}

export default function App() {
  const [model, setModel] = useState(null)
  const [error, setError] = useState(null)
  const [role, setRole] = useState('Attorney')
  const [hireYear, setHireYear] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [selected, setSelected] = useState({})

  useEffect(() => {
    loadModel().then(setModel).catch((err) => setError(err.message))
  }, [])

  const hireYears = useMemo(() => {
    if (!model) return []
    return Object.keys(model.salaries[role] ?? {}).sort((a, b) => b - a)
  }, [model, role])

  if (error) return <p className="status">Error loading spreadsheet: {error}</p>
  if (!model) return <p className="status">Loading salary data…</p>

  const yearNum = hireYear ? Number(hireYear) : null

  const roleDiffs = model.differentials.filter((d) => differentialAppliesToRole(d, role))
  // Auto rows (seniority/longevity) apply from hire year - no user input needed
  const autoDiffs = roleDiffs.filter((d) => d.auto)
  const toggleDiffs = roleDiffs.filter((d) => !d.auto && d.stacks)
  // Non-stacking rows (General Staff functional positions) are mutually
  // exclusive, so they act as pick-one chips.
  const pickOneDiffs = roleDiffs.filter((d) => !d.auto && !d.stacks)
  const pickOneSelected = pickOneDiffs.find((d) => selected[d.id])?.id ?? ''

  const selection = { role, hireYear: yearNum, isAdmin, selectedIds: selected }
  const results = yearNum ? model.years.map((y) => computeYear(model, selection, y)) : null

  const changeRole = (r) => {
    setRole(r)
    setHireYear('')
    setIsAdmin(false)
    setSelected({})
  }

  // Compact money: $7,000 -> $7k (used in the dense differential rows)
  const short = (n) => (n == null ? '—' : n % 1000 === 0 ? `$${n / 1000}k` : fmt(n))
  const noAmounts = (d) => d.bdsAmount == null && d.unionAmount == null

  const checkboxRow = (d) => (
    <label key={d.id} className="diff-row" title={d.note}>
      <input
        type="checkbox"
        disabled={noAmounts(d)}
        checked={!!selected[d.id]}
        onChange={(e) => setSelected({ ...selected, [d.id]: e.target.checked })}
      />
      <span className="diff-name">{d.title}</span>
      <span className="amt">{short(d.bdsAmount)} / {short(d.unionAmount)}</span>
    </label>
  )

  // Auto rows show as locked checkboxes: checked once the hire year qualifies
  // for either proposal within the displayed years (per-year math still
  // applies each side's own from-year in the totals).
  // First displayed year in which either proposal's tenure rule is met
  const autoStartYear = (d) => {
    if (yearNum == null) return null
    const sideOn = (y, amount, fromYear) => amount != null && (fromYear == null || y - yearNum >= fromYear)
    return (
      model.years.find(
        (y) => sideOn(y, d.bdsAmount, d.bdsFromYear) || sideOn(y, d.unionAmount, d.unionFromYear)
      ) ?? null
    )
  }

  const autoRow = (d) => {
    const startYear = autoStartYear(d)
    return (
      <label
        key={d.id}
        className="diff-row"
        title={`${d.note ? `${d.note} ` : ''}Applied automatically based on hire year (BDS yr ${d.bdsFromYear}+ · Union yr ${d.unionFromYear}+).`}
      >
        <input type="checkbox" disabled checked={startYear != null} />
        <span className="diff-name">{d.title}</span>
        <span className="amt">
          {short(d.bdsAmount)} yr {d.bdsFromYear}+ / {short(d.unionAmount)} yr {d.unionFromYear}+
          {startYear != null && startYear !== model.years[0] && ` · from ${startYear}`}
        </span>
      </label>
    )
  }

  const article = /^[aeiou]/i.test(role) ? 'an' : 'a'

  const last = results?.[results.length - 1]
  const totalDiff =
    results?.every((r) => r.bds != null && r.union != null)
      ? results.reduce((sum, r) => sum + (r.union - r.bds), 0)
      : null

  return (
    <div className="page">
      <h1 className="page-title">BDSU Salary Comparison</h1>

      <section className="card">
        <p className="sentence">
          I&rsquo;m {article}{' '}
          <select value={role} onChange={(e) => changeRole(e.target.value)} aria-label="Role">
            {model.roles.map((r) => (
              <option key={r.role} value={r.role}>{r.role}</option>
            ))}
          </select>{' '}
          hired in{' '}
          <select value={hireYear} onChange={(e) => setHireYear(e.target.value)} aria-label="Hire year">
            <option value="" disabled hidden>select year</option>
            {hireYears.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </p>
        {(toggleDiffs.length > 0 || pickOneDiffs.length > 0 || role === 'General Staff') && (
          <div className="diffs">
            <h3 className="group-label">Differentials <span className="amt">BDS / Union</span></h3>
            <div className="diff-grid">
              {role === 'General Staff' && (
                <label className="diff-row" title={ADMIN_TITLES}>
                  <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} />
                  <span className="diff-name">Admin title</span>
                  <span className="amt">step 0 start</span>
                </label>
              )}
              {toggleDiffs.map(checkboxRow)}
              {autoDiffs.map(autoRow)}
            </div>
            {pickOneDiffs.length > 0 && (
              <label className="position">
                Position (BDS only):{' '}
                <select
                  value={pickOneSelected}
                  onChange={(e) => {
                    const next = { ...selected }
                    for (const p of pickOneDiffs) delete next[p.id]
                    if (e.target.value) next[e.target.value] = true
                    setSelected(next)
                  }}
                >
                  <option value="">none</option>
                  {pickOneDiffs.map((d) => (
                    <option key={d.id} value={d.id}>{d.title} ({short(d.bdsAmount)})</option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
      </section>

      {results ? (
        <>
          <section className="card">
            <Chart results={results} />
          </section>
          <section className="stats">
            <div className="card stat">
              <div className="value bds">{fmt(last.bds)}</div>
              <div className="label">BDS in {last.year}</div>
            </div>
            <div className="card stat">
              <div className="value union">{fmt(last.union)}</div>
              <div className="label">Union in {last.year}</div>
            </div>
            <div className="card stat">
              <div className={`value ${totalDiff != null && totalDiff < 0 ? 'negative' : 'positive'}`}>
                {totalDiff != null ? `${totalDiff >= 0 ? '+' : '−'}${fmt(Math.abs(totalDiff))}` : 'N/A'}
              </div>
              <div className="label">
                {totalDiff != null && totalDiff < 0 ? 'less' : 'more'} under the union, {results[0].year}–{last.year}
              </div>
            </div>
          </section>
          <details className="card breakdown">
            <summary>Yearly breakdown</summary>
            <table>
              <thead>
                <tr>
                  <th>Year</th>
                  <th>BDS</th>
                  <th>Union</th>
                  <th>Difference</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.year}>
                    <td>{r.year}</td>
                    <td>{fmt(r.bds)}</td>
                    <td>{fmt(r.union)}{r.unionStep != null && <small> (step {r.unionStep})</small>}</td>
                    <td>{r.bds != null && r.union != null ? fmt(r.union - r.bds) : 'N/A'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : null}
    </div>
  )
}
