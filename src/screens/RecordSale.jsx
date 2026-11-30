import { useEffect, useMemo, useState } from 'react'
import { repo } from '../local'
import SearchSelect from '../components/SearchSelect'
import NewShopForm, { areaOptions } from '../components/NewShopForm'
import { fmtQty } from '../lib/qty'
import { fmtDate } from '../lib/format'
import { ConfirmDialog, Summary } from '../components/ui'
import { haptic } from '../lib/haptics'

const todayDhaka = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' })
const toCents = (v) => Math.round((Number(v) || 0) * 100)
const fmt = (c) =>
  (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// the area-picker entry for shops that are not linked to any master area yet
const NO_AREA = '__none__'

let nextKey = 1
const newLine = () => ({ key: nextKey++, productId: '', cartons: '', pieces: '', price: '' })

// Lines that come from a saved sale (edit mode) also carry:
//   itemId: the saved line, origProductId: its product, buyPrice: the buy price it was sold at.
const lineFromItem = (it) => {
  const per = it.product.pieces_per_carton || 0
  return {
    key: nextKey++,
    productId: it.product_id,
    cartons: per ? String(Math.floor(it.qty_pieces / per) || '') : '',
    pieces: String((per ? it.qty_pieces % per : it.qty_pieces) || ''),
    price: it.unit_sell_price === null ? '' : String(it.unit_sell_price),
    itemId: it.id,
    origProductId: it.product_id,
    buyPrice: it.unit_buy_price,
  }
}
// a saved line keeps its id (and original buy price) only while its product is unchanged
const keepsSavedLine = (l) => Boolean(l.itemId) && l.productId === l.origProductId

// One numbered step of the form: 1 Shop & date, 2 Items, 3 Payment.
function Section({ n, title, aside, children }) {
  return (
    <section className="space-y-3 rounded-xl border bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-xs text-white">{n}</span>
          {title}
        </h2>
        {aside && <span className="text-sm text-gray-500">{aside}</span>}
      </div>
      {children}
    </section>
  )
}

export default function RecordSale({ editSaleId = null, onDoneEditing = () => {} }) {
  const [editing, setEditing] = useState(null) // the sale being edited, or null for a new sale
  const [shops, setShops] = useState([])
  const [products, setProducts] = useState([])
  const [areas, setAreas] = useState([])
  const [areaId, setAreaId] = useState('') // picked first; the shop list shows only this area's shops
  const [shopId, setShopId] = useState('')
  const [date, setDate] = useState(todayDhaka())
  const [lines, setLines] = useState([newLine()])
  const [billInput, setBillInput] = useState(null) // null = follow line prices (when all priced)
  const [paidInput, setPaidInput] = useState(null) // null = follow bill
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState(null)
  const [newShop, setNewShop] = useState(null) // { name } while adding a shop from here
  const [confirming, setConfirming] = useState(null) // 'sale' | { newArea: name } while an "are you sure?" is open

  const addArea = async () => {
    const areaName = confirming.newArea
    setConfirming(null)
    try {
      const { id } = await repo.addArea({ areaName })
      setAreas(repo.listAreas())
      setAreaId(id)
      setShopId('')
      setMsg(null)
      haptic.success()
    } catch (e) {
      haptic.error()
      setMsg({ type: 'err', text: e.message })
    }
  }

  const shopSaved = (id, newAreaId) => {
    setShops(repo.listShops())
    setAreas(repo.listAreas())
    setAreaId(newAreaId)
    setShopId(id)
    setNewShop(null)
  }

  const resetForm = () => {
    setNewShop(null)
    setAreaId('')
    setShopId('')
    setDate(todayDhaka())
    setLines([newLine()])
    setBillInput(null)
    setPaidInput(null)
  }

  useEffect(() => {
    const allShops = repo.listShops()
    setShops(allShops)
    setAreas(repo.listAreas())
    const active = repo.listProducts({ activeOnly: true })
    if (!editSaleId) {
      setProducts(active)
      setEditing(null)
      resetForm()
      return
    }
    const sale = repo.getSale(editSaleId)
    if (!sale) {
      setProducts(active)
      setEditing(null)
      return setMsg({ type: 'err', text: 'That sale no longer exists' })
    }
    // products of this sale that were deleted since still need to show on its lines
    const known = new Set(active.map((p) => p.id))
    setProducts([...active, ...sale.items.map((i) => i.product).filter((p) => !known.has(p.id) && known.add(p.id))])
    setEditing(sale)
    setMsg(null)
    setAreaId(allShops.find((x) => x.id === sale.shop_id)?.area_id ?? NO_AREA)
    setShopId(sale.shop_id)
    setDate(sale.sale_date)
    setLines(sale.items.length ? sale.items.map(lineFromItem) : [newLine()])
    setBillInput(sale.bill_amount === null ? '' : String(sale.bill_amount))
    setPaidInput(String(sale.paid_amount))
  }, [editSaleId])

  const productById = useMemo(
    () => Object.fromEntries(products.map((p) => [String(p.id), p])), [products]
  )

  const areaPickOptions = useMemo(() => {
    const opts = areaOptions(areas)
    const unlinked = shops.filter((s) => !s.area_id).length
    return unlinked ? [...opts, { value: NO_AREA, label: '(Shops without an area)', hint: `${unlinked} shops` }] : opts
  }, [areas, shops])
  const shopOptions = useMemo(
    () => shops
      .filter((s) => (areaId === NO_AREA ? !s.area_id : areaId && s.area_id === areaId))
      .map((s) => ({ value: s.id, label: s.name, hint: s.phone || undefined })),
    [shops, areaId]
  )
  const pickedArea = areaId === NO_AREA ? null : areas.find((a) => a.id === areaId)
  const pickedShop = shops.find((s) => s.id === shopId)
  const productOptions = useMemo(
    () => products.map((p) => ({
      value: p.id,
      label: p.name,
      hint: [
        `${p.pieces_per_carton} pcs/carton`,
        `buy ${Number(p.unit_buy_price)}/pc`,
        `carton ${(p.pieces_per_carton * p.unit_buy_price).toFixed(2)}`,
        p.unit_mrp != null && `MRP ${Number(p.unit_mrp)}`,
      ].filter(Boolean).join(' · '),
    })),
    [products]
  )

  const qtyOf = (l) => {
    const p = productById[l.productId]
    return (Number(l.cartons) || 0) * (p?.pieces_per_carton || 0) + (Number(l.pieces) || 0)
  }

  const allPriced = lines.every((l) => l.price !== '')
  const totalC = lines.reduce((sum, l) => sum + qtyOf(l) * toCents(l.price), 0)
  const buyOf = (l) => (keepsSavedLine(l) ? l.buyPrice : productById[l.productId]?.unit_buy_price || 0)
  const costC = lines.reduce((sum, l) => sum + Math.round(qtyOf(l) * buyOf(l) * 100), 0)
  const billText = billInput ?? (allPriced ? (totalC / 100).toFixed(2) : '')
  const billC = toCents(billText)
  const paidText = paidInput ?? billText
  const paidC = toCents(paidText)
  const dueC = billC - paidC
  const profitC = billC - costC

  const setLine = (key, patch) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))

  const validate = () => {
    if (!shopId) return 'Pick a shop'
    if (lines.length === 0) return 'Add at least one line'
    if (lines.some((l) => !l.productId || qtyOf(l) <= 0)) return 'Every line needs a product and quantity above 0'
    if (lines.some((l) => l.price !== '' && Number(l.price) < 0)) return 'Sell price cannot be negative'
    if (billText === '' || billC < 0) return 'Enter the bill amount'
    if (paidText === '' || paidC < 0) return 'Enter the money collected'
    if (paidC > billC) return 'Money collected cannot be more than the bill'
    return null
  }

  // check the form, then ask "are you sure?" before saving
  const askSave = () => {
    const err = validate()
    if (err) {
      haptic.error()
      return setMsg({ type: 'err', text: err })
    }
    setMsg(null)
    setConfirming('sale')
  }

  const save = async () => {
    setConfirming(null)
    setSaving(true)
    const sale = {
      shopId,
      saleDate: date,
      billAmount: billC / 100,
      paidAmount: paidC / 100,
      items: lines.map((l) => ({
        itemId: keepsSavedLine(l) ? l.itemId : undefined,
        productId: l.productId,
        qtyPieces: qtyOf(l),
        unitSellPrice: l.price === '' ? null : l.price,
      })),
    }
    try {
      if (editing) await repo.updateSale(editing.id, sale)
      else await repo.createSale(sale)
    } catch (error) {
      setSaving(false)
      haptic.error()
      return setMsg({ type: 'err', text: error.message })
    }
    setSaving(false)
    haptic.success()
    if (editing) return onDoneEditing() // back to the Day screen
    setMsg({
      type: 'ok',
      text: dueC > 0 ? `Saved. Due: ${fmt(dueC)}` : `Saved. Profit: ${fmt(profitC)}`,
    })
    resetForm()
  }

  const input = 'w-full rounded-lg border bg-white p-3'

  return (
    <div className="space-y-4">
      {/* when editing, the page header already says "Edit sale" */}
      {!editing && <h1 className="text-lg font-semibold">Record sale</h1>}
      {editing && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>
            Changing a saved sale{editing.sale_date < todayDhaka() ? ` from ${editing.sale_date}` : ''}.
            Totals, stock and dues update by themselves.
          </span>
          <button type="button" onClick={onDoneEditing} className="shrink-0 font-medium underline">Cancel</button>
        </div>
      )}

      <Section n={1} title="Shop & date">
        <SearchSelect
          options={areaPickOptions}
          value={areaId}
          onChange={(v) => {
            setAreaId(v)
            setNewShop(null)
            // the picked shop stays only if it is in the new area
            const s = shops.find((x) => x.id === shopId)
            if (s && (v === NO_AREA ? s.area_id : s.area_id !== v)) setShopId('')
          }}
          placeholder="1. Search area"
          onCreate={(text) => setConfirming({ newArea: text })}
          createLabel="Add new area"
        />
        <div className={areaId ? '' : 'pointer-events-none opacity-50'}>
          <SearchSelect
            options={shopOptions}
            value={shopId}
            onChange={(v) => { setShopId(v); setNewShop(null) }}
            placeholder={areaId ? `2. Search shop in ${pickedArea?.area_name ?? 'this list'}` : '2. Pick the area first'}
            onCreate={areaId ? (name) => setNewShop({ name }) : undefined}
            createLabel="Add new shop"
          />
        </div>
        {newShop && (
          <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3">
            <div className="mb-2 text-sm font-medium text-blue-800">New shop</div>
            <NewShopForm initialName={newShop.name} initialAreaId={pickedArea?.id ?? ''}
              onSaved={shopSaved} onCancel={() => setNewShop(null)} />
          </div>
        )}
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={input} />
      </Section>

      <Section n={2} title="Items"
        aside={`${lines.filter((l) => l.productId).length} item${lines.filter((l) => l.productId).length === 1 ? '' : 's'}`}>
        {lines.map((l, i) => {
          const p = productById[l.productId]
          const qty = qtyOf(l)
          const lineCostC = p ? Math.round(qty * buyOf(l) * 100) : 0
          return (
            <div key={l.key} className="space-y-2 rounded-lg border bg-gray-50/60 p-3">
              <div className="flex items-center justify-between text-xs font-medium text-gray-500">
                <span>Item {i + 1}</span>
                {lines.length > 1 && (
                  <button type="button" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                    className="text-sm font-normal text-red-600">Remove</button>
                )}
              </div>
              <SearchSelect
                options={productOptions}
                value={l.productId}
                onChange={(v) => setLine(l.key, { productId: v })}
                placeholder="Search product"
                disabledValues={lines.map((x) => x.productId).filter(Boolean)}
              />
              {p && (
                <div className="flex flex-wrap gap-x-3 gap-y-1 rounded-lg bg-white px-3 py-2 text-xs text-gray-600">
                  <span>{p.pieces_per_carton} pcs/ctn</span>
                  <span>
                    Buy {Number(buyOf(l))}/pc · {fmt(Math.round(p.pieces_per_carton * buyOf(l) * 100))}/ctn
                    {keepsSavedLine(l) && buyOf(l) !== p.unit_buy_price && ' (price when sold)'}
                  </span>
                  {p.unit_mrp !== null && <span>MRP {Number(p.unit_mrp)}</span>}
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                <input inputMode="numeric" placeholder="Cartons" value={l.cartons}
                  onChange={(e) => setLine(l.key, { cartons: e.target.value.replace(/\D/g, '') })}
                  className={input} />
                <input inputMode="numeric" placeholder="Pieces" value={l.pieces}
                  onChange={(e) => setLine(l.key, { pieces: e.target.value.replace(/\D/g, '') })}
                  className={input} />
                <input inputMode="decimal" placeholder="Price/pc (opt.)" value={l.price}
                  onChange={(e) => setLine(l.key, { price: e.target.value })}
                  className={input} />
              </div>
              {p && qty > 0 && (
                <div className="text-sm text-gray-600">
                  {fmtQty(qty, p.pieces_per_carton)}{qty >= p.pieces_per_carton ? ` (${qty} pcs)` : ''} · cost {fmt(lineCostC)}
                  {l.price !== '' ? ` · sells ${fmt(qty * toCents(l.price))}` : ''}
                </div>
              )}
            </div>
          )
        })}

        <button type="button" onClick={() => setLines((ls) => [...ls, newLine()])}
          className="w-full rounded-lg border border-dashed p-3 text-blue-600">
          + Add item
        </button>
      </Section>

      <Section n={3} title="Payment">
        {/* worked out from the items and the two boxes below (read only) */}
        <div className="space-y-1 rounded-lg bg-gray-50 p-3 text-sm">
          <div className="text-xs font-medium uppercase tracking-wide text-gray-500">Worked out for you</div>
          <div className="flex justify-between text-gray-600">
            <span>Your cost for these goods</span><span className="tabular-nums">{fmt(costC)}</span>
          </div>
          {billText === '' ? (
            <p className="text-gray-500">Enter the bill amount below to see the due and profit.</p>
          ) : (
            <>
              <div className={`flex justify-between ${dueC > 0 ? 'text-red-600' : 'text-gray-600'}`}>
                <span>Due (shop still owes)</span><span className="tabular-nums">{fmt(dueC)}</span>
              </div>
              <div className={`flex justify-between font-medium ${profitC < 0 ? 'text-red-600' : 'text-green-700'}`}>
                <span>Profit</span><span className="tabular-nums">{fmt(profitC)}</span>
              </div>
            </>
          )}
        </div>

        <div>
          <label htmlFor="bill" className="block font-medium text-gray-900">Bill amount</label>
          <p className="text-xs text-gray-500">Total the shop has to pay you for these goods</p>
          <input id="bill" inputMode="decimal" placeholder="e.g. 300" value={billText}
            onChange={(e) => setBillInput(e.target.value)} className={`${input} mt-1 text-lg`} />
        </div>

        <div>
          <label htmlFor="paid" className="block font-medium text-gray-900">Money collected now</label>
          <p className="text-xs text-gray-500">Cash you received at this stop</p>
          <input id="paid" inputMode="decimal" placeholder="e.g. 200" value={paidText}
            onChange={(e) => setPaidInput(e.target.value)} className={`${input} mt-1 text-lg`} />
          <div className="mt-2 flex gap-2 text-sm">
            {[[null, 'Paid in full'], ['0', 'Paid nothing']].map(([v, label]) => (
              <button key={label} type="button" onClick={() => setPaidInput(v)}
                className={`whitespace-nowrap rounded-full border px-3 py-1.5 ${
                  paidInput === v ? 'border-blue-600 bg-blue-50 text-blue-700' : 'bg-white text-gray-600'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </Section>

      {msg && <p className={msg.type === 'ok' ? 'text-green-700' : 'text-red-600'}>{msg.text}</p>}

      {confirming?.newArea && (
        <ConfirmDialog title="Add a new area?" yesLabel="Yes, add area" noLabel="No, go back"
          onNo={() => setConfirming(null)} onYes={addArea}>
          <Summary rows={[['Area name', confirming.newArea.trim()]]} />
          <p>Check the spelling: is this area really not in the list already?</p>
        </ConfirmDialog>
      )}

      {confirming === 'sale' && (
        <ConfirmDialog title={editing ? 'Save changes to this sale?' : 'Save this sale?'}
          yesLabel={editing ? 'Yes, save changes' : 'Yes, save sale'} noLabel="No, go back"
          onNo={() => setConfirming(null)} onYes={save}>
          <Summary rows={[
            ['Area', pickedShop?.area_name ?? '—'],
            ['Shop', pickedShop?.name],
            ['Date', fmtDate(date)],
          ]} />
          <div className="divide-y rounded-lg border">
            {lines.map((l) => {
              const p = productById[l.productId]
              const qty = qtyOf(l)
              return (
                <div key={l.key} className="px-3 py-2">
                  <div className="flex justify-between gap-2 font-medium text-gray-900">
                    <span>{p?.name}</span>
                    <span className="tabular-nums">{l.price !== '' ? fmt(qty * toCents(l.price)) : 'no price'}</span>
                  </div>
                  <div className="text-xs text-gray-500">
                    {fmtQty(qty, p?.pieces_per_carton)}{qty >= (p?.pieces_per_carton || Infinity) ? ` (${qty} pcs)` : ''}
                    {l.price !== '' && ` × ${Number(l.price)}/pc`}
                  </div>
                </div>
              )
            })}
          </div>
          <Summary rows={[
            ['Bill amount', fmt(billC)],
            ['Money collected now', fmt(paidC)],
            ['Due (shop still owes)', fmt(dueC), dueC > 0 ? 'text-red-600' : 'text-gray-900'],
            ['Profit', fmt(profitC), profitC < 0 ? 'text-red-600' : 'text-green-700'],
          ]} />
          <p>Are you sure everything is correct?</p>
        </ConfirmDialog>
      )}

      <button onClick={askSave} disabled={saving}
        className="w-full rounded-lg bg-blue-600 p-4 font-medium text-white disabled:opacity-50">
        {saving ? 'Saving…' : editing ? 'Save changes' : 'Save sale'}
      </button>
    </div>
  )
}
