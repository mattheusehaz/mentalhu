'use strict';

const operator = require('./operator.cjs');

const PUBLICATION_TERMS_VERSION = 'provider-publications-20261203-technokrats-v2';

function publicationBenefit() {
  return '<section class="subscription-panel subscription-publication-benefit" id="szakember-cikkek">'
    +'<div><p class="subscription-kicker">A szakembertagság további előnye</p><h2>Publikálj szakértőként a MENTÁL.hu-n</h2>'
    +'<p>A <strong>30 000 Ft + áfa</strong> normál megjelenési díj helyett tagként <strong>10 000 Ft + áfa / cikk</strong> díjért küldhetsz be szakmai írást. A kedvezmény a 2028 végéig díjmentes megjelenésre jogosult szakembereknek is jár.</p>'
    +'<p class="subscription-gross">Kedvezményes eseti díj: <strong>12 700 Ft bruttó / cikk</strong>. A publikálás díja a tagsági havidíjon felül, külön fizetendő.</p></div>'
    +'<div><ul><li>Naptári hónaponként legfeljebb 2 cikk</li><li>Legfeljebb 5 000 karakter, szóközökkel, a címmel és bevezetővel együtt</li><li>Legfeljebb 3 kép, a nyitóképet is beleértve</li><li>Szerkesztőségi elbírálás, majd egyszeri Barion-fizetés és közzététel</li></ul>'
    +'<a class="subscription-button subscription-button-primary" href="/fiokom/cikkek" rel="noreferrer">Szakmai cikk beküldése</a>'
    +'<p class="subscription-hint">A beküldés önmagában díjmentes. Csak az elfogadott cikk fizethető ki; a közzététel szerkesztőségi jóváhagyáshoz kötött.</p></div></section>';
}

function publicationTerms() {
  return '<section id="szakember-publikacio"><h2>10. Kedvezményes szakértői cikkmegjelenés</h2>'
    +'<p>Az aktív szolgáltatói megjelenési jogosultsággal rendelkező szakember vagy szervezet a tagsághoz kapcsolódóan, külön eseti megrendeléssel szakmai cikket jelentethet meg. A kedvezmény a már meglévő adatlapok 2028. december 31-ig tartó díjmentes jogosultsága alatt is igénybe vehető, a fiókhoz igazoltan hozzárendelt, szerkesztőségileg elfogadott adatlap alapján.</p>'
    +'<p>A normál megjelenési díj <strong>30 000 Ft + 27% áfa, bruttó 38 100 Ft</strong>. A tagsági kedvezményes díj <strong>10 000 Ft + 2 700 Ft áfa, összesen 12 700 Ft cikkenként</strong>. A kedvezményes cikkdíj a havi megjelenési előfizetés díján felül fizetendő; a havi díj nem tartalmaz ingyenes cikkmegjelenést. A cikkdíj egyszeri fizetés, új előfizetést vagy ismétlődő terhelési felhatalmazást nem hoz létre.</p>'
    +'<h3>Terjedelem, képek és havi keret</h3><p>Egy cikk címe, bevezetője és törzsszövege együttesen legfeljebb <strong>5 000 karakter</strong> lehet, szóközökkel együtt. Legfeljebb <strong>3 kép</strong> tölthető fel, a nyitóképet is beleszámítva; képenként legfeljebb 5 MB, JPG, PNG vagy WebP formátumban. A képhez rövid leírás, képaláírás és a forrás vagy jogosult megjelölése adható meg.</p>'
    +'<p>Egy tagsághoz naptári hónaponként, magyarországi idő szerint legfeljebb <strong>2 kedvezményes cikkmegjelenés</strong> tartozik. A fel nem használt helyek nem halmozódnak. Az elbírálásra beküldött, elfogadott, fizetés alatt álló vagy már kifizetett, még meg nem jelent anyagok helyet foglalnak; a foglalás a következő hónapban is megmarad, amíg az ügyük le nem zárul. Az elutasított vagy fizetés előtt visszavont anyag foglalása felszabadul. A már megjelent cikk későbbi elrejtése vagy visszatérítése nem állítja vissza a felhasznált havi helyet. A fennmaradó keretet és foglalásokat a fiók mutatja.</p>'
    +'<h3>Beküldés, elbírálás és eseti megrendelés</h3><p>A szerző a <a href="/fiokom/cikkek" rel="noreferrer">Fiókom / Szakmai cikkeim</a> oldalon menthet piszkozatot, tölthet fel képeket és küldhet be anyagot. A piszkozatok és képek a nyilvános közzétételig csak a beküldő és a jogosult szerkesztők számára érhetők el. A szerkesztőség az anyagot elfogadhatja, indoklással javításra visszaküldheti vagy elutasíthatja. A beküldés és az elbírálás önmagában nem keletkeztet fizetési kötelezettséget.</p>'
    +'<p>Fizetés csak a kifejezetten elfogadott szöveg- és képváltozatra indítható. A megrendelő ellenőrzi a számlázási adatokat és az egyszeri bruttó 12 700 Ft-os díjat, külön nyilatkozik a feltételek elfogadásáról, az adatkezelési tájékoztató megismeréséről, a teljesítés megkezdéséről és a felhasználási jogosultságról. A fizetési kötelezettséget egyértelműen jelző gombbal rendeli meg a megjelenést, majd a Barion felületén fizet.</p>'
    +'<p>A Barion által hitelesen visszaigazolt sikeres éles fizetés után a cikk szerkesztőségi közzétételre vár; a fizetési visszatérés önmagában nem jelent nyilvános megjelenést. A közzététel külön adminisztrátori művelet. A kedvezmény feltétele az aktív tagság a megrendeléskor; a már jóváhagyott és kifizetett cikk teljesítésére vonatkozó igény pusztán a tagság későbbi lejártával nem szűnik meg. Az anyag fizetett szakértői megjelenésként, a szerző megjelölésével jelenik meg.</p>'
    +'<h3>Szerzői és személyiségi jogok, elszámolás</h3><p>A beküldő kijelenti, hogy a szöveg és valamennyi kép közzétételéhez szükséges jogokkal, illetve engedélyekkel rendelkezik, a forrásmegjelölés pontos, és harmadik személy jogait nem sérti. Különösen nem küldhet be azonosítható ügyfélről vagy páciensről személyes vagy egészségügyi adatot a megfelelő jogalap és engedély nélkül. A beküldő a jóváhagyott anyag MENTÁL.hu-n való megjelenítéséhez és az ehhez szükséges technikai formázásához nem kizárólagos felhasználási engedélyt ad; a szerzői jog tulajdonjoga nem kerül át az üzemeltetőre.</p>'
    +'<p>Az üzemeltető jogellenes, megtévesztő, szakmailag megalapozatlan vagy az oldal témájához nem illeszkedő anyagot elutasíthat, illetve már megjelent anyagot indokolt esetben elrejthet. A fizetés nem garantál olvasottságot, ügyfélszerzést, meghatározott találati sorrendet vagy címlapi kiemelést. A kifizetett szolgáltatás elmaradásával, hibás teljesítésével vagy visszatérítésével kapcsolatos igény az <a href="mailto:'+operator.supportEmail+'">'+operator.supportEmail+'</a> címen rendezhető. A számlázásra, panaszkezelésre és az indokolt visszatérítésre a jelen ÁSZF kapcsolódó pontjai vonatkoznak.</p></section>';
}

function publicationPaymentInfo() {
  return '<section id="eseti-cikkfizetes"><h2>Szakértői cikk: egyszeri 12 700 Ft</h2>'
    +'<p>A szakembertagsághoz tartozó kedvezményes publikálás cikkenként <strong>10 000 Ft + 27% áfa, összesen 12 700 Ft</strong>, a havi előfizetési díjon felül. A normál díj 30 000 Ft + áfa. A havi keret legfeljebb 2 cikk; egy cikk maximum 5 000 karakter és 3 kép.</p>'
    +'<p>Először a <a href="/fiokom/cikkek" rel="noreferrer">Szakmai cikkeim</a> oldalon küldd be az anyagot. Szerkesztőségi elfogadás után külön fizetési oldalon rendelheted meg és fizetheted ki a megjelenést. A cikkdíj egyszeri Barion-fizetés: a havi tagság felhatalmazásából nem vonjuk le, és nem indít új automatikus terhelést.</p>'
    +'<p>A sikeres fizetést a szerver a Bariontól ellenőrzi, és számlázási feladat készül. A kifizetett, jóváhagyott anyagot az admin teszi közzé. Elutasított kéziratért nem kérünk fizetést. Függőben lévő eredménynél a meglévő tranzakció állapotát ellenőrizd a fiókban; a kifizetett cikket nem kell még egyszer megrendelni.</p></section>';
}

function publicationPrivacyNotice() {
  return '<section id="cikkbekuldes-adatkezeles"><h2>Szakértői cikkek beküldése</h2>'
    +'<p>A cikk címe, bevezetője, szövege, kategóriája, képei és azok leírásai, a szerző fiók- és adatlapazonosítója, valamint az elbírálás, jóváhagyás, fizetés és közzététel adatai a megjelenési szerződés előkészítését és teljesítését szolgálják. A beküldés és az elbírálás kezelése a GDPR 6. cikk (1) b) pontja alapján történik; a számviteli adatokra a jogi kötelezettség szerinti megőrzés vonatkozik.</p>'
    +'<p>A még nem publikált anyagot és képeit a beküldő és a feladatuk szerint jogosult szerkesztők érhetik el. Közzétételkor a jóváhagyott tartalom, képek és szerzőnév nyilvánossá válik. A nem nyilvános kéziratok megőrzésére, hozzáférésére vagy törlésére vonatkozó kérelmet az adatkezelő kapcsolattartási címén lehet jelezni; a szerződéses és számviteli bizonyítékok kötelező megőrzését ez nem érinti.</p>'
    +'<p>A privát cikkbeküldő, szerkesztő, előnézeti és képfeltöltési felületeken nem töltünk be Barion Pixelt. Az egyszeri fizetés külön oldalon, a kézirat tartalmának megjelenítése nélkül történik. A cikk címét, szövegét, képeit és a szerkesztői megjegyzéseket fizetési kérésben nem továbbítjuk a Barionnak; a tranzakció azonosítóját, a fizető e-mail-címét, az összeget és az általános szolgáltatásmegnevezést használjuk.</p></section>';
}

module.exports={PUBLICATION_TERMS_VERSION,publicationBenefit,publicationTerms,publicationPaymentInfo,publicationPrivacyNotice};
