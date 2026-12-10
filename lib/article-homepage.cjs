'use strict';

// Shares the editorial transaction lock with MCP and approved article imports.
// This only changes placement; it cannot publish or change a reviewed article.
const EDITORIAL_LOCK = 6938036;
const ELIGIBLE = "a.status='published' AND (a.published_at IS NULL OR a.published_at<=now())";

function failure(message, code, status = 400) {
  return Object.assign(new Error(message), {code, status});
}

function homepagePosition(value) {
  if (value === null || value === '') return null;
  if ((typeof value !== 'number' && typeof value !== 'string') || !/^[1-5]$/.test(String(value))) {
    throw failure('A címlapi hely 1 és 5 közötti szám lehet, vagy válaszd az automatikus sorrendet.', 'INVALID_HOMEPAGE_POSITION');
  }
  return Number(value);
}

async function editorialTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [EDITORIAL_LOCK]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

// Call inside editorialTransaction so competing placements remain atomic.
async function setHomepagePosition(client, articleId, value) {
  const position = homepagePosition(value);
  const {rows} = await client.query("SELECT id,status,(published_at IS NULL OR published_at<=now()) AS eligible_date FROM articles WHERE id=$1 FOR UPDATE", [articleId]);
  if (!rows[0]) throw failure('A cikk nem található.', 'ARTICLE_NOT_FOUND', 404);
  if (position !== null && (rows[0].status !== 'published' || !rows[0].eligible_date)) {
    throw failure('Címlapi helyre már publikált cikk rögzíthető. Válaszd a Publikált státuszt, vagy az automatikus sorrendet.', 'HOMEPAGE_REQUIRES_PUBLISHED', 409);
  }
  const previous = await client.query('DELETE FROM article_homepage_positions WHERE article_id=$1 OR position=$2 RETURNING article_id,position', [articleId, position]);
  if (position !== null) {
    await client.query('INSERT INTO article_homepage_positions(position,article_id) VALUES($1,$2)', [position, articleId]);
  }
  const replaced = previous.rows.find(row => String(row.article_id) !== String(articleId));
  return {homepage_position: position, replaced_article_id: replaced?.article_id || null};
}

function orderHomepageArticles(rows, limit = 35) {
  const slots = new Array(5), used = new Set(), recent = [];
  for (const article of rows) {
    const id = String(article.id), position = Number(article.homepage_position);
    if (Number.isInteger(position) && position >= 1 && position <= 5 && !slots[position - 1] && !used.has(id)) {
      slots[position - 1] = article;
      used.add(id);
    } else recent.push(article);
  }
  const uniqueRecent = recent.filter(article => {
    const id = String(article.id);
    if (used.has(id)) return false;
    used.add(id);return true;
  });
  for (let index = 0; index < 5; index++) if (!slots[index]) slots[index] = uniqueRecent.shift();
  return [...slots.filter(Boolean), ...uniqueRecent].slice(0, limit);
}

async function homepageArticles(pool, fields, limit = 35) {
  // Both branches use the same database snapshot. Older pinned stories are
  // fetched even when they are outside the latest 35 published articles.
  const {rows} = await pool.query(`SELECT ${fields},a.homepage_position FROM (
    (SELECT a.*,p.position AS homepage_position FROM articles a
      JOIN article_homepage_positions p ON p.article_id=a.id WHERE ${ELIGIBLE})
    UNION ALL
    (SELECT a.*,NULL::smallint AS homepage_position FROM articles a
      WHERE ${ELIGIBLE} AND NOT EXISTS (SELECT 1 FROM article_homepage_positions p WHERE p.article_id=a.id)
      ORDER BY a.published_at DESC NULLS LAST,a.id DESC LIMIT $1)
  ) a ORDER BY a.published_at DESC NULLS LAST,a.id DESC`, [limit]);
  return orderHomepageArticles(rows, limit);
}

function createArticleHomepageService({pool, auth, accounts, audit = () => {}}) {
  function register(app) {
    app.patch('/api/admin/articles/:id/home-position', auth, async (req, res, next) => {
      res.set('Cache-Control', 'private, no-store');
      try {
        accounts.protect(req);
        if (!req.is('application/json')) throw failure('Érvénytelen kérésformátum.', 'JSON_REQUIRED', 415);
        if (!/^[1-9]\d{0,15}$/.test(String(req.params.id))) throw failure('Érvénytelen cikkazonosító.', 'INVALID_ARTICLE_ID');
        const position = homepagePosition(req.body.homepage_position);
        const result = await editorialTransaction(pool, client => setHomepagePosition(client, req.params.id, position));
        audit('homepage_position', 'article', req.params.id, req.user.email, result);
        res.json({ok:true, article_id:req.params.id, ...result});
      } catch (error) {
        const status=error.status || error.httpStatus;
        if (status >= 400 && status < 500) return res.status(status).json({error:error.code==='FORM_EXPIRED'?'A biztonsági ellenőrzés lejárt. Frissítsd az oldalt, és próbáld újra.':error.code==='ORIGIN_REJECTED'?'A művelet csak a saját adminfelületről indítható.':error.message,code:error.code});
        next(error);
      }
    });
  }
  return {register};
}

module.exports = {homepagePosition, editorialTransaction, setHomepagePosition, orderHomepageArticles, homepageArticles, createArticleHomepageService};
