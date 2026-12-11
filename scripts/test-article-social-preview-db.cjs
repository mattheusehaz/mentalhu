'use strict';

// Exercise the real public article and image routes with isolated PostgreSQL.
// No account, payment, invoice or newsletter workers are started by this fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const sharp = require('sharp');
const {Parser} = require('htmlparser2');
const {Pool} = require('pg');
const {createArticleService} = require('../lib/public-articles.cjs');
const {createArticleSocialImageService, articleSocialImage} = require('../lib/article-social-images.cjs');
const {HOME_DESCRIPTION} = require('../lib/site-metadata.cjs');

const root = path.resolve(__dirname, '..');
const facebookAgent = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

function parseHead(html) {
  const tags = new Map(), links = [];
  let inHead = false;
  const parser = new Parser({
    onopentag(name, attributes) {
      if (name === 'head') inHead = true;
      if (!inHead) return;
      if (name === 'meta') {
        const key = attributes.property || attributes.name;
        if (key) tags.set(key, [...(tags.get(key) || []), attributes.content || '']);
      }
      if (name === 'link' && attributes.rel === 'canonical') links.push(attributes.href);
    },
    onclosetag(name) { if (name === 'head') inHead = false; }
  }, {decodeEntities: true});
  parser.end(html);
  return {
    tags, links,
    one(key) { const values = tags.get(key) || []; assert.equal(values.length, 1, 'Exactly one ' + key); return values[0]; }
  };
}

async function fixture() {
  const database = new URL(process.env.TEST_DATABASE_URL || 'http://invalid');
  assert(['postgres:', 'postgresql:'].includes(database.protocol)
    && ['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname)
    && /test/i.test(database.pathname), 'Disposable loopback test database required');
  for (const key of ['options', 'ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert']) database.searchParams.delete(key);
  const schema = 'article_social_' + crypto.randomBytes(8).toString('hex');
  const control = new Pool({connectionString: database.toString(), ssl: false});
  const db = new Pool({connectionString: database.toString(), ssl: false, options: '-c search_path=' + schema});
  const dbState = {ready: true}, errors = [];
  let server, created = false;
  async function close() {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await db.end();
    if (created) await control.query('DROP SCHEMA ' + schema + ' CASCADE');
    await control.end();
  }
  try {
    await control.query('CREATE SCHEMA ' + schema); created = true;
    for (const name of [
      '001_init.sql', '002_directory.sql', '009_articles_editorial.sql', '014_mcp_media.sql',
      '016_provider_accounts.sql', '018_provider_listing_owners.sql', '024_provider_subscriptions.sql',
      '025_provider_publications.sql', '027_provider_free_launch.sql', '029_article_rich_text.sql',
      '032_article_homepage_positions.sql'
    ]) await db.query(fs.readFileSync(path.join(root, 'migrations', name), 'utf8'));
    const app = express();
    app.use(helmet()); app.use(cookieParser()); app.use(express.json());
    createArticleSocialImageService({pool: db, dbState, root}).register(app);
    createArticleService({pool: db, dbState, cleanHtml: value => value}).register(app);
    app.use((error, _req, res, _next) => { errors.push(error.message); res.status(500).end(); });
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const base = 'http://127.0.0.1:' + server.address().port;
    async function request(url, options = {}) {
      const local = url.startsWith('https://mental.hu/') ? new URL(url).pathname + new URL(url).search : url;
      assert(local.startsWith('/') && !local.startsWith('//'), 'Only local fixture requests');
      return fetch(base + local, {redirect: 'manual', signal: AbortSignal.timeout(15000), ...options,
        headers: {'User-Agent': facebookAgent, ...options.headers}});
    }
    async function media(data, mimeType, name) {
      const metadata = await sharp(data).metadata().catch(() => ({}));
      return (await db.query('INSERT INTO media(filename,mime_type,data,width,height,mcp_managed) VALUES($1,$2,$3,$4,$5,true) RETURNING *',
        [name, mimeType, data, metadata.width || null, metadata.height || null])).rows[0];
    }
    async function article(slug, {imageId = null, imagePath = '', status = 'published', future = false, origin = 'cms'} = {}) {
      return (await db.query(`INSERT INTO articles(slug,title,category,excerpt,excerpt_html,content_html,status,published_at,hero_image_id,hero_image_path,hero_image_alt,seo_description,publication_origin)
        VALUES($1,$2,'Önismeret','Közérthető bevezető.','<p>Közérthető <strong>bevezető.</strong></p>','<p>A teljes cikk szövege.</p>',$3,now()+$4::interval,$5,$6,$7,$8,$9) RETURNING *`,
      [slug, 'Kép és önismeret – ' + slug, status, future ? '1 day' : '-1 day', imageId, imagePath,
        'Portré: „Kép & önismeret”', '<p>A <strong>kiemelt</strong> tartalom &amp; a képes megosztás.</p>', origin])).rows[0];
    }
    return {db, dbState, errors, request, media, article, close};
  } catch (error) { await close(); throw error; }
}

async function articlePreview(f, article) {
  const response = await f.request('/cikk/' + encodeURIComponent(article.slug) + '?utm_source=facebook');
  assert.equal(response.status, 200);
  const html = await response.text(), head = parseHead(html);
  assert.deepEqual(head.links, ['https://mental.hu/cikk/' + encodeURIComponent(article.slug)]);
  assert.equal(head.one('og:url'), head.links[0]);
  assert.equal(head.one('og:type'), 'article');
  assert.equal(head.one('og:locale'), 'hu_HU');
  assert.equal(head.one('og:title'), article.title);
  assert.equal(head.one('og:description'), 'A kiemelt tartalom & a képes megosztás.');
  assert.equal(head.one('og:image:type'), 'image/jpeg');
  assert.equal(head.one('og:image:width'), '1200');
  assert.equal(head.one('og:image:height'), '630');
  const image = head.one('og:image');
  assert.match(image, /^https:\/\/mental\.hu\/og\/articles\/\d+\/[a-f0-9]+\.jpg$/);
  assert.equal(head.one('og:image:secure_url'), image);
  assert.equal(head.one('og:image:alt'), article.hero_image_alt);
  assert.equal(head.one('twitter:card'), 'summary_large_image');
  assert.equal(head.one('twitter:image'), image);
  assert.equal(head.one('twitter:image:alt'), article.hero_image_alt);
  assert.equal(head.one('article:published_time'), article.published_at.toISOString());
  assert.equal(head.one('article:modified_time'), article.updated_at.toISOString());
  assert(Buffer.byteLength(html.slice(0, html.indexOf('</head>'))) < 1024 * 1024, 'Crawler metadata is in the first megabyte');
  if (article.hero_image_id) assert(html.includes('src="/media/' + article.hero_image_id + '"'), 'Reader keeps the original hero image');
  if (article.hero_image_path) assert(html.includes('src="' + article.hero_image_path + '"'), 'Reader keeps the legacy hero image');
  return {html, image};
}

async function jpeg(f, image) {
  const response = await f.request(image);
  assert.equal(response.status, 200, image);
  assert.match(response.headers.get('content-type'), /^image\/jpeg\b/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.match(response.headers.get('cache-control'), /must-revalidate/);
  assert(response.headers.get('etag'), 'Repeat scrapes have a validator');
  const data = Buffer.from(await response.arrayBuffer()), metadata = await sharp(data).metadata();
  assert.equal(metadata.format, 'jpeg'); assert.equal(metadata.width, 1200); assert.equal(metadata.height, 630);
  assert.equal(metadata.hasAlpha, false); assert.equal(metadata.space, 'srgb');
  assert.equal(metadata.exif, undefined); assert.equal(metadata.xmp, undefined); assert.equal(metadata.icc, undefined);
  assert(data.length > 100 && data.length < 1024 * 1024, 'Preview is a real, reasonably sized image');
  assert.equal(Number(response.headers.get('content-length')), data.length);
  return {data, etag: response.headers.get('etag')};
}

test('anonymous Facebook scrapes receive complete metadata and compatible versioned article images', {timeout: 120000}, async t => {
  const f = await fixture();
  try {
    const portraitData = await sharp({create: {width: 500, height: 750, channels: 3, background: '#b63d53'}}).avif().toBuffer();
    const landscapeData = await sharp({create: {width: 1800, height: 1000, channels: 3, background: '#236e87'}}).jpeg().toBuffer();
    const portrait = await f.media(portraitData, 'image/avif', 'portrait.avif');
    const landscape = await f.media(landscapeData, 'image/jpeg', 'landscape.jpg');
    const broken = await f.media(Buffer.from('not an image'), 'image/jpeg', 'broken.jpg');
    const avifArticle = await f.article('avif-portre', {imageId: portrait.id});
    let first, firstJpeg;

    await t.test('AVIF portrait becomes JPEG while source bytes and reader image remain unchanged', async () => {
      first = await articlePreview(f, avifArticle); firstJpeg = await jpeg(f, first.image);
      assert.deepEqual((await f.db.query('SELECT data FROM media WHERE id=$1', [portrait.id])).rows[0].data, portraitData);
      const head = await f.request(first.image, {method: 'HEAD'});
      assert.equal(head.status, 200); assert.equal(head.headers.get('content-type'), 'image/jpeg');
      assert.equal(head.headers.get('etag'), firstJpeg.etag);
      assert.equal(Number(head.headers.get('content-length')), firstJpeg.data.length);
      assert.equal((await head.arrayBuffer()).byteLength, 0);
      // Fetch otherwise adds Cache-Control:no-cache to conditional requests,
      // which correctly asks Express to send a full response instead of 304.
      assert.equal((await f.request(first.image, {headers: {'If-None-Match': firstJpeg.etag, 'Cache-Control': 'max-age=0'}})).status, 304);
    });

    await t.test('JPEG, legacy SVG and published member article use the same compatible preview route', async () => {
      const svgPath = '/assets/mental-research-s00103-026-04330-7.svg';
      assert(fs.existsSync(path.join(root, svgPath)), 'The historical SVG fixture exists');
      for (const article of [await f.article('jpeg-cikk', {imageId: landscape.id}),
        await f.article('regi-svg-cikk', {imagePath: svgPath}),
        await f.article('szakertoi-cikk', {imageId: portrait.id, origin: 'provider_publication'})]) {
        await jpeg(f, (await articlePreview(f, article)).image);
      }
    });

    await t.test('missing, corrupt and absent source images safely produce a compatible fallback', async () => {
      const results = [];
      for (const article of [await f.article('hianyzo-kep', {imagePath: '/assets/never-present-social-preview.jpg'}),
        await f.article('serult-kep', {imageId: broken.id}), await f.article('kep-nelkuli-cikk')]) {
        results.push((await jpeg(f, (await articlePreview(f, article)).image)).data);
      }
      assert(results.every(value => value.equals(results[0])), 'Each failed source produces the same branded fallback');
      assert(!results[0].equals(firstJpeg.data), 'The fallback is not the previous article photo');
    });

    await t.test('drafts, scheduled articles and nonexistent IDs cannot reveal stored hero media', async () => {
      for (const article of [await f.article('titkos-piszkozat', {imageId: landscape.id, status: 'draft'}),
        await f.article('jovobeli-cikk', {imageId: portrait.id, future: true})]) {
        const page = await f.request('/cikk/' + article.slug);
        assert.equal(page.status, 404); assert(!(await page.text()).includes(article.title));
        const image = await f.request(articleSocialImage(article).url);
        assert.equal(image.status, 404); assert.match(image.headers.get('cache-control'), /no-store/);
      }
      const unknown = await f.request(articleSocialImage({...avifArticle, id: '999999999'}).url);
      assert.equal(unknown.status, 404);
      assert.equal((await f.request('/og/articles/not-a-number/' + 'a'.repeat(24) + '.jpg')).status, 404);
    });

    await t.test('publication is checked again for cached and conditional requests', async () => {
      await f.db.query("UPDATE articles SET status='draft' WHERE id=$1", [avifArticle.id]);
      for (const options of [{}, {headers: {'If-None-Match': firstJpeg.etag, 'Cache-Control': 'max-age=0'}}, {method: 'HEAD'}]) {
        const response = await f.request(first.image, options);
        assert.equal(response.status, 404); assert.match(response.headers.get('cache-control'), /no-store/);
      }
      await f.db.query("UPDATE articles SET status='published' WHERE id=$1", [avifArticle.id]);
      assert.equal((await f.request(first.image)).status, 200);
    });

    await t.test('changing a hero image produces a new public URL and rejects the stale revision', async () => {
      const replacement = (await f.db.query('UPDATE articles SET hero_image_id=$2,updated_at=clock_timestamp() WHERE id=$1 RETURNING *', [avifArticle.id, landscape.id])).rows[0];
      const changed = await articlePreview(f, replacement);
      assert.notEqual(changed.image, first.image);
      const next = await jpeg(f, changed.image); assert(!next.data.equals(firstJpeg.data));
      const stale = await f.request(first.image); assert.equal(stale.status, 404); assert.match(stale.headers.get('cache-control'), /no-store/);
      assert.deepEqual((await f.db.query('SELECT data FROM media WHERE id=$1', [landscape.id])).rows[0].data, landscapeData);
    });

    await t.test('articles without SEO text or a plain excerpt share their own rich introduction or opening text', async () => {
      const article = await f.article('sajat-megosztasi-leiras');
      await f.db.query("UPDATE articles SET seo_description='',excerpt='',excerpt_html=$2 WHERE id=$1",
        [article.id, '<p>A saját <strong>bevezető</strong> &amp; a cikk témája.</p>']);
      let response = await f.request('/cikk/' + article.slug);
      assert.equal(response.status, 200);
      let head = parseHead(await response.text());
      assert.equal(head.one('og:description'), 'A saját bevezető & a cikk témája.');
      assert.equal(head.one('twitter:description'), head.one('og:description'));
      await f.db.query("UPDATE articles SET excerpt_html='',content_html=$2 WHERE id=$1",
        [article.id, '<p>A cikk saját <em>nyitószövege</em> &amp; története. ' + 'Egyedi részletek a mindennapi önismeretről. '.repeat(30) + '</p>']);
      response = await f.request('/cikk/' + article.slug);
      assert.equal(response.status, 200);
      head = parseHead(await response.text());
      const description = head.one('og:description');
      assert(description.startsWith('A cikk saját nyitószövege & története.'));
      assert(description.length > 200 && description.length <= 300, 'Long body text becomes a bounded, useful article summary');
      assert(!/[<>]|&amp;/.test(description), 'The description contains plain, decoded text');
      assert.notEqual(description, HOME_DESCRIPTION);
      assert.equal(head.one('description'), description);
      assert.equal(head.one('twitter:description'), description);
    });

    await t.test('temporary database startup failure never becomes an empty cacheable preview', async () => {
      const current = (await f.db.query('SELECT * FROM articles WHERE id=$1', [avifArticle.id])).rows[0];
      const url = articleSocialImage(current).url;
      f.dbState.ready = false;
      try {
        const response = await f.request(url);
        assert.equal(response.status, 503); assert(Number(response.headers.get('retry-after')) > 0);
        assert.match(response.headers.get('cache-control'), /no-store/);
      } finally { f.dbState.ready = true; }
      assert.equal((await f.request(url)).status, 200);
    });
    assert.deepEqual(f.errors, [], 'Public routes did not raise unexpected errors');
  } finally { await f.close(); }
});
