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
