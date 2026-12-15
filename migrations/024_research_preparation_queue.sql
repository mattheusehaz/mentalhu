-- Private research preparation queue. Not an article or media table.
-- No public routes or publication permissions are attached to this table.
CREATE TABLE IF NOT EXISTS research_preparation_queue (
  source_key TEXT PRIMARY KEY,
  doi TEXT,
  pmid TEXT,
  title_key TEXT NOT NULL UNIQUE,
  evidence JSONB NOT NULL,
  state TEXT NOT NULL DEFAULT 'discovered' CHECK (state IN ('discovered','prepared','needs_review','rejected')),
  package JSONB,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (doi IS NOT NULL OR pmid IS NOT NULL),
  CHECK (state <> 'prepared' OR package IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS research_preparation_doi_unique
  ON research_preparation_queue(doi) WHERE doi IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS research_preparation_pmid_unique
  ON research_preparation_queue(pmid) WHERE pmid IS NOT NULL;
CREATE INDEX IF NOT EXISTS research_preparation_state_created
  ON research_preparation_queue(state,created_at);
