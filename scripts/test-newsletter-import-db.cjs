'use strict';

// Fresh loopback schema, injected mailer, no external messages or production data.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const {Pool}=require('pg');
const {createNewsletterService,fridaySlot}=require('../lib/newsletter.cjs');
const {createNewsletterImporter}=require('../lib/newsletter-import.cjs');

const connectionString=process.env.TEST_DATABASE_URL;
assert(connectionString,'TEST_DATABASE_URL must identify a disposable test database');
const database=new URL(connectionString);
assert(['postgres:','postgresql:'].includes(database.protocol)&&['localhost','127.0.0.1','[::1]'].includes(database.hostname)&&/test/i.test(database.pathname));
const schema='newsletter_import_test_'+crypto.randomBytes(8).toString('hex');
const control=new Pool({connectionString,ssl:false});
const pool=new Pool({connectionString,ssl:false,options:'-c search_path='+schema});
const key=crypto.randomBytes(32),admin='admin@example.test',secret=crypto.randomBytes(24).toString('hex'),csrf='isolated-import-csrf',sent=[];
const seal=value=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);return [iv,cipher.getAuthTag(),body].map(part=>part.toString('base64url')).join('.');};
const unseal=value=>{const [iv,tag,body]=value.split('.').map(part=>Buffer.from(part,'base64url')),cipher=crypto.createDecipheriv('aes-256-gcm',key,iv);cipher.setAuthTag(tag);return JSON.parse(Buffer.concat([cipher.update(body),cipher.final()]).toString());};
const mailer={ready:async()=>true,seal,unseal,send:async message=>{sent.push(message);return{id:'test-'+message.id};}};
const scheduled=new Date(fridaySlot(new Date()).valueOf()+1000);
const clock=()=>scheduled;
let server,base,created=false,service;
const rowFor=async email=>(await pool.query('SELECT * FROM newsletter_subscribers WHERE lower(btrim(email))=$1 AND merged_into_id IS NULL',[email])).rows[0];
async function request(route,{data,authenticated=true,csrfValid=true}={}) {
  const response=await fetch(base+route,{method:data?'POST':'GET',headers:{Origin:base,...(authenticated?{'X-Test-Admin':secret}:{}),...(csrfValid?{'X-Provider-CSRF':csrf}:{}),...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});
  const text=await response.text();return{status:response.status,body:response.headers.get('content-type')?.includes('application/json')?JSON.parse(text):text};
}
const csv=(name,email,note='')=>'Név;E-mail-cím;Megjegyzés\n'+name+';'+email+';'+note;
async function main() {
  await control.query('CREATE SCHEMA '+schema);created=true;
  for(const migration of ['001_init.sql','020_newsletter.sql','030_newsletter_import.sql'])await pool.query(fs.readFileSync(path.join(__dirname,'../migrations',migration),'utf8'));
  await pool.query("ALTER TABLE articles ADD COLUMN IF NOT EXISTS hero_image_path TEXT NOT NULL DEFAULT ''");
  const app=express();app.use(express.json({limit:'2mb'}));
  const auth=(req,res,next)=>{if(req.get('X-Test-Admin')!==secret)return res.status(401).json({error:'Unauthorized'});req.user={email:admin};next();};
  const accounts={csrfFor:()=>csrf,protect:req=>{if(req.get('X-Provider-CSRF')!==csrf||req.get('Origin')!==base)throw Object.assign(new Error('FORM_EXPIRED'),{code:'FORM_EXPIRED',httpStatus:403});}};
  server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});base='http://127.0.0.1:'+server.address().port;
  service=createNewsletterService({pool,dbState:{ready:true},auth,accounts,mailer,baseUrl:base,clock});service.register(app);
  const importer=createNewsletterImporter({pool,mailer,clock});
  const previewRoute='/api/admin/newsletter/import/preview',commitRoute='/api/admin/newsletter/import/commit';
  const body={text:csv('Függő Olvasó','pending@example.test','=PRIVATE_NOTE')};
  assert.equal((await request(previewRoute,{data:body,authenticated:false})).status,401);
  assert.equal((await request(previewRoute,{data:body,csrfValid:false})).status,403);
  assert.equal((await request('/api/admin/newsletter/import-template.csv',{authenticated:false})).status,401);
  assert((await request('/api/admin/newsletter/import-template.csv')).body.includes('Név;E-mail-cím;Megjegyzés'));
  let response=await request(previewRoute,{data:body});assert.equal(response.status,200);const first=response.body;
  assert.equal(first.summary.new,1);assert.equal(first.mode,'pending');
  assert(!await rowFor('pending@example.test'),'Preview does not create contacts');
  const stored=(await pool.query('SELECT * FROM newsletter_import_previews WHERE id=$1',[first.preview_id])).rows[0];
  assert(!stored.payload_ciphertext.includes('pending@example.test'),'Preview payload is encrypted at rest');
  assert.equal((await request(commitRoute,{data:{preview_id:first.preview_id},csrfValid:false})).status,403);
  await assert.rejects(importer.commit({preview_id:first.preview_id},'other-admin@example.test'),{code:'IMPORT_PREVIEW_EXPIRED'});
  const results=await Promise.all([request(commitRoute,{data:{preview_id:first.preview_id}}),request(commitRoute,{data:{preview_id:first.preview_id}})]);
  assert(results.every(result=>result.status===200));assert.equal(results.filter(result=>result.body.replayed).length,1,'Parallel commit reuses the recorded result');
  let pending=await rowFor('pending@example.test');assert.equal(pending.status,'pending');assert.equal(pending.note,'=PRIVATE_NOTE');assert(!pending.confirmed_at);assert(!pending.import_consent_at);assert(pending.imported_at);assert.deepEqual(pending.topics,[]);
  assert.equal((await pool.query('SELECT payload_ciphertext FROM newsletter_import_previews WHERE id=$1',[first.preview_id])).rows[0].payload_ciphertext,null,'Committed preview is erased');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM newsletter_mail_jobs')).rows[0].n,0,'Import creates no confirmation or campaign jobs');

  const activePreview=(await request(previewRoute,{data:{text:csv('Aktív Olvasó','active@example.test','Csak adminnak'),mode:'active'}})).body;
  assert.equal((await request(commitRoute,{data:{preview_id:activePreview.preview_id}})).status,400,'Active import requires explicit recorded consent');
  assert.equal((await request(commitRoute,{data:{preview_id:activePreview.preview_id,consent_confirmed:true}})).status,200);
  const active=await rowFor('active@example.test');assert.equal(active.status,'active');assert(active.import_consent_at);assert.equal(active.import_consent_actor,admin);assert(active.import_consent_text.includes('hozzájárultak'));assert(!active.confirmed_at,'Imported consent never fabricates mailbox confirmation');assert.deepEqual(active.topics,['all']);
  const updatePreview=(await request(previewRoute,{data:{text:csv('Átírt Név','pending@example.test','Frissített belső adat'),mode:'active',update_existing:true}})).body;
  assert.equal(updatePreview.summary.update,1);
  await request(commitRoute,{data:{preview_id:updatePreview.preview_id,consent_confirmed:true}});
  pending=await rowFor('pending@example.test');assert.equal(pending.status,'pending','Existing pending subscriber is never auto-activated');assert.equal(pending.note,'Frissített belső adat');assert.equal(pending.name,'Átírt Név');assert.deepEqual(pending.topics,[]);

  const optoutPreview=(await request(previewRoute,{data:{text:csv('Nem írható át','active@example.test','Nem írható át'),update_existing:true}})).body;
  await service.unsubscribe(active.unsubscribe_token);
  const opted=await request(commitRoute,{data:{preview_id:optoutPreview.preview_id}});assert.equal(opted.body.summary.unsubscribed,1,'Opt-out after preview is rechecked at commit');
  assert.equal((await rowFor(active.email)).status,'unsubscribed');assert.equal((await rowFor(active.email)).note,'Csak adminnak');
  const duplicatePreview=await importer.preview({text:csv('Első','new@example.test','Első sor')+'\nMásodik;NEW@example.test;Ismétlés\nHibás;nincs-email;Hibás'},admin);
  const dupResult=await importer.commit({preview_id:duplicatePreview.preview_id},admin);assert.equal(dupResult.summary.new,1);assert.equal(dupResult.summary.duplicate,1);assert.equal(dupResult.summary.invalid,1);

  const rollbackPreview=await importer.preview({text:csv('Első','atomic-a@example.test')+'\nMásodik;atomic-z@example.test;',mode:'pending'},admin);
  await pool.query("CREATE FUNCTION reject_import_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.email='atomic-z@example.test' THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$");
  await pool.query('CREATE TRIGGER reject_import_fixture BEFORE INSERT ON newsletter_subscribers FOR EACH ROW EXECUTE FUNCTION reject_import_fixture()');
  await assert.rejects(importer.commit({preview_id:rollbackPreview.preview_id},admin));
  assert(!await rowFor('atomic-a@example.test'),'All rows roll back when one insert fails');
  await pool.query('DROP TRIGGER reject_import_fixture ON newsletter_subscribers');
  assert.equal((await importer.commit({preview_id:rollbackPreview.preview_id},admin)).summary.new,2,'A rolled back preview can be safely retried');

  const expired=await importer.preview({text:csv('Lejárt','expired@example.test')},admin);
  await pool.query("UPDATE newsletter_import_previews SET created_at=$2::timestamptz-interval '2 hours',expires_at=$2::timestamptz-interval '1 hour' WHERE id=$1",[expired.preview_id,scheduled]);
  await assert.rejects(importer.commit({preview_id:expired.preview_id},admin),{code:'IMPORT_PREVIEW_EXPIRED'});
  await importer.cleanup();assert(!(await pool.query('SELECT 1 FROM newsletter_import_previews WHERE id=$1',[expired.preview_id])).rowCount);

  const finalPreview=await importer.preview({text:csv('Heti Olvasó','weekly@example.test','=HIDDEN_ADMIN_NOTE'),mode:'active'},admin);
  await importer.commit({preview_id:finalPreview.preview_id,consent_confirmed:true},admin);
  const weekly=await rowFor('weekly@example.test');
  await pool.query("UPDATE newsletter_subscribers SET created_at=now()-interval '10 days' WHERE email='pending@example.test'");
  await service.cleanup();assert(await rowFor('pending@example.test'),'Imported pending contacts survive signup cleanup');
  const search=(await request('/api/admin/newsletter/subscribers?q=HIDDEN_ADMIN_NOTE&status=active')).body;
  assert.equal(search.total,1);assert.equal(search.items[0].note,'=HIDDEN_ADMIN_NOTE');assert.equal(search.items[0].needs_preferences,false);
  const exported=await request('/api/admin/subscribers.csv');assert(exported.body.includes('Megjegyzés'));assert(exported.body.includes("'=HIDDEN_ADMIN_NOTE"),'Export neutralizes spreadsheet formulas in notes');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM newsletter_mail_jobs')).rows[0].n,0);
  await pool.query('UPDATE newsletter_settings SET first_due_at=$1',[new Date(scheduled.valueOf()-1000)]);
  await pool.query("INSERT INTO articles(slug,title,category,excerpt,content_html,status,published_at) VALUES('import-news','Heti cikk','Alvás','Bevezető','<p>Tartalom</p>','published',$1)",[new Date(scheduled.valueOf()-3600000)]);
  assert.equal(await service.runScheduler(new Date(scheduled.valueOf()+1000)),true);
  const jobs=(await pool.query("SELECT * FROM newsletter_mail_jobs WHERE kind='digest'")).rows;
  assert.equal(jobs.length,1,'Only explicitly active imported contacts enter the weekly edition');assert.equal(jobs[0].subscriber_id,weekly.id);
  const message=unseal(jobs[0].payload_ciphertext),preferences=/#token=([A-Za-z0-9_-]+)/.exec(message._preferencesUrl)[1];
  assert(!JSON.stringify(message).includes('HIDDEN_ADMIN_NOTE'),'Internal notes never enter email payloads');
  const preferencesResult=await service.readPreferences(preferences);assert(!Object.hasOwn(preferencesResult,'note'));assert(!Object.hasOwn(preferencesResult,'import_consent_actor'));
  await service.updatePreferences(preferences,{name:'Saját név',topics:['alvas']});assert.deepEqual((await rowFor(weekly.email)).topics,['alvas'],'Imported active recipients can manage preferences');
  await service.runWorker({limit:20});assert.equal(sent.length,0,'Changed preferences invalidate the queued edition');
  console.log('NEWSLETTER_IMPORT_DB_OK',JSON.stringify({authAndCsrf:true,encryptedPreview:true,idempotentCommit:true,atomicRollback:true,consentEvidence:true,preserveOptOut:true,preservePending:true,adminOnlyNotes:true,eligibleScheduler:true,formulaSafeExport:true,realEmailsSent:0}));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(async()=>{
  service?.stop();if(server)await new Promise(resolve=>server.close(resolve));await pool.end();if(created)await control.query('DROP SCHEMA '+schema+' CASCADE');await control.end();
});
