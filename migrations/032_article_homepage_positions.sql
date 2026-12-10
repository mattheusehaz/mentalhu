CREATE TABLE IF NOT EXISTS article_homepage_positions (
  position SMALLINT PRIMARY KEY CHECK (position BETWEEN 1 AND 5),
  article_id BIGINT NOT NULL UNIQUE REFERENCES articles(id) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE article_homepage_positions IS 'Editorial homepage placements: 1 main story, 2–5 Most a magazinban. Publication eligibility is always checked when reading.';
