'use strict';

// Real HTTP routes and migrations, restricted to an isolated local schema.
// Outbound mail, billing and invoicing are disabled in this fixture.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {Pool}=require('pg');
const database=new URL(process.env.TEST_DATABASE_URL || 'http://invalid');
assert(['postgres:','postgresql:'].includes(database.protocol)&&['127.0.0.1','localhost','[::1]'].includes(database.hostname)&&/test/i.test(database.pathname),'Disposable loopback test database required');
for(const key of ['options','ssl','sslmode','sslcert','sslkey','sslrootcert'])database.searchParams.delete(key);
const schema='editorial_admin_test_'+crypto.randomBytes(8).toString('hex');
const control=new Pool({connectionString:database.toString(),ssl:false});
const db=new Pool({connectionString:database.toString(),ssl:false,options:'-c search_path='+schema});
database.searchParams.set('options','-c search_path='+schema);
const root=path.resolve(__dirname,'..'),password=crypto.randomBytes(24).toString('hex');
const cookies=new Map();let csrf='',base='',child,created=false,output='';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function request(route,{method='GET',body,admin=true,token=true,origin=base}={}){
  const response=await fetch(base+route,{method,signal:AbortSignal.timeout(15000),headers:{Origin:origin,...(admin?{Cookie:[...cookies].map(([key,value])=>key+'='+value).join('; ')}:{}),...(token?{'X-Provider-CSRF':csrf}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(admin)for(const cookie of response.headers.getSetCookie()){const pair=cookie.split(';')[0],at=pair.indexOf('=');cookies.set(pair.slice(0,at),pair.slice(at+1));}
  const text=await response.text(),data=response.headers.get('content-type')?.includes('application/json')?JSON.parse(text):text;
  if(data?.csrf_token)csrf=data.csrf_token;
  return {status:response.status,body:data,headers:response.headers};
}
const pin=(id,position,options={})=>request('/api/admin/articles/'+id+'/home-position',{method:'PATCH',body:{homepage_position:position},...options});
const coverLinks=html=>{
  const section=html.match(/<section\b[^>]*id="friss-cikkek"[^>]*>[\s\S]*?<\/section>/)?.[0]||'';
  return [...new Set([...section.matchAll(/href="(\/cikk\/[^\"]+)"/g)].map(match=>match[1]))];
};
async function main(){
  await control.query('CREATE SCHEMA '+schema);created=true;
  base='http://127.0.0.1:'+await freePort();
  const env={...process.env,DATABASE_URL:database.toString(),PGOPTIONS:'-c search_path='+schema,PGSSLMODE:'disable',PGSSLROOTCERT:'',DATABASE_CA_CERT:'',PORT:new URL(base).port,NODE_ENV:'test',MENTAL_PUBLIC_URL:base,
    CMS_JWT_SECRET:crypto.randomBytes(48).toString('hex'),CONTACT_DATA_KEY:crypto.randomBytes(48).toString('hex'),CMS_ADMIN_EMAIL:'admin@example.test',CMS_ADMIN_PASSWORD:password,CMS_ADMIN_PASSWORD_HASH:'',
    SMTP_HOST:'',SMTP_USER:'',SMTP_PASSWORD:'',SMTP_FROM:'',SMTP_URL:'',RESEND_API_KEY:'',BREVO_API_KEY:'',CONTACT_FROM_EMAIL:'',MAIL_FROM:'',BARION_POS_KEY:'',BARION_PAYMENTS_ENABLED:'0',BARION_RECURRING_ENABLED:'0',ECEG_API_KEY:'',ECEG_ENABLED:'0'};
  child=spawn(process.execPath,['server.js'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
  const collect=value=>{output=(output+value).slice(-60000);};child.stdout.on('data',collect);child.stderr.on('data',collect);
  let ready=false;for(let i=0;i<200;i++){assert.equal(child.exitCode,null,'Fixture server stopped: '+output);try{if((await request('/health/ready')).status===200){ready=true;break;}}catch{}await wait(150);}assert(ready,output);
  assert.equal((await request('/api/admin/articles',{admin:false})).status,401);
  assert.equal((await request('/api/admin/login',{method:'POST',body:{email:'admin@example.test',password}})).status,200);
  assert.equal((await request('/api/admin/directory/submissions/session')).status,200);assert(csrf);
  const seeded=(await db.query(`INSERT INTO articles(slug,title,category,excerpt,content_html,status,published_at)
    SELECT 'placement-fixture-'||n,'Elhelyezési teszt '||n,'Pszichológia','Bevezető','<p>Teszt</p>','published',now()-n*interval '1 minute' FROM generate_series(1,45) n RETURNING *`)).rows;
  const item=n=>seeded.find(row=>row.slug==='placement-fixture-'+n),old=item(45),next=item(44);
  assert.equal((await pin(old.id,1,{admin:false})).status,401);
  assert.equal((await pin(old.id,1,{token:false})).status,403);
  assert.equal((await pin(old.id,1,{origin:'https://foreign.example'})).status,403);
  for(const value of [0,6,'01',false,{}])assert.equal((await pin(old.id,value)).status,400);
  assert.equal((await pin(old.id,1)).status,200);
  assert.equal((await pin(next.id,4)).status,200);
  let links=coverLinks((await request('/',{admin:false})).body);
  assert.equal(links[0],'/cikk/'+old.slug);assert.equal(links[3],'/cikk/'+next.slug);assert.equal(new Set(links).size,5);
  const publicIndex=await request('/api/public/articles?paginated=true&limit=50',{admin:false});
  assert.notEqual(publicIndex.body.items[0].id,old.id,'Archive order stays chronological');
  const positions=await request('/api/admin/articles');assert.equal(positions.body.find(row=>row.id===old.id).homepage_position,1);
  assert.equal((await pin(item(2).id,1)).body.replaced_article_id,old.id);
  assert.equal((await request('/api/admin/articles/'+old.id)).body.homepage_position,null);
  const concurrent=await Promise.all([pin(item(3).id,2),pin(item(4).id,2)]);assert(concurrent.every(r=>r.status===200));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM article_homepage_positions WHERE position=2')).rows[0].n,1);
  assert.equal((await pin(item(5).id,5)).status,200);
  await db.query("UPDATE articles SET published_at=now()+interval '1 day' WHERE id=$1",[item(5).id]);
  assert(!(coverLinks((await request('/',{admin:false})).body)).includes('/cikk/'+item(5).slug),'Future articles never leak from saved placements');
  assert.equal((await pin(item(5).id,3)).status,409);
  await db.query("UPDATE articles SET status='draft' WHERE id=$1",[next.id]);
  assert(!(coverLinks((await request('/',{admin:false})).body)).includes('/cikk/'+next.slug),'Drafts never leak from saved placements');

  const rich={title:'Szerkesztői próba',slug:'editorial-rich-fixture',category:'Pszichológia',excerpt_html:'<p><strong>Őrizzük &amp; értsük.</strong> <a href="javascript:alert(1)">Próba</a></p><script>window.XSS=1</script>',content_html:'<h2>Alcím</h2><p><em>Megőrzött törzs.</em></p><img src="https://foreign.example/a.jpg" onerror="alert(1)">',status:'published',homepage_position:3};
  const saved=await request('/api/admin/articles',{method:'POST',body:rich});assert.equal(saved.status,201,JSON.stringify(saved.body));
  assert.equal(saved.body.excerpt,'Őrizzük & értsük. Próba');assert.match(saved.body.excerpt_html,/<strong>/);assert.doesNotMatch(saved.body.excerpt_html,/javascript|script>/);assert.doesNotMatch(saved.body.content_html,/onerror|foreign.example/);assert.equal(saved.body.homepage_position,3);
  const articleId=saved.body.id,read=await request('/cikk/'+rich.slug,{admin:false});assert.equal(read.status,200);assert.match(read.body,/<div class="reader-lead"><p><strong>Őrizzük &amp; értsük\.<\/strong>/);
  assert.equal((await request('/api/public/articles?paginated=true&q='+encodeURIComponent('Őrizzük'))).body.total,1);
  const badSave=await request('/api/admin/articles/'+articleId,{method:'PUT',body:{...rich,title:'Visszagörgetendő módosítás',status:'draft'}});
  assert.equal(badSave.status,409);assert.equal((await request('/api/admin/articles/'+articleId)).body.title,rich.title,'Content and placement roll back together');
  assert.equal((await request('/api/admin/articles',{method:'POST',body:{...rich,slug:'invalid-draft-placement',status:'draft'}})).status,409);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM articles WHERE slug='invalid-draft-placement'")).rows[0].n,0,'Failed placement cannot leave a partial draft');
  await db.query("UPDATE articles SET excerpt='MCP által frissített egyszerű bevezető.' WHERE id=$1",[articleId]);
  assert.equal((await request('/api/admin/articles/'+articleId)).body.excerpt_html,'','Older clients cannot leave a stale formatted introduction');
  const {excerpt_html,homepage_position,...oldClient}=rich;
  const unpublished=await request('/api/admin/articles/'+articleId,{method:'PUT',body:{...oldClient,excerpt:'Régi kliens.',status:'draft'}});assert.equal(unpublished.status,200);assert.equal(unpublished.body.homepage_position,null);
  assert.equal((await request('/cikk/'+rich.slug,{admin:false})).status,404);

  await db.query("UPDATE articles SET publication_origin='provider_publication' WHERE id=$1",[item(6).id]);
  assert.equal((await pin(item(6).id,5)).status,200,'Reviewed published member articles can be placed without changing their content');
  assert.equal((await request('/api/admin/articles/'+item(6).id,{method:'PUT',body:{...oldClient,status:'published'}})).status,409,'Ordinary CMS cannot bypass the member approval/payment workflow');
  assert.equal((await request('/api/admin/articles/'+item(6).id,{method:'DELETE'})).status,409);
  assert.equal((await pin(item(6).id,null)).status,200);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM provider_publication_payments')).rows[0].n,0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM newsletter_mail_jobs')).rows[0].n,0);
  console.log('EDITORIAL_ADMIN_DB_OK',JSON.stringify({exactPositions:true,oldPinnedIncluded:true,noRepeats:true,archiveChronological:true,concurrentPlacement:true,authCsrfOrigin:true,draftsAndFutureHidden:true,atomicContentAndPlacement:true,richIntroRoundtrip:true,staleRichCleared:true,memberWorkflowPreserved:true,emailsSent:0,paymentsMade:0}));
}
main().catch(error=>{console.error(error.stack);console.error(output);process.exitCode=1;}).finally(async()=>{
  if(child&&child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await Promise.race([done,wait(2000)]);if(child.exitCode===null)child.kill('SIGKILL');}
  await db.end();if(created)await control.query('DROP SCHEMA '+schema+' CASCADE');await control.end();
});
