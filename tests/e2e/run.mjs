// End-to-end: the built app in real Chrome, against an in-memory fake Supabase.
//   node tests/e2e/run.mjs
// Checks: first sync, working offline, surviving a reload offline, syncing on reconnect,
// and a second phone getting the same data.
import { chromium } from 'playwright-core'
import { spawn, execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { createFakeServer, FAKE_URL, FAKE_USER } from './fake-supabase.js'

const root = path.resolve(import.meta.dirname, '../..')
const dist = process.env.E2E_DIST || path.join(os.tmpdir(), 'dealer-e2e-dist')
const port = 4179

// build with the fake URL (shell env beats .env, so the real keys are never used)
execFileSync(path.join(root, 'node_modules/.bin/vite'), ['build', '--outDir', dist, '--emptyOutDir'], {
  cwd: root, stdio: 'ignore',
  env: { ...process.env, VITE_SUPABASE_URL: FAKE_URL, VITE_SUPABASE_ANON_KEY: 'fake-anon-key' },
})
const preview = spawn(path.join(root, 'node_modules/.bin/vite'), ['preview', '--outDir', dist, '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' })
await new Promise((r) => setTimeout(r, 2500))

const server = createFakeServer()
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] })
const pageErrors = []

async function newPhone() {
  const context = await browser.newContext({ viewport: { width: 420, height: 900 }, hasTouch: true, isMobile: true })
  await context.route(`${FAKE_URL}/**`, (route) => server.handle(route))
  // record every phone vibration the app asks for (in a browser the app uses navigator.vibrate)
  await context.addInitScript(() => {
    window.__buzz = []
    navigator.vibrate = (p) => { window.__buzz.push(JSON.stringify(p)); return true }
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => pageErrors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) pageErrors.push(m.text()) })
  return { context, page }
}
// Home, Day, Sale, Dues and More are in the bottom bar; everything else is a tile on the More page
const BAR = ['Home', 'Day', 'Sale', 'Dues', 'More']
// every save now asks "are you sure?": press its Yes button
const confirmYes = async (page) => {
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByRole('button', { name: /^Yes/ }).click()
  await dialog.waitFor({ state: 'detached' })
}

const tab = async (page, name) => {
  if (BAR.includes(name)) return page.locator('nav button', { hasText: new RegExp(`^${name}$`) }).click()
  await page.locator('nav button', { hasText: /^More$/ }).click()
  await page.getByRole('button', { name: new RegExp(`^${name}`) }).click()
}
const syncText = (page) => page.locator('div.mb-4.rounded-lg').first().innerText()
const waitSync = (page, re) => page.waitForFunction((src) =>
  new RegExp(src).test(document.querySelector('div.mb-4.rounded-lg')?.innerText || ''), re.source, { timeout: 15000 })
let step = 0
const ok = (msg) => console.log(`✔ ${++step}. ${msg}`)

try {
  // ---------- phone A: sign in, first sync ----------
  const A = await newPhone()
  const a = A.page
  await a.goto(`http://localhost:${port}/`)
  await a.getByPlaceholder('Email').fill('a@b.c')
  await a.getByPlaceholder('Password').fill('pw')
  await a.getByRole('button', { name: 'Sign in' }).click()
  await waitSync(a, /All synced/)
  ok('sign in and first sync (no data yet) -> "All synced"')

  // ---------- add data online ----------
  await tab(a, 'Products')
  for (const [name, per, buy, mrp] of [['cola', '24', '18', '25'], ['malai fun', '48', '7.5416', '10']]) {
    await a.getByPlaceholder('Product name').fill(name)
    await a.getByPlaceholder('Pieces per carton').fill(per)
    await a.getByPlaceholder('Buy price (1 piece)').fill(buy)
    await a.getByPlaceholder('MRP (optional)').fill(mrp)
    await a.getByRole('button', { name: 'Save product' }).click()
    await confirmYes(a)
    await a.getByText('Product added').waitFor()
  }
  await tab(a, 'Shops')
  // area first: not in the master list yet, so add it (A001), then the shop
  await a.getByPlaceholder('Search area').click()
  await a.getByPlaceholder('Search area').fill('nobigonj')
  await a.getByText('+ Add new area “nobigonj”').click()
  await confirmYes(a)
  await a.getByPlaceholder('Shop name').fill('Alauddin')
  await a.getByRole('button', { name: 'Save shop' }).click()
  await confirmYes(a)
  await a.getByText('Shop added').waitFor()
  await waitSync(a, /All synced/)
  assert.equal(server.tables.products.size, 2)
  assert.equal(server.tables.shops.size, 1)
  assert.deepEqual([...server.tables.areas.values()].map((x) => [x.area_code, x.area_name]), [['A001', 'nobigonj']])
  {
    const [link] = [...server.tables.shop_areas.values()]
    const [shop] = [...server.tables.shops.values()]
    assert.equal(link.shop_id, shop.id)
    assert.equal(shop.area, 'nobigonj') // old area text filled with the area name
  }
  const malai = [...server.tables.products.values()].find((p) => p.name === 'malai fun')
  assert.equal(malai.unit_buy_price, '7.5416')
  assert.equal(malai.user_id, FAKE_USER)
  ok('products and shop saved on the phone and reached the server (buy price kept at 4 decimals)')

  // ---------- go offline, record a sale ----------
  server.state.offline = true
  await tab(a, 'Sale')
  await a.evaluate(() => { window.__buzz = [] })
  await a.getByPlaceholder('1. Search area').click()
  await a.locator('li', { hasText: 'nobigonj' }).first().click()
  await a.locator('input[placeholder^="2. Search shop"]').click()
  await a.locator('li', { hasText: 'Alauddin' }).first().click()
  await a.getByPlaceholder('Search product').click()
  await a.locator('li', { hasText: 'cola' }).first().click()
  await a.getByPlaceholder('Cartons').fill('1')
  await a.locator('input[inputmode="decimal"]').nth(1).fill('600') // bill amount
  await a.locator('input[inputmode="decimal"]').nth(2).fill('400') // money collected
  // a real finger tap (touch, not mouse) on Save sale must buzz too
  await a.evaluate(() => { window.__tapBuzz = window.__buzz.length })
  await a.getByRole('button', { name: 'Save sale' }).tap()
  await a.getByRole('dialog').waitFor()
  const afterTap = await a.evaluate(() => window.__buzz.slice(window.__tapBuzz))
  console.log('   finger tap on Save sale ->', afterTap)
  assert.ok(afterTap.includes('35'), `finger tap on Save sale did not buzz: ${afterTap}`)
  await confirmYes(a)
  await a.getByText('Saved. Due: 200.00').waitFor()
  {
    const buzz = await a.evaluate(() => window.__buzz)
    const has = (pattern, what) => assert.ok(buzz.includes(pattern), `no ${what} vibration on the Sale screen: ${buzz}`)
    has('35', 'tap (dropdown pick / buttons)')
    has('20', 'typing')
    has('[40,60,40]', '"are you sure?" popup')
    has('[30,50,30]', 'saved')
    assert.ok(buzz.indexOf('[40,60,40]') < buzz.lastIndexOf('[30,50,30]'), 'popup buzz comes before the saved buzz')
  }
  {
    // finger tap on the big round Sale button in the bottom bar
    await a.evaluate(() => { window.__buzz = [] })
    await a.locator('nav button', { hasText: /^Sale$/ }).tap()
    const barBuzz = await a.evaluate(() => window.__buzz)
    console.log('   finger tap on bottom-bar Sale ->', barBuzz)
    assert.ok(barBuzz.includes('35'), `finger tap on bottom-bar Sale did not buzz: ${barBuzz}`)
  }
  await waitSync(a, /Offline · 1 waiting/)
  ok('offline: sale saved on the phone, bar says "Offline · 1 waiting to sync"')

  // ---------- reload while still offline ----------
  await a.reload()
  await a.getByRole('button', { name: 'Sale', exact: true }).waitFor({ timeout: 15000 })
  await waitSync(a, /Offline · 1 waiting/)
  await tab(a, 'Day')
  await a.getByRole('button', { name: /Alauddin/ }).waitFor()
  assert.match(await a.locator('body').innerText(), /Still unpaid\s*›?\s*200\.00/)
  // tap "Still unpaid": only this day's dues, then straight to collecting from that shop
  await a.getByRole('button', { name: /Still unpaid/ }).click()
  await a.getByRole('heading', { name: 'Dues from this day' }).waitFor()
  const dd = await a.locator('main').innerText()
  assert.match(dd, /Due from 1 sale this day\s*200\.00/)
  assert.match(dd, /Alauddin[\s\S]*Unpaid[\s\S]*cola 1 ctn/)
  assert.match(dd, /Bill\s*600\.00\s*Collected at the sale\s*400\.00\s*Due from this sale\s*200\.00\s*Paid later\s*0\.00\s*Still due\s*200\.00/)
  assert.match(dd, /No payment received from this shop since/)
  await a.getByRole('button', { name: 'Collect from Alauddin' }).click()
  await a.getByPlaceholder('Amount received').waitFor()                 // Dues opens with Alauddin's form open
  await a.getByRole('button', { name: 'Back' }).click()
  await a.getByRole('button', { name: 'Back' }).click()
  await a.getByRole('button', { name: /Still unpaid/ }).waitFor()      // back on the Day screen
  ok('offline reload: app opens with no internet and the sale is still there')

  await tab(a, 'Dues')
  await a.getByText('Alauddin').first().waitFor()
  assert.match(await a.locator('body').innerText(), /Total to collect\s*200\.00/)
  assert.match(await a.locator('body').innerText(), /Due since \d+ \w+ \d{4} · today/)
  await a.getByRole('button', { name: 'Collect' }).click()
  assert.match(await a.locator('body').innerText(), /Unpaid sales, oldest first[\s\S]*today\s*200\.00/)
  await a.getByRole('button', { name: 'Close' }).click()
  // search: by area finds the shop, nonsense finds nothing, × clears it
  await a.getByLabel('Search shops').fill('NOBI')
  await a.getByText('1 of 1 shops').waitFor()
  await a.getByLabel('Search shops').fill('zzz')
  await a.getByText('No shop with dues matches “zzz”').waitFor()
  await a.getByRole('button', { name: 'Clear search' }).click()
  await a.getByRole('button', { name: 'Collect' }).waitFor()
  // shop history: the sale, what is still due, what the shop owes now
  if (process.env.E2E_SHOTS) await a.screenshot({ path: `${process.env.E2E_SHOTS}/dues.png`, fullPage: true })
  await a.getByRole('button', { name: 'Collect' }).click()
  await a.getByRole('button', { name: /^Full due/ }).click()
  if (process.env.E2E_SHOTS) await a.screenshot({ path: `${process.env.E2E_SHOTS}/dues-collect.png`, fullPage: true })
  await a.getByRole('button', { name: 'Close' }).click()
  await a.getByRole('button', { name: 'History of Alauddin' }).click()
  await a.getByRole('heading', { name: 'Shop history' }).waitFor()
  const hist = await a.locator('main').innerText()
  assert.match(hist, /Owes you now\s*200\.00/)
  assert.match(hist, /SALE\s*Bill 600\.00/)
  assert.match(hist, /Unpaid 200\.00/)
  await a.getByText('Bill 600.00').click() // open the sale card
  assert.match(await a.locator('main').innerText(), /Collected at the sale\s*400\.00[\s\S]*Left as due\s*200\.00/)
  await a.getByRole('button', { name: 'Back' }).click()
  await a.getByRole('button', { name: 'Collect' }).waitFor()
  ok('offline: Dues shows Alauddin owing 200.00; shop search filters the list; shop history opens')

  // ---------- reconnect ----------
  server.state.offline = false
  await a.evaluate(() => window.dispatchEvent(new Event('online')))
  await waitSync(a, /All synced/)
  assert.equal(server.tables.sales.size, 1)
  assert.equal(server.tables.sale_items.size, 1)
  const sale = [...server.tables.sales.values()][0]
  assert.equal(sale.bill_amount, '600')
  assert.equal(sale.paid_amount, '400')
  assert.equal(sale.shop_area_id, [...server.tables.shop_areas.values()][0].id) // the sale remembers its area
  assert.equal([...server.tables.sale_items.values()][0].unit_buy_price, '18')
  ok('reconnect: the sale synced by itself (bill 600, paid 400, buy price copied)')

  // the requests really are shaped the way PostgREST needs
  const posts = server.log.filter((l) => l.method === 'POST')
  assert.ok(posts.every((p) => p.url.includes('on_conflict=id') && /resolution=merge-duplicates/.test(p.prefer || '')))
  const pulls = server.log.filter((l) => l.method === 'GET' && decodeURIComponent(l.url).includes('updated_at.gt.'))
  assert.ok(pulls.length > 0, 'later pulls use the keyset cursor')
  ok('requests use upsert (on_conflict=id, merge-duplicates) and cursor pulls')

  // ---------- collect the due ----------
  await tab(a, 'Dues')
  await a.getByRole('button', { name: 'Collect' }).click()
  await a.getByPlaceholder('Amount received').fill('200')
  await a.getByRole('button', { name: 'Save payment' }).click()
  await confirmYes(a)
  await a.getByText('No shop owes you anything').waitFor()
  await waitSync(a, /All synced/)
  assert.equal(server.tables.payments.size, 1)
  // history now shows the collection paying off that sale
  await tab(a, 'Shops')
  await a.getByRole('button', { name: /Alauddin/ }).click()
  const hist2 = await a.locator('main').innerText()
  assert.match(hist2, /COLLECTED\s*200\.00/)
  assert.match(hist2, /Paid off: .* sale 200\.00/)
  assert.match(hist2, /Paid later ✓/)
  assert.match(hist2, /Owes now\s*Nothing ✓/)
  ok('collected the due; shop disappears from Dues; payment synced; history shows it cleared the sale')

  // ---------- receive stock, check stock numbers ----------
  await tab(a, 'Receive goods')
  await a.getByPlaceholder('Search product').click()
  await a.locator('li', { hasText: 'cola' }).first().click()
  await a.getByPlaceholder('Cartons').first().fill('10')
  await a.getByPlaceholder('Cartons').nth(1).fill('9') // one carton short
  await a.getByRole('button', { name: 'Save delivery' }).click()
  await confirmYes(a)
  await a.getByText('Delivery saved, stock updated').waitFor()
  await tab(a, 'In stock')
  assert.match(await a.locator('li', { hasText: 'cola' }).first().innerText(), /8 ctn/) // 9 cartons - 1 sold carton
  await waitSync(a, /All synced/)
  assert.equal(server.tables.receipt_items.size, 1)
  ok('delivery with a missing carton: stock = 9 received - 1 sold = 8 ctn')

  // ---------- phone B: brand new, same account ----------
  const B = await newPhone()
  const b = B.page
  await b.goto(`http://localhost:${port}/`)
  await b.getByPlaceholder('Email').fill('a@b.c')
  await b.getByPlaceholder('Password').fill('pw')
  await b.getByRole('button', { name: 'Sign in' }).click()
  await waitSync(b, /All synced/)
  await tab(b, 'In stock')
  assert.match(await b.locator('li', { hasText: 'cola' }).first().innerText(), /8 ctn/)
  await tab(b, 'Day')
  await b.locator('input[type="date"]').fill(sale.sale_date)
  await b.getByRole('button', { name: /Alauddin/ }).waitFor()
  ok('second phone: signs in, downloads everything, same sale and same stock')

  const card = b.locator('li', { hasText: 'Alauddin' })
  assert.match(await card.innerText(), /cola 1 ctn/)       // items preview on the closed card
  await b.getByRole('button', { name: /Alauddin/ }).click()
  await card.getByText('Due from this sale').waitFor() // the details slide open
  const details = await card.innerText()
  assert.match(details, /cola\s+24 pcs\/ctn · buy 18\/pc\s+1 ctn\s+432\.00/)     // 24 pcs x 18
  assert.match(details, /Bill\s*600\.00/)
  // the 200 due was collected later on phone A (Dues > Collect), so this old sale shows it as paid
  assert.match(details, /Paid later ✓/)
  assert.match(details, /Due from this sale\s*200\.00/)
  assert.match(details, /Paid later\s*200\.00/)
  assert.match(details, /Still due\s*0\.00/)
  assert.match(await b.locator('body').innerText(), /Still unpaid\s*›?\s*0\.00/)
  await b.getByRole('tab', { name: /Products/ }).click()
  assert.match(await b.locator('table').innerText(), /cola\s+24 pcs\/ctn · 18\/pc\s+1 shop\s+1 ctn\s+432\.00/)
  ok('Day screen: items (cola · 1 ctn, cost 432.00); a due collected later shows as paid, not still due')

  // ---------- expired login, no internet: the app still opens ----------
  server.state.offline = true
  await a.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.includes('auth-token'))
    const s = JSON.parse(localStorage.getItem(k))
    s.expires_at = Math.floor(Date.now() / 1000) - 600
    localStorage.setItem(k, JSON.stringify(s))
  })
  await a.reload()
  await a.getByRole('button', { name: 'Sale', exact: true }).waitFor({ timeout: 15000 })
  await tab(a, 'Day')
  await a.getByRole('button', { name: /Alauddin/ }).waitFor()
  ok('login expired + no internet: the app still opens and shows your data')
  server.state.offline = false

  // ---------- a phone whose very first download fails, then works ----------
  const C = await newPhone()
  const c = C.page
  server.state.restDown = true
  await c.goto(`http://localhost:${port}/`)
  await c.getByPlaceholder('Email').fill('a@b.c')
  await c.getByPlaceholder('Password').fill('pw')
  await c.getByRole('button', { name: 'Sign in' }).click()
  await c.getByText(/needs internet to load your data/).waitFor({ timeout: 15000 })
  server.state.restDown = false
  await c.getByRole('button', { name: 'Try again' }).click()
  await waitSync(c, /All synced/)
  await tab(c, 'Products')
  await c.getByText('malai fun').waitFor()
  ok('first download fails -> clear message; "Try again" works once internet is back')

  // ---------- add a shop straight from the Sale screen's search ----------
  await tab(a, 'Sale')
  // pick (add) the area first, then add the shop from the shop search
  await a.getByPlaceholder('1. Search area').click()
  await a.getByPlaceholder('1. Search area').fill('Bandar')
  await a.getByText('+ Add new area “Bandar”').click()
  await confirmYes(a)
  const shopSearch = a.locator('input[placeholder^="2. Search shop"]')
  await shopSearch.click()
  await shopSearch.fill('Karim Store')
  await a.getByText('+ Add new shop “Karim Store”').click()
  assert.equal(await a.getByLabel('Shop name').inputValue(), 'Karim Store') // name pre-filled
  await a.getByRole('button', { name: 'Save shop' }).click()
  await confirmYes(a)
  await a.waitForFunction(() => // saving is async: wait until the new shop is selected for this sale
    document.querySelector('input[placeholder^="2. Search shop"]').value === 'Karim Store')
  await waitSync(a, /All synced/)
  {
    const karim = [...server.tables.shops.values()].find((sh) => sh.name === 'Karim Store')
    assert.equal(karim.area, 'Bandar')
    const bandar = [...server.tables.areas.values()].find((x) => x.area_name === 'Bandar')
    assert.equal(bandar.area_code, 'A002')
    assert.ok([...server.tables.shop_areas.values()].some((l) => l.shop_id === karim.id && l.area_id === bandar.id))
  }
  // the shop list only offers this area's shops; an exact existing name offers no "add"
  await shopSearch.click()
  await shopSearch.fill('alauddin')
  assert.equal(await a.locator('li', { hasText: /^Alauddin/ }).count(), 0) // Alauddin is in another area
  await shopSearch.fill('Karim Store')
  assert.equal(await a.getByText(/\+ Add new shop/).count(), 0)
  // typing the name again in the new-shop form shows it is already in this area and refuses it
  await shopSearch.fill('karim')
  await a.getByText(/\+ Add new shop/).click()
  await a.getByLabel('Shop name').fill('karim store')
  await a.getByText('Karim Store · already added').waitFor()
  await a.getByRole('button', { name: 'Save shop' }).click()
  await a.getByText('This shop is already in this area').waitFor()
  await a.getByRole('button', { name: 'Cancel' }).click()
  ok('Sale screen: area first, then only that area\'s shops; add area + shop from there; duplicates refused')

  // ---------- edit a sale, then delete it, with NO internet ----------
  server.state.offline = true
  await tab(a, 'Day')
  await a.locator('input[type="date"]').fill(sale.sale_date)
  await a.getByRole('button', { name: /Alauddin/ }).click()
  await a.getByRole('button', { name: 'Edit sale' }).click()
  await a.getByRole('heading', { name: 'Edit sale' }).waitFor()
  assert.equal(await a.locator('#bill').inputValue(), '600')
  assert.equal(await a.locator('#paid').inputValue(), '400')
  await a.locator('#bill').fill('650')
  await a.getByRole('button', { name: 'Save changes' }).click()
  await confirmYes(a)
  await a.getByRole('button', { name: /Alauddin/ }).waitFor() // back on the Day screen
  assert.match(await a.locator('li', { hasText: 'Alauddin' }).innerText(), /650\.00/)
  await waitSync(a, /Offline · 1 waiting/)
  assert.equal([...server.tables.sales.values()][0].bill_amount, '600') // server not told yet
  ok('offline edit: opens filled in, saves on the phone (bill 600 -> 650), waits to sync')

  await a.getByRole('button', { name: /Alauddin/ }).click()
  await a.getByRole('button', { name: 'Delete sale' }).click()
  const askText = await a.getByRole('dialog', { name: 'Delete this sale?' }).innerText()
  assert.match(askText, /already paid 200\.00/)
  assert.match(askText, /200\.00 credit/)
  await confirmYes(a)
  await a.getByText('No sales on this day').waitFor()
  await waitSync(a, /Offline · 1 waiting/)
  assert.ok(![...server.tables.sales.values()][0].deleted_at) // server not told yet

  // back online: both changes go out
  server.state.offline = false
  await a.evaluate(() => window.dispatchEvent(new Event('online')))
  await waitSync(a, /All synced/)
  assert.equal(server.tables.sales.size, 1) // edited and deleted in place, never duplicated
  assert.equal([...server.tables.sales.values()][0].bill_amount, '650')
  const deleted = [...server.tables.sales.values()][0]
  assert.ok(deleted.deleted_at, 'sale is marked deleted on the server, not removed')
  assert.ok([...server.tables.sale_items.values()].every((i) => i.deleted_at))
  await tab(a, 'Dues')
  await a.getByText('Shops with credit').waitFor()
  assert.match(await a.locator('body').innerText(), /Credit 200\.00/)
  ok('offline delete: warns about the 200 paid later; on reconnect the edit + delete sync; shop shows 200 credit')

  // ---------- the DevTools helpers for looking inside the phone's database ----------
  const insp = await c.evaluate(() => {
    const names = window.dealerDb.tables().map((t) => t.name)
    const products = window.dealerDb.query('select name, unit_buy_price from products order by name')
    let refused = false
    try { window.dealerDb.query('delete from products') } catch { refused = true }
    return { names, products, refused, count: window.dealerDb.query('select count(*) n from products')[0].n }
  })
  assert.ok(['sales', 'sale_items', 'products', 'sales_summary', 'product_stock'].every((t) => insp.names.includes(t)))
  assert.deepEqual(insp.products, [{ name: 'cola', unit_buy_price: 180000 }, { name: 'malai fun', unit_buy_price: 75416 }])
  assert.equal(insp.refused, true)
  assert.equal(insp.count, 2)
  ok('dealerDb.tables() / dealerDb.query() work in the browser; writes through it are refused')

  // ---------- the new frame: Home, More, back, monthly report, Settings ----------
  await tab(c, 'Home')
  const home = await c.locator('main').innerText()
  assert.match(home, /Cash in hand today/)
  assert.match(home, /Shops owe you/)
  await c.getByRole('button', { name: /Receive goods/ }).click()           // a Home shortcut opens a page...
  await c.getByRole('heading', { name: 'Receive goods' }).waitFor()        // ...with its title in the header
  await c.getByRole('button', { name: 'Back' }).click()                    // and the back arrow returns
  await c.getByRole('heading', { name: 'Today' }).waitFor()
  ok('Home: cash today, dues, shortcuts open pages with a header and a working back arrow')

  // ---------- areas: master list, shop list by area, move a shop ----------
  // set E2E_SHOTS=<folder> to save screenshots of these screens
  const shot = async (page, name) => process.env.E2E_SHOTS &&
    page.screenshot({ path: path.join(process.env.E2E_SHOTS, `${name}.png`), fullPage: true })
  await tab(a, 'Areas')
  await a.getByText('2 areas · 2 shops').waitFor()
  await a.locator('li', { hasText: 'nobigonj' }).getByRole('button').first().click() // open: its shops + actions
  await a.getByRole('button', { name: 'Rename' }).waitFor()
  assert.equal(await a.getByRole('button', { name: 'Delete' }).isDisabled(), true) // has a shop: can't delete
  await shot(a, 'areas')
  await tab(a, 'Shops')
  await a.getByRole('heading', { name: /nobigonj/ }).waitFor()
  await a.getByRole('heading', { name: /Bandar/ }).waitFor()
  assert.doesNotMatch(await a.locator('main').innerText(), /A00\d/) // area codes are never shown
  await shot(a, 'shops')
  await a.locator('li', { hasText: 'Karim Store' }).getByRole('button').click()
  assert.match(await a.locator('main').innerText(), /Area: Bandar\b/)
  await a.getByRole('button', { name: 'Change' }).click()
  await a.getByPlaceholder('Search the new area').click()
  await a.locator('li', { hasText: 'nobigonj' }).first().click()
  await shot(a, 'shop-change-area')
  await a.getByRole('button', { name: 'Move shop' }).click()
  await confirmYes(a)
  await a.getByText(/Area: nobigonj/).waitFor()
  await waitSync(a, /All synced/)
  {
    const karim = [...server.tables.shops.values()].find((sh) => sh.name === 'Karim Store')
    const links = [...server.tables.shop_areas.values()].filter((l) => l.shop_id === karim.id)
    assert.equal(links.length, 2)                              // old link kept as history ...
    assert.equal(links.filter((l) => !l.deleted_at).length, 1) // ... only one active
  }
  await tab(a, 'Areas')
  await a.locator('li', { hasText: 'nobigonj' }).getByText('2 shops').waitFor()
  await a.locator('li', { hasText: 'Bandar' }).getByText('0 shops').waitFor()
  await tab(a, 'Sale')
  await a.getByPlaceholder('1. Search area').click()
  await a.locator('li', { hasText: 'nobigonj' }).first().click()
  await a.locator('input[placeholder^="2. Search shop"]').click()
  await shot(a, 'sale-area-first')
  ok('Areas: list with shop counts (no codes shown); Shops grouped by area; a shop moves area (old link kept)')

  await tab(c, 'Monthly report')
  const month = sale.sale_date.slice(0, 7)
  const report = await c.locator('main').innerText()
  assert.match(report, /Cash in this month/)
  assert.match(report, /Sold \(bills\)/)
  await c.locator('tbody tr').first().click()                              // tap a day -> that day opens
  await c.getByRole('heading', { name: 'Day' }).waitFor()
  assert.equal(await c.locator('input[type="date"]').inputValue(), `${month}-${sale.sale_date.slice(8)}`)
  await c.getByRole('button', { name: 'Back' }).click()
  await c.getByText('Cash in this month').waitFor()
  ok('Monthly report opens; tapping a day opens that day; back returns to the report')

  await tab(c, 'Settings')
  await c.getByRole('button', { name: 'Sign out' }).click()
  const dialog = c.getByRole('dialog', { name: 'Sign out?' })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'No, stay' }).click()
  assert.equal(await c.getByRole('dialog').count(), 0)
  await c.getByRole('heading', { name: 'Settings' }).waitFor()            // still signed in
  server.state.offline = true                                             // signing out with no internet: warned, still works
  await c.locator('section', { hasText: 'Waiting to sync' }).getByRole('button', { name: /Sync now/ }).click()
  await c.locator('section', { hasText: 'Waiting to sync' }).getByText('Offline', { exact: true }).waitFor()
  await c.getByRole('button', { name: 'Sign out' }).click()
  assert.match(await c.getByRole('dialog').innerText(), /You are offline/)
  await c.getByRole('button', { name: 'Yes, sign out' }).click()
  await c.getByPlaceholder('Email').waitFor()
  server.state.offline = false
  ok('Sign out asks Yes/No; "No" keeps you in; offline it warns, and "Yes" signs out even with no internet')

  assert.deepEqual(pageErrors, [], `browser errors: ${pageErrors.join(' | ')}`)
  ok('no errors in the browser console')
  console.log('\nE2E PASSED')
} catch (e) {
  console.error('\nE2E FAILED:', e.message)
  console.error('browser errors:', pageErrors)
  process.exitCode = 1
} finally {
  await browser.close()
  preview.kill()
}
