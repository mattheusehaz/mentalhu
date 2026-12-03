# eCÉG-számlázás a MENTÁL.hu oldalon

## Díjmentes megjelenések 2027. március 31-ig

Az adatlapos és a szakértői cikkes megjelenés 2027. március 31. magyar idő szerinti végéig minden szolgáltatónak díjmentes. Ezekhez nincs fizetés és nincs automatikus számlázási feladat: a rendszer nem készít nullás vagy színlelt, kifizetett számlát. A díjmentes cikkek megjelenési jogosultsága a kézirat változatához és az admin közzétételéhez kapcsolódik. Az eCÉG-kapcsolat előre beállítható és ellenőrizhető; automatikus számla csak tényleges, ellenőrzött, az aktiválási határ utáni fizetésből keletkezhet. A korábbi fizetések és számlák megmaradnak. Részletek: [BARION.md](BARION.md) és [PROVIDER_PUBLICATIONS.md](PROVIDER_PUBLICATIONS.md).

## Működés és korlátok

A MENTÁL.hu üzemeltetője és a számlák kiállítója **Technokrats Kft.**, teljes nevén **Technokrats Korlátolt Felelősségű Társaság**, adószáma **14536472-2-41**, cégjegyzékszáma **01-09-908333**, székhelye **1054 Budapest, Szabadság tér 7. II. em. 1.** A közös forrás `lib/operator.cjs`. Az impresszumban a főszerkesztő **Badenszki Erika**. Az üzemeltető adatai az új szerződéses tájékoztatókban és a hírlevél hozzájárulásában is megjelennek; a korábban elfogadott és eltárolt szövegek történeti bizonyítékok, ezért nem íródnak át.

| Díj | Nettó | Áfa | Bruttó | Számlázás |
| --- | ---: | ---: | ---: | --- |
| Havi szolgáltatói megjelenés | 5 000 Ft | 1 350 Ft | 6 350 Ft | Aktivált eCÉG-kapcsolattal automatikus, a szerver által ellenőrzött éles Barion-fizetés után. |
| Tagi cikkmegjelenés | 10 000 Ft | 2 700 Ft | 12 700 Ft | A közzététel előtti fizetés miatt előleg-/végszámlázás szükséges; az eCÉG v1 API ezt nem támogatja, ezért kézi feladat. |

Az integráció az API által támogatott számlakészítést, állapotlekérdezést és PDF-letöltést használja. Az eCÉG v1 API nem kínál előleg-/végszámlázást, módosító vagy sztornó bizonylat készítését, e-mail-küldést, illetve listázást vagy external ID szerinti keresést. Ezekhez nincs feltételezett vagy nem dokumentált végpont. A számla a saját fiókból tölthető le; az integráció nem küld számla-PDF-et levélben.

A telepítés önmagában nem kapcsolja be az éles számlázást. A szerveroldali engedélyezés mellett külön, ellenőrzött adminaktiválás kell. A Barion éles beállítása ettől független; lásd [BARION.md](BARION.md).

## 1. Kapcsolat létrehozása az eCÉG-ben

1. Az eCÉG-ben válaszd ki a **Technokrats Kft.** cégét, és ellenőrizd a **14536472-2-41** adószámot, a székhelyet, a számlázási beállításokat és a NAV-kapcsolatot. A cégadatokat a számlázó veszi a saját cégnyilvántartásából; a MENTÁL.hu nem írhatja felül őket a számlakérésben.
2. A cég **Beállítások → API-kapcsolatok → Külső számlabeküldés** felületén, vagy a számlák oldalának kapcsolódó műveletével hozz létre a MENTÁL.hu-nak saját kapcsolatot.
3. Válassz **éles** környezetet és **végleges számlázási** módot. A tervezet az API alapértelmezett módja; ezt kifejezetten meg kell változtatni a kapcsolat létrehozásakor. Egy meglévő tervezetkapcsolat módja ugyanazzal a kapcsolattal nem emelhető véglegesre.
4. Jegyezd fel a tényleges eCÉG-cégazonosítót és a kiadott, `eceg_invoice_` kezdetű API-kulcsot. A korábbi Technokrats-beállításban a cégazonosító **1** volt; ezt az aktuálisan kiválasztott cégben ellenőrizni kell. Az API-kulcs egy meghatározott céghez, kapcsolathoz és környezethez tartozik.
5. Az eCÉG üzemeltetése biztosítsa az API-hoz tartozó migrációkat, a NAV-feldolgozást és a számlák PDF/XML tárolását. A MENTÁL.hu a NAV-feldolgozás eredményét olvassa, magát a NAV-beküldést az eCÉG végzi.

A kulcsot kizárólag a szerver titkos környezeti változójába kell írni. Nem kerülhet Gitbe, böngészőoldali kódba, nyilvános URL-be vagy naplóba. Egy általános NAV-olvasási kulcs nem helyettesíti a külső számlabeküldés kulcsát.

## 2. DigitalOcean App Platform beállítás

A meglévő MENTÁL.hu alkalmazás futó webkomponensének környezeti változóihoz add hozzá:

| Változó | Érték |
| --- | --- |
| `ECEG_API_URL` | `https://belepes.eceg.hu/invoice-api.php` — ez az egyetlen megengedett végpont; elhagyva ugyanez az alapérték. |
| `ECEG_COMPANY_ID` | A Technokrats Kft. ellenőrzött eCÉG-cégazonosítója; a korábbi beállításban `1`. |
| `ECEG_API_KEY` | Az adott éles/végleges kapcsolat saját kulcsa, **titkosított** környezeti változóként. |
| `ECEG_INVOICING_ENABLED` | `true` az automatikus számlázás szerveroldali engedélyezéséhez. Adminaktiválás nélkül ekkor sem készül új számla. |
| `CMS_JWT_SECRET` | A már használt, tartós szervertitok. Telepítéskor nem szabad újragenerálni: a számlázási pillanatképek és PDF-ek titkosítási kulcsa is ebből származik. |

Mentsd a beállításokat és telepítsd újra a webkomponenst. A `026_provider_invoicing.sql` migrációt a szerver induláskor végrehajtja. Külön MENTÁL.hu cronbejegyzés nem kell: az alkalmazás percenként futó workere dolgozza fel a feladatokat, több példány között adatbázisos foglalásokkal.

## 3. Aktiválás az adminban

1. Lépj be a MENTÁL.hu adminisztrációjába, és nyisd meg az **Előfizetések és fizetések** nézetet. Ugyanez a kapcsolatpanel a **Tagi cikkbeküldések** nézetben is látható.
2. Az **eCÉG-számlázókapcsolat** panelen kattints a **Kapcsolat ellenőrzése** gombra. Ez kizárólag olvasási kérés, nem állít ki számlát.
3. Ellenőrizd a beállított cégazonosítót, az **éles** környezetet és a **végleges** módot. A panelen szereplő Technokrats-név a MENTÁL.hu saját kiállítói beállítása; az eCÉG-ben a tényleges cég- és adószámadatokat az első lépésben kell ellenőrizni.
4. Kattints az **Automatikus számlázás engedélyezése** gombra. A megelőző ellenőrzés 10 percig használható fel; a szerver aktiváláskor újra ellenőrzi a kapcsolatot és a kulcs/cég kötést.
5. A következő, ezután indított és hitelesen visszaigazolt éles havi fizetés számláját ellenőrizd a számlázási feladatoknál, a PDF-ben és az eCÉG-ben. Ellenőrizd külön a NAV-státuszt is.

A bekapcsolás kezdő időpontot rögzít. Csak az ezt követően **indított, elszámolt és számlázási feladattá vált** éles fizetés kerül az automatikába. A korábbi vagy kézzel már számlázott tételeket és a bekapcsolás előtt elindított, később beérkező fizetéseket nem számlázza visszamenőleg. Ha új havi megújulás még a korábbi üzemeltetővel kötött szerződés szövegét hordozza, `INVOICE_OPERATOR_REVIEW` jelzést kap, és kézi egyeztetést igényel.

## 4. Számlák és rendkívüli esetek kezelése

### Normál havi számla

A worker először rögzíti az ellenőrzött fizetést, a számlázási adatokat, a dátumszabály szerint képzett számlakérést, a kulcs lenyomatát és a cégazonosítót. Az összeg, a HUF pénznem és a szolgáltatástétel kötött. A kérés vevőadatai a fizetéskor elfogadott számlázási pillanatképből származnak; utólagos profilátírás nem módosítja a számlakérést.

A végleges, egyező számlát a szerver a fizetési előzményhez kapcsolja, és a PDF titkosított másolatát tárolja. A szolgáltató a saját fiókjában, az admin a számlázási feladatnál töltheti le. A letöltési végpont minden kérésnél ellenőrzi a tulajdonost vagy az adminjogot; nyilvános PDF-cím nem keletkezik.

### NAV-státusz

A számla kiállítása és a NAV-adatszolgáltatás két külön állapot. `QUEUED`, `SENDING`, `PENDING` és `DONE` mellett a feldolgozás követhető. `REJECTED` vagy `UNKNOWN` külön adminfigyelmeztetést és teendőt jelent, de nem tünteti el a már kiállított számlát vagy annak PDF-jét. Az ilyen NAV-hibát az eCÉG-ben kell rendezni, majd az admin állapotfrissítési műveletével újra ellenőrizni.

### Bizonytalan beküldés, ismétlés és meglévő bizonylat kapcsolása

Időtúllépés vagy szolgáltatáshiba után nem bizonyítható pusztán a hibából, hogy nem készült számla. Az azonos `MENTAL-SUB-<fizetés UUID>` external ID, azonos kérés és azonos kapcsolat védi az ismétlést. A worker legfeljebb öt automatikus POST-kísérletet tesz. A `Retry-After` időtartamot teljes egészében, adatbázisban tárolt, cégenként közös várakozással tartja be. Ha már ismert az eCÉG-számla azonosítója, a további művelet lekérdezés, nem új beküldés.

Bizonytalan eredmény mellett a rendszer tiltja a párhuzamos új számla kézi rögzítését. Ha az automatikus egyeztetés nem lehetséges:

1. Az adminban látható external ID alapján keresd meg a már esetleg elkészült bizonylatot **az eCÉG felületén**. Az API nem támogat ilyen keresést.
2. Ha megtaláltad, a meglévő eCÉG-bizonylat kapcsolására szolgáló űrlapon add meg a 32 karakteres eCÉG-azonosítót és az egyeztetés indoklását. A szerver csak GET-kéréssel ellenőrzi a cég, a környezet, az external ID és az összegek egyezését.
3. Nyisd meg az ellenőrizendő PDF-et. Ellenőrizd a vevőt, szolgáltatást, összegeket, dátumokat és a véglegesítést. Az indoklással végzett külön elfogadás teszi elérhetővé a végleges számlát a szolgáltatónak.

Tervezet, tartalmi eltérés, kézi kapcsolat-helyreállítás vagy éjfélátlépés után a kézi ellenőrzés tartós jelzés. Egy későbbi sikeres GET nem oldja fel önmagában. A tervezet soha nem jelenik meg ügyfélszámlaként.

### Dátumok és éjfél

A havi megjelenés időszakos elszámolású szolgáltatás. Az esedékesség a megfizetett időszak első budapesti napja, az időszak vége a kizáró végidőpont előtti utolsó budapesti nap. A `provider-invoice-policy.cjs` az Áfa tv. 58. § szerinti dátumágakat kezeli; a számlakelte magától az eCÉG-től származik, a kérésben nem írható felül.

Új POST budapesti 23:58–23:59 között rövid halasztást kap. Az egyszer már rögzített kérés változatlan marad. Ha az ismétlés másik napra esne, vagy a hívás közben napváltás történik, automatikus továbblépés helyett kézi dátumellenőrzés szükséges. A rendszer nem készít új external ID-val pótszámlát.

### Cikkmegjelenés és visszatérítés

A cikk díját a külön admin-közzététel előtt fizetik ki. Ezért a feladat `manual_attention / PUBLICATION_ADVANCE_UNSUPPORTED` állapotba kerül; nem küldünk normál végszámlát a fizetés napját teljesítésnek tekintve. Az előleg- és végszámlát a számlázási ügyintéző az eCÉG megfelelő felületén rendezi. A jelenlegi adminnyilvántartás egy eredeti számlát és külön egy jóváíró bizonylatot kezel; teljes előleg/végszámla automatizálásához az eCÉG API és a helyi adatmodell bővítése szükséges. Részletek: [PROVIDER_PUBLICATIONS.md](PROVIDER_PUBLICATIONS.md).

Visszatérítéskor az eredeti számla megmarad, és külön jóváírási feladat keletkezik. A jóváíró vagy sztornó bizonylatot a megfelelő számlázói felületen kell kiállítani, majd az adatait az adminban rögzíteni. A kézi rögzítés nem állít ki bizonylatot és nem küld e-mailt. Feldolgozás alatt álló vagy bizonytalan automatikus beküldéssel nem versenyezhet kézi számlázás.

## Leállítás és kulcscsere

Az admin leállítási művelete megszünteti az új automatikus beküldéseket. A már folyamatban lévő külső kérés eredményét ettől még egyeztetni kell. A `ECEG_INVOICING_ENABLED=false` szerveroldali kapcsoló szintén letiltja az új POST-okat, de a meglévő számlák szükséges állapot-/PDF-lekérdezését és a tárolt PDF-ek letöltését nem szünteti meg.

Kulcs- vagy cégváltás előtt először állítsd le az automatikát, és rendezd a bizonytalan tételeket. Az eCÉG ismétlésvédelme kapcsolatonként érvényes: egy új kulcsra/kapcsolatra átállítva az oldalon a régi függő feladatokat nem szabad újból beküldeni. A rendszer kulcslenyomattal és cégazonosítóval védi ezt, eltéréskor `ECEG_CONNECTION_CHANGED` állapottal leáll. Az új kapcsolat csak új ellenőrzés és aktiválás után, új kezdő időponttól dolgozik. A már titkosítva eltárolt, végleges PDF-ek a jogosult felhasználóknak kulcscsere után is letölthetők.

A `CMS_JWT_SECRET` cseréjéhez külön adatmigráció kell; ezt nem helyettesíti az eCÉG API-kulcs cseréje.

## Technikai határok és ellenőrzések

- Fix HTTPS-végpont, átirányítás nélkül; Bearer-kulcs kizárólag szerveroldali fejlécben.
- JSON/PDF méretkorlát és a választest olvasására is érvényes időkorlát.
- AES-256-GCM-mel védett számlázási pillanatképek, kérések, válaszok és PDF-ek; a PDF-hez tartalmi hash is tartozik.
- Adatbázisos egyedi kulcsok, sorzárak és lejáró foglalások védik a párhuzamos workereket; hálózati hívás nem tart nyitva adatbázis-tranzakciót.
- Adminírásokhoz hitelesítés, CSRF-token és originellenőrzés szükséges; privát válaszokon `no-store` és keresőrobot-kizárás van.
- Az eCÉG csak a szükséges számlázási adatokat és semleges szolgáltatástételt kapja. Kézirat, képek, diagnózis, megkeresés vagy CRM-adat nem kerül a számlakérésbe.

Admin API: `GET /api/admin/provider-invoicing`, illetve a `connection/check`, `activate`, `deactivate`, `jobs/:id/refresh`, `jobs/:id/retry`, `jobs/:id/link`, `jobs/:id/accept` POST-műveletek. Privát PDF: `/api/provider/invoices/:source/:id/pdf`, adminváltozata `/api/admin/provider-invoices/:source/:id/pdf`. A forrás csak `subscription` vagy `publication` lehet.

Helyi egységtesztek:

```bash
node --test scripts/test-eceg-invoices.cjs scripts/test-provider-invoice-policy.cjs scripts/test-invoice-ui.cjs
```

Valódi, izolált PostgreSQL-adatbázissal, kizárólag helyi `test` nevű adatbázis ellen:

```bash
TEST_DATABASE_URL=postgresql://localhost/mentalhu_test node --test scripts/test-provider-invoicing-db.cjs
```

A tesztek helyettesített eCÉG-átjáróval futnak; valódi számlát, kártyaterhelést vagy e-mailt nem indítanak. Lefedik az aktiválási határt, a régi és kézi számlák megőrzését, az üzemeltetőváltást, a párhuzamosságot, változatlan ismétlést, jogosultságokat, visszatérítési versenyhelyzetet, NAV-állapotot, tervezetellenőrzést, éjfélátlépést, kézi GET-alapú összekapcsolást, kulcscserét és többnapos `Retry-After` várakozást. A teljes szerveres `scripts/test-expanded-catalog.cjs` az éles útvonalak bekötését, a migrációt, a hozzáférésvédelmet és a kliensfájlok kiszolgálását is ellenőrzi.

## Források és aktiváláskor ellenőrizendő feltételezés

Az API-kérés és a támogatott műveletek forrása a tulajdonos által 2026. december 3-án átadott **eCÉG Invoice API v1** leírás. Ez nem tartalmaz minden válaszmezőhöz teljes, szó szerinti példát; a konzervatív normalizálás az elérhető eTIX adapter ismert alakjait is kezeli. Ismeretlen vagy egymásnak ellentmondó válasz nem minősül sikernek. Éles hozzáférés nélkül a tényleges vállalati válaszformátum és számlakiállítás nem volt kipróbálható; az első éles kapcsolatellenőrzés és az első jogos havi számla felülvizsgálata ezért az aktiválás része.

A dátumszabály elsődleges jogforrásai:

- [2007. évi CXXVII. törvény, különösen 58–59. §](https://njt.jog.gov.hu/jogszabaly/2007-127-00-00)
- [NAV: A számla, nyugta kibocsátásának alapvető szabályai, 2026](https://nav.gov.hu/pfile/file?path=/ugyfeliranytu/nezzen-utana/inf_fuz/2026/18.-A-szamla-nyugta-kibocsatasanak-alapveto-szabalyai-2026.-03.-02.)
