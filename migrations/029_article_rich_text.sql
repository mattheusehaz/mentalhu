-- Rich introductions coexist with the plain text used by search, cards, SEO,
-- newsletters and existing editorial/MCP clients.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS excerpt_html TEXT NOT NULL DEFAULT '';

CREATE OR REPLACE FUNCTION mental_article_clear_stale_rich_excerpt()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.excerpt IS DISTINCT FROM OLD.excerpt
     AND NEW.excerpt_html IS NOT DISTINCT FROM OLD.excerpt_html THEN
    NEW.excerpt_html := '';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mental_article_clear_stale_rich_excerpt ON articles;
CREATE TRIGGER mental_article_clear_stale_rich_excerpt
BEFORE UPDATE OF excerpt,excerpt_html ON articles
FOR EACH ROW EXECUTE FUNCTION mental_article_clear_stale_rich_excerpt();
