/**
 * Programme completion, as set by the Super Admin in Admin → Faculties.
 *
 * Each faculty lists its required modules (`requiredModules` on the faculty
 * document). A combined faculty (e.g. Multimedia Production) requires the
 * required modules of every faculty it includes, plus its own extras.
 *
 * A trainee's programme is:
 *  - completed       every required module has a mark AND the average of the
 *                    required modules is at least 50%
 *  - not-met         every required module has a mark, average below 50%
 *  - in-progress     some required modules have no mark yet
 *  - none            no required modules are set for the faculty
 */
import { calculateGrade, PASS_MARK, toScore } from './grading.js'

const up = s => (s || '').trim().toUpperCase()

export function requiredModulesFor(faculties, facultyName) {
  const own = faculties.find(f => f.name === facultyName)?.requiredModules || []
  const included = faculties.filter(f => f.parent === facultyName).flatMap(f => f.requiredModules || [])
  return [...new Set([...included, ...own].map(up).filter(Boolean))]
}

export function programmeStatus(record, faculties) {
  const required = requiredModulesFor(faculties, record.faculty)
  if (!required.length) return { status: 'none', required, missing: [], done: 0, total: 0, average: null, grade: null }
  const marks = Object.fromEntries(Object.entries(record.marks || {}).map(([k, v]) => [up(k), v]))
  const missing = required.filter(m => toScore(marks[m]) === null)
  const scored = required.filter(m => toScore(marks[m]) !== null).map(m => toScore(marks[m]))
  const average = scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 100) / 100 : 0
  const base = { required, missing, done: required.length - missing.length, total: required.length, average, grade: calculateGrade(average) }
  if (missing.length) return { status: 'in-progress', ...base }
  return { status: average >= PASS_MARK ? 'completed' : 'not-met', ...base }
}

const SMALL = new Set(['and', 'of', 'the', 'for', 'in', 'to', '&'])
// Abbreviations stay in capitals (AI Filmmaking, ICT, 3D…).
const ACRONYMS = new Set(['ai', 'ict', 'it', 'tv', '3d', '2d', 'ui', 'ux', 'vr', 'ar', 'dj', 'pr', 'nad', 'ksp'])
const titleCase = s => (s || '').toLowerCase().split(' ').map((w, i) => (
  ACRONYMS.has(w) ? w.toUpperCase() : i && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)
)).join(' ')
const listText = names => names.map(titleCase).join(', ')

/** Wording agreed with the portal owner (transcript, results page, account). */
export function statusWording(st, traineeName, facultyName) {
  const name = traineeName || 'This trainee'
  const fac = titleCase(facultyName)
  switch (st.status) {
    case 'completed':
      return {
        label: 'Completed',
        title: 'PROGRAMME COMPLETED',
        text: `This is to certify that ${name} has completed all ${st.total} required modules of ${fac} and has met the requirements of the programme, with an overall grade of ${st.grade} (${st.average.toFixed(2)}%).`,
      }
    case 'not-met':
      return {
        label: 'Requirements not yet met',
        title: 'REQUIREMENTS NOT YET MET',
        text: `${name} has taken all ${st.total} required modules of ${fac}, but the programme average is ${st.average.toFixed(2)}%, below the ${PASS_MARK}% required. The programme will be recorded as completed once the average reaches ${PASS_MARK}%.`,
      }
    case 'in-progress':
      return {
        label: 'In progress',
        title: 'IN PROGRESS',
        text: `${name} has results for ${st.done} of ${st.total} required modules of ${fac}. Outstanding: ${listText(st.missing)}. This transcript shows results to date and is not a certificate of completion.`,
      }
    default:
      return null
  }
}

export const STATUS_STYLE = {
  completed: { badge: 'bg-emerald-500/15 text-emerald-200 border-emerald-400/30', pdf: [3, 95, 64] },
  'not-met': { badge: 'bg-amber-400/15 text-amber-200 border-amber-400/30', pdf: [180, 110, 0] },
  'in-progress': { badge: 'bg-white/10 text-muted border-white/15', pdf: [92, 107, 101] },
}

