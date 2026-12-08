// Shared helpers for the area pipeline (see README.md).
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// AREAS_DIR lets a test run use a different rules/ and output/ folder.
export const HERE = process.env.AREAS_DIR || dirname(fileURLToPath(import.meta.url))
export const RULES_DIR = join(HERE, 'rules')
export const AREAS_CSV = join(RULES_DIR, 'areas.csv')
export const ALIASES_CSV = join(RULES_DIR, 'aliases.csv')
// one output folder per dump: output/<dump file name without extension>/
export const outDir = (dumpPath) => join(HERE, 'output', basename(dumpPath).replace(/\.[^.]+$/, ''))

export const NO_AREA = '(no area)' // shops whose area was left empty: never linked automatically
export const SKIP = 'SKIP' // a decision: leave these shops without an area for now

// ---------- text ----------
// One standard form for a typed area: NFC (ড় / য় can be stored two ways), single spaces, trimmed.
// Same as the app's cleanAreaName.
export const clean = (t) => (t ?? '').normalize('NFC').replace(/\s+/g, ' ').trim()
// Two typed areas with the same key are the same text (case is ignored too).
export const key = (t) => clean(t).toLowerCase()
// The same key, worked out inside Postgres by the shop-area seed.
export const sqlKey = (col) => `lower(btrim(regexp_replace(normalize(coalesce(${col}, ''), NFC), '\\s+', ' ', 'g')))`
// For suggestions only: also ignores spaces, punctuation, and Bangla vs English digits.
const BN_DIGITS = '০১২৩৪৫৬৭৮৯'
export const loose = (t) =>
  key(t).replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d))).replace(/[\s\-.,:;'"()/।]/g, '')

export const cmp = (a, b) => a.localeCompare(b, 'bn')
export const codeNum = (c) => Number(c.slice(1))
export const codeOf = (n) => 'A' + String(n).padStart(3, '0')
export const sqlText = (t) => `'${String(t).replace(/'/g, "''")}'`

// letters that differ between two texts (Levenshtein, by Unicode character)
export function distance(a, b) {
  const x = Array.from(a)
  const y = Array.from(b)
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const cur = [i]
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[y.length]
}

// ---------- CSV (UTF-8 with BOM so Excel / LibreOffice show Bangla correctly; every field quoted) ----------
export function readCsv(file, required = []) {
  const text = readFileSync(file, 'utf8').replace(/^﻿/, '')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  let line = 1
  let rowLine = 1
  const endRow = () => {
    row.push(field)
    field = ''
    if (row.some((v) => v.trim() !== '')) rows.push({ cells: row, line: rowLine })
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else { if (c === '\n') line++; field += c }
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      endRow()
      line++
      rowLine = line
    } else field += c
  }
  if (field !== '' || row.length) endRow()
  if (!rows.length) throw new Error(`${basename(file)} is empty`)
  const cols = rows[0].cells.map((h) => h.trim())
  const missing = required.filter((c) => !cols.includes(c))
  if (missing.length) throw new Error(`${basename(file)}: missing column(s) ${missing.join(', ')}. Its columns: ${cols.join(', ')}`)
  return rows.slice(1).map(({ cells, line: l }) => ({
    ...Object.fromEntries(cols.map((c, j) => [c, (cells[j] ?? '').trim()])),
    _line: l,
  }))
}

export function writeCsv(file, cols, rows) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
  writeFileSync(file, '﻿' + [cols, ...rows].map((r) => r.map(q).join(',')).join('\n') + '\n')
}

// ---------- the dump ----------
// Active shops from a pg_dump file (custom format, read with pg_restore; nothing is restored anywhere).
// A .csv with columns name,area,user_id also works (handy for trying things out).
export function readShops(dumpPath) {
  if (!existsSync(dumpPath)) throw new Error(`No such file: ${dumpPath}`)
  if (dumpPath.endsWith('.csv')) {
    return readCsv(dumpPath, ['name', 'area']).map((r) => ({
      name: clean(r.name), area: clean(r.area) || NO_AREA, user_id: r.user_id || null,
    }))
  }
  const sql = execFileSync('pg_restore', ['--data-only', '--table=shops', '-f', '-', dumpPath],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const lines = sql.split('\n')
  const start = lines.findIndex((l) => /^COPY (public\.)?shops \(/.test(l))
  if (start === -1) throw new Error('No shops data found in the dump.')
  const cols = lines[start].match(/\((.*)\) FROM stdin;/)[1].split(',').map((c) => c.trim())
  const at = (name) => cols.indexOf(name)
  const decode = (v) => (v === '\\N' ? null
    : v.replace(/\\(.)/g, (_, c) => ({ t: '\t', n: '\n', r: '\r', b: '\b', f: '\f', v: '\v' })[c] ?? c))
  const shops = []
  for (let i = start + 1; i < lines.length && lines[i] !== '\\.'; i++) {
    const f = lines[i].split('\t').map(decode)
    if (f[at('deleted_at')] !== null) continue // soft-deleted shop
    shops.push({ name: clean(f[at('name')]), area: clean(f[at('area')]) || NO_AREA, user_id: f[at('user_id')] })
  }
  return shops
}

// typed areas of the shops, grouped by key: Map(key -> { raw, shops: [names] }) (raw = first spelling seen)
export function groupByArea(shops) {
  const groups = new Map()
  for (const s of shops) {
    const k = s.area === NO_AREA ? NO_AREA : key(s.area)
    if (!groups.has(k)) groups.set(k, { raw: s.area, shops: [] })
    groups.get(k).shops.push(s.name)
  }
  return groups
}

// ---------- the rules (your decisions) ----------
// rules/areas.csv   area_code,area_name   the master list; a code is never changed or reused
// rules/aliases.csv raw_text,area_code    a typed area -> its master area (or SKIP)
// A typed area that is exactly a master area's name needs no alias.
export function loadRules() {
  if (!existsSync(AREAS_CSV) || !existsSync(ALIASES_CSV)) {
    throw new Error('rules/areas.csv or rules/aliases.csv is missing. Run "init" first.')
  }
  const problems = []
  const areas = readCsv(AREAS_CSV, ['area_code', 'area_name'])
    .map((r) => ({ code: r.area_code.toUpperCase(), name: clean(r.area_name), line: r._line }))
  const byCode = new Map()
  const byName = new Map()
  for (const a of areas) {
    const at = `areas.csv line ${a.line}`
    if (!/^A\d{3,}$/.test(a.code)) problems.push(`${at}: "${a.code}" is not a code like A001`)
    if (!a.name) problems.push(`${at}: empty area name`)
    if (a.name.length > 100) problems.push(`${at}: name longer than 100 letters`)
    if (byCode.has(a.code)) problems.push(`${at}: code ${a.code} is used twice`)
    if (byName.has(key(a.name))) problems.push(`${at}: "${a.name}" is already ${byName.get(key(a.name)).code}`)
    byCode.set(a.code, a)
    byName.set(key(a.name), a)
  }
  const aliases = readCsv(ALIASES_CSV, ['raw_text', 'area_code'])
    .map((r) => ({ raw: clean(r.raw_text), code: r.area_code.toUpperCase(), line: r._line }))
  const byAlias = new Map()
  for (const x of aliases) {
    const at = `aliases.csv line ${x.line} ("${x.raw}")`
    if (!x.raw) problems.push(`${at}: empty raw_text`)
    if (x.code !== SKIP && !byCode.has(x.code)) problems.push(`${at}: there is no area ${x.code} in areas.csv`)
    const k = key(x.raw)
    if (byAlias.has(k)) problems.push(`${at}: this text is already on line ${byAlias.get(k).line}`)
    const named = byName.get(k)
    if (named && named.code !== x.code) problems.push(`${at}: this is the name of ${named.code}, it can't point to ${x.code}`)
    byAlias.set(k, x)
  }
  if (problems.length) throw new Error('Problems in rules/:\n  ' + problems.join('\n  '))

  // what a typed area becomes: an area { code, name }, SKIP, or null (no decision yet)
  const resolve = (raw) => {
    if (raw === NO_AREA) return SKIP
    const k = key(raw)
    if (byName.has(k)) return byName.get(k)
    const a = byAlias.get(k)
    if (!a) return null
    return a.code === SKIP ? SKIP : byCode.get(a.code)
  }
  const nextCode = () => codeOf(Math.max(0, ...areas.map((a) => codeNum(a.code))) + 1)
  return { areas, aliases, byCode, byName, byAlias, resolve, nextCode }
}

export function writeRules(areas, aliases) {
  writeCsv(AREAS_CSV, ['area_code', 'area_name'],
    [...areas].sort((a, b) => codeNum(a.code) - codeNum(b.code)).map((a) => [a.code, a.name]))
  writeCsv(ALIASES_CSV, ['raw_text', 'area_code'],
    [...aliases].sort((a, b) => cmp(a.raw, b.raw)).map((x) => [x.raw, x.code]))
}

export const dhakaNow = () =>
  new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Dhaka' }).slice(0, 16)
export { dirname }
