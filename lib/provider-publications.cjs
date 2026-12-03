'use strict';

const operator = require('./operator.cjs');

const crypto=require('node:crypto');
const multer=require('multer');
const rateLimit=require('express-rate-limit');
const slugify=require('slugify');
const sanitizeHtml=require('sanitize-html');
const {inspectMedia}=require('./mcp-media.cjs');
const {createBarionClient,barionConfig,gatewayUrl,normalizeId,UUID,BARION_ID}=require('./barion.cjs');
const {invoiceMetadata}=require('./provider-billing-admin.cjs');
const {PUBLICATION_TERMS_VERSION,publicationTerms}=require('./provider-publication-terms.cjs');
const {FREE_LAUNCH_UNTIL,FREE_LAUNCH_LABEL,freeLaunchActive,freeLaunchOffer}=require('./provider-promotions.cjs');

const PLAN=Object.freeze({net:10000,vat:2700,vat_rate:27,gross:12700,reference_net:30000,currency:'HUF',recurring:false});
const LIMITS=Object.freeze({characters:5000,title:200,excerpt:500,images:3,image_bytes:5*1024*1024,image_text:600,alt_text:200,caption:400,credit:200,monthly:2,draft_limit:10,private_bytes:30*1024*1024});
const TERMS_VERSION=PUBLICATION_TERMS_VERSION;
const STATUSES=['draft','submitted','changes_requested','rejected','approved','payment_pending','paid','published','unpublished','refunded'];
const MUTABLE=['draft','changes_requested','rejected','approved'];
const RESERVED=['submitted','approved','payment_pending','paid'];
const OPEN_PAYMENTS=['created','starting','pending','uncertain','manual_review'];
const TERMINAL=['Failed','Canceled','Cancelled','Expired'];
const fail=(code,message,status=400)=>Object.assign(new Error(message||code),{code,httpStatus:status});
const safeCode=value=>/^[A-Z0-9_]{2,100}$/.test(String(value||''))?String(value):'PUBLICATION_ERROR';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const characterCount=value=>Array.from(typeof value==='string'?value:String(value??'')).length;
function textField(value,max,label,{empty=true}={}){
 if(typeof value!=='string'||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw fail('INVALID_PUBLICATION','Ellenőrizd ezt a mezőt: '+label+'.');
 const clean=value.replace(/\r\n?/g,'\n').normalize('NFC').trim();
 if(characterCount(clean)>max||(!empty&&!clean))throw fail('INVALID_PUBLICATION','Ellenőrizd ezt a mezőt: '+label+'.');
 return clean;
}
function cleanText(body,previous={}){
 if(!body||typeof body!=='object'||Array.isArray(body))throw fail('INVALID_PUBLICATION','Érvénytelen kézirat.');
 const allowed=new Set(['title','excerpt','body','category','expected_revision']);
 if(Object.keys(body).some(k=>!allowed.has(k)))throw fail('FIELD_NOT_ALLOWED','A megadott mező nem módosítható.');
 const output={};
 for(const [key,max] of Object.entries({title:200,excerpt:500,body:5000,category:80}))output[key]=textField(Object.hasOwn(body,key)?body[key]:previous[key]??(key==='category'?'Szakértői tartalom':''),max,key,{empty:key!=='category'});
 output.char_count=characterCount(output.title+output.excerpt+output.body);
 if(output.char_count>5000)throw fail('TEXT_LIMIT_EXCEEDED','A cím, a bevezető és a törzsszöveg együtt legfeljebb 5000 karakter lehet, szóközökkel együtt.');
 return output;
}
function imageMetadata(body,previous={}){
 const result={};for(const [field,max] of Object.entries({alt_text:200,caption:400,credit:200}))result[field]=textField(Object.hasOwn(body,field)?body[field]:previous[field]||'',max,field);
 if(characterCount(result.alt_text+result.caption+result.credit)>600)throw fail('IMAGE_TEXT_TOO_LONG','A kép leírása, képaláírása és forrásmegjelölése együtt legfeljebb 600 karakter lehet.');
 return result;
}
function validateBilling(body){
 if(!body||typeof body!=='object'||Array.isArray(body))throw fail('INVALID_CHECKOUT','Ellenőrizd a fizetési adatokat.');
 for(const field of ['terms_accepted','privacy_accepted','service_start_accepted','rights_accepted'])if(body[field]!==true)throw fail('CONSENT_REQUIRED','A fizetéshez fogadd el az eseti cikkmegjelenés feltételeit és a nyilatkozatokat.');
 const result={billing_country:'HU'};
 for(const [field,max] of Object.entries({billing_name:200,billing_tax_number:13,billing_postal_code:4,billing_city:120,billing_address:250}))result[field]=textField(body[field],max,field,{empty:false});
 if(body.billing_country!=='HU'||!/^\d{4}$/.test(result.billing_postal_code)||!/^\d{8}-[1-5]-\d{2}$/.test(result.billing_tax_number)||result.billing_name.length<2||result.billing_city.length<2||result.billing_address.length<4)throw fail('INVALID_BILLING','Magyarországi vállalkozás nevét, adószámát és teljes számlázási címét add meg.');
 return result;
}
function monthKey(date){return new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Budapest',year:'numeric',month:'2-digit'}).format(new Date(date));}
function stable(value){if(Array.isArray(value))return value.map(stable);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])]));return value;}
const snapshotHash=value=>crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
function freeGrant(row){return row.free_grant_revision===row.revision&&row.free_granted_at&&row.free_grant_reason==='launch_2027q1'?{revision:row.free_grant_revision,granted_at:row.free_granted_at,reason:row.free_grant_reason,free_until:row.free_grant_until}:null;}
function publicPayment(row){return row?{id:row.id,invoice_id:row.invoice_id||null,payment_id:row.barion_payment_id,status:row.status,barion_status:row.barion_status,environment:row.environment,gross:row.gross,currency:row.currency,revision:row.revision,created_at:row.created_at,completed_at:row.completed_at,gateway_url:['created','starting','pending'].includes(row.status)?row.gateway_url:null,error_code:row.error_code,refund_amount:Number(row.refund_amount||0),invoice_status:row.invoice_status||null,invoice_number:row.invoice_number||null,invoice_url:['issued','credit_required','credited'].includes(row.invoice_status)?row.invoice_url||null:null,credit_note_number:row.credit_note_number||null,credit_note_url:row.invoice_status==='credited'?row.credit_note_url||null:null}:null;}
function validatePaymentState(state,payment,request){
 const t=Array.isArray(state.Transactions)?state.Transactions.find(x=>x.POSTransactionId===request.Transactions[0].POSTransactionId):null;
 const expected=request.Transactions[0];
 const valid=BARION_ID.test(String(state.PaymentId||''))&&BARION_ID.test(String(payment.barion_payment_id||''))&&normalizeId(state.PaymentId)===normalizeId(payment.barion_payment_id)&&state.PaymentRequestId===payment.payment_request_id&&state.Currency==='HUF'&&state.PaymentType==='Immediate'&&Number(state.Total)===12700&&t&&BARION_ID.test(String(t.TransactionId||''))&&t.Currency==='HUF'&&Number(t.Total)===12700&&t.Status==='Succeeded'&&['CardPayment','Shop'].includes(t.TransactionType)&&String(t.Payee?.Email||'').toLowerCase()===expected.Payee.toLowerCase();
 return {valid:!!valid,transaction:t};
}
function createProviderPublicationService({pool,dbState,accounts,auth,secret,baseUrl='https://mental.hu',env=process.env,audit=()=>{},mailer=null,gateway=null,now=()=>new Date(),invoicing=null}){
 if(typeof secret!=='string'||secret.length<32)throw new Error('PUBLICATION_SECRET_REQUIRED');
 const originUrl=new URL(baseUrl);if(originUrl.username||originUrl.password||originUrl.search||originUrl.hash||!['','/'].includes(originUrl.pathname)||(originUrl.protocol!=='https:'&&!(originUrl.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(originUrl.hostname))))throw new Error('PUBLICATION_BASE_URL_INVALID');
 const origin=originUrl.origin,clock=()=>new Date(now());
 const gatewayClient=gateway||createBarionClient({env,mode:'one_time'}),config={...barionConfig(env,{mode:'one_time'}),...(gatewayClient.config||{})};
 if(env.NODE_ENV==='production'&&!env.CMS_JWT_SECRET)config.ready=false;
 const merchantFingerprint=crypto.createHash('sha256').update(config.environment+'\0'+config.posKey+'\0'+config.payee).digest('hex');
 const key=crypto.createHash('sha256').update('mental-provider-publications-v1\0'+secret).digest();
 const seal=value=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv),bytes=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64');};
 const unseal=value=>{try{const bytes=Buffer.from(value,'base64'),dec=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));dec.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]).toString('utf8'));}catch{throw fail('PAYMENT_DATA_UNAVAILABLE','A fizetési adatok most nem érhetők el.',503);}};
 let timer=null,busy=false;
 async function tx(fn){const c=await pool.connect();try{await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value;}catch(error){await c.query('ROLLBACK').catch(()=>{});throw error;}finally{c.release();}}
 async function member(c,accountId,listingId=null){
  const a=(await c.query('SELECT id,email,display_name,email_verified_at,approved_at,disabled_at FROM provider_accounts WHERE id=$1',[accountId])).rows[0];
  const l=(await c.query(`SELECT l.id,l.name,l.kind,l.status,e.free_until,s.paid_until FROM provider_listing_owners o JOIN directory_listings l ON l.id=o.listing_id
   LEFT JOIN provider_listing_entitlements e ON e.listing_id=l.id LEFT JOIN provider_subscriptions s ON s.listing_id=l.id AND s.account_id=o.account_id AND s.environment='production'
   WHERE o.account_id=$1${listingId?' AND l.id=$2':''}`,[accountId,...(listingId?[listingId]:[])])).rows[0];
  const valid=!!a?.email_verified_at&&!a.disabled_at&&!!a.approved_at&&!!l&&['provider','organization'].includes(l.kind)&&l.status!=='rejected';
  const stamp=clock(),launch=valid&&freeLaunchActive(stamp),free=valid&&l.free_until&&new Date(l.free_until)>stamp,paid=valid&&l.paid_until&&new Date(l.paid_until)>stamp;
  const effectiveFreeUntil=launch?new Date(Math.max(Date.parse(FREE_LAUNCH_UNTIL),l.free_until?new Date(l.free_until).getTime():0)).toISOString():l?.free_until||null;
  return {account:a,listing:l,membership:{active:!!(launch||free||paid),listing_id:l?.id||null,listing_name:l?.name||null,reason:launch?'launch_free':free?'legacy_free':paid?'paid':!l?'no_listing':!valid?'profile_unavailable':'membership_required',free_until:effectiveFreeUntil,paid_until:l?.paid_until||null}};
 }
 function requireMember(context){if(!context.membership.active)throw fail('MEMBERSHIP_REQUIRED','A kedvezményes cikkmegjelenés beküldéséhez, elfogadásához és megrendeléséhez aktív szolgáltatói tagság szükséges.',403);}
 async function lockAccountListing(c,accountId,listingId=null){
  if(accountId)await c.query('SELECT id FROM provider_accounts WHERE id=$1 FOR NO KEY UPDATE',[accountId]);
  let id=listingId;if(!id&&accountId)id=(await c.query('SELECT listing_id FROM provider_listing_owners WHERE account_id=$1',[accountId])).rows[0]?.listing_id;
  if(id)await c.query('SELECT id FROM directory_listings WHERE id=$1 FOR UPDATE',[id]);
 }
 async function lockPublication(c,id,accountId=null){
  if(!UUID.test(String(id||'')))throw fail('PUBLICATION_NOT_FOUND','A kézirat nem található.',404);
  const seed=(await c.query('SELECT account_id,listing_id FROM provider_publications WHERE id=$1 AND deleted_at IS NULL',[id])).rows[0];
  if(!seed||(accountId!==null&&String(seed.account_id)!==String(accountId)))throw fail('PUBLICATION_NOT_FOUND','A kézirat nem található.',404);
  await lockAccountListing(c,seed.account_id,seed.listing_id);
  const p=(await c.query('SELECT * FROM provider_publications WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id])).rows[0];
  if(!p||(accountId!==null&&String(p.account_id)!==String(accountId)))throw fail('PUBLICATION_NOT_FOUND','A kézirat nem található.',404);
  return p;
 }
 function expected(p,revision){if(!UUID.test(String(revision||''))||revision!==p.revision)throw fail('REVISION_CONFLICT','A kézirat időközben változott. Frissítsd az oldalt, és nézd át az aktuális változatot.',409);}
 async function financialLock(c,p){return !!(await c.query(`SELECT 1 FROM provider_publication_payments WHERE publication_id=$1 AND (status=ANY($2::text[]) OR (environment='production' AND status IN ('succeeded','refunded'))) LIMIT 1`,[p.id,OPEN_PAYMENTS])).rowCount;}
 async function editable(c,p){if(!MUTABLE.includes(p.status)||p.paid_at||p.published_at||await financialLock(c,p))throw fail('PUBLICATION_LOCKED','Ez a változat már beküldött, fizetés alatt áll vagy kifizetett; a szövege és képei most nem módosíthatók.',409);}
 async function images(c,id){return (await c.query('SELECT id,position,filename,mime_type,bytes,width,height,sha256,alt_text,caption,credit,media_id FROM provider_publication_images WHERE publication_id=$1 ORDER BY position,id',[id])).rows;}
 async function snapshot(c,p,context=null){
  const ctx=context||await member(c,p.account_id,p.listing_id),pictureRows=await images(c,p.id);
  return {revision:p.revision,title:p.title,excerpt:p.excerpt,body:p.body,category:p.category,char_count:characterCount(p.title+p.excerpt+p.body),author_name:ctx.listing?.name||ctx.account?.display_name||'Szakértői tartalom',listing_id:p.listing_id,account_id:p.account_id,
   images:pictureRows.map(i=>({id:i.id,position:i.position,mime_type:i.mime_type,bytes:i.bytes,width:i.width,height:i.height,sha256:i.sha256,alt_text:i.alt_text,caption:i.caption,credit:i.credit}))};
 }
 async function validateReady(c,p){
  cleanText({title:p.title,excerpt:p.excerpt,body:p.body,category:p.category});
  if(characterCount(p.title)<5||characterCount(p.body)<50)throw fail('INVALID_PUBLICATION','A beküldéshez legalább 5 karakteres cím és 50 karakteres törzsszöveg szükséges.');
  const imgs=await images(c,p.id);if(imgs.length>3)throw fail('IMAGE_LIMIT_EXCEEDED','Legfeljebb három kép csatolható.');
  for(const image of imgs){imageMetadata(image);if(!image.alt_text||!image.credit)throw fail('IMAGE_DETAILS_REQUIRED','Minden képhez adj leírást és szerzői vagy forrásmegjelölést.');}
 }
 async function quota(c,accountId,listingId,excluding=null){
  const month=monthKey(clock());
  if(!accountId&&!listingId)return {month,limit:2,published:0,reserved:0,remaining:2};
  const row=(await c.query(`SELECT
   count(*) FILTER(WHERE published_at IS NOT NULL AND to_char(published_at AT TIME ZONE 'Europe/Budapest','YYYY-MM')=$3)::int AS published,
   count(*) FILTER(WHERE deleted_at IS NULL AND published_at IS NULL AND status=ANY($4::text[]) AND ($5::uuid IS NULL OR id<>$5))::int AS reserved
   FROM provider_publications WHERE account_id=$1 OR listing_id=$2`,[accountId,listingId,month,RESERVED,excluding])).rows[0];
  return {month,limit:2,published:row.published,reserved:row.reserved,remaining:Math.max(0,2-row.published-row.reserved)};
 }
 async function reserve(c,p){const q=await quota(c,p.account_id,p.listing_id,p.id);if(q.published+q.reserved>=2)throw fail('PUBLICATION_QUOTA_FULL','A havi két megjelenési helyet már felhasználtad vagy lefoglaltad. A függőben lévő kéziratok a következő hónapban is foglalják a helyet.',409);return q;}
 async function log(c,p,type,actor,details={}){await c.query('INSERT INTO provider_publication_events(publication_id,account_id,event_type,actor,revision,details) VALUES($1,$2,$3,$4,$5,$6)',[p.id,p.account_id,type,actor||'system',p.revision,details]);}
 async function queueMail(c,p,dedupe,subject,text,paymentId=null){const account=(await c.query('SELECT email FROM provider_accounts WHERE id=$1',[p.account_id])).rows[0];if(!account)return;
  await c.query('INSERT INTO provider_publication_mail(id,dedupe_key,publication_id,payment_id,payload_ciphertext) VALUES($1,$2,$3,$4,$5) ON CONFLICT(dedupe_key) DO NOTHING',[crypto.randomUUID(),dedupe,p.id,paymentId,seal({to:account.email,subject,text:text+'\n\nMENTÁL.hu\n'+origin+'/fiokom/cikkek\nKapcsolat: '+operator.supportEmail+''})]);}
 async function bump(c,p){const revision=crypto.randomUUID();await c.query("UPDATE provider_publications SET revision=$2,status='draft',rights_revision=NULL,rights_at=NULL,approved_revision=NULL,approved_snapshot=NULL,approved_at=NULL,approved_by=NULL,reservation_month=NULL,updated_at=$3 WHERE id=$1",[p.id,revision,clock()]);return revision;}
 async function paymentRows(c,id){return (await c.query(`SELECT p.*,i.id AS invoice_id,i.status AS invoice_status,i.invoice_number,i.invoice_url,i.credit_note_number,i.credit_note_url
  FROM provider_publication_payments p LEFT JOIN provider_publication_invoices i ON i.payment_id=p.id WHERE p.publication_id=$1 ORDER BY p.created_at DESC LIMIT 30`,[id])).rows;}
 async function getOverview(accountId){
  const ctx=await member(pool,accountId),q=await quota(pool,accountId,ctx.listing?.id||null);let billing=null;
  const latest=(await pool.query('SELECT billing_ciphertext FROM provider_publication_payments WHERE account_id=$1 ORDER BY created_at DESC LIMIT 1',[accountId])).rows[0];
  if(latest)try{billing=unseal(latest.billing_ciphertext);}catch{}
  return {plan:PLAN,limits:LIMITS,membership:ctx.membership,quota:q,ready:config.ready,environment:config.environment,billing,offer:freeLaunchOffer(clock())};
 }
 async function getPublication(id,accountId=null,{admin=false}={}){
  if(!UUID.test(String(id||'')))throw fail('PUBLICATION_NOT_FOUND','A kézirat nem található.',404);
  const p=(await pool.query('SELECT * FROM provider_publications WHERE id=$1 AND deleted_at IS NULL',[id])).rows[0];
  if(!p||(!admin&&String(p.account_id)!==String(accountId)))throw fail('PUBLICATION_NOT_FOUND','A kézirat nem található.',404);
  const [pictures,payments,ctx,q]=await Promise.all([images(pool,id),paymentRows(pool,id),member(pool,p.account_id,p.listing_id),quota(pool,p.account_id,p.listing_id,p.id)]);
  const open=payments.some(x=>OPEN_PAYMENTS.includes(x.status));
  const paid=payments.some(x=>x.environment==='production'&&x.status==='succeeded'&&x.revision===p.revision&&x.refund_amount<PLAN.gross);
  const grant=freeGrant(p),launch=freeLaunchActive(clock());
  const freeEligible=launch&&p.status==='approved'&&p.approved_revision===p.revision&&ctx.membership.active&&!p.paid_at&&!p.paid_revision&&!p.published_at&&!p.article_id&&!open&&!payments.some(x=>x.environment==='production'&&['succeeded','refunded'].includes(x.status));
  const mutable=MUTABLE.includes(p.status)&&!p.paid_at&&!p.published_at&&!open&&!payments.some(x=>x.environment==='production'&&['succeeded','refunded'].includes(x.status));
  const capacity=q.published+q.reserved<2;
  const article=(p.article_id?(await pool.query('SELECT slug,status FROM articles WHERE id=$1',[p.article_id])).rows[0]:null);
  const prefix=admin?'/api/admin/provider-publications/':'/api/provider/publications/';
  return {id:p.id,title:p.title,excerpt:p.excerpt,body:p.body,category:p.category,status:p.status,revision:p.revision,approved_revision:p.approved_revision,paid_revision:p.paid_revision,review_note:p.review_note,char_count:p.char_count,
   images:pictures.map(i=>({id:i.id,url:prefix+p.id+'/images/'+i.id,alt_text:i.alt_text,caption:i.caption,credit:i.credit,position:i.position,width:i.width,height:i.height,bytes:i.bytes,mime_type:i.mime_type})),
   created_at:p.created_at,updated_at:p.updated_at,submitted_at:p.submitted_at,approved_at:p.approved_at,paid_at:p.paid_at,published_at:p.published_at,reservation_month:p.reservation_month,
   article_url:article?'/cikk/'+encodeURIComponent(article.slug):null,article_status:article?.status||null,payments:invoicing?await invoicing.decorateInvoices('publication',payments.map(publicPayment),{admin}):payments.map(publicPayment),
   can_edit:mutable,can_submit:mutable&&ctx.membership.active&&capacity,can_withdraw:['submitted','approved'].includes(p.status)&&!open&&!paid,
   is_free:!!grant||freeEligible,free_until:FREE_LAUNCH_UNTIL,free_grant:grant,
   can_checkout:!launch&&p.status==='approved'&&p.approved_revision===p.revision&&ctx.membership.active&&capacity&&config.ready&&!open&&!paid&&!payments.some(x=>x.environment===config.environment&&x.status==='succeeded'&&x.revision===p.revision),
   can_publish:admin&&((p.status==='paid'&&paid&&p.approved_revision===p.revision)||freeEligible)&&capacity,
   can_unpublish:admin&&p.status==='published',can_republish:admin&&p.status==='unpublished'&&(paid||!!grant),
   ...(admin?{account_id:p.account_id,listing_id:p.listing_id,account_email:ctx.account?.email||null,listing_name:ctx.listing?.name||null,approved_by:p.approved_by}: {})};
 }
 async function detailEnvelope(id,accountId=null,{admin=false}={}){const publication=await getPublication(id,accountId,{admin});const row=(await pool.query('SELECT account_id FROM provider_publications WHERE id=$1',[id])).rows[0];return {...await getOverview(row.account_id),publication};}
 async function paymentSummary(accountId,id){
  const full=await detailEnvelope(id,accountId);const p=full.publication;
  return {publication:{id:p.id,status:p.status,revision:p.revision,approved_revision:p.approved_revision,paid_revision:p.paid_revision,can_checkout:p.can_checkout,is_free:p.is_free,free_until:p.free_until,free_grant:p.free_grant},plan:PLAN,ready:config.ready,environment:config.environment,billing:full.billing,quota:full.quota,membership:{active:full.membership.active,reason:full.membership.reason,free_until:full.membership.free_until},payments:p.payments,offer:full.offer};
 }
 async function createDraft(accountId,body={}){
  const values=cleanText(body);
  const id=await tx(async c=>{
   await lockAccountListing(c,accountId);const ctx=await member(c,accountId);
   if(!ctx.account?.email_verified_at||ctx.account.disabled_at)throw fail('LOGIN_REQUIRED','Jelentkezz be újra.',401);
   if(!ctx.listing||!['provider','organization'].includes(ctx.listing.kind))throw fail('PROVIDER_PROFILE_REQUIRED','Előbb hozd létre vagy kapcsold a fiókodhoz a szolgáltatói adatlapodat.',403);
   const drafts=(await c.query("SELECT count(*)::int AS n FROM provider_publications WHERE (account_id=$1 OR listing_id=$2) AND deleted_at IS NULL AND status IN ('draft','changes_requested','rejected')",[accountId,ctx.listing.id])).rows[0].n;
   if(drafts>=10)throw fail('DRAFT_LIMIT_EXCEEDED','Legfeljebb tíz befejezetlen piszkozatod lehet. Folytass vagy törölj egy meglévőt.',409);
   const id=crypto.randomUUID(),revision=crypto.randomUUID();const p=(await c.query(`INSERT INTO provider_publications(id,account_id,listing_id,title,excerpt,body,category,revision,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING *`,[id,accountId,ctx.listing.id,values.title,values.excerpt,values.body,values.category,revision,clock()])).rows[0];
   await log(c,p,'draft_created','provider');return id;
  });return detailEnvelope(id,accountId);
 }
 async function saveDraft(accountId,id,body){
  await tx(async c=>{const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);await editable(c,p);const v=cleanText(body,p);
   await c.query('UPDATE provider_publications SET title=$2,excerpt=$3,body=$4,category=$5 WHERE id=$1',[id,v.title,v.excerpt,v.body,v.category]);const revision=await bump(c,p);await log(c,{...p,revision},'draft_saved','provider');
  });return detailEnvelope(id,accountId);
 }
 async function submit(accountId,id,body){
  await tx(async c=>{const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);await editable(c,p);if(body.rights_accepted!==true)throw fail('RIGHTS_REQUIRED','A beküldéshez nyilatkozz a szöveg és a képek felhasználási jogáról.');
   requireMember(await member(c,accountId,p.listing_id));await validateReady(c,p);const q=await reserve(c,p);
   await c.query("UPDATE provider_publications SET status='submitted',rights_revision=revision,rights_at=$2,submitted_at=$2,reservation_month=$3,review_note='',approved_revision=NULL,approved_snapshot=NULL,approved_at=NULL,approved_by=NULL,updated_at=$2 WHERE id=$1",[id,clock(),q.month]);
   await log(c,p,'submitted','provider',{reservation_month:q.month,rights_accepted:true});await queueMail(c,p,'submitted:'+id+':'+p.revision,'Beküldött cikk – MENTÁL.hu','A cikkedet elbírálásra rögzítettük. Fizetést csak az elfogadott változatra kérünk; a tényleges megjelenést külön szerkesztőségi művelet indítja.');
  });return detailEnvelope(id,accountId);
 }
 async function withdraw(accountId,id,body){
  await tx(async c=>{const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);if(!['submitted','approved'].includes(p.status)||await financialLock(c,p))throw fail('PUBLICATION_LOCKED','Ezt a kéziratot most nem lehet visszavonni.',409);const revision=await bump(c,p);await log(c,{...p,revision},'withdrawn','provider');});return detailEnvelope(id,accountId);
 }
 async function deleteDraft(accountId,id,body){
  await tx(async c=>{const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);await editable(c,p);await c.query('UPDATE provider_publications SET deleted_at=$2,updated_at=$2 WHERE id=$1',[id,clock()]);await c.query('DELETE FROM provider_publication_images WHERE publication_id=$1',[id]);await log(c,p,'draft_deleted','provider');});return {ok:true,...await getOverview(accountId)};
 }
 async function uploadImage(accountId,id,body,file){
  if(!file?.buffer||!Buffer.isBuffer(file.buffer)||!file.buffer.length||file.buffer.length>LIMITS.image_bytes)throw fail('INVALID_IMAGE','Legfeljebb 5 MB-os JPG, PNG vagy WebP képet tölts fel.');
  let info;try{info=inspectMedia(file.buffer,'image');}catch{throw fail('MEDIA_TYPE_UNSUPPORTED','Érvényes JPG, PNG vagy WebP képet tölts fel.');}
  if(!['image/jpeg','image/png','image/webp'].includes(info.mime_type))throw fail('MEDIA_TYPE_UNSUPPORTED','JPG, PNG vagy WebP képet tölts fel.');
  const metadata=imageMetadata(body),sha=crypto.createHash('sha256').update(file.buffer).digest('hex');
  await tx(async c=>{
   const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);await editable(c,p);const current=await images(c,id);
   if(current.length>=3)throw fail('IMAGE_LIMIT_EXCEEDED','Egy cikkhez legfeljebb három kép tartozhat.');
   const used=Number((await c.query('SELECT COALESCE(sum(i.bytes),0) AS bytes FROM provider_publication_images i JOIN provider_publications p ON p.id=i.publication_id WHERE (p.account_id=$1 OR p.listing_id=$2) AND i.data IS NOT NULL',[accountId,p.listing_id])).rows[0].bytes);
   if(used+file.buffer.length>LIMITS.private_bytes)throw fail('IMAGE_STORAGE_FULL','A privát képek tárhelye megtelt. Töröld a már nem használt piszkozatokat vagy képeket.',409);
   const imageId=crypto.randomUUID(),ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[info.mime_type];
   await c.query('INSERT INTO provider_publication_images(id,publication_id,position,filename,mime_type,data,bytes,width,height,sha256,alt_text,caption,credit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[imageId,id,current.length,'provider-'+imageId+'.'+ext,info.mime_type,file.buffer,file.buffer.length,info.width,info.height,sha,metadata.alt_text,metadata.caption,metadata.credit]);
   const revision=await bump(c,p);await log(c,{...p,revision},'image_uploaded','provider',{image_id:imageId,bytes:file.buffer.length,mime_type:info.mime_type});
  });return detailEnvelope(id,accountId);
 }
 async function updateImage(accountId,id,imageId,body){
  await tx(async c=>{
   const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);await editable(c,p);const rows=await images(c,id),row=rows.find(i=>i.id===imageId);
   if(!row)throw fail('IMAGE_NOT_FOUND','A kép nem található.',404);const v=imageMetadata(body,row);
   await c.query('UPDATE provider_publication_images SET alt_text=$2,caption=$3,credit=$4 WHERE id=$1',[imageId,v.alt_text,v.caption,v.credit]);
   if(Object.hasOwn(body,'position')){const position=Number(body.position);if(!Number.isInteger(position)||position<0||position>=rows.length)throw fail('INVALID_IMAGE_POSITION','Érvénytelen képsorrend.');const ordered=rows.filter(i=>i.id!==imageId);ordered.splice(position,0,row);for(let n=0;n<ordered.length;n++)await c.query('UPDATE provider_publication_images SET position=$2 WHERE id=$1',[ordered[n].id,n]);}
   const revision=await bump(c,p);await log(c,{...p,revision},'image_updated','provider',{image_id:imageId});
  });return detailEnvelope(id,accountId);
 }
 async function deleteImage(accountId,id,imageId,body){
  await tx(async c=>{
   const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);await editable(c,p);
   if(!UUID.test(String(imageId||''))||!(await c.query('DELETE FROM provider_publication_images WHERE id=$1 AND publication_id=$2',[imageId,id])).rowCount)throw fail('IMAGE_NOT_FOUND','A kép nem található.',404);
   const rows=await images(c,id);for(let n=0;n<rows.length;n++)await c.query('UPDATE provider_publication_images SET position=$2 WHERE id=$1',[rows[n].id,n]);
   const revision=await bump(c,p);await log(c,{...p,revision},'image_deleted','provider',{image_id:imageId});
  });return detailEnvelope(id,accountId);
 }
 async function privateImage(id,imageId,accountId=null,{admin=false}={}){
  if(!UUID.test(String(id||''))||!UUID.test(String(imageId||'')))throw fail('IMAGE_NOT_FOUND','A kép nem található.',404);
  const row=(await pool.query(`SELECT i.filename,i.mime_type,i.bytes,COALESCE(i.data,m.data) AS data FROM provider_publication_images i JOIN provider_publications p ON p.id=i.publication_id LEFT JOIN media m ON m.id=i.media_id WHERE p.id=$1 AND i.id=$2 AND p.deleted_at IS NULL AND ($3::boolean OR p.account_id=$4)`,[id,imageId,admin,accountId])).rows[0];
  if(!row?.data)throw fail('IMAGE_NOT_FOUND','A kép nem található.',404);return row;
 }
 function paragraphs(body){return String(body).split(/\n\s*\n/).filter(Boolean).map(p=>'<p>'+escape(p).replace(/\n/g,'<br>')+'</p>').join('\n');}
 function pictureHtml(i,src){const caption=[i.caption,i.credit?'Kép: '+i.credit:''].filter(Boolean).join(' · ');return '<figure><img src="'+escape(src)+'" alt="'+escape(i.alt_text)+'" width="'+i.width+'" height="'+i.height+'" loading="lazy">'+(caption?'<figcaption>'+escape(caption)+'</figcaption>':'')+'</figure>';}
 async function preview(id,accountId=null,{admin=false}={}){
  const p=await getPublication(id,accountId,{admin});return '<!doctype html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>Privát cikkelőnézet – MENTÁL.hu</title><style>body{font:18px/1.7 system-ui,sans-serif;color:#142d37;background:#f8faf9;margin:0}main{max-width:780px;margin:auto;padding:32px 22px}h1{font-size:2rem;line-height:1.2}.notice{padding:12px 16px;background:#e8f4ef;border-radius:10px;font-size:15px}img{max-width:100%;height:auto}figure{margin:28px 0}figcaption{font-size:14px;color:#51636b}.lead{font-size:1.15rem;font-weight:600}p{overflow-wrap:anywhere;white-space:normal}</style></head><body><main><p class="notice">Privát előnézet · A nyilvános megjelenés külön szerkesztőségi művelet.</p><h1>'+escape(p.title||'Cím nélküli piszkozat')+'</h1>'+(p.excerpt?'<p class="lead">'+escape(p.excerpt)+'</p>':'')+(p.images[0]?pictureHtml(p.images[0],p.images[0].url):'')+paragraphs(p.body)+p.images.slice(1).map(i=>pictureHtml(i,i.url)).join('')+'</main></body></html>';
 }
 async function snapshotMatches(c,p,saved){if(!saved)return false;const current=await snapshot(c,p);current.author_name=saved.author_name;return snapshotHash(current)===snapshotHash(saved);}
 async function paidFor(c,p){return (await c.query("SELECT * FROM provider_publication_payments WHERE publication_id=$1 AND revision=$2 AND environment='production' AND status='succeeded' AND refund_amount<12700 ORDER BY created_at DESC LIMIT 1",[p.id,p.revision])).rows[0];}
 async function publish(c,p,actor,{republish=false}={}){
  const payment=await paidFor(c,p),grant=freeGrant(p),hasPaid=!!payment&&p.paid_revision===p.revision;
  const ctx=await member(c,p.account_id,p.listing_id);
  if(!ctx.account?.email_verified_at||ctx.account.disabled_at||!ctx.account.approved_at||!ctx.listing||ctx.listing.status==='rejected')throw fail('PROVIDER_UNAVAILABLE','A szerző megerősített fiókja és a hozzá kapcsolt elfogadott adatlap most nem érhető el.',409);
  // Only an uncharged, approved manuscript can receive a new free grant. A
  // pending/unknown debit and all real paid/refunded history keep their own path.
  const firstFree=!grant&&!hasPaid&&freeLaunchActive(clock())&&p.status==='approved'&&p.approved_revision===p.revision&&ctx.membership.active&&!p.paid_at&&!p.paid_revision&&!p.article_id&&!p.published_at&&!await financialLock(c,p);
  const isFree=!!grant||firstFree;
  if((!hasPaid&&!isFree)||p.approved_revision!==p.revision)throw fail('PAYMENT_REQUIRED','A közzétételhez az elfogadott változat ingyenes megjelenési jogosultsága vagy sikeres éles fizetése szükséges.',402);
  if(!await snapshotMatches(c,p,p.approved_snapshot)||(hasPaid&&snapshotHash(payment.content_snapshot)!==snapshotHash(p.approved_snapshot)))throw fail('APPROVAL_MISMATCH','A megjelenésre jogosult és elfogadott változat nem egyezik a kézirattal. Szerkesztőségi ellenőrzés szükséges.',409);
  await validateReady(c,p);
  if(republish){
   if(p.status!=='unpublished'||!p.article_id||!p.published_at)throw fail('PUBLICATION_STATE_CONFLICT','Csak korábban megjelent, elrejtett cikk tehető újra közzé.',409);
   if(!(await c.query("UPDATE articles SET status='published',updated_at=$2 WHERE id=$1 AND publication_origin='provider_publication' RETURNING id",[p.article_id,clock()])).rowCount)throw fail('ARTICLE_NOT_FOUND','A korábban létrehozott cikk nem található.',409);
   await c.query("UPDATE provider_publications SET status='published',updated_at=$2 WHERE id=$1",[p.id,clock()]);await log(c,p,'republished',actor,{article_id:p.article_id});return;
  }
  if(p.status==='published'&&p.article_id)return;
  if((hasPaid?p.status!=='paid':!firstFree)||p.article_id||p.published_at)throw fail('PUBLICATION_STATE_CONFLICT','Csak az elfogadott, megjelenésre jogosult és még meg nem jelent kézirat publikálható.',409);
  await reserve(c,p);const rows=(await c.query('SELECT * FROM provider_publication_images WHERE publication_id=$1 ORDER BY position',[p.id])).rows;
  for(const image of [...rows].sort((a,b)=>a.sha256.localeCompare(b.sha256))){
   if(!image.data)throw fail('IMAGE_DATA_UNAVAILABLE','A jóváhagyott kép nem érhető el.',409);
   // A private upload enters the guarded public media store in this publication
   // transaction only. Deduplication never makes a still-private upload public.
   const media=(await c.query(`INSERT INTO media(filename,mime_type,data,width,height,alt_text,mcp_managed,sha256) VALUES($1,$2,$3,$4,$5,$6,true,$7) ON CONFLICT(sha256) WHERE mcp_managed AND sha256 IS NOT NULL DO UPDATE SET sha256=EXCLUDED.sha256 RETURNING id`,[image.filename,image.mime_type,image.data,image.width,image.height,image.alt_text,image.sha256])).rows[0];
   image.media_id=media.id;await c.query('UPDATE provider_publication_images SET media_id=$2,data=NULL WHERE id=$1',[image.id,media.id]);
  }
  const hero=rows[0],content=paragraphs(p.body)+rows.slice(1).map(i=>pictureHtml(i,'/media/'+i.media_id)).join('\n');
  const slug=(slugify(p.title,{lower:true,strict:true,locale:'hu'}).slice(0,100)||'szakertoi-cikk')+'-'+p.id.slice(0,8);
  const stamp=clock(),author=p.approved_snapshot.author_name;
  if(firstFree&&!freeLaunchActive(stamp))throw fail('FREE_LAUNCH_ENDED','Az ingyenes megjelenési időszak véget ért. A kézirat megmaradt; frissítsd az állapotát.',409);
  const article=(await c.query(`INSERT INTO articles(slug,title,category,excerpt,content_html,author_name,hero_image_id,hero_image_path,hero_image_alt,hero_image_caption,status,featured,seo_title,seo_description,reading_minutes,published_at,created_at,updated_at,external_id,content_revision,publication_origin,approved_at,approval_ref,sources,publication_funding)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'published',false,$2,$4,$11,$12,$12,$12,$13,$14,'provider_publication',$15,$16,'[]'::jsonb,$17) RETURNING id`,[slug,p.title,p.category,p.excerpt,content,author,hero?.media_id||null,hero?'/media/'+hero.media_id:'',hero?.alt_text||'',hero?[hero.caption,hero.credit?'Kép: '+hero.credit:''].filter(Boolean).join(' · '):'',Math.max(1,Math.ceil(p.body.split(/\s+/).length/200)),stamp,'provider-publication:'+p.id,p.revision,p.approved_at,'provider-publication:'+p.id+':'+p.revision,isFree?'free_launch':'paid'])).rows[0];
  if(firstFree){
   await c.query("UPDATE provider_publications SET status='published',article_id=$2,published_at=$3,updated_at=$3,free_grant_revision=revision,free_granted_at=$3,free_granted_by=$4,free_grant_reason='launch_2027q1',free_grant_until=$5 WHERE id=$1",[p.id,article.id,stamp,actor||'admin',FREE_LAUNCH_UNTIL]);
   await log(c,p,'free_publication_granted',actor,{article_id:article.id,reason:'launch_2027q1',free_until:FREE_LAUNCH_UNTIL,terms_version:TERMS_VERSION,snapshot_hash:snapshotHash(p.approved_snapshot)});
  }else await c.query("UPDATE provider_publications SET status='published',article_id=$2,published_at=$3,updated_at=$3 WHERE id=$1",[p.id,article.id,stamp]);
  await log(c,p,'published',actor,{article_id:article.id,month:monthKey(stamp),payment_id:payment?.id||null,funding:isFree?'free_launch':'paid'});
  await queueMail(c,p,'published:'+p.id,'Megjelent a szakmai cikked – MENTÁL.hu','Az elfogadott szakmai cikked megjelent a MENTÁL.hu-n.'+(isFree?' A megjelenés az indulási ajánlat keretében díjmentes; fizetés és számlázási feladat nem keletkezett.':'')+'\n\n'+origin+'/cikk/'+slug,payment?.id||null);
 }
 async function adminAction(id,body,actor='admin'){
  if(!body||!['approve','request_changes','reject','publish','unpublish','republish'].includes(body.action))throw fail('INVALID_ACTION','Érvénytelen szerkesztőségi művelet.');
  let reason='';if(['request_changes','reject','unpublish'].includes(body.action)){reason=textField(body.reason,2000,'Indoklás',{empty:false});if(characterCount(reason)<10)throw fail('REASON_REQUIRED','Legalább tíz karakteres, érdemi indoklást adj meg.');}
  await tx(async c=>{
   const p=await lockPublication(c,id);expected(p,body.expected_revision);
   if(body.action==='publish'||body.action==='republish')return publish(c,p,actor,{republish:body.action==='republish'});
   if(body.action==='unpublish'){
    if(p.status==='unpublished')return;if(p.status!=='published'||!p.article_id)throw fail('PUBLICATION_STATE_CONFLICT','Csak megjelent cikk rejthető el.',409);
    await c.query("UPDATE articles SET status='draft',updated_at=$2 WHERE id=$1 AND publication_origin='provider_publication'",[p.article_id,clock()]);
    await c.query("UPDATE provider_publications SET status='unpublished',review_note=$2,updated_at=$3 WHERE id=$1",[id,reason,clock()]);await log(c,p,'unpublished',actor,{reason});await queueMail(c,p,'unpublished:'+id+':'+crypto.randomUUID(),'A szakmai cikked megjelenése szünetel – MENTÁL.hu','A szerkesztőség elrejtette a cikkedet.\n\nIndoklás: '+reason);return;
   }
   if(!['submitted','approved'].includes(p.status)||await financialLock(c,p))throw fail('PUBLICATION_LOCKED','Ez a változat most nem bírálható el.',409);
   if(body.action==='approve'){
    if(p.status==='approved'&&p.approved_revision===p.revision)return;
    const ctx=await member(c,p.account_id,p.listing_id);requireMember(ctx);await validateReady(c,p);await reserve(c,p);
    if(p.rights_revision!==p.revision||!p.rights_at)throw fail('RIGHTS_REQUIRED','A szerzőnek ehhez a változathoz kell elfogadnia a felhasználási nyilatkozatot.',409);
    const approved=await snapshot(c,p,ctx);
    await c.query("UPDATE provider_publications SET status='approved',approved_revision=revision,approved_snapshot=$2,approved_at=$3,approved_by=$4,review_note='',updated_at=$3 WHERE id=$1",[id,approved,clock(),actor]);await log(c,p,'approved',actor,{snapshot_hash:snapshotHash(approved)});
    await queueMail(c,p,'approved:'+id+':'+p.revision,'Elfogadtuk a szakmai cikkedet – MENTÁL.hu','Elfogadtuk a beküldött cikk és képek jelenlegi változatát. '+(freeLaunchActive(clock())?FREE_LAUNCH_LABEL+' végéig a cikkmegjelenés díjmentes, a havi két megjelenési helyen belül. Az elfogadott anyagot a szerkesztőség külön teszi közzé; fizetést most nem kell indítanod. Az ingyenesség a határidőig ténylegesen közzétett változathoz tartozik.':'Az egyszeri kedvezményes megjelenési díj 10 000 Ft + 2700 Ft áfa, összesen 12 700 Ft. Fizetést a fiókodból indíthatsz; a sikeres fizetés után a szerkesztőség teszi közzé az anyagot.'));
   }else{
    const status=body.action==='reject'?'rejected':'changes_requested';
    await c.query('UPDATE provider_publications SET status=$2,review_note=$3,approved_revision=NULL,approved_snapshot=NULL,approved_at=NULL,approved_by=NULL,reservation_month=NULL,updated_at=$4 WHERE id=$1',[id,status,reason,clock()]);await log(c,p,body.action,actor,{reason});await queueMail(c,p,status+':'+id+':'+crypto.randomUUID(),body.action==='reject'?'Szerkesztőségi döntés a cikkedről – MENTÁL.hu':'Javítást kérünk a cikkeden – MENTÁL.hu','Szerkesztőségi indoklás:\n'+reason+'\n\nA fiókodban módosíthatod a kéziratot, és új elbírálást kérhetsz. Fizetés nem történt.');
   }
  });return detailEnvelope(id,null,{admin:true});
 }
 async function adminArticleAction(articleId,action,actor='admin',reason='Szerkesztőségi elrejtés az adminfelületről.'){
  const p=(await pool.query('SELECT id,revision FROM provider_publications WHERE article_id=$1 AND deleted_at IS NULL',[articleId])).rows[0];if(!p)throw fail('PUBLICATION_NOT_FOUND','A szakértői megjelenés nem található.',404);
  return adminAction(p.id,{action,expected_revision:p.revision,reason},actor);
 }
 function paymentRequest(id,publicationId,email){return {
  PaymentType:'Immediate',PaymentWindow:'00:30:00',GuestCheckOut:true,FundingSources:['BankCard'],PaymentRequestId:id,Locale:'hu-HU',Currency:'HUF',PayerHint:email,
  RedirectUrl:origin+'/fiokom/cikkfizetes?id='+encodeURIComponent(publicationId),CallbackUrl:origin+'/api/barion/publications/callback',OrderNumber:id,
  Transactions:[{POSTransactionId:id,Payee:config.payee,Total:PLAN.gross,Comment:'MENTÁL.hu eseti szakértői cikkmegjelenés',Items:[{Name:'MENTÁL.hu kedvezményes cikkmegjelenés',Description:'Egyszeri szakértői cikkmegjelenési díj',Quantity:1,Unit:'darab',UnitPrice:PLAN.gross,ItemTotal:PLAN.gross}]}]
 };}
 function termsSnapshot(){let html;try{html=require('./subscription-views.cjs').renderSubscriptionTerms();}catch{html=publicationTerms();}
  const selected=html.match(/<article class="subscription-legal">([\s\S]*?)<\/article>/)?.[1]||html;
  return sanitizeHtml(selected.replace(/<\/(?:p|h[1-6]|section|li)>/g,'\n\n'),{allowedTags:[],allowedAttributes:{}}).replace(/\n{3,}/g,'\n\n').trim();
 }
 async function checkout(accountId,id,body){
  if(freeLaunchActive(clock()))await tx(async c=>{const p=await lockPublication(c,id,accountId);expected(p,body?.expected_revision);throw Object.assign(fail('FREE_LAUNCH_ACTIVE',FREE_LAUNCH_LABEL+' végéig a cikkmegjelenés díjmentes. Az elfogadott kéziratot a szerkesztőség fizetés nélkül teheti közzé.',409),{offer:freeLaunchOffer(clock())});});
  if(!config.ready)throw fail('PAYMENTS_NOT_CONFIGURED','Az eseti Barion-fizetés még nincs bekapcsolva.',503);
  const billing=validateBilling(body);
  const payment=await tx(async c=>{
   const p=await lockPublication(c,id,accountId);expected(p,body.expected_revision);
   const existing=(await c.query('SELECT * FROM provider_publication_payments WHERE publication_id=$1 AND (status=ANY($2::text[]) OR (revision=$3 AND environment=$4 AND status=\'succeeded\')) ORDER BY created_at DESC LIMIT 1',[id,OPEN_PAYMENTS,p.revision,config.environment])).rows[0];
   if(existing)return existing;
   if(p.status!=='approved'||p.approved_revision!==p.revision||p.paid_at||p.published_at)throw fail('PUBLICATION_NOT_APPROVED','Csak a szerkesztőség által elfogadott és még ki nem fizetett változat rendelhető meg.',409);
   const ctx=await member(c,accountId,p.listing_id);requireMember(ctx);await validateReady(c,p);await reserve(c,p);
   if(!await snapshotMatches(c,p,p.approved_snapshot)||p.rights_revision!==p.revision)throw fail('APPROVAL_MISMATCH','A kézirat nem egyezik az elfogadott változattal. Új elbírálás szükséges.',409);
   billing.billing_email=ctx.account.email;
   const paymentId=crypto.randomUUID(),idempotency=crypto.randomUUID(),request=paymentRequest(paymentId,id,ctx.account.email),stamp=clock(),terms=termsSnapshot();
   const consents={terms_accepted:true,privacy_accepted:true,service_start_accepted:true,rights_accepted:true,revision:p.revision,terms_version:TERMS_VERSION,accepted_at:stamp.toISOString()};
   const row=(await c.query(`INSERT INTO provider_publication_payments(id,publication_id,account_id,listing_id,revision,content_snapshot,environment,payment_request_id,idempotency_key,merchant_fingerprint,request_ciphertext,billing_ciphertext,terms_version,terms_snapshot,consents,consent_at,created_at,updated_at,next_attempt_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$1,$8,$9,$10,$11,$12,$13,$14,$15,$15,$15,$15) RETURNING *`,[paymentId,id,accountId,p.listing_id,p.revision,p.approved_snapshot,config.environment,idempotency,merchantFingerprint,seal(request),seal(billing),TERMS_VERSION,terms,consents,stamp])).rows[0];
   await c.query("UPDATE provider_publications SET status='payment_pending',current_payment_id=$2,updated_at=$3 WHERE id=$1",[id,paymentId,stamp]);
   await log(c,p,'publication_ordered','provider',{payment_id:paymentId,environment:config.environment,gross:PLAN.gross,terms_version:TERMS_VERSION,consents});
   await queueMail(c,p,'order:'+paymentId,'Szakértői cikkmegjelenés megrendelése – MENTÁL.hu',(config.environment==='sandbox'?'TESZTMEGRENDELÉS – nem valódi fizetés.\n\n':'')+'Rögzítettük az elfogadott cikkváltozatra vonatkozó eseti megrendelésedet.\n\nMegrendelés: '+paymentId+'\nDíj: 10 000 Ft + 2700 Ft áfa, összesen 12 700 Ft. Ez egyszeri díj, automatikus ismételt terhelést nem indít. A sikeres fizetés után a szerkesztőség külön teszi közzé az elfogadott változatot.\n\nElfogadott feltételek: '+TERMS_VERSION+'\n'+origin+'/aszf\n'+origin+'/fizetesi-adatkezeles\n\nAz elfogadott ÁSZF szövege:\n\n'+terms+'\n\nElfogadott nyilatkozatok: ÁSZF, adatkezelési tájékoztató, teljesítés megkezdése, felhasználási jogok.',paymentId);
   return row;
  });
  await startPayment(payment.id);const current=(await paymentRows(pool,id)).find(p=>p.id===payment.id)||payment;
  return {ok:true,...await paymentSummary(accountId,id),payment:publicPayment(current),gateway_url:publicPayment(current)?.gateway_url};
 }
 async function finishWithoutPayment(c,p,payment,code,status){
  await c.query('UPDATE provider_publication_payments SET status=$2,error_code=$3,start_claim_until=NULL,updated_at=$4 WHERE id=$1',[payment.id,status,code,clock()]);
  if(p.current_payment_id===payment.id&&p.status==='payment_pending'&&p.revision===payment.revision&&!OPEN_PAYMENTS.includes(status))await c.query("UPDATE provider_publications SET status='approved',updated_at=$2 WHERE id=$1",[p.id,clock()]);
 }
 async function startPayment(paymentId){
  if(!config.ready&&!freeLaunchActive(clock()))return;
  const claim=await tx(async c=>{
   const seed=(await c.query('SELECT publication_id FROM provider_publication_payments WHERE id=$1',[paymentId])).rows[0];if(!seed)return null;
   const publication=await lockPublication(c,seed.publication_id);const p=(await c.query('SELECT * FROM provider_publication_payments WHERE id=$1 FOR UPDATE',[paymentId])).rows[0];
   if(p.barion_payment_id||!['created','starting','uncertain'].includes(p.status)||p.environment!==config.environment||(p.start_claim_until&&new Date(p.start_claim_until)>clock()))return null;
   // A worker that slept through the whole offer must not debit an old order in
   // April. Only a fresh customer checkout accepted after the cutoff may start.
   const launchOrder=[p.consent_at,p.created_at].some(value=>new Date(value).getTime()<Date.parse(FREE_LAUNCH_UNTIL));
   if(freeLaunchActive(clock())||launchOrder){
    const status=p.start_attempts>0?'manual_review':'cancelled',code=p.start_attempts>0?'LAUNCH_FREE_PAYMENT_REVIEW':'LAUNCH_FREE_PAYMENT_CANCELLED';
    await finishWithoutPayment(c,publication,p,code,status);
    await log(c,publication,'publication_payment_paused_for_free_launch','system',{payment_id:p.id,was_sent:p.start_attempts>0,status});return null;
   }
   if(!config.ready)return null;
   if(p.merchant_fingerprint!==merchantFingerprint){await finishWithoutPayment(c,publication,p,'MERCHANT_CONFIGURATION_CHANGED','manual_review');return null;}
   if(p.start_attempts>=3||(p.start_attempts>0&&clock()-new Date(p.created_at)>15*60000)){await finishWithoutPayment(c,publication,p,'START_RECONCILIATION_REQUIRED','manual_review');return null;}
   const ctx=await member(c,p.account_id,p.listing_id);
   // Replaying the same persisted idempotency key may recover an existing debit;
   // after eligibility changes the unknown result stays blocked for manual review.
   if(!ctx.membership.active||publication.status!=='payment_pending'||publication.current_payment_id!==p.id||publication.revision!==p.revision||publication.approved_revision!==p.revision){
    await finishWithoutPayment(c,publication,p,p.start_attempts?'INELIGIBLE_PAYMENT_UNCERTAIN':'PUBLICATION_NOT_ELIGIBLE',p.start_attempts?'manual_review':'cancelled');return null;
   }
   try{await reserve(c,publication);await validateReady(c,publication);}catch{await finishWithoutPayment(c,publication,p,p.start_attempts?'INELIGIBLE_PAYMENT_UNCERTAIN':'PUBLICATION_NOT_ELIGIBLE',p.start_attempts?'manual_review':'cancelled');return null;}
   if(!await snapshotMatches(c,publication,p.content_snapshot)){await finishWithoutPayment(c,publication,p,'APPROVAL_MISMATCH',p.start_attempts?'manual_review':'cancelled');return null;}
   await c.query("UPDATE provider_publication_payments SET status='starting',start_attempts=start_attempts+1,start_claim_until=$2,updated_at=$3 WHERE id=$1",[p.id,new Date(clock().getTime()+30000),clock()]);
   return {p,publication,request:unseal(p.request_ciphertext)};
  });if(!claim)return;
  let response,startError;try{response=await gatewayClient.start(claim.request,claim.p.idempotency_key);}catch(error){startError=error;}
  await tx(async c=>{
   const publication=await lockPublication(c,claim.publication.id),p=(await c.query('SELECT * FROM provider_publication_payments WHERE id=$1 FOR UPDATE',[claim.p.id])).rows[0];
   if(p.barion_payment_id||p.applied_at||p.status==='refunded')return;
   if(startError){
    const uncertain=startError.uncertain===true||!startError.code;
    await finishWithoutPayment(c,publication,p,uncertain?'BARION_RESULT_UNCERTAIN':'BARION_REJECTED',uncertain?'uncertain':'failed');
    await c.query('UPDATE provider_publication_payments SET next_attempt_at=$2 WHERE id=$1',[p.id,new Date(clock().getTime()+60000)]);
    if(!uncertain)await queueMail(c,publication,'failed:'+p.id,'A cikkmegjelenés fizetése nem sikerült – MENTÁL.hu','A '+p.id+' azonosítójú fizetést a szolgáltató nem fogadta el. Az elfogadott kézirat megmaradt, új fizetést a fiókodból indíthatsz.',p.id);return;
   }
   const id=response?.PaymentId;
   if(!BARION_ID.test(String(id||''))){await finishWithoutPayment(c,publication,p,'BARION_RESULT_UNCERTAIN','uncertain');await c.query('UPDATE provider_publication_payments SET next_attempt_at=$2 WHERE id=$1',[p.id,new Date(clock().getTime()+60000)]);return;}
   const url=gatewayUrl(response.GatewayUrl,config,id);
   await c.query("UPDATE provider_publication_payments SET status='pending',barion_payment_id=$2,barion_status=$3,gateway_url=$4,start_claim_until=NULL,error_code=$5,next_attempt_at=$6,updated_at=$7 WHERE id=$1",[p.id,normalizeId(id),String(response.Status||'Prepared').slice(0,80),url,url||response.Status==='Succeeded'?null:'GATEWAY_URL_UNAVAILABLE',new Date(clock().getTime()+60000),clock()]);
  });
  if(response?.PaymentId)await refreshPayment(claim.p.id);
 }
 async function refreshPayment(identifier,accountId=null){
  if(!UUID.test(String(identifier||''))&&!BARION_ID.test(String(identifier||'')))throw fail('PAYMENT_NOT_FOUND','A fizetés nem található.',404);
  const seed=(await pool.query('SELECT * FROM provider_publication_payments WHERE id::text=$1 OR barion_payment_id=$2 LIMIT 1',[identifier,normalizeId(identifier)])).rows[0];
  if(!seed||(accountId!==null&&String(seed.account_id)!==String(accountId)))throw fail('PAYMENT_NOT_FOUND','A fizetés nem található.',404);
  if(seed.environment!==config.environment||!config.ready||!seed.barion_payment_id||seed.status==='refunded')return publicPayment(seed);
  if(seed.merchant_fingerprint!==merchantFingerprint){await pool.query('UPDATE provider_publication_payments SET error_code=\'MERCHANT_CONFIGURATION_CHANGED\' WHERE id=$1',[seed.id]);return publicPayment(seed);}
  const stamp=clock(),claim=await pool.query('UPDATE provider_publication_payments SET checked_at=$2,check_claim_until=$3 WHERE id=$1 AND (checked_at IS NULL OR checked_at<=$4) AND (check_claim_until IS NULL OR check_claim_until<=$2) RETURNING *',[seed.id,stamp,new Date(stamp.getTime()+20000),new Date(stamp.getTime()-5000)]);
  if(!claim.rowCount)return publicPayment(seed);
  let state;try{state=await gatewayClient.state(seed.barion_payment_id);}catch(error){await pool.query('UPDATE provider_publication_payments SET check_claim_until=NULL,error_code=$2,next_attempt_at=$3 WHERE id=$1',[seed.id,safeCode(error.code),new Date(clock().getTime()+60000)]);return publicPayment((await pool.query('SELECT * FROM provider_publication_payments WHERE id=$1',[seed.id])).rows[0]);}
  await applyState(seed.id,state);return publicPayment((await paymentRows(pool,seed.publication_id)).find(p=>p.id===seed.id));
 }
 function refundAmount(state){
  if(state.Status!=='Succeeded')return 0;
  const refunds=(Array.isArray(state.Transactions)?state.Transactions:[]).filter(t=>['Refund','RefundToBankCard','RefundToBankAccount'].includes(t.TransactionType)&&t.Status==='Succeeded'&&t.Currency==='HUF'&&Number(t.Total)>0);
  const transactions=refunds.reduce((sum,t)=>sum+Number(t.Total),0),total=Number(state.Total),difference=Number.isFinite(total)&&total>=0&&total<PLAN.gross?PLAN.gross-total:0;
  return Math.min(PLAN.gross,Math.max(difference,transactions));
 }
 async function applyState(paymentId,state){
  if(!state||typeof state!=='object')return;
  return tx(async c=>{
   const seed=(await c.query('SELECT publication_id FROM provider_publication_payments WHERE id=$1',[paymentId])).rows[0];if(!seed)return;
   const publication=await lockPublication(c,seed.publication_id),p=(await c.query('SELECT * FROM provider_publication_payments WHERE id=$1 FOR UPDATE',[paymentId])).rows[0];
   await c.query('UPDATE provider_publication_payments SET check_claim_until=NULL,barion_status=$2,next_attempt_at=$3,updated_at=$4 WHERE id=$1',[p.id,String(state.Status||'Unknown').slice(0,80),new Date(clock().getTime()+60000),clock()]);
   if(normalizeId(state.PaymentId)!==normalizeId(p.barion_payment_id)||state.PaymentRequestId!==p.payment_request_id||state.Currency!=='HUF'){
    await c.query('UPDATE provider_publication_payments SET status=CASE WHEN applied_at IS NULL AND status=ANY($2::text[]) THEN \'manual_review\' ELSE status END,error_code=\'PAYMENT_IDENTITY_MISMATCH\' WHERE id=$1',[p.id,OPEN_PAYMENTS]);return;
   }
   if(p.status==='refunded')return;
   const request=unseal(p.request_ciphertext),same=publication.current_payment_id===p.id&&publication.revision===p.revision&&publication.approved_revision===p.revision;
   if(p.applied_at){
    const amount=refundAmount(state);
    if(amount>Number(p.refund_amount||0)&&Number.isInteger(amount)){
     const full=amount>=PLAN.gross;
     await c.query('UPDATE provider_publication_payments SET status=$2,refund_amount=$3,refunded_at=$4,error_code=$5 WHERE id=$1',[p.id,full?'refunded':'succeeded',amount,clock(),full?'REFUND_DETECTED':'PARTIAL_REFUND_REVIEW']);
     if(full&&p.environment==='production'&&publication.paid_revision===p.revision){
      await c.query("UPDATE provider_publications SET status='refunded',updated_at=$2 WHERE id=$1",[publication.id,clock()]);
      if(publication.article_id)await c.query("UPDATE articles SET status='draft',updated_at=$2 WHERE id=$1 AND publication_origin='provider_publication'",[publication.article_id,clock()]);
     }
     await c.query("UPDATE provider_publication_invoices SET status='credit_required' WHERE payment_id=$1",[p.id]);
     await log(c,publication,full?'publication_refund_detected':'publication_partial_refund_review','barion',{payment_id:p.id,refund_amount:amount});
     await queueMail(c,publication,'refund:'+p.id+':'+amount,'A cikkmegjelenés fizetésének visszatérítése – MENTÁL.hu','A Bariontól ellenőrzött visszatérítés összege: '+amount+' Ft.\n'+(full&&p.environment==='production'?'A teljes visszatérítés miatt a cikk nem jelenik meg nyilvánosan.':'A részleges visszatérítést elszámolásra rögzítettük; a már kifizetett megjelenési jogosultság megmarad.'),p.id);
    }return;
   }
   if(state.Status==='Succeeded'){
    if(!same||!OPEN_PAYMENTS.includes(p.status)){
     // A late success from an older order cannot satisfy a later revision/order.
     // Retain the evidence for the merchant without touching the current order.
     await c.query('UPDATE provider_publication_payments SET error_code=\'HISTORICAL_PAYMENT_REVIEW\' WHERE id=$1',[p.id]);return;
    }
    const verified=validatePaymentState(state,p,request);
    if(!verified.valid||refundAmount(state)>0||!await snapshotMatches(c,publication,p.content_snapshot)||snapshotHash(p.content_snapshot)!==snapshotHash(publication.approved_snapshot)){
     await c.query("UPDATE provider_publication_payments SET status='manual_review',error_code='PAYMENT_VERIFICATION_FAILED' WHERE id=$1",[p.id]);return;
    }
    let completed=state.CompletedAt?new Date(state.CompletedAt):clock();if(!Number.isFinite(completed.getTime())||completed>new Date(clock().getTime()+300000)||completed<new Date(new Date(p.created_at).getTime()-300000))completed=clock();
    await c.query("UPDATE provider_publication_payments SET status='succeeded',barion_transaction_id=$2,completed_at=$3,applied_at=$4,error_code=NULL WHERE id=$1",[p.id,normalizeId(verified.transaction.TransactionId),completed,clock()]);
    if(p.environment==='production'){
     await c.query("UPDATE provider_publications SET status='paid',paid_revision=$2,paid_at=$3,updated_at=$3 WHERE id=$1",[publication.id,p.revision,clock()]);
     await c.query('INSERT INTO provider_publication_invoices(id,payment_id,billing_ciphertext,net,vat,gross,currency) VALUES($1,$2,$3,10000,2700,12700,\'HUF\') ON CONFLICT(payment_id) DO NOTHING',[crypto.randomUUID(),p.id,p.billing_ciphertext]);
    }else if(publication.status==='payment_pending')await c.query("UPDATE provider_publications SET status='approved',updated_at=$2 WHERE id=$1",[publication.id,clock()]);
    await log(c,publication,'publication_payment_succeeded','barion',{payment_id:p.id,environment:p.environment,gross:PLAN.gross});
    await queueMail(c,publication,'receipt:'+p.id,p.environment==='production'?'Sikeres cikkmegjelenési fizetés – MENTÁL.hu':'Sikeres tesztfizetés – MENTÁL.hu',(p.environment==='sandbox'?'TESZTFIZETÉS – nem történt valódi terhelés, számlázási feladat és közzétételi jogosultság nem keletkezett.':'Sikeresen fogadtuk az egyszeri cikkmegjelenés díját. Az elfogadott és kifizetett kézirat a szerkesztőség közzétételére vár. A tagság későbbi lejárta önmagában nem törli a kifizetett jogosultságot.')+'\n\nFizetés azonosítója: '+p.id+'\nÖsszeg: 10 000 Ft + 2700 Ft áfa = 12 700 Ft.\n\nEz a visszaigazolás nem számla.'+(p.environment==='production'?' A számlakészítési feladatot rögzítettük. A kiállított számlát a fizetési előzményeidnél éred el.':''),p.id);
   }else if(TERMINAL.includes(state.Status)){
    if(['failed','cancelled','expired'].includes(p.status))return;
    const status=state.Status==='Expired'?'expired':state.Status==='Failed'?'failed':'cancelled';
    await c.query('UPDATE provider_publication_payments SET status=$2,completed_at=$3,error_code=$4 WHERE id=$1',[p.id,status,clock(),'PAYMENT_'+state.Status.toUpperCase()]);
    if(same&&publication.status==='payment_pending')await c.query("UPDATE provider_publications SET status='approved',updated_at=$2 WHERE id=$1",[publication.id,clock()]);
    await queueMail(c,publication,'failed:'+p.id,'A cikkmegjelenés fizetése nem fejeződött be – MENTÁL.hu','A '+p.id+' azonosítójú fizetés nem fejeződött be sikeresen. Az elfogadott kézirat megmaradt; a fiókodban ellenőrizheted az állapotát.',p.id);
   }
  });
 }
 async function listPublications(accountId,query={}){
  const status=STATUSES.includes(query.status)?query.status:null;
  const pageSize=Math.min(100,Math.max(1,Number.parseInt(query.page_size,10)||20)),requestedPage=Math.max(1,Number.parseInt(query.page,10)||1);
  const total=(await pool.query('SELECT count(*)::int AS n FROM provider_publications WHERE account_id=$1 AND deleted_at IS NULL AND ($2::text IS NULL OR status=$2)',[accountId,status])).rows[0].n,pages=Math.max(1,Math.ceil(total/pageSize)),page=Math.min(pages,requestedPage);
  const rows=(await pool.query('SELECT id FROM provider_publications WHERE account_id=$1 AND deleted_at IS NULL AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC,id LIMIT $3 OFFSET $4',[accountId,status,pageSize,(page-1)*pageSize])).rows;
  const items=[];for(const row of rows)items.push(await getPublication(row.id,accountId));
  return {...await getOverview(accountId),items,total,page,pages,page_size:pageSize};
 }
 async function adminOverview(query={}){
  const status=STATUSES.includes(query.status)?query.status:null,q=typeof query.q==='string'?query.q.trim().slice(0,200):'';
  const pageSize=Math.min(100,Math.max(1,Number.parseInt(query.page_size,10)||30)),requestedPage=Math.max(1,Number.parseInt(query.page,10)||1);
  const filter="FROM provider_publications p LEFT JOIN provider_accounts a ON a.id=p.account_id LEFT JOIN directory_listings l ON l.id=p.listing_id WHERE p.deleted_at IS NULL AND ($1::text IS NULL OR p.status=$1) AND ($2='' OR p.title ILIKE '%'||$2||'%' OR a.email ILIKE '%'||$2||'%' OR l.name ILIKE '%'||$2||'%')";
  const total=(await pool.query('SELECT count(*)::int AS n '+filter,[status,q])).rows[0].n,pages=Math.max(1,Math.ceil(total/pageSize)),page=Math.min(pages,requestedPage);
  const rows=(await pool.query('SELECT p.id '+filter+' ORDER BY p.updated_at DESC,p.id LIMIT $3 OFFSET $4',[status,q,pageSize,(page-1)*pageSize])).rows;
  const items=[];for(const row of rows)items.push(await getPublication(row.id,null,{admin:true}));
  const counts=(await pool.query(`SELECT count(*) FILTER(WHERE status='submitted')::int AS submitted,count(*) FILTER(WHERE status='approved')::int AS approved,count(*) FILTER(WHERE status='paid')::int AS paid,count(*) FILTER(WHERE status='published')::int AS published,
   (SELECT count(*)::int FROM provider_publication_invoices WHERE status IN ('pending','credit_required')) AS pending_invoices,
   (SELECT count(*)::int FROM provider_publication_payments WHERE status='manual_review' OR error_code IN ('HISTORICAL_PAYMENT_REVIEW','PARTIAL_REFUND_REVIEW','MERCHANT_CONFIGURATION_CHANGED')) AS manual_review FROM provider_publications WHERE deleted_at IS NULL`)).rows[0];
  const invoiceRows=(await pool.query(`SELECT i.*,pay.environment,pay.publication_id,pay.refund_amount,p.title,l.name AS listing_name FROM provider_publication_invoices i JOIN provider_publication_payments pay ON pay.id=i.payment_id JOIN provider_publications p ON p.id=pay.publication_id LEFT JOIN directory_listings l ON l.id=p.listing_id ORDER BY i.created_at DESC LIMIT 100`)).rows;
  const invoices=invoiceRows.map(({billing_ciphertext,...row})=>{let billing=null;try{billing=unseal(billing_ciphertext);}catch{}return {...row,billing};});
  return {items,total,page,pages,page_size:pageSize,counts,invoices:invoicing?await invoicing.decorateInvoices('publication',invoices,{admin:true}):invoices,plan:PLAN,limits:LIMITS,ready:config.ready,environment:config.environment,offer:freeLaunchOffer(clock()),configuration:{payments_enabled:config.payments_enabled,credentials_present:config.credentials,pixel_configured:config.pixel_configured}};
 }
 async function invoiceBilling(invoiceId,client=pool){
  if(!UUID.test(String(invoiceId||'')))throw fail('INVOICE_NOT_FOUND','A számlázási feladat nem található.',404);
  const row=(await client.query(`SELECT i.billing_ciphertext FROM provider_publication_invoices i JOIN provider_publication_payments p ON p.id=i.payment_id WHERE i.id=$1 AND p.environment='production' AND p.applied_at IS NOT NULL AND p.status IN ('succeeded','refunded')`,[invoiceId])).rows[0];
  if(!row)throw fail('INVOICE_NOT_FOUND','A számlázási feladathoz nincs ellenőrzött éles fizetés.',404);
  return unseal(row.billing_ciphertext);
 }
 async function recordInvoice(id,body,actor){
  if(!UUID.test(String(id||'')))throw fail('INVOICE_NOT_FOUND','A számlázási feladat nem található.',404);const details=invoiceMetadata(body);
  const invoice=await tx(async c=>{
   const seed=(await c.query('SELECT p.publication_id FROM provider_publication_invoices i JOIN provider_publication_payments p ON p.id=i.payment_id WHERE i.id=$1',[id])).rows[0];if(!seed)throw fail('INVOICE_NOT_FOUND','A számlázási feladat nem található.',404);
   const publication=await lockPublication(c,seed.publication_id);
   const row=(await c.query('SELECT i.*,p.environment,p.status AS payment_status,p.refund_amount FROM provider_publication_invoices i JOIN provider_publication_payments p ON p.id=i.payment_id WHERE i.id=$1 FOR UPDATE OF i',[id])).rows[0];
   if(row.environment!=='production')throw fail('SANDBOX_INVOICE','Tesztfizetéshez valódi számla nem rögzíthető.',409);
   const same=details.status==='credited'?row.status==='credited'&&row.credit_note_number===details.number&&row.credit_note_url===details.url:row.invoice_number===details.number&&row.invoice_url===details.url;
   if(same)return {id:row.id,status:row.status,invoice_number:row.invoice_number,invoice_url:row.invoice_url,credit_note_number:row.credit_note_number,credit_note_url:row.credit_note_url};
   if(details.status==='issued'&&(row.invoice_number||!['pending','credit_required','credited'].includes(row.status)||!['succeeded','refunded'].includes(row.payment_status)))throw fail('INVOICE_STATE_CONFLICT','Ehhez a fizetéshez most nem rögzíthető új normál számla.',409);
   if(details.status==='credited'&&(row.status!=='credit_required'||!['succeeded','refunded'].includes(row.payment_status)||Number(row.refund_amount)<=0))throw fail('INVOICE_STATE_CONFLICT','Jóváíró bizonylat csak ellenőrzött visszatérítéshez rögzíthető.',409);
   if(details.status==='credited'&&!row.invoice_number)throw fail('ORIGINAL_INVOICE_REQUIRED','Először az eredeti számla adatait rögzítsd.',409);
   if(invoicing)await invoicing.assertManualAllowed(c,'publication',id,details.status);
   const fields=details.status==='credited'?'credit_note_number=$3,credit_note_url=$4,credited_at=$5':'invoice_number=$3,invoice_url=$4,issued_at=$5',status=details.status==='issued'&&row.status!=='pending'?row.status:details.status;
   const result=(await c.query('UPDATE provider_publication_invoices SET status=$2,'+fields+' WHERE id=$1 RETURNING id,status,invoice_number,invoice_url,credit_note_number,credit_note_url',[id,status,details.number,details.url,clock()])).rows[0];
   await log(c,publication,'invoice_recorded',actor,{invoice_id:id,status,invoice_number:details.status==='issued'?details.number:null,credit_note_number:details.status==='credited'?details.number:null});return result;
  });return {ok:true,invoice};
 }
 async function deliverMail(){
  if(!mailer?.ready||!mailer?.send)return;let ready=false;try{ready=await mailer.ready();}catch{}if(!ready)return;
  const rows=(await pool.query("SELECT id FROM provider_publication_mail WHERE status IN ('queued','failed') AND next_attempt_at<=$1 ORDER BY created_at LIMIT 10",[clock()])).rows;
  for(const candidate of rows){
   const claim=await pool.query("UPDATE provider_publication_mail SET status='sending',attempts=attempts+1,claim_until=$2 WHERE id=$1 AND status IN ('queued','failed') AND attempts<5 RETURNING *",[candidate.id,new Date(clock().getTime()+120000)]);if(!claim.rowCount)continue;const item=claim.rows[0];
   try{await mailer.send({id:item.id,...unseal(item.payload_ciphertext),scope:'mental-provider-publication'});await pool.query("UPDATE provider_publication_mail SET status='sent',sent_at=$2,claim_until=NULL,error_code=NULL WHERE id=$1",[item.id,clock()]);}
   catch(error){await pool.query('UPDATE provider_publication_mail SET status=$2,error_code=$3,claim_until=NULL,next_attempt_at=$4 WHERE id=$1',[item.id,/UNCERTAIN/.test(error.code||'')||item.attempts>=5?'uncertain':'failed',safeCode(error.code),new Date(clock().getTime()+1800000)]);}
  }
  await pool.query("UPDATE provider_publication_mail SET status='uncertain',error_code='MAIL_RESULT_UNCERTAIN' WHERE status='sending' AND claim_until<$1",[clock()]);
 }
 async function runWorker(){
  if(busy||!dbState.ready)return;busy=true;
  try{
   if(config.ready||freeLaunchActive(clock())){
    const pending=(await pool.query("SELECT id,barion_payment_id FROM provider_publication_payments WHERE environment=$1 AND status IN ('created','starting','pending','uncertain') AND next_attempt_at<=$2 ORDER BY created_at LIMIT 30",[config.environment,clock()])).rows;
    for(const p of pending){try{if(p.barion_payment_id)await refreshPayment(p.id);else await startPayment(p.id);}catch(error){console.error('[provider-publications-worker]',safeCode(error.code));}}
    const refunds=(await pool.query("SELECT id FROM provider_publication_payments WHERE environment=$1 AND status='succeeded' AND (checked_at IS NULL OR checked_at<$2) ORDER BY checked_at NULLS FIRST LIMIT 10",[config.environment,new Date(clock().getTime()-6*3600000)])).rows;
    for(const p of refunds)await refreshPayment(p.id);
   }await deliverMail();
  }catch(error){console.error('[provider-publications-worker]',safeCode(error.code));}finally{busy=false;}
 }
 function respondError(res,error){
  const known=Number(error.httpStatus)>=400&&Number(error.httpStatus)<500,tooLarge=error.code==='LIMIT_FILE_SIZE';
  if(!known&&!tooLarge)console.error('[provider-publications]',safeCode(error.code));
  return res.status(tooLarge?400:known?error.httpStatus:503).json({ok:false,code:tooLarge?'IMAGE_TOO_LARGE':error.httpStatus?safeCode(error.code):'PUBLICATION_UNAVAILABLE',error:tooLarge?'Legfeljebb 5 MB-os képet tölts fel.':known?error.message:'A művelet most nem fejezhető be. A kéziratod és a fizetés állapota megmaradt; frissítsd az oldalt.',...(error.code==='FREE_LAUNCH_ACTIVE'?{offer:freeLaunchOffer(clock())}: {})});
 }
 function wrap(fn,{write=false}={}){return async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
  if(!dbState.ready)return res.status(503).json({code:'PUBLICATION_UNAVAILABLE',error:'A cikkbeküldés átmenetileg nem érhető el.'});
  try{if(write)accounts.protect(req);await fn(req,res);}catch(error){respondError(res,error);}
 };}
 function register(app){
  const paymentLimiter=rateLimit({windowMs:15*60000,limit:40,standardHeaders:true,legacyHeaders:false,handler:(_q,res)=>res.status(429).json({code:'RATE_LIMITED',error:'Túl sok fizetési kérés. Próbáld újra később.'})});
  const imageLimiter=rateLimit({windowMs:15*60000,limit:60,standardHeaders:true,legacyHeaders:false,handler:(_q,res)=>res.status(429).json({code:'RATE_LIMITED',error:'Túl sok képfeltöltés. Próbáld újra később.'})});
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:LIMITS.image_bytes,files:1,fields:8,fieldSize:10000}}).single('file');
  const base='/api/provider/publications',adminBase='/api/admin/provider-publications';
  const imageResponse=(req,res,row)=>res.set({'X-Content-Type-Options':'nosniff','Content-Disposition':'inline; filename="'+row.filename.replace(/[^A-Za-z0-9._-]/g,'_')+'"','Cross-Origin-Resource-Policy':'same-origin'}).type(row.mime_type).send(row.data);
  app.get(base,accounts.requireAccount,wrap(async(req,res)=>res.json(await listPublications(req.providerUser.id,req.query))));
  app.post(base,accounts.requireAccount,wrap(async(req,res)=>res.status(201).json(await createDraft(req.providerUser.id,req.body||{})),{write:true}));
  app.get(base+'/payments/:paymentId',accounts.requireAccount,wrap(async(req,res)=>{
   const payment=await refreshPayment(req.params.paymentId,req.providerUser.id);const row=(await pool.query('SELECT publication_id FROM provider_publication_payments WHERE id=$1',[payment.id])).rows[0];res.json({ok:true,...await paymentSummary(req.providerUser.id,row.publication_id),payment});
  }));
  app.get(base+'/:id/payment-summary',accounts.requireAccount,wrap(async(req,res)=>res.json(await paymentSummary(req.providerUser.id,req.params.id))));
  app.get(base+'/:id/preview',accounts.requireAccount,wrap(async(req,res)=>res.type('html').send(await preview(req.params.id,req.providerUser.id))));
  app.get(base+'/:id/images/:imageId',accounts.requireAccount,wrap(async(req,res)=>imageResponse(req,res,await privateImage(req.params.id,req.params.imageId,req.providerUser.id))));
  app.post(base+'/:id/images',imageLimiter,accounts.requireAccount,wrap(async(req,res)=>{await new Promise((resolve,reject)=>upload(req,res,error=>error?reject(error):resolve()));res.status(201).json(await uploadImage(req.providerUser.id,req.params.id,req.body,req.file));},{write:true}));
  app.patch(base+'/:id/images/:imageId',accounts.requireAccount,wrap(async(req,res)=>res.json(await updateImage(req.providerUser.id,req.params.id,req.params.imageId,req.body)),{write:true}));
  app.delete(base+'/:id/images/:imageId',accounts.requireAccount,wrap(async(req,res)=>res.json(await deleteImage(req.providerUser.id,req.params.id,req.params.imageId,req.body)),{write:true}));
  app.post(base+'/:id/submit',accounts.requireAccount,wrap(async(req,res)=>res.json(await submit(req.providerUser.id,req.params.id,req.body)),{write:true}));
  app.post(base+'/:id/withdraw',accounts.requireAccount,wrap(async(req,res)=>res.json(await withdraw(req.providerUser.id,req.params.id,req.body)),{write:true}));
  app.post(base+'/:id/checkout',paymentLimiter,accounts.requireAccount,wrap(async(req,res)=>res.json(await checkout(req.providerUser.id,req.params.id,req.body)),{write:true}));
  app.get(base+'/:id',accounts.requireAccount,wrap(async(req,res)=>res.json(await detailEnvelope(req.params.id,req.providerUser.id))));
  app.put(base+'/:id',accounts.requireAccount,wrap(async(req,res)=>res.json(await saveDraft(req.providerUser.id,req.params.id,req.body)),{write:true}));
  app.delete(base+'/:id',accounts.requireAccount,wrap(async(req,res)=>res.json(await deleteDraft(req.providerUser.id,req.params.id,req.body)),{write:true}));
  app.get(adminBase,auth,wrap(async(req,res)=>res.json(await adminOverview(req.query))));
  app.post(adminBase+'/invoices/:id',auth,wrap(async(req,res)=>res.json(await recordInvoice(req.params.id,req.body,req.user.email)),{write:true}));
  app.get(adminBase+'/:id/preview',auth,wrap(async(req,res)=>res.type('html').send(await preview(req.params.id,null,{admin:true}))));
  app.get(adminBase+'/:id/images/:imageId',auth,wrap(async(req,res)=>imageResponse(req,res,await privateImage(req.params.id,req.params.imageId,null,{admin:true}))));
  app.get(adminBase+'/:id',auth,wrap(async(req,res)=>res.json(await detailEnvelope(req.params.id,null,{admin:true}))));
  app.post(adminBase+'/:id/action',auth,wrap(async(req,res)=>{const result=await adminAction(req.params.id,req.body,req.user.email);audit('provider_publication_'+req.body.action,'provider_publication',req.params.id,req.user.email,{revision:req.body.expected_revision});res.json(result);},{write:true}));
  app.post('/api/barion/publications/callback',(req,res)=>{
   const id=typeof req.body?.PaymentId==='string'?req.body.PaymentId:typeof req.body?.paymentId==='string'?req.body.paymentId:typeof req.query.paymentId==='string'?req.query.paymentId:typeof req.query.PaymentId==='string'?req.query.PaymentId:'';
   res.status(200).type('text').send('OK');if(dbState.ready&&BARION_ID.test(id))setImmediate(()=>{void refreshPayment(id).catch(()=>{});});
  });
 }
 return {register,getOverview,getPublication,paymentSummary,listPublications,adminOverview,createDraft,saveDraft,submit,withdraw,deleteDraft,uploadImage,updateImage,deleteImage,privateImage,preview,checkout,refreshPayment,adminAction,adminArticleAction,recordInvoice,runWorker,invoiceBilling,
  start(){if(timer)return;timer=setInterval(()=>{void runWorker();},60000);timer.unref?.();setImmediate(()=>{void runWorker();});},stop(){if(timer)clearInterval(timer);timer=null;},
  _test:{applyState,startPayment,paymentRequest,seal,unseal,config,snapshotHash,quota,deliverMail}};
}
module.exports={createProviderPublicationService,PLAN,LIMITS,TERMS_VERSION,STATUSES,characterCount,cleanText,imageMetadata,validateBilling,monthKey,validatePaymentState,publicPayment,snapshotHash};
