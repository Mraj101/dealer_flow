import { useEffect, useState } from 'react'
import { repo } from '../local'
import { ConfirmDialog, Summary } from '../components/ui'
import { haptic } from '../lib/haptics'

// The area master list: every area with its code and how many shops are in it.
// Add, rename, turn on/off, delete an empty area; open an area to see its shops.
export default function Areas({ nav }) {
  const [areas, setAreas] = useState([])
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState(null)
  const [newName, setNewName] = useState('')
  const [rename, setRename] = useState('')
  const [msg, setMsg] = useState(null) // { type: 'ok' | 'err', text }
  const [confirming, setConfirming] = useState(null) // { kind: 'add' | 'rename' | 'toggle' | 'delete', area? }

  const load = () => setAreas(repo.listAreas())
  useEffect(() => { load() }, [])

  const q = query.trim().toLowerCase()
  const shown = q
    ? areas.filter((a) => a.area_name.toLowerCase().includes(q))
    : areas
  const totalShops = areas.reduce((s, a) => s + a.shop_count, 0)

  const run = async (fn, okText) => {
    setConfirming(null)
    try {
      await fn()
      haptic.success()
      setMsg({ type: 'ok', text: okText })
      load()
      return true
    } catch (e) {
      haptic.error()
      setMsg({ type: 'err', text: e.message })
      return false
    }
  }

  const toggleOpen = (a) => {
    setOpenId(openId === a.id ? null : a.id)
    setRename(a.area_name)
    setMsg(null)
  }

  const input = 'w-full rounded-lg border bg-white p-3'
  const c = confirming

  return (
    <div className="space-y-4">
      {/* ---------- add ---------- */}
      <form className="flex gap-2" onSubmit={(e) => {
        e.preventDefault()
        if (!newName.trim()) { haptic.error(); return setMsg({ type: 'err', text: 'Enter an area name' }) }
        setMsg(null)
        setConfirming({ kind: 'add' })
      }}>
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New area name" className={input} />
        <button className="shrink-0 rounded-lg bg-blue-600 px-4 font-medium text-white">Add</button>
      </form>

      {msg && <p className={msg.type === 'ok' ? 'text-green-700' : 'text-red-600'}>{msg.text}</p>}

      {/* ---------- search ---------- */}
      <div className="relative">
        <input type="text" enterKeyHint="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search area" aria-label="Search areas" className={`${input} pr-10`} />
        {query && (
          <button type="button" onClick={() => setQuery('')} aria-label="Clear search"
            className="absolute inset-y-0 right-0 px-3 text-lg text-gray-400">×</button>
        )}
      </div>
      <p className="px-1 text-sm text-gray-600">
        {q ? `${shown.length} of ${areas.length} areas` : `${areas.length} areas · ${totalShops} shops`}
      </p>

      {/* ---------- list ---------- */}
      <ul className="divide-y rounded-xl border bg-white">
        {shown.map((a) => {
          const open = openId === a.id
          const shops = open ? repo.listShopsByArea(a.id) : []
          return (
            <li key={a.id}>
              <button type="button" onClick={() => toggleOpen(a)} aria-expanded={open}
                className="flex w-full items-center justify-between gap-2 p-3 text-left active:bg-gray-50">
                <span className="min-w-0">
                  <span className={a.status ? '' : 'text-gray-400 line-through'}>{a.area_name}</span>
                  {!a.status && <span className="ml-2 text-xs text-gray-500">off</span>}
                </span>
                <span className="shrink-0 text-sm text-gray-600">{a.shop_count} shop{a.shop_count === 1 ? '' : 's'}</span>
              </button>

              {open && (
                <div className="space-y-3 border-t bg-gray-50/60 p-3">
                  {shops.length > 0 ? (
                    <ul className="divide-y rounded-lg border bg-white">
                      {shops.map((s) => (
                        <li key={s.id}>
                          <button type="button" onClick={() => nav.go('shop', { shopId: s.id })}
                            className="flex w-full justify-between gap-2 p-2 text-left text-sm active:bg-gray-50">
                            <span>{s.name}</span><span className="text-blue-600">History ›</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm text-gray-500">No shops in this area</p>}

                  <div className="flex gap-2">
                    <input value={rename} onChange={(e) => setRename(e.target.value)} aria-label="Area name" className={input} />
                    <button type="button" disabled={!rename.trim() || rename.trim() === a.area_name}
                      onClick={() => setConfirming({ kind: 'rename', area: a })}
                      className="shrink-0 rounded-lg border bg-white px-3 font-medium text-gray-700 disabled:opacity-40">Rename</button>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setConfirming({ kind: 'toggle', area: a })}
                      className="flex-1 rounded-lg border bg-white py-2 text-sm font-medium text-gray-700">
                      {a.status ? 'Turn off (hide from pickers)' : 'Turn on'}
                    </button>
                    <button type="button" disabled={a.shop_count > 0} onClick={() => setConfirming({ kind: 'delete', area: a })}
                      className="flex-1 rounded-lg border border-red-200 bg-white py-2 text-sm font-medium text-red-600 disabled:opacity-40">
                      Delete
                    </button>
                  </div>
                  {a.shop_count > 0 && <p className="text-xs text-gray-500">An area with shops can't be deleted: move its shops first.</p>}
                </div>
              )}
            </li>
          )
        })}
        {shown.length === 0 && <li className="p-4 text-center text-gray-500">No area matches “{query.trim()}”</li>}
      </ul>

      {/* ---------- questions ---------- */}
      {c?.kind === 'add' && (
        <ConfirmDialog title="Add a new area?" yesLabel="Yes, add area" noLabel="No, go back"
          onNo={() => setConfirming(null)}
          onYes={async () => { if (await run(() => repo.addArea({ areaName: newName }), 'Area added')) setNewName('') }}>
          <Summary rows={[['Area name', newName.trim()]]} />
          <p>Check the spelling: is this area really not in the list already?</p>
        </ConfirmDialog>
      )}
      {c?.kind === 'rename' && (
        <ConfirmDialog title="Rename this area?" yesLabel="Yes, rename" noLabel="No, go back"
          onNo={() => setConfirming(null)}
          onYes={() => run(() => repo.updateArea(c.area.id, { areaName: rename }), 'Area renamed')}>
          <Summary rows={[['Old name', c.area.area_name], ['New name', rename.trim()]]} />
          <p>Its {c.area.shop_count} shops stay in it.</p>
        </ConfirmDialog>
      )}
      {c?.kind === 'toggle' && (
        <ConfirmDialog title={c.area.status ? 'Turn this area off?' : 'Turn this area on?'}
          yesLabel={c.area.status ? 'Yes, turn off' : 'Yes, turn on'} noLabel="No, go back"
          onNo={() => setConfirming(null)}
          onYes={() => run(() => repo.updateArea(c.area.id, { status: !c.area.status }),
            c.area.status ? 'Area turned off' : 'Area turned on')}>
          <Summary rows={[['Area', c.area.area_name]]} />
          <p>{c.area.status
            ? 'It will not be offered when adding shops. Its shops and their sales stay as they are.'
            : 'It will be offered again when adding shops.'}</p>
        </ConfirmDialog>
      )}
      {c?.kind === 'delete' && (
        <ConfirmDialog title="Delete this area?" yesLabel="Yes, delete" noLabel="No, go back" danger
          onNo={() => setConfirming(null)}
          onYes={async () => { if (await run(() => repo.deleteArea(c.area.id), 'Area deleted')) setOpenId(null) }}>
          <Summary rows={[['Area', c.area.area_name]]} />
          <p>It has no shops.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
