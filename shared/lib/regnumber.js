/**
 * Registration numbers may be written with a two-digit intake-year prefix
 * ("26KSP0101998") or without it ("KSP0101998"). A search for either form
 * looks up both, so a trainee finds their results whichever way they were
 * recorded.
 */

export const normaliseReg = v => (v || '').replace(/\s+/g, '').toUpperCase()

/** "26KSP0101998" → "KSP0101998"; unchanged when there is no year prefix. */
export function baseReg(reg) {
  return normaliseReg(reg).replace(/^\d{2}(?=[A-Z])/, '')
}

/**
 * All spellings to look up for a search: what was typed, the number without a
 * year prefix, and the number with each recent intake-year prefix
 * (five years back to next year). At most 10 values (Firestore `in` limit 30).
 */
export function regVariants(input, now = new Date()) {
  const typed = normaliseReg(input)
  if (!typed) return []
  const base = baseReg(typed)
  const yy = now.getFullYear() % 100
  const out = [typed, base]
  for (let y = yy + 1; y >= yy - 5; y--) out.push(`${String((y + 100) % 100).padStart(2, '0')}${base}`)
  return [...new Set(out)].slice(0, 10)
}

/**
 * Group found records by the exact registration number they were saved
 * under. The group matching what was typed comes first.
 */
export function groupByReg(records, typed) {
  const want = normaliseReg(typed)
  const groups = new Map()
  for (const r of records) {
    const reg = normaliseReg(r.regNumber)
    if (!groups.has(reg)) groups.set(reg, [])
    groups.get(reg).push(r)
  }
  return [...groups.entries()]
    .map(([reg, list]) => ({ reg, records: list, exact: reg === want }))
    .sort((a, b) => (b.exact - a.exact) || a.reg.localeCompare(b.reg))
}

/**
 * The one registration number to show for a search:
 *  - the number exactly as typed, when it has results (other spellings are
 *    not shown);
 *  - otherwise the number without the year prefix;
 *  - otherwise the most recent year-prefixed spelling.
 */
export function pickRegGroup(groups) {
  if (!groups.length) return null
  const exact = groups.find(g => g.exact)
  if (exact) return exact
  const plain = groups.find(g => !/^\d{2}/.test(g.reg))
  if (plain) return plain
  return [...groups].sort((a, b) => b.reg.localeCompare(a.reg))[0]
}
