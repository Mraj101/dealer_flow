import { useMemo, useState } from 'react'
import { repo } from '../local'
import SearchSelect from './SearchSelect'
import { ConfirmDialog, Summary } from './ui'
import { haptic } from '../lib/haptics'

export const areaOptions = (areas) =>
  areas.map((a) => ({ value: a.id, label: a.area_name, hint: `${a.shop_count} shop${a.shop_count === 1 ? '' : 's'}` }))

// Add a shop: first pick its area from the master list (or add a new area), then type the
// shop name. While typing, the shops already in that area are shown, so a shop isn't added twice.
// Used by the Add shop screen and by Record sale.
//   initialName / initialAreaId: prefill (e.g. the name typed in Record sale's shop search)
//   onSaved(shopId, areaId): after the shop is saved;  onCancel: optional "Cancel" button
export default function NewShopForm({ initialName = '', initialAreaId = '', onSaved, onCancel }) {
  const [areas, setAreas] = useState(() => repo.listAreas({ activeOnly: true }))
  const [areaId, setAreaId] = useState(initialAreaId)
  const [name, setName] = useState(initialName)
  const [phone, setPhone] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const [confirming, setConfirming] = useState(null) // 'shop' | { newArea: name }
  const [saved, setSaved] = useState(0) // bumped after a save, so the area's shop list reloads

  const area = areas.find((a) => a.id === areaId)
  const inArea = useMemo(() => (areaId ? repo.listShopsByArea(areaId) : []), [areaId, saved])
  const typed = name.trim().toLowerCase()
  const matches = typed ? inArea.filter((s) => s.name.toLowerCase().includes(typed)) : inArea
  const exact = inArea.find((s) => s.name.trim().toLowerCase() === typed)

  const addArea = async () => {
    const areaName = confirming.newArea
    setConfirming(null)
    try {
      const { id } = await repo.addArea({ areaName })
      setAreas(repo.listAreas({ activeOnly: true }))
      setAreaId(id)
      setError(null)
      haptic.success()
    } catch (e) {
      haptic.error()
      setError(e.message)
    }
  }

  const askSave = (e) => {
    e?.preventDefault()
    const err = !areaId ? 'Pick the area first' : !name.trim() ? 'Enter a shop name' : exact ? 'This shop is already in this area' : null
    if (err) {
      haptic.error()
      return setError(err)
    }
    setError(null)
    setConfirming('shop')
  }

  const save = async () => {
    setConfirming(null)
    setSaving(true)
    try {
      const id = await repo.addShop({ name, phone, areaId })
      setSaving(false)
      haptic.success()
      setName('')
      setPhone('')
      setSaved((n) => n + 1)
      onSaved?.(id, areaId)
    } catch (e) {
      setSaving(false)
      haptic.error()
      setError(e.message)
    }
  }

  const input = 'w-full rounded-lg border bg-white p-3'

  return (
    <form onSubmit={askSave} className="space-y-3">
      <div>
        <div className="mb-1 text-sm font-medium text-gray-700">1. Area</div>
        <SearchSelect
          options={areaOptions(areas)}
          value={areaId}
          onChange={(v) => { setAreaId(v); setError(null) }}
          placeholder="Search area"
          onCreate={(text) => setConfirming({ newArea: text })}
          createLabel="Add new area"
        />
      </div>

      <div className={areaId ? '' : 'pointer-events-none opacity-50'}>
        <div className="mb-1 text-sm font-medium text-gray-700">2. Shop</div>
        <input value={name} onChange={(e) => { setName(e.target.value); setError(null) }}
          disabled={!areaId} aria-label="Shop name"
          placeholder={areaId ? 'Shop name' : 'Pick the area first'} className={input} />
        {areaId && (
          <div className="mt-2 rounded-lg border bg-gray-50 p-2 text-sm">
            <div className="mb-1 text-gray-600">
              {inArea.length === 0
                ? `No shops in ${area?.area_name ?? 'this area'} yet`
                : typed
                  ? `${matches.length} of ${inArea.length} shops in ${area?.area_name} match`
                  : `${inArea.length} shops already in ${area?.area_name}`}
            </div>
            {matches.length > 0 && (
              <ul className="max-h-40 overflow-y-auto">
                {matches.map((s) => (
                  <li key={s.id} className={`py-0.5 ${exact?.id === s.id ? 'font-medium text-red-600' : 'text-gray-800'}`}>
                    {s.name}{exact?.id === s.id && ' · already added'}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!areaId}
          placeholder="Phone (optional)" className={`${input} mt-2`} />
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="flex gap-2">
        <button disabled={saving}
          className="flex-1 rounded-lg bg-blue-600 p-3 font-medium text-white disabled:opacity-50">
          {saving ? 'Saving…' : 'Save shop'}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}
            className="flex-1 rounded-lg border bg-white p-3 text-gray-600">Cancel</button>
        )}
      </div>

      {confirming?.newArea && (
        <ConfirmDialog title="Add a new area?" yesLabel="Yes, add area" noLabel="No, go back"
          onNo={() => setConfirming(null)} onYes={addArea}>
          <Summary rows={[['Area name', confirming.newArea.trim()]]} />
          <p>Check the spelling: is this area really not in the list already?</p>
        </ConfirmDialog>
      )}
      {confirming === 'shop' && (
        <ConfirmDialog title="Add this shop?" yesLabel="Yes, add shop" noLabel="No, go back"
          onNo={() => setConfirming(null)} onYes={save}>
          <Summary rows={[
            ['Area', area?.area_name ?? '—'],
            ['Shop name', name.trim()],
            ['Phone', phone.trim() || '—'],
          ]} />
          <p>Are you sure these details are correct?</p>
        </ConfirmDialog>
      )}
    </form>
  )
}
