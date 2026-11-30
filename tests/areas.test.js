import test from 'node:test'
import assert from 'node:assert/strict'
import initSqlJs from 'sql.js'
import { openTestDb, USER } from './helpers.js'
import { makeDriver, migrate } from '../src/local/driver.js'
import { createRepo } from '../src/local/repo.js'
import { MIGRATIONS, TABLES } from '../src/local/schema.js'
import { pendingCounts, toRemoteRow } from '../src/local/sync.js'

test('areas get codes A001, A002 ... in order', async () => {
  const { repo } = await openTestDb()
  const a = await repo.addArea({ areaName: 'বাগবাড়ি' })
  const b = await repo.addArea({ areaName: 'নবীগঞ্জ বাজার' })
  assert.equal(a.area_code, 'A001')
  assert.equal(b.area_code, 'A002')
  const byCode = repo.listAreas().sort((x, y) => x.area_code.localeCompare(y.area_code))
  assert.deepEqual(byCode.map((x) => [x.area_code, x.area_name, x.status]),
    [['A001', 'বাগবাড়ি', true], ['A002', 'নবীগঞ্জ বাজার', true]])
})

test('new areas are waiting to be sent, with every mandatory field filled', async () => {
  const { repo, driver } = await openTestDb()
  const { id } = await repo.addArea({ areaName: 'বাগবাড়ি' })
  assert.equal(pendingCounts(driver).pending, 1)
  const row = toRemoteRow('areas', driver.get('select * from areas where id = ?', [id]))
  assert.equal(row.id, id)
  assert.equal(row.user_id, USER)
  assert.equal(row.area_code, 'A001')
  assert.equal(row.status, true)
  assert.ok(row.created_at)
  assert.equal(row.deleted_at, null)
  assert.equal('updated_at' in row, false) // the server stamps it
})

test('names are cleaned: one Unicode form, single spaces', async () => {
  const { repo } = await openTestDb()
  // ড় typed as ড + dot (U+09A1 U+09BC) and extra spaces
  await repo.addArea({ areaName: '  কবিলের   মো\u09a1\u09bc  ' })
  const [a] = repo.listAreas()
  assert.equal(a.area_name, 'কবিলের মো\u09a1\u09bc'.normalize('NFC'))
  assert.equal(a.area_name, a.area_name.normalize('NFC'))
  assert.ok(!a.area_name.includes('  '))
})

test('the same name cannot be added twice, in either Unicode form', async () => {
  const { repo } = await openTestDb()
  await repo.addArea({ areaName: 'ঘারমো\u09dcা' }) // ড় as one letter (U+09DC)
  await assert.rejects(repo.addArea({ areaName: 'ঘারমো\u09a1\u09bcা' }), /already exists/) // ড + dot
  await assert.rejects(repo.addArea({ areaName: '   ' }), /Enter an area name/)
  assert.equal(repo.listAreas().length, 1)
})

test('rename and deactivate keep the code', async () => {
  const { repo } = await openTestDb()
  const { id } = await repo.addArea({ areaName: 'চৌধুরী বাড়ি' })
  const other = await repo.addArea({ areaName: 'বাগবাড়ি' })
  await repo.updateArea(id, { areaName: 'চৌধুরীবাড়ি' })
  await repo.updateArea(id, { status: false })
  await assert.rejects(repo.updateArea(other.id, { areaName: 'চৌধুরীবাড়ি' }), /already exists/)
  const a = repo.listAreas().find((x) => x.id === id)
  assert.deepEqual([a.area_code, a.area_name, a.status], ['A001', 'চৌধুরীবাড়ি', false])
  assert.deepEqual(repo.listAreas({ activeOnly: true }).map((x) => x.area_code), ['A002'])
})

test('delete is soft, the code is never reused, the name can be used again', async () => {
  const { repo, driver } = await openTestDb()
  const a = await repo.addArea({ areaName: 'বাগবাড়ি' })
  await repo.addArea({ areaName: 'দেউলী' })
  await repo.deleteArea(a.id)
  assert.deepEqual(repo.listAreas().map((x) => x.area_code), ['A002'])
  assert.ok(driver.get('select deleted_at from areas where id = ?', [a.id]).deleted_at) // row still there
  const again = await repo.addArea({ areaName: 'বাগবাড়ি' })
  assert.equal(again.area_code, 'A003')
  await assert.rejects(repo.deleteArea(a.id), /not found/)
  assert.equal(repo.listAreas({ includeDeleted: true }).length, 3)
})

test('a phone that already has data (schema V1) upgrades to V2 without losing anything', async () => {
  const SQL = await initSqlJs()
  const db = new SQL.Database()
  db.exec(MIGRATIONS[0])
  db.run('pragma user_version = 1')
  db.run(`insert into shops (id, user_id, name, area, status, created_at, updated_at, _dirty, _ver)
          values ('s1', ?, 'Bismillah', 'বন্দর', 1, '2026-11-01', '2026-11-01', 1, 1)`, [USER])

  migrate(db)
  assert.equal(db.exec('pragma user_version')[0].values[0][0], MIGRATIONS.length)
  const cols = db.exec('pragma table_info(areas)')[0].values.map((r) => r[1])
  assert.deepEqual(cols, [...TABLES.areas.map(([c]) => c), '_dirty', '_ver', '_error'])

  const driver = makeDriver(db)
  driver.setMeta('user_id', USER)
  const repo = createRepo(driver)
  assert.equal(driver.get("select area from shops where id = 's1'").area, 'বন্দর') // old data and old area text untouched
  assert.equal((await repo.addArea({ areaName: 'বন্দর' })).area_code, 'A001')
})

// ---------- shop <-> area map ----------
test('a shop is put in an area, moved, and the old link stays as history', async () => {
  const { repo, driver } = await openTestDb()
  const shop = await repo.addShop({ name: 'Bismillah', area: 'বন্দর' })
  const a = await repo.addArea({ areaName: 'বন্দর ঝাউতলা' })
  const b = await repo.addArea({ areaName: 'বাগবাড়ি' })

  assert.equal(repo.getShopArea(shop), null)
  await repo.setShopArea(shop, a.id)
  assert.equal(repo.getShopArea(shop).area_code, 'A001')
  assert.deepEqual(repo.listShopsByArea(a.id).map((s) => s.name), ['Bismillah'])

  await repo.setShopArea(shop, a.id) // same area again: nothing new
  assert.equal(driver.get('select count(*) c from shop_areas').c, 1)

  await repo.setShopArea(shop, b.id)
  assert.equal(repo.getShopArea(shop).area_code, 'A002')
  assert.deepEqual(repo.listShopsByArea(a.id), [])
  const links = driver.all('select area_id, deleted_at from shop_areas order by created_at, rowid')
  assert.equal(links.length, 2)
  assert.ok(links[0].deleted_at)          // old link soft-deleted
  assert.equal(links[1].deleted_at, null) // new link active

  await repo.setShopArea(shop, null) // take it out of any area
  assert.equal(repo.getShopArea(shop), null)
  assert.equal(driver.get('select area from shops where id = ?', [shop]).area, 'বন্দর') // old area text untouched (the app no longer reads it)
})

test('shop_areas rows wait to be sent, parents first', async () => {
  const { repo, driver } = await openTestDb()
  const shop = await repo.addShop({ name: 'Tista' })
  const a = await repo.addArea({ areaName: 'দেউলী' })
  await repo.setShopArea(shop, a.id)
  assert.equal(pendingCounts(driver).pending, 3) // area, shop, link
  const order = Object.keys(TABLES)
  assert.ok(order.indexOf('areas') < order.indexOf('shop_areas'))
  assert.ok(order.indexOf('shops') < order.indexOf('shop_areas'))
})

test('setShopArea refuses unknown or deleted shops and areas; an area with shops cannot be deleted', async () => {
  const { repo } = await openTestDb()
  const shop = await repo.addShop({ name: 'Tista' })
  const a = await repo.addArea({ areaName: 'দেউলী' })
  const gone = await repo.addArea({ areaName: 'মদনগঞ্জ' })
  await repo.deleteArea(gone.id)
  await assert.rejects(repo.setShopArea('nope', a.id), /Shop not found/)
  await assert.rejects(repo.setShopArea(shop, gone.id), /Area not found/)
  await repo.setShopArea(shop, a.id)
  await assert.rejects(repo.deleteArea(a.id), /Move this area's shops/)
  await repo.setShopArea(shop, null)
  await repo.deleteArea(a.id) // empty now: allowed
})

// ---------- shops made with an area, and sales that remember their area ----------
test('a shop added with an area is linked to it, and its area text is the area name', async () => {
  const { repo } = await openTestDb()
  const a = await repo.addArea({ areaName: 'হাফিজীবাগ' })
  const shop = await repo.addShop({ name: 'Anondo', areaId: a.id, phone: '017' })
  const s = repo.listShops().find((x) => x.id === shop)
  assert.deepEqual([s.area_id, s.area_name], [a.id, 'হাফিজীবাগ'])
  assert.equal('area' in s, false) // the old text is not read any more ...
  const { driver } = repo
  assert.equal(driver.get('select area from shops where id = ?', [shop]).area, 'হাফিজীবাগ') // ... but still written
  assert.deepEqual(repo.listShopsByArea(a.id).map((x) => x.name), ['Anondo'])
  await assert.rejects(repo.addShop({ name: 'Anondo', areaId: a.id }), /already exists/)
  await assert.rejects(repo.addShop({ name: 'X', areaId: 'nope' }), /Area not found/)
})

const sell = (repo, shopId, product, extra = {}) => repo.createSale({
  shopId, saleDate: '2026-12-01', billAmount: 100, paidAmount: 100,
  items: [{ productId: product, qtyPieces: 1, unitSellPrice: null }], ...extra })

test('a sale remembers the area link of its shop, and keeps it when the shop moves', async () => {
  const { repo, driver } = await openTestDb()
  const p = await repo.saveProduct({ name: 'cola', pieces_per_carton: 24, unit_buy_price: 18 })
  const a = await repo.addArea({ areaName: 'বাগবাড়ি' })
  const b = await repo.addArea({ areaName: 'দেউলী' })
  const shop = await repo.addShop({ name: 'Tista', areaId: a.id })
  const linkA = driver.get('select id from shop_areas where shop_id = ? and deleted_at is null', [shop]).id

  const s1 = await sell(repo, shop, p)
  assert.equal(driver.get('select shop_area_id from sales where id = ?', [s1]).shop_area_id, linkA)

  await repo.setShopArea(shop, b.id) // shop moves
  const linkB = driver.get('select id from shop_areas where shop_id = ? and deleted_at is null', [shop]).id
  const s2 = await sell(repo, shop, p)
  assert.equal(driver.get('select shop_area_id from sales where id = ?', [s2]).shop_area_id, linkB)
  assert.equal(driver.get('select shop_area_id from sales where id = ?', [s1]).shop_area_id, linkA) // old sale stays

  // editing the old sale (same shop) keeps its original area
  await repo.updateSale(s1, { shopId: shop, saleDate: '2026-12-01', billAmount: 120, paidAmount: 120,
    items: [{ productId: p, qtyPieces: 2, unitSellPrice: null }] })
  assert.equal(driver.get('select shop_area_id from sales where id = ?', [s1]).shop_area_id, linkA)
})

test('changing a sale to another shop takes that shop\'s area; a shop without an area gives none', async () => {
  const { repo, driver } = await openTestDb()
  const p = await repo.saveProduct({ name: 'cola', pieces_per_carton: 24, unit_buy_price: 18 })
  const a = await repo.addArea({ areaName: 'বাগবাড়ি' })
  const withArea = await repo.addShop({ name: 'Tista', areaId: a.id })
  const noArea = await repo.addShop({ name: 'Old shop', area: 'বন্দর' })
  const s = await sell(repo, noArea, p)
  assert.equal(driver.get('select shop_area_id from sales where id = ?', [s]).shop_area_id, null)
  await repo.updateSale(s, { shopId: withArea, saleDate: '2026-12-01', billAmount: 100, paidAmount: 100,
    items: [{ productId: p, qtyPieces: 1, unitSellPrice: null }] })
  const link = driver.get('select id from shop_areas where shop_id = ?', [withArea]).id
  assert.equal(driver.get('select shop_area_id from sales where id = ?', [s]).shop_area_id, link)
})
