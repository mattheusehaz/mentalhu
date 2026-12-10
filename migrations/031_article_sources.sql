-- The registry is editorial configuration. It does not crawl external URLs.
CREATE TABLE IF NOT EXISTS article_sources (
 id BIGSERIAL PRIMARY KEY,
 name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
 url TEXT NOT NULL UNIQUE CHECK (length(url) BETWEEN 8 AND 2048),
 source_type TEXT NOT NULL DEFAULT 'other' CHECK (source_type IN ('database','journal','institution','news','other')),
 description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1500),
 admin_notes TEXT NOT NULL DEFAULT '' CHECK (length(admin_notes) <= 4000),
 enabled BOOLEAN NOT NULL DEFAULT true,
 priority INTEGER NOT NULL DEFAULT 50 CHECK (priority BETWEEN 1 AND 100),
 origin TEXT NOT NULL DEFAULT 'admin' CHECK (origin IN ('admin','research_watcher')),
 origin_reference TEXT NOT NULL DEFAULT '' CHECK (length(origin_reference) <= 200),
 seed_key TEXT UNIQUE,
 revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS article_sources_active_order ON article_sources(enabled,priority,name,id);

-- These are the three explicitly named sources in the saved MENTÁL.hu watcher
-- prompt inspected on 2026-12-10. Do not overwrite subsequent editorial edits.
INSERT INTO article_sources(name,url,source_type,description,admin_notes,priority,origin,origin_reference,seed_key) VALUES
 ('PubMed','https://pubmed.ncbi.nlm.nih.gov/','database',
  'Orvosi és élettudományi szakirodalmi adatbázis. Mentális egészséggel, pszichológiával és pszichiátriával kapcsolatos eredeti kutatások kereséséhez.',
  'A kutatásfigyelő mentett beállításában név szerint szereplő forrás. Ellenőrzés: 2026. december 10. A központi eredményeket az eredeti közleményben kell ellenőrizni; a PMID segíti az ismétlések szűrését.',
  10,'research_watcher','Automation_10d7a0bd1c808191890210213531e7ca','watcher-pubmed'),
 ('Europe PMC','https://europepmc.org/','database',
  'Élettudományi kutatások keresője és hozzáférhető teljes szövegek gyűjteménye. Az eredeti közlemény, DOI/PMID és a publikálási adatok ellenőrzéséhez.',
  'A kutatásfigyelő mentett beállításában név szerint szereplő forrás. Ellenőrzés: 2026. december 10. A preprintek lektoráltságát külön ellenőrizni kell.',
  20,'research_watcher','Automation_10d7a0bd1c808191890210213531e7ca','watcher-europe-pmc'),
 ('NIMH – kutatási hírek','https://www.nimh.nih.gov/news','institution',
  'Az amerikai National Institute of Mental Health hivatalos kutatási hírei. Témafelfedezésre; a központi állításokat az eredeti tudományos közleményhez kell visszavezetni.',
  'A kutatásfigyelő mentett beállításában név szerint szereplő forrás. Ellenőrzés: 2026. december 10. A sajtóközlemény kiindulópont, önmagában nem helyettesíti a tanulmányt.',
  30,'research_watcher','Automation_10d7a0bd1c808191890210213531e7ca','watcher-nimh')
ON CONFLICT DO NOTHING;
