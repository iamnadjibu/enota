import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  UploadCloud, Sparkles, FileText, X, ArrowLeft, Rocket, AlertTriangle, CheckCircle2, Trash2, Plus, RotateCcw, Loader2,
} from 'lucide-react'
import { collection, doc, onSnapshot, query, where, writeBatch } from 'firebase/firestore'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useToast, useConfirm } from '@shared/ui/feedback'
import { SelectField, Alert } from '@shared/ui/forms'
import { useFaculties, useInstitutions } from '@shared/lib/useCatalog'
import { visibleScope, asList, recordScope } from '@shared/lib/faculties'
import { buildMarkRecord, calculateGrade, toScore, summarise } from '@shared/lib/grading'
import { extractMarks, aiErrorMessage, ACCEPTED } from '../../lib/aiImport'
import { buildTraineeIndex, analyseRow, scoreConflicts, normReg, planRow, mergeWrite, courseFaculty, courseTags, proposeRecordFaculty, resolveModuleFaculty, matchFacultyName, SEPARATE } from '@shared/lib/matching'
import { ChipSelect } from '@shared/ui/forms'
import { PageHeader } from '../../components/ui'

const STEPS = ['Reading the file', 'Finding trainees and courses', 'Checking scores']
const ALL = '__ALL__'

export default function MarksImport() {
  const { isSuperAdmin, userData } = useAuth()
  const { faculties } = useFaculties()
  const institutions = useInstitutions()
  const toast = useToast()
  const confirm = useConfirm()
  const inputRef = useRef(null)

  const [file, setFile] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [faculty, setFaculty] = useState('')
  const [institution, setInstitution] = useState('')
  const [note, setNote] = useState('')
  const [phase, setPhase] = useState('upload') // upload | extracting | review | deploying | done
  const [step, setStep] = useState(0)
  const [error, setError] = useState('')
  const [rows, setRows] = useState([])
  const [courses, setCourses] = useState([])
  const [warnings, setWarnings] = useState([])
  const [catalog, setCatalog] = useState([])
  const [allRecords, setAllRecords] = useState([])
  // Admin decisions: identity[rowKey] and choices[rowKey][course]
  const [identity, setIdentity] = useState({})
  const [choices, setChoices] = useState({})
  // "All faculties" mode: faculty of each module column, and the faculty of
  // new records per row.
  const [colFaculty, setColFaculty] = useState({})
  const [newFaculty, setNewFaculty] = useState({})
  // Modules the admin says are in the file (only these are extracted).
  const [modules, setModules] = useState([])
  const [result, setResult] = useState(null)

  const scope = useMemo(
    () => isSuperAdmin ? faculties.map(f => f.name) : visibleScope(faculties, asList(userData?.faculty)),
    [isSuperAdmin, faculties, userData?.faculty],
  )
  useEffect(() => { if (!faculty && scope.length) setFaculty(scope[0]) }, [scope]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!institution && institutions.length) setInstitution(institutions[0].name) }, [institutions]) // eslint-disable-line react-hooks/exhaustive-deps

  // Course catalogue of the chosen faculty (for names and module faculties).
  useEffect(() => {
    if (!faculty) return
    const q = faculty === ALL ? collection(db, 'courses') : query(collection(db, 'courses'), where('faculties', 'array-contains', faculty))
    return onSnapshot(q,
      s => setCatalog(s.docs.map(d => ({ id: d.id, ...d.data() }))), () => {})
  }, [faculty])
  const knownCourses = useMemo(() => [...new Set(catalog.map(c => (c.title || '').toUpperCase()).filter(Boolean))].sort(), [catalog])
  // Modules offered for selection: those tagged to the chosen faculty (or all).
  const moduleOptions = useMemo(() => knownCourses.map(t => {
    const n = courseTags(catalog, t).length
    return { value: t, label: n > 1 ? `${t} (shared by ${n} faculties)` : t }
  }), [knownCourses, catalog])
  useEffect(() => { setModules([]) }, [faculty])

  // Every marks record: the import compares each row with ALL trainees,
  // not only those already in the chosen faculty.
  useEffect(() => onSnapshot(collection(db, 'marks'),
    s => setAllRecords(s.docs.map(d => ({ id: d.id, ...d.data() }))),
    err => toast.fail(err, 'Could not load existing marks for comparison.')), []) // eslint-disable-line react-hooks/exhaustive-deps

  const index = useMemo(() => buildTraineeIndex(allRecords), [allRecords])

  const pickFile = f => {
    if (!f || phase === 'extracting') return
    setError('')
    setFile(f)
  }

  const runExtraction = async () => {
    if (!file) return setError('Choose a file first.')
    if (!faculty) return setError('Choose the faculty this sheet belongs to.')
    if (!modules.length) return setError('Choose the module(s) whose marks are in this file.')
    setError(''); setPhase('extracting'); setStep(0)
    const timer = setInterval(() => setStep(s => Math.min(s + 1, STEPS.length - 1)), 2500)
    try {
      let { students, warnings: w } = await extractMarks(file, { faculty: faculty === ALL ? 'several faculties' : faculty, knownCourses, modules, note })
      if (!students.length) throw new Error('No trainees were found in this file.')
      const found = new Set(students.flatMap(s => Object.keys(s.marks)))
      const allCourses = modules.filter(m => found.has(m))
      setCourses(allCourses)
      // Gender stays empty when the sheet does not state it; never guess.
      // The sheet's faculty column (if any) is matched to a known faculty.
      const unmatched = new Set()
      setRows(students.map((s, i) => {
        const rowFaculty = faculty === ALL ? matchFacultyName(s.sheetFaculty, faculties) : ''
        if (s.sheetFaculty && faculty === ALL && !rowFaculty) unmatched.add(s.sheetFaculty)
        return { ...s, key: i, include: true, gender: s.gender || '', rowFaculty }
      }))
      if (unmatched.size) w = [...w, `Faculty names not recognised: ${[...unmatched].join(', ')}. Choose the faculty on those rows.`]
      setIdentity({}); setChoices({}); setNewFaculty({})
      setColFaculty(Object.fromEntries(allCourses.map(c => [c, courseFaculty(catalog, c)])))
      setWarnings(w)
      setPhase('review')
      toast.success(`Found ${students.length} trainee${students.length === 1 ? '' : 's'} and ${allCourses.length} module${allCourses.length === 1 ? '' : 's'}. Review before saving.`)
    } catch (err) {
      console.error(err)
      setError(aiErrorMessage(err))
      setPhase('upload')
    } finally {
      clearInterval(timer)
    }
  }

  const update = (key, patch) => setRows(rs => rs.map(r => r.key === key ? { ...r, ...patch } : r))
  const setScore = (key, course, value) => setRows(rs => rs.map(r => r.key === key ? { ...r, marks: { ...r.marks, [course]: value } } : r))
  const removeCourse = c => { setCourses(cs => cs.filter(x => x !== c)); setRows(rs => rs.map(r => { const m = { ...r.marks }; delete m[c]; return { ...r, marks: m } })) }
  // Returns false when the rename was ignored (empty or unchanged name).
  // Renaming onto an existing course merges the two columns; scores already
  // in the target column win over the renamed one.
  const renameCourse = (oldName, newName) => {
    const n = newName.trim().toUpperCase()
    if (!n || n === oldName) return false
    setCourses(cs => cs.includes(n) ? cs.filter(c => c !== oldName) : cs.map(c => c === oldName ? n : c))
    // Keep the column's faculty: a known course name brings its own faculty.
    setColFaculty(m => ({ ...m, [n]: m[n] || courseFaculty(catalog, n) || m[oldName] || '' }))
    setRows(rs => rs.map(r => {
      const m = { ...r.marks }
      if (oldName in m) {
        if (m[n] === undefined || m[n] === '') m[n] = m[oldName]
        delete m[oldName]
      }
      return { ...r, marks: m }
    }))
    return true
  }
  const addRow = () => setRows(rs => [...rs, { key: Date.now(), include: true, firstName: '', lastName: '', regNumber: '', gender: '', marks: {} }])

  // ---------- comparison with the database ----------
  // For each row: who is it (existing trainee or new), which record receives
  // the marks, and which saved scores differ from the sheet.
  const resolve = r => {
    const a = analyseRow(r, index)
    const decision = identity[r.key]
    let trainee = null
    let needsDecision = false
    let blocker = ''
    if (a.kind === 'existing') trainee = a.trainee
    else if (a.kind === 'name-mismatch') {
      if (decision === 'keep-db' || decision === 'use-sheet') trainee = a.trainee
      else if (decision === 'different') blocker = 'Correct the reg number'
      else needsDecision = true
    } else if (a.kind === 'name-only') {
      if (decision && decision !== 'new') trainee = index.byReg.get(decision) || null
      else if (decision !== 'new') needsDecision = true
    }
    const reg = trainee ? trainee.reg : normReg(r.regNumber)
    // Which faculty teaches each module, and where each group of modules goes.
    const scored = courses.filter(c => r.marks[c] !== undefined && r.marks[c] !== '')
    const routes = Object.fromEntries(scored.map(c => [c, resolveModuleFaculty({
      course: c, catalog, trainee, rowFaculty: r.rowFaculty, selectedFaculty: faculty,
      allMode: faculty === ALL, columnFaculty: colFaculty[c],
    })]))
    const facultyOf = c => routes[c]?.faculty || ''
    const facultyOptions = [...new Set(Object.values(routes).filter(x => x.ambiguous).flatMap(x => x.options))]
    const needsFaculty = Object.values(routes).some(x => x.ambiguous && x.options.length)
    const groupFaculties = [...new Set(scored.map(facultyOf))]
    const proposed = r.rowFaculty || proposeRecordFaculty(groupFaculties, faculties)
    const chosenNew = newFaculty[r.key] ?? (proposed || SEPARATE)
    const writes = planRow({ rowMarks: r.marks, courses, trainee, faculties, facultyOf, newRecordFaculty: chosenNew })
    const target = writes.find(w => w.target)?.target || null
    const conflicts = writes.flatMap(w => (w.target ? scoreConflicts(r.marks, w.target, w.groups.flatMap(g => g.courses)).map(c => ({ ...c, faculty: w.target.faculty })) : []))
    const unresolved = conflicts.filter(c => !choices[r.key]?.[c.course])
    return { analysis: a, decision, trainee, target, writes, groupFaculties, proposed, chosenNew, needsFaculty, facultyOptions, reg, conflicts, unresolved, needsDecision, blocker }
  }
  const resolved = new Map(rows.map(r => [r.key, resolve(r)]))

  // Two ticked rows writing to the same record (same trainee, same faculty)
  // would overwrite each other. The same trainee may appear twice when the
  // rows belong to different faculties (e.g. two Final Projects).
  const writeKey = (x, w) => (w.target ? `t:${w.target.id}` : `n:${x.reg}:${w.recordFaculty}`)
  const keyCounts = new Map()
  rows.forEach(r => {
    const x = resolved.get(r.key)
    if (r.include && x?.reg) x.writes.forEach(w => keyCounts.set(writeKey(x, w), (keyCounts.get(writeKey(x, w)) || 0) + 1))
  })

  const problems = r => {
    const p = []
    const x = resolved.get(r.key)
    if (!r.firstName || !r.lastName) p.push('Name missing')
    if (!x.reg) p.push('Reg number missing')
    else if (x.writes.some(w => keyCounts.get(writeKey(x, w)) > 1)) p.push('Same trainee and faculty twice')
    if (x.needsDecision) p.push('Confirm who this is')
    if (x.blocker) p.push(x.blocker)
    if (x.unresolved.length) p.push(`Choose official score (${x.unresolved.length})`)
    if (x.needsFaculty) p.push('Choose which faculty this mark is for')
    else if (faculty === ALL && x.groupFaculties.includes('')) p.push('Choose the faculty of each module')
    const scored = courses.filter(c => r.marks[c] !== undefined && r.marks[c] !== '')
    if (!scored.length) p.push('No scores')
    if (scored.some(c => toScore(r.marks[c]) === null || Number(r.marks[c]) > 100 || Number(r.marks[c]) < 0)) p.push('Score out of range')
    return p
  }

  const setDecision = (key, value) => setIdentity(d => ({ ...d, [key]: value }))
  const choose = (key, course, value) => setChoices(c => ({ ...c, [key]: { ...(c[key] || {}), [course]: value } }))
  const chooseAll = value => setChoices(() => {
    const next = {}
    rows.forEach(r => { const x = resolved.get(r.key); x.conflicts.forEach(c => { (next[r.key] = next[r.key] || {})[c.course] = value }) })
    return next
  })

  const included = rows.filter(r => r.include)
  const blocking = included.filter(r => problems(r).length)
  const updates = included.filter(r => resolved.get(r.key).trainee)
  const unknownColumns = faculty === ALL ? courses.filter(c => !colFaculty[c]) : []
  const toDecide = included.filter(r => { const x = resolved.get(r.key); return x.needsDecision || x.unresolved.length })
  const totalConflicts = included.reduce((n, r) => n + resolved.get(r.key).conflicts.length, 0)

  const deploy = async () => {
    if (blocking.length) return toast.error(`Fix ${blocking.length} highlighted row(s) or untick them first.`)
    const ok = await confirm({
      title: `Save marks for ${included.length} trainees${faculty === ALL ? ' across all faculties' : ` to ${faculty}`}?`,
      message: <>
        <p>{included.length - updates.length} new record(s) will be created{updates.length ? <> and <strong>{updates.length}</strong> existing trainee record(s) updated: missing courses are filled in and the scores you chose are kept as official</> : ''}.</p>
        <p className="mt-2">Trainees can see these marks on the public marks page straight away.</p>
      </>,
      confirmLabel: 'Save records', tone: 'info',
    })
    if (!ok) return
    setPhase('deploying')
    const now = new Date().toISOString()
    // Count only what has actually been committed, so a failure in a later
    // batch reports the truth.
    let created = 0, updated = 0
    try {
      for (let i = 0; i < included.length; i += 400) {
        const batch = writeBatch(db)
        let c = 0, u = 0
        included.slice(i, i + 400).forEach(r => {
          const x = resolved.get(r.key)
          for (const w of x.writes) {
            const target = w.target
            const { marks, sections } = mergeWrite(w, { rowMarks: r.marks, choices: choices[r.key] || {}, catalog })
            // Existing trainees keep the name saved in the database unless the
            // admin chose the name from the sheet.
            const keepDbName = x.trainee && x.decision !== 'use-sheet'
            const source = keepDbName ? (target || x.trainee) : r
            const data = {
              firstName: (source.firstName || '').trim(), lastName: (source.lastName || '').trim(), regNumber: x.reg,
              gender: r.gender || target?.gender || x.trainee?.gender || '',
              faculty: w.recordFaculty,
              faculties: recordScope(faculties, w.recordFaculty, Object.values(sections)),
              institution: target?.institution || institution,
              ...buildMarkRecord({ marks }, Object.keys(marks)),
              sections,
              updatedAt: now, importedFrom: file?.name || 'AI import',
            }
            if (target) { batch.update(doc(db, 'marks', target.id), data); u++ }
            else { batch.set(doc(collection(db, 'marks')), { ...data, createdAt: now }); c++ }
          }
        })
        await batch.commit()
        created += c; updated += u
      }
      setResult({ created, updated })
      setPhase('done')
      toast.success(`Saved: ${created} created, ${updated} updated.`, { title: 'Marks deployed' })
    } catch (err) {
      const saved = created + updated
      toast.fail(err, saved
        ? `${saved} record(s) were saved before the error. Press Save again: saved trainees are updated, not duplicated.`
        : 'The records could not be saved. Nothing was changed. Try again.')
      setPhase('review')
    }
  }

  const reset = () => { setFile(null); setRows([]); setCourses([]); setWarnings([]); setResult(null); setPhase('upload'); setNote(''); setIdentity({}); setChoices({}); setNewFaculty({}) }

  return (
    <div className="space-y-8">
      <PageHeader title="Import marks" accent="with AI" subtitle="Upload a marks sheet (PDF, photo, Word or Excel). Gemini extracts the marks, you review and correct them, then save.">
        <Link to="/marks" className="btn-ghost border border-white/10"><ArrowLeft size={16} /> Back to marks</Link>
      </PageHeader>

      <AnimatePresence mode="wait">
        {(phase === 'upload' || phase === 'extracting') && (
          <motion.div key="upload" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }} className="grid lg:grid-cols-5 gap-6">
            <div className="lg:col-span-3">
              <label
                onDragOver={e => { e.preventDefault(); setDragging(true) }}
                onDragLeave={() => setDragging(false)}
                onDrop={e => { e.preventDefault(); setDragging(false); pickFile(e.dataTransfer.files?.[0]) }}
                className={`card relative flex flex-col items-center justify-center text-center p-10 min-h-[320px] cursor-pointer border-2 border-dashed transition-all ${dragging ? 'border-accent bg-accent/5 scale-[1.01]' : 'border-white/15 hover:border-accent/50'}`}
              >
                <input ref={inputRef} type="file" accept={ACCEPTED} className="sr-only" disabled={phase === 'extracting'}
                  onChange={e => { pickFile(e.target.files?.[0]); e.target.value = '' }} />
                {phase === 'extracting' ? (
                  <div className="space-y-6" role="status" aria-live="polite">
                    <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2.4, ease: 'linear' }}
                      className="w-20 h-20 rounded-full border-2 border-accent/20 border-t-accent mx-auto flex items-center justify-center">
                      <Sparkles className="text-accent" size={28} />
                    </motion.div>
                    <div className="space-y-2">
                      {STEPS.map((s, i) => (
                        <motion.p key={s} initial={{ opacity: 0.3 }} animate={{ opacity: i <= step ? 1 : 0.35 }} className="flex items-center justify-center gap-2 text-sm">
                          {i < step ? <CheckCircle2 size={16} className="text-accent" /> : i === step ? <Loader2 size={16} className="animate-spin text-accent" /> : <span className="w-4" />}
                          {s}
                        </motion.p>
                      ))}
                    </div>
                  </div>
                ) : file ? (
                  <>
                    <FileText size={44} className="text-accent mb-4" />
                    <p className="font-semibold text-lg break-all">{file.name}</p>
                    <p className="text-sm text-muted mt-1">{(file.size / 1024).toFixed(0)} KB · click or drop to replace</p>
                    <button type="button" onClick={e => { e.preventDefault(); setFile(null) }} className="btn-ghost mt-4"><X size={16} /> Remove</button>
                  </>
                ) : (
                  <>
                    <UploadCloud size={48} className="text-accent mb-4" />
                    <p className="font-display font-semibold text-xl">Drop a marks sheet here</p>
                    <p className="text-muted mt-2">or click to choose a file</p>
                    <p className="text-sm text-subtle mt-4">PDF, JPG/PNG photo, Word (.docx), Excel (.xlsx, .xls, .csv) · up to 15 MB</p>
                  </>
                )}
              </label>
            </div>

            <div className="lg:col-span-2 card p-6 space-y-5">
              <SelectField label="Faculty that taught these modules" options={[
                  ...(isSuperAdmin ? [{ value: ALL, label: 'All faculties (sort modules by faculty)' }] : []),
                  ...(scope.length ? scope : [{ value: '', label: 'No faculties assigned' }]),
                ]}
                value={faculty} onChange={e => setFaculty(e.target.value)} hint={faculty === ALL ? 'Each module is matched to the faculty that teaches it (from your course list); each trainee’s marks go to their right record.' : `Each row is compared with the ${index.trainees.length} trainees already saved, in every faculty.`} />
              <ChipSelect label="Modules in this file" options={moduleOptions} value={modules} onChange={setModules}
                emptyText={faculty ? 'No modules are tagged to this faculty yet (Admin → Materials).' : 'Choose a faculty first.'}
                hint="Tick every module whose marks are in the file. Only these are read." />
              <SelectField label="Institution" options={institutions.length ? institutions.map(i => i.name) : ['NAD CLASS']}
                value={institution} onChange={e => setInstitution(e.target.value)} />
              <div>
                <label htmlFor="ai-note" className="field-label">Notes for the AI (optional)</label>
                <textarea id="ai-note" rows={3} className="field-input" placeholder="e.g. Exam scores are out of 50. Ignore the 'Attendance' column."
                  value={note} onChange={e => setNote(e.target.value)} />
              </div>
              {error && <Alert>{error}</Alert>}
              <button onClick={runExtraction} disabled={phase === 'extracting' || !file || !modules.length} className="btn-primary w-full py-3.5">
                <Sparkles size={18} /> {phase === 'extracting' ? 'Extracting…' : 'Extract marks'}
              </button>
              <p className="text-xs text-subtle leading-relaxed">The file is sent to Google Gemini through Firebase only to read the marks. Nothing is saved until you press <em>Save records</em>.</p>
            </div>
          </motion.div>
        )}

        {(phase === 'review' || phase === 'deploying') && (
          <motion.div key="review" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }} className="space-y-6">
            <div className="grid sm:grid-cols-4 gap-4">
              {[
                ['New trainees', included.length - updates.length],
                ['Already in the database', updates.length],
                ['Your decisions needed', toDecide.length],
                ['Need attention', blocking.length],
              ].map(([l, v], i) => (
                <motion.div key={l} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: { delay: i * 0.06 } }}
                  className={`card p-5 ${(l === 'Need attention' || l === 'Your decisions needed') && v ? 'border-amber-400/40' : ''}`}>
                  <p className="text-sm text-muted">{l}</p>
                  <p className={`text-3xl font-display font-bold mt-1 ${(l === 'Need attention' || l === 'Your decisions needed') && v ? 'text-amber-300' : ''}`}>{v}</p>
                </motion.div>
              ))}
            </div>

            {warnings.length > 0 && (
              <div className="card p-5 border-amber-400/30">
                <p className="font-semibold flex items-center gap-2 text-amber-200 mb-2"><AlertTriangle size={18} /> The AI flagged {warnings.length} thing(s) to check</p>
                <ul className="list-disc pl-6 text-sm text-muted space-y-1">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </div>
            )}

            <p className="text-sm text-muted">
              Every row was compared with the {index.trainees.length} trainees already in the database. Existing trainees are updated instead of duplicated:
              their missing courses are filled in, and modules taken with an included faculty are added to their combined-faculty record.
            </p>

            {totalConflicts > 0 && (
              <div className="card p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                <p className="flex-1 text-sm"><span className="font-semibold">{totalConflicts} saved score(s)</span> differ from the sheet. Choose the official score for each below, or:</p>
                <button onClick={() => chooseAll('existing')} className="btn-ghost border border-white/10 text-sm">Keep all saved scores</button>
                <button onClick={() => chooseAll('incoming')} className="btn-ghost border border-white/10 text-sm">Use all sheet scores</button>
              </div>
            )}

            {included.some(r => { const x = resolved.get(r.key); return x.analysis.kind === 'name-mismatch' || x.analysis.kind === 'name-only' || x.conflicts.length }) && (
              <section aria-label="Decisions" className="space-y-3">
                <h2 className="font-display font-bold text-lg">Your decisions</h2>
                {included.map(r => {
                  const x = resolved.get(r.key)
                  const a = x.analysis
                  if (a.kind !== 'name-mismatch' && a.kind !== 'name-only' && !x.conflicts.length) return null
                  const sheetName = `${r.firstName} ${r.lastName}`.trim() || 'This row'
                  const opt = (value, label, current, onPick) => (
                    <button key={value} type="button" role="radio" aria-checked={current === value} onClick={() => onPick(value)}
                      className={`text-left px-4 py-2.5 rounded-xl border text-sm transition-colors ${current === value ? 'border-accent bg-accent/15 text-ink' : 'border-white/15 text-muted hover:border-accent/50 hover:text-ink'}`}>
                      {label}
                    </button>
                  )
                  return (
                    <div key={r.key} className={`card p-5 space-y-4 ${x.needsDecision || x.unresolved.length ? 'border-amber-400/40' : 'border-accent/30'}`}>
                      <p className="font-semibold">{sheetName} <span className="font-mono text-subtle text-sm">{r.regNumber || 'no reg number'}</span></p>

                      {a.kind === 'name-mismatch' && (
                        <div className="space-y-2">
                          <p className="text-sm text-muted">Reg number <span className="font-mono text-ink">{a.trainee.reg}</span> belongs to <span className="text-ink font-semibold">{a.trainee.firstName} {a.trainee.lastName}</span> in the database, but the sheet says <span className="text-ink font-semibold">{sheetName}</span>.</p>
                          <div role="radiogroup" className="flex flex-wrap gap-2">
                            {opt('keep-db', `Same person: keep “${a.trainee.firstName} ${a.trainee.lastName}”`, x.decision, v => setDecision(r.key, v))}
                            {opt('use-sheet', `Same person: rename to “${sheetName}”`, x.decision, v => setDecision(r.key, v))}
                            {opt('different', 'Different person: I will correct the reg number', x.decision, v => setDecision(r.key, v))}
                          </div>
                        </div>
                      )}

                      {a.kind === 'name-only' && (
                        <div className="space-y-2">
                          <p className="text-sm text-muted">{r.regNumber ? <>Reg number <span className="font-mono text-ink">{r.regNumber}</span> is not in the database</> : 'This row has no reg number'}, but the name matches {a.candidates.length > 1 ? 'these trainees' : 'a trainee'}. Is it the same person?</p>
                          <div role="radiogroup" className="flex flex-wrap gap-2">
                            {a.candidates.map(t => opt(t.reg, `Yes, ${t.firstName} ${t.lastName} (${t.reg} · ${[...new Set(t.records.map(rec => rec.faculty))].join(', ')})`, x.decision, v => setDecision(r.key, v)))}
                            {opt('new', 'No, this is a new trainee', x.decision, v => setDecision(r.key, v))}
                          </div>
                        </div>
                      )}

                      {x.conflicts.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-sm text-muted">Already saved with a different score. Which score is official?</p>
                          {x.conflicts.map(c => (
                            <div key={c.course} className="flex flex-col sm:flex-row sm:items-center gap-2">
                              <span className="text-sm font-semibold sm:w-72">{c.course}<span className="block text-xs font-normal text-subtle">{c.faculty} record</span></span>
                              <div role="radiogroup" aria-label={`Official score for ${c.course}`} className="flex flex-wrap gap-2">
                                {opt('existing', `Saved: ${c.existing}%`, choices[r.key]?.[c.course], v => choose(r.key, c.course, v))}
                                {opt('incoming', `From this sheet: ${c.incoming}%`, choices[r.key]?.[c.course], v => choose(r.key, c.course, v))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </section>
            )}

            {unknownColumns.length > 0 && (
              <div className="card p-4 border-amber-400/40 text-sm">
                <span className="font-semibold text-amber-200">Choose the faculty for {unknownColumns.length} module(s)</span> not found in your course list: {unknownColumns.join(', ')}. Use the selector under each column name.
              </div>
            )}

            <div className="card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-white/[0.04] text-left text-muted">
                      <th scope="col" className="p-3 pl-5 w-10"><span className="sr-only">Include</span></th>
                      <th scope="col" className="p-3 min-w-[140px]">First name</th>
                      <th scope="col" className="p-3 min-w-[140px]">Last name</th>
                      <th scope="col" className="p-3 min-w-[140px]">Reg number</th>
                      <th scope="col" className="p-3">Gender</th>
                      {faculty === ALL && <th scope="col" className="p-3 min-w-[190px]">Faculty</th>}
                      {courses.map(c => (
                        <th scope="col" key={c} className="p-3 min-w-[120px]">
                          <div className="flex items-center gap-1">
                            <input aria-label={`Rename course ${c}`} defaultValue={c} onBlur={e => { if (!renameCourse(c, e.target.value)) e.target.value = c }}
                              className="bg-transparent border-b border-dashed border-white/20 focus:border-accent outline-none w-full font-semibold text-ink uppercase" />
                            <button onClick={() => removeCourse(c)} aria-label={`Remove course ${c}`} className="p-1 text-subtle hover:text-red-300"><X size={14} /></button>
                          </div>
                          {faculty === ALL && (
                            <select aria-label={`Faculty that teaches ${c}`} value={colFaculty[c] || ''}
                              onChange={e => setColFaculty(m => ({ ...m, [c]: e.target.value }))}
                              className={`mt-1.5 w-full bg-white/[0.04] border rounded-lg px-1.5 py-1 text-xs font-normal normal-case ${colFaculty[c] ? 'border-white/10 text-muted' : 'border-amber-400 text-amber-200'}`}>
                              <option value="" className="bg-surface">Which faculty?</option>
                              {faculties.map(f => <option key={f.name} value={f.name} className="bg-surface">{f.name}</option>)}
                            </select>
                          )}
                        </th>
                      ))}
                      <th scope="col" className="p-3 text-center">Avg / grade</th>
                      <th scope="col" className="p-3 pr-5"><span className="sr-only">Remove</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const p = problems(r)
                      const s = summarise(Object.fromEntries(courses.filter(c => r.marks[c] !== undefined && r.marks[c] !== '').map(c => [c, r.marks[c]])))
                      const x = resolved.get(r.key)
                      const cell = 'w-full bg-white/[0.04] border border-white/10 rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-accent'
                      return (
                        <motion.tr key={r.key} initial={{ opacity: 0 }} animate={{ opacity: r.include ? 1 : 0.45, transition: { delay: Math.min(i * 0.02, 0.5) } }}
                          className={`border-t border-white/5 ${r.include && p.length ? 'bg-amber-400/[0.06]' : ''}`}>
                          <td className="p-3 pl-5"><input type="checkbox" aria-label={`Include ${r.firstName} ${r.lastName}`} className="accent-accent w-4 h-4" checked={r.include} onChange={e => update(r.key, { include: e.target.checked })} /></td>
                          <td className="p-3"><input aria-label="First name" className={cell} value={r.firstName} onChange={e => update(r.key, { firstName: e.target.value })} /></td>
                          <td className="p-3"><input aria-label="Last name" className={cell} value={r.lastName} onChange={e => update(r.key, { lastName: e.target.value })} /></td>
                          <td className="p-3">
                            <input aria-label="Registration number" className={`${cell} font-mono uppercase`} value={r.regNumber} onChange={e => update(r.key, { regNumber: e.target.value.replace(/\s+/g, '').toUpperCase() })} />
                            {x.needsDecision ? (
                              <p className="text-xs text-amber-300 mt-1">Possible existing trainee. Decide above</p>
                            ) : (
                              <div className="text-xs mt-1 space-y-0.5">
                                <p className={x.trainee ? 'text-accent' : 'text-subtle'}>{x.trainee ? 'Existing trainee' : 'New trainee'}</p>
                                {x.writes.map(w => (
                                  <p key={(w.target?.id || 'n') + w.recordFaculty} className="text-muted">
                                    → {w.target ? (w.target.faculty === faculty ? 'adds to their record' : `adds to their ${w.target.faculty} record`) : `new ${w.recordFaculty} record`}
                                  </p>
                                ))}
                                {faculty === ALL && x.writes.some(w => !w.target) && x.groupFaculties.filter(Boolean).length > 1 && (
                                  <select aria-label="Faculty of the new record" value={x.chosenNew}
                                    onChange={e => setNewFaculty(m => ({ ...m, [r.key]: e.target.value }))}
                                    className="mt-1 w-full bg-white/[0.04] border border-white/10 rounded-lg px-1.5 py-1 text-xs">
                                    <option value={SEPARATE} className="bg-surface">One record per faculty</option>
                                    {faculties.map(f => <option key={f.name} value={f.name} className="bg-surface">One {f.name} record{f.name === x.proposed ? ' (suggested)' : ''}</option>)}
                                  </select>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="p-3">
                            <select aria-label="Gender" className={cell} value={r.gender} onChange={e => update(r.key, { gender: e.target.value })}>
                              <option className="bg-surface" value="">Not set</option><option className="bg-surface">Male</option><option className="bg-surface">Female</option>
                            </select>
                          </td>
                          {faculty === ALL && (
                            <td className="p-3">
                              <select aria-label={`Faculty of ${r.firstName} ${r.lastName}`} value={r.rowFaculty || ''}
                                onChange={e => update(r.key, { rowFaculty: e.target.value })}
                                className={`${cell} ${x.needsFaculty ? 'border-amber-400 text-amber-200' : ''}`}>
                                <option value="" className="bg-surface">{x.needsFaculty ? 'Choose faculty…' : 'From their records'}</option>
                                {(x.needsFaculty && x.facultyOptions.length ? x.facultyOptions : faculties.map(f => f.name)).map(n => <option key={n} value={n} className="bg-surface">{n}</option>)}
                              </select>
                              {r.sheetFaculty && <p className="text-xs text-subtle mt-1">Sheet: {r.sheetFaculty}</p>}
                            </td>
                          )}
                          {courses.map(c => {
                            const v = r.marks[c]
                            const bad = v !== undefined && v !== '' && (toScore(v) === null || Number(v) > 100 || Number(v) < 0)
                            return (
                              <td key={c} className="p-3">
                                <input aria-label={`${c} score for ${r.firstName}`} type="number" step="0.01" min="0" max="100" inputMode="decimal"
                                  className={`${cell} text-right ${bad ? 'border-red-400 text-red-200' : ''}`} value={v ?? ''} placeholder="Score"
                                  onChange={e => setScore(r.key, c, e.target.value)} />
                              </td>
                            )
                          })}
                          <td className="p-3 text-center whitespace-nowrap">
                            {s.total ? <><span className="font-bold text-accent">{s.average.toFixed(1)}%</span> <span className="text-muted">{calculateGrade(s.average)}</span></> : 'No scores'}
                            {r.include && p.length > 0 && <p className="text-xs text-amber-300 mt-1">{p.join(' · ')}</p>}
                          </td>
                          <td className="p-3 pr-5"><button onClick={() => setRows(rs => rs.filter(x => x.key !== r.key))} aria-label="Remove row" className="p-1.5 text-subtle hover:text-red-300"><Trash2 size={16} /></button></td>
                        </motion.tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <div className="p-4 border-t border-white/5"><button onClick={addRow} className="btn-ghost"><Plus size={16} /> Add a trainee manually</button></div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 justify-between">
              <button onClick={reset} className="btn-ghost border border-white/10"><RotateCcw size={16} /> Start over</button>
              <button onClick={deploy} disabled={phase === 'deploying' || !included.length} className="btn-primary px-8 py-3.5">
                <Rocket size={18} /> {phase === 'deploying' ? 'Saving…' : `Save ${included.length} records`}
              </button>
            </div>
          </motion.div>
        )}

        {phase === 'done' && result && (
          <motion.div key="done" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} className="card p-12 text-center max-w-xl mx-auto">
            <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', delay: 0.1 }}
              className="w-20 h-20 rounded-full bg-accent/15 text-accent flex items-center justify-center mx-auto mb-6"><CheckCircle2 size={40} /></motion.div>
            <h2 className="text-2xl font-display font-bold mb-2">Marks saved</h2>
            <p className="text-muted mb-8">{result.created} new record(s) created and {result.updated} updated in {faculty}.</p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <Link to="/marks" className="btn-primary">View marks</Link>
              <button onClick={reset} className="btn-outline">Import another file</button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
