# Base és Full Barion Pixel

## Konfiguráció és működési kör

A MENTÁL.hu tulajdonosa által megadott éles, nyilvános Pixel-azonosító:
**BP-1Hmbn0wbGR-58**. Ez böngészőoldali azonosító, nem fizetési titok.
A POSKey továbbra is kizárólag a szerveren, titkos környezeti változóban kezelhető.

A Base a szolgáltatói megjelenés ajánlati oldalán, a két megrendelési/fizetési
oldalon és a hozzájuk tartozó jogi tájékoztatókban működik. Ez a szolgáltatásokat
értékesítő oldalkör; a mentális egészségi magazin és a privát szakmai tartalom
nem része a Pixel által mért területnek.

A Pixel betöltése független a `BARION_PAYMENTS_ENABLED` kapcsolótól, ezért a
Barion az elfogadóhely jóváhagyása előtt is ellenőrizheti. A nyilvános technikai
állapot a `/api/public/barion-pixel` végponton olvasható; ez fizetési titkot,
személyes adatot vagy felhasználói hozzájárulást nem ad vissza.

Az alapértelmezett mód `full`. A `BARION_PIXEL_ID` felülírhatja az azonosítót;
a `BARION_PIXEL_ENVIRONMENT` jelzi annak környezetét. Teszthez külön sandbox
Pixel szükséges. `NODE_ENV=test` alatt a valódi alapazonosító automatikusan
kikapcsolt, és a frontend a kódba rögzített éles azonosítót csak a `mental.hu`
HTTPS-eredeten engedi betölteni. A `BARION_PIXEL_MODE=base` vagy `off` kifejezett
üzemeltetői felülírás; az elfogadóhely díjcsomagját önmagában nem módosítja.

Ha egy korábbi, hibás formátumú `BARION_PIXEL_ID` maradt az éles környezetben,
a nyilvános Pixel az itt rögzített tulajdonosi azonosítóra tér vissza. Ez csak
production Pixel-környezetben, a `mental.hu` HTTPS-hostkorlátozásával történik;
tesztfuttatásban és sandbox Pixel-környezetben nincs ilyen helyreállítás. A
nyilvános állapot `source` és `invalid_override` mezője jelzi ezt, a hibás értéket
nem közli. A fizetés aktiválása továbbra is tiltott hibás környezeti felülírás
esetén: a tényleges fizetési indulás előtt a `BARION_PIXEL_ID` változót a helyes
`BP-1Hmbn0wbGR-58` értékre kell javítani, vagy az elavult felülírást törölni kell.

## Hozzájárulás

A marketingmérés alapállapotban kikapcsolt. Az azonos hangsúlyú engedélyező és
elutasító gomb külön döntést kér; a megrendelési checkboxok nem helyettesítik.
A látogató a Sütibeállítások gombbal és a lábléc azonos hivatkozásával bármikor
visszatérhet a választáshoz. A döntés 30 napig érvényes, azután új elfogadás kell.

A kliens a dokumentált `grantConsent` és `rejectConsent` eseményt használja.
Érvénytelen vagy lejárt helyi döntésnél a korábbi Barion-marketinghozzájárulási
sütit még a külső SDK betöltése előtt törli. A csalásmegelőzési sütik megmaradnak.
A visszavonás leállítja a további Full eseményeket, megszakítja a folyamatban lévő
azonosítási lekérést, és törli a még el nem küldött marketinghívásokat.

A bejelentkezett, megerősített szolgáltató e-mail-címének kisbetűs, tisztított
változatából a böngésző SHA-1 lenyomatot képez, és csak hozzájárulás mellett adja
át a `setEncryptedEmail` hívásnak. A digest személyhez kapcsolható adat; nem
kezeljük anonim adatként. Olvasói, hírlevél- vagy kéziratadatból nincs azonosítás.

## Események

| Esemény | Valódi kiváltó ok |
| --- | --- |
| `contentView` | Az aktuális általános szolgáltatásajánlat megtekintése, `Product` típussal és a tényleges megjelenített árral. |
| `addToCart`, `initiateCheckout` | Érvényes és jogosult fizetős megrendelési űrlap elküldése. |
| `initiatePurchase` | A szerver által létrehozott fizetés átjáró-URL-jére induló átirányítás, illetve ugyanazon függő fizetés folytatása. |
| `purchase` | A jelenlegi fizetés szerver által ellenőrzött végleges eredménye. Siker: `step: 3`; hiba vagy lejárat: `step: -1`. |

A két termék állandó azonosítója `MENTAL_PROVIDER_MONTH` és
`MENTAL_EXPERT_ARTICLE`. A fizetős bruttó összegek 6350, illetve 12700 HUF.
A Full payload rögzített termékmegnevezést, mennyiséget, árat, pénznemet és
szükség esetén a saját megrendelés `orderNumber` azonosítóját tartalmazza.
Kéziratcím, egészségügyi téma, szolgáltatóprofil, számlázási cím vagy teljes
API-válasz nem kerül bele.

A díjmentes ajánlat megtekintése 0 Ft-tal szerepel. A Pixel nem indít fizetést,
és a 2027. március 31-ig tartó általános díjmentességet nem módosítja.
A díjmentes megjelenés, előzménylista kirajzolása, automatikus havi megújulás
és visszatérítés nem hoz létre új böngészős vásárlási eseményt.
A duplikált fizetési eredmények ellen korlátozott, 30 napos helyi lista véd.
Tiltott vagy hibás Pixel esetén a megrendelés működik; a fizetési átirányítást
a mérés legfeljebb 250 ms-ig késleltetheti.

## Ellenőrzés és Barion-jóváhagyás

A tesztek az eseményeket ellenőrzött helyettesítő SDK-val fogják fel, így nem
küldenek fiktív megrendelést a Barionnak. A böngészős teszt csak a távoli CI-ben
fut. Valódi fizetés, e-mail vagy számla nem keletkezik.

```sh
node --test scripts/test-barion-pixel.cjs scripts/test-barion-pixel-server.cjs
```

A Barionnak a szolgáltatói értékesítési folyamatot kell bemutatni. Az általános
díjmentes időszakban a tényleges fizetős űrlap nem rendelhető meg; a fizetési
események ellenőrzésekor ezt és a tesztkörnyezetet külön jelezni kell. Az éles
terhelés vagy a díjmentesség feloldása nem része a Pixel-ellenőrzésnek.

Az elfogadóhely és a kedvezményes Full Pixel-csomag végleges jóváhagyását a
Barion végzi. A kód telepítése és a saját tesztek sikere nem helyettesíti ezt.

Elsődleges dokumentáció:

- [Base beépítése](https://docs.barion.com/Implementing_the_Base_Barion_Pixel)
- [Full követelmények](https://docs.barion.com/Implementing_the_Full_Barion_Pixel)
- [Események és azonosítás](https://docs.barion.com/Barion_Pixel_API_reference)
- [Hozzájárulás és sütik](https://docs.barion.com/Barion-Pixel-hozzajarulaskezelesi_kovetelmenyek)
