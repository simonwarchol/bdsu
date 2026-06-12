// Data layer for the BDSU salary tool: CSV parsing, model building from the
// "BDS Site Data" Google Sheet tabs, and salary computation. No React here so
// it can be exercised directly in Node.

export const TAB_NAMES = {
  roles: 'Roles',
  salaries: 'Current Salaries',
  proposals: 'Proposals',
  stepScale: 'Union Step Scale',
  differentials: 'Differentials',
}

export function tabCsvUrl(sheetId, tabName) {
  // gviz by tab name (no per-tab gid needed). Caveat: if the tab name does
  // not exist Google silently returns the first tab, so buildModel validates
  // headers per tab and throws a descriptive error in that case.
  return `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`
}

// Minimal CSV parser that handles quoted fields containing commas
export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') {
        inQuotes = false
      } else {
        field += c
      }
    } else if (c === '"') {
      inQuotes = true
    } else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      rows.push(row)
      row = []
    } else {
      field += c
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function parseNumber(s) {
  if (s == null) return null
  const str = String(s).trim()
  if (str === '') return null
  const n = Number(str.replace(/[$,]/g, ''))
  return Number.isFinite(n) ? n : null
}

// Turn raw CSV rows into objects keyed by (trimmed) header text, after
// verifying the expected headers are present.
function asObjects(rows, tabName, requiredHeaders) {
  const header = (rows[0] || []).map((h) => String(h).trim())
  for (const h of requiredHeaders) {
    if (!header.includes(h)) {
      throw new Error(
        `Tab "${tabName}" is missing the "${h}" column (saw: ${header.filter(Boolean).join(', ')}). ` +
          `Check that the Google Sheet has a tab named exactly "${tabName}".`
      )
    }
  }
  return rows
    .slice(1)
    .filter((r) => r.some((c) => String(c).trim() !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, String(r[i] ?? '').trim()])))
}

// csvTexts: { roles, salaries, proposals, stepScale, differentials } raw CSV strings
export function buildModel(csvTexts) {
  const rolesRows = asObjects(parseCsv(csvTexts.roles), TAB_NAMES.roles, ['Role', 'Scale Group'])
  const salaryRows = asObjects(parseCsv(csvTexts.salaries), TAB_NAMES.salaries, [
    'Role', 'Hire Year', 'Current Salary', 'Union Starting Step',
  ])
  const proposalRows = asObjects(parseCsv(csvTexts.proposals), TAB_NAMES.proposals, [
    'Proposal Name', 'Method', 'Value',
  ])
  const scaleRaw = parseCsv(csvTexts.stepScale)
  asObjects(scaleRaw, TAB_NAMES.stepScale, ['Scale Group', 'Step'])
  const diffRows = asObjects(parseCsv(csvTexts.differentials), TAB_NAMES.differentials, [
    'Role', 'Differential', 'BDS Amount', 'BDS From Year', 'Union Amount', 'Union From Year', 'Stacks', 'Auto',
  ])

  const roles = rolesRows.map((r) => ({ role: r['Role'], scaleGroup: r['Scale Group'] }))

  // salaries[role][hireYear] = { current, startStep }
  const salaries = {}
  for (const r of salaryRows) {
    const year = parseNumber(r['Hire Year'])
    if (year == null) continue
    ;(salaries[r['Role']] ??= {})[year] = {
      current: parseNumber(r['Current Salary']),
      startStep: parseNumber(r['Union Starting Step']),
    }
  }

  const bdsProposal = proposalRows.find((p) => p['Method'].toUpperCase() === 'ADD')
  const unionProposal = proposalRows.find((p) => p['Method'].toUpperCase() === 'STEP_SCALE')
  if (!bdsProposal || !unionProposal) {
    throw new Error('Proposals tab must contain one ADD row (BDS) and one STEP_SCALE row (Union).')
  }

  // Year columns of the step scale tab are the 4-digit headers (2026, 2027, ...)
  const scaleHeader = scaleRaw[0].map((h) => String(h).trim())
  const years = scaleHeader.filter((h) => /^\d{4}$/.test(h)).map(Number)
  if (years.length === 0) throw new Error('Union Step Scale tab has no year columns.')

  // stepScale[scaleGroup][step][year] = salary
  const stepScale = {}
  let maxStep = 0
  for (const row of scaleRaw.slice(1)) {
    const get = (name) => String(row[scaleHeader.indexOf(name)] ?? '').trim()
    const group = get('Scale Group')
    const step = parseNumber(get('Step'))
    if (!group || step == null) continue
    maxStep = Math.max(maxStep, step)
    const byYear = {}
    for (const y of years) byYear[y] = parseNumber(get(String(y)))
    ;(stepScale[group] ??= {})[step] = byYear
  }

  // One row per situation, with each proposal's amount side by side.
  // A blank amount means that proposal does not offer the differential.
  const differentials = diffRows.map((r, i) => ({
    id: `diff-${i}`,
    rolesCell: r['Role'], // 'All' or comma-separated role names
    title: r['Differential'],
    bdsAmount: parseNumber(r['BDS Amount']),
    bdsFromYear: parseNumber(r['BDS From Year']),
    unionAmount: parseNumber(r['Union Amount']),
    unionFromYear: parseNumber(r['Union From Year']),
    stacks: r['Stacks'].toLowerCase() !== 'no',
    auto: r['Auto'].toLowerCase() === 'yes', // applied from hire year, no checkbox
    note: r['Note'] ?? '',
  }))

  return {
    roles,
    salaries,
    bdsAdd: parseNumber(bdsProposal['Value']),
    bdsLabel: bdsProposal['Proposal Name'],
    unionLabel: unionProposal['Proposal Name'],
    years,
    stepScale,
    maxStep,
    differentials,
  }
}

export function differentialAppliesToRole(diff, role) {
  if (diff.rolesCell === 'All') return true
  return diff.rolesCell.split(',').map((s) => s.trim()).includes(role)
}

function sideValue(amount, fromYear, hireYear, inYear) {
  if (amount == null) return 0
  if (fromYear != null && inYear - hireYear < fromYear) return 0
  return amount
}

// selection: { role, hireYear, isAdmin, selectedIds: Set-like object {id: true} }
// Returns { year, bds, union, unionStep } for one comparison year.
export function computeYear(model, selection, year) {
  const { role, hireYear, isAdmin, selectedIds } = selection
  const roleInfo = model.roles.find((r) => r.role === role)
  const entry = model.salaries[role]?.[hireYear]
  if (!roleInfo || !entry) return { year, bds: null, union: null, unionStep: null }

  const anchorYear = model.years[0]
  // BDS: current + ADD amount applied in the anchor year and every year after
  const bdsBase = entry.current != null ? entry.current + model.bdsAdd * (year - anchorYear + 1) : null

  // Union: walk up the step scale one step per year from the starting step.
  // "Admin" General Staff count experience from step 0 instead of step 1.
  let union = null
  let unionStep = null
  if (entry.startStep != null) {
    const adminShift = isAdmin && role === 'General Staff' ? 1 : 0
    unionStep = Math.min(model.maxStep, Math.max(0, entry.startStep - adminShift + (year - anchorYear)))
    union = model.stepScale[roleInfo.scaleGroup]?.[unionStep]?.[year] ?? null
  }

  let bdsExtra = 0
  let unionExtra = 0
  for (const d of model.differentials) {
    if (!differentialAppliesToRole(d, role)) continue
    // Auto rows (seniority/longevity) apply from hire year; others need a checkbox
    if (!d.auto && !selectedIds[d.id]) continue
    bdsExtra += sideValue(d.bdsAmount, d.bdsFromYear, hireYear, year)
    unionExtra += sideValue(d.unionAmount, d.unionFromYear, hireYear, year)
  }

  return {
    year,
    bds: bdsBase != null ? bdsBase + bdsExtra : null,
    union: union != null ? union + unionExtra : null,
    unionStep,
  }
}

export function formatMoney(n) {
  if (n == null) return 'N/A'
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
}
