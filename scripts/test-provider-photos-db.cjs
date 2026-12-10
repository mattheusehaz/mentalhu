'use strict';

const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const cookieParser=require('cookie-parser');
const sharp=require('sharp');
const {Pool}=require('pg');
const {createProviderAccountService,hash}=require('../lib/provider-accounts.cjs');
const {createProviderPhotoService,LIMITS}=require('../lib/provider-photos.cjs');

const connectionString=process.env.TEST_DATABASE_URL;
assert(connectionString,'TEST_DATABASE_URL must point to disposable local PostgreSQL');
const database=new URL(connectionString);
assert(['localhost','127.0.0.1','[::1]'].includes(database.hostname)&&/test/.test(database.pathname),'Disposable local test database required');
const schema='provider_photos_test_'+crypto.randomBytes(8).toString('hex');
const admin=new Pool({connectionString,ssl:false});
const db=new Pool({connectionString,ssl:false,options:'-c search_path='+schema+',pg_catalog'});
const dbState={ready:true};
let accounts,photos,server,base,image;
const mailer={ready:async()=>false,seal:JSON.stringify,unseal:JSON.parse,send:async()=>{throw new Error('No email transport permitted in photo tests');}};
const route='/api/account/provider-profile/photos';

function client(cookies={},adminAccess=false) {
  const jar={...cookies};let csrf;
  return {
    jar,
    async call(url,{method='GET',data,form,includeCsrf=true,origin=base}={}) {
      const response=await fetch(base+url,{method,headers:{...(form?{}:{'Content-Type':'application/json'}),Origin:origin,Cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...(includeCsrf&&csrf?{'X-Account-CSRF':csrf}:{}),...(adminAccess?{'X-Isolated-Admin':'fixture-only'}:{})},...(form?{body:form}:data?{body:JSON.stringify(data)}:{})});
      for(const item of response.headers.getSetCookie()){const [name,value]=item.split(';')[0].split('=');if(value)jar[name]=value;else delete jar[name];}
      const body=(response.headers.get('content-type')||'').includes('application/json')?await response.json():Buffer.from(await response.arrayBuffer());
      if(body?.csrf_token)csrf=body.csrf_token;
      return {status:response.status,body,headers:response.headers};
    },
    bootstrap(){return this.call('/api/provider/session');},
    upload(kind,{url=route,buffer=image,metadata={},...options}={}) {
      const form=new FormData();form.append('file',new Blob([buffer],{type:'image/png'}),'spoofed-name.html');form.append('kind',kind);
      for(const [key,value] of Object.entries(metadata))form.append(key,value);
      return this.call(url,{method:'POST',form,...options});
    },
    patch(id,data,options={}){return this.call(route+'/'+id,{method:'PATCH',data,...options});},
    remove(id,options={}){return this.call(route+'/'+id,{method:'DELETE',...options});}
  };
}
async function seedAccount(email) {
  const row=(await db.query("INSERT INTO provider_accounts(email,display_name,password_hash,email_verified_at,approved_at,consent_at,consent_version,provider_profile_started_at) VALUES($1,'Fotóteszt Szolgáltató','fixture-only-hash',now(),now(),now(),'test',now()) RETURNING id,email",[email])).rows[0];
  const token=crypto.randomBytes(32).toString('hex');
  await db.query("INSERT INTO provider_account_sessions(session_hash,account_id,expires_at) VALUES($1,$2,'2030-01-01')",[hash(token),row.id]);
  const session=client({mental_provider:token});await session.bootstrap();return {...row,client:session};
}
async function listing(slug,accountId=null,status='draft') {
  const row=(await db.query('INSERT INTO directory_listings(slug,name,status) VALUES($1,$2,$3) RETURNING id',[slug,'Fotóteszt '+slug,status])).rows[0];
  if(accountId)await db.query('INSERT INTO provider_listing_owners(account_id,listing_id) VALUES($1,$2)',[accountId,row.id]);
  return row.id;
}
async function rawListing(id) {return (await db.query('SELECT profile_image_id,status FROM directory_listings WHERE id=$1',[id])).rows[0];}

async function main() {
  await admin.query('CREATE SCHEMA '+schema);
  await db.query("CREATE TABLE fixture_clock(value timestamptz NOT NULL); INSERT INTO fixture_clock VALUES('2026-12-10T12:00:00Z'); CREATE FUNCTION now() RETURNS timestamptz LANGUAGE SQL STABLE AS 'SELECT value FROM fixture_clock LIMIT 1'");
  const migrationDir=path.join(__dirname,'../migrations');
  for(const file of fs.readdirSync(migrationDir).filter(name=>/^\d+.*\.sql$/.test(name)).sort())await db.query(fs.readFileSync(path.join(migrationDir,file),'utf8'));
  image=await sharp({create:{width:96,height:72,channels:3,background:{r:72,g:101,b:86}}}).png().toBuffer();
  const app=express();app.use(express.json());app.use(cookieParser());
  accounts=createProviderAccountService({pool:db,dbState,secret:'isolated-provider-photos-secret',baseUrl:'http://127.0.0.1',mailer,env:{NODE_ENV:'test'}});accounts.register(app);
  const auth=(req,res,next)=>{if(req.get('X-Isolated-Admin')!=='fixture-only')return res.status(401).json({error:'Admin authentication required'});req.user={email:'admin@example.test'};next();};
  photos=createProviderPhotoService({pool:db,dbState,auth,accounts});photos.register(app);
  server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});base='http://127.0.0.1:'+server.address().port;

  const anonymous=client();await anonymous.bootstrap();
  const anonymousRead=await anonymous.call(route);assert.equal(anonymousRead.status,401);assert.match(anonymousRead.headers.get('cache-control'),/no-store/);
  assert.equal((await anonymous.upload('cover')).status,401);
  const a=await seedAccount('photo-a@example.test'),b=await seedAccount('photo-b@example.test');
  assert.equal((await a.client.call(route)).body.listing_id,null);
  assert.equal((await a.client.upload('cover')).body.code,'PROFILE_REQUIRED');
  const ownId=await listing('photo-owned',a.id),otherId=await listing('photo-other',b.id,'published');
  const legacy=(await db.query("INSERT INTO media(filename,mime_type,data) VALUES('legacy.png','image/png',$1) RETURNING id",[image])).rows[0].id;
  await db.query('UPDATE directory_listings SET profile_image_id=$2 WHERE id=$1',[ownId,legacy]);
  assert.equal((await a.client.upload('cover',{includeCsrf:false})).status,403);
  assert.equal((await a.client.upload('cover',{origin:'https://hostile.example'})).status,403);
  const first=await a.client.upload('cover',{metadata:{alt_text:'Szakember portréja',caption:'Saját kép'}});assert.equal(first.status,201,JSON.stringify(first.body));
  let cover=first.body.photos.cover;assert.equal(cover.kind,'cover');assert.equal(cover.mime_type,'image/webp');assert.equal(first.body.photos.gallery.length,0);assert.equal(first.body.photos.limits.gallery,10);
  assert.equal((await rawListing(ownId)).profile_image_id,null);assert.equal((await rawListing(ownId)).status,'draft');
  const firstFile=await a.client.call(cover.url);assert.equal(firstFile.status,200);assert.equal(firstFile.headers.get('content-type'),'image/webp');assert.match(firstFile.headers.get('cache-control'),/no-store/);assert.equal(firstFile.headers.get('x-content-type-options'),'nosniff');assert.equal(firstFile.headers.get('cross-origin-resource-policy'),'same-origin');assert.equal((await sharp(firstFile.body).metadata()).format,'webp');
  assert.equal((await a.client.call(cover.thumbnail_url)).status,200);
  assert.equal((await b.client.call(cover.url)).status,404);assert.equal((await b.client.patch(cover.id,{caption:'stolen'})).status,404);assert.equal((await b.client.remove(cover.id)).status,404);
  assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,404,'Draft photos stay private even if the UUID is known');
  assert.equal((await a.client.upload('cover',{buffer:Buffer.from('<svg onload="alert(1)"></svg>')})).status,400);
  assert.equal((await a.client.upload('cover',{metadata:{alt_text:'x'.repeat(201)}})).status,400);
  assert.equal((await a.client.upload('cover',{metadata:{listing_id:otherId}})).status,400);
  assert.equal((await a.client.upload('cover',{buffer:Buffer.alloc(LIMITS.image_bytes+1)})).body.code,'IMAGE_TOO_LARGE');
  assert.equal((await a.client.call(route)).body.photos.cover.id,cover.id,'Failed cover replacements preserve the current picture');
  const firstId=cover.id;cover=(await a.client.upload('cover')).body.photos.cover;
  assert.notEqual(cover.id,firstId);assert.equal((await a.client.call(first.body.photos.cover.url)).status,404);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM provider_profile_photos WHERE listing_id=$1 AND kind='cover'",[ownId])).rows[0].n,1);

  let state;
  for(let i=0;i<9;i++){const added=await a.client.upload('gallery',{metadata:{alt_text:'Galéria '+i}});assert.equal(added.status,201);state=added.body;}
  const nearLimit=await Promise.all([a.client.upload('gallery'),a.client.upload('gallery')]);assert.deepEqual(nearLimit.map(r=>r.status).sort(),[201,409],'Concurrent writes cannot exceed the gallery cap');
  state=(await a.client.call(route)).body;assert.equal(state.photos.gallery.length,10);assert.deepEqual(state.photos.gallery.map(p=>p.position),[0,1,2,3,4,5,6,7,8,9]);
  assert.equal((await a.client.upload('gallery')).body.code,'PHOTO_LIMIT_REACHED');
  const moved=state.photos.gallery[1];state=(await a.client.patch(moved.id,{position:9,caption:'A rendelő belső tere'})).body;assert.equal(state.photos.gallery[9].id,moved.id);assert.equal(state.photos.gallery[9].caption,'A rendelő belső tere');
  const chosen=state.photos.gallery[3];state=(await a.client.patch(chosen.id,{kind:'cover'})).body;assert.equal(state.photos.cover.id,chosen.id);assert.equal(state.photos.gallery.length,10);assert.equal(state.photos.gallery[3].id,cover.id,'Setting a gallery picture as cover keeps the previous cover in its place');
  cover=state.photos.cover;
  const removedId=state.photos.gallery[4].id;state=(await a.client.remove(removedId)).body;assert.equal(state.photos.gallery.length,9);assert.deepEqual(state.photos.gallery.map(p=>p.position),[0,1,2,3,4,5,6,7,8]);
  assert.equal((await a.client.call('/api/provider/profile/photos')).body.photos.cover.id,cover.id,'Legacy account API alias shares the same images');
  const privateJson=JSON.stringify(state);assert(!privateJson.includes('thumbnail_data'));assert(!privateJson.includes('fixture-only-hash'));assert(!privateJson.includes('"data":'));

  await db.query("UPDATE directory_listings SET status='published' WHERE id=$1",[ownId]);
  const publicFile=await anonymous.call('/provider-photos/'+cover.id);assert.equal(publicFile.status,200);assert.match(publicFile.headers.get('cache-control'),/no-store/);
  assert.equal((await anonymous.call('/provider-photos/'+cover.id+'/thumb')).status,200);
  let projected=await photos.publicForListing(ownId);assert.equal(projected.cover_photo.id,cover.id);assert.equal(projected.photos.length,9);assert.equal(projected.cover_photo.url,'/provider-photos/'+cover.id);
  const batch=await photos.publicForListings([ownId,otherId],{gallery:false});assert.equal(batch.get(String(ownId)).photos.length,0);assert.equal(batch.get(String(ownId)).cover_photo.id,cover.id);assert.equal(batch.get(String(otherId)).cover_photo,null);
  await db.query("UPDATE provider_accounts SET disabled_at=now() WHERE id=$1",[a.id]);assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,404);assert.equal((await a.client.call(cover.url)).status,401);assert.equal((await photos.publicForListing(ownId)).cover_photo,null);
  await db.query('UPDATE provider_accounts SET disabled_at=NULL,email_verified_at=NULL WHERE id=$1',[a.id]);assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,404);assert.equal((await photos.publicForListing(ownId)).cover_photo,null);
  await db.query('UPDATE provider_accounts SET email_verified_at=now() WHERE id=$1',[a.id]);
  // The actual entitlement SQL is exercised with an isolated schema clock.
  await db.query("UPDATE fixture_clock SET value='2027-03-31T21:59:59Z'");assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,200);
  await db.query("UPDATE fixture_clock SET value='2027-03-31T22:00:00Z'");assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,404,'Photos stop being public when the listing loses its entitlement');
  await db.query("INSERT INTO provider_listing_entitlements(listing_id,free_until,reason) VALUES($1,'2028-12-31T23:00:00Z','legacy_published')",[ownId]);
  assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,200,'Longer existing free grants keep photos visible');
  await db.query("UPDATE directory_listings SET status='draft' WHERE id=$1",[ownId]);assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,404);
  await db.query("UPDATE directory_listings SET status='published' WHERE id=$1",[ownId]);

  // Cover deletion cannot reveal an older legacy CMS picture that a stale admin
  // form happened to restore while this new cover was in use.
  await db.query('UPDATE directory_listings SET profile_image_id=$2 WHERE id=$1',[ownId,legacy]);
  // Disabling the account in this fixture clears only the client's cookie, so
  // create a fresh synthetic session without a real login or outbound email.
  const token=crypto.randomBytes(32).toString('hex');await db.query("INSERT INTO provider_account_sessions(session_hash,account_id,expires_at) VALUES($1,$2,'2030-01-01')",[hash(token),a.id]);a.client.jar.mental_provider=token;
  assert.equal((await a.client.remove(cover.id)).status,200);assert.equal((await rawListing(ownId)).profile_image_id,null);assert.equal((await anonymous.call('/provider-photos/'+cover.id)).status,404);
  state=(await a.client.call(route)).body;const newCover=state.photos.gallery[2];state=(await a.client.patch(newCover.id,{kind:'cover'})).body;assert.equal(state.photos.cover.id,newCover.id);assert.equal(state.photos.gallery.length,8);assert.deepEqual(state.photos.gallery.map(p=>p.position),[0,1,2,3,4,5,6,7]);

  await db.query("UPDATE fixture_clock SET value='2026-12-10T12:00:00Z'");
  const unownedId=await listing('photo-admin-unowned'),adminClient=client({},true);await adminClient.bootstrap();
  const adminRoute='/api/admin/directory/listings/'+unownedId+'/photos';
  const deniedAdmin=await anonymous.call(adminRoute);assert.equal(deniedAdmin.status,401);assert.match(deniedAdmin.headers.get('cache-control'),/no-store/);
  assert.equal((await adminClient.upload('cover',{url:adminRoute,includeCsrf:false})).status,403);
  const adminUpload=await adminClient.upload('cover',{url:adminRoute});assert.equal(adminUpload.status,201,JSON.stringify(adminUpload.body));const adminCover=adminUpload.body.photos.cover;
  assert.equal(adminCover.url,adminRoute+'/'+adminCover.id+'/file');assert.equal((await adminClient.call(adminCover.url)).status,200);assert.equal((await a.client.call(adminCover.url)).status,401);
  assert.equal((await anonymous.call('/provider-photos/'+adminCover.id)).status,404);
  assert.equal((await adminClient.call('/api/admin/directory/listings/'+ownId+'/photos/'+adminCover.id+'/file')).status,404);
  await db.query("UPDATE directory_listings SET status='published' WHERE id=$1",[unownedId]);assert.equal((await anonymous.call('/provider-photos/'+adminCover.id)).status,200,'Existing unowned catalog listings can have admin-managed photos');
  const adminGallery=await adminClient.upload('gallery',{url:adminRoute,metadata:{caption:'Admin galéria'}});assert.equal(adminGallery.status,201);const galleryId=adminGallery.body.photos.gallery[0].id;
  assert.equal((await adminClient.call(adminRoute+'/'+galleryId,{method:'PATCH',data:{kind:'cover',alt_text:'Új admin főkép'}})).status,200);
  assert.equal((await adminClient.call(adminRoute+'/'+adminCover.id,{method:'DELETE'})).status,200);assert.equal((await anonymous.call('/provider-photos/'+adminCover.id)).status,404);
  assert.equal((await adminClient.call(adminRoute)).body.photos.cover.id,galleryId);
  assert.equal((await anonymous.call('/provider-photos/not-a-uuid')).status,404);
  dbState.ready=false;assert.equal((await anonymous.call('/provider-photos/'+galleryId)).status,503);dbState.ready=true;

  console.log('PROVIDER_PHOTOS_DB_OK',JSON.stringify({realMigrations:true,realImageDecoder:true,csrf:true,explicitOwnership:true,privateDrafts:true,noLegacyResurrection:true,galleryCapConcurrent:true,coverReplacement:true,coverSwap:true,reorder:true,deletion:true,visibilityFollowsListing:true,disabledAndUnverifiedOwnersPrivate:true,promotionBoundary:true,legacyFreeGrant:true,adminUnownedCRUD:true,noStoreImages:true,realEmailsSent:0}));
}

main().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(async()=>{accounts?.stop();if(server)await new Promise(resolve=>server.close(resolve));await db.end();await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await admin.end();});
