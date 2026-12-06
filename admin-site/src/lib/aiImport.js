/**
 * Extract trainee marks from an uploaded file with Gemini (Firebase AI Logic).
 *
 * PDF and image files are sent to Gemini directly. Word (.docx) and Excel
 * (.xlsx/.xls/.csv) files are first converted to text/HTML tables in the
 * browser, because Gemini does not read those formats natively.
 *
 * Setup (one time, Firebase console): Build → AI Logic → Get started →
 * "Gemini Developer API". Enabling App Check is strongly recommended.
 */
import { getAI, getGenerativeModel, GoogleAIBackend, Schema } from 'firebase/ai'
import { app } from '../firebase'

// Gemini model names change as Google retires versions. These are tried in
// order; the first one Google accepts is remembered in this browser.
// All are available on the Spark (no-cost) plan through the Gemini
// Developer API. Legacy 1.x/2.x models are shut down.
//  - gemini-3.8-flash: accurate, versatile; best for reading mark sheets
//  - gemini-4-hydrogen: recommended flagship efficiency model
//  - gemini-flash-latest: alias that always points at the current Flash model
//  - gemini-3.5-flash-lite: fastest, last resort
const MODELS = ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-flash-latest', 'gemini-3.5-flash-lite']
const MODEL_KEY = 'enota.geminiModel'
const MAX_BYTES = 15 * 1024 * 1024 // stay under the inline-data limit

export const ACCEPTED = '.pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.xls,.csv'

const schema = Schema.object({
  properties: {
    students: Schema.array({
      items: Schema.object({
        properties: {
          firstName: Schema.string({ description: 'Given name(s), as written' }),
          lastName: Schema.string({ description: 'Family name, as written' }),
          regNumber: Schema.string({ description: 'Registration number, e.g. KSP0101998. Empty string if missing.' }),
          gender: Schema.string({ description: 'Male, Female, or empty string if not stated' }),
          faculty: Schema.string({ description: "The trainee's faculty/programme exactly as written in the sheet's faculty column. Empty string if the sheet has no faculty for this trainee." }),
          marks: Schema.array({
            items: Schema.object({
              properties: {
                course: Schema.string({ description: 'Course or module name in UPPER CASE' }),
                score: Schema.number({ description: 'Score as a percentage from 0 to 100' }),
              },
            }),
          }),
        },
        optionalProperties: ['gender', 'faculty'],
      }),
    }),
    warnings: Schema.array({ items: Schema.string(), description: 'Anything unclear: unreadable cells, scores not out of 100, merged names, etc.' }),
  },
})

const models = {}
let ai
function getModel(name) {
  if (!models[name]) {
    // App Check tokens are attached automatically; limited-use tokens add
    // replay protection for Gemini calls.
    ai = ai || getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true })
    models[name] = getGenerativeModel(ai, {
      model: name,
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0 },
    })
  }
  return models[name]
}

const isModelMissing = err => /NOT_FOUND|404|not found|is not supported/i.test(String(err?.message || ''))

/** Generate with the first model name Google accepts. */
async function generate(request) {
  let remembered = ''
  try { remembered = localStorage.getItem(MODEL_KEY) || '' } catch { /* storage blocked */ }
  const order = [...new Set([remembered, ...MODELS].filter(Boolean))]
  let lastErr
  for (const name of order) {
    try {
      const result = await getModel(name).generateContent(request)
      try { localStorage.setItem(MODEL_KEY, name) } catch { /* ignore */ }
      return result
    } catch (err) {
      lastErr = err
      if (!isModelMissing(err)) throw err // App Check, quota, etc.: stop here
      if (name === remembered) { try { localStorage.removeItem(MODEL_KEY) } catch { /* ignore */ } }
    }
  }
  throw lastErr
}

const ext = name => (name.split('.').pop() || '').toLowerCase()

async function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1])
    r.onerror = reject
    r.readAsDataURL(file)
  })
}

/** Convert a file into Gemini content parts. */
export async function fileToParts(file) {
  if (file.size > MAX_BYTES) throw new Error('This file is larger than 15 MB. Split it into smaller files.')
  const e = ext(file.name)

  if (e === 'pdf' || file.type.startsWith('image/')) {
    const mimeType = e === 'pdf' ? 'application/pdf' : file.type
    return [{ inlineData: { data: await toBase64(file), mimeType } }]
  }
  if (e === 'docx') {
    const mammoth = await import('mammoth/mammoth.browser.js')
    const { value } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })
    return [{ text: `Document "${file.name}" converted to HTML:\n\n${value}` }]
  }
  if (['xlsx', 'xls', 'csv'].includes(e)) {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
    const sheets = wb.SheetNames.map(n => `### Sheet: ${n}\n${XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })}`)
    return [{ text: `Spreadsheet "${file.name}" converted to CSV:\n\n${sheets.join('\n\n')}` }]
  }
  throw new Error('Unsupported file type. Use PDF, an image, Word (.docx) or Excel (.xlsx, .xls, .csv).')
}

/**
 * @returns {Promise<{students: object[], warnings: string[]}>}
 */
export async function extractMarks(file, { faculty, knownCourses = [], modules = [], note = '' } = {}) {
  const parts = await fileToParts(file)
  const prompt = [
    'You extract trainee marks from academic mark sheets for eNOTA Portal (Rwanda).',
    `The sheet belongs to the faculty: ${faculty || 'unknown'}.`,
    modules.length
      ? `Extract ONLY these modules, using exactly these names: ${modules.join(', ')}. Ignore every other column or module in the sheet.`
      : knownCourses.length ? `Courses already used in this faculty (prefer these exact names when they match): ${knownCourses.join(', ')}.` : '',
    "- If the sheet has a faculty/programme/department column, copy each trainee's value into `faculty`; otherwise leave it empty. Never guess a faculty.",
    'Rules:',
    '- Return one entry per trainee. Keep names exactly as written; put the family name in lastName when it is clear, otherwise split on the last word.',
    '- Registration numbers look like KSP0101998; return them in UPPER CASE without spaces. Use an empty string if a row has none.',
    '- Convert every score to a percentage out of 100. If a column is out of another maximum (e.g. /20 or /50), scale it and add a warning.',
    '- Ignore totals, averages, ranks and grade-letter columns; only return per-course scores.',
    '- Never invent trainees, courses or scores. If a cell is unreadable, leave that course out for that trainee and add a warning.',
    note ? `Extra instructions from the admin: ${note}` : '',
  ].filter(Boolean).join('\n')

  const result = await generate([{ text: prompt }, ...parts])
  let data
  try {
    data = JSON.parse(result.response.text())
  } catch {
    throw new Error('The AI response could not be read. Try again, or try a clearer file.')
  }
  const warnings = [...(data.warnings || [])]
  const wanted = new Set(modules.map(m => m.toUpperCase()))
  const students = (data.students || []).map(s => {
    const firstName = (s.firstName || '').trim()
    const lastName = (s.lastName || '').trim()
    const marks = {}
    for (const m of s.marks || []) {
      const course = (m.course || '').trim().toUpperCase()
      if (!course) continue
      // Only the modules the admin selected are imported.
      if (wanted.size && !wanted.has(course)) {
        warnings.push(`${course} is not one of the selected modules and was ignored.`)
        continue
      }
      const score = toNumber(m.score)
      // A missing score must stay empty for the admin to fill in, never become 0.
      if (score === null) {
        warnings.push(`${firstName} ${lastName}: no readable score for ${course}, left empty.`.trim())
        continue
      }
      marks[course] = Math.round(score * 100) / 100
    }
    return {
      firstName,
      lastName,
      regNumber: (s.regNumber || '').replace(/\s+/g, '').toUpperCase(),
      gender: /^f/i.test(s.gender || '') ? 'Female' : /^m/i.test(s.gender || '') ? 'Male' : '',
      sheetFaculty: (s.faculty || '').trim(),
      marks,
    }
  })
  return { students, warnings: [...new Set(warnings)] }
}

/** A finite number from an AI value, or null (null, '', 'abs' and NaN are not scores). */
export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string' || !v.trim()) return null
  const n = Number(v.trim())
  return Number.isFinite(n) ? n : null
}

/** Friendlier messages for common AI Logic failures. */
export function aiErrorMessage(err) {
  const msg = String(err?.message || '')
  // Order matters: many errors mention the service URL, so match the cause.
  if (/app.?check|attestation|appCheck\//i.test(msg)) {
    return 'App Check blocked the request (this browser could not be verified). In the Firebase console open App Check → APIs → Firebase AI Logic and check the reCAPTCHA setup, or temporarily unenforce it. After fixing, reload in a private window: a failed check pauses App Check in this browser for 24 hours.'
  }
  if (/SERVICE_DISABLED|has not been used|API_NOT_ENABLED|api-not-enabled|is disabled/i.test(msg)) {
    return 'Gemini is not enabled for this Firebase project yet. In the Firebase console open Build → AI Logic → Get started and choose the Gemini Developer API.'
  }
  if (/quota|429|RESOURCE_EXHAUSTED/i.test(msg)) return 'The AI quota has been reached. Wait a minute and try again.'
  if (/not found|404|is not supported/i.test(msg) && /model/i.test(msg)) return 'The Gemini model is not available for this project. Contact the developer to update the model name.'
  if (/PERMISSION_DENIED|403/i.test(msg)) return 'Google refused the request (permission denied). Check that AI Logic is set up for this project and that the site’s API key allows the Firebase AI Logic API.'
  if (/network|fetch/i.test(msg)) return 'No connection to the AI service. Check your internet and try again.'
  return msg || 'The file could not be processed.'
}
