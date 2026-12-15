const fs = require('fs');
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const sanitizeHtml = require('sanitize-html');
const slugify = require('slugify');
const { Pool } = require('pg');
const { resolveArticleTopic, backfillArticleTopics } = require('./lib/article-topics.cjs');
const {cleanBodyHtml,normalizeArticleExcerpt} = require('./lib/article-rich-text.cjs');
const {editorialTransaction,homepagePosition,setHomepagePosition,createArticleHomepageService} = require('./lib/article-homepage.cjs');

const app = express();
const PORT = process.env.PORT || 8080;
const ROOT = __dirname;
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.CMS_JWT_SECRET || crypto.randomBytes(48).toString('hex');
const ADMIN_EMAIL = (process.env.CMS_ADMIN_EMAIL || 'admin@mental.hu').toLowerCase();
const ADMIN_PASSWORD_HASH = process.env.CMS_ADMIN_PASSWORD_HASH || '';
const ADMIN_PASSWORD = process.env.CMS_ADMIN_PASSWORD || '';

if (!DATABASE_URL) console.warn('DATABASE_URL is not set: CMS database features will fail.');
if (!process.env.CMS_JWT_SECRET) console.warn('CMS_JWT_SECRET is not set: using an ephemeral secret. Set it in production.');

const { buildDatabaseConfig } = require('./lib/database-config.cjs');
const pool = new Pool(buildDatabaseConfig());

// Database readiness repair v1
const dbState = { phase: 'initializing', ready: false, error: null };
pool.on('error', err => console.error('[db] idle connection error:', err.code || 'CONNECTION_ERROR'));
function safeDbCode(err) {
  if (typeof err?.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(err.code)) return err.code;
  return /timeout|timed out/i.test(err?.message || '') ? 'DB_CONNECTION_TIMEOUT' : 'DATABASE_ERROR';
}
function unavailable(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Retry-After', '15');
  res.status(503);
  if (req.path.startsWith('/api/') || req.path.startsWith('/health/')) {
    return res.json({ ok: false, error: 'A katalógus adatbázisa átmenetileg nem elérhető.', code: 'DATABASE_UNAVAILABLE' });
  }
  return res.type('html').send(directoryShell('A katalógus átmenetileg nem elérhető', '<main id="tartalom" class="shell catalog-main"><section class="catalog-status"><p class="eyebrow">MENTÁL.HU KATALÓGUS</p><h1>A katalógus átmenetileg nem elérhető</h1><p>Az adatbázis-kapcsolat jelenleg nem működik. Kérjük, próbáld újra később.</p><a class="button button-green" href="/">Vissza a főoldalra</a></section></main>'));
}
app.set('trust proxy', 1);
const {PIXEL_PAGES,PIXEL_ORIGIN,pixelEnabled,pixelConfig,pixelPagePath,createPixelRequestGuard,createPixelNoScriptHandler}=require('./lib/barion-pixel.cjs');
const securityDirectives={
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
};
const standardSecurity=helmet({contentSecurityPolicy:{directives:securityDirectives}});
const paymentSecurity=helmet({referrerPolicy:{policy:'no-referrer'},contentSecurityPolicy:{directives:{...securityDirectives,
  scriptSrc:[...securityDirectives.scriptSrc,PIXEL_ORIGIN],
  connectSrc:[...securityDirectives.connectSrc,PIXEL_ORIGIN],
  imgSrc:[...securityDirectives.imgSrc,PIXEL_ORIGIN],
  frameSrc:[PIXEL_ORIGIN]
}}});
app.use((req,res,next)=>(pixelPagePath(req.path)&&pixelEnabled()?paymentSecurity:standardSecurity)(req,res,next));
app.use(createPixelRequestGuard());
app.get('/barion-pixel/noscript.gif',createPixelNoScriptHandler());
app.get('/api/public/barion-pixel',(_req,res)=>{
  const config=pixelConfig();
  res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'}).json({configured:config.enabled,pixel_id:config.id||null,mode:config.mode,environment:config.environment,consent_version:config.consent_version,source:config.source,invalid_override:config.invalid_override,pages:[...PIXEL_PAGES]});
});
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

const ARTICLE_VIDEO_ASSETS = {
  'ai-identitasvesztes.mp4': [
    'assets/video-data/ai-identitas/part-00.b64','assets/video-data/ai-identitas/part-01.b64',
    'assets/video-data/ai-identitas/part-02.b64','assets/video-data/ai-identitas/part-03.b64'
  ],
  'vesztesegek.mp4': [
    'assets/video-data/vesztesegek/part-00.b64','assets/video-data/vesztesegek/part-01.b64',
    'assets/video-data/vesztesegek/part-02.b64','assets/video-data/vesztesegek/part-03.b64'
  ]
};
app.get('/video/:name', (req, res, next) => {
  const parts = ARTICLE_VIDEO_ASSETS[req.params.name];
  if (!parts) return next();
  try {
    const encoded = parts.map(file => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('');
    const bytes = Buffer.from(encoded, 'base64');
    res.set({
      'Content-Type': 'video/mp4',
      'Content-Length': String(bytes.length),
      'Cache-Control': 'public, max-age=31536000, immutable'
    });
    res.send(bytes);
  } catch (error) {
    console.error('[article-video]', error.code || 'VIDEO_READ_ERROR');
    next();
  }
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

function auth(req, res, next) {
  try {
    const token = req.cookies.mental_cms;
    if (!token) return res.status(401).json({ error: 'Nincs bejelentkezve.' });
    req.user = jwt.verify(token, JWT_SECRET);
    if(req.user.role!=='admin')return res.status(403).json({error:'Adminisztrátori jogosultság szükséges.'});
    next();
  } catch {
    res.clearCookie('mental_cms');
    res.status(401).json({ error: 'A munkamenet lejárt.' });
  }
}

function audit(action, entityType, entityId, actorEmail, details = {}) {
  pool.query(
    'INSERT INTO cms_audit_log(action, entity_type, entity_id, actor_email, details) VALUES($1,$2,$3,$4,$5)',
    [action, entityType, entityId ? String(entityId) : null, actorEmail || null, details]
  ).catch(err => console.error('audit error', err));
}

function getAdminUser(req) {
  try {
    const user=jwt.verify(req.cookies.mental_cms,JWT_SECRET);
    return user.role==='admin' && user.email===ADMIN_EMAIL ? {email:user.email,role:'admin'} : null;
  } catch { return null; }
}

async function verifyAdminCredentials(email,password) {
  if(typeof email!=='string'||typeof password!=='string'||email.trim().toLowerCase()!==ADMIN_EMAIL||!password||password.length>1024)return null;
  let valid=false;
  if(ADMIN_PASSWORD_HASH)valid=await bcrypt.compare(password,ADMIN_PASSWORD_HASH);
  else if(ADMIN_PASSWORD){const supplied=Buffer.from(password),expected=Buffer.from(ADMIN_PASSWORD);valid=supplied.length===expected.length&&crypto.timingSafeEqual(supplied,expected);}
  return valid ? {email:ADMIN_EMAIL,role:'admin'} : null;
}

function cleanHtml(html = '') {
  return cleanBodyHtml(html);
}

function readingMinutes(html = '') {
  const text = sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).trim();
  const words = text ? text.split(/\s+/).length : 0;
  return Math.max(1, Math.ceil(words / 220));
}

function articleSlug(input, fallbackTitle) {
  const raw = (input || '').trim() || fallbackTitle || 'cikk';
  return slugify(raw, { lower: true, strict: true, locale: 'hu' }).slice(0, 120);
}

async function migrate() {
  const fs = require('fs');
  const zlib = require('zlib');
  const steps = ['001_init.sql', '002_directory.sql', '003_public_seed.sql'].map(name => ({
    name, sql: fs.readFileSync(path.join(ROOT, 'migrations', name), 'utf8')
  }));
  const parts = [0,1,2,3].map(i => fs.readFileSync(path.join(ROOT, 'migrations', '004_directory_expansion.sql.gz.b64.part' + i), 'utf8').trim());
  steps.push({ name: '004_directory_expansion', sql: zlib.gunzipSync(Buffer.from(parts.join(''), 'base64'), { maxOutputLength: 5 * 1024 * 1024 }).toString('utf8') });
  steps.push({ name: '005_restore_import_category_links.sql', sql: fs.readFileSync(path.join(ROOT, 'migrations', '005_restore_import_category_links.sql'), 'utf8') });
  for (const name of ['006_extended_categories.sql','007_sourced_catalog_expansion.sql','008_contact_inquiries.sql','009_articles_editorial.sql','010_editorial_hero_updates.sql','011_replace_conflicting_ai_identity_legacy.sql','012_mcp_oauth.sql','013_mcp_article_drafts.sql','014_mcp_media.sql','015_site_statistics.sql','016_provider_accounts.sql','017_submission_trash.sql','018_provider_listing_owners.sql','019_submission_notifications.sql','020_newsletter.sql','021_reader_accounts.sql','022_provider_ratings.sql','023_provider_crm.sql','024_provider_subscriptions.sql','025_provider_publications.sql','026_provider_invoicing.sql','027_provider_free_launch.sql','028_provider_photos.sql','029_article_rich_text.sql','030_newsletter_import.sql','031_article_sources.sql','032_article_homepage_positions.sql']) steps.push({name,sql:fs.readFileSync(path.join(ROOT,'migrations',name),'utf8')});
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock($1)', [6938035]);
    locked = true;
    await client.query('CREATE TABLE IF NOT EXISTS cms_schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    for (const step of steps) {
      const applied = await client.query('SELECT name FROM cms_schema_migrations WHERE name=$1', [step.name]);
      if (applied.rowCount) continue;
      await client.query('BEGIN');
      try {
        await client.query(step.sql);
        await client.query('INSERT INTO cms_schema_migrations(name,checksum) VALUES($1,$2)', [step.name, crypto.createHash('sha256').update(step.sql).digest('hex')]);
        await client.query('COMMIT');
        console.log('[migration] applied:', step.name);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('[migration] failed:', step.name, safeDbCode(err));
        throw err;
      }
    }
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock($1)', [6938035]).catch(() => {});
    client.release();
  }
}

app.get('/health', (_req, res) => {
  res.status(200).json({ ok: true, service: 'mentalhu' });
});

app.get(['/health/db', '/health/ready'], async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await pool.query('SELECT 1');
    if (!dbState.ready) return res.status(503).json({ ok: false, database: true, migrations: false, phase: dbState.phase, code: dbState.error });
    const { rows } = await pool.query("SELECT (SELECT count(*)::int FROM directory_categories WHERE active=true) AS categories, (SELECT count(*)::int FROM directory_listings WHERE status='published' AND mental_listing_entitled(id)) AS listings");
    res.status(200).json({ ok: true, database: true, migrations: true, ...rows[0] });
  } catch (err) {
    res.status(503).json({ ok: false, database: false, migrations: dbState.ready, phase: dbState.phase, code: safeDbCode(err) });
  }
});

// Measurement stays separate from page rendering and never includes signed-in administrators.
const statisticsService = require('./lib/site-statistics.cjs').createStatisticsService({
  pool, auth, dbState,
  secret: crypto.createHmac('sha256', JWT_SECRET).update('mental-site-statistics-v1').digest('hex'),
  isAdmin: req => !!getAdminUser(req)
});
statisticsService.register(app);
statisticsService.start();
app.use(statisticsService.publicMiddleware);

// A fallback menu is not evidence that the database is ready.
app.use((req, res, next) => {
  const prefixes = ['/api/contact/', '/api/admin/contact/', '/api/public/', '/api/directory/', '/api/newsletter/', '/api/admin/newsletter', '/api/admin/articles', '/api/admin/media', '/api/admin/mcp/', '/api/admin/subscribers', '/api/admin/directory/', '/kereses', '/kategoria/', '/szolgaltato/', '/media/', '/leiratkozas/'];
  if (!dbState.ready && prefixes.some(prefix => req.path.startsWith(prefix))) return unavailable(req, res);
  next();
});

// API-only direct publication for explicitly approved, immutable editorial packages.
require('./lib/editorial-api.cjs').registerEditorialApi(app, {pool, dbState, root: ROOT});

require('./lib/mcp-server.cjs').registerMcpConnector(app, {
  pool,dbState,root:ROOT,auth,getAdminUser,verifyAdminCredentials,
  baseUrl:process.env.MENTAL_PUBLIC_URL||'https://mental.hu'
});

const contactService = require('./lib/contact-inquiries.cjs').createContactService({pool,auth,dbState,audit});
contactService.register(app);
contactService.start();

const providerMailer={
    ready:async client=>contactService.mailReady(await contactService.settings(false,client)),
    seal:contactService.seal,unseal:contactService.unseal,
    provider:async()=> (await contactService.settings()).provider,
    send:async message=>require('./lib/mail-transport.cjs').sendMailMessage(await contactService.settings(),message)
};
const providerAccounts = require('./lib/provider-accounts.cjs').createProviderAccountService({
  pool,dbState,audit,
  secret:crypto.createHmac('sha256',JWT_SECRET).update('mental-provider-accounts-v1').digest('hex'),
  baseUrl:process.env.MENTAL_PUBLIC_URL||'https://mental.hu',
  mailer:providerMailer
});
providerAccounts.register(app);
providerAccounts.start();
const providerInvoicing=require('./lib/provider-invoicing.cjs').createProviderInvoicingService({
  pool,dbState,auth,accounts:providerAccounts,audit,env:process.env,
  secret:crypto.createHmac('sha256',JWT_SECRET).update('mental-provider-invoicing-v1').digest('hex'),
  datePolicy:require('./lib/provider-invoice-policy.cjs').invoiceDatePolicy,
  billingReaders:{
    subscription:(id,client)=>providerSubscriptions.invoiceBilling(id,client),
    publication:(id,client)=>providerPublications.invoiceBilling(id,client)
  }
});
const providerSubscriptions=require('./lib/provider-subscriptions.cjs').createProviderSubscriptionService({
  pool,dbState,auth,accounts:providerAccounts,mailer:providerMailer,audit,invoicing:providerInvoicing,
  secret:crypto.createHmac('sha256',JWT_SECRET).update('mental-provider-subscriptions-v1').digest('hex'),
  baseUrl:process.env.MENTAL_PUBLIC_URL||'https://mental.hu',env:process.env
});
providerSubscriptions.register(app);
providerSubscriptions.start();
require('./lib/provider-billing-admin.cjs').createProviderBillingAdmin({pool,dbState,auth,accounts:providerAccounts,audit,invoicing:providerInvoicing}).register(app);
const providerPublications=require('./lib/provider-publications.cjs').createProviderPublicationService({
  pool,dbState,auth,accounts:providerAccounts,mailer:providerMailer,audit,invoicing:providerInvoicing,
  secret:crypto.createHmac('sha256',JWT_SECRET).update('mental-provider-publications-v1').digest('hex'),
  baseUrl:process.env.MENTAL_PUBLIC_URL||'https://mental.hu',env:process.env
});
providerPublications.register(app);
providerPublications.start();
providerInvoicing.register(app);
providerInvoicing.start();
const submissionNotifications=require('./lib/submission-notifications.cjs').createSubmissionNotificationService({
  pool,dbState,auth,audit,accounts:providerAccounts,mailer:providerMailer,baseUrl:process.env.MENTAL_PUBLIC_URL||'https://mental.hu'
});
submissionNotifications.register(app);
submissionNotifications.start();
const newsletterService=require('./lib/newsletter.cjs').createNewsletterService({
  pool,dbState,auth,audit,accounts:providerAccounts,mailer:providerMailer,baseUrl:process.env.MENTAL_PUBLIC_URL||'https://mental.hu'
});
newsletterService.register(app);
newsletterService.start();
require('./lib/article-sources.cjs').createArticleSourceService({pool,dbState,auth,accounts:providerAccounts,audit}).register(app);
createArticleHomepageService({pool,auth,accounts:providerAccounts,audit}).register(app);
require('./lib/directory-submissions.cjs').createSubmissionService({pool,dbState,auth,audit,accounts:providerAccounts}).register(app);
require('./lib/provider-profiles.cjs').createProviderProfileService({pool,dbState,auth,audit,accounts:providerAccounts,subscriptions:providerSubscriptions}).register(app);
const providerPhotos=require('./lib/provider-photos.cjs').createProviderPhotoService({pool,dbState,auth,audit,accounts:providerAccounts});
providerPhotos.register(app);
require('./lib/provider-ratings.cjs').createProviderRatingService({pool,dbState,accounts:providerAccounts,audit}).register(app);
const providerCrm=require('./lib/provider-crm.cjs').createProviderCrmService({
  pool,dbState,accounts:providerAccounts,seal:contactService.seal,unseal:contactService.unseal,audit
});
providerCrm.register(app);
providerCrm.start();
const subscriptionViews=require('./lib/subscription-views.cjs');
const publicationViews=require('./lib/provider-publication-views.cjs');
for(const [route,render] of Object.entries({
  '/fiokom/cikkek':'renderProviderPublicationsPage',
  '/fiokom/cikkfizetes':'renderProviderPublicationPaymentPage'
}))app.get(route,(_req,res)=>{
  res.set({'Cache-Control':'private, no-store','Pragma':'no-cache','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
  res.type('html').send(publicationViews[render]());
});
app.get('/fiokom/elofizetes',(_req,res)=>{
  res.set({'Cache-Control':'private, no-store','Pragma':'no-cache','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
  res.type('html').send(subscriptionViews.renderSubscriptionPage());
});
for(const [route,render] of Object.entries({
  '/szolgaltatoi-elofizetes':'renderProviderPricingPage',
  '/aszf':'renderSubscriptionTerms',
  '/fizetesi-tajekoztato':'renderPaymentInformation',
  '/fizetesi-adatkezeles':'renderPaymentPrivacy'
}))app.get(route,(_req,res)=>{
  res.set({'Cache-Control':'no-cache','Referrer-Policy':'no-referrer'});
  res.type('html').send(subscriptionViews[render]());
});
app.get('/fiokom/ugyfelek',(_req,res)=>{
  res.set({'Cache-Control':'private, no-store','Pragma':'no-cache','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'same-origin'});
  res.type('html').send(require('./lib/provider-crm-views.cjs').renderProviderCrmPage());
});
for(const [route,mode] of Object.entries({'/belepes':'login','/regisztracio':'register','/elfelejtett-jelszo':'forgot','/jelszo-visszaallitas':'reset','/fiokom':'account','/szolgaltatoi-adatkezeles':'privacy'})) {
  app.get(route,(_req,res)=>{
    res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
    res.type('html').send(require('./lib/provider-views.cjs').renderProviderPage(mode));
  });
}

app.post('/api/admin/login', authLimiter, async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (email !== ADMIN_EMAIL || !password) return res.status(401).json({ error: 'Hibás belépési adatok.' });

  const user = await verifyAdminCredentials(email,password);
  if (!user) return res.status(401).json({ error: 'Hibás belépési adatok.' });

  const token = jwt.sign({ email, role: 'admin' }, JWT_SECRET, { expiresIn: '12h' });
  res.cookie('mental_cms', token, {
    httpOnly: true, secure: process.env.NODE_ENV === 'production' || req.secure, sameSite: 'strict', maxAge: 12 * 60 * 60 * 1000
  });
  audit('login', 'admin', email, email);
  res.json({ ok: true, email });
});

app.post('/api/admin/logout', auth, (req, res) => {
  res.clearCookie('mental_cms');
  audit('logout', 'admin', req.user.email, req.user.email);
  res.json({ ok: true });
});

app.get('/api/admin/me', auth, (req, res) => res.json({ email: req.user.email, role: req.user.role }));

app.get('/api/admin/articles', auth, async (req, res) => {
  const { rows } = await pool.query(`
    SELECT a.*, m.filename AS hero_filename, p.position AS homepage_position
    FROM articles a LEFT JOIN media m ON m.id=a.hero_image_id
    LEFT JOIN article_homepage_positions p ON p.article_id=a.id
    ORDER BY COALESCE(a.published_at,a.created_at) DESC
  `);
  res.json(rows);
});

app.get('/api/admin/articles/:id', auth, async (req, res) => {
  const { rows } = await pool.query('SELECT a.*,p.position AS homepage_position FROM articles a LEFT JOIN article_homepage_positions p ON p.article_id=a.id WHERE a.id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'A cikk nem található.' });
  res.json(rows[0]);
});

app.get('/api/admin/articles/:id/preview', auth, async (req, res) => {
  const {rows} = await pool.query('SELECT * FROM articles WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({error:'A cikk nem található.'});
  const article = require('./lib/public-articles.cjs').publicArticle(rows[0]);
  article.content_html = cleanHtml(article.content_html);
  res.set('Cache-Control','private, no-store');
  res.set('X-Robots-Tag','noindex, nofollow, noarchive');
  const content = require('./lib/article-views.cjs').renderArticle(article);
  res.type('html').send(content.replace('<main ', '<div role="status" class="editorial-preview-notice">Szerkesztőségi előnézet – a mentett változat. ' + (article.status === 'draft' ? 'Ez a piszkozat nem nyilvános.' : 'A cikk publikált.') + '</div><main '));
});

function articleSaveError(error, res) {
  if (error.code === '23505') return res.status(409).json({error:'Ez a slug már foglalt.'});
  const status=error.status || error.httpStatus;
  if (status >= 400 && status < 500) return res.status(status).json({error:error.code==='FORM_EXPIRED'?'A biztonsági ellenőrzés lejárt. Frissítsd az oldalt, és próbáld újra.':error.code==='ORIGIN_REJECTED'?'A művelet csak a saját adminfelületről indítható.':error.message,code:error.code});
  throw error;
}
function requestedHomepage(req) {
  if (!Object.prototype.hasOwnProperty.call(req.body, 'homepage_position')) return undefined;
  providerAccounts.protect(req);
  return homepagePosition(req.body.homepage_position);
}
async function savedHomepage(client, article, requested) {
  if (requested !== undefined) return setHomepagePosition(client, article.id, requested);
  if (article.status !== 'published') return setHomepagePosition(client, article.id, null);
  const {rows}=await client.query('SELECT position FROM article_homepage_positions WHERE article_id=$1',[article.id]);
  return {homepage_position:rows[0]?.position || null,replaced_article_id:null};
}

app.post('/api/admin/articles', auth, async (req, res) => {
  try {
    const title=String(req.body.title || '').trim();
    if (!title) return res.status(400).json({error:'A cím kötelező.'});
    const requested=requestedHomepage(req);
    const slug=articleSlug(req.body.slug,title), content=cleanHtml(req.body.content_html || '');
    const intro=normalizeArticleExcerpt(req.body);
    const status=req.body.status==='published'?'published':'draft';
    const category=resolveArticleTopic({slug,title,category:req.body.category,excerpt:intro.excerpt});
    const article=await editorialTransaction(pool,async client=>{
      const {rows}=await client.query(`INSERT INTO articles(
        slug,title,category,excerpt,content_html,author_name,hero_image_id,hero_image_alt,
        status,featured,seo_title,seo_description,reading_minutes,published_at,excerpt_html
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,CASE WHEN $14::boolean THEN now() ELSE NULL END,$15) RETURNING *`,[
        slug,title,category,intro.excerpt,content,String(req.body.author_name || 'MENTÁL.hu'),
        req.body.hero_image_id || null,String(req.body.hero_image_alt || ''),status,Boolean(req.body.featured),
        String(req.body.seo_title || ''),String(req.body.seo_description || ''),readingMinutes(content),
        status==='published',intro.excerpt_html
      ]);
      return {...rows[0],...await savedHomepage(client,rows[0],requested)};
    });
    audit('create','article',article.id,req.user.email,{title,status,homepage_position:article.homepage_position,replaced_article_id:article.replaced_article_id});
    res.status(201).json(article);
  } catch(error) { articleSaveError(error,res); }
});

app.put('/api/admin/articles/:id', auth, async (req, res) => {
  try {
    const title=String(req.body.title || '').trim();
    if (!title) return res.status(400).json({error:'A cím kötelező.'});
    const requested=requestedHomepage(req);
    const article=await editorialTransaction(pool,async client=>{
      const current=(await client.query('SELECT *,now() AS transaction_now FROM articles WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
      if (!current) throw Object.assign(new Error('A cikk nem található.'),{status:404,code:'ARTICLE_NOT_FOUND'});
      if (current.publication_origin==='provider_publication') throw Object.assign(new Error(
        'A szakembercikket a Tagi cikkbeküldések menüpontban kezeld. A jóváhagyott változat, a fizetés és a havi keret ott ellenőrizhető.'
      ),{status:409,code:'PROVIDER_PUBLICATION_USE_ADMIN_WORKFLOW'});
      const slug=articleSlug(req.body.slug,title),content=cleanHtml(req.body.content_html || '');
      const intro=normalizeArticleExcerpt(req.body,current);
      const status=req.body.status==='published'?'published':'draft';
      const publishedAt=status==='published'?(current.status==='published'?current.published_at:current.transaction_now):null;
      const category=resolveArticleTopic({slug,title,category:req.body.category,excerpt:intro.excerpt});
      const {rows}=await client.query(`UPDATE articles SET
        slug=$1,title=$2,category=$3,excerpt=$4,content_html=$5,author_name=$6,
        hero_image_id=$7,hero_image_alt=$8,status=$9,featured=$10,seo_title=$11,
        seo_description=$12,reading_minutes=$13,published_at=$14,excerpt_html=$15,updated_at=now()
        WHERE id=$16 RETURNING *`,[
        slug,title,category,intro.excerpt,content,String(req.body.author_name || 'MENTÁL.hu'),req.body.hero_image_id || null,
        String(req.body.hero_image_alt || ''),status,Boolean(req.body.featured),String(req.body.seo_title || ''),
        String(req.body.seo_description || ''),readingMinutes(content),publishedAt,intro.excerpt_html,req.params.id
      ]);
      return {...rows[0],...await savedHomepage(client,rows[0],requested)};
    });
    audit('update','article',article.id,req.user.email,{title,status:article.status,homepage_position:article.homepage_position,replaced_article_id:article.replaced_article_id});
    res.json(article);
  } catch(error) { articleSaveError(error,res); }
});

app.delete('/api/admin/articles/:id', auth, async (req, res) => {
  const existing=await pool.query('SELECT publication_origin FROM articles WHERE id=$1',[req.params.id]);
  if(existing.rows[0]?.publication_origin==='provider_publication')return res.status(409).json({
    error:'A szakembercikk a Tagi cikkbeküldések menüpontból rejthető el. A megrendelés és a fizetés nyilvántartását megőrizzük.',
    code:'PROVIDER_PUBLICATION_USE_ADMIN_WORKFLOW'
  });
  const { rowCount } = await pool.query('DELETE FROM articles WHERE id=$1', [req.params.id]);
  if (!rowCount) return res.status(404).json({ error: 'A cikk nem található.' });
  audit('delete', 'article', req.params.id, req.user.email);
  res.json({ ok: true });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ok = ['image/jpeg','image/png','image/webp','image/avif'].includes(file.mimetype);
    cb(ok ? null : new Error('Csak JPG, PNG, WEBP vagy AVIF kép tölthető fel.'), ok);
  }
});

app.post('/api/admin/media', auth, upload.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Nincs feltöltött kép.' });
  const alt = String(req.body.alt_text || '').slice(0, 300);
  const filename = req.file.originalname || 'image';
  const { rows } = await pool.query(
    'INSERT INTO media(filename,mime_type,data,width,height,alt_text) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,filename,mime_type,width,height,alt_text,created_at',
    [filename, req.file.mimetype, req.file.buffer, null, null, alt]
  );
  audit('upload', 'media', rows[0].id, req.user.email, { filename });
  res.status(201).json({ ...rows[0], url: '/media/' + rows[0].id });
});

app.get('/api/admin/media', auth, async (_req, res) => {
  const { rows } = await pool.query('SELECT id,filename,mime_type,width,height,alt_text,created_at FROM media ORDER BY created_at DESC LIMIT 200');
  res.json(rows.map(x => ({ ...x, url: '/media/' + x.id })));
});

app.get('/media/:id', async (req, res) => {
  const { rows } = await pool.query('SELECT mime_type,data FROM media WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).end();
  res.set('Content-Type', rows[0].mime_type);
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(rows[0].data);
});

// Company information remains available independently of database readiness.
app.get('/impresszum', (_req, res) => {
  res.type('html').send(require('./lib/imprint.cjs').renderImprint());
});
app.get(['/impresszum.html', '/impresszum/index.html'], (_req, res) => res.redirect(301, '/impresszum'));

// Article routes and the homepage share the same publication-aware query.
// This application's production entry point runs behind DigitalOcean App
// Platform, whose ingress supplies DO-Connecting-IP. The reusable resolver
// ignores proxy headers by default. Set MENTAL_GEO_TRUST_DO_HEADER=0 if this
// entry point is moved to a different hosting platform or exposed directly.
const readerLocation = require('./lib/reader-location.cjs').createReaderLocationService({
  env: {
    NODE_ENV: process.env.NODE_ENV,
    MENTAL_GEO_TRUST_DO_HEADER: process.env.MENTAL_GEO_TRUST_DO_HEADER ?? (process.env.NODE_ENV === 'production' ? '1' : '0')
  }
});
require('./lib/article-social-images.cjs').createArticleSocialImageService({pool,dbState,root:ROOT}).register(app);
const articleService = require('./lib/public-articles.cjs').createArticleService({pool,dbState,cleanHtml,readerLocation});
articleService.register(app);

// Public catalog pagination v1
require('./lib/public-catalog.cjs').registerPublicCatalog(app, { pool, dbState, unavailable, directoryShell, listingCards, root: ROOT, homeArticles: articleService.homeMarkup, providerPhotos });

app.get('/api/public/categories', async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT c.id,c.slug,c.name,c.group_name,c.description,c.icon,c.verification_level,
             COUNT(lc.listing_id) FILTER (WHERE l.status='published' AND mental_listing_entitled(l.id))::int AS listing_count
      FROM directory_categories c
      LEFT JOIN directory_listing_categories lc ON lc.category_id=c.id
      LEFT JOIN directory_listings l ON l.id=lc.listing_id
      WHERE c.active=true
      GROUP BY c.id
      ORDER BY c.sort_order,c.name
    `);
    res.json(rows);
  } catch (err) {
    console.error('[categories]', safeDbCode(err));
    return unavailable(_req, res);
  }
});

app.get('/api/public/listings/:slug', async (req, res) => {
  res.set('Cache-Control','no-store');
  const { rows } = await pool.query(`
    SELECT l.*,
      COALESCE(json_agg(DISTINCT jsonb_build_object('slug',c.slug,'name',c.name,'group_name',c.group_name,'description',c.description,'verification_level',c.verification_level))
        FILTER (WHERE c.id IS NOT NULL),'[]') AS categories
    FROM directory_listings l
    LEFT JOIN directory_listing_categories lc ON lc.listing_id=l.id
    LEFT JOIN directory_categories c ON c.id=lc.category_id
    WHERE l.slug=$1 AND l.status='published' AND mental_listing_entitled(l.id)
    GROUP BY l.id
  `, [req.params.slug]);
  if (!rows[0]) return res.status(404).json({error:'Nem található.'});
  const x=rows[0];
  const {admin_notes,email_source_url,contact_disabled,free_until,subscription_free_until,...publicListing}=x;
  const photos=await providerPhotos.publicForListing(x.id);
  res.json({...publicListing,...photos,profile_image_url:photos.cover_photo?.url||(x.profile_image_id?'/media/'+x.profile_image_id:null),logo_image_url:x.logo_image_id?'/media/'+x.logo_image_id:null});
});

// Registration and explicit provider extension now own directory applications.
// Keep a clear response for old bookmarked forms; never accept a second,
// anonymous route around the verified account and moderation workflow.
app.get('/api/directory/submission-form',(req,res)=>res.set('Cache-Control','private, no-store').json({
  registration_url:'/regisztracio',profile_url:'/fiokom?szolgaltato=1',requires_account:true
}));
app.post('/api/directory/submit',(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();},providerAccounts.requireAccount,(req,res)=>{
  if(!req.accountUser.is_provider)return res.status(403).json({code:'PROVIDER_PROFILE_REQUIRED',error:'Előbb hozz létre szolgáltatói adatlapot a saját fiókodban.',profile_url:'/fiokom?szolgaltato=1'});
  return res.status(410).json({code:'PROFILE_APPLICATION_REQUIRED',error:'A megjelenésre a saját fiókod szolgáltatói adatlapjáról jelentkezhetsz.',profile_url:'/fiokom?szolgaltato=1'});
});

app.get('/api/admin/directory/categories', auth, async (_req,res)=>{
  const {rows}=await pool.query('SELECT * FROM directory_categories ORDER BY sort_order,name'); res.json(rows);
});
app.get('/api/admin/directory/listings', auth, async (_req,res)=>{
  const {rows}=await pool.query(`
    SELECT l.*,COALESCE(array_agg(c.slug) FILTER (WHERE c.slug IS NOT NULL),'{}') AS category_slugs
    FROM directory_listings l LEFT JOIN directory_listing_categories lc ON lc.listing_id=l.id
    LEFT JOIN directory_categories c ON c.id=lc.category_id
    GROUP BY l.id ORDER BY l.updated_at DESC
  `); res.json(rows);
});
app.get('/api/admin/directory/listings/:id', auth, async (req,res)=>{
  const {rows}=await pool.query(`
    SELECT l.*,COALESCE(array_agg(c.slug) FILTER (WHERE c.slug IS NOT NULL),'{}') AS category_slugs
    FROM directory_listings l LEFT JOIN directory_listing_categories lc ON lc.listing_id=l.id
    LEFT JOIN directory_categories c ON c.id=lc.category_id WHERE l.id=$1 GROUP BY l.id
  `,[req.params.id]); if(!rows[0])return res.status(404).json({error:'Nem található.'}); res.json(rows[0]);
});
app.post('/api/admin/directory/listings', auth, async (req,res)=>{
  const name=String(req.body.name||'').trim(); if(!name)return res.status(400).json({error:'A név kötelező.'});
  const slug=articleSlug(req.body.slug,name), status=['draft','pending','published','rejected'].includes(req.body.status)?req.body.status:'draft';
  if(status==='published'&&['provider','organization'].includes(req.body.kind||'provider'))return res.status(402).json({code:'SUBSCRIPTION_REQUIRED',error:'Az új szolgáltató megjelenéséhez előfizetés szükséges. Mentsd piszkozatként, majd a szolgáltató saját fiókjából indítsd el az előfizetést.'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const {rows}=await client.query(`INSERT INTO directory_listings(slug,name,kind,short_description,description,city,county,address,online_available,website_url,booking_url,email,phone,price_info,qualifications,specialties,languages,profile_image_id,logo_image_id,verified,featured,status,event_start,event_end,source_url,admin_notes,published_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) RETURNING *`,
      [slug,name,req.body.kind||'provider',req.body.short_description||'',req.body.description||'',req.body.city||'',req.body.county||'',req.body.address||'',!!req.body.online_available,req.body.website_url||'',req.body.booking_url||'',req.body.email||'',req.body.phone||'',req.body.price_info||'',req.body.qualifications||'',req.body.specialties||'',req.body.languages||'Magyar',req.body.profile_image_id||null,req.body.logo_image_id||null,!!req.body.verified,!!req.body.featured,status,req.body.event_start||null,req.body.event_end||null,req.body.source_url||'',req.body.admin_notes||'',status==='published'?new Date():null]);
    const listing=rows[0];
    for(const cat of (req.body.category_slugs||[])){await client.query(`INSERT INTO directory_listing_categories(listing_id,category_id) SELECT $1,id FROM directory_categories WHERE slug=$2 ON CONFLICT DO NOTHING`,[listing.id,cat]);}
    await client.query('COMMIT'); audit('create','directory_listing',listing.id,req.user.email,{name,status}); res.status(201).json(listing);
  }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'Ez a slug már foglalt.'});throw e;}finally{client.release();}
});
app.put('/api/admin/directory/listings/:id', auth, async (req,res)=>{
  const current=await pool.query('SELECT * FROM directory_listings WHERE id=$1',[req.params.id]); if(!current.rows[0])return res.status(404).json({error:'Nem található.'});
  const name=String(req.body.name||'').trim(); if(!name)return res.status(400).json({error:'A név kötelező.'});
  const slug=articleSlug(req.body.slug,name),status=['draft','pending','published','rejected'].includes(req.body.status)?req.body.status:'draft';
  const publishedAt=status==='published'?(current.rows[0].published_at||new Date()):null; const client=await pool.connect();
  try{await client.query('BEGIN');
    const {rows}=await client.query(`UPDATE directory_listings SET slug=$1,name=$2,kind=$3,short_description=$4,description=$5,city=$6,county=$7,address=$8,online_available=$9,website_url=$10,booking_url=$11,email=$12,phone=$13,price_info=$14,qualifications=$15,specialties=$16,languages=$17,profile_image_id=$18,logo_image_id=$19,verified=$20,featured=$21,status=$22,event_start=$23,event_end=$24,source_url=$25,admin_notes=$26,published_at=$27,updated_at=now() WHERE id=$28 RETURNING *`,
      [slug,name,req.body.kind||'provider',req.body.short_description||'',req.body.description||'',req.body.city||'',req.body.county||'',req.body.address||'',!!req.body.online_available,req.body.website_url||'',req.body.booking_url||'',req.body.email||'',req.body.phone||'',req.body.price_info||'',req.body.qualifications||'',req.body.specialties||'',req.body.languages||'Magyar',req.body.profile_image_id||null,req.body.logo_image_id||null,!!req.body.verified,!!req.body.featured,status,req.body.event_start||null,req.body.event_end||null,req.body.source_url||'',req.body.admin_notes||'',publishedAt,req.params.id]);
    if(status==='published'&&!(await client.query('SELECT mental_listing_entitled($1::bigint) AS allowed',[req.params.id])).rows[0].allowed){
      await client.query('ROLLBACK');
      return res.status(402).json({code:'SUBSCRIPTION_REQUIRED',error:'A megjelenéshez aktív előfizetés vagy a meglévő adatlaphoz rögzített díjmentesség szükséges. A szerkesztett adatokat piszkozatként mentheted.'});
    }
    await client.query('DELETE FROM directory_listing_categories WHERE listing_id=$1',[req.params.id]);
    for(const cat of (req.body.category_slugs||[])){await client.query(`INSERT INTO directory_listing_categories(listing_id,category_id) SELECT $1,id FROM directory_categories WHERE slug=$2 ON CONFLICT DO NOTHING`,[req.params.id,cat]);}
    await client.query('COMMIT');audit('update','directory_listing',req.params.id,req.user.email,{name,status});res.json(rows[0]);
  }catch(e){await client.query('ROLLBACK');if(e.code==='23505')return res.status(409).json({error:'Ez a slug már foglalt.'});throw e;}finally{client.release();}
});
app.delete('/api/admin/directory/listings/:id', auth, async(req,res)=>{await pool.query('DELETE FROM directory_listings WHERE id=$1',[req.params.id]);audit('delete','directory_listing',req.params.id,req.user.email);res.json({ok:true})});



function directoryShell(title, body, options = {}) {
  return require('./lib/site-shell.cjs').siteShell(title, body, {
    active: 'szakemberek', bodyClass: 'directory-page',
    styles: ['/catalog-design.css?v=folio-20261123','/provider-gallery.css?v=provider-photos-20261210'], ...options
  });
}

function listingCards(rows) {
  return require('./lib/directory-views.cjs').listingCards(rows);
}

app.get('/szolgaltato/:slug', async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  const {rows}=await pool.query(`SELECT l.*,COALESCE(json_agg(DISTINCT jsonb_build_object('slug',c.slug,'name',c.name,'verification_level',c.verification_level,'group_name',c.group_name)) FILTER(WHERE c.id IS NOT NULL),'[]') AS categories FROM directory_listings l LEFT JOIN directory_listing_categories lc ON lc.listing_id=l.id LEFT JOIN directory_categories c ON c.id=lc.category_id WHERE l.slug=$1 AND l.status='published' AND mental_listing_entitled(l.id) GROUP BY l.id`,[req.params.slug]); const x=rows[0]; if(!x)return next();
  const photos=await providerPhotos.publicForListing(x.id);
  const body = require('./lib/directory-views.cjs').renderProfile({...x,...photos}, {
    contactMarkup: contactService.markup(x),
    ratingsMarkup: require('./lib/rating-views.cjs').renderRatingPanel({slug:x.slug})
  });
  res.type('html').send(directoryShell(x.name, body, {
    canonical:'/szolgaltato/'+encodeURIComponent(x.slug),description:x.short_description || '',
    styles:['/catalog-design.css?v=folio-20261123','/service-ratings.css?v=readers-20261127','/provider-gallery.css?v=provider-photos-20261210'],
    scripts:['/service-ratings.js?v=readers-20261127','/provider-gallery.js?v=provider-photos-20261210']
  }));
});

function escapeHtml(s='') {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]));
}

// Do not expose application code, migrations or research snapshots as static pages.
app.use((req,res,next)=>{let p;try{p=path.posix.normalize(decodeURIComponent(req.path)).toLowerCase();}catch{return res.status(404).end();}if(/^\/(?:cikkek|rovatok|content|docs|research|scripts|lib|migrations|node_modules|\.git|\.github|test|tests)(?:\/|$)/.test(p)||/^\/(?:server\.js|package(?:-lock)?\.json|procfile|dockerfile|readme(?:\.md)?|\.env.*)$/.test(p))return res.status(404).end();next();});
app.use('/admin',(_req,res,next)=>{res.set({'Referrer-Policy':'same-origin','Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'});next();},express.static(path.join(ROOT, 'admin'), { index: 'index.html' }));
app.use(express.static(ROOT, { extensions: ['html'], index: 'index.html' }));

app.use((err, req, res, _next) => {
  const code = safeDbCode(err);
  console.error('[request]', req.path, code);
  if (res.headersSent) return _next(err);
  if (/^(?:ECONN|ETIMEDOUT|ENOTFOUND|EHOST|ENET|DB_CONNECTION|DATABASE_ERROR|08|57P)/.test(code)) return unavailable(req, res);
  res.status(500).json({ error: 'A kérés feldolgozása nem sikerült.', code: 'REQUEST_FAILED' });
});

async function initializeDatabase() {
  dbState.phase = 'migrating';
  try {
    if (!DATABASE_URL) throw Object.assign(new Error('Missing database configuration'), { code: 'DATABASE_URL_MISSING' });
    await migrate();
    await require('./lib/editorial-import.cjs').importEditorialContent({pool,root:ROOT});
    try { await backfillArticleTopics({pool}); }
    catch (error) { console.error('[article-topics] update failed:', safeDbCode(error)); }
    const heroImport = await require('./lib/editorial-hero-import.cjs').importApprovedHeroAssignments({pool,root:ROOT});
    if (heroImport.errors.length) console.error('[editorial-heroes] errors:', heroImport.errors.length);
    dbState.ready = true;
    dbState.phase = 'ready';
    dbState.error = null;
    console.log('Database migrations completed');
  } catch (err) {
    dbState.ready = false;
    dbState.phase = 'failed';
    dbState.error = safeDbCode(err);
    console.error('[db] initialization failed:', dbState.error, 'Check DATABASE_URL, VPC routing and database trusted sources.');
    setTimeout(initializeDatabase, 15000).unref();
  }
}
app.listen(PORT, '0.0.0.0', () => {
  console.log('MENTÁL.hu CMS listening on 0.0.0.0:' + PORT);
  initializeDatabase();
});
