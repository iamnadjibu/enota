// Unit tests for the marks import matching logic. Run: node --test tests/unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  sameName, buildTraineeIndex, analyseRow, findTargetRecord, scoreConflicts, mergeMarks,
} from '../../shared/lib/matching.js'

const faculties = [
  { name: 'MULTIMEDIA PRODUCTION', parent: '' },
  { name: 'FILMMAKING AND VIDEO PRODUCTION', parent: 'MULTIMEDIA PRODUCTION' },
  { name: 'PHOTOGRAPHY AND GRAPHIC DESIGN', parent: 'MULTIMEDIA PRODUCTION' },
  { name: 'AI FILMMAKING', parent: '' },
]
const FVP = 'FILMMAKING AND VIDEO PRODUCTION'
const PGD = 'PHOTOGRAPHY AND GRAPHIC DESIGN'
const MM = 'MULTIMEDIA PRODUCTION'

const records = [
  { id: 'r1', regNumber: 'KSP001', firstName: 'Marie', lastName: 'Uwase', faculty: MM, marks: { 'PHOTOGRAPHY BASICS': 80 }, sections: { 'PHOTOGRAPHY BASICS': 'PHOTOGRAPHY AND GRAPHIC DESIGN' } },
  { id: 'r2', regNumber: 'KSP002', firstName: 'Eric', lastName: 'Mugisha', faculty: FVP, marks: { FILMMAKING: 70, 'CAMERA OPERATION': 65 } },
  { id: 'r3', regNumber: 'KSP003', firstName: 'Aline', lastName: 'Keza', faculty: 'AI FILMMAKING', marks: { PROMPTING: 90 } },
]
const index = buildTraineeIndex(records)

test('names match regardless of order, case and accents', () => {
  assert.ok(sameName({ firstName: 'UWASE', lastName: 'marie' }, { firstName: 'Marie', lastName: 'Uwase' }))
  assert.ok(sameName({ firstName: 'Éric', lastName: 'Mugisha' }, { firstName: 'Eric', lastName: 'MUGISHA' }))
  assert.ok(sameName({ firstName: 'Marie Aline', lastName: 'Uwase' }, { firstName: 'Marie', lastName: 'Uwase' }))
  assert.ok(!sameName({ firstName: 'Marie', lastName: 'Keza' }, { firstName: 'Marie', lastName: 'Uwase' }))
  assert.ok(!sameName({ firstName: 'Uwase', lastName: '' }, { firstName: 'Marie', lastName: 'Uwase' }))
})

test('known reg number + same name = existing trainee (no duplicate)', () => {
  const a = analyseRow({ regNumber: 'ksp 002', firstName: 'Eric', lastName: 'Mugisha' }, index)
  assert.equal(a.kind, 'existing')
  assert.equal(a.trainee.reg, 'KSP002')
})

test('known reg number + different name is flagged', () => {
  assert.equal(analyseRow({ regNumber: 'KSP002', firstName: 'Paul', lastName: 'Gasana' }, index).kind, 'name-mismatch')
})

test('unknown or missing reg number with a matching name asks the admin', () => {
  const a = analyseRow({ regNumber: '', firstName: 'Marie', lastName: 'Uwase' }, index)
  assert.equal(a.kind, 'name-only')
  assert.equal(a.candidates[0].reg, 'KSP001')
  assert.equal(analyseRow({ regNumber: 'KSP999', firstName: 'Uwase', lastName: 'Marie' }, index).kind, 'name-only')
})

test('nobody matching = new trainee', () => {
  assert.equal(analyseRow({ regNumber: 'KSP777', firstName: 'New', lastName: 'Person' }, index).kind, 'new')
})

test('Multimedia trainee in a Filmmaking sheet goes to their Multimedia record', () => {
  const t = index.byReg.get('KSP001')
  assert.equal(findTargetRecord(t, FVP, faculties).id, 'r1')
  // Filmmaking trainee in a Filmmaking sheet: their own record
  assert.equal(findTargetRecord(index.byReg.get('KSP002'), FVP, faculties).id, 'r2')
  // Trainee from an unrelated faculty: a new record for this faculty
  assert.equal(findTargetRecord(index.byReg.get('KSP003'), FVP, faculties), null)
})

test('only differing existing scores are conflicts', () => {
  const c = scoreConflicts({ FILMMAKING: 75, 'CAMERA OPERATION': 65, 'VIDEO EDITING': 88 }, records[1], ['FILMMAKING', 'CAMERA OPERATION', 'VIDEO EDITING'])
  assert.deepEqual(c, [{ course: 'FILMMAKING', existing: 70, incoming: 75 }])
})

test('merge fills missing courses and respects the chosen official score', () => {
  const courses = ['FILMMAKING', 'CAMERA OPERATION', 'VIDEO EDITING']
  const row = { FILMMAKING: 75, 'CAMERA OPERATION': 65, 'VIDEO EDITING': 88 }
  const keep = mergeMarks({ rowMarks: row, courses, target: records[1], choices: { FILMMAKING: 'existing' }, sheetFaculty: FVP, recordFaculty: FVP })
  assert.deepEqual(keep.marks, { FILMMAKING: 70, 'CAMERA OPERATION': 65, 'VIDEO EDITING': 88 })
  const take = mergeMarks({ rowMarks: row, courses, target: records[1], choices: { FILMMAKING: 'incoming' }, sheetFaculty: FVP, recordFaculty: FVP })
  assert.equal(take.marks.FILMMAKING, 75)
})

test('modules added to a Multimedia record remember their faculty', () => {
  const m = mergeMarks({ rowMarks: { FILMMAKING: 81 }, courses: ['FILMMAKING'], target: records[0], sheetFaculty: FVP, recordFaculty: MM })
  assert.deepEqual(m.marks, { 'PHOTOGRAPHY BASICS': 80, FILMMAKING: 81 })
  assert.equal(m.sections.FILMMAKING, FVP)
  assert.equal(m.sections['PHOTOGRAPHY BASICS'], 'PHOTOGRAPHY AND GRAPHIC DESIGN')
})

test('a Multimedia sheet takes module faculties from the course catalogue', () => {
  const catalog = [{ title: 'LIGHTING', tags: ['PHOTOGRAPHY AND GRAPHIC DESIGN'], faculties: ['PHOTOGRAPHY AND GRAPHIC DESIGN', MM] }]
  const m = mergeMarks({ rowMarks: { LIGHTING: 77 }, courses: ['LIGHTING'], target: null, sheetFaculty: MM, recordFaculty: MM, catalog })
  assert.equal(m.sections.LIGHTING, 'PHOTOGRAPHY AND GRAPHIC DESIGN')
})

// ---- "All faculties" import ----
import { planRow, mergeWrite, proposeRecordFaculty, courseFaculty, SEPARATE } from '../../shared/lib/matching.js'

const catalog = [
  { title: 'FILMMAKING', tags: [FVP] }, { title: 'VIDEO EDITING', tags: [FVP] },
  { title: 'PHOTOGRAPHY BASICS', tags: [PGD] }, { title: 'PROMPTING', tags: ['AI FILMMAKING'] },
]
const facultyOf = c => courseFaculty(catalog, c)

test('modules are matched to the faculty that teaches them', () => {
  assert.equal(facultyOf('VIDEO EDITING'), FVP)
  assert.equal(facultyOf('UNKNOWN MODULE'), '')
})

test('a combined faculty is proposed for new trainees spanning its faculties', () => {
  assert.equal(proposeRecordFaculty([FVP, PGD], faculties), MM)
  assert.equal(proposeRecordFaculty([FVP], faculties), FVP)
  assert.equal(proposeRecordFaculty([FVP, 'AI FILMMAKING'], faculties), '')
})

test('Multimedia trainee: Filmmaking and Photography modules go to ONE record', () => {
  const writes = planRow({ rowMarks: { FILMMAKING: 81, 'PHOTOGRAPHY BASICS': 90 }, courses: ['FILMMAKING', 'PHOTOGRAPHY BASICS'],
    trainee: index.byReg.get('KSP001'), faculties, facultyOf })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].target.id, 'r1')
  const m = mergeWrite(writes[0], { rowMarks: { FILMMAKING: 81, 'PHOTOGRAPHY BASICS': 90 }, choices: { 'PHOTOGRAPHY BASICS': 'incoming' } })
  assert.deepEqual(m.marks, { 'PHOTOGRAPHY BASICS': 90, FILMMAKING: 81 })
  assert.equal(m.sections.FILMMAKING, FVP)
})

test('trainee in two unrelated faculties gets each module in the right record', () => {
  const writes = planRow({ rowMarks: { PROMPTING: 95, FILMMAKING: 70 }, courses: ['PROMPTING', 'FILMMAKING'],
    trainee: index.byReg.get('KSP003'), faculties, facultyOf, newRecordFaculty: SEPARATE })
  assert.equal(writes.length, 2)
  assert.equal(writes.find(w => w.target)?.target.id, 'r3')
  assert.equal(writes.find(w => !w.target).recordFaculty, FVP)
})

test('new trainee: chosen faculty receives all modules in one record', () => {
  const writes = planRow({ rowMarks: { FILMMAKING: 70, 'PHOTOGRAPHY BASICS': 60 }, courses: ['FILMMAKING', 'PHOTOGRAPHY BASICS'],
    trainee: null, faculties, facultyOf, newRecordFaculty: MM })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].recordFaculty, MM)
  const m = mergeWrite(writes[0], { rowMarks: { FILMMAKING: 70, 'PHOTOGRAPHY BASICS': 60 } })
  assert.deepEqual(m.sections, { FILMMAKING: FVP, 'PHOTOGRAPHY BASICS': PGD })
})

// ---- shared modules (e.g. Final Project) ----
import { resolveModuleFaculty, matchFacultyName } from '../../shared/lib/matching.js'

const shared = [
  { title: 'FINAL PROJECT', tags: [MM, FVP, PGD, 'AI FILMMAKING'] },
  { title: 'FILMMAKING', tags: [FVP] },
]
const twoFac = buildTraineeIndex([
  { id: 'x1', regNumber: 'KSP050', firstName: 'Ann', lastName: 'Two', faculty: FVP, marks: {} },
  { id: 'x2', regNumber: 'KSP050', firstName: 'Ann', lastName: 'Two', faculty: 'AI FILMMAKING', marks: {} },
]).byReg.get('KSP050')

test('sheet faculty names are matched to known faculties', () => {
  assert.equal(matchFacultyName('Filmmaking & Video Production', faculties), FVP)
  assert.equal(matchFacultyName('multimedia prod.', faculties), MM)
  assert.equal(matchFacultyName('Cooking', faculties), '')
})

test('shared module goes to the Multimedia record for a Multimedia trainee', () => {
  const r = resolveModuleFaculty({ course: 'FINAL PROJECT', catalog: shared, trainee: index.byReg.get('KSP001'), allMode: true })
  assert.deepEqual([r.faculty, r.ambiguous], [MM, false])
})

test('shared module for a trainee in two unrelated faculties: ask, unless the row says which', () => {
  const r = resolveModuleFaculty({ course: 'FINAL PROJECT', catalog: shared, trainee: twoFac, allMode: true })
  assert.equal(r.ambiguous, true)
  assert.deepEqual(r.options.sort(), ['AI FILMMAKING', FVP])
  assert.equal(resolveModuleFaculty({ course: 'FINAL PROJECT', catalog: shared, trainee: twoFac, allMode: true, rowFaculty: 'AI FILMMAKING' }).faculty, 'AI FILMMAKING')
})

test('shared module for a new trainee without a faculty column: ask', () => {
  assert.equal(resolveModuleFaculty({ course: 'FINAL PROJECT', catalog: shared, trainee: null, allMode: true }).ambiguous, true)
})

test('single-faculty modules keep their faculty; one-faculty mode uses the selection', () => {
  assert.equal(resolveModuleFaculty({ course: 'FILMMAKING', catalog: shared, trainee: null, allMode: true }).faculty, FVP)
  assert.equal(resolveModuleFaculty({ course: 'FINAL PROJECT', catalog: shared, trainee: null, allMode: false, selectedFaculty: PGD }).faculty, PGD)
})

test('shared module on a Multimedia record stays under the Multimedia heading', () => {
  const m = mergeMarks({ rowMarks: { 'FINAL PROJECT': 85 }, courses: ['FINAL PROJECT'], target: records[0], sheetFaculty: MM, recordFaculty: MM,
    catalog: [{ title: 'FINAL PROJECT', tags: [MM, FVP, PGD] }] })
  assert.equal(m.sections['FINAL PROJECT'], undefined)
})
