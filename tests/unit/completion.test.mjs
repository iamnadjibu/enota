import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requiredModulesFor, programmeStatus, statusWording } from '../../shared/lib/completion.js'

const MM = 'MULTIMEDIA PRODUCTION', FVP = 'FILMMAKING AND VIDEO PRODUCTION', PGD = 'PHOTOGRAPHY AND GRAPHIC DESIGN'
const faculties = [
  { name: MM, parent: '', requiredModules: ['PORTFOLIO'] },
  { name: FVP, parent: MM, requiredModules: ['FILMMAKING', 'CAMERA OPERATION', 'VIDEO EDITING'] },
  { name: PGD, parent: MM, requiredModules: ['PHOTOGRAPHY BASICS'] },
  { name: 'AI FILMMAKING', parent: '' },
]

test('combined faculty requires its included faculties modules plus its own extras', () => {
  assert.deepEqual(requiredModulesFor(faculties, MM).sort(), ['CAMERA OPERATION', 'FILMMAKING', 'PHOTOGRAPHY BASICS', 'PORTFOLIO', 'VIDEO EDITING'])
  assert.deepEqual(requiredModulesFor(faculties, FVP), ['FILMMAKING', 'CAMERA OPERATION', 'VIDEO EDITING'])
})

test('completed: all required modules marked and average >= 50 (one failed module allowed)', () => {
  const st = programmeStatus({ faculty: FVP, marks: { FILMMAKING: 80, 'CAMERA OPERATION': 40, 'VIDEO EDITING': 70 } }, faculties)
  assert.equal(st.status, 'completed')
  assert.equal(st.average, 63.33)
  assert.match(statusWording(st, 'Marie Uwase', FVP).text, /has completed all 3 required modules of Filmmaking and Video Production/)
})

test('not met: all modules marked but average below 50', () => {
  const st = programmeStatus({ faculty: FVP, marks: { FILMMAKING: 40, 'CAMERA OPERATION': 45, 'VIDEO EDITING': 50 } }, faculties)
  assert.equal(st.status, 'not-met')
  assert.match(statusWording(st, 'Eric', FVP).text, /average is 45\.00%, below the 50% required/)
})

test('in progress: missing modules are listed; extra modules do not count', () => {
  const st = programmeStatus({ faculty: MM, marks: { FILMMAKING: 90, 'VIDEO EDITING': 80, 'PHOTOGRAPHY BASICS': 70, EXTRA: 10 } }, faculties)
  assert.equal(st.status, 'in-progress')
  assert.deepEqual(st.missing.sort(), ['CAMERA OPERATION', 'PORTFOLIO'])
  assert.match(statusWording(st, 'Marie', MM).text, /results for 3 of 5 required modules/)
})

test('no required modules set: no status', () => {
  assert.equal(programmeStatus({ faculty: 'AI FILMMAKING', marks: { X: 90 } }, faculties).status, 'none')
  assert.equal(statusWording({ status: 'none' }, 'x', 'y'), null)
})

test('abbreviations stay in capitals in the wording', () => {
  const st = { status: 'in-progress', done: 1, total: 2, missing: ['AI VIDEO GENERATION'] }
  assert.match(statusWording(st, 'X', 'AI FILMMAKING').text, /required modules of AI Filmmaking\. Outstanding: AI Video Generation\./)
})
