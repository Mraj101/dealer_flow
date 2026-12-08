// Area pipeline: typed shop areas -> your decisions -> seed SQL. See README.md.
//
//   node script/areas/areas.mjs init                    one time: rules/ from the approved Nov 30 lists
//   node script/areas/areas.mjs review <dump>           typed areas with no decision -> output/<dump>/review.csv
//   node script/areas/areas.mjs apply  <review.csv>     your decisions -> rules/areas.csv + rules/aliases.csv
//   node script/areas/areas.mjs build  <dump>           seeds + checks -> output/<dump>/
//
// The script never decides a merge. It only suggests; the "decision" column in review.csv is yours.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  ALIASES_CSV, AREAS_CSV, HERE, NO_AREA, RULES_DIR, SKIP,
  clean, cmp, codeNum, codeOf, dhakaNow, distance, groupByArea, key, loadRules, loose,
  outDir, readCsv, readShops, sqlKey, sqlText, writeCsv, writeRules,
} from './lib.mjs'

// Words that make a place different (your rule: "গলি", "রোড", "আগে", "পেছনে" ... = a separate area).
// Only used for suggestions. Add words here if you find more.
const SEPARATE_WORDS = ['গলি', 'গল্লি', 'গল্লী', 'রোড', 'মোড়', 'আগে', 'পেছনে', 'পিছনে', 'ভেতর', 'ভিতর',
  'সড়ক', 'মসজিদ', 'ঘাট', 'গেট', 'গেইট', 'স্ট্যান্ড', 'বাজার', 'কবরস্থান', 'স্কুল', 'মাদ্রাসা', 'পুল']
  .map((w) => w.normalize('NFC'))
const separateWord = (words) => words.find((w) => SEPARATE_WORDS.some((s) => w.includes(s)))

const fail = (msg) => { console.error(`\n✗ ${msg}\n`); process.exit(1) }
const need = (arg, what) => {
  if (!arg) fail(`Give the ${what}.`)
  const p = resolve(arg)
  if (!existsSync(p)) fail(`No such file: ${p}`)
  return p
}

// ---------- init: rules/ from the outputs of script/area-master.mjs (Nov 30, approved) ----------
function init() {
  if (existsSync(AREAS_CSV) || existsSync(ALIASES_CSV)) fail('rules/ already exists. init is only for the first time.')
  const old = join(HERE, '..', 'output')
  const list = readFileSync(join(old, 'area-list.txt'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
    const m = l.match(/^(A\d{3,})\s+(.+)$/)
    if (!m) fail(`area-list.txt: can't read the line "${l}"`)
    return { code: m[1], name: clean(m[2]) }
  })
  const nameOf = new Map(list.map((a) => [a.code, a.name]))
  const seed = readFileSync(join(old, 'area-map-seed.sql'), 'utf8')
  const typed = [...seed.matchAll(/^\s+\('((?:[^']|'')*)', '(A\d{3,})'\),?$/gm)]
    .map((m) => ({ raw: clean(m[1].replace(/''/g, "'")), code: m[2] }))
  if (!typed.length) fail('area-map-seed.sql: found no typed areas in it')
  for (const t of typed) if (!nameOf.has(t.code)) fail(`area-map-seed.sql uses ${t.code}, which is not in area-list.txt`)
  // a typed area that is exactly its master name needs no alias
  const aliases = typed.filter((t) => key(t.raw) !== key(nameOf.get(t.code)))
  mkdirSync(RULES_DIR, { recursive: true })
  writeRules(list, aliases)
  loadRules() // check what was written
  console.log(`rules/areas.csv    ${list.length} master areas (${list[0].code}-${list.at(-1).code})`)
  console.log(`rules/aliases.csv  ${aliases.length} typed spellings that merge into a master area`)
  console.log(`(from ${typed.length} typed areas in area-map-seed.sql; the other ${typed.length - aliases.length} are exactly a master name)`)
}

// ---------- suggestion for one typed area (never applied by itself) ----------
function suggest(raw, rules) {
  const known = [
    ...rules.areas.map((a) => ({ text: a.name, area: a })),
    ...rules.aliases.filter((x) => x.code !== SKIP).map((x) => ({ text: x.raw, area: rules.byCode.get(x.code) })),
  ]
  const label = (k) => (key(k.text) === key(k.area.name) ? `"${k.area.name}"` : `"${k.text}" (= ${k.area.name})`)
  const merge = (k, why) => ({ code: k.area.code, name: k.area.name, why })
  const fresh = (why) => ({ code: 'new', name: clean(raw), why })

  // 1. the same letters, only spaces / punctuation / ১২৩ vs 123 differ
  const lr = loose(raw)
  const same = known.find((k) => loose(k.text) === lr)
  if (same) return merge(same, `same as ${label(same)} apart from spaces/punctuation/digits`)

  // 2. one is the other with extra words
  const words = (t) => key(t).split(' ')
  const rw = words(raw)
  let sub = null
  let guarded = null
  for (const k of known) {
    const kw = words(k.text)
    if (kw.length === rw.length) continue
    const [small, big] = kw.length < rw.length ? [kw, rw] : [rw, kw]
    if (!small.every((w) => big.includes(w))) continue
    const extra = big.filter((w) => !small.includes(w))
    const sep = separateWord(extra)
    if (sep) guarded ??= { k, sep }
    else if (!sub || extra.length < sub.extra.length) sub = { k, extra }
  }
  if (sub) return merge(sub.k, `maybe the same place as ${label(sub.k)}: differs only by "${sub.extra.join(' ')}"`)

  // 3. close spelling (a letter or two)
  let best = null
  for (const k of known) {
    const d = distance(lr, loose(k.text))
    if (!best || d < best.d) best = { k, d }
  }
  const limit = Array.from(lr).length > 12 ? 3 : 2
  if (best && best.d <= limit) {
    const extra = [...rw.filter((w) => !words(best.k.text).includes(w)), ...words(best.k.text).filter((w) => !rw.includes(w))]
    const sep = separateWord(extra)
    if (!sep) return merge(best.k, `close spelling to ${label(best.k)} (${best.d} letter${best.d === 1 ? '' : 's'} differ)`)
  }

  if (guarded) return fresh(`like ${label(guarded.k)} but has "${guarded.sep}": your rule says a separate area`)
  return fresh('no similar area found')
}

// ---------- review: what needs a decision ----------
function review(dumpArg, force) {
  const dump = need(dumpArg, 'dump file')
  const rules = loadRules()
  const shops = readShops(dump)
  const groups = [...groupByArea(shops).values()].sort((a, b) => cmp(a.raw, b.raw))
  const out = outDir(dump)
  mkdirSync(out, { recursive: true })

  const reviewFile = join(out, 'review.csv')
  if (existsSync(reviewFile) && !force) {
    // don't throw away decisions that were filled in but not applied yet
    const pending = readCsv(reviewFile).filter((r) => r.decision && !rules.resolve(clean(r.raw_text))).length
    if (pending) fail(`${reviewFile}\nhas ${pending} decisions that are not applied yet. Run "apply" on it first, or add --force to overwrite it.`)
  }

  const todo = []
  const all = []
  for (const g of groups) {
    const r = rules.resolve(g.raw)
    all.push([g.raw, g.shops.length, r === SKIP ? 'skip' : r ? r.code : 'NO DECISION', r && r !== SKIP ? r.name : ''])
    if (!r) todo.push({ ...g, s: suggest(g.raw, rules) })
  }
  writeCsv(join(out, 'all-areas.csv'), ['raw_text', 'shops', 'area_code', 'area_name'], all)

  const noArea = groups.find((g) => g.raw === NO_AREA)
  const lines = [
    `AREA REVIEW  ${dhakaNow()}`,
    `Dump: ${basename(dump)}`,
    '',
    `Shops ........................... ${shops.length}`,
    `Typed areas ..................... ${groups.length}`,
    `Already decided ................. ${groups.length - todo.length}`,
    `Need your decision .............. ${todo.length}`,
    `  suggested: merge into an area . ${todo.filter((t) => t.s.code !== 'new').length}`,
    `  suggested: new area ........... ${todo.filter((t) => t.s.code === 'new').length}`,
    `Shops with no area typed ........ ${noArea ? noArea.shops.length : 0} (never linked automatically)`,
    '',
  ]
  if (todo.length) {
    writeCsv(reviewFile, ['raw_text', 'shops', 'sample_shops', 'suggested_code', 'suggested_name', 'why', 'decision'],
      todo.map((t) => [t.raw, t.shops.length, t.shops.slice(0, 3).join('; ') + (t.shops.length > 3 ? '; …' : ''),
        t.s.code, t.s.name, t.s.why, '']))
    lines.push(
      'Next: open review.csv and fill in the "decision" column for every row:',
      '  A041          merge into that master area',
      '  new           make a new master area with this name',
      '  new:<name>    make a new master area, with the name written correctly',
      '  skip          leave these shops without an area (set it later in the app)',
      'The suggestion columns are only hints. Then run:',
      `  node script/areas/areas.mjs apply ${join(out, 'review.csv')}`,
    )
  } else {
    lines.push('Nothing to decide. Next:', `  node script/areas/areas.mjs build ${dump}`)
  }
  writeFileSync(join(out, 'review-summary.txt'), lines.join('\n') + '\n')
  console.log(lines.join('\n'))
  console.log(`\nWrote ${out}/`)
}

// ---------- apply: your decisions -> rules/ ----------
function apply(reviewArg) {
  const file = need(reviewArg, 'review.csv')
  const rules = loadRules()
  const rows = readCsv(file, ['raw_text', 'decision'])
  const problems = []
  const newAreas = []
  const newAliases = []
  const createdByName = new Map()
  const seen = new Map()
  let next = codeNum(rules.nextCode())
  const count = { merged: 0, created: 0, skipped: 0, already: 0 }

  for (const r of rows) {
    const raw = clean(r.raw_text)
    const d = r.decision.trim()
    const at = `line ${r._line} ("${raw}")`
    if (!raw) { problems.push(`line ${r._line}: empty raw_text`); continue }
    if (seen.has(key(raw))) { problems.push(`${at}: same text as line ${seen.get(key(raw))}`); continue }
    seen.set(key(raw), r._line)
    if (rules.resolve(raw)) { count.already++; continue } // decided in an earlier apply
    if (!d) { problems.push(`${at}: no decision`); continue }

    if (/^a\d{3,}$/i.test(d)) {
      const code = d.toUpperCase()
      if (!rules.byCode.has(code) && !newAreas.some((a) => a.code === code)) {
        problems.push(`${at}: there is no area ${code}`)
        continue
      }
      newAliases.push({ raw, code })
      count.merged++
    } else if (/^skip$/i.test(d)) {
      newAliases.push({ raw, code: SKIP })
      count.skipped++
    } else if (/^new(\s*:.*)?$/i.test(d)) {
      const name = clean(d.replace(/^new\s*:?/i, '')) || raw
      if (name.length > 100) { problems.push(`${at}: the name is longer than 100 letters`); continue }
      const existing = rules.byName.get(key(name))
      if (existing) { problems.push(`${at}: an area named "${name}" already exists: write ${existing.code} instead`); continue }
      const spelled = rules.byAlias.get(key(name))
      if (spelled) { problems.push(`${at}: "${name}" is already a spelling of ${spelled.code}: write ${spelled.code} instead`); continue }
      let area = createdByName.get(key(name))
      if (!area) {
        area = { code: codeOf(next++), name }
        createdByName.set(key(name), area)
        newAreas.push(area)
        count.created++
      }
      if (key(raw) !== key(name)) newAliases.push({ raw, code: area.code })
    } else {
      problems.push(`${at}: "${d}" is not a decision. Use A### / new / new:<name> / skip`)
    }
  }

  if (problems.length) fail(`Nothing was changed. Fix these in ${basename(file)} and run apply again:\n  ${problems.join('\n  ')}`)
  if (!newAreas.length && !newAliases.length) return console.log(`Nothing new: all ${count.already} rows were already decided.`)

  const backup = join(dirname(file), `rules-before-apply-${dhakaNow().replace(/[: ]/g, '-')}`)
  cpSync(RULES_DIR, backup, { recursive: true })
  writeRules([...rules.areas, ...newAreas], [...rules.aliases, ...newAliases])
  loadRules() // check what was written

  console.log(`Merged into existing areas ... ${count.merged}`)
  console.log(`New master areas ............. ${count.created}`)
  for (const a of newAreas) console.log(`    ${a.code}  ${a.name}`)
  console.log(`Skipped (no area for now) .... ${count.skipped}`)
  if (count.already) console.log(`Already decided before ....... ${count.already}`)
  console.log(`\nUpdated rules/areas.csv and rules/aliases.csv (old copy: ${backup})`)
  console.log('Next: run "review" again on the same dump (it should say nothing to decide), then "build".')
}

// ---------- build: seeds + checks ----------
function build(dumpArg) {
  const dump = need(dumpArg, 'dump file')
  const rules = loadRules()
  const shops = readShops(dump)
  const groups = [...groupByArea(shops).values()]
  const open = groups.filter((g) => !rules.resolve(g.raw))
  if (open.length) {
    fail(`${open.length} typed areas have no decision yet, for example:\n  ${open.slice(0, 10).map((g) => g.raw).join('\n  ')}\nRun "review" on this dump first.`)
  }
  const out = outDir(dump)
  mkdirSync(out, { recursive: true })
  const from = `${basename(dump)}, built ${dhakaNow()}`

  // every text that links a shop: master names + aliases (not skip), by key
  const typed = new Map()
  for (const a of rules.areas) typed.set(key(a.name), a)
  for (const x of rules.aliases) if (x.code !== SKIP) typed.set(key(x.raw), rules.byCode.get(x.code))
  const typedRows = [...typed].sort(([a], [b]) => cmp(a, b))
  const areaValues = rules.areas.map((a) => `  (${sqlText(a.code)}, ${sqlText(a.name)})`).join(',\n')
  const first = rules.areas[0].code
  const last = rules.areas.at(-1).code

  writeFileSync(join(out, 'area-seed.sql'), `-- Area master: ${rules.areas.length} areas (${first}-${last}) from rules/areas.csv.
-- Generated by script/areas/areas.mjs from ${from}
-- Run in the Supabase SQL editor after supabase/10_areas.sql. TEST first, then PROD.
-- The areas go to the account that owns the shops: no User UID to fill in.
-- Safe to run again: an area whose code or name that account already has is skipped.

begin;

with v(area_code, area_name) as (values
${areaValues}
), owners as (
  select distinct user_id from shops where user_id is not null
)
insert into areas (user_id, area_code, area_name)
select o.user_id, v.area_code, v.area_name
from owners o cross join v
where not exists (select 1 from areas a where a.user_id = o.user_id and a.area_code = v.area_code)
  and not exists (select 1 from areas a where a.user_id = o.user_id and a.deleted_at is null
                  and lower(a.area_name) = lower(v.area_name));

commit;

-- areas per account (expect ${rules.areas.length}, or more if some were added in the app)
select user_id, count(*) as areas from areas where deleted_at is null group by user_id;
`)

  writeFileSync(join(out, 'shop-area-seed.sql'), `-- Link every shop to its master area (shop_areas). ${typedRows.length} typed spellings -> ${rules.areas.length} areas.
-- Generated by script/areas/areas.mjs from ${from}
-- Run AFTER area-seed.sql (and after supabase/11_shop_areas.sql), BEFORE supabase/12_sale_shop_area.sql.
-- Matching happens in the database on each shop's typed area (spaces, case and Unicode form ignored),
-- so it uses the shops that are in the database when you run it, not the ones in the dump.
-- A link is made only if the area still has the expected code AND name.
-- Shops that already have an area are skipped: safe to run again.

begin;

with typed(typed_key, area_code, area_name) as (values
${typedRows.map(([k, a]) => `  (${sqlText(k)}, ${sqlText(a.code)}, ${sqlText(a.name)})`).join(',\n')}
)
insert into shop_areas (user_id, shop_id, area_id)
select s.user_id, s.id, a.id
from shops s
join typed t on t.typed_key = ${sqlKey('s.area')}
join areas a on a.user_id = s.user_id and a.area_code = t.area_code
            and lower(a.area_name) = lower(t.area_name) and a.deleted_at is null
where s.deleted_at is null
  and not exists (select 1 from shop_areas x where x.shop_id = s.id and x.deleted_at is null);

commit;

-- shops linked / not linked (run verify.sql for the details)
select count(*) filter (where exists (select 1 from shop_areas x where x.shop_id = s.id and x.deleted_at is null)) as linked,
       count(*) filter (where not exists (select 1 from shop_areas x where x.shop_id = s.id and x.deleted_at is null)) as not_linked
from shops s where s.deleted_at is null;
`)

  writeFileSync(join(out, 'verify.sql'), `-- Checks after the seeds. One result table; read it top to bottom.
-- Generated by script/areas/areas.mjs from ${from}
--   1  areas expected / in the database
--   2  shops linked / not linked
--   3  MISSING: an area of rules/areas.csv that is not in the database        (expect none)
--   4  NAME DIFFERS: same code, different name (renamed in the app, or a clash) (expect none)
--   5  NOT LINKED: shops without an area, with what was typed                  (expect only the ones you skipped)

with v(area_code, area_name) as (values
${areaValues}
),
live as (select * from areas where deleted_at is null),
shop_link as (
  select s.name, s.area,
         exists (select 1 from shop_areas x where x.shop_id = s.id and x.deleted_at is null) as linked
  from shops s where s.deleted_at is null
)
select 1 as n, 'areas expected / in database' as check_name,
       (select count(*) from v) || ' / ' || (select count(*) from live) as result
union all
select 2, 'shops linked / not linked',
       (select count(*) from shop_link where linked) || ' / ' || (select count(*) from shop_link where not linked)
union all
select 3, 'MISSING ' || v.area_code, v.area_name
from v where not exists (select 1 from live a where a.area_code = v.area_code)
union all
select 4, 'NAME DIFFERS ' || v.area_code, 'rules: ' || v.area_name || '  |  database: ' || a.area_name
from v join live a on a.area_code = v.area_code where lower(a.area_name) <> lower(v.area_name)
union all
select 5, 'NOT LINKED', s.name || '   (typed area: ' || coalesce(nullif(s.area, ''), '—') || ')'
from shop_link s where not s.linked
order by 1, 2, 3;
`)

  const linked = groups.filter((g) => rules.resolve(g.raw) !== SKIP).reduce((t, g) => t + g.shops.length, 0)
  const skipped = groups.filter((g) => rules.resolve(g.raw) === SKIP).reduce((t, g) => t + g.shops.length, 0)
  const lines = [
    `AREA SEEDS  ${dhakaNow()}`,
    `Dump: ${basename(dump)}`,
    '',
    `Master areas .................... ${rules.areas.length} (${first}-${last})`,
    `Typed spellings that link ....... ${typedRows.length}`,
    `Shops in the dump ............... ${shops.length}`,
    `  will get an area .............. ${linked}`,
    `  stay without (skip / no area) . ${skipped}`,
    '',
    'Run in the Supabase SQL editor, TEST first, then PROD:',
    '  1. supabase/09_sync_support.sql      only if that database does not have it yet',
    '  2. supabase/10_areas.sql             once',
    '  3. supabase/11_shop_areas.sql        once',
    '  4. area-seed.sql',
    '  5. shop-area-seed.sql',
    '  6. verify.sql                        rows 3 and 4 should be empty',
    '  7. supabase/12_sale_shop_area.sql    once, after the links',
  ]
  writeFileSync(join(out, 'build-summary.txt'), lines.join('\n') + '\n')
  console.log(lines.join('\n'))
  console.log(`\nWrote ${out}/`)
}

// ---------- main ----------
const [cmd, arg, ...flags] = process.argv.slice(2)
try {
  if (cmd === 'init') init()
  else if (cmd === 'review') review(arg, flags.includes('--force'))
  else if (cmd === 'apply') apply(arg)
  else if (cmd === 'build') build(arg)
  else {
    console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(0, 9).join('\n').replace(/^\/\/ ?/gm, ''))
    process.exit(cmd ? 1 : 0)
  }
} catch (e) {
  fail(e.message)
}
