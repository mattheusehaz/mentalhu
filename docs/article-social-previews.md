# Cikkek közösségi előnézete

A publikált cikkoldal szerveroldali HTML-fejlécében az `og:image` és a
`twitter:image` ugyanarra a külön JPEG-képre mutat. A kép 1200 × 630 pixel,
az Open Graph-fejléc a tényleges MIME-típust, szélességet, magasságot és
képleírást is tartalmazza. A cikk olvasói felületén az eredeti nyitókép marad.

A képek útvonala: `/og/articles/<cikkazonosító>/<verzió>.jpg`. A verzió a
képfeldolgozás változatából, a cikk módosítási idejéből és a nyitókép
hivatkozásából készül; a helyi képfájlok tartalma is része az azonosítónak.
Képcsere után ezért új megosztási képcím kerül az oldal fejlécébe.

## Képek és nyilvánosság

- A képkiszolgáló kizárólag már publikált, nem jövőbeli cikkhez ad képet.
  Ezt gyorsítótár-találat és feltételes HTTP-kérés előtt is ellenőrzi.
- A forrás csak a cikk nyitóképeként tárolt média vagy az `assets` mappában
  található, ellenőrzött helyi képfájl lehet. Külső URL-t nem tölt le.
- Az AVIF, WebP és egyéb támogatott raszteres képek JPEG-változatot kapnak.
  A régi, helyi SVG-k raszterizálása az ellenőrzött állományokra korlátozott.
- Az álló vagy szokatlanul széles képek teljes előtere elfér a kártyán;
  a fennmaradó területet elmosott képháttér tölti ki. Az EXIF-forgatás érvényesül,
  a kimenetből a beágyazott képmetaadatok kimaradnak.
- Hiányzó vagy sérült nyitókép esetén a MENTÁL.hu alapértelmezett képe jelenik meg.
  Átmeneti adatbázishibánál a kiszolgáló újrapróbálható hibaválaszt ad.
- A teljes cikkoldal személyre szabott szakemberajánlásainak gyorsítótár-kezelése
  változatlan.

## Régebbi Facebook-megosztások frissítése

A Meta a képeket URL alapján gyorsítótárazza. Az új képcím a következő
oldal-újraolvasáskor kerül hozzájuk; egy korábban elkészült Facebook-bejegyzés
képe nem feltétlenül változik meg automatikusan.

Ha a Facebook még a régi előnézetet mutatja, a
[Sharing Debugger](https://developers.facebook.com/tools/debug/) felületén
add meg a cikk nyilvános `https://mental.hu/cikk/...` címét, és kérj új
lekérést (**Scrape Again**). Ez a Facebook saját bejelentkezett felületén
végezhető el. Nem kell hozzá a cikk újrapublikálása.

Hivatalos háttér:
[Meta – A Guide to Sharing for Webmasters](https://developers.facebook.com/documentation/sharing/webmasters).

## Ellenőrzés

Az automatizált kapuk a metaadatok és a tényleges JPEG-bájtok összhangját,
az AVIF-portrét, a régi SVG-t, a hibás képek helyettesítését, a képcsere
verzióváltását, valamint a piszkozatok és jövőbeli cikkek kizárását ellenőrzik.

```sh
node --test scripts/test-site-metadata.cjs scripts/test-article-social-images.cjs
node --test scripts/test-article-social-preview-db.cjs
```

Az adatbázisos teszt kizárólag elkülönített, helyi tesztadatbázison fut,
`TEST_DATABASE_URL` megadásával. Nem indít levél-, fizetési vagy számlázási munkát.
