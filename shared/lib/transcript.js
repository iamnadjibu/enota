/**
 * Official academic transcript (PDF, text-based: selectable and searchable),
 * set in Montserrat.
 *
 * One trainee can have several marks records (one per faculty); all appear on
 * a single transcript with a cumulative academic summary, completion status,
 * grading scale, certification and online verification.
 */
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import QRCode from 'qrcode'
import logoUrl from '../brand/logo-full.png'
import markUrl from '../brand/logo-mark.png'
import fontRegular from '../brand/fonts/Montserrat_400Regular.ttf'
import fontItalic from '../brand/fonts/Montserrat_400Regular_Italic.ttf'
import fontSemi from '../brand/fonts/Montserrat_600SemiBold.ttf'
import fontBold from '../brand/fonts/Montserrat_700Bold.ttf'
import { summarise, cumulative, gradeComment, groupCourses, GRADE_SCALE, PASS_MARK } from './grading'
import { programmeStatus, statusWording, STATUS_STYLE } from './completion'

const C = {
  ink: [20, 28, 25],
  muted: [96, 110, 104],
  faint: [150, 162, 157],
  line: [212, 224, 218],
  brand: [3, 95, 64],
  brandMid: [23, 129, 93],
  tint: [244, 250, 247],
  tintStrong: [228, 244, 236],
  fail: [176, 38, 28],
}

const SITE = 'https://enotaportal.web.app'
const F = 'Montserrat'
const FS = 'MontserratSemiBold'

// ---------------------------------------------------------------------------
// assets
// ---------------------------------------------------------------------------
async function fetchBuffer(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not load ${url}`)
  return res.arrayBuffer()
}

function toBinaryString(buf) {
  const bytes = new Uint8Array(buf)
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return out
}

async function toDataUrl(url) {
  const buf = await fetchBuffer(url)
  return 'data:image/png;base64,' + btoa(toBinaryString(buf))
}

let fontCache
async function loadFonts() {
  if (!fontCache) {
    fontCache = Promise.all([fontRegular, fontItalic, fontSemi, fontBold].map(async u => btoa(toBinaryString(await fetchBuffer(u)))))
  }
  return fontCache
}

/** Register Montserrat in this PDF; falls back to Helvetica if fonts fail. */
async function useMontserrat(pdf) {
  try {
    const [reg, ita, semi, bold] = await loadFonts()
    pdf.addFileToVFS('Montserrat-Regular.ttf', reg)
    pdf.addFont('Montserrat-Regular.ttf', F, 'normal')
    pdf.addFileToVFS('Montserrat-Italic.ttf', ita)
    pdf.addFont('Montserrat-Italic.ttf', F, 'italic')
    pdf.addFileToVFS('Montserrat-Bold.ttf', bold)
    pdf.addFont('Montserrat-Bold.ttf', F, 'bold')
    pdf.addFileToVFS('Montserrat-SemiBold.ttf', semi)
    pdf.addFont('Montserrat-SemiBold.ttf', FS, 'normal')
    return { regular: F, semi: FS }
  } catch (err) {
    console.warn('Montserrat could not be loaded; using Helvetica', err)
    return { regular: 'helvetica', semi: 'helvetica' }
  }
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function docId(regNumber, date) {
  // Short, human-readable transcript number printed on every page.
  let h = 0
  const s = `${regNumber}|${date.toISOString().slice(0, 10)}`
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return `ENT-${date.getFullYear()}-${h.toString(36).toUpperCase().padStart(7, '0')}`
}

const fmtDate = d => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })
const fmtIso = iso => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : fmtDate(d)
}

// ---------------------------------------------------------------------------
// transcript
// ---------------------------------------------------------------------------
/**
 * @param {object[]} records  marks records for ONE trainee (same regNumber)
 * @param {object}   opts     { faculties, issuer }
 * @returns {Promise<jsPDF>}
 */
export async function buildTranscript(records, opts = {}) {
  if (!records?.length) throw new Error('No records')
  const first = records[0]
  const name = `${first.firstName || ''} ${first.lastName || ''}`.trim().toUpperCase() || 'NOT RECORDED'
  const reg = (first.regNumber || '').toUpperCase()
  const issued = new Date()
  const ref = docId(reg, issued)
  const verifyUrl = `${SITE}/marks?reg=${encodeURIComponent(reg)}`

  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  const W = pdf.internal.pageSize.getWidth()
  const H = pdf.internal.pageSize.getHeight()
  const M = 18
  const CW = W - 2 * M
  const BOTTOM = H - 24 // keep clear of the footer

  const [fonts, logo, mark, qr] = await Promise.all([
    useMontserrat(pdf),
    toDataUrl(logoUrl).catch(() => null),
    toDataUrl(markUrl).catch(() => null),
    QRCode.toDataURL(verifyUrl, { margin: 0, width: 260, color: { dark: '#035F40', light: '#FFFFFF' } }).catch(() => null),
  ])
  const font = (style = 'normal') => {
    if (style === 'semi') pdf.setFont(fonts.semi, 'normal')
    else pdf.setFont(fonts.regular, style)
    return pdf
  }
  const tableFont = { font: fonts.regular }

  const ensureSpace = (y, needed) => (y + needed > BOTTOM ? (pdf.addPage(), 22) : y)

  const sectionTitle = (y, text) => {
    font('semi').setFontSize(8.5).setTextColor(...C.brandMid)
    pdf.setCharSpace(0.6)
    pdf.text(text.toUpperCase(), M, y)
    pdf.setCharSpace(0)
    pdf.setDrawColor(...C.line).setLineWidth(0.25)
    pdf.line(M, y + 2, W - M, y + 2)
    return y + 6
  }

  // ---------- header ----------
  pdf.setFillColor(...C.brand)
  pdf.rect(0, 0, W, 3, 'F')
  if (logo) pdf.addImage(logo, 'PNG', M, 10, 25.5, 18)
  font('semi').setFontSize(8).setTextColor(...C.brandMid)
  pdf.setCharSpace(1.2)
  pdf.text('ENOTA PORTAL', W - M, 13.5, { align: 'right' })
  pdf.setCharSpace(0)
  font('bold').setFontSize(16).setTextColor(...C.ink)
  pdf.text('Official Academic Transcript', W - M, 21, { align: 'right' })
  font('normal').setFontSize(8).setTextColor(...C.muted)
  pdf.text('Kigali, Rwanda  ·  enotaportal.web.app', W - M, 26.5, { align: 'right' })
  pdf.setDrawColor(...C.brand).setLineWidth(0.6)
  pdf.line(M, 33, W - M, 33)

  // ---------- trainee details ----------
  const faculties = [...new Set(records.map(r => r.faculty).filter(Boolean))]
  const institutions = [...new Set(records.map(r => r.institution).filter(Boolean))]
  const facultyList = opts.faculties || []
  const statusOf = r => {
    const st = programmeStatus(r, facultyList)
    return { st, words: statusWording(st, name, r.faculty) }
  }
  const labelled = records.map(r => ({ faculty: r.faculty, label: statusOf(r).words?.label })).filter(x => x.label)
  const statusSummary = labelled.map(x => (records.length > 1 ? `${x.faculty}: ${x.label}` : x.label)).join('\n')

  let y = sectionTitle(41, 'Trainee information')
  autoTable(pdf, {
    startY: y,
    margin: { left: M, right: M },
    theme: 'plain',
    styles: { ...tableFont, fontSize: 9, cellPadding: { top: 1.9, bottom: 1.9, left: 3, right: 3 }, textColor: C.ink, fillColor: C.tint },
    columnStyles: {
      0: { textColor: C.muted, cellWidth: 30, fontSize: 7.8 },
      1: { fontStyle: 'bold', cellWidth: CW / 2 - 30 },
      2: { textColor: C.muted, cellWidth: 32, fontSize: 7.8 },
      3: { fontStyle: 'bold' },
    },
    body: [
      ['Full name', name, 'Registration no.', reg || 'Not recorded'],
      ['Gender', first.gender || 'Not recorded', 'Transcript no.', ref],
      ['Institution', institutions.join(', ') || 'Not recorded', 'Date of issue', fmtDate(issued)],
      ['Programme(s)', faculties.join('\n') || 'Not recorded', 'Status', statusSummary || 'Results to date'],
    ],
    didDrawPage: () => {},
  })
  y = pdf.lastAutoTable.finalY + 8

  // ---------- one section per programme ----------
  const sorted = [...records].sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
  y = ensureSpace(y, 40)
  y = sectionTitle(y, sorted.length > 1 ? 'Academic record by programme' : 'Academic record')

  for (const r of sorted) {
    const s = summarise(r.marks)
    y = ensureSpace(y, 36)

    // Programme heading
    pdf.setFillColor(...C.tintStrong)
    pdf.rect(M, y, CW, 9, 'F')
    pdf.setFillColor(...C.brand)
    pdf.rect(M, y, 1.4, 9, 'F')
    font('bold').setFontSize(9.5).setTextColor(...C.brand)
    pdf.text((r.faculty || 'General programme').toUpperCase(), M + 4.5, y + 5.9)
    font('normal').setFontSize(7.6).setTextColor(...C.muted)
    const when = fmtIso(r.updatedAt || r.createdAt)
    pdf.text([r.institution, when && `Last updated ${when}`].filter(Boolean).join('  ·  '), W - M - 3, y + 5.9, { align: 'right' })

    const groups = groupCourses(r)
    const grouped = Object.keys(r.sections || {}).length > 0
    let n = 0
    autoTable(pdf, {
      startY: y + 10,
      margin: { left: M, right: M, bottom: 26 },
      head: [['No.', 'Module', 'Score (%)', 'Grade', 'Result']],
      body: groups.flatMap(g => [
        ...(grouped && g.title
          ? [[{ content: g.title, colSpan: 5, styles: { fillColor: C.tint, textColor: C.brandMid, fontStyle: 'bold', fontSize: 7.8 } }]]
          : []),
        ...g.courses.map(c => [String(++n), c.course, c.score === null ? 'Pending' : c.score.toFixed(c.score % 1 ? 2 : 0), c.grade, c.passed ? 'Pass' : 'Fail']),
      ]),
      foot: [['', 'Programme average', s.average.toFixed(2), s.grade, `${s.passed} of ${s.total} passed`]],
      theme: 'grid',
      styles: { ...tableFont, fontSize: 8.8, cellPadding: { top: 2.2, bottom: 2.2, left: 2.6, right: 2.6 }, lineColor: C.line, lineWidth: 0.2, textColor: C.ink },
      headStyles: { fillColor: C.brand, textColor: 255, fontStyle: 'bold', fontSize: 8 },
      footStyles: { fillColor: C.tintStrong, textColor: C.ink, fontStyle: 'bold' },
      columnStyles: {
        0: { cellWidth: 12, halign: 'center', textColor: C.muted },
        2: { cellWidth: 24, halign: 'right' },
        3: { cellWidth: 18, halign: 'center', fontStyle: 'bold' },
        4: { cellWidth: 34, halign: 'center' },
      },
      didParseCell: d => {
        if (d.section === 'body' && d.column.index === 4 && d.cell.raw === 'Fail') d.cell.styles.textColor = C.fail
        if (d.section === 'head' && (d.column.index === 2)) d.cell.styles.halign = 'right'
        if (d.section === 'head' && (d.column.index === 0 || d.column.index === 3 || d.column.index === 4)) d.cell.styles.halign = 'center'
      },
    })
    y = pdf.lastAutoTable.finalY + 5

    // Completion statement for this programme
    const { st, words } = statusOf(r)
    if (words) {
      const color = STATUS_STYLE[st.status].pdf
      font('normal').setFontSize(8.3)
      const lines = pdf.splitTextToSize(words.text, CW - 10)
      const h = 8.5 + lines.length * 3.9
      y = ensureSpace(y, h + 4)
      pdf.setFillColor(...C.tint)
      pdf.rect(M, y, CW, h, 'F')
      pdf.setFillColor(...color)
      pdf.rect(M, y, 1.4, h, 'F')
      font('bold').setFontSize(8.3).setTextColor(...color)
      pdf.setCharSpace(0.4)
      pdf.text(words.title, M + 5, y + 5)
      pdf.setCharSpace(0)
      font('normal').setFontSize(8.3).setTextColor(...C.ink)
      pdf.text(lines, M + 5, y + 9.6)
      y += h + 7
    } else {
      y += 3
    }
  }

  // ---------- academic summary ----------
  const cum = cumulative(records)
  y = ensureSpace(y, 34)
  y = sectionTitle(y, 'Academic summary')
  const cols = [
    ['Modules taken', String(cum.courses)],
    ['Modules passed', String(cum.passed)],
    ['Cumulative average', `${cum.average.toFixed(2)}%`],
    ['Overall grade', cum.grade],
  ]
  const cw = CW / 4
  pdf.setDrawColor(...C.line).setLineWidth(0.25)
  pdf.setFillColor(...C.tint)
  pdf.rect(M, y, CW, 19, 'FD')
  cols.forEach(([label, value], i) => {
    const x = M + cw * i + cw / 2
    if (i) pdf.line(M + cw * i, y + 3, M + cw * i, y + 16)
    font('normal').setFontSize(7.2).setTextColor(...C.muted)
    pdf.setCharSpace(0.4)
    pdf.text(label.toUpperCase(), x, y + 6.5, { align: 'center' })
    pdf.setCharSpace(0)
    font('bold').setFontSize(14).setTextColor(...C.brand)
    pdf.text(value, x, y + 14.5, { align: 'center' })
  })
  y += 23
  font('italic').setFontSize(8.3).setTextColor(...C.muted)
  pdf.text(gradeComment(cum.grade), M, y)
  y += 8

  // ---------- grading scale ----------
  y = ensureSpace(y, 26)
  y = sectionTitle(y, 'Grading scale')
  autoTable(pdf, {
    startY: y,
    margin: { left: M, right: M },
    head: [GRADE_SCALE.map(g => g.grade)],
    body: [
      GRADE_SCALE.map((g, i) => `${g.min} to ${i === 0 ? 100 : GRADE_SCALE[i - 1].min - 1}`),
      GRADE_SCALE.map(g => g.label),
    ],
    theme: 'grid',
    styles: { ...tableFont, fontSize: 7, cellPadding: 1.4, halign: 'center', lineColor: C.line, lineWidth: 0.2, textColor: C.ink },
    headStyles: { fillColor: C.brandMid, textColor: 255, fontStyle: 'bold' },
  })
  y = pdf.lastAutoTable.finalY + 3
  font('normal').setFontSize(7.2).setTextColor(...C.muted)
  pdf.text(`Pass mark per module: ${PASS_MARK}%. A programme is completed when every required module has a mark and the average is at least ${PASS_MARK}%.`, M, y + 2.5, { maxWidth: CW })
  y += 10

  // ---------- certification ----------
  y = ensureSpace(y, 58)
  y = sectionTitle(y, 'Certification')
  font('normal').setFontSize(8.5).setTextColor(...C.ink)
  const cert = pdf.splitTextToSize(
    `This is to certify that the information above is a true and accurate record of the academic results of ${name} ` +
    `(Registration no. ${reg || 'not recorded'}) as held in the eNOTA Portal on ${fmtDate(issued)}. This transcript is issued electronically; ` +
    'any alteration renders it invalid. Its authenticity can be confirmed at any time using the verification code below.',
    CW,
  )
  pdf.text(cert, M, y + 1.5)
  y += cert.length * 3.9 + 6

  // QR + verification | signature | stamp
  if (qr) pdf.addImage(qr, 'PNG', M, y, 24, 24)
  font('bold').setFontSize(8.3).setTextColor(...C.ink)
  pdf.text('Verify online', M + 28, y + 4)
  font('normal').setFontSize(7.4).setTextColor(...C.muted)
  pdf.text(pdf.splitTextToSize(`Scan the code, or visit ${SITE.replace('https://', '')}/marks and search ${reg}. Transcript no. ${ref}.`, 52), M + 28, y + 8.5)

  const sx = M + 92
  pdf.setDrawColor(...C.ink).setLineWidth(0.25)
  pdf.line(sx, y + 17, sx + 46, y + 17)
  font('semi').setFontSize(8).setTextColor(...C.ink)
  pdf.text(opts.issuer || 'Academic Registrar', sx, y + 21.5)
  font('normal').setFontSize(7.2).setTextColor(...C.muted)
  pdf.text(`Date: ${fmtDate(issued)}`, sx, y + 25.5)

  const cx = W - M - 12, cy = y + 12
  pdf.setDrawColor(...C.faint).setLineWidth(0.3)
  pdf.setLineDashPattern([1, 1], 0)
  pdf.circle(cx, cy, 11.5, 'S')
  pdf.setLineDashPattern([], 0)
  font('normal').setFontSize(6.5).setTextColor(...C.faint)
  pdf.text(['OFFICIAL', 'STAMP'], cx, cy - 0.5, { align: 'center' })
  y += 33

  // ---------- end marker ----------
  font('semi').setFontSize(7.5).setTextColor(...C.faint)
  pdf.setCharSpace(1.5)
  pdf.text('END OF TRANSCRIPT', W / 2, Math.min(y + 2, BOTTOM + 2), { align: 'center' })
  pdf.setCharSpace(0)

  // ---------- watermark, footer and page numbers on every page ----------
  const pages = pdf.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    pdf.setPage(p)
    if (mark && pdf.GState) {
      pdf.setGState(new pdf.GState({ opacity: 0.045 }))
      pdf.addImage(mark, 'PNG', W / 2 - 45, H / 2 - 34, 90, 68)
      pdf.setGState(new pdf.GState({ opacity: 1 }))
    }
    pdf.setDrawColor(...C.line).setLineWidth(0.25)
    pdf.line(M, H - 17, W - M, H - 17)
    font('semi').setFontSize(7.4).setTextColor(...C.muted)
    pdf.text(`${name}  ·  ${reg}`, M, H - 12.5)
    font('normal').setFontSize(7.4)
    pdf.text(`Transcript no. ${ref}`, W / 2, H - 12.5, { align: 'center' })
    pdf.text(`Page ${p} of ${pages}`, W - M, H - 12.5, { align: 'right' })
    pdf.setFontSize(6.6).setTextColor(...C.faint)
    pdf.text('Issued electronically by eNOTA Portal  ·  Designed and Developed by NEST Gates · nestgates.site', W / 2, H - 7.5, { align: 'center' })
    pdf.setFillColor(...C.brand)
    pdf.rect(0, H - 3, W, 3, 'F')
  }

  pdf.setProperties({
    title: `Official Academic Transcript · ${name} (${reg})`,
    subject: `Academic transcript ${ref}`,
    author: 'eNOTA Portal',
    keywords: `transcript, ${reg}, ${ref}`,
    creator: 'eNOTA Portal · Designed and Developed by NEST Gates (nestgates.site)',
  })
  return pdf
}

export async function downloadTranscript(records, opts) {
  const pdf = await buildTranscript(records, opts)
  const first = records[0]
  const safe = `${first.lastName || ''}_${first.firstName || ''}_${first.regNumber || ''}`.replace(/[^\w-]+/g, '_')
  pdf.save(`Transcript_${safe}.pdf`)
}
