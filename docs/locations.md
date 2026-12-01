# Locations

Listings, search filters and the "List your property" form all use one hierarchy:

```
country → province (oblast) → town or village → district
```

A listing is filed under a district, or directly under a town that has no districts (small towns need no invented "Centre"). Town URL slugs appear on their own in public addresses (`/bg/prodazhba/sandanski`), so they are unique across the country; district slugs only need to be unique within their town.

## Managing them: Admin → Taxonomies

- **Find** any place by typing part of its Bulgarian or English name; hidden places are searched too.
- **Show / hide** with the switch on each row. Hidden places stay in the database (and on any listing already filed there) but are not offered in filters, forms or the listing editor. Prefer hiding to deleting.
- **+ Town or village** on a province, **+ District** on a town: the level and parent are decided by where you click; you type the two names and, optionally, click the map to set the centre. The URL slug is made from the name unless you type one.
- **Map pin:** the centre of the place. When a place is chosen in the listing editor, the map flies there; a district without a pin uses its town's.
- **Delete** (admins) only works for places with no listings and nothing under them; otherwise the page says why.
- A place's level and parent cannot be changed after creation: listings store their town and province, so moving a place would leave them pointing at the old ones. Create the new place and refile the listings instead.

## The official town list

Admins see **Add all Bulgarian towns** while any of the country's 257 official towns are missing. Importing:

- adds every missing town **hidden**, with its province (missing provinces are created) and centre coordinates, so nothing changes on the site until you switch a town on;
- links towns that already exist under the same province by name (e.g. from the seed data): they get the official code and, if they had none, coordinates — names, URLs and visibility are left alone;
- is safe to run again: places carrying an official code are skipped.

Villages are not imported: there are about 5,000 of them, many sharing names, which would make the lists unwieldy and the URLs ambiguous. Add the ones you need with **+ Town or village**.

### Data and updating it

The list lives in `src/server/db/data/bulgaria-towns.json`:

- **Towns, provinces, official English names:** the EKATTE register of the National Statistical Institute — <https://www.nsi.bg/nrnm/index.php/ekatte/index>. The file records the date the register data is current to.
- **Coordinates:** Wikidata (CC0), matched on the EKATTE code (property P3990).

To refresh it after the register changes:

1. Download **JSON** from the NSI page above and unzip it into an empty folder.
2. Print the town codes: `node scripts/build-bulgaria-towns.mjs <folder> --codes`.
3. Run this query at <https://query.wikidata.org> with those codes in `VALUES`, and download the result as JSON:

   ```sparql
   SELECT ?ekatte ?item ?coord WHERE {
     VALUES ?ekatte { "65334" "02676" }
     ?item wdt:P3990 ?ekatte .
     OPTIONAL { ?item wdt:P625 ?coord }
   }
   ```

4. Rebuild: `node scripts/build-bulgaria-towns.mjs <folder> <result.json> > src/server/db/data/bulgaria-towns.json`.
5. Run the unit tests (`npm test`), commit, deploy, and press **Import towns** again — only new towns are added.
