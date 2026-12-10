'use strict';

const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const cookieParser=require('cookie-parser');
const {Pool}=require('pg');
const {createArticleSourceService}=require('../lib/article-sources.cjs');
const {createProviderAccountService}=require('../lib/provider-accounts.cjs');
const connectionString=process.env.TEST_DATABASE_URL;
assert(connectionString,'TEST_DATABASE_URL must identify a disposable PostgreSQL database');
const database=new URL(connectionString);
assert(['postgres:','postgresql:'].includes(database.protocol)&&['localhost','127.0.0.1','[::1]'].includes(database.hostname)&&/test/i.test(database.pathname),'Disposable loopback PostgreSQL required');
const schema='article_sources_test_'+crypto.randomBytes(8).toString('hex');
const control=new Pool({connectionString,ssl:false});
const pool=new Pool({connectionString,ssl:false,options:'-c search_path='+schema+',pg_catalog'});
const migration=fs.readFileSync(path.join(__dirname,'../migrations/031_article_sources.sql'),'utf8');
const dbState={ready:true},audit=[],adminSecret=crypto.randomBytes(24).toString('hex');
let server,base,created=false;
function client(admin=false){
  const cookies=new Map();let csrf='';
  return {async request(url,{method='GET',body,origin,withCsrf=true}={}){
    const response=await fetch(base+url,{method,headers:{Origin:origin||base,Cookie:[...cookies].map(([key,value])=>key+'='+value).join('; '),...(admin?{'X-Isolated-Admin':adminSecret}:{}),...(withCsrf&&csrf?{'X-Provider-CSRF':csrf}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    for(const entry of response.headers.getSetCookie()){const [name,value]=entry.split(';')[0].split('=');cookies.set(name,value);}
    const data=await response.json();if(data.csrf_token)csrf=data.csrf_token;
    return {status:response.status,body:data,headers:response.headers};
  }};
}
const baseInput={name:'Teszt kutatási forrás',url:'https://journals.example.org/new-study',source_type:'journal',description:'Nyilvános forrásleírás',admin_notes:'Belső jegyzet: ezt a figyelő nem kapja meg.',enabled:true,priority:50};
async function main(){
  await control.query('CREATE SCHEMA '+schema);created=true;await pool.query(migration);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM article_sources')).rows[0].n,3);
  assert.deepEqual((await pool.query('SELECT url FROM article_sources ORDER BY priority')).rows.map(row=>row.url),['https://pubmed.ncbi.nlm.nih.gov/','https://europepmc.org/','https://www.nimh.nih.gov/news']);
  await pool.query("UPDATE article_sources SET admin_notes='Szerkesztő által módosítva',enabled=false WHERE seed_key='watcher-nimh'");
  await pool.query(migration);
  assert.equal((await pool.query("SELECT admin_notes FROM article_sources WHERE seed_key='watcher-nimh'")).rows[0].admin_notes,'Szerkesztő által módosítva','Reapplying seed does not overwrite editorial changes');
  await pool.query("UPDATE article_sources SET enabled=true WHERE seed_key='watcher-nimh'");
  const app=express();app.use(express.json());app.use(cookieParser());
  const accounts=createProviderAccountService({pool,dbState,secret:'isolated-source-registry-secret',baseUrl:'http://127.0.0.1',env:{NODE_ENV:'test'},mailer:{ready:async()=>false,send:async()=>{throw new Error('No external messages allowed');},seal:JSON.stringify,unseal:JSON.parse}});
  const auth=(req,res,next)=>{if(req.get('X-Isolated-Admin')!==adminSecret)return res.status(401).json({error:'Authentication required'});req.user={email:'admin@example.test'};next();};
  const service=createArticleSourceService({pool,dbState,auth,accounts,audit:(...args)=>audit.push(args)});service.register(app);
  server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});base='http://127.0.0.1:'+server.address().port;
  const anonymous=client(),admin=client(true);
  assert.equal((await anonymous.request('/api/admin/article-sources')).status,401);
  assert.equal((await anonymous.request('/api/admin/article-sources',{method:'POST',body:baseInput})).status,401);
  let publicList=await anonymous.request('/api/public/article-sources');assert.equal(publicList.status,200);assert.equal(publicList.body.total,3);assert.match(publicList.headers.get('cache-control'),/no-store/);
  assert(!JSON.stringify(publicList.body).includes('admin_notes'));assert(!JSON.stringify(publicList.body).includes('Automation_'));assert(!JSON.stringify(publicList.body).includes('Szerkesztő által'));
  const list=await admin.request('/api/admin/article-sources');assert.equal(list.status,200);assert(list.body.csrf_token);assert.equal(list.body.items.length,3);assert.match(list.headers.get('cache-control'),/no-store/);
  assert.equal((await admin.request('/api/admin/article-sources',{method:'POST',body:baseInput,withCsrf:false})).status,403);
  assert.equal((await admin.request('/api/admin/article-sources',{method:'POST',body:baseInput,origin:'https://hostile.example.org'})).status,403);
  assert.equal((await admin.request('/api/admin/article-sources',{method:'POST',body:{...baseInput,url:'javascript:alert(1)'}})).status,400);
  assert.equal((await admin.request('/api/admin/article-sources',{method:'POST',body:{...baseInput,origin:'research_watcher'}})).status,400);
  const result=await admin.request('/api/admin/article-sources',{method:'POST',body:baseInput});assert.equal(result.status,201,JSON.stringify(result.body));
  const row=result.body.item;assert.equal(row.revision,1);assert.equal(row.origin,'admin');assert.equal(row.admin_notes,baseInput.admin_notes);
  assert.equal((await admin.request('/api/admin/article-sources',{method:'POST',body:baseInput})).status,409,'Duplicate canonical URL is rejected');
  publicList=await anonymous.request('/api/public/article-sources');assert.equal(publicList.body.total,4);assert(!JSON.stringify(publicList.body).includes(baseInput.admin_notes));
  const updates=await Promise.all([
    admin.request('/api/admin/article-sources/'+row.id,{method:'PUT',body:{...baseInput,description:'Első változat',revision:1}}),
    admin.request('/api/admin/article-sources/'+row.id,{method:'PUT',body:{...baseInput,description:'Második változat',revision:1}})
  ]);
  assert.deepEqual(updates.map(item=>item.status).sort(),[200,409],'Concurrent writes cannot silently overwrite one another');
  let current=updates.find(item=>item.status===200).body.item;assert.equal(current.revision,2);
  assert.equal((await admin.request('/api/admin/article-sources/'+row.id,{method:'DELETE',body:{revision:1}})).status,409,'Stale delete cannot remove a newer edit');
  current=(await admin.request('/api/admin/article-sources/'+row.id,{method:'PUT',body:{...baseInput,enabled:false,revision:2}})).body.item;assert.equal(current.revision,3);
  publicList=await anonymous.request('/api/public/article-sources');assert(!publicList.body.items.some(item=>item.id===row.id),'Paused sources disappear from watcher list immediately');
  const filtered=await admin.request('/api/admin/article-sources?status=inactive&q='+encodeURIComponent('Belső jegyzet'));assert.equal(filtered.body.total,1);assert.equal(filtered.body.items[0].id,row.id);
  assert.equal((await admin.request('/api/admin/article-sources?q=%25')).body.total,0,'Search wildcards are literal');
  assert.equal((await admin.request('/api/admin/article-sources/'+row.id,{method:'DELETE',body:{revision:3},withCsrf:false})).status,403);
  assert.equal((await admin.request('/api/admin/article-sources/'+row.id,{method:'DELETE',body:{revision:3}})).status,200);
  assert.equal((await admin.request('/api/admin/article-sources/'+row.id,{method:'DELETE',body:{revision:3}})).status,404);
  assert.equal((await admin.request('/api/admin/article-sources/not-an-id',{method:'PUT',body:{...baseInput,revision:1}})).status,404);
  assert.equal(audit.length,4,'Successful create, updates and delete are audited');
  assert(audit.every(entry=>!JSON.stringify(entry).includes('Belső jegyzet')),'Private notes are not copied to the audit event');
  dbState.ready=false;assert.equal((await anonymous.request('/api/public/article-sources')).status,503);assert.equal((await admin.request('/api/admin/article-sources')).status,503);
  console.log('Article sources DB tests passed: actual seeds, auth/CSRF/origin boundaries, privacy, CRUD, concurrent revisions, inactive filtering and audit.');
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  if(server)await new Promise(resolve=>server.close(resolve));await pool.end();if(created)await control.query('DROP SCHEMA '+schema+' CASCADE');await control.end();
});
