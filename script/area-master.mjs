// Builds the area master list from a prod dump and writes ONE file:
//   script/output/area-master.txt
// It lists every master area (code A001...), the shops in it, and which typed
// areas are merged into it (with their shops).
//
// Usage: node script/area-master.mjs script/dumps/november30.dump
// Needs pg_restore.
//
// Merge rule: only the SAME place typed differently (spelling, spaces, word order)
// is merged. Any extra word (গলি, রোড, মোড়, আগে, পেছনে, ভেতর ...) is its own area.
// Edit MERGE below to change what is merged.

import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// typed area  =>  area name in the master list
const MERGE = [
  // ---- same place, different spelling / spaces / word order ----
  ['কবিলেরমোড়', 'কবিলের মোড়'],
  ['ঘাড়মোড়া', 'ঘারমোড়া'],
  ['সালেহ নগর', 'ছালেহ নগর'],
  ['চৌধুরী বাড়ি', 'চৌধুরীবাড়ি'],
  ['চৌধূরীবাড়ি', 'চৌধুরীবাড়ি'],
  ['হক সাহেবের গল্লি', 'হক সাহেবের গলি'],
  ['বারৈ পাড়া', 'বারৈপাড়া'],
  ['চুনাভুরা', 'চুনাভূরা'],
  ['চুনাভুরা কবরস্থান গলি', 'চুনাভূরা কবরস্থান গলি'],
  ['মাষ্টার গলি বন্দর', 'বন্দর মাস্টার গলি'],
  ['আলী নগর', 'আলীনগর'],
  ['আলী নগর গলির ভেতর', 'আলীনগর গলির ভেতর'],
  ['ঋষি পাড়া', 'ঋষিপাড়া'],
  ['কল্যান্দি নতুন রাস্তা', 'কল্যান্দী নতুন রাস্তা'],
  ['মাহমুদ নগর', 'মাহমুদনগর'],
  ['মাহমুদ নগর সিরাজুল সড়ক', 'মাহমুদনগর সিরাজুল সড়ক'],
  ['মাহামুদনগর সিরাজুল সড়ক', 'মাহমুদনগর সিরাজুল সড়ক'],
  ['সিরাজুল সড়ক মাহমুদনগর', 'মাহমুদনগর সিরাজুল সড়ক'],
  ['বেপাড়ি পাড়া', 'বেপারী পাড়া'],
  ['হাফিজিবাগ', 'হাফিজীবাগ'],
  ['হাফিজি বাগ', 'হাফিজীবাগ'],
  ['সোনখোলা', 'সোনাখোলা'],
  ['নাজিরা পট্টি', 'নাজিরাপট্টি'],
  ['রুপালী গেট', 'রূপালী গেট'],
  ['বন্দর কোটপাড়ার মোড়', 'বন্দর কোটপাড়া মোড়'],
  ['এসি আই ঘটের মোড়', 'এসি আই ঘাট মোড়'],
  ['আনন্দ নগর', 'আনন্দনগর'],
  ['শান্তি নগর', 'শান্তিনগর'],
  ['শিকারী গল্লী', 'শিকারী গলি'],
  ['রসুল বাগ গলি', 'রসুলবাগ গলি'],
  ['বি, এম, স্কুল ঘাট', 'বি এম স্কুল ঘাট'],
  ['লুহিয়ার পুল', 'লুইহারপুল'],
  ['ফেরাজ্জীকান্দা স্ট্যান্ড', 'ফেরাজীকান্দা স্ট্যান্ড'],
  ['ঝাউতলা বন্দর', 'বন্দর ঝাউতলা'],
  ['চৌধুরীবাড়ি বন্দর', 'চৌধুরীবাড়ি'],
  ['ইস্পাহানি ঘাট', 'ইস্পাহানী ঘাট'],
  ['ইস্পাহানি বাজার', 'ইস্পাহানী বাজার'],
  ['শুভকর্দী', 'শুভকর্দি'],
  ['লাঙ্গলবন্ধ বাজার', 'লাঙ্গলবন্দ বাজার'],
  ['ভেজেরগাও', 'ভেজেরগাঁও'],
  ['নার্সিং গেইট', 'নার্সিং গেট'],
  ['জামাই পাড়া বন্দর', 'বন্দর জামাই পাড়া'],
  ['মাদ্রাসা রোড বন্দর', 'বন্দর মাদ্রাসা রোড'],
  ['মাদ্রাসা গলি বন্দর', 'বন্দর মাদ্রাসা গলি'],

  // ---- batch 2 review (approved 2026-11-30) ----
  ['ঘাআমোড়া', 'ঘারমোড়া'],
  ['ঝাউতলা', 'বন্দর ঝাউতলা'],
  ['জামাই পাড়া', 'বন্দর জামাই পাড়া'],
  ['কোটপাড়া মোড়', 'বন্দর কোটপাড়া মোড়'],
  ['কাজীবাড়ি', 'বন্দর কাজীবাড়ি'],
  ['বন্দর সরকার বাড়ি', 'সরকার বাড়ি'],
  ['বন্দর চৌধুরীবাড়ি', 'চৌধুরীবাড়ি'],

  // ---- spelling fixes (nothing else to merge with) ----
  ['খোদাইবাড়ি মদজিদ', 'খোদাইবাড়ি মসজিদ'],
  ['ফেরাজীকান্দা ছোট মদজিদ', 'ফেরাজীকান্দা ছোট মসজিদ'],
  ['মহিলা কমিশকার গলি কুড়িপাড়া', 'মহিলা কমিশনার গলি কুড়িপাড়া'],
  ['এসি এই ঘাট', 'এসি আই ঘাট'],
  ['হ সাহেবের গলি স্ট্যান্ড', 'হক সাহেবের গলি স্ট্যান্ড'],
  ['ফেরাজিকান্দা উঃ পাড়া', 'ফেরাজীকান্দা উঃ পাড়া'],
  ['ইস্পাহানি বাজার রোড', 'ইস্পাহানী বাজার রোড'],
  ['এনায়েত নগর', 'এনায়েতনগর'],
  ['চৌধুবাড়ি বাজার', 'চৌধুরীবাড়ি বাজার'],
  ['হ্যালো লিংক রোড়', 'হ্যালো লিংক রোড'],
]

// Bangla letters like ড় / য় can be stored two ways; NFC makes both compare equal.
const nfc = (t) => t.normalize('NFC')
const cmp = (a, b) => a.localeCompare(b, 'bn')

// ---------- read active shops from the dump ----------
function readShops(dumpPath) {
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
    shops.push({ name: (f[at('name')] ?? '').trim(), area: nfc((f[at('area')] ?? '').trim() || '(no area)') })
  }
  return shops
}

// ---------- build ----------
const here = dirname(fileURLToPath(import.meta.url))
if (!process.argv[2]) {
  console.error('Usage: node script/area-master.mjs <path/to/dump>')
  process.exit(1)
}
const dumpPath = resolve(process.argv[2])
const shops = readShops(dumpPath)

const merge = new Map(MERGE.map(([from, to]) => [nfc(from), nfc(to)]))
const typed = new Set(shops.map((s) => s.area))
const unused = [...merge.keys()].filter((a) => !typed.has(a))

const master = new Map() // master name -> Map(typed area -> [shop names])
for (const s of shops) {
  const name = merge.get(s.area) ?? s.area
  if (!master.has(name)) master.set(name, new Map())
  const byTyped = master.get(name)
  if (!byTyped.has(s.area)) byTyped.set(s.area, [])
  byTyped.get(s.area).push(s.name)
}
const names = [...master.keys()].sort(cmp)
const isMerged = (n) => [...master.get(n).keys()].some((t) => t !== n)
const shopCount = (n) => [...master.get(n).values()].reduce((a, l) => a + l.length, 0)
const merged = names.filter(isMerged)
const changedShops = merged.reduce((a, n) =>
  a + [...master.get(n)].filter(([t]) => t !== n).reduce((b, [, l]) => b + l.length, 0), 0)

// ---------- write ----------
const out = []
out.push('AREA MASTER LIST')
out.push(`From: ${dumpPath}`)
out.push('')
out.push(`Shops ................................ ${shops.length}`)
out.push(`Areas as typed ....................... ${typed.size}`)
out.push(`Areas in the master list ............. ${names.length}`)
out.push(`Master areas made by merging ......... ${merged.length}`)
out.push(`Shops whose area name changes ........ ${changedShops}`)
out.push('No shop is deleted or merged. Only area names are unified.')
out.push('')
out.push('Each area: code, name, shop count. Shops are listed under it.')
out.push('"MERGED" areas show every typed name that becomes this one, with its shops.')
out.push('')
names.forEach((n, i) => {
  const code = 'A' + String(i + 1).padStart(3, '0')
  const byTyped = master.get(n)
  out.push('-'.repeat(60))
  out.push(`${code}  ${n}  (${shopCount(n)} shops)${isMerged(n) ? '  MERGED' : ''}`)
  const typedNames = [...byTyped.keys()].sort((a, b) => (a === n ? -1 : b === n ? 1 : cmp(a, b)))
  for (const t of typedNames) {
    if (isMerged(n)) out.push(`    ${t === n ? 'typed as' : 'merged  '} "${t}"  (${byTyped.get(t).length})`)
    for (const shop of byTyped.get(t).sort(cmp)) out.push(`${isMerged(n) ? '        ' : '    '}- ${shop}`)
  }
})
if (unused.length) {
  out.push('')
  out.push('Merge rules with no matching area in this dump (ignored):')
  for (const u of unused) out.push(`    ${u}`)
}

mkdirSync(join(here, 'output'), { recursive: true })
const file = join(here, 'output', 'area-master.txt')
writeFileSync(file, out.join('\n') + '\n')

// every area exactly as typed in the shops, with how many shops use it (no merging)
const rawCount = new Map()
for (const s of shops) rawCount.set(s.area, (rawCount.get(s.area) ?? 0) + 1)
const rawFile = join(here, 'output', 'area-raw.txt')
writeFileSync(rawFile, `All areas exactly as typed: ${rawCount.size} entries, ${shops.length} shops\n\n` +
  [...rawCount].sort(([a], [b]) => cmp(a, b)).map(([a, c], i) => `${String(i + 1).padStart(3)}. ${a}  (${c})`).join('\n') + '\n')

// only the areas that go into the areas table: code + name, nothing else
const listFile = join(here, 'output', 'area-list.txt')
writeFileSync(listFile, names.map((n, i) => `A${String(i + 1).padStart(3, '0')}  ${n}`).join('\n') + '\n')

// seed SQL for the areas table (supabase 10), same codes as area-list.txt.
// Re-running it is harmless: rows that already exist are skipped.
const q = (t) => `'${t.replace(/'/g, "''")}'`
const seedFile = join(here, 'output', 'area-seed.sql')
writeFileSync(seedFile, `-- Seed the areas table with the ${names.length} master areas (A001-A${String(names.length).padStart(3, '0')}).
-- Generated by script/area-master.mjs from ${dumpPath.split('/').pop()}
--
-- 1) Replace YOUR-USER-UID below with your login's User UID
--    (Dashboard -> Authentication -> Users -> copy "User UID"). Use the UID of the project you run this on.
-- 2) Run in the SQL Editor. It is one transaction: if anything fails, nothing is inserted.
-- Safe to run again: areas that already exist (same code or same name) are skipped.

begin;

insert into areas (user_id, area_code, area_name)
select 'YOUR-USER-UID'::uuid, v.area_code, v.area_name
from (values
${names.map((n, i) => `  (${q('A' + String(i + 1).padStart(3, '0'))}, ${q(n)})`).join(',\n')}
) as v(area_code, area_name)
on conflict do nothing;

commit;

-- check: should show ${names.length}
select count(*) as areas from areas where user_id = 'YOUR-USER-UID'::uuid and deleted_at is null;
`)

// seed SQL for shop_areas (supabase 11): every typed area -> its master area code.
// Matching happens inside the database on the shop's typed area, so it works on any
// database (test or prod) without needing the shop ids from this dump.
const typedToCode = names.flatMap((n, i) =>
  [...master.get(n).keys()].map((t) => [t, 'A' + String(i + 1).padStart(3, '0')]))
  .filter(([t]) => t !== '(no area)')
  .sort(([a], [b]) => cmp(a, b))
const mapSeedFile = join(here, 'output', 'area-map-seed.sql')
writeFileSync(mapSeedFile, `-- Link every shop to its master area (shop_areas, supabase 11).
-- Generated by script/area-master.mjs from ${dumpPath.split('/').pop()}
-- Run AFTER area-seed.sql. No editing needed: each link gets the shop's own user_id.
--
-- How it matches: the shop's typed area (shops.area) -> the list below -> area code -> areas row.
-- ${typedToCode.length} typed names -> ${names.length} areas. Shops that already have an area are skipped,
-- so it is safe to run again. The last query lists shops it could not match.

begin;

with typed_to_code(typed_area, area_code) as (values
${typedToCode.map(([t, c]) => `  (${q(t)}, ${q(c)})`).join(',\n')}
)
insert into shop_areas (user_id, shop_id, area_id)
select s.user_id, s.id, a.id
from shops s
join typed_to_code m on m.typed_area = normalize(btrim(s.area), NFC)
join areas a on a.area_code = m.area_code and a.user_id = s.user_id and a.deleted_at is null
where s.deleted_at is null
  and not exists (select 1 from shop_areas x where x.shop_id = s.id and x.deleted_at is null);

commit;

-- check 1: shops linked, and how many areas have shops
select count(*) as shops_linked, count(distinct area_id) as areas_used
from shop_areas where deleted_at is null;

-- check 2: shops NOT linked (new spelling, empty area, ...). Should be empty or very short.
select s.name, s.area
from shops s
where s.deleted_at is null
  and not exists (select 1 from shop_areas x where x.shop_id = s.id and x.deleted_at is null)
order by s.area, s.name;
`)

console.log(out.slice(3, 8).join('\n'))
if (unused.length) console.log(`(${unused.length} merge rules matched nothing; listed at the end of the file)`)
console.log(`\nWrote ${file}`)
console.log(`Wrote ${listFile}`)
console.log(`Wrote ${seedFile}`)
console.log(`Wrote ${mapSeedFile}`)
