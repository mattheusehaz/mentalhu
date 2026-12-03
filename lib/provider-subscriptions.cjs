'use strict';

const operator = require('./operator.cjs');

const crypto=require('node:crypto');
const sanitizeHtml=require('sanitize-html');
const rateLimit=require('express-rate-limit');
const {createBarionClient,barionConfig,gatewayUrl,normalizeId,UUID,BARION_ID}=require('./barion.cjs');
const {FREE_LAUNCH_UNTIL,FREE_LAUNCH_LABEL,freeLaunchActive,freeLaunchOffer}=require('./provider-promotions.cjs');
const PLAN=Object.freeze({net:5000,vat:1350,vat_rate:27,gross:6350,currency:'HUF',interval:'month'});
const CONSENT_VERSION='provider-subscription-20261203-technokrats-launch-2027q1-v3';
const FREE_UNTIL='2028-12-31T23:00:00.000Z';
const OPEN=['created','starting','pending','uncertain','manual_review'];
const TERMINAL=['Failed','Canceled','Cancelled','Expired'];
const fail=(code,message,status=400)=>Object.assign(new Error(message||code),{code,httpStatus:status});
const safeCode=value=>/^[A-Z0-9_]{2,100}$/.test(String(value||''))?String(value):'PAYMENT_ERROR';
const formatDate=value=>new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',dateStyle:'long'}).format(new Date(value));
function localParts(value){return Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Budapest',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(value)).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));}
function nextBillingDate(value,anchorDay){
 const d=new Date(value),p=localParts(d),targetMonth=p.month===12?1:p.month+1,targetYear=p.month===12?p.year+1:p.year;
 const day=Math.min(anchorDay||p.day,new Date(Date.UTC(targetYear,targetMonth,0)).getUTCDate());
 const nominal=Date.UTC(targetYear,targetMonth-1,day,p.hour,p.minute,p.second,d.getUTCMilliseconds());
 let result=nominal;
 for(let i=0;i<3;i++){const q=localParts(result),offset=Date.UTC(q.year,q.month-1,q.day,q.hour,q.minute,q.second)-Math.floor(result/1000)*1000;result=nominal-offset;}
 return new Date(Math.max(result,d.getTime()+28*24*3600000));
}
function mandateExpiry(value){const d=new Date(value);d.setUTCFullYear(d.getUTCFullYear()+5);return d;}
function validateBilling(body){
 if(!body||typeof body!=='object'||Array.isArray(body))throw fail('INVALID_CHECKOUT','Ellenőrizd a fizetési adatokat.');
 for(const field of ['terms_accepted','privacy_accepted','recurring_accepted','service_start_accepted'])if(body[field]!==true)throw fail('CONSENT_REQUIRED','A fizetéshez fogadd el az előfizetés feltételeit és az ismétlődő fizetést.');
 const limits={billing_name:200,billing_tax_number:13,billing_postal_code:4,billing_city:120,billing_address:250};
 const result={billing_country:'HU'};
 for(const [field,max] of Object.entries(limits)){
  const value=typeof body[field]==='string'?body[field].trim():'';
  if(!value||value.length>max||/[\x00-\x1f<>]/.test(value))throw fail('BILLING_REQUIRED','Töltsd ki a számlázási adatokat.');
  result[field]=value;
 }
 if(body.billing_country!=='HU'||!/^\d{4}$/.test(result.billing_postal_code)||!/^\d{8}-[1-5]-\d{2}$/.test(result.billing_tax_number)||result.billing_name.length<2||result.billing_city.length<2||result.billing_address.length<4)throw fail('INVALID_BILLING','Magyarországi vállalkozás nevét, adószámát és teljes számlázási címét add meg.');
 return result;
}
function publicPayment(row){return row?{id:row.id,invoice_id:row.invoice_id||null,payment_id:row.barion_payment_id,status:row.status,barion_status:row.barion_status,kind:row.kind,environment:row.environment,gross:row.gross,currency:row.currency,period_start:row.period_start,period_end:row.period_end,created_at:row.created_at,completed_at:row.completed_at,gateway_url:['pending','starting','created'].includes(row.status)?row.gateway_url:null,error_code:row.error_code,refund_amount:Number(row.refund_amount||0),invoice_status:row.invoice_status||null,invoice_number:row.invoice_number||null,invoice_url:['issued','credit_required','credited'].includes(row.invoice_status)?row.invoice_url||null:null,credit_note_number:row.credit_note_number||null,credit_note_url:row.invoice_status==='credited'?row.credit_note_url||null:null}:null;}
function validateSucceeded(state,payment,request){
 const transaction=Array.isArray(state.Transactions)?state.Transactions.find(t=>t.POSTransactionId===request.Transactions[0].POSTransactionId):null;
 const expected=request.Transactions[0];
 const valid=normalizeId(state.PaymentId)===normalizeId(payment.barion_payment_id)&&state.PaymentRequestId===payment.payment_request_id&&state.Currency===PLAN.currency&&Number(state.Total)===PLAN.gross&&state.PaymentType==='Immediate'&&transaction&&Number(transaction.Total)===PLAN.gross&&transaction.Currency===PLAN.currency&&transaction.Status==='Succeeded'&&['CardPayment','Shop'].includes(transaction.TransactionType)&&String(transaction.Payee?.Email||'').toLowerCase()===expected.Payee.toLowerCase();
 return {valid,transaction};
}
function createProviderSubscriptionService({pool,dbState,accounts,auth,mailer,secret,baseUrl='https://mental.hu',env=process.env,audit=()=>{},gateway=null,now=()=>new Date(),invoicing=null}){
 if(typeof secret!=='string'||secret.length<16)throw new Error('BILLING_SECRET_REQUIRED');
 const base=new URL(baseUrl);if(base.username||base.password||base.search||base.hash||!['','/'].includes(base.pathname)||(base.protocol!=='https:'&&!(base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname))))throw new Error('BILLING_BASE_URL_INVALID');
 const origin=base.origin;
 const client=gateway||createBarionClient({env});
 const config={...barionConfig(env),...(client.config||{})};
 if(env.NODE_ENV==='production'&&!env.CMS_JWT_SECRET)config.ready=false;
 const merchantFingerprint=crypto.createHash('sha256').update(config.environment+'\0'+config.posKey+'\0'+config.payee).digest('hex');
 const key=crypto.createHash('sha256').update('mental-provider-billing-v1\0'+secret).digest();
 const seal=value=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv),bytes=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64');};
 const unseal=value=>{try{const bytes=Buffer.from(value,'base64'),dec=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));dec.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]).toString('utf8'));}catch{throw fail('PAYMENT_DATA_UNAVAILABLE','A fizetési adatok most nem érhetők el.',503);}};
 let timer=null,busy=false;
 async function tx(fn){const c=await pool.connect();try{await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value;}catch(error){await c.query('ROLLBACK').catch(()=>{});throw error;}finally{c.release();}}
 async function subscriptionLock(c,id){
  // Match checkout/cancel and the profile/admin paths: account before subscription.
  // NO KEY UPDATE also permits the account FK KEY SHARE locks used by events.
  const seed=(await c.query('SELECT account_id FROM provider_subscriptions WHERE id=$1',[id])).rows[0];
  if(seed?.account_id)await c.query('SELECT id FROM provider_accounts WHERE id=$1 FOR NO KEY UPDATE',[seed.account_id]);
  return (await c.query('SELECT * FROM provider_subscriptions WHERE id=$1 FOR UPDATE',[id])).rows[0];
 }
 async function owned(c,accountId,{lockAccount=false}={}){
  const a=(await c.query('SELECT * FROM provider_accounts WHERE id=$1'+(lockAccount?' FOR UPDATE':''),[accountId])).rows[0];
  if(!a||a.disabled_at||!a.email_verified_at)throw fail('LOGIN_REQUIRED','Jelentkezz be újra a fiókodba.',401);
  const l=(await c.query(`SELECT l.*,e.free_until FROM provider_listing_owners o JOIN directory_listings l ON l.id=o.listing_id LEFT JOIN provider_listing_entitlements e ON e.listing_id=l.id WHERE o.account_id=$1`,[accountId])).rows[0];
  return {a,l};
 }
 async function complete(c,l){
  if(!l||l.status==='rejected'||!['provider','organization'].includes(l.kind)||l.name.length<2||l.short_description.length<20||l.description.length<50||(!l.city&&!l.online_available))return false;
  return !!(await c.query('SELECT 1 FROM directory_listing_categories lc JOIN directory_categories c ON c.id=lc.category_id WHERE lc.listing_id=$1 AND c.active=true LIMIT 1',[l.id])).rowCount;
 }
 function preview(){const start=now(),end=nextBillingDate(start);return {period_start:start,period_end:end,next_payment_at:end,recurring_expiry:mandateExpiry(start)};}
 async function getStatus(accountId){
  const {a,l}=await owned(pool,accountId);
  const s=l?(await pool.query('SELECT * FROM provider_subscriptions WHERE listing_id=$1 AND environment=$2',[l.id,config.environment])).rows[0]:null;
  const payments=s?(await pool.query('SELECT p.*,i.id AS invoice_id,i.status AS invoice_status,i.invoice_number,i.invoice_url,i.credit_note_number,i.credit_note_url FROM provider_subscription_payments p LEFT JOIN provider_subscription_invoices i ON i.payment_id=p.id WHERE p.subscription_id=$1 ORDER BY p.created_at DESC LIMIT 30',[s.id])).rows:[];
  const stamp=now(),offer=freeLaunchOffer(stamp),legacyFreeUntil=l?.free_until||null;
  const activeLegacy=!!legacyFreeUntil&&new Date(legacyFreeUntil)>stamp;
  const launchListing=!!l&&['provider','organization'].includes(l.kind),activeLaunch=launchListing&&offer.active;
  const activeFree=activeLegacy||activeLaunch;
  const freeUntil=launchListing&&(!legacyFreeUntil||new Date(legacyFreeUntil)<new Date(offer.free_until))?offer.free_until:legacyFreeUntil;
  const activePaid=!!s?.paid_until&&new Date(s.paid_until)>stamp&&s.environment==='production';
  const activeOther=!!l&&!['provider','organization'].includes(l.kind);
  const awaiting=payments.some(p=>OPEN.includes(p.status));
  const readyProfile=!!a.approved_at&&await complete(pool,l);
  const canCheckout=config.ready&&readyProfile&&!activeFree&&!activeOther&&!awaiting&&!(s?.paid_until&&new Date(s.paid_until)>now());
  const renewalPaused=!!s&&launchMandate(s,stamp);
  const reason=activeLegacy?'legacy_free':activeLaunch?'launch_free':activePaid?'paid':activeOther?'not_required':!l?'no_listing':!a.approved_at?'approval_required':!readyProfile?'incomplete_profile':awaiting?'payment_pending':'payment_required';
  const messages={legacy_free:'Ez a már korábban nyilvános adatlap 2028. december 31-ig díjmentes. Kártyaadat nem szükséges.',launch_free:'A szolgáltatói megjelenés '+FREE_LAUNCH_LABEL+' napjáig díjmentes. Kártyaadat nem szükséges, és az ingyenes időszak után csak külön megrendeléssel indulhat fizetős előfizetés.',paid:s?.auto_renew&&!renewalPaused?'Az előfizetés aktív. A következő hónap díját automatikusan terheljük.':'A kifizetett időszak aktív. További automatikus terhelés nincs beállítva.',not_required:'Ehhez az adatlaptípushoz nem szükséges szolgáltatói előfizetés.',no_listing:'Előbb mentsd el a szolgáltatói adatlapodat.',approval_required:'Az előfizetés a szolgáltatói jelentkezés elfogadása után indítható.',incomplete_profile:'Előbb töltsd ki a szolgáltatói adatlap kötelező mezőit.',payment_pending:'A fizetés ellenőrzése folyamatban van. Ne indíts újabb fizetést.',payment_required:config.ready?'A nyilvános megjelenéshez havi előfizetés szükséges.':'Az online fizetés előkészítés alatt áll. Az adatlapodat addig is elmentheted és beküldheted.'};
  let billing=null;try{if(s?.billing_ciphertext)billing=unseal(s.billing_ciphertext);}catch{}
  return {plan:PLAN,offer,ready:config.ready,environment:config.environment,can_checkout:canCheckout,checkout_preview:preview(),billing,
   entitlement:{active:activeFree||activePaid||activeOther,reason,free_until:freeUntil,legacy_free_until:legacyFreeUntil,paid_until:activePaid?s.paid_until:null},
   listing:l?{id:l.id,name:l.name,status:l.status,url:'/szolgaltato/'+encodeURIComponent(l.slug)}:null,
   subscription:s?{id:s.id,status:s.status,auto_renew:s.auto_renew&&!renewalPaused,period_start:s.period_start,period_end:s.period_end,paid_until:s.paid_until,next_payment_at:renewalPaused?null:s.next_payment_at,cancelled_at:s.cancelled_at,recurring_expiry:s.mandate_expires_at,renewal_paused_for_offer:renewalPaused}:null,
   payments:invoicing?await invoicing.decorateInvoices('subscription',payments.map(publicPayment)):payments.map(publicPayment),message:messages[reason]};
 }
 async function assertCanPublish(c,listingId,accountId){
  const result=await c.query(`SELECT mental_listing_entitled($1::bigint) AS allowed,EXISTS(SELECT 1 FROM provider_listing_owners WHERE listing_id=$1 AND account_id=$2) AS owned`,[listingId,accountId]);
  if(!result.rows[0]?.owned)throw fail('LISTING_NOT_OWNED','Ez az adatlap nem a fiókodhoz tartozik.',403);
  if(!result.rows[0]?.allowed)throw fail('SUBSCRIPTION_REQUIRED','A közzétételhez aktív szolgáltatói előfizetés szükséges. Az Előfizetés menüpontban indíthatod el.',402);
 }
 async function event(c,s,type,details={}){await c.query('INSERT INTO provider_account_events(account_id,event_type,actor,details) VALUES($1,$2,$3,$4)',[s.account_id,type,'billing',{subscription_id:s.id,...details}]);}
 // A pre-offer mandate must not resume after the free period, even if a worker
 // was offline throughout it. A new paid order records a new consent timestamp.
 function launchMandate(s,stamp=now()){return freeLaunchActive(stamp)||!!s?.consent_at&&new Date(s.consent_at)<new Date(FREE_LAUNCH_UNTIL);}
 async function pauseLaunchRenewal(c,s){
  if(!s||!s.auto_renew&&!s.next_payment_at)return;
  await c.query("UPDATE provider_subscriptions SET auto_renew=false,next_payment_at=NULL,status=CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' ELSE 'requires_action' END,last_error_code='LAUNCH_FREE_RENEWAL_PAUSED',updated_at=now() WHERE id=$1",[s.id]);
  await event(c,s,'subscription_renewal_paused_for_launch',{free_until:FREE_LAUNCH_UNTIL});
  s.auto_renew=false;s.next_payment_at=null;s.status=s.cancelled_at?'cancelled':'requires_action';s.last_error_code='LAUNCH_FREE_RENEWAL_PAUSED';
 }
 async function queueMail(c,s,dedupeKey,subject,text,paymentId=null){
  const account=(await c.query('SELECT email FROM provider_accounts WHERE id=$1',[s.account_id])).rows[0];if(!account)return;
  await c.query('INSERT INTO provider_subscription_mail(id,dedupe_key,payment_id,subscription_id,payload_ciphertext) VALUES($1,$2,$3,$4,$5) ON CONFLICT(dedupe_key) DO NOTHING',[crypto.randomUUID(),dedupeKey,paymentId,s.id,seal({to:account.email,subject,text:text+'\n\nMENTÁL.hu\n'+origin+'/fiokom/elofizetes\nÜgyfélszolgálat: '+operator.supportEmail+''})]);
 }
 function paymentRequest({id,a,l,recurrenceId,traceId,initial,expiry}){
  return {PaymentType:'Immediate',PaymentWindow:'00:30:00',GuestCheckOut:true,FundingSources:['BankCard'],PaymentRequestId:id,Locale:'hu-HU',Currency:'HUF',PayerHint:a.email,
   RedirectUrl:origin+'/fiokom/elofizetes',CallbackUrl:origin+'/api/barion/callback',OrderNumber:id,
   InitiateRecurrence:initial,RecurrenceType:'RecurringPayment',RecurrenceId:recurrenceId,
   ...(initial?{PurchaseInformation:{RecurringExpiry:new Date(expiry).toISOString(),RecurringFrequency:28}}:traceId?{TraceId:traceId}:{}),
   Transactions:[{POSTransactionId:id,Payee:config.payee,Total:PLAN.gross,Comment:'MENTÁL.hu szolgáltatói megjelenés – havi előfizetés',Items:[{Name:'MENTÁL.hu szolgáltatói megjelenés',Description:'Egy szolgáltatói adatlap egyhavi megjelenése. Nettó 5000 Ft + 27% áfa.',Quantity:1,Unit:'hó',UnitPrice:PLAN.gross,ItemTotal:PLAN.gross,SKU:'MENTAL_PROVIDER_MONTH'}]}]};
 }
 async function createPayment(c,s,{a,l,initial,start=null,end=null}){
  if(freeLaunchActive(now())||!initial&&launchMandate(s))throw fail('LAUNCH_FREE','A megjelenés '+FREE_LAUNCH_LABEL+' napjáig díjmentes. Fizetős előfizetést csak ezután, külön megrendeléssel indíthatsz.',409);
  const id=crypto.randomUUID(),recurrenceId=unseal(s.recurrence_ciphertext),traceId=s.trace_ciphertext?unseal(s.trace_ciphertext):null;
  const request=paymentRequest({id,a,l,recurrenceId,traceId,initial,expiry:s.mandate_expires_at});
  return (await c.query(`INSERT INTO provider_subscription_payments(id,subscription_id,account_id,listing_id,environment,kind,payment_request_id,idempotency_key,request_ciphertext,period_start,period_end,consent_version,consent_at,merchant_fingerprint,terms_snapshot)
   VALUES($1,$2,$3,$4,$5,$6,$1,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,[id,s.id,a.id,l.id,config.environment,initial?'initial':'renewal',crypto.randomUUID(),seal(request),start,end,s.consent_version,s.consent_at,merchantFingerprint,s.terms_snapshot||''])).rows[0];
 }
 async function checkout(accountId,body){
  if(freeLaunchActive(now()))throw fail('LAUNCH_FREE','A megjelenés '+FREE_LAUNCH_LABEL+' napjáig díjmentes. Kártyaadat és fizetési megrendelés nem szükséges.',409);
  const billing=validateBilling(body);
  if(!config.ready)throw fail('PAYMENTS_NOT_CONFIGURED','Az online fizetés még nincs bekapcsolva.',503);
  const payment=await tx(async c=>{
   const {a,l}=await owned(c,accountId,{lockAccount:true});
   billing.billing_email=a.email;
   if(!a.approved_at)throw fail('APPROVAL_REQUIRED','Előbb el kell fogadnunk a szolgáltatói jelentkezésedet.',403);
   if(!await complete(c,l))throw fail('INCOMPLETE_PROFILE','Előbb töltsd ki és mentsd el a szolgáltatói adatlapot.');
   if(l.free_until&&new Date(l.free_until)>now())throw fail('FREE_LISTING','Ez az adatlap 2028. december 31-ig díjmentes.',409);
   await c.query(`INSERT INTO provider_subscriptions(id,account_id,listing_id,environment) VALUES($1,$2,$3,$4) ON CONFLICT(listing_id,environment) DO NOTHING`,[crypto.randomUUID(),a.id,l.id,config.environment]);
   const s=(await c.query('SELECT * FROM provider_subscriptions WHERE listing_id=$1 AND environment=$2 FOR UPDATE',[l.id,config.environment])).rows[0];
   if(String(s.account_id)!==String(a.id))throw fail('SUBSCRIPTION_OWNERSHIP_CHANGED','Az adatlap előfizetését az ügyfélszolgálat tudja egyeztetni.',409);
   const pending=(await c.query('SELECT * FROM provider_subscription_payments WHERE subscription_id=$1 AND status=ANY($2::text[]) ORDER BY created_at DESC LIMIT 1',[s.id,OPEN])).rows[0];
   if(pending)return pending;
   if(s.paid_until&&new Date(s.paid_until)>now())throw fail('ALREADY_PAID','Az aktuális időszak már ki van fizetve. Új előfizetést annak lejárta után indíthatsz.',409);
   const stamp=now(),expiry=mandateExpiry(stamp);
   const termsHtml=require('./subscription-views.cjs').renderSubscriptionTerms();
   const termsArticle=termsHtml.match(/<article class="subscription-legal">([\s\S]*?)<\/article>/)?.[1]||termsHtml;
   const termsSnapshot=sanitizeHtml(termsArticle.replace(/<\/(?:p|h[1-6]|section)>/g,'\n\n'),{allowedTags:[],allowedAttributes:{}}).replace(/\n{3,}/g,'\n\n').trim();
   Object.assign(s,{auto_renew:true,cancelled_at:null,status:'pending',consent_version:CONSENT_VERSION,consent_at:stamp,terms_snapshot:termsSnapshot,recurrence_ciphertext:seal(crypto.randomUUID()),trace_ciphertext:null,funding_source:null,billing_ciphertext:seal(billing),mandate_expires_at:expiry});
   await c.query(`UPDATE provider_subscriptions SET status='pending',auto_renew=true,cancelled_at=NULL,consent_version=$2,consent_at=$3,recurrence_ciphertext=$4,trace_ciphertext=NULL,funding_source=NULL,billing_ciphertext=$5,mandate_expires_at=$6,next_payment_at=NULL,last_error_code=NULL,terms_snapshot=$7,updated_at=now() WHERE id=$1`,[s.id,s.consent_version,s.consent_at,s.recurrence_ciphertext,s.billing_ciphertext,expiry,termsSnapshot]);
   const p=await createPayment(c,s,{a,l,initial:true});
   await event(c,s,'subscription_ordered',{payment_id:p.id,consent_version:CONSENT_VERSION,gross:PLAN.gross,currency:'HUF',recurring_expiry:expiry.toISOString()});
   await queueMail(c,s,'order:'+p.id,'Előfizetési megrendelésed – MENTÁL.hu','Rögzítettük a szolgáltatói megjelenésre vonatkozó megrendelésedet.\n\nMegrendelés azonosítója: '+p.id+'\nDíj: havonta 5000 Ft + 1350 Ft áfa, összesen 6350 Ft.\nA szolgáltatás sikeres fizetéskor indul. Ezt követően a díjat havonta, automatikusan terheljük a lemondásig, legfeljebb '+formatDate(expiry)+' napjáig. A megújulást a fiókodban bármikor lemondhatod.\n\nElfogadott feltételek: '+CONSENT_VERSION+'\n'+origin+'/aszf\n'+origin+'/fizetesi-adatkezeles\n\nAz elfogadott ÁSZF teljes szövege:\n\n'+termsSnapshot,p.id);
   return p;
  });
  await startPayment(payment.id);
  const current=(await pool.query('SELECT * FROM provider_subscription_payments WHERE id=$1',[payment.id])).rows[0];
  return {ok:true,...await getStatus(accountId),payment:publicPayment(current),gateway_url:publicPayment(current)?.gateway_url};
 }
 async function startPayment(paymentId){
  if(!config.ready)return;
  const claim=await tx(async c=>{
   const seed=(await c.query('SELECT subscription_id FROM provider_subscription_payments WHERE id=$1',[paymentId])).rows[0];if(!seed)return null;
   const s=await subscriptionLock(c,seed.subscription_id);
   const p=(await c.query('SELECT * FROM provider_subscription_payments WHERE id=$1 FOR UPDATE',[paymentId])).rows[0];
   if(p.environment!==config.environment)return null;
   if(launchMandate(p)){
    await pauseLaunchRenewal(c,s);
    if(!p.barion_payment_id&&['created','starting','uncertain'].includes(p.status)&&!(p.start_claim_until&&new Date(p.start_claim_until)>now()))await c.query('UPDATE provider_subscription_payments SET status=$2,error_code=$3,start_claim_until=NULL,updated_at=now() WHERE id=$1',[p.id,p.start_attempts>0?'manual_review':'cancelled',p.start_attempts>0?'LAUNCH_FREE_PAYMENT_UNCERTAIN':'LAUNCH_FREE']);
    return null;
   }
   if(p.barion_payment_id||!['created','starting','uncertain'].includes(p.status)||(p.start_claim_until&&new Date(p.start_claim_until)>now()))return null;
   if(p.merchant_fingerprint!==merchantFingerprint){await c.query("UPDATE provider_subscription_payments SET status='manual_review',error_code='MERCHANT_CONFIGURATION_CHANGED',updated_at=now() WHERE id=$1",[p.id]);return null;}
   if(s.cancelled_at||(p.kind==='renewal'&&(!s.auto_renew||!s.listing_id||!s.account_id||new Date(s.mandate_expires_at)<=now()))){
    // A lost response may already have charged. Cancellation stops new sends;
    // an attempted payment remains unresolved until an operator reconciles it.
    await c.query('UPDATE provider_subscription_payments SET status=$2,error_code=$3,updated_at=now() WHERE id=$1',[p.id,p.start_attempts>0?'manual_review':'cancelled',p.start_attempts>0?'CANCELLED_PAYMENT_UNCERTAIN':'RENEWAL_CANCELLED']);return null;
   }
   if(p.start_attempts>0&&now()-new Date(p.created_at)>15*60000){await c.query("UPDATE provider_subscription_payments SET status='manual_review',error_code='START_RECONCILIATION_REQUIRED',updated_at=now() WHERE id=$1",[p.id]);return null;}
   const context=await owned(c,s.account_id).catch(()=>null);
   if(!context||String(context.l?.id)!==String(s.listing_id)||!context.a.approved_at||!await complete(c,context.l)){
    await c.query('UPDATE provider_subscription_payments SET status=$2,error_code=$3,updated_at=now() WHERE id=$1',[p.id,p.start_attempts>0?'manual_review':'cancelled',p.start_attempts>0?'INELIGIBLE_PAYMENT_UNCERTAIN':'PROFILE_NOT_ELIGIBLE']);
    await c.query("UPDATE provider_subscriptions SET auto_renew=false,status='requires_action',next_payment_at=NULL,last_error_code='PROFILE_NOT_ELIGIBLE',updated_at=now() WHERE id=$1",[s.id]);return null;
   }
   if(p.start_attempts>=3){await c.query("UPDATE provider_subscription_payments SET status='manual_review',error_code='START_UNCERTAIN',updated_at=now() WHERE id=$1",[p.id]);await c.query("UPDATE provider_subscriptions SET status='requires_action',last_error_code='START_UNCERTAIN',updated_at=now() WHERE id=$1",[s.id]);return null;}
   await c.query("UPDATE provider_subscription_payments SET status='starting',start_attempts=start_attempts+1,start_claim_until=now()+interval '30 seconds',updated_at=now() WHERE id=$1",[p.id]);
   return {p,s,request:unseal(p.request_ciphertext)};
  });
  if(!claim)return;
  let response,startError;
  try{response=await client.start(claim.request,claim.p.idempotency_key);}catch(error){startError=error;}
  await tx(async c=>{
   const s=await subscriptionLock(c,claim.s.id);
   const p=(await c.query('SELECT * FROM provider_subscription_payments WHERE id=$1 FOR UPDATE',[claim.p.id])).rows[0];
   if(p.barion_payment_id||['succeeded','refunded'].includes(p.status))return;
   if(startError){
    const uncertain=startError.uncertain===true,code=uncertain?'BARION_RESULT_UNCERTAIN':'BARION_REJECTED';
    await c.query('UPDATE provider_subscription_payments SET status=$2,error_code=$3,start_claim_until=NULL,next_attempt_at=now()+interval \'1 minute\',updated_at=now() WHERE id=$1',[p.id,uncertain?'uncertain':'failed',code]);
    if(!uncertain){await c.query("UPDATE provider_subscriptions SET status=CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' ELSE 'requires_action' END,auto_renew=false,next_payment_at=NULL,last_error_code=$2,updated_at=now() WHERE id=$1",[s.id,code]);await queueMail(c,s,'payment-failed:'+p.id,'Az előfizetés fizetése nem sikerült – MENTÁL.hu','A '+p.id+' azonosítójú fizetést a fizetési szolgáltató nem fogadta el. Új fizetést a fiókodból indíthatsz. A korábban már kifizetett időszakod változatlan.',p.id);}
    return;
   }
   const id=response?.PaymentId;
   if(!BARION_ID.test(id||'')){
    await c.query("UPDATE provider_subscription_payments SET status='uncertain',error_code='BARION_RESULT_UNCERTAIN',start_claim_until=NULL,next_attempt_at=now()+interval '1 minute',updated_at=now() WHERE id=$1",[p.id]);return;
   }
   const url=gatewayUrl(response.GatewayUrl,config,id);
   await c.query("UPDATE provider_subscription_payments SET status='pending',barion_payment_id=$2,barion_status=$3,gateway_url=$4,start_claim_until=NULL,error_code=NULL,next_attempt_at=now()+interval '1 minute',updated_at=now() WHERE id=$1",[p.id,normalizeId(id),String(response.Status||'Prepared').slice(0,80),url]);
   if(p.kind==='initial'&&!url&&response.Status!=='Succeeded')await c.query("UPDATE provider_subscription_payments SET error_code='GATEWAY_URL_UNAVAILABLE' WHERE id=$1",[p.id]);
  });
  if(response?.PaymentId)await refreshPayment(claim.p.id);
 }
 async function refreshPayment(identifier,accountId=null){
  if(!UUID.test(identifier||'')&&!BARION_ID.test(identifier||''))throw fail('PAYMENT_NOT_FOUND','A fizetés nem található.',404);
  const seed=(await pool.query('SELECT * FROM provider_subscription_payments WHERE id::text=$1 OR barion_payment_id=$2 LIMIT 1',[identifier,normalizeId(identifier)])).rows[0];
  if(!seed||(accountId!==null&&String(seed.account_id)!==String(accountId)))throw fail('PAYMENT_NOT_FOUND','A fizetés nem található.',404);
  if(seed.environment!==config.environment||!config.ready||!seed.barion_payment_id||seed.status==='refunded')return publicPayment(seed);
  if(seed.merchant_fingerprint!==merchantFingerprint){if(OPEN.includes(seed.status))await pool.query("UPDATE provider_subscription_payments SET status='manual_review',error_code='MERCHANT_CONFIGURATION_CHANGED' WHERE id=$1",[seed.id]);return publicPayment(seed);}
  const claim=await pool.query(`UPDATE provider_subscription_payments SET check_claim_until=now()+interval '20 seconds',checked_at=now()
   WHERE id=$1 AND (checked_at IS NULL OR checked_at<now()-interval '5 seconds') AND (check_claim_until IS NULL OR check_claim_until<now()) RETURNING *`,[seed.id]);
  if(!claim.rowCount)return publicPayment(seed);
  let state;
  try{state=await client.state(seed.barion_payment_id);}catch(error){await pool.query("UPDATE provider_subscription_payments SET check_claim_until=NULL,error_code=$2,next_attempt_at=now()+interval '1 minute' WHERE id=$1",[seed.id,safeCode(error.code)]);return publicPayment((await pool.query('SELECT * FROM provider_subscription_payments WHERE id=$1',[seed.id])).rows[0]);}
  await applyState(seed.id,state);
  return publicPayment((await pool.query('SELECT * FROM provider_subscription_payments WHERE id=$1',[seed.id])).rows[0]);
 }
 async function applyState(paymentId,state){
  return tx(async c=>{
   const seed=(await c.query('SELECT subscription_id FROM provider_subscription_payments WHERE id=$1',[paymentId])).rows[0];if(!seed)return;
   const s=await subscriptionLock(c,seed.subscription_id);
   const p=(await c.query('SELECT * FROM provider_subscription_payments WHERE id=$1 FOR UPDATE',[paymentId])).rows[0];
   await c.query("UPDATE provider_subscription_payments SET check_claim_until=NULL,barion_status=$2,next_attempt_at=now()+interval '1 minute',updated_at=now() WHERE id=$1",[p.id,String(state.Status||'Unknown').slice(0,80)]);
   const request=unseal(p.request_ciphertext);
   const sameMandate=!!s.recurrence_ciphertext&&request.RecurrenceId===unseal(s.recurrence_ciphertext);
   if(normalizeId(state.PaymentId)!==normalizeId(p.barion_payment_id)||state.PaymentRequestId!==p.payment_request_id||state.Currency!=='HUF'){
    if(!p.applied_at)await c.query("UPDATE provider_subscription_payments SET status='manual_review',error_code='PAYMENT_IDENTITY_MISMATCH' WHERE id=$1",[p.id]);return;
   }
   if(launchMandate(s))await pauseLaunchRenewal(c,s);
   if(p.status==='refunded')return;
   if(p.applied_at){
    const refundTransactions=Array.isArray(state.Transactions)?state.Transactions.filter(t=>['Refund','RefundToBankCard','RefundToBankAccount'].includes(t.TransactionType)&&t.Status==='Succeeded'&&Number(t.Total)>0):[];
    const transactionRefund=refundTransactions.reduce((sum,t)=>sum+Number(t.Total),0);
    const total=Number(state.Total),totalRefund=Number.isFinite(total)&&total>=0&&total<PLAN.gross?PLAN.gross-total:0;
    const refund=state.Status==='Succeeded'?Math.min(PLAN.gross,Math.max(totalRefund,transactionRefund)):0;
    if(refund>Number(p.refund_amount||0)){
     const full=refund>=PLAN.gross;
     await c.query('UPDATE provider_subscription_payments SET status=$2,refunded_at=now(),refund_amount=$3,error_code=$4 WHERE id=$1',[p.id,full?'refunded':'succeeded',refund,full?'REFUND_DETECTED':'PARTIAL_REFUND_REVIEW']);
     if(full)await c.query(`UPDATE provider_subscriptions SET auto_renew=CASE WHEN $3 THEN false ELSE auto_renew END,cancelled_at=CASE WHEN $3 THEN COALESCE(cancelled_at,now()) ELSE cancelled_at END,
      status=CASE WHEN $3 THEN 'cancelled' ELSE status END,next_payment_at=CASE WHEN $3 THEN NULL ELSE next_payment_at END,
      paid_until=(SELECT max(period_end) FROM provider_subscription_payments WHERE subscription_id=$1 AND status='succeeded' AND id<>$2),updated_at=now() WHERE id=$1`,[s.id,p.id,sameMandate]);
     await c.query("UPDATE provider_subscription_invoices SET status='credit_required' WHERE payment_id=$1",[p.id]);
     await event(c,s,full?'subscription_refund_detected':'subscription_partial_refund_review',{payment_id:p.id,refund_amount:refund});
    }
    return;
   }
   if(state.Status==='Succeeded'){
    if(!sameMandate){await c.query("UPDATE provider_subscription_payments SET status='manual_review',error_code='HISTORICAL_PAYMENT_REVIEW' WHERE id=$1",[p.id]);return;}
    const checked=validateSucceeded(state,p,request);
    if(!checked.valid){await c.query("UPDATE provider_subscription_payments SET status='manual_review',error_code='PAYMENT_VERIFICATION_FAILED' WHERE id=$1",[p.id]);await c.query("UPDATE provider_subscriptions SET status='requires_action',last_error_code='PAYMENT_VERIFICATION_FAILED',updated_at=now() WHERE id=$1",[s.id]);return;}
    let completed=state.CompletedAt?new Date(state.CompletedAt):now();if(!Number.isFinite(completed.getTime())||completed>new Date(now().getTime()+5*60000)||completed<new Date(p.created_at.getTime()-5*60000))completed=now();
    const start=p.period_start?new Date(p.period_start):completed,anchor=p.kind==='initial'?localParts(start).day:s.billing_anchor_day||localParts(start).day;
    const calendarEnd=p.period_end?new Date(p.period_end):nextBillingDate(start,anchor),end=new Date(Math.max(calendarEnd.getTime(),completed.getTime()+28*24*3600000));
    const trace=state.TraceId,hasTrace=typeof trace==='string'&&trace.length>0&&trace.length<=100;
    const source=state.FundingSource;
    const mandateReady=p.kind==='initial'?(source==='Balance'||(source==='BankCard'&&hasTrace)):(s.funding_source==='Balance'||!!s.trace_ciphertext);
    const activationContext=await owned(c,s.account_id).catch(()=>null);
    const eligible=!!activationContext?.a.approved_at&&String(activationContext?.l?.id)===String(s.listing_id)&&activationContext.l.status!=='rejected'&&await complete(c,activationContext.l);
    const launchHold=launchMandate(s),auto=!launchHold&&!!s.auto_renew&&!s.cancelled_at&&mandateReady&&eligible&&new Date(s.mandate_expires_at)>end;
    await c.query("UPDATE provider_subscription_payments SET status='succeeded',barion_transaction_id=$2,period_start=$3,period_end=$4,completed_at=$5,applied_at=now(),error_code=NULL WHERE id=$1",[p.id,checked.transaction.TransactionId||null,start,end,completed]);
    await c.query(`UPDATE provider_subscriptions SET status=$2,auto_renew=$3,period_start=$4,period_end=$5,paid_until=GREATEST(COALESCE(paid_until,$5),$5),billing_anchor_day=$6,last_payment_at=$7,next_payment_at=$8,
     trace_ciphertext=CASE WHEN $9::text IS NULL THEN trace_ciphertext ELSE $9 END,funding_source=COALESCE($10,funding_source),last_error_code=$11,updated_at=now() WHERE id=$1`,[s.id,s.cancelled_at?'cancelled':launchHold?'requires_action':mandateReady?'active':'requires_action',auto,start,end,anchor,completed,auto?end:null,p.kind==='initial'&&hasTrace?seal(trace):null,p.kind==='initial'?source:null,launchHold?'LAUNCH_FREE_RENEWAL_PAUSED':mandateReady?null:'RECURRING_AUTH_REQUIRED']);
    if(p.environment==='production')await c.query('INSERT INTO provider_subscription_invoices(id,payment_id,billing_ciphertext,net,vat,gross,currency) VALUES($1,$2,$3,5000,1350,6350,\'HUF\') ON CONFLICT(payment_id) DO NOTHING',[crypto.randomUUID(),p.id,s.billing_ciphertext]);
    if(p.environment==='production'&&p.kind==='initial'){
     if(eligible)await c.query("UPDATE directory_listings SET status='published',published_at=COALESCE(published_at,now()),updated_at=now() WHERE id=$1 AND status IN ('draft','pending','published')",[s.listing_id]);
    }
    await event(c,s,'subscription_payment_succeeded',{payment_id:p.id,environment:p.environment,gross:PLAN.gross,period_start:start.toISOString(),period_end:end.toISOString()});
    await queueMail(c,s,'receipt:'+p.id,'Sikeres előfizetés – MENTÁL.hu',(p.environment==='sandbox'?'TESZTFIZETÉS – nem történt valódi terhelés.\n\n':'')+'Sikeresen fogadtuk a szolgáltatói megjelenés díját.\n\nFizetés azonosítója: '+p.id+'\nÖsszeg: 5000 Ft + 1350 Ft áfa = 6350 Ft\nIdőszak: '+formatDate(start)+' – '+formatDate(end)+' (a záró időpontig).\n'+(auto?'Következő automatikus fizetés: '+formatDate(end)+'. A megújulást a fiókodban mondhatod le.':'A következő időszak nem újul meg automatikusan.')+'\n\nEz a visszaigazolás nem számla. A számlázási adataiddal a számlakészítési feladatot rögzítettük. A kiállított számlát a fiókod fizetési előzményeinél töltheted le.',p.id);
   }else if(TERMINAL.includes(state.Status)){
    if(['failed','cancelled','expired'].includes(p.status))return;
    const status=state.Status==='Expired'?'expired':state.Status==='Failed'?'failed':'cancelled';
    await c.query('UPDATE provider_subscription_payments SET status=$2,completed_at=now(),error_code=$3 WHERE id=$1',[p.id,status,'PAYMENT_'+state.Status.toUpperCase()]);
    if(!sameMandate)return;
    await c.query("UPDATE provider_subscriptions SET status=CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' ELSE 'past_due' END,auto_renew=false,next_payment_at=NULL,last_error_code=$2,updated_at=now() WHERE id=$1",[s.id,'PAYMENT_'+state.Status.toUpperCase()]);
    await queueMail(c,s,'payment-failed:'+p.id,'Az előfizetés fizetése nem fejeződött be – MENTÁL.hu','A '+p.id+' azonosítójú fizetés nem fejeződött be sikeresen. A következő havi automatikus terhelést leállítottuk. A már kifizetett időszak végéig a megjelenésed megmarad. Új előfizetést a fiókodból indíthatsz.',p.id);
   }
  });
 }
 async function cancel(accountId){
  await tx(async c=>{
   const {l}=await owned(c,accountId,{lockAccount:true});if(!l)return;
   const s=(await c.query('SELECT * FROM provider_subscriptions WHERE listing_id=$1 AND account_id=$2 AND environment=$3 FOR UPDATE',[l.id,accountId,config.environment])).rows[0];if(!s)return;
   await c.query("UPDATE provider_subscriptions SET auto_renew=false,status='cancelled',cancelled_at=COALESCE(cancelled_at,now()),next_payment_at=NULL,updated_at=now() WHERE id=$1",[s.id]);
   // Only a charge that has never been sent can be cancelled locally. In-flight
   // payments remain reconcilable and can grant the paid month, never a new mandate.
   await c.query("UPDATE provider_subscription_payments SET status='cancelled',error_code='RENEWAL_CANCELLED' WHERE subscription_id=$1 AND status='created' AND start_attempts=0",[s.id]);
   await event(c,s,'subscription_cancelled');
   await queueMail(c,s,'cancel:'+s.id+':'+s.consent_at.toISOString(),'Az előfizetés megújulását lemondtad – MENTÁL.hu','Rögzítettük a lemondásodat. Újabb havi terhelést nem indítunk. A már elindított fizetés eredményét még ellenőrizzük.'+(s.paid_until?'\nA már kifizetett megjelenés '+formatDate(s.paid_until)+' napjáig tart.':'')+'\nA szolgáltatói adatlapod adatai megmaradnak a fiókodban.');
  });return {ok:true,...await getStatus(accountId)};
 }
 async function dueRenewals(){
  // Stop every existing renewal during the offer, including while payments are
  // unconfigured. Old consent cannot restart it after the free period either.
  const held=(await pool.query('SELECT id FROM provider_subscriptions WHERE environment=$1 AND (auto_renew=true OR next_payment_at IS NOT NULL) AND ($2::boolean OR consent_at<$3::timestamptz) ORDER BY next_payment_at NULLS FIRST LIMIT 100',[config.environment,freeLaunchActive(now()),FREE_LAUNCH_UNTIL])).rows;
  for(const candidate of held)await tx(async c=>{const s=await subscriptionLock(c,candidate.id);if(s&&launchMandate(s))await pauseLaunchRenewal(c,s);});
  if(freeLaunchActive(now()))return;
  if(!config.ready)return;
  const due=(await pool.query(`SELECT id FROM provider_subscriptions WHERE environment=$1 AND auto_renew=true AND next_payment_at<=now() AND cancelled_at IS NULL ORDER BY next_payment_at LIMIT 25`,[config.environment])).rows;
  for(const candidate of due){
   const p=await tx(async c=>{
    const s=await subscriptionLock(c,candidate.id);
    if(!s.auto_renew||s.cancelled_at||!s.next_payment_at||new Date(s.next_payment_at)>now())return null;
    if(launchMandate(s)){await pauseLaunchRenewal(c,s);return null;}
    if(!s.account_id||!s.listing_id||!s.mandate_expires_at||new Date(s.mandate_expires_at)<=now()){
     await c.query("UPDATE provider_subscriptions SET auto_renew=false,status='expired',next_payment_at=NULL,last_error_code='MANDATE_EXPIRED' WHERE id=$1",[s.id]);return null;
    }
    const context=await owned(c,s.account_id).catch(()=>null);
    if(!context||String(context.l?.id)!==String(s.listing_id)||!context.a.approved_at||!await complete(c,context.l)){await c.query("UPDATE provider_subscriptions SET auto_renew=false,status='cancelled',cancelled_at=COALESCE(cancelled_at,now()),next_payment_at=NULL,last_error_code='ACCOUNT_UNAVAILABLE' WHERE id=$1",[s.id]);return null;}
    if((await c.query('SELECT id FROM provider_subscription_payments WHERE subscription_id=$1 AND status=ANY($2::text[]) LIMIT 1',[s.id,OPEN])).rowCount)return null;
    // Never surprise-charge months of historical arrears after a long outage.
    if(now()-new Date(s.next_payment_at)>24*3600000){await c.query("UPDATE provider_subscriptions SET auto_renew=false,status='requires_action',next_payment_at=NULL,last_error_code='RENEWAL_WINDOW_MISSED' WHERE id=$1",[s.id]);await queueMail(c,s,'missed:'+s.id+':'+s.next_payment_at.toISOString(),'Új fizetés szükséges az előfizetéshez – MENTÁL.hu','A havi fizetés ütemezett időpontja kimaradt. Utólagos automatikus terhelés helyett a fiókodban indíthatsz új előfizetést.');return null;}
    return createPayment(c,s,{...context,initial:false,start:s.period_end,end:nextBillingDate(s.period_end,s.billing_anchor_day)});
   });
   if(p)await startPayment(p.id);
  }
 }
 async function deliverMail(){
  if(!mailer?.ready||!mailer?.send)return;
  if(!await mailer.ready().catch(()=>false))return;
  const rows=(await pool.query("SELECT id FROM provider_subscription_mail WHERE status IN ('queued','failed') AND next_attempt_at<=now() ORDER BY created_at LIMIT 10")).rows;
  for(const candidate of rows){
   const claim=await pool.query("UPDATE provider_subscription_mail SET status='sending',attempts=attempts+1,claim_until=now()+interval '2 minutes' WHERE id=$1 AND status IN ('queued','failed') RETURNING *",[candidate.id]);if(!claim.rowCount)continue;
   const item=claim.rows[0];
   try{await mailer.send({id:item.id,...unseal(item.payload_ciphertext),scope:'mental-subscription'});await pool.query("UPDATE provider_subscription_mail SET status='sent',sent_at=now(),claim_until=NULL,error_code=NULL WHERE id=$1",[item.id]);}
   catch(error){await pool.query("UPDATE provider_subscription_mail SET status=$2,error_code=$3,claim_until=NULL,next_attempt_at=now()+interval '30 minutes' WHERE id=$1",[item.id,/UNCERTAIN/.test(error.code||'')||item.attempts>=5?'uncertain':'failed',safeCode(error.code)]);}
  }
  // SMTP/result ambiguity is never blindly re-sent; operators can inspect it.
  await pool.query("UPDATE provider_subscription_mail SET status='uncertain',error_code='MAIL_RESULT_UNCERTAIN' WHERE status='sending' AND claim_until<now()");
 }
 async function runWorker(){
  if(busy||!dbState.ready)return;busy=true;
  try{
   await dueRenewals();
   if(config.ready){
    const open=(await pool.query("SELECT id,status,barion_payment_id FROM provider_subscription_payments WHERE environment=$1 AND status IN ('created','starting','pending','uncertain') AND next_attempt_at<=now() ORDER BY created_at LIMIT 30",[config.environment])).rows;
    for(const p of open){if(p.barion_payment_id)await refreshPayment(p.id);else await startPayment(p.id);}
    // Recent successful payments are checked periodically for dashboard refunds.
    const refunds=(await pool.query("SELECT id FROM provider_subscription_payments WHERE environment=$1 AND status='succeeded' AND period_end>now()-interval '1 day' AND (checked_at IS NULL OR checked_at<now()-interval '6 hours') ORDER BY checked_at NULLS FIRST LIMIT 10",[config.environment])).rows;
    for(const p of refunds)await refreshPayment(p.id);
   }
   await deliverMail();
  }catch(error){console.error('[provider-billing]',safeCode(error.code));}finally{busy=false;}
 }
 function wrap(fn,{write=false}={}){return async(req,res)=>{
  res.set('Cache-Control','private, no-store');res.set('X-Robots-Tag','noindex, nofollow');
  if(!dbState.ready)return res.status(503).json({error:'Az előfizetések átmenetileg nem érhetők el.',code:'BILLING_UNAVAILABLE'});
  try{if(write)accounts.protect(req);await fn(req,res);}catch(error){
   const known=error.httpStatus&&error.httpStatus<500;res.status(known?error.httpStatus:503).json({ok:false,code:error.httpStatus?safeCode(error.code):'BILLING_UNAVAILABLE',error:known?error.message:'A fizetés most nem indítható vagy ellenőrizhető. A fiókodban megőriztük az állapotát; ne indíts újabb fizetést.'});
   if(!known)console.error('[provider-billing]',safeCode(error.code));
  }
 };}
 async function adminOverview(){
  const counts=(await pool.query(`SELECT (SELECT count(*)::int FROM provider_subscriptions WHERE environment=$1 AND paid_until>now()) AS active,
   (SELECT count(*)::int FROM provider_listing_entitlements WHERE free_until>now()) AS free,
   (SELECT count(*)::int FROM directory_listings WHERE kind IN ('provider','organization') AND NOT mental_listing_entitled(id)) AS needs_payment,
   (SELECT count(*)::int FROM provider_subscription_invoices i JOIN provider_subscription_payments p ON p.id=i.payment_id WHERE p.environment=$1 AND i.status IN ('pending','credit_required')) AS pending_invoices,
   (SELECT count(*)::int FROM provider_subscription_payments WHERE environment=$1 AND (status='manual_review' OR error_code='PARTIAL_REFUND_REVIEW')) AS manual_review`,[config.environment])).rows[0];
  const items=(await pool.query(`SELECT s.id,s.account_id,s.listing_id,l.name AS listing_name,a.email,s.status,s.auto_renew,s.paid_until,s.next_payment_at,e.free_until,s.environment,s.last_error_code
   FROM provider_subscriptions s LEFT JOIN directory_listings l ON l.id=s.listing_id LEFT JOIN provider_accounts a ON a.id=s.account_id LEFT JOIN provider_listing_entitlements e ON e.listing_id=l.id ORDER BY s.updated_at DESC LIMIT 200`)).rows;
  const payments=(await pool.query('SELECT * FROM provider_subscription_payments ORDER BY created_at DESC LIMIT 100')).rows.map(publicPayment);
  const invoiceRows=(await pool.query(`SELECT i.*,l.name AS listing_name,p.environment FROM provider_subscription_invoices i JOIN provider_subscription_payments p ON p.id=i.payment_id LEFT JOIN directory_listings l ON l.id=p.listing_id ORDER BY i.created_at DESC LIMIT 100`)).rows;
  const invoices=invoiceRows.map(({billing_ciphertext,...row})=>{let billing=null;try{billing=unseal(billing_ciphertext);}catch{}return {...row,billing};});
  return {ready:config.ready,offer:freeLaunchOffer(now()),environment:config.environment,configuration:{payments_enabled:config.payments_enabled,recurring_enabled:config.recurring_enabled,credentials_present:config.credentials,pixel_configured:config.pixel_configured},counts,items,payments,invoices:invoicing?await invoicing.decorateInvoices('subscription',invoices,{admin:true}):invoices};
 }
 async function invoiceBilling(invoiceId,client=pool){
  if(!UUID.test(String(invoiceId||'')))throw fail('INVOICE_NOT_FOUND','A számlázási feladat nem található.',404);
  const row=(await client.query(`SELECT i.billing_ciphertext FROM provider_subscription_invoices i JOIN provider_subscription_payments p ON p.id=i.payment_id WHERE i.id=$1 AND p.environment='production' AND p.applied_at IS NOT NULL AND p.status IN ('succeeded','refunded')`,[invoiceId])).rows[0];
  if(!row)throw fail('INVOICE_NOT_FOUND','A számlázási feladathoz nincs ellenőrzött éles fizetés.',404);
  return unseal(row.billing_ciphertext);
 }
 function register(app){
  const limiter=rateLimit({windowMs:15*60*1000,limit:40,standardHeaders:true,legacyHeaders:false,handler:(_q,res)=>res.status(429).json({code:'RATE_LIMITED',error:'Túl sok fizetési kérés. Próbáld újra később.'})});
  app.get('/api/provider/subscription',accounts.requireAccount,wrap(async(req,res)=>res.json(await getStatus(req.providerUser.id))));
  app.post('/api/provider/subscription/checkout',limiter,accounts.requireAccount,wrap(async(req,res)=>res.json(await checkout(req.providerUser.id,req.body)),{write:true}));
  app.post('/api/provider/subscription/cancel',limiter,accounts.requireAccount,wrap(async(req,res)=>res.json(await cancel(req.providerUser.id)),{write:true}));
  app.get('/api/provider/subscription/payments/:paymentId',accounts.requireAccount,wrap(async(req,res)=>{const payment=await refreshPayment(req.params.paymentId,req.providerUser.id);res.json({ok:true,payment,...await getStatus(req.providerUser.id)});}));
  app.post('/api/barion/callback',(req,res)=>{
   // Never trust a callback's status/amount. Unknown IDs are acknowledged without
   // a provider call; known IDs only wake authenticated server-side reconciliation.
   const id=typeof req.body?.PaymentId==='string'?req.body.PaymentId:typeof req.body?.paymentId==='string'?req.body.paymentId:typeof req.query.paymentId==='string'?req.query.paymentId:typeof req.query.PaymentId==='string'?req.query.PaymentId:'';
   res.status(200).type('text').send('OK');
   if(dbState.ready&&BARION_ID.test(id))setImmediate(()=>{void refreshPayment(id).catch(()=>{});});
  });
  app.get('/api/admin/provider-subscriptions',auth,wrap(async(_req,res)=>res.json(await adminOverview())));
 }
 return {register,getStatus,assertCanPublish,checkout,cancel,refreshPayment,runWorker,adminOverview,invoiceBilling,
  start(){if(timer)return;timer=setInterval(()=>{void runWorker();},60000);timer.unref?.();setImmediate(()=>{void runWorker();});},stop(){if(timer)clearInterval(timer);timer=null;},
  // Isolated fixture injection is explicit; production routes never accept a gateway or state.
  _test:{applyState,startPayment,dueRenewals,seal,unseal,config}};
}
module.exports={createProviderSubscriptionService,PLAN,CONSENT_VERSION,FREE_UNTIL,nextBillingDate,validateBilling,validateSucceeded,publicPayment};
