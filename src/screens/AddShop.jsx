import { useEffect, useState } from 'react'
import { repo } from '../local'
import NewShopForm from '../components/NewShopForm'

const areaLabel = (s) => s.area_name ?? 'No area'

export default function AddShop({ nav }) {
  const [shops, setShops] = useState([])
  const [msg, setMsg] = useState(null)
  const [query, setQuery] = useState('') // matches shop name, area or phone

  const load = () => setShops(repo.listShops({ sort: 'area' }))
  useEffect(() => { load() }, [])

  const q = query.trim().toLowerCase()
  const shown = (q
    ? shops.filter((s) => [s.name, s.area_name, s.phone].filter(Boolean).join(' ').toLowerCase().includes(q))
    : shops
  ).sort((a, b) => (a.area_name ? 0 : 1) - (b.area_name ? 0 : 1) ||
    areaLabel(a).localeCompare(areaLabel(b), 'bn') || a.name.localeCompare(b.name))

  // the shop list, grouped under one heading per area
  const groups = []
  for (const s of shown) {
    const label = areaLabel(s)
    if (groups[groups.length - 1]?.label !== label) groups.push({ label, shops: [] })
    groups[groups.length - 1].shops.push(s)
  }

  return (
    <div className="space-y-4">
      <NewShopForm onSaved={() => { setMsg('Shop added'); load() }} />
      {msg && <p className="text-green-700">{msg}</p>}

      <div className="relative">
        <input type="text" enterKeyHint="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search shop or area" aria-label="Search shop list"
          className="w-full rounded-lg border bg-white p-3 pr-10" />
        {query && (
          <button type="button" onClick={() => setQuery('')} aria-label="Clear search"
            className="absolute inset-y-0 right-0 px-3 text-lg text-gray-400">×</button>
        )}
      </div>
      <p className="px-1 text-sm text-gray-600">
        {q ? `${shown.length} of ${shops.length} shops` : `${shops.length} shops`} in {groups.length} area{groups.length === 1 ? '' : 's'}
      </p>

      {groups.map((g) => (
        <section key={g.label} className="space-y-1">
          <h2 className="flex items-baseline justify-between px-1">
            <span className="font-semibold">{g.label}</span>
            <span className="text-sm text-gray-500">{g.shops.length} shop{g.shops.length === 1 ? '' : 's'}</span>
          </h2>
          <ul className="divide-y rounded-lg border bg-white">
            {g.shops.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => nav.go('shop', { shopId: s.id })}
                  className="flex w-full items-center justify-between gap-2 p-3 text-left active:bg-gray-50">
                  <span className="min-w-0">
                    <span className="block">{s.name}</span>
                    {s.phone && <span className="block text-sm text-gray-600">{s.phone}</span>}
                  </span>
                  <span className="shrink-0 text-sm text-blue-600">History ›</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {q && shown.length === 0 && <p className="py-4 text-center text-gray-500">No shop matches “{query.trim()}”</p>}
    </div>
  )
}
