# Area pipeline

Turns the areas typed on shops (`shops.area`) into the area master (`areas`) and the shop links
(`shop_areas`). **The script never decides a merge**: it suggests, you decide in a CSV, and it
turns your decisions into seed SQL.

```
script/
  dumps/                     database downloads (real customer data: not in git)
  areas/
    rules/areas.csv          the master list: area_code, area_name      ← your decisions
    rules/aliases.csv        typed text → area_code (or SKIP)           ← your decisions
    output/<dump name>/      everything made from one dump (not in git)
    areas.mjs  lib.mjs  dump.sh  .env (not in git)  .env.example
```

## The rules
- **`areas.csv`** — every master area. A code is given once and **never changed or reused**,
  so test and prod always have the same codes.
- **`aliases.csv`** — every other spelling that belongs to an area (`হাফিজি বাগ → A323`), or `SKIP`.
  A typed text that is exactly a master name needs no line.
- Matching ignores extra spaces, upper/lower case and the two ways Bangla letters like ড় / য় can be stored.

You can edit both files by hand too; every command checks them first and stops with the line number if
something is wrong (a code used twice, an alias pointing to a code that doesn't exist, ...).

## Each run
1. **Download** the database (the salesman has synced first):
   ```
   script/areas/dump.sh prod
   ```
   Needs `script/areas/.env` (copy `.env.example`). It prints which project it connects to.
2. **Review** — finds typed areas with no decision yet:
   ```
   node script/areas/areas.mjs review script/dumps/prod-2026-12-08-1430.dump
   ```
   Writes `output/<dump>/review.csv` (only what needs a decision), `all-areas.csv` (every typed area and
   where it goes) and `review-summary.txt`.
3. **Decide** — open `review.csv` (LibreOffice / Excel, save as CSV UTF-8) and fill in `decision`:

   | decision | means |
   |---|---|
   | `A041` | merge into that master area |
   | `new` | new master area, named as typed |
   | `new:মিরপুর-১০` | new master area, with the name written correctly (several rows with the same `new:` name all go into that one new area) |
   | `skip` | leave these shops without an area for now (set it later in the app) |

   `suggested_code` / `why` are only hints: same letters, one name inside the other, or a close spelling.
   A name with an extra word like গলি / রোড / মোড় / আগে / পেছনে is suggested as **separate** (your rule;
   the word list is `SEPARATE_WORDS` in `areas.mjs`).
4. **Apply** your decisions to the rules:
   ```
   node script/areas/areas.mjs apply script/areas/output/<dump>/review.csv
   ```
   If any row is missing or wrong, nothing is changed and it tells you which line. A copy of the old
   rules is kept next to review.csv. New areas get the next free code.
5. **Review again** on the same dump: it should say *Nothing to decide*.
6. **Build** the seeds:
   ```
   node script/areas/areas.mjs build script/dumps/prod-2026-12-08-1430.dump
   ```
   Writes `area-seed.sql`, `shop-area-seed.sql`, `verify.sql` and `build-summary.txt` (with the run order).
7. **Run** them in the Supabase SQL editor, **test first, then prod**, in the order `build-summary.txt` gives.
   Both seeds are safe to run twice. `verify.sql` lists anything missing, renamed or not linked.

## Notes
- The seeds put the areas on the account that owns the shops: there is no User UID to paste in.
- `shop-area-seed.sql` matches the shops that are in the database **when you run it**, not the ones in
  the dump. A shop added after the dump with an already-known spelling is linked too.
- After the app with areas is in use, new areas are made in the app (More > Areas). This pipeline is for
  bringing the old typed areas in; if you run it again later, check `verify.sql` row 4 (NAME DIFFERS) for
  codes the app has used in the meantime.
- `init` made `rules/` once from the approved Nov 30 lists (`script/output/`, made by `script/area-master.mjs`).
