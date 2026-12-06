import React, { useEffect, useMemo, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  School, Building2, Plus, Edit2, Trash2, FolderTree, CornerDownRight, RefreshCw, Layers, Crown,
} from 'lucide-react'
import { collection, doc, addDoc, updateDoc, deleteDoc, getDocs, writeBatch, serverTimestamp, onSnapshot } from 'firebase/firestore'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useToast, useConfirm } from '@shared/ui/feedback'
import { TextField, SelectField } from '@shared/ui/forms'
import { useFaculties, useInstitutions } from '@shared/lib/useCatalog'
import { topLevel, departmentsOf, expandScope, asList, recordScope } from '@shared/lib/faculties'
import { requiredModulesFor } from '@shared/lib/completion'
import { PageHeader, EmptyState, Modal } from '../../components/ui'

export default function UniversityManager() {
  const { isSuperAdmin } = useAuth()
  const { faculties, loading } = useFaculties()
  const institutions = useInstitutions()
  const toast = useToast()
  const confirm = useConfirm()

  const [tab, setTab] = useState('faculties')
  const [modal, setModal] = useState(null) // { kind, item?, parent? }
  const [name, setName] = useState('')
  const [parent, setParent] = useState('')
  const [required, setRequired] = useState([])
  const [extraModule, setExtraModule] = useState('')
  const [courses, setCourses] = useState([])
  // Shared modules (tagged to 2+ faculties, e.g. Final Project): yes/no per course id.
  const [sharedAnswers, setSharedAnswers] = useState({})
  const sharedCourses = useMemo(() => courses.filter(c => asList(c.tags || c.faculties).length >= 2), [courses])

  // Course catalogue, to pick each faculty's required modules from.
  useEffect(() => {
    if (!isSuperAdmin) return
    return onSnapshot(collection(db, 'courses'), s => setCourses(s.docs.map(d => ({ id: d.id, ...d.data() }))), () => {})
  }, [isSuperAdmin])
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)

  const tops = useMemo(() => topLevel(faculties), [faculties])
  const orphans = useMemo(() => faculties.filter(f => f.parent && !tops.some(t => t.name === f.parent)), [faculties, tops])

  if (!isSuperAdmin) return <EmptyState icon={Crown} title="Super Admin only" text="Only the Super Admin can manage faculties and institutions." />

  const open = (kind, item = null, parentName = '') => {
    setModal({ kind, item })
    setName(item?.name || '')
    setParent(item?.parent ?? parentName)
    setRequired(item?.requiredModules || [])
    // Existing faculty: pre-fill from the course tags; new faculty: must answer.
    setSharedAnswers(item ? Object.fromEntries(sharedCourses.map(c => [c.id, asList(c.tags || c.faculties).includes(item.name) ? 'yes' : 'no'])) : {})
    setExtraModule('')
  }

  const save = async e => {
    e.preventDefault()
    const n = name.trim().toUpperCase()
    if (!n) return
    const col = modal.kind === 'institution' ? 'institutions' : 'faculties'
    const list = col === 'faculties' ? faculties : institutions
    if (list.some(x => x.name.toUpperCase() === n && x.id !== modal.item?.id)) return toast.error(`“${n}” already exists.`)
    if (col === 'faculties' && parent === n) return toast.error('A faculty cannot include itself.')
    if (col === 'faculties') {
      const unanswered = sharedCourses.filter(c => !sharedAnswers[c.id])
      if (unanswered.length) return toast.error(`Answer whether ${n} will have ${unanswered.map(c => c.title).join(', ')}.`)
    }
    setSaving(true)
    try {
      const data = col === 'faculties' ? { name: n, parent: parent || '', requiredModules: [...new Set(required.map(m => m.trim().toUpperCase()).filter(Boolean))] } : { name: n }
      if (modal.item) {
        await updateDoc(doc(db, col, modal.item.id), { ...data, updatedAt: serverTimestamp() })
        if (modal.item.name !== n) toast.info('Renamed. Records that used the old name keep it — update them or re-sync links if needed.', { duration: 8000 })
      } else {
        await addDoc(collection(db, col), { ...data, createdAt: serverTimestamp() })
      }
      // Add or remove this faculty on each shared module.
      if (col === 'faculties' && sharedCourses.length) {
        const oldName = modal.item?.name || n
        const batch = writeBatch(db)
        let changes = 0
        for (const c of sharedCourses) {
          const tags = asList(c.tags || c.faculties).filter(t => t !== oldName && t !== n)
          if (sharedAnswers[c.id] === 'yes') tags.push(n)
          const before = asList(c.tags || c.faculties)
          if (tags.length === before.length && tags.every(t => before.includes(t))) continue
          const scope = new Set(tags)
          tags.forEach(t => { const pa = (t === n ? parent : faculties.find(f => f.name === t)?.parent); if (pa) scope.add(pa) })
          batch.update(doc(db, 'courses', c.id), { tags, faculties: [...scope], faculty: tags[0] || 'N/A' })
          changes++
        }
        if (changes) await batch.commit()
      }
      toast.success(`${modal.kind === 'institution' ? 'Institution' : 'Faculty'} “${n}” saved.`)
      setModal(null)
    } catch (err) {
      toast.fail(err, 'Could not save.')
    } finally { setSaving(false) }
  }

  const remove = async (col, item) => {
    const deps = col === 'faculties' ? departmentsOf(faculties, item.name) : []
    const ok = await confirm({
      title: `Delete “${item.name}”?`,
      message: deps.length
        ? `The ${deps.length} faculties it includes stay as standalone faculties. Existing trainees, courses and marks keep the name.`
        : 'Existing trainees, courses and marks keep the name, but it will no longer be offered in forms.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    try {
      const batch = writeBatch(db)
      deps.forEach(d => batch.update(doc(db, 'faculties', d.id), { parent: '' }))
      batch.delete(doc(db, col, item.id))
      await batch.commit()
      toast.success(`“${item.name}” deleted.`)
    } catch (err) { toast.fail(err, 'Could not delete.') }
  }

  // Recompute the faculty scope stored on courses, marks and user profiles
  // after departments are moved between faculties.
  const resync = async () => {
    const ok = await confirm({
      title: 'Re-sync faculty links?',
      message: 'Updates every course, marks record and profile so they follow the current links between combined and included faculties. Use this after changing which faculties Multimedia (or another combined faculty) includes.',
      confirmLabel: 'Re-sync', tone: 'info',
    })
    if (!ok) return
    setSyncing(true)
    try {
      let changed = 0
      const same = (a, b) => a.length === b.length && a.every(x => b.includes(x))
      const jobs = []
      // Courses and profiles: their faculties + the combined faculty they are part of.
      // Marks: also the included faculties, so e.g. the Filmmaking admin can add
      // Filmmaking modules to a Multimedia trainee's record.
      const wantedFor = {
        courses: d => expandScope(faculties, asList(d.tags || d.faculties || d.faculty)),
        marks: d => recordScope(faculties, d.faculty, Object.values(d.sections || {})),
        users: d => expandScope(faculties, asList(d.faculty)),
      }
      for (const [col, field] of [['courses', 'faculties'], ['marks', 'faculties'], ['users', 'scope']]) {
        const snap = await getDocs(collection(db, col))
        snap.docs.forEach(s => {
          const d = s.data()
          const wanted = wantedFor[col](d)
          if (wanted.length && !same(asList(d[field]), wanted)) jobs.push([s.ref, { [field]: wanted }])
        })
      }
      for (let i = 0; i < jobs.length; i += 400) {
        const batch = writeBatch(db)
        jobs.slice(i, i + 400).forEach(([ref, data]) => batch.update(ref, data))
        await batch.commit()
        changed += Math.min(400, jobs.length - i)
      }
      toast.success(changed ? `Updated ${changed} record(s).` : 'Everything is already in sync.')
    } catch (err) { toast.fail(err, 'Re-sync stopped part-way. You can run it again safely.') } finally { setSyncing(false) }
  }

  const Row = ({ item, depth = 0 }) => (
    <motion.li layout initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }}
      className={`flex items-center gap-3 p-4 rounded-2xl border border-white/5 bg-white/[0.03] hover:border-accent/30 transition-colors ${depth ? 'ml-6 sm:ml-10' : ''}`}>
      {depth ? <CornerDownRight size={18} className="text-subtle shrink-0" aria-hidden="true" /> : <School size={20} className="text-accent shrink-0" aria-hidden="true" />}
      <div className="flex-1 min-w-0">
        <p className="font-semibold truncate">{item.name}</p>
        <p className="text-xs text-subtle">
          {depth ? `Faculty · its modules are also taken by ${item.parent} trainees` : departmentsOf(faculties, item.name).length ? `Combined faculty · includes ${departmentsOf(faculties, item.name).length} faculties` : 'Faculty'}
          {' · '}
          {requiredModulesFor(faculties, item.name).length
            ? <span className="text-accent">{requiredModulesFor(faculties, item.name).length} required modules</span>
            : <span className="text-amber-300">no required modules set</span>}
        </p>
      </div>
      {!depth && (
        <button onClick={() => open('department', null, item.name)} className="btn-ghost text-sm hidden sm:inline-flex" aria-label={`Add a faculty included in ${item.name}`}>
          <Plus size={15} /> Include faculty
        </button>
      )}
      <button onClick={() => open(depth ? 'department' : 'faculty', item)} className="p-2 rounded-xl text-muted hover:text-ink hover:bg-white/5" aria-label={`Edit ${item.name}`}><Edit2 size={17} /></button>
      <button onClick={() => remove('faculties', item)} className="p-2 rounded-xl text-red-300/70 hover:text-red-300 hover:bg-red-500/10" aria-label={`Delete ${item.name}`}><Trash2 size={17} /></button>
    </motion.li>
  )

  return (
    <div className="space-y-8">
      <PageHeader title="Faculties" accent="& combined faculties" subtitle="A combined faculty (like Multimedia Production) includes other faculties: its trainees take their modules. Each included faculty also runs on its own.">
        {tab === 'faculties' && <button onClick={resync} disabled={syncing} className="btn-outline"><RefreshCw size={16} className={syncing ? 'animate-spin' : ''} /> {syncing ? 'Syncing…' : 'Re-sync links'}</button>}
        <button onClick={() => open(tab === 'faculties' ? 'faculty' : 'institution')} className="btn-primary"><Plus size={18} /> Add {tab === 'faculties' ? 'faculty' : 'institution'}</button>
      </PageHeader>

      <div role="tablist" className="inline-flex gap-1 glass p-1 rounded-2xl">
        {[['faculties', 'Faculties', FolderTree], ['institutions', 'Institutions', Building2]].map(([id, label, Icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`relative flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold ${tab === id ? 'text-white' : 'text-muted hover:text-ink'}`}>
            {tab === id && <motion.span layoutId="uniTab" className="absolute inset-0 bg-primary rounded-xl" />}
            <Icon size={16} className="relative" /><span className="relative">{label}</span>
          </button>
        ))}
      </div>

      <AnimatePresence mode="wait">
        {tab === 'faculties' ? (
          <motion.div key="f" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }}>
            {!loading && faculties.length === 0 ? (
              <EmptyState icon={Layers} title="No faculties yet" text="Add your faculties. To make a combined faculty, add the faculties it includes under it." />
            ) : (
              <ul className="space-y-3">
                {tops.map(f => (
                  <React.Fragment key={f.id}>
                    <Row item={f} />
                    {departmentsOf(faculties, f.name).map(d => <Row key={d.id} item={d} depth={1} />)}
                  </React.Fragment>
                ))}
                {orphans.map(d => <Row key={d.id} item={d} depth={1} />)}
              </ul>
            )}
          </motion.div>
        ) : (
          <motion.ul key="i" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {institutions.map(i => (
              <li key={i.id} className="flex items-center gap-3 p-4 rounded-2xl border border-white/5 bg-white/[0.03]">
                <Building2 size={20} className="text-accent" aria-hidden="true" />
                <p className="flex-1 font-semibold truncate">{i.name}</p>
                <button onClick={() => open('institution', i)} className="p-2 rounded-xl text-muted hover:text-ink" aria-label={`Edit ${i.name}`}><Edit2 size={17} /></button>
                <button onClick={() => remove('institutions', i)} className="p-2 rounded-xl text-red-300/70 hover:text-red-300" aria-label={`Delete ${i.name}`}><Trash2 size={17} /></button>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>

      <Modal open={!!modal} onClose={() => setModal(null)}
        title={`${modal?.item ? 'Edit' : 'Add'} ${modal?.kind === 'institution' ? 'institution' : 'faculty'}`}
        subtitle={modal?.kind !== 'institution' ? 'If trainees of a combined faculty (e.g. Multimedia Production) also take this faculty\'s modules, choose it below.' : undefined}>
        <form onSubmit={save} className="space-y-5">
          <TextField label="Name" required autoFocus inputClassName="uppercase" value={name} onChange={e => setName(e.target.value)}
            placeholder={modal?.kind === 'institution' ? 'e.g. KSP RWANDA' : 'e.g. PHOTOGRAPHY AND GRAPHIC DESIGN'} />
          {modal?.kind !== 'institution' && (
            <SelectField label="Also taught to a combined faculty" value={parent} onChange={e => setParent(e.target.value)}
              options={[{ value: '', label: '— None —' }, ...tops.filter(t => t.id !== modal?.item?.id).map(t => t.name)]}
              hint={modal?.item && departmentsOf(faculties, modal.item.name).length ? 'This is a combined faculty (it includes others), so it should not be included in another one.' : 'Example: Filmmaking and Video Production → Multimedia Production.'} />
          )}
          {modal?.kind !== 'institution' && sharedCourses.length > 0 && (
            <fieldset className="space-y-3">
              <legend className="field-label">Shared modules</legend>
              <p className="text-sm text-subtle -mt-1">These modules are taught in several faculties. Will {name.trim().toUpperCase() || 'this faculty'} have them?</p>
              {sharedCourses.map(c => (
                <div key={c.id} className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <span className="text-sm font-semibold sm:w-56">{c.title}</span>
                  <div role="radiogroup" aria-label={`Will this faculty have ${c.title}?`} className="flex gap-2">
                    {[['yes', 'Yes'], ['no', 'No']].map(([v, l]) => (
                      <button key={v} type="button" role="radio" aria-checked={sharedAnswers[c.id] === v}
                        onClick={() => setSharedAnswers(a => ({ ...a, [c.id]: v }))}
                        className={`px-4 py-2 rounded-xl border text-sm ${sharedAnswers[c.id] === v ? 'border-accent bg-accent/15 text-ink' : 'border-white/15 text-muted hover:border-accent/50'}`}>{l}</button>
                    ))}
                  </div>
                  {!sharedAnswers[c.id] && <span className="text-xs text-amber-300">Answer required</span>}
                </div>
              ))}
            </fieldset>
          )}
          {modal?.kind !== 'institution' && (() => {
            const fname = name.trim().toUpperCase()
            const isCombined = modal?.item && departmentsOf(faculties, modal.item.name).length > 0
            const inherited = isCombined ? requiredModulesFor(faculties.filter(f => f.id !== modal.item.id), modal.item.name) : []
            const offered = [...new Set(courses
              .filter(c => asList(c.tags || c.faculties || c.faculty).includes(fname) || asList(c.faculties).includes(fname))
              .map(c => (c.title || '').toUpperCase()).filter(Boolean))]
            const all = [...new Set([...offered, ...required])].filter(m => !inherited.includes(m)).sort()
            const toggle = m => setRequired(r => r.includes(m) ? r.filter(x => x !== m) : [...r, m])
            return (
              <fieldset className="space-y-3">
                <legend className="field-label">Required modules</legend>
                <p className="text-sm text-subtle -mt-1">A trainee has <strong className="text-ink">completed</strong> this faculty when every required module has a mark and their average is at least 50%. Leave empty to show no completion status.</p>
                {isCombined && (
                  <div>
                    <p className="text-xs font-semibold text-subtle mb-1.5">Required automatically from the faculties it includes ({inherited.length})</p>
                    <div className="flex flex-wrap gap-2">
                      {inherited.length ? inherited.map(m => <span key={m} className="chip chip-on opacity-80 cursor-default">{m}</span>)
                        : <span className="text-sm text-subtle">None yet — set required modules on each included faculty first.</span>}
                    </div>
                  </div>
                )}
                <div>
                  {isCombined && <p className="text-xs font-semibold text-subtle mb-1.5">Extra modules required for {fname} only</p>}
                  <div className="flex flex-wrap gap-2">
                    {all.map(m => (
                      <button key={m} type="button" role="checkbox" aria-checked={required.includes(m)} onClick={() => toggle(m)}
                        className={`chip ${required.includes(m) ? 'chip-on' : 'chip-off'}`}>{m}</button>
                    ))}
                    {!all.length && <span className="text-sm text-subtle">No courses are linked to this faculty yet. Add one below, or create courses in Materials.</span>}
                  </div>
                </div>
                <div className="flex gap-2">
                  <input aria-label="Add a required module" placeholder="Add a module name" value={extraModule} className="field-input py-2.5"
                    onChange={e => setExtraModule(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); const m = extraModule.trim().toUpperCase(); if (m && !required.includes(m)) setRequired(r => [...r, m]); setExtraModule('') } }} />
                  <button type="button" className="btn-ghost border border-white/10 shrink-0"
                    onClick={() => { const m = extraModule.trim().toUpperCase(); if (m && !required.includes(m)) setRequired(r => [...r, m]); setExtraModule('') }}>Add</button>
                </div>
                <p className="text-xs text-subtle">Module names must match the course names used in marks (e.g. FILMMAKING).</p>
              </fieldset>
            )
          })()}
          <button type="submit" disabled={saving} className="btn-primary w-full py-3.5">{saving ? 'Saving…' : 'Save'}</button>
        </form>
      </Modal>
    </div>
  )
}
