/**
 * Matching imported marks against trainees already in the database.
 *
 * Rules agreed with the portal owner:
 * - The registration number identifies a trainee. A row whose reg number is
 *   already in the database belongs to that trainee: new course marks are
 *   added to their existing record instead of creating a duplicate.
 * - Nothing is matched on name alone automatically. A row whose reg number is
 *   unknown (or missing) but whose name matches an existing trainee must be
 *   confirmed by an admin.
 * - Same reg number but a different name is flagged for the admin.
 * - When a course already has a score and the sheet has a different one, the
 *   admin chooses which score is official.
 * - A trainee of a combined faculty (e.g. Multimedia Production) keeps ONE
 *   record; modules taken with an included faculty (e.g. Filmmaking and Video
 *   Production) are stored with a `sections` entry naming that faculty, so
 *   the transcript can group them.
 *
 * Pure functions only (no Firebase), so they can be unit-tested.
 */

const strip = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Upper-case name with accents and punctuation removed. */
export function normName(s) {
  return strip(s).toUpperCase().replace(/[^A-Z\s]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Sorted unique name words, ignoring which field they were written in. */
export function nameTokens(first, last) {
  return [...new Set(normName(`${first || ''} ${last || ''}`).split(' ').filter(Boolean))].sort()
}

/**
 * Two names refer to the same written name when they have the same words in
 * any order ("UWASE Marie" = "Marie Uwase"), or when one is the other with
 * extra words and the shorter one still has at least two words
 * ("Jean Claude Habimana" vs "Jean Habimana" is NOT treated as equal, but
 * "Marie Aline Uwase" vs "Marie Uwase" is, because all words of the shorter
 * name appear in the longer one).
 */
export function sameName(a, b) {
  const ta = nameTokens(a.firstName, a.lastName)
  const tb = nameTokens(b.firstName, b.lastName)
  if (!ta.length || !tb.length) return false
  if (ta.length === tb.length) return ta.every((t, i) => t === tb[i])
  const [short, long] = ta.length < tb.length ? [ta, tb] : [tb, ta]
  return short.length >= 2 && short.every(t => long.includes(t))
}

export const normReg = r => (r || '').replace(/\s+/g, '').toUpperCase()

/**
 * Group marks records into trainees (one per reg number).
 * @returns {{ byReg: Map<string, Trainee>, trainees: Trainee[] }}
 */
export function buildTraineeIndex(records) {
  const byReg = new Map()
  for (const r of records) {
    const reg = normReg(r.regNumber)
    if (!reg || reg === 'N/A') continue
    if (!byReg.has(reg)) byReg.set(reg, { reg, firstName: r.firstName, lastName: r.lastName, gender: r.gender, records: [] })
    byReg.get(reg).records.push(r)
  }
  return { byReg, trainees: [...byReg.values()] }
}

/**
 * Which existing record of this trainee should receive marks for
 * `sheetFaculty`?
 *  1. their record in that same faculty, else
 *  2. their record in a combined faculty that includes `sheetFaculty`
 *     (e.g. a Multimedia record receives Filmmaking modules), else
 *  3. null → a new record in `sheetFaculty` is created for this trainee.
 */
export function findTargetRecord(trainee, sheetFaculty, faculties) {
  if (!trainee) return null
  const same = trainee.records.find(r => r.faculty === sheetFaculty)
  if (same) return same
  const parent = faculties.find(f => f.name === sheetFaculty)?.parent
  if (parent) {
    const combined = trainee.records.find(r => r.faculty === parent)
    if (combined) return combined
  }
  return null
}

/**
 * Classify one imported row.
 * kind:
 *  - 'existing'       reg number found and the names agree
 *  - 'name-mismatch'  reg number found but the name is different → admin decides
 *  - 'name-only'      reg number unknown/missing but the name matches someone → admin decides
 *  - 'new'            nobody matches → a new trainee
 */
export function analyseRow(row, index) {
  const reg = normReg(row.regNumber)
  const known = reg ? index.byReg.get(reg) : null
  if (known) {
    return sameName(row, known)
      ? { kind: 'existing', trainee: known, candidates: [] }
      : { kind: 'name-mismatch', trainee: known, candidates: [] }
  }
  const candidates = index.trainees.filter(t => sameName(row, t))
  return candidates.length ? { kind: 'name-only', trainee: null, candidates } : { kind: 'new', trainee: null, candidates: [] }
}

const filled = v => v !== undefined && v !== null && v !== ''

/** Courses where the record already has a score that differs from the sheet. */
export function scoreConflicts(rowMarks, target, courses) {
  if (!target) return []
  const out = []
  for (const course of courses) {
    const incoming = rowMarks[course]
    const existing = target.marks?.[course]
    if (!filled(incoming) || !filled(existing)) continue
    if (Number(incoming) !== Number(existing)) out.push({ course, existing: Number(existing), incoming: Number(incoming) })
  }
  return out
}

/**
 * Faculty that teaches `course`, for grouping a combined-faculty record.
 * Looks the course up in the course catalogue (its own tags, ignoring the
 * combined faculty itself). Returns '' when unknown.
 */
export function sectionFromCatalog(catalog, course, recordFaculty) {
  const c = catalog.find(x => (x.title || '').toUpperCase() === course)
  if (!c) return ''
  const all = [].concat(c.tags || c.faculties || c.faculty || []).filter(Boolean)
  // A module the record's own faculty also teaches (e.g. a shared Final
  // Project) stays under the record's own heading.
  if (recordFaculty && all.includes(recordFaculty)) return ''
  return all[0] || ''
}

/**
 * Merge a row into its target record (or describe a new record).
 * @param choices { [course]: 'existing' | 'incoming' } for conflicting scores
 * @returns {{ marks, sections }}
 */
export function mergeMarks({ rowMarks, courses, target, choices = {}, sheetFaculty, recordFaculty, catalog = [] }) {
  const marks = { ...(target?.marks || {}) }
  const sections = { ...(target?.sections || {}) }
  for (const course of courses) {
    const incoming = rowMarks[course]
    if (!filled(incoming)) continue
    const existing = marks[course]
    if (filled(existing) && Number(existing) !== Number(incoming)) {
      if (choices[course] === 'incoming') marks[course] = incoming
      // 'existing' (or no choice) keeps the official score already saved
    } else {
      marks[course] = incoming
    }
    // Remember which included faculty taught this module.
    if (recordFaculty !== sheetFaculty) sections[course] = sheetFaculty
    else if (!sections[course]) {
      const s = sectionFromCatalog(catalog, course, recordFaculty)
      if (s) sections[course] = s
    }
  }
  return { marks, sections }
}

/** Faculty that teaches a module, from the course catalogue ('' if unknown). */
export function courseFaculty(catalog, course) {
  return sectionFromCatalog(catalog, (course || '').toUpperCase(), '')
}

/**
 * Faculty proposed for a NEW record when a row's modules come from several
 * faculties: the single faculty, or the combined faculty that includes all
 * of them (e.g. Filmmaking + Photography → Multimedia Production), else ''.
 */
export function proposeRecordFaculty(groupFaculties, faculties) {
  const list = [...new Set(groupFaculties.filter(Boolean))]
  if (list.length === 1) return list[0]
  const parents = list.map(f => faculties.find(x => x.name === f)?.parent || '')
  const combined = parents[0]
  if (combined && parents.every(p => p === combined)) return combined
  if (list.includes(combined) && parents.filter(Boolean).every(p => p === combined)) return combined
  return ''
}

export const SEPARATE = '__SEPARATE__'

/**
 * Where one imported row's marks will be written.
 * Modules are grouped by the faculty that teaches them; each group goes to
 * the trainee's existing record for that faculty (or the combined record
 * that includes it). Groups without an existing record go to ONE new record
 * in `newRecordFaculty`, or to one new record per faculty when it is
 * SEPARATE (or unknown).
 * @returns {{ target: object|null, recordFaculty: string, groups: {faculty, courses}[] }[]}
 */
export function planRow({ rowMarks, courses, trainee, faculties, facultyOf, newRecordFaculty }) {
  const groups = new Map()
  for (const c of courses) {
    if (!filled(rowMarks[c])) continue
    const f = facultyOf(c)
    if (!groups.has(f)) groups.set(f, [])
    groups.get(f).push(c)
  }
  const writes = new Map()
  for (const [faculty, list] of groups) {
    const target = findTargetRecord(trainee, faculty, faculties)
    const recordFaculty = target ? target.faculty
      : (newRecordFaculty && newRecordFaculty !== SEPARATE ? newRecordFaculty : faculty)
    const key = target ? `t:${target.id}` : `n:${recordFaculty}`
    if (!writes.has(key)) writes.set(key, { target, recordFaculty, groups: [] })
    writes.get(key).groups.push({ faculty, courses: list })
  }
  return [...writes.values()]
}

/** Apply all groups of one write, in order, onto its target. */
export function mergeWrite(write, { rowMarks, choices = {}, catalog = [] }) {
  let state = write.target ? { ...write.target } : { marks: {}, sections: {} }
  for (const g of write.groups) {
    const { marks, sections } = mergeMarks({
      rowMarks, courses: g.courses, target: state, choices,
      sheetFaculty: g.faculty, recordFaculty: write.recordFaculty, catalog,
    })
    state = { ...state, marks, sections }
  }
  return { marks: state.marks, sections: state.sections }
}

/** Faculties a course is tagged to (what the admin chose). */
export function courseTags(catalog, course) {
  const c = catalog.find(x => (x.title || '').toUpperCase() === (course || '').toUpperCase())
  if (!c) return []
  return [...new Set([].concat(c.tags && c.tags.length ? c.tags : (c.faculties || c.faculty || [])).filter(Boolean))]
}

const facWords = s => normName(String(s).replace(/&/g, ' AND ')).split(' ').filter(w => w && w !== 'AND' && w !== 'OF' && w !== 'THE')

/**
 * Match a faculty written in a sheet ("Filmmaking & Video Prod.") to a known
 * faculty name. Returns '' when nothing matches clearly.
 */
export function matchFacultyName(text, faculties) {
  if (!text || !text.trim()) return ''
  const exact = faculties.find(f => normName(f.name) === normName(text))
  if (exact) return exact.name
  const words = facWords(text)
  let best = '', bestScore = 0
  for (const f of faculties) {
    const fw = facWords(f.name)
    const hits = words.filter(w => fw.some(x => x === w || (w.length >= 4 && x.startsWith(w.replace(/\.$/, '')))))
    const score = hits.length / Math.max(words.length, 1)
    if (score > bestScore) { bestScore = score; best = f.name }
  }
  return bestScore >= 0.6 ? best : ''
}

/**
 * Which faculty a module's mark belongs to, for one row.
 *  - one-faculty mode: the selected faculty;
 *  - the row's faculty (from the sheet's faculty column or chosen by the
 *    admin) when given;
 *  - a module tagged to one faculty: that faculty;
 *  - a shared module (e.g. Final Project, tagged to every faculty): the
 *    trainee's own record for it. A Multimedia trainee's single record
 *    receives it. A trainee with records in two unrelated faculties, or a
 *    new trainee, is ambiguous → the admin must choose.
 * @returns {{ faculty: string, ambiguous: boolean, options: string[] }}
 */
export function resolveModuleFaculty({ course, catalog, trainee, rowFaculty, selectedFaculty, allMode, columnFaculty }) {
  if (!allMode) return { faculty: selectedFaculty, ambiguous: false, options: [] }
  if (rowFaculty) return { faculty: rowFaculty, ambiguous: false, options: [] }
  const tags = courseTags(catalog, course)
  if (!tags.length) return { faculty: columnFaculty || '', ambiguous: !columnFaculty, options: [] }
  if (tags.length === 1) return { faculty: tags[0], ambiguous: false, options: [] }
  // Shared module: use the trainee's own record(s) in those faculties.
  const mine = trainee ? [...new Set(trainee.records.map(r => r.faculty).filter(f => tags.includes(f)))] : []
  if (mine.length === 1) return { faculty: mine[0], ambiguous: false, options: [] }
  return { faculty: '', ambiguous: true, options: mine.length ? mine : tags }
}
