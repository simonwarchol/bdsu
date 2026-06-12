import { useEffect, useMemo, useState } from 'react'
import {
  TAB_NAMES,
  tabCsvUrl,
  buildModel,
  differentialAppliesToRole,
  differentialEligible,
  computeYear,
  formatMoney as fmt,
} from './data.js'

// ID of the "BDS Site Data" Google Sheet (File > Share > Anyone with the link).
const SHEET_ID = 'PASTE_NEW_SHEET_ID_HERE'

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

export default function App() {
  const [model, setModel] = useState(null)
  const [error, setError] = useState(null)
  const [role, setRole] = useState('Attorney')
  const [hireYear, setHireYear] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [selected, setSelected] = useState({})
  const [compareYear, setCompareYear] = useState(null)

  useEffect(() => {
    loadModel()
      .then((m) => {
        setModel(m)
        // Default to the email's framing: "In 2027, I would be making..."
        setCompareYear(m.years.includes(2027) ? 2027 : m.years[0])
      })
      .catch((err) => setError(err.message))
  }, [])

  const hireYears = useMemo(() => {
    if (!model) return []
    return Object.keys(model.salaries[role] ?? {}).sort((a, b) => b - a)
  }, [model, role])

  if (error) return <p>Error loading spreadsheet: {error}</p>
  if (!model) return <p>Loading salary data…</p>

  const yearNum = hireYear ? Number(hireYear) : null

  const roleDiffs = model.differentials.filter((d) => differentialAppliesToRole(d, role))
  const unionDiffs = roleDiffs.filter((d) => d.proposal === 'Union')
  const bdsStacking = roleDiffs.filter((d) => d.proposal === 'BDS' && d.stacks)
  // Non-stacking BDS differentials (General Staff functional positions) are
  // mutually exclusive, so they render as a single dropdown.
  const bdsPickOne = roleDiffs.filter((d) => d.proposal === 'BDS' && !d.stacks)
  const pickOneSelected = bdsPickOne.find((d) => selected[d.id])?.id ?? ''

  const selection = { role, hireYear: yearNum, isAdmin, selectedIds: selected }
  const results = yearNum ? model.years.map((y) => computeYear(model, selection, y)) : []
  const current = results.find((r) => r.year === compareYear)

  const changeRole = (r) => {
    setRole(r)
    setHireYear('')
    setIsAdmin(false)
    setSelected({})
  }

  const diffLabel = (d) => {
    const amount = d.amount == null ? 'amount TBD' : fmt(d.amount)
    const from = d.fromYear != null ? `, from year ${d.fromYear}` : ''
    return `${d.title} (${amount}${from})`
  }

  const checkbox = (d) => (
    <label key={d.id} style={{ display: 'block' }} title={d.note}>
      <input
        type="checkbox"
        disabled={d.amount == null}
        checked={!!selected[d.id]}
        onChange={(e) => setSelected({ ...selected, [d.id]: e.target.checked })}
      />
      {diffLabel(d)}
      {yearNum && d.fromYear != null && !differentialEligible(d, yearNum, compareYear) && (
        <em> — not yet eligible in {compareYear}</em>
      )}
    </label>
  )

  return (
    <div>
      <h1>BDS vs. Union Salary Comparison</h1>
      <p>
        I am a{' '}
        <select value={role} onChange={(e) => changeRole(e.target.value)}>
          {model.roles.map((r) => (
            <option key={r.role} value={r.role}>{r.role}</option>
          ))}
        </select>{' '}
        and I was hired in{' '}
        <select value={hireYear} onChange={(e) => setHireYear(e.target.value)}>
          <option value="">— select year —</option>
          {hireYears.map((y) => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>
        .
      </p>
      {role === 'General Staff' && (
        <p>
          <label>
            <input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} />
            I hold an &ldquo;Admin&rdquo; title ({ADMIN_TITLES}) — experience counts from step 0
          </label>
        </p>
      )}
      <fieldset>
        <legend>My differentials under the union&rsquo;s proposal would be:</legend>
        {unionDiffs.map(checkbox)}
      </fieldset>
      <fieldset>
        <legend>My differentials under BDS&rsquo;s proposal would be:</legend>
        {bdsStacking.map(checkbox)}
        {bdsPickOne.length > 0 && (
          <label style={{ display: 'block' }}>
            Functional position (only one applies):{' '}
            <select
              value={pickOneSelected}
              onChange={(e) => {
                const next = { ...selected }
                for (const d of bdsPickOne) delete next[d.id]
                if (e.target.value) next[e.target.value] = true
                setSelected(next)
              }}
            >
              <option value="">— none —</option>
              {bdsPickOne.map((d) => (
                <option key={d.id} value={d.id}>{diffLabel(d)}</option>
              ))}
            </select>
          </label>
        )}
      </fieldset>
      {yearNum && current && (
        <>
          <p>
            In{' '}
            <select value={compareYear} onChange={(e) => setCompareYear(Number(e.target.value))}>
              {model.years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
            , I would be making <b>{fmt(current.bds)}</b> under BDS&rsquo;s counter or{' '}
            <b>{fmt(current.union)}</b> under the union&rsquo;s counter
            {current.unionStep != null && <> (step {current.unionStep})</>}.
          </p>
          <table border="1" cellPadding="6">
            <thead>
              <tr>
                <th>Year</th>
                <th>{model.bdsLabel}</th>
                <th>{model.unionLabel}</th>
                <th>Difference</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.year}>
                  <td>{r.year}</td>
                  <td>{fmt(r.bds)}</td>
                  <td>
                    {fmt(r.union)}
                    {r.unionStep != null && <> (step {r.unionStep})</>}
                  </td>
                  <td>{r.bds != null && r.union != null ? fmt(r.union - r.bds) : 'N/A'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <small>Salaries shown are before any differentials not selected above. Differentials
            with a &ldquo;from year&rdquo; only count in years where the service requirement is met.</small>
          </p>
        </>
      )}
    </div>
  )
}
