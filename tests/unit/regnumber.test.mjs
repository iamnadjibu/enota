import { test } from 'node:test'
import assert from 'node:assert/strict'
import { baseReg, regVariants, groupByReg } from '../../shared/lib/regnumber.js'

const now = new Date('2026-12-17')

test('the year prefix is removed for the base number', () => {
  assert.equal(baseReg('26KSP0101998'), 'KSP0101998')
  assert.equal(baseReg(' ksp 0101998 '), 'KSP0101998')
  assert.equal(baseReg('KSP0101998'), 'KSP0101998')
})

test('searching 26KSP… also looks up KSP…, and the other way round', () => {
  const a = regVariants('26KSP0101998', now)
  assert.ok(a.includes('26KSP0101998') && a.includes('KSP0101998'))
  const b = regVariants('KSP0101998', now)
  assert.ok(b.includes('KSP0101998') && b.includes('26KSP0101998') && b.includes('25KSP0101998'))
  assert.equal(b[0], 'KSP0101998')
  assert.ok(b.length <= 10)
})

test('results are grouped by reg number, the typed one first', () => {
  const g = groupByReg([
    { regNumber: 'KSP0101998', faculty: 'A' },
    { regNumber: '26KSP0101998', faculty: 'B' },
    { regNumber: '26KSP0101998', faculty: 'C' },
  ], '26ksp0101998')
  assert.deepEqual(g.map(x => [x.reg, x.records.length, x.exact]), [['26KSP0101998', 2, true], ['KSP0101998', 1, false]])
})

import { pickRegGroup } from '../../shared/lib/regnumber.js'
const recs = [{ regNumber: 'KSP0101998' }, { regNumber: '26KSP0101998' }]

test('when both spellings exist, only the typed one is shown', () => {
  assert.equal(pickRegGroup(groupByReg(recs, '26KSP0101998')).reg, '26KSP0101998')
  assert.equal(pickRegGroup(groupByReg(recs, 'KSP0101998')).reg, 'KSP0101998')
})

test('when the typed spelling has no results, the other one is shown', () => {
  assert.equal(pickRegGroup(groupByReg([{ regNumber: 'KSP0101998' }], '26KSP0101998')).reg, 'KSP0101998')
  assert.equal(pickRegGroup(groupByReg([{ regNumber: '25KSP1' }, { regNumber: '26KSP1' }], 'KSP1')).reg, '26KSP1')
  assert.equal(pickRegGroup([]), null)
})
