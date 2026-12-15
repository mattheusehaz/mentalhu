# Natív kutatás-előkészítés (kísérleti fejlesztési ág)

A cél hosszabb távon egy saját szerkesztőségi munkafolyamat a MENTÁL.hu
rendszerében. Ez az első, privát **előkészítő** komponens; nem éles publikáló.
A jelenlegi MCP, közvetlen szerkesztőségi API és jóváhagyott GitHub-import
engedélyezési, feltöltési, revízió- és publikálási követelményei változatlanok.

## Amit ez a változat tud

- Europe PMC MED-rekordok keresése az elmúlt hét nap ténylegesen jelzett
  első megjelenési dátuma alapján, lapozással.
- DOI/PMID, normalizált eredeti cím, meglévő CMS-források, MCP-piszkozatok és
  ismert importazonosítók alapján ismétlésvizsgálat. Saját tartós privát
  várólista, egyedi kulcsok és PostgreSQL advisory lock az egyidejű futások ellen.
- Magyar, strukturált, absztraktalapú cikktervezet az OpenAI Responses API-val.
  Csak nyilvános bibliográfiai adat és absztrakt kerül a modellhez. A modell
  nem kap eszközöket vagy CMS-hozzáférést. A forrást nem tekintjük utasításnak.
- Hivatalos Pexels-keresés, témánként semleges, lehetőleg embereket nem ábrázoló
  fekvő fotójelöltekkel, ellenőrzött URL-szerkezettel, képazonosítóval,
  fotósnévvel és licencforrással. A metaadat önmagában nem vizuális ellenőrzés.
- A tervezetet és képjelölteket együtt, lenyomattal tárolja a
  research_preparation_queue privát táblában. A prepared állapot
  kizárólag technikai előkészítettséget jelent, nem lektorálást vagy jóváhagyást.

A program **nem** ír az articles, media, mcp_article_drafts vagy jóváhagyási
naplók tábláiba, nem hoz létre nyilvános URL-t, nem publikál, és nem küld
üzenetet. Nem indul el automatikusan a webszerverrel.

## Beállítás és próba

A fejlesztési ágon, külön tesztkörnyezetben:

```sh
node --check scripts/research-preparation.cjs
node --test scripts/test-research-preparation.cjs
node scripts/research-preparation.cjs --discover
```

A --discover csak nyilvános forráskeresést végez; nem ír adatbázist, nem hív
fizetős modellt és nem keres Pexels API-val. A lapozási korlát elérését jelzi,
nem ígér teljes lefedettséget.

A privát várólista kipróbálásához a 024-es migrációt futtatni kell a
tesztadatbázison a meglévő migrációs rend szerint. Az üzemeltetési
környezeti változók:

| Változó | Funkció |
| --- | --- |
| MENTAL_RESEARCH_ENABLED | Alapértelmezésben kikapcsolt, csak a true engedélyezi a privát feldolgozást |
| DATABASE_URL / adatbázis TLS | Meglévő adatbázis-beállítás, lehetőleg külön minimális jogosultságú worker-felhasználó |
| OPENAI_API_KEY | Saját API-kulcs, a titkok kezelőjében; a ChatGPT-előfizetés nem helyettesíti |
| MENTAL_RESEARCH_MODEL | Strukturált kimenetet támogató, az adott API-fiókban elérhető modell azonosítója |
| PEXELS_API_KEY | Meglévő, érvényes hivatalos Pexels API-kulcs |

```sh
MENTAL_RESEARCH_ENABLED=true node scripts/research-preparation.cjs --persist
```

A worker alapértelmezés szerint legfeljebb öt új, még feldolgozatlan
rekordot ír meg futásonként. Kulcs hiányában csak a privát kutatáslistát
tölti. Hiba esetén egyértelmű állapotot és hibakódot ment, nem ír
titkokat, teljes kéziratot vagy külső API-válaszokat a futási naplóba.
A needs_review állapotú hibák kezelése egyelőre kézi.

Dokumentáció:
- https://europepmc.org/RestfulWebService
- https://www.pexels.com/api/documentation/
- https://www.pexels.com/license/
- https://developers.openai.com/api/docs/guides/structured-outputs

## Hiányzó éles funkciók és ellenőrzési kapuk

Ez a fejlesztés még nem kész automatikus publikációs rendszer.
Az éles működéshez külön tesztelni kell a forráslekérést, az adatbázist és
a modell pontosságát. Kell a teljes szöveg vagy absztrakt alapján végzett
forrásellenőrzés, visszavonások és helyesbítések követése, tényellenőrzés,
egyedi kép vizuális és jogi megfelelőségének ellenőrzése, valamint a
privát várólista adminfelülete, kötegelt áttekintése és értesítése.
A Pexels API-hozzáférés nem feltételezhető automatikusan.

A meglévő jóváhagyási kapukat tilos megkerülni. A natív előkészítés
nem képez hamis jóváhagyást és nem módosítja a publikáló eszközök
jóváhagyási feltételeit. A további adminisztrációs és üzemeltetési
fejlesztéseket csak külön, dokumentált döntés és ellenőrzés után szabad
élesíteni.
