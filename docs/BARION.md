# MENTÁL.hu szolgáltatói előfizetés és Barion

## Díjmentes induló időszak 2027. március 31-ig

Az adatlapos és a szakértői cikkes megjelenés **2027. március 31. magyar idő szerinti végéig minden szolgáltatónak díjmentes**. A kizáró felső határ `2027-03-31T22:00:00.000Z`, azaz 2027. április 1. 00:00 Europe/Budapest. A korábbi adatlapok már megadott, 2028 végéig tartó díjmentessége megmarad; az általános ajánlat nem hosszabbítja meg az új adatlapokat 2028-ig.

A díjmentes időszakban nincs új Barion-fizetés, újrapróbált fizetésindítás vagy automatikus havi terhelés. A korábbi megújítások leállnak, a fizetési előzmények megmaradnak, az esetleg már elküldött fizetések állapota továbbra is egyeztethető. Az ajánlat végén nincs automatikus díjfizetés: a szolgáltató külön előfizetést indít. A jóváhagyott és hiánytalan új adatlap fizetés nélkül tehető közzé, az új cikkhez pedig külön admin-közzététel szükséges.

Az alábbi rendes díjak az ajánlat lejárta utáni, fizetős megrendelésekre vonatkoznak.

A tagság külön díjas szakértői cikkmegjelenéssel bővült: nettó **10 000 Ft + áfa, bruttó 12 700 Ft / cikk**, havi legfeljebb két megjelenés. A beküldés, szerkesztőségi jóváhagyás, egyszeri fizetés és közzététel részletes működése a [szakembercikkek dokumentációjában](PROVIDER_PUBLICATIONS.md) található. Az eseti cikkfizetéshez a `BARION_RECURRING_ENABLED` kapcsoló nem szükséges; a többi kereskedői és fizetési beállítás ugyanúgy kötelező. A havi tagsághoz továbbra is szükséges az ismétlődő fizetés engedélyezése.

## Üzleti működés

- Egy szolgáltatói adatlap havi díja nettó **5 000 Ft**, áfa **1 350 Ft (27%)**, bruttó **6 350 Ft**, HUF pénznemben.
- Az olvasói regisztráció és az adatlap előkészítése ingyenes. Fizetést csak a megerősített fiókhoz kifejezetten hozzárendelt, szerkesztőségileg elfogadott és hiánytalan szolgáltatói adatlap tulajdonosa indíthat.
- A `024_provider_subscriptions.sql` migráció egyetlen alkalommal pillanatképet készít az akkor `published` állapotú adatlapokról. Ezeknek az adatlapoknak 2028. december 31. magyar idő szerinti végéig jár a díjmentesség. A kizáró felső határ `2028-12-31T23:00:00Z`, azaz 2029. január 1. 00:00 Europe/Budapest.
- A snapshot nem egy e-mail-címhez vagy fiókhoz, hanem az adatlap azonosítójához kapcsolódik. A migráció kézi ismétlése sem ad új adatlapnak díjmentességet. Fiók és meglévő adatlap összerendelését kizárólag az adminisztrátor végezheti ellenőrzés után.
- A díjmentes időszak végén nem kezdődik kártyaterhelés: külön előfizetés és felhatalmazás kell.
- A díjfizetési feltétel a `provider` és `organization` típusokra vonatkozik. A képzés, esemény és médiatartalom típusa változatlan.
- Sikeres első **éles** fizetéskor a rendszer aktiválja és közzéteszi a még mindig jóváhagyott, hiánytalan, saját adatlapot. A későbbi havi fizetés nem tesz újra közzé egy időközben elrejtett vagy moderált adatlapot.
- A megújulás lemondása a további terheléseket állítja le, a már kifizetett időszakot nem rövidíti. A lemondáskor már elindított fizetés eredménye még elszámolható. A fiók és az adatlap adatai a megjelenés lejárta után is megmaradnak.
- A havidíjra adott kifejezett felhatalmazás öt évig érvényes; a konkrét lejárat a megrendelési összegzésben megjelenik. Utána új felhatalmazás szükséges.

## Beállítás a DigitalOcean App Platformon

A titkokat a futó webkomponens környezeti változóihoz kell felvenni. A POS-kulcsot titkosított értékként kell tárolni; ne kerüljön Gitbe, böngészőoldali JavaScriptbe vagy naplóba.

| Változó | Érték / rendeltetés |
| --- | --- |
| `BARION_ENVIRONMENT` | `sandbox` a Barion tesztkörnyezethez; `production` az éles elfogadóhelyhez. Kötelező kifejezetten megadni. |
| `BARION_POS_KEY` | Az adott környezethez tartozó Barion POSKey, titkos környezeti változóként. |
| `BARION_PAYEE_EMAIL` | Ugyanahhoz az elfogadóhelyhez tartozó Barion-pénztárca e-mail-címe. |
| `BARION_PIXEL_ID` | Opcionális felülírás. A tulajdonos által megadott éles, nyilvános azonosító alapértelmezésben `BP-1Hmbn0wbGR-58`; tesztkörnyezethez külön tesztazonosító szükséges. A POSKey továbbra is titkos és külön adat. |
| `BARION_PIXEL_ENVIRONMENT` | A külön megadott Pixel-azonosító környezete: `production` vagy `sandbox`. A fizetéshez a két környezetnek egyeznie kell. |
| `BARION_PIXEL_MODE` | Alapértelmezésben `full`: Base és külön hozzájárulásos Full események. A `base` és `off` kifejezett üzemeltetői felülírás. |
| `BARION_RECURRING_ENABLED` | `true` csak a Barion ismétlődő fizetési jogosultságának engedélyezése után. |
| `BARION_PAYMENTS_ENABLED` | `true` csak az elfogadóhely és az integráció megfelelő beállítása és kipróbálása után. Hiányában a fizetés kikapcsolt állapotú. |
| `MENTAL_PUBLIC_URL` | Éles környezetben `https://mental.hu`. Meghatározza a visszatérési és callback URL-eket. |
| `CMS_JWT_SECRET` | Tartós, erős, titkos érték. A fizetési és számlázási snapshotok titkosításának alapja is ebből származik. Cseréje előtt migrálni kell a titkosított adatokat. |

A kulcs, a környezet és a fogadó e-mail megváltozása után a rendszer a korábbi, bizonytalan fizetéseket nem küldi újra másik elfogadóhelyre. Az érintett megrendelés `MERCHANT_CONFIGURATION_CHANGED` jelzéssel kézi ellenőrzést igényel. A sandbox és production kulcsok különböznek.

Az admin előfizetésoldala csak a konfiguráltság tényét mutatja, titkos értéket nem.

### Az elfogadóhelyen elvégzendő lépések

1. Az üzemeltető, **Technokrats Kft.** saját Barion-üzleti fiókjában létre kell hozni vagy a MENTÁL.hu-hoz kell rendelni az elfogadóhelyet.
2. A fizetési célhoz a havi ismétlődő, fix összegű előfizetést kell feltüntetni, és az ismétlődő fizetést a Barionnal külön engedélyeztetni kell.
3. Az elfogadóhely ellenőrzéséhez elérhető nyilvános oldalak: `/szolgaltatoi-elofizetes`, `/aszf`, `/fizetesi-tajekoztato`, `/fizetesi-adatkezeles`, `/impresszum`. A tényleges checkout belépés után `/fiokom/elofizetes`.
4. A sandbox környezetben tesztelni kell sikeres, megszakított és lejárt fizetést, visszahívást, felhasználói visszatérést, megújulást és lemondást. Tesztfizetés nem hoz létre éles megjelenési jogosultságot és éles számlakészítési feladatot.
5. A Pixel az elfogadási ellenőrzéshez már a fizetési kapcsolók bekapcsolása előtt működik. Az éles POSKey és a fogadó e-mail megadása, valamint a Barion jóváhagyása után lehet bekapcsolni a fizetési kapcsolókat. A 2027. március 31-ig tartó díjmentesség ettől még érvényes; addig új fizetős megrendelés nem indul.

**A kód telepítése önmagában nem aktiválja az éles kártyaelfogadást.** A Barion szerződéses/üzleti jóváhagyása és a saját kulcsok szükségesek. A repository tesztjei hamis átjáróval futnak, nem indítanak valódi terhelést.

## Fizetési és megújulási folyamat

A szerver rögzíti az összeget, a megrendelést, az elfogadott feltételek változatát és teljes szövegét, a számlázási adatokat és az ismétlődő felhatalmazást. A négy nyilatkozat nincs előre elfogadva. Az elfogadott ÁSZF teljes szövege a megrendelési visszaigazolásban is szerepel.

A kezdeményezés a Barion `/v2/Payment/Start` végpontján történik. Az első fizetés `InitiateRecurrence: true`, `RecurrenceType: RecurringPayment` értékű, egyedi `RecurrenceId`-val és `PurchaseInformation.RecurringExpiry` / `RecurringFrequency` adatokkal. A későbbi fizetések ugyanazt a felhatalmazást és az első bankkártyás fizetés eredeti `TraceId` értékét használják. A szóközök és vezető nullák megmaradnak. Későbbi fizetésnél nincs `PurchaseInformation`.

A Barion-pénztárca egyenlegéből történő fizetésnél a Barion nem feltétlenül ad `TraceId` értéket. Ez támogatott. A `FundingSources: ['BankCard']` nem tiltja a Barion-pénztárca használatát. Ha bankkártyás fizetésnél hiányzik a szükséges ismétlődő hitelesítési adat, a már kifizetett hónapot elszámoljuk, további automatikus terhelés nem indul.

A callback egy jelzés. A szerver sem a callbackben, sem a böngésző visszatérési paramétereiben kapott `Succeeded` értéket nem tekinti fizetési bizonyítéknak. Minden sikeres fizetést a Barion v4 állapotvégpontja igazol:

```text
GET /v4/payment/{PaymentId}/paymentstate
x-pos-key: <kizárólag szerveroldali titok>
```

A visszaadott fizetési azonosító, saját megrendelési azonosító, HUF pénznem, 6 350 Ft összeg, a megfelelő tranzakció és a fogadó Barion-pénztárca egyezését is ellenőrizzük. Egyidejű callback, böngésző és worker esetén adatbázisos foglalás biztosítja a fizetési azonosítónként legalább öt másodperces lekérdezési távolságot.

A havi megújulást az alkalmazás szerverén futó, percenként ébredő worker végzi. Több webpéldány esetén sorzárak és egyedi indexek védik az egyszeri végrehajtást. A naptári hónap a kezdőnaphoz igazodik; a 31-i kezdés februárban a hónap utolsó napjára esik, a következő hónapban ismét a 31. napra. Az óraátállítás környékén a rendszer legalább 28 teljes napot hagy a sikeres terhelések között; szükség esetén ennyivel meghosszabbítja a fizetett időszakot.

A kimaradt, 24 óránál régebbi esedékességet a rendszer nem terheli visszamenőleg automatikusan. Értesíti a szolgáltatót, és új, ügyfél által indított fizetést kér. Sikertelen havi fizetés esetén a megújulás leáll; az ismeretlen eredményű hálózati hibákat külön kezeli.

## Dupla terhelés és bizonytalan eredmény

Minden megrendeléshez saját UUID, Barion `PaymentRequestId` és `Idempotency-Key` tartozik. A titkosított, változatlan kérés és az idempotenciakulcs **a hálózati kérés előtt** adatbázisba kerül. Bizonytalan hálózati eredmény esetén ugyanazt a kérést és kulcsot küldjük újra; nem készül új megrendelés. Legfeljebb három ilyen indítási próbálkozás után, illetve 15 percnél régebbi ismeretlen indításnál a fizetés kézi ellenőrzést igényel.

Egy előfizetéshez egyszerre csak egy nyitott/bizonytalan fizetés lehet. A dupla callback nem hosszabbít meg kétszer egy időszakot. A lemondással versenyző sikeres válasz nem kapcsolja vissza a megújulást. A lemondás előtt már elküldött, de válasz nélkül maradt terhelést nem jelöljük egyszerűen sikertelennek: `manual_review` állapotban marad, és blokkolja az újabb fizetést.

Kézi ellenőrzéskor a Barion üzleti felületén a saját megrendelési azonosító alapján kell azonosítani a tranzakciót. Nem szabad az adatbázisban a nyitott fizetést egyszerűen törölni, illetve új fizetést engedni addig, amíg az eredmény nem bizonyított. POS-kulcsot vagy kártyaadatot nem kérünk a felhasználótól.

## Számlázás és visszatérítés

A Barion a fizetést kezeli. A MENTÁL.hu üzemeltetője és számlakibocsátója **Technokrats Kft.**, adószáma **14536472-2-41**. Az elfogadóhelyet és a pénzfogadó Barion-üzleti fiókot ehhez a céghez kell beállítani; a domain átvezetése önmagában nem módosítja a Barion kereskedői szerződését.

Minden sikeres éles terheléshez egyszeri, a fizetéskor rögzített számlázási adatokat tartalmazó számlázási feladat keletkezik. A havi előfizetéshez az eCÉG-integráció állítja ki a számlát, ha a kapcsolat ellenőrzött és az adminban aktiválták. Az aktiválás előtti, tesztkörnyezetben történt, már kézzel számlázott vagy visszatérítéssel érintett tételeket nem számlázza újra automatikusan.

Az eCÉG állapota és a NAV-visszaigazolás külön látható. A kiállított számla PDF-je csak a fizető saját fiókjából vagy az adminból tölthető le. A normál számla és a jóváíró bizonylat külön marad. Az eCÉG API-n nincs számla-e-mail-küldés, sztornó vagy jóváírás; az integráció ilyet nem ígér. Kézi számlázásnál az admin a ténylegesen kiállított bizonylatot és annak HTTPS-hivatkozását rögzíti.

A kapcsolat beállítása, aktiválása, hibakezelése és a cikkdíjak előlegkezelési korlátja: [ECEG.md](ECEG.md).

## Végpontok

| Végpont | Jogosultság / művelet |
| --- | --- |
| `GET /api/provider/subscription` | Belépett tulajdonos: díj, díjmentesség, jogosultság, időszakok és saját fizetései. |
| `POST /api/provider/subscription/checkout` | Belépett tulajdonos, CSRF és origin-ellenőrzés, teljes megrendelési/nyilatkozati adatok. |
| `POST /api/provider/subscription/cancel` | Belépett tulajdonos, CSRF és origin-ellenőrzés. |
| `GET /api/provider/subscription/payments/:paymentId` | Kizárólag saját fizetés, belső vagy Barion-azonosítóval; hitelesített frissítés. |
| `POST /api/barion/callback` | Barion jelzés; azonnali 200 válasz, kizárólag ismert fizetések hitelesített ellenőrzése. |
| `GET /api/admin/provider-subscriptions` | Kizárólag admin: konfiguráció állapota, előfizetések, ellenőrzési/számlázási feladatok. |

A public megjelenési ellenőrzést a `mental_listing_entitled(id)` SQL-függvény adja. Az integráció ezt a katalógusban, az ajánlásokban, az adatlapoknál és a kapcsolódó nyilvános műveleteknél is alkalmazza. A sandbox fizetés nem módosít éles jogosultságot.

## Ellenőrzés

```text
node --test scripts/test-provider-subscriptions.cjs
TEST_DATABASE_URL=<izolált helyi tesztadatbázis> node --test scripts/test-provider-subscriptions-db.cjs
```

A PostgreSQL-teszt külön sémában fut és a végén eltávolítja azt. A teszt ellenőrzi a grandfather-snapshotot, a migráció ismétlését, a tulajdonosi hozzáférést, a CSRF-védelmet, az összeg/pénznem/megrendelés/fogadó fél kötését, az egyidejű fizetéseket és workereket, a callbackhamisítás elutasítását, az ismételt sikeres válaszokat, a lemondási versenyhelyzetet, a megőrzött TraceId-t, az azonos kulccsal ismételt kérést, a sandbox elkülönítését, a számlametadata megjelenését és a visszatérítést. Nincs valódi kártyaterhelés és nincs valódi e-mail-küldés.

## Hivatalos Barion-hivatkozások

- [API-hívások és idempotenciakulcs](https://docs.barion.com/Calling_the_API)
- [Fizetésindítás](https://docs.barion.com/Payment-Start-v2)
- [v4 fizetési állapot](https://docs.barion.com/Payment-PaymentState-v4)
- [Callback működése](https://docs.barion.com/Callback_mechanism)
- [Ismétlődő fizetés és 3D Secure](https://docs.barion.com/Token_payment_3D_Secure)
- [Fizetési tranzakció](https://docs.barion.com/PaymentTransaction)
- [Tranzakció részletes eredménye](https://docs.barion.com/DetailedPaymentTransaction)
- [Fizetési források és Barion-egyenleg](https://docs.barion.com/FundingSources)
- [PurchaseInformation](https://docs.barion.com/PurchaseInformation)

## Adminisztráció és Barion Pixel

Az adminban az **Előfizetések és fizetések** nézet mutatja a beállítások állapotát, az előfizetéseket, fizetéseket és számlázási feladatokat. A `POST /api/admin/provider-subscriptions/link-listing` kifejezett adminműveletként kapcsolhat egy meglévő adatlapot egy aktív, e-mailben megerősített fiókhoz, tulajdonosi ellenőrzés után. A `POST /api/admin/provider-subscriptions/invoices/:id` már ténylegesen kiállított számla vagy jóváíró bizonylat számát és HTTPS-hivatkozását rögzíti; önmagában nem állít ki és nem küld ki számlát. Mindkét írás adminhitelesítést és a fiókrendszer CSRF-/origin-ellenőrzését igényli.

A Base Pixel a szolgáltatói vásárlás teljes oldalkörében szerepel: `/szolgaltatoi-elofizetes`, `/fiokom/elofizetes`, `/fiokom/cikkfizetes`, `/aszf`, `/fizetesi-tajekoztato`, `/fizetesi-adatkezeles`. A Full események külön, visszavonható marketinghozzájárulást igényelnek. A magazin, az egészségügyi témájú adatlapok, a megkeresések, az olvasói fiók, a privát kéziratszerkesztő, az admin és a CRM kizárt. A CSP csak a kereskedelmi oldalakon engedélyezi a `https://pixel.barion.com` szkript-, kép-, kapcsolat- és iframe-forrásait. Ismeretlen paraméterrel vagy érzékeny előzményhivatkozással érkező kérés először tisztított, `no-referrer` átirányítást kap; a kliens további ellenőrzése megelőzi a Pixel inicializálását. A beépítés, az események és az elfogadási ellenőrzés részletei: [BARION_PIXEL.md](BARION_PIXEL.md).
