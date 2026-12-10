'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {Pool} = require('pg');
const {buildDatabaseConfig} = require('../lib/database-config.cjs');
const {chromium} = require(process.env.BROWSER_TOOLS || 'playwright');
const root = path.resolve(__dirname, '..');
const database = new URL(process.env.DATABASE_URL || 'http://invalid');
assert(['127.0.0.1','localhost'].includes(database.hostname) && /test/.test(database.pathname), 'Disposable local test database required');
const pool = new Pool(buildDatabaseConfig());
const base = 'http://127.0.0.1:18084';
const secret = crypto.randomBytes(48).toString('hex');
const password = crypto.randomBytes(24).toString('hex');
const wait = ms => new Promise(r=>setTimeout(r,ms));
let server, browser, output = '', session = '', draftId;
const ids = [];
const req = (url,options={}) => fetch(base+url,{...options,signal:AbortSignal.timeout(20000)});
async function json(url,options={}) { const response = await req(url,options); assert.equal(response.status,200,url+' '+output); return response.json(); }
async function page(url,options={}) { const response = await req(url,options); assert.equal(response.status,200,url+' '+output); return response.text(); }
const apiOptions = (method,data) => ({method,headers:{'Content-Type':'application/json',Cookie:session},body:JSON.stringify(data)});
async function dbCleanupSource(id){await pool.query('DELETE FROM article_sources WHERE id=$1',[id]);}
const articleClassCount = (markup, className) => [...markup.matchAll(/<article\b[^>]*class="([^"]*)"/g)].filter(match=>match[1].split(/\s+/).includes(className)).length;
const articleLinks = markup => [...new Set([...markup.matchAll(/\bhref="(\/cikk\/[^"]+)"/g)].map(match=>match[1]))];
function homeSection(markup, id) {
  const match = markup.match(new RegExp('<section\\b[^>]*\\bid="'+id+'"[^>]*>[\\s\\S]*?<\\/section>'));
  return match ? match[0] : '';
}

async function start() {
  server = spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,PORT:'18084',NODE_ENV:'test',CMS_JWT_SECRET:secret,CMS_ADMIN_EMAIL:'admin@example.test',CMS_ADMIN_PASSWORD:password},stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',x=>output+=x); server.stderr.on('data',x=>output+=x);
  for (let i=0;i<100;i++) { assert.equal(server.exitCode,null,output); try { if((await req('/health/ready')).ok) return; } catch {} await wait(200); }
  throw new Error('Server did not become ready: '+output);
}
async function stop() {
  if(server && server.exitCode === null) { const done=once(server,'exit');server.kill('SIGTERM');await Promise.race([done,wait(2000)]);if(server.exitCode===null)server.kill('SIGKILL'); }
}

(async()=>{
  await start();
  const initial = await json('/api/public/articles?paginated=true&limit=50');
  const legacyFiles = fs.readdirSync(path.join(root,'cikkek')).filter(x=>x.endsWith('.html'));
  const baselineTotal = initial.total;
  const legacyItems = JSON.parse(JSON.stringify((await pool.query("SELECT * FROM articles WHERE publication_origin='legacy' ORDER BY id")).rows)).map(require('../lib/public-articles.cjs').publicArticle);
  assert.equal(legacyItems.length,legacyFiles.length,'Every already published legacy article is imported');
  assert(baselineTotal>=legacyFiles.length);
  assert.equal(legacyItems.filter(a=>a.published_at).length,8,'Only original known dates are shown');
  assert(legacyItems.filter(a=>a.published_at).every(a=>a.published_at.startsWith('2026-09-10')),'Import must not manufacture freshness');
  assert(legacyItems.every(a=>a.hero_url.startsWith('/assets/')));
  const home = await page('/');
  const expectedHomeTotal=Math.min(baselineTotal,35), expectedFeatured=Math.min(baselineTotal,5);
  const expectedLower=Math.min(Math.max(baselineTotal-5,0),15), expectedContinued=Math.min(Math.max(baselineTotal-20,0),15);
  const homeFeatured=homeSection(home,'friss-cikkek'), homeLower=homeSection(home,'cikkek'), homeContinued=homeSection(home,'tovabbi-cikkek');
  assert.equal(articleClassCount(home,'story'),expectedHomeTotal);
  assert.equal(articleClassCount(homeFeatured,'story'),expectedFeatured);
  assert.equal(articleClassCount(homeFeatured,'story-compact'),Math.max(0,expectedFeatured-1));
  assert.equal(articleClassCount(homeLower,'article-card'),expectedLower);
  assert.equal(articleClassCount(homeContinued,'article-card'),expectedContinued);
  const expectedHomeUrls=initial.items.slice(0,35).map(article=>article.url);
  const renderedHomeUrls=[...articleLinks(homeFeatured),...articleLinks(homeLower),...articleLinks(homeContinued)];
  assert.equal(new Set(renderedHomeUrls).size,expectedHomeTotal,'No article repeats between featured and either grid');
  assert.deepEqual(renderedHomeUrls,expectedHomeUrls,'Homepage preserves the newest published article order');
  const homeOrder=[home.indexOf('id="friss-cikkek"'),home.search(/<form\b[^>]*action="\/kereses"/),home.indexOf('id="cikkek"'),home.indexOf('id="pause-title"'),home.indexOf('<!-- home-more-articles:start -->'),home.indexOf('id="kategoriak"'),home.indexOf('id="tudastar"')];
  assert(homeOrder.every((position,index)=>position>=0 && (index===0 || position>homeOrder[index-1])),'Home order: cover, expert search, first grid, pause, continuation, categories, knowledge');
  assert(home.includes('href="/cikkek"'));
  const archive = await page('/cikkek');
  assert.equal(articleClassCount(archive,'story-grid'),Math.min(baselineTotal,12));
  const first = await json('/api/public/articles?paginated=true&limit=3');
  const second = await json('/api/public/articles?paginated=true&limit=3&page=2');
  assert.equal(second.page,2);assert.equal(second.items.length,3);
  assert(!second.items.some(a=>first.items.some(b=>a.id===b.id)));
  assert.equal((await json('/api/public/articles?limit=NaN')).length,Math.min(baselineTotal,12));
  const search = await json('/api/public/articles?paginated=true&q='+encodeURIComponent('szorongás'));
  assert(search.total>=1);
  const searchPage = await page('/cikkek?q='+encodeURIComponent('szorongás'));
  assert.deepEqual(articleLinks(searchPage),search.items.map(article=>article.url),'Search archive matches the current paginated API results');
  const legacySearchTitle = 'A szorongás nem mindig látványos';
  assert((await page('/cikkek?q='+encodeURIComponent(legacySearchTitle))).includes(legacySearchTitle),'Older articles remain discoverable by title as the archive grows');
  const allOld = legacyItems;
  for(const a of allOld) {
    const article=await page(a.url);assert(article.includes(a.title));assert(article.includes('href="/cikkek"'));
    const legacy=await req('/cikkek/'+a.slug+'.html',{redirect:'manual'});assert.equal(legacy.status,301);assert.equal(legacy.headers.get('location'),a.url);
  }
  assert.equal((await req('/content/approved-articles/unapproved.json')).status,404);
  assert.equal((await req('/docs/editorial-publishing.md')).status,404);
  assert.equal((await req('/api/admin/articles')).status,401);
  const login=await req('/api/admin/login',apiOptions('POST',{email:'admin@example.test',password}));assert.equal(login.status,200);
  session=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const data={title:'CI cikk – csak izolált teszt',slug:'ci-editorial-only',category:'Kutatások',excerpt:'Izolált ellenőrzés, nem valódi kutatási eredmény.',content_html:'<p>Izolált tesztváltozat.</p><script>window.XSS=true</script>',author_name:'CI',status:'draft'};
  const create=await req('/api/admin/articles',apiOptions('POST',data));assert.equal(create.status,201);
  const draft=await create.json();draftId=draft.id;ids.push(draftId);assert.equal(draft.status,'draft');assert(!draft.content_html.includes('<script'));
  assert.equal((await req('/cikk/'+data.slug)).status,404);
  assert.equal((await req('/api/admin/articles/'+draftId+'/preview')).status,401);
  const preview=await req('/api/admin/articles/'+draftId+'/preview',{headers:{Cookie:session}});assert.equal(preview.status,200);assert(preview.headers.get('x-robots-tag').includes('noindex'));assert(preview.headers.get('cache-control').includes('no-store'));assert((await preview.text()).includes('Ez a piszkozat nem nyilvános.'));
  assert(!(await page('/')).includes(data.title));assert.equal((await json('/api/public/articles?paginated=true')).total,baselineTotal);
  const publish=await req('/api/admin/articles/'+draftId,apiOptions('PUT',{...data,status:'published'}));assert.equal(publish.status,200);
  assert.equal((await json('/api/public/articles?limit=1'))[0].id,draftId);
  assert((await page('/')).includes(data.title));assert((await page('/cikkek')).includes(data.title));assert((await page('/cikk/'+data.slug)).includes('Izolált tesztváltozat.'));
  const unpublish=await req('/api/admin/articles/'+draftId,apiOptions('PUT',data));assert.equal(unpublish.status,200);
  assert.equal((await req('/cikk/'+data.slug)).status,404);
  assert.equal((await req('/cikkek/'+data.slug+'.html')).status,404);
  assert(!(await page('/')).includes(data.title));

  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  const browserPage=await context.newPage();const errors=[];
  browserPage.on('pageerror',e=>errors.push(e.message));
  fs.mkdirSync(path.join(root,'test-artifacts'),{recursive:true});
  await browserPage.goto(base+'/',{waitUntil:'networkidle'});
  await browserPage.locator('#cikkek').screenshot({path:'test-artifacts/articles-home-desktop.png'});
  assert.equal(await browserPage.locator('#cikkek .story').count(),expectedLower);
  assert.equal(await browserPage.locator('#tovabbi-cikkek .story').count(),expectedContinued);
  const browserHomeUrls=await browserPage.locator('#friss-cikkek .story-link, #cikkek .story-link, #tovabbi-cikkek .story-link').evaluateAll(links=>links.map(link=>link.getAttribute('href')));
  assert.deepEqual(browserHomeUrls,expectedHomeUrls,'Browser renders 5 + 15 + 15 distinct latest stories');
  for(const [selector,expected] of [['#cikkek',expectedLower],['#tovabbi-cikkek',expectedContinued]]) {
    if(expected===15) {
      const layout=await browserPage.locator(selector+' .article-grid').evaluate(grid=>({columns:getComputedStyle(grid).gridTemplateColumns.split(/\s+/).length,rows:new Set([...grid.querySelectorAll(':scope > article')].map(card=>Math.round(card.getBoundingClientRect().top))).size}));
      assert.deepEqual(layout,{columns:3,rows:5},selector+' must have three columns and five rows on desktop');
    }
  }
  if(expectedContinued)await browserPage.locator('#tovabbi-cikkek').screenshot({path:'test-artifacts/articles-home-more-desktop.png'});
  await browserPage.locator('.dir-nav').getByRole('link',{name:'Magazin',exact:true}).click();
  await browserPage.waitForURL('**/cikkek');
  await browserPage.screenshot({path:'test-artifacts/articles-index-desktop.png',fullPage:true});
  await browserPage.getByRole('searchbox').fill('szorongás');
  await browserPage.locator('.article-filters').getByRole('button').click();
  await browserPage.waitForURL('**/cikkek?*');
  assert(await browserPage.locator('.articles-grid .story').count()>=1);
  await browserPage.locator('.story-link').first().click();await browserPage.waitForURL('**/cikk/*');
  await browserPage.screenshot({path:'test-artifacts/article-desktop.png',fullPage:true});
  const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:1});
  const mp=await mobile.newPage();mp.on('pageerror',e=>errors.push(e.message));
  for(const route of ['/','/cikkek',allOld[0].url]) {
    await mp.goto(base+route,{waitUntil:'networkidle'});
    assert(await mp.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'Mobile overflow '+route);
  }
  await mp.goto(base+'/',{waitUntil:'networkidle'});
  await mp.locator('#cikkek').screenshot({path:'test-artifacts/articles-home-mobile.png'});
  assert.equal(await mp.locator('#cikkek .story').count(),expectedLower);
  assert.equal(await mp.locator('#tovabbi-cikkek .story').count(),expectedContinued);
  if(expectedContinued)await mp.locator('#tovabbi-cikkek').screenshot({path:'test-artifacts/articles-home-more-mobile.png'});
  await mp.locator('.mobile-menu summary').click();
  await mp.locator('.mobile-menu').getByRole('link',{name:'Magazin',exact:true}).click();await mp.waitForURL('**/cikkek');
  await mp.screenshot({path:'test-artifacts/articles-index-mobile.png',fullPage:true});
  const authLogin=await context.request.post(base+'/api/admin/login',{data:{email:'admin@example.test',password}});assert.equal(authLogin.status(),200);
  await browserPage.goto(base+'/admin/',{waitUntil:'networkidle'});
  await browserPage.locator('[data-view=articles]').click();
  await browserPage.locator('#newArticleBtn').click();
  assert.equal(await browserPage.locator('#status').inputValue(),'draft');
  await browserPage.locator('#title').fill('CI böngészős piszkozat');
  const introEditor=browserPage.getByRole('textbox',{name:'Bevezető – vizuális szerkesztő',exact:true});
  const bodyEditor=browserPage.getByRole('textbox',{name:'Cikk törzse – vizuális szerkesztő',exact:true});
  await introEditor.fill('Tesztkörnyezet.');
  await introEditor.press('ControlOrMeta+a');
  await browserPage.locator('[data-editor="excerpt"]').getByRole('button',{name:'Félkövér',exact:true}).click();
  assert.equal(await introEditor.locator('strong').innerText(),'Tesztkörnyezet.');
  await bodyEditor.fill('Privát tesztpiszkozat.');
  await bodyEditor.press('ControlOrMeta+a');
  await browserPage.locator('[data-editor="body"]').getByRole('button',{name:'Dőlt',exact:true}).click();
  assert.equal(await bodyEditor.locator('em').innerText(),'Privát tesztpiszkozat.');
  await browserPage.getByRole('button',{name:'Cikk törzse – HTML nézet',exact:true}).click();
  const richBody='<h2>Szerkesztői alcím</h2><p><em>Privát tesztpiszkozat.</em></p><figure class="reader-figure"><img src="'+legacyItems[0].hero_url+'" alt="Izolált meglévő kép"><figcaption>Megőrzött képaláírás.</figcaption></figure><video controls><source src="/video/ai-identitasvesztes.mp4" type="video/mp4">Videó alternatív szövege.</video>';
  await browserPage.locator('#contentHtmlSource').fill(richBody);
  await browserPage.getByRole('button',{name:'Cikk törzse – Vizuális nézet',exact:true}).click();
  assert.equal(await bodyEditor.locator('h2').innerText(),'Szerkesztői alcím');
  assert.equal(await bodyEditor.locator('figcaption').innerText(),'Megőrzött képaláírás.');
  assert.equal(await bodyEditor.locator('video source').getAttribute('src'),'/video/ai-identitasvesztes.mp4');
  await bodyEditor.locator('p').click();
  await browserPage.keyboard.press('End');
  await browserPage.keyboard.type(' Szerkesztve.');
  await browserPage.locator('#articleForm button[type=submit], #articleForm button.primary').last().click();
  await browserPage.locator('#editorMsg').filter({hasText:/mentve/i}).waitFor();
  const browserDraftId=await browserPage.locator('#articleId').inputValue();ids.push(browserDraftId);
  assert(browserDraftId);assert.equal((await json('/api/public/articles?paginated=true')).total,baselineTotal);
  const browserSaved=await context.request.get(base+'/api/admin/articles/'+browserDraftId).then(response=>response.json());
  assert.equal(browserSaved.excerpt,'Tesztkörnyezet.');assert.match(browserSaved.excerpt_html,/<strong>Tesztkörnyezet\.<\/strong>/);
  assert.match(browserSaved.content_html,/<figcaption>Megőrzött képaláírás\.<\/figcaption>/);assert.match(browserSaved.content_html,/Szerkesztve/);assert.match(browserSaved.content_html,/<video/);
  await browserPage.locator('#status').selectOption('published');
  await browserPage.locator('#homepagePosition').selectOption('1');
  await browserPage.locator('#articleSaveBtn').click();
  await browserPage.locator('#editorMsg').filter({hasText:/1\. helyén rögzítve/}).waitFor();
  assert.equal(articleLinks(homeSection(await page('/'),'friss-cikkek'))[0],'/cikk/'+browserSaved.slug);
  await browserPage.locator('#articleBackBtn').click();
  const placement=browserPage.locator('[data-home-position-article="'+browserDraftId+'"]');
  await placement.selectOption('4');
  await browserPage.locator('#articlePlacementMessage').filter({hasText:/4\. helyén rögzítve/}).waitFor();
  assert.equal(articleLinks(homeSection(await page('/'),'friss-cikkek'))[3],'/cikk/'+browserSaved.slug);
  await browserPage.locator('[data-home-position-article="'+browserDraftId+'"]').selectOption('');
  await browserPage.locator('#articlePlacementMessage').filter({hasText:/feloldottuk/}).waitFor();
  await browserPage.locator('[data-edit="'+browserDraftId+'"]').click();
  await browserPage.locator('#status').selectOption('draft');
  await browserPage.locator('#articleSaveBtn').click();
  await browserPage.locator('#editorMsg').filter({hasText:/piszkozat elmentve/i}).waitFor();

  await browserPage.locator('[data-view="articleSources"]').click();
  await browserPage.locator('[data-source-list]').getByRole('button',{name:'PubMed',exact:true}).waitFor();
  assert.equal(await browserPage.locator('[data-source-row]').count(),3);
  await browserPage.locator('[data-source-new]').click();
  await browserPage.locator('[data-source-form] [name="name"]').fill('CI izolált forrás');
  await browserPage.locator('[data-source-form] [name="url"]').fill('https://example.org/mental-ci-research');
  await browserPage.locator('[data-source-form] [name="source_type"]').selectOption('journal');
  await browserPage.locator('[data-source-form] [name="description"]').fill('Izolált tesztleírás.');
  await browserPage.locator('[data-source-form] [name="admin_notes"]').fill('Privát CI megjegyzés.');
  await browserPage.locator('[data-source-form] button[type="submit"]').click();
  await browserPage.locator('[data-source-list]').getByRole('button',{name:'CI izolált forrás',exact:true}).waitFor();
  const publicSources=await json('/api/public/article-sources');const newSource=publicSources.items.find(source=>source.name==='CI izolált forrás');assert(newSource);assert(!JSON.stringify(publicSources).includes('Privát CI megjegyzés'));
  await browserPage.locator('[data-source-row="'+newSource.id+'"] [data-source-toggle]').click();
  await browserPage.locator('[data-source-row="'+newSource.id+'"] .badge').filter({hasText:'Szüneteltetett'}).waitFor();
  assert(!(await json('/api/public/article-sources')).items.some(source=>source.id===newSource.id));
  await dbCleanupSource(newSource.id);
  assert.deepEqual(errors,[],'Browser JavaScript exceptions');
  await mobile.close();await context.close();await browser.close();browser=null;

  const original=allOld[0];
  await pool.query('UPDATE articles SET title=$1,status=$2 WHERE id=$3',[original.title+' CI-EDIT','draft',original.id]);
  await stop();await start();
  const edited=(await pool.query('SELECT title,status FROM articles WHERE id=$1',[original.id])).rows[0];
  assert.equal(edited.title,original.title+' CI-EDIT');assert.equal(edited.status,'draft');
  assert.equal((await req('/cikkek/'+original.slug+'.html')).status,404);
  assert.equal((await req('/cikkek//'+original.slug+'.html')).status,404,'Normalized static paths must not leak unpublished articles');
  await pool.query('UPDATE articles SET title=$1,status=$2 WHERE id=$3',[original.title,'published',original.id]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM articles WHERE publication_origin='legacy'")).rows[0].n,legacyFiles.length);
  const report={ok:true,legacyArticles:legacyFiles.length,baselineTotal,originalDatesPreserved:true,serverRenderedHome:true,homeFeatured:expectedFeatured,homeFirstGrid:expectedLower,homeContinuationGrid:expectedContinued,homeNoRepeats:true,archiveSearch:true,pagination:true,draftHidden:true,privatePreview:true,publishUpdatesHome:true,unpublishHidesLegacyUrl:true,restartPreservesCmsEdits:true,desktopAndMobile:true,browserAdminDraftCreation:true,browserRichText:true,browserMediaRoundtrip:true,browserHomepagePlacement:true,browserSourceRegistry:true,browserErrors:errors,realResearchArticlesPublished:0};
  fs.writeFileSync(path.join(root,'articles-test-report.json'),JSON.stringify(report,null,2));
  console.log('ARTICLE_TESTS_OK',JSON.stringify(report));
})().catch(error=>{console.error(error.stack);console.error(output);process.exitCode=1;}).finally(async()=>{
  if(browser)await browser.close();await stop();
  if(ids.length)await pool.query('DELETE FROM articles WHERE id=ANY($1::bigint[])',[ids]);
  await pool.end();
});
