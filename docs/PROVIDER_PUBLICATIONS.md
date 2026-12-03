# Szakembertagsághoz kapcsolódó cikkmegjelenés

## Mindenkinek díjmentes 2027. március 31-ig

A szakértői cikkmegjelenés az adatlapos megjelenéssel együtt **2027. március 31. magyar idő szerinti végéig minden jogosult szolgáltatónak díjmentes**. A havi két cikk, az 5 000 karakter és a legfeljebb három kép korlátja, a fiók és adatlap ellenőrzése, valamint a szerkesztői jóváhagyás továbbra is kötelező. Bankkártyát vagy számlázási adatot a díjmentes publikáláshoz nem kérünk.

A szerző beküldi a kéziratot, az admin elfogadja az adott változatot, majd külön közzéteszi. A díjmentes megjelenési jogosultság csak az első tényleges közzétételkor rögzül az elfogadott változathoz; nem készül szintetikus fizetés vagy nullás számla. A nyilvános jelölés ilyenkor „Szakértői megjelenés”, és a cikk közli, hogy a díjmentes induló időszakban jelent meg.

A kizáró határ `2027-03-31T22:00:00.000Z` (április 1. 00:00 Europe/Budapest). A határig csupán elfogadott, de még meg nem jelent kézirat később már a rendes fizetős folyamat szerint jelenhet meg. A már díjmentesen megjelent cikk megmarad, és elrejtés utáni visszaállítása nem új fizetős megrendelés. Utólagos terhelés vagy automatikus előfizetés nem keletkezik. A korábbi szolgáltatói adatlapok 2028 végéig szóló díjmentessége az adatlapra vonatkozik; a cikkek általános díjmentes időszakát nem hosszabbítja meg.

Az alábbi díjas folyamat az ajánlat lejárta utáni új megjelenésekre és a már meglévő fizetési előzményekre vonatkozik.

## Díj és jogosultság

A szakember vagy szervezet a tagsági havidíjon felül, külön eseti megrendeléssel publikálhat. A normál referenciaár 30 000 Ft + 27% áfa (38 100 Ft bruttó), a tagsági ár 10 000 Ft + 2 700 Ft áfa (12 700 Ft bruttó) cikkenként. Normáláras vásárlási folyamat nincs: ez a funkció az aktív tagok kedvezménye.

A kedvezményhez megerősített, engedélyezett fiók, kifejezetten hozzárendelt és szerkesztőségileg elfogadott szolgáltatói adatlap, valamint aktív éles megjelenési jogosultság kell. A korábbi adatlapok 2028 végéig szóló díjmentessége ugyanúgy jogosít a kedvezményre. Teszt-előfizetés nem hoz létre éles tagsági kedvezményt. A már jóváhagyott és kifizetett cikk megjelenési jogosultságát önmagában a tagság későbbi lejárta nem szünteti meg.

## Szerzői és adminisztrátori folyamat

1. A szerző a `/fiokom/cikkek` oldalon piszkozatot készít, képeket tölt fel, majd beküldi az anyagot.
2. Az admin **Tagi cikkbeküldések** nézetében előnézetet nyit, és az adott változatot elfogadja, indoklással javításra visszaküldi vagy elutasítja.
3. Az elfogadott anyag szerzője a `/fiokom/cikkfizetes?id=<UUID>` oldalon megrendeli az egyszeri megjelenést, megadja számlázási adatait és a Barionnál fizet.
4. A hitelesen visszaigazolt éles fizetés után a cikk **közzétételre vár**. Az admin külön **Közzététel** művelete hozza létre a magazincikket.
5. A cikk a meglévő magazinban és a főoldali cikkfolyamban jelenik meg, `provider_publication` eredettel és fizetett szakértői megjelenés jelöléssel.

A szerkesztői jóváhagyás, a fizetés és a képek ugyanahhoz a változathoz tartoznak. A szerző elfogadás vagy fizetés után nem írhatja át a megjelenésre váró anyagot. Előzetes javításhoz vissza kell küldeni az anyagot szerkesztésre, majd újra elbírálni.

A már publikált anyag elrejthető és ugyanabban a megrendelésben visszatehető. Ekkor a CMS-cikk azonosítója és eredeti megjelenési ideje megmarad. A hagyományos CMS-cikkszerkesztő és az általános MCP-publikálás nem kerülheti meg a szakembercikk saját folyamatát.

## Korlátok és havi keret

- A cím, bevezető és törzsszöveg együttesen legfeljebb 5 000 Unicode-karakter, szóközökkel együtt. A szerver és az adatbázis is ellenőrzi a korlátot.
- Legfeljebb három kép, a nyitóképpel együtt; képenként legfeljebb 5 MiB, JPEG, PNG vagy WebP. A fájl tartalmát is ellenőrizzük, nem csak a böngésző által küldött MIME-típust.
- A képaláírások, alternatív szövegek és források külön rövid mezők. A beküldéshez és megrendeléshez felhasználási jogosultsági nyilatkozat kell.
- Legfeljebb két tényleges megjelenés naptári hónaponként, `Europe/Budapest` idő szerint.
- A folyamatban lévő beküldések és ki nem teljesített, elfogadott/kifizetett anyagok helyet foglalnak. A foglalások hónapváltáskor megmaradnak, az elutasított vagy fizetés előtt visszavont anyag helye felszabadul.
- A tényleges megjelenés elrejtés vagy későbbi visszatérítés után is beleszámít az eredeti hónap keretébe. Ugyanannak a cikknek az újbóli láthatóvá tétele nem új publikáció.

## Fizetés, számlázás és visszatérítés

Ugyanaz a Barion-elfogadóhely használható, mint a tagsághoz, de a cikkdíj `Immediate` egyszeri fizetés. Nem kér és nem használ ismétlődő terhelési felhatalmazást. Az egyszeri fizetés készültségét a `BARION_PAYMENTS_ENABLED`, a környezet, POSKey, fogadó e-mail, Pixel ID és élesben a tartós `CMS_JWT_SECRET` határozza meg; nem függ a `BARION_RECURRING_ENABLED` kapcsolótól. A meglévő havi tagság továbbra is igényli az ismétlődő fizetés külön engedélyét.

A callback címe `/api/barion/publications/callback`, a böngésző a külön cikkfizetési oldalra tér vissza. A callback önmagában nem igazol fizetést: a szerver ellenőrzi a Bariontól lekérdezett azonosítót, megrendelést, tranzakciót, 12 700 Ft-os összeget, HUF pénznemet és fogadó kereskedőt. A kezdeményezés azonos idempotenciakulccsal és eltárolt kéréssel ismételhető. Ismeretlen eredmény mellett nem indítható új, párhuzamos fizetés.

Minden sikeres éles cikkfizetéshez külön számlázási feladat keletkezik. A számlázókapcsolat közös az előfizetésekével, de a cikk díját a közzététel előtt fizetik ki. Az eCÉG v1 API nem támogat előleg-/végszámlát, ezért az ilyen tétel `manual_attention / PUBLICATION_ADVANCE_UNSUPPORTED` állapottal kerül az adminba; a rendszer nem küld helyette valótlan teljesítési dátumú normál számlát. A számlázási ügyintéző az előleget és a teljesítést megfelelő bizonylatokkal rendezi, majd a nyilvántartásban rögzíti az elkészült bizonylatokat. A jelenlegi adminrögzítés egy eredeti számla és egy jóváíró bizonylat kezelését támogatja; előleg/végszámla automatizálásához külön API- és adatmodellbővítés szükséges. A rögzítés önmagában nem állít ki és nem küld ki számlát. Visszatérítéskor a jóváíró bizonylat az eredeti számla mellett, külön adatokkal jelenik meg. Részletek: [ECEG.md](ECEG.md).

Visszatérítést a jogosult üzemeltető a Barionban kezdeményezhet. Teljes visszatérítés lezárja az érintett megrendelés megjelenési jogosultságát és elrejti a hozzá tartozó publikált anyagot; részleges visszatérítésnél a megjelenési jog és a jóváírási feladat külön kezelendő. Bizonytalan vagy kézi ellenőrzést igénylő fizetést nem szabad adatbázisból törölni és újra megterhelni.

## Adatvédelem és tárolás

A `025_provider_publications.sql` migráció külön kézirat-, kép-, fizetés-, számla-, esemény- és értesítési nyilvántartást hoz létre. A képek bájtjai a privát beküldési táblában vannak; csak a publikálási tranzakció másolja őket a CMS médiatárolójába. Ezt követően a meglévő publikációt követő médiavédelem érvényesül.

A korábban nyilvánosan megjelent képek böngésző- vagy CDN-példánya az egyórás gyorsítótárazási idő végéig elérhető maradhat elrejtés után. A szerver új kérései már a cikk aktuális publikációs állapotát ellenőrzik. Ez a korlát a még soha nem publikált privát képekre nem vonatkozik.

A beküldő és előnézeti oldal nem tölt be Barion Pixelt. A külön fizetési oldal csak árat, semleges megrendelésazonosítót és a szükséges számlázási/fizetési felületet jelenít meg; a kézirat címe, szövege és képei nem kerülnek erre az oldalra és a Barion fizetésindítási kérésébe. Az URL csak átlátszatlan UUID-t és fizetési azonosítót enged a Pixel mellett.

A szerver műveletenként vizsgálja a tulajdonost, az adminjogosultságot és az eredeti oldalról érkező, CSRF-tokenes kérést. A fizetési kérés és számlázási adatok titkosítása a tartós szervertitokból származó külön kulccsal történik. A szervertitok cseréje előtt a titkosított adatokat migrálni kell.

## Ellenőrzés

Az új egység-, megjelenítési és izolált PostgreSQL/HTTP-tesztek a `scripts/test-provider-publications*.cjs`, `scripts/test-provider-publication-views.cjs` és `scripts/test-publication-integration.cjs` fájlokban találhatók. A DB-tesztek kizárólag helyi, `test` nevű PostgreSQL-adatbázist fogadnak el; minden próbához saját séma és hamis fizetési átjáró tartozik. Nem indítanak valódi kártyaterhelést vagy valódi e-mailt.

Az éles Barion elfogadóhely beállítása és jóváhagyása továbbra is külön lépés; lásd [BARION.md](BARION.md).
