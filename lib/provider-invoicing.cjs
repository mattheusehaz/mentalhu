'use strict';

const crypto=require('node:crypto');
const {UUID}=require('./barion.cjs');
const {createEcegClient,buildInvoiceRequest,normalizeInvoice}=require('./eceg-invoices.cjs');
const {invoiceDatePolicy,budapestDate}=require('./provider-invoice-policy.cjs');
const operator=require('./operator.cjs');
const SOURCES=Object.freeze({
 subscription:{invoices:'provider_subscription_invoices',payments:'provider_subscription_payments',net:5000,vat:1350,gross:6350,prefix:'MENTAL-SUB-'},
 publication:{invoices:'provider_publication_invoices',payments:'provider_publication_payments',net:10000,vat:2700,gross:12700,prefix:'MENTAL-PUB-'}
});
const JOB_STATES=['queued','sending','uncertain','draft','issued','manual_attention','blocked','manual'];
const PDF_LIMIT=12*1024*1024;
const fail=(code,message,status=409)=>Object.assign(new Error(message||code),{code,httpStatus:status});
const safeCode=value=>/^[A-Z0-9_]{2,100}$/.test(String(value||''))?String(value):'INVOICING_UNAVAILABLE';
const sourceInfo=source=>{if(!Object.hasOwn(SOURCES,source))throw fail('INVOICE_NOT_FOUND','A számla nem található.',404);return SOURCES[source];};
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
// pg's DATE parser may return a local-midnight Date. Preserve its calendar
// components instead of converting that date to the preceding UTC day.
const dateString=value=>value instanceof Date?String(value.getFullYear())+'-'+String(value.getMonth()+1).padStart(2,'0')+'-'+String(value.getDate()).padStart(2,'0'):String(value||'').slice(0,10);
const projectionColumns='id,source,invoice_id,payment_id,status,external_id,company_id,key_fingerprint,environment,connection_mode,provider_invoice_id,invoice_status,invoice_number,nav_status,review_required,attempts,creation_rejected,claim_until,intended_issue_date,last_error_code,checked_at,next_attempt_at,(request_ciphertext IS NOT NULL) AS has_request,(pdf_ciphertext IS NOT NULL) AS has_pdf';
const belongsToIssuer=invoice=>typeof invoice.terms_snapshot==='string'&&invoice.terms_snapshot.includes(operator.legalName)&&invoice.terms_snapshot.includes(operator.taxNumber);
const nearBudapestMidnight=value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Budapest',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(value)>='23:58';

function createProviderInvoicingService({pool,dbState,accounts,auth,secret,env=process.env,audit=()=>{},gateway=null,now=()=>new Date(),billingReaders={},datePolicy=invoiceDatePolicy}){
 if(typeof secret!=='string'||secret.length<32)throw new Error('INVOICING_SECRET_REQUIRED');
 const client=gateway||createEcegClient({env}),config={...client.config},clock=()=>new Date(now());
 const key=crypto.createHash('sha256').update('mental-provider-invoicing-v1\0'+secret).digest();
 // The tag precedes the ciphertext, matching the isolated billing envelope.
 function encrypt(bytes){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv),data=Buffer.concat([cipher.update(bytes),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),data]);}
 function decrypt(value){try{const bytes=Buffer.isBuffer(value)?value:Buffer.from(value,'base64'),dec=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));dec.setAuthTag(bytes.subarray(12,28));return Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]);}catch{throw fail('INVOICE_DATA_UNAVAILABLE','A számlázási pillanatkép most nem olvasható.',503);}}
 const seal=value=>encrypt(Buffer.from(JSON.stringify(value),'utf8')).toString('base64'),unseal=value=>JSON.parse(decrypt(value).toString('utf8'));
 let timer=null,busy=false,connectionCache=null,connectionCheckedAt=null,connectionError=null;
 async function tx(fn){const c=await pool.connect();try{await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value;}catch(error){await c.query('ROLLBACK').catch(()=>{});throw error;}finally{c.release();}}
 async function event(c,type,{job=null,rollout=null,actor='system',details={}}={}){await c.query('INSERT INTO provider_invoice_events(job_id,rollout_id,event_type,actor,details) VALUES($1,$2,$3,$4,$5)',[job?.id||null,rollout?.id||job?.rollout_id||null,type,actor,details]);}
 const bindingMatches=row=>String(row.company_id)===String(config.companyId)&&row.key_fingerprint===config.keyFingerprint&&row.environment==='live'&&row.connection_mode==='final';
 async function rollout(c=pool){return (await c.query('SELECT * FROM provider_invoice_rollouts ORDER BY activated_at DESC,id DESC LIMIT 1')).rows[0]||null;}
 async function activeRollout(c=pool){return (await c.query('SELECT * FROM provider_invoice_rollouts WHERE disabled_at IS NULL LIMIT 1')).rows[0]||null;}
 async function callGateway(fn){
  const limit=(await pool.query('SELECT cooldown_until FROM provider_invoice_gateway_limits WHERE company_id=$1',[String(config.companyId)])).rows[0];
  if(limit&&new Date(limit.cooldown_until)>clock())throw Object.assign(fail('ECEG_RATE_LIMIT_WAIT','Az eCÉG által kért várakozási idő még nem telt le.',503),{notSent:true,retryable:true,retryAfter:Math.ceil((new Date(limit.cooldown_until)-clock())/1000)});
  try{return await fn();}catch(error){if(Number.isFinite(error.retryAfter)&&error.retryAfter>0){const until=new Date(clock().getTime()+error.retryAfter*1000);await pool.query('INSERT INTO provider_invoice_gateway_limits(company_id,cooldown_until,updated_at) VALUES($1,$2,$3) ON CONFLICT(company_id) DO UPDATE SET cooldown_until=GREATEST(provider_invoice_gateway_limits.cooldown_until,EXCLUDED.cooldown_until),updated_at=EXCLUDED.updated_at',[String(config.companyId),until,clock()]);}throw error;}
 }
 async function verifiedConnection({fresh=false}={}){
  if(!config.configured)throw fail('ECEG_NOT_CONFIGURED','Az eCÉG számlázási kapcsolat még nincs beállítva.',503);
  if(!fresh&&connectionCache&&connectionCheckedAt&&clock()-connectionCheckedAt<60000)return connectionCache;
  try{
   const value=await callGateway(()=>client.connection({requireFinal:true}));
   if(String(value.companyId)!==String(config.companyId)||value.environment!=='live'||!['issue','issued','finalize','final','finalized'].includes(value.mode))throw fail('ECEG_CONNECTION_MISMATCH','Az éles, végleges számlázásra jogosult céges kapcsolat ellenőrzése sikertelen.');
   connectionCache={...value,mode:'final'};connectionCheckedAt=clock();connectionError=null;return connectionCache;
  }catch(error){connectionCache=null;connectionCheckedAt=clock();connectionError=safeCode(error.code);throw error;}
 }
 function configuration(){return {configured:!!config.configured,enabled:!!config.enabled,company_id:config.companyId?String(config.companyId):null,environment:connectionCache?.environment||null,connection_mode:connectionCache?.mode||null,identity_verified:!!connectionCache,checked_at:connectionCheckedAt,message:!config.configured?'Az eCÉG API-kapcsolat nincs beállítva.':connectionError?'A kapcsolat ellenőrzést igényel.':!config.enabled?'Az automatikus számlázás szerveroldali kapcsolója ki van kapcsolva.':connectionCache?'Az éles, végleges számlázási kapcsolat ellenőrizve.':'Bekapcsolás előtt ellenőrizd a számlázási kapcsolatot.'};}
 const activationOf=row=>({active:!!row&&!row.disabled_at,cutover_at:row?.cutover_at||null,activated_at:row?.activated_at||null,disabled_at:row?.disabled_at||null});
 async function checkConnection(){const value=await verifiedConnection({fresh:true});return {configuration:configuration(),review_token:seal({company_id:String(value.companyId),key_fingerprint:config.keyFingerprint,environment:value.environment,mode:value.mode,checked_at:clock().toISOString()})};}
 async function activate({review_token}={},actor='admin'){
  if(!config.enabled)throw fail('INVOICING_DISABLED','Az automatikus számlázás szerveroldali kapcsolója nincs bekapcsolva.');
  let reviewed;try{reviewed=unseal(review_token);}catch{throw fail('INVOICE_REVIEW_REQUIRED','Előbb ellenőrizd a számlázási kapcsolatot.');}
  if(!reviewed||reviewed.key_fingerprint!==config.keyFingerprint||String(reviewed.company_id)!==String(config.companyId)||reviewed.environment!=='live'||reviewed.mode!=='final'||!Number.isFinite(new Date(reviewed.checked_at).getTime())||clock()-new Date(reviewed.checked_at)>10*60000||new Date(reviewed.checked_at)>clock())throw fail('INVOICE_REVIEW_REQUIRED','A kapcsolat ellenőrzése lejárt vagy időközben változott. Ellenőrizd újra.');
  await verifiedConnection({fresh:true});
  await tx(async c=>{
   await c.query('SELECT pg_advisory_xact_lock($1)',[6938026]);const active=await activeRollout(c);
   if(active){if(!bindingMatches(active))throw fail('INVOICE_BINDING_CHANGED','A korábbi számlázási kapcsolatot előbb állítsd le.');return;}
   const stamp=clock(),r=(await c.query("INSERT INTO provider_invoice_rollouts(id,company_id,key_fingerprint,connection_id,environment,connection_mode,activated_at,cutover_at,actor) VALUES($1,$2,$3,$4,'live','final',$5,$5,$6) RETURNING *",[crypto.randomUUID(),String(config.companyId),config.keyFingerprint,connectionCache.connectionId||null,stamp,actor])).rows[0];
   await event(c,'automation_activated',{rollout:r,actor,details:{company_id:r.company_id,cutover_at:stamp.toISOString()}});
  });return {ok:true,configuration:configuration(),activation:activationOf(await rollout())};
 }
 async function deactivate(actor='admin'){
  await tx(async c=>{await c.query('SELECT pg_advisory_xact_lock($1)',[6938026]);const row=await activeRollout(c);if(!row)return;await c.query('UPDATE provider_invoice_rollouts SET disabled_at=$2 WHERE id=$1',[row.id,clock()]);await event(c,'automation_disabled',{rollout:row,actor});});
  return {ok:true,configuration:configuration(),activation:activationOf(await rollout())};
 }
 async function sourceInvoice(c,source,id,{lock=false}={}){
  const schema=sourceInfo(source);if(!UUID.test(String(id||'')))throw fail('INVOICE_NOT_FOUND','A számla nem található.',404);
  const period=source==='subscription'?'p.period_start,p.period_end,p.kind,':'NULL::timestamptz AS period_start,NULL::timestamptz AS period_end,NULL::text AS kind,';
  return (await c.query(`SELECT i.*,p.account_id,p.id AS source_payment_id,p.environment AS payment_environment,p.status AS payment_status,p.applied_at,p.created_at AS payment_created_at,p.completed_at,p.barion_payment_id,p.barion_transaction_id,p.refund_amount,p.terms_snapshot,${period}p.net AS payment_net,p.vat AS payment_vat,p.gross AS payment_gross,p.currency AS payment_currency FROM ${schema.invoices} i JOIN ${schema.payments} p ON p.id=i.payment_id WHERE i.id=$1${lock?' FOR UPDATE OF i':''}`,[id])).rows[0]||null;
 }
 function paymentSnapshot(row){return {id:row.source_payment_id,environment:row.payment_environment,status:row.payment_status,applied_at:row.applied_at,created_at:row.payment_created_at,completed_at:row.completed_at,barion_payment_id:row.barion_payment_id,barion_transaction_id:row.barion_transaction_id,net:row.payment_net,vat:row.payment_vat,gross:row.payment_gross,currency:row.payment_currency,period_start:row.period_start,period_end:row.period_end,kind:row.kind};}
 async function jobLock(c,jobId){if(!UUID.test(String(jobId||'')))throw fail('INVOICE_JOB_NOT_FOUND','A számlázási feladat nem található.',404);const seed=(await c.query('SELECT source,invoice_id FROM provider_invoice_jobs WHERE id=$1',[jobId])).rows[0];if(!seed)throw fail('INVOICE_JOB_NOT_FOUND','A számlázási feladat nem található.',404);const invoice=await sourceInvoice(c,seed.source,seed.invoice_id,{lock:true});if(!invoice)throw fail('INVOICE_NOT_FOUND','A számla nem található.',404);const job=(await c.query('SELECT * FROM provider_invoice_jobs WHERE id=$1 FOR UPDATE',[jobId])).rows[0];return {job,invoice};}
 async function discover(){
  if(!config.configured||!config.enabled)return;const current=await activeRollout();if(!current||!bindingMatches(current))return;
  for(const [source,schema] of Object.entries(SOURCES)){
   const candidates=(await pool.query(`SELECT i.id FROM ${schema.invoices} i JOIN ${schema.payments} p ON p.id=i.payment_id LEFT JOIN provider_invoice_jobs j ON j.source=$1 AND j.invoice_id=i.id WHERE j.id IS NULL AND p.environment='production' AND p.status IN ('succeeded','refunded') AND p.applied_at IS NOT NULL AND p.created_at>$2 AND p.applied_at>$2 AND i.created_at>$2 AND i.invoice_number IS NULL ORDER BY i.created_at LIMIT 50`,[source,current.cutover_at])).rows;
   for(const candidate of candidates)await tx(async c=>{
    const invoice=await sourceInvoice(c,source,candidate.id,{lock:true});if(!invoice||invoice.invoice_number||invoice.invoice_url)return;
    if((await c.query('SELECT 1 FROM provider_invoice_jobs WHERE source=$1 AND invoice_id=$2',[source,candidate.id])).rowCount)return;
    const r=await activeRollout(c);if(!r||r.id!==current.id||!bindingMatches(r))return;
    if(invoice.payment_environment!=='production'||!invoice.applied_at||new Date(invoice.payment_created_at)<=new Date(r.cutover_at)||new Date(invoice.applied_at)<=new Date(r.cutover_at)||new Date(invoice.created_at)<=new Date(r.cutover_at))return;
    if(!['succeeded','refunded'].includes(invoice.payment_status)||invoice.payment_net!==schema.net||invoice.payment_vat!==schema.vat||invoice.payment_gross!==schema.gross||invoice.payment_currency!=='HUF')return;
    let billing,state='queued',code=null;try{if(typeof billingReaders[source]!=='function')throw fail('BILLING_READER_UNAVAILABLE','A számlázási pillanatkép nem érhető el.');billing=await billingReaders[source](invoice.id,c);}catch{billing=null;state='manual_attention';code='BILLING_SNAPSHOT_UNAVAILABLE';}
    if(source==='publication'){state='manual_attention';code='PUBLICATION_ADVANCE_UNSUPPORTED';}
    if(!belongsToIssuer(invoice)){state='manual_attention';code='INVOICE_OPERATOR_REVIEW';}
    if(Number(invoice.refund_amount)>0||invoice.status==='credit_required'||invoice.status==='credited'){state='manual_attention';code='REFUND_REQUIRES_MANUAL_INVOICE';}
    const job=(await c.query(`INSERT INTO provider_invoice_jobs(id,source,invoice_id,subscription_invoice_id,publication_invoice_id,payment_id,account_id,rollout_id,status,external_id,company_id,key_fingerprint,connection_id,environment,connection_mode,billing_ciphertext,payment_snapshot_ciphertext,net,vat,gross,currency,last_error_code,created_at,updated_at,next_attempt_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'live','final',$14,$15,$16,$17,$18,'HUF',$19,$20,$20,$20) RETURNING *`,[crypto.randomUUID(),source,invoice.id,source==='subscription'?invoice.id:null,source==='publication'?invoice.id:null,invoice.source_payment_id,invoice.account_id,r.id,state,schema.prefix+invoice.source_payment_id,r.company_id,r.key_fingerprint,r.connection_id,seal(billing),seal(paymentSnapshot(invoice)),schema.net,schema.vat,schema.gross,code,clock()])).rows[0];
    await event(c,'invoice_queued',{job,details:{source,status:state,error_code:code}});
   });
  }
 }
 const expectedInvoice=job=>({companyId:job.company_id,externalId:job.external_id,...(job.provider_invoice_id?{invoiceId:job.provider_invoice_id}:{}),net:job.net,vat:job.vat,gross:job.gross,currency:'HUF'});
 const remoteIdValid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{32}$/.test(value);
 const privateUrl=(source,id,{admin=false}={})=>(admin?'/api/admin/provider-invoices/':'/api/provider/invoices/')+source+'/'+id+'/pdf';
 const activeClaim=job=>!!job.claim_until&&new Date(job.claim_until)>clock();
 const manualSafe=job=>!job.provider_invoice_id&&!activeClaim(job)&&(job.attempts===0||job.creation_rejected)&&!['sending','uncertain','draft','issued'].includes(job.status);
 function retryPossible(job){return !!config.configured&&!!config.enabled&&bindingMatches(job)&&!job.provider_invoice_id&&!activeClaim(job)&&!job.creation_rejected&&!job.review_required&&new Date(job.next_attempt_at)<=clock()&&!['manual','issued','draft'].includes(job.status)&&!['PUBLICATION_ADVANCE_UNSUPPORTED','BILLING_SNAPSHOT_UNAVAILABLE','REFUND_REQUIRES_MANUAL_INVOICE','REFUND_RECONCILIATION_REQUIRED','INVOICE_DATES_INVALID','INVOICE_MIDNIGHT_REVIEW','INVOICE_OPERATOR_REVIEW','SOURCE_PAYMENT_REVIEW','MANUAL_INVOICE_CONFLICT'].includes(job.last_error_code)&&(!job.intended_issue_date||dateString(job.intended_issue_date)===budapestDate(clock()));}
 async function mark(c,job,status,code){await c.query('UPDATE provider_invoice_jobs SET status=$2,last_error_code=$3,last_error_at=$4,claim_id=NULL,claim_until=NULL,updated_at=$4 WHERE id=$1',[job.id,status,code,clock()]);await event(c,'invoice_attention',{job,details:{status,error_code:code}});}
 async function processJob(jobId,{manual=false,refreshOnly=false}={}){
  if(!UUID.test(String(jobId||'')))throw fail('INVOICE_JOB_NOT_FOUND','A számlázási feladat nem található.',404);
  const seed=(await pool.query('SELECT * FROM provider_invoice_jobs WHERE id=$1',[jobId])).rows[0];if(!seed)throw fail('INVOICE_JOB_NOT_FOUND','A számlázási feladat nem található.',404);
  if(seed.status==='manual')return;
  if(!config.configured)return;
  if(!bindingMatches(seed)){await tx(async c=>{const {job}=await jobLock(c,jobId);if(job.status!=='manual'&&!activeClaim(job))await mark(c,job,'blocked','ECEG_CONNECTION_CHANGED');});return;}
  try{await verifiedConnection();}catch(error){await tx(async c=>{const {job}=await jobLock(c,jobId);if(!activeClaim(job)&&job.status!=='manual')await c.query('UPDATE provider_invoice_jobs SET last_error_code=$2,last_error_at=$3,next_attempt_at=$4 WHERE id=$1',[job.id,safeCode(error.code),clock(),new Date(clock().getTime()+60000)]);});return;}
  const claim=await tx(async c=>{
   const {job,invoice}=await jobLock(c,jobId);if(job.status==='manual'||activeClaim(job)||!bindingMatches(job))return null;
   if(!manual&&new Date(job.next_attempt_at)>clock())return null;
   const get=!!job.provider_invoice_id;
   if(refreshOnly&&!get)return null;
   if(!get){
    if(!config.enabled)return null;
    if(job.creation_rejected||['manual_attention','blocked'].includes(job.status)&&!manual)return null;
    const r=await activeRollout(c);
    if(!r||!bindingMatches(r)||(!manual&&r.id!==job.rollout_id)){await mark(c,job,'blocked','INVOICING_ROLLOUT_INACTIVE');return null;}
    if(invoice.invoice_number||invoice.invoice_url){if(job.attempts===0){await c.query("UPDATE provider_invoice_jobs SET status='manual',manualized_at=$2,manual_actor='existing-manual-invoice',claim_id=NULL,claim_until=NULL,updated_at=$2 WHERE id=$1",[job.id,clock()]);}else await mark(c,job,'manual_attention','MANUAL_INVOICE_CONFLICT');return null;}
    if(invoice.payment_environment!=='production'||!invoice.applied_at||!['succeeded','refunded'].includes(invoice.payment_status)||invoice.payment_gross!==job.gross){await mark(c,job,'manual_attention','SOURCE_PAYMENT_REVIEW');return null;}
    if(!belongsToIssuer(invoice)){await mark(c,job,'manual_attention','INVOICE_OPERATOR_REVIEW');return null;}
    if(Number(invoice.refund_amount)>0||['credit_required','credited'].includes(invoice.status)){await mark(c,job,'manual_attention',job.attempts?'REFUND_RECONCILIATION_REQUIRED':'REFUND_REQUIRES_MANUAL_INVOICE');return null;}
    if(job.attempts>=5&&!manual){await mark(c,job,'manual_attention','ECEG_RETRY_LIMIT');return null;}
    if(job.request_ciphertext&&dateString(job.intended_issue_date)!==budapestDate(clock())){await mark(c,job,'manual_attention','INVOICE_MIDNIGHT_REVIEW');return null;}
    if(nearBudapestMidnight(clock())){await c.query('UPDATE provider_invoice_jobs SET next_attempt_at=$2,last_error_code=\'INVOICE_MIDNIGHT_WAIT\',updated_at=$3 WHERE id=$1',[job.id,new Date(clock().getTime()+180000),clock()]);return null;}
    if(!job.request_ciphertext){
     let request,dates;try{
      const payment=unseal(job.payment_snapshot_ciphertext),billing=unseal(job.billing_ciphertext);dates=datePolicy({source:job.source,payment,now:clock()});
      if(dates.intendedIssueDate!==budapestDate(clock()))throw fail('INVOICE_DATES_INVALID','A kiállítási nap ellenőrzése sikertelen.');
      request=buildInvoiceRequest({kind:job.source,payment,billing,deliveryDate:dates.deliveryDate,dueDate:dates.dueDate,note:dates.note});
      if(request.external_id!==job.external_id)throw fail('INVOICE_EXTERNAL_ID_MISMATCH','Az üzleti bizonylat azonosítója eltér.');
     }catch(error){await mark(c,job,'manual_attention',safeCode(error.code));return null;}
     job.request_ciphertext=seal(request);job.request_hash=digest(request);job.intended_issue_date=dates.intendedIssueDate;
     await c.query('UPDATE provider_invoice_jobs SET request_ciphertext=$2,request_hash=$3,intended_issue_date=$4 WHERE id=$1',[job.id,job.request_ciphertext,job.request_hash,job.intended_issue_date]);
    }
   }
   let request=null;if(!get){request=unseal(job.request_ciphertext);if(digest(request)!==job.request_hash){await mark(c,job,'manual_attention','INVOICE_SNAPSHOT_CHANGED');return null;}}
   const claimId=crypto.randomUUID(),until=new Date(clock().getTime()+90000);
   const current=(await c.query("UPDATE provider_invoice_jobs SET status=CASE WHEN $4 THEN status ELSE 'sending' END,claim_id=$2,claim_until=$3,attempts=attempts+CASE WHEN $4 THEN 0 ELSE 1 END,checked_at=$5,updated_at=$5 WHERE id=$1 RETURNING *",[job.id,claimId,until,get,clock()])).rows[0];
   await event(c,get?'invoice_refresh_started':'invoice_send_started',{job:current,details:{attempt:current.attempts}});
   return {job:current,claimId,get,request};
  });if(!claim)return;
  let normalized,pdf=null,operationError=null,pdfError=null;
  try{
   const raw=claim.get?await callGateway(()=>client.getInvoice(claim.job.provider_invoice_id)):await callGateway(()=>client.createInvoice(claim.request));
   normalized=normalizeInvoice(raw,expectedInvoice(claim.job));
   if(normalized.environment!=='live'||String(normalized.company_id)!==String(claim.job.company_id)||!['issue','issued','finalize','final','finalized'].includes(normalized.connection_mode))throw Object.assign(fail('ECEG_CONNECTION_MISMATCH','A számlázási kapcsolat eltér.'),{uncertain:!claim.get,invoiceId:normalized.invoice_id});
   if(normalized.invoice_status==='issued'&&!claim.job.pdf_ciphertext)try{const result=await callGateway(()=>client.downloadPdf(normalized.invoice_id));if(result.mime_type!=='application/pdf'||!Buffer.isBuffer(result.data)||result.data.length>PDF_LIMIT||result.data.subarray(0,5).toString('ascii')!=='%PDF-')throw fail('ECEG_INVALID_PDF','A számlafájl ellenőrzése sikertelen.',502);pdf=result.data;}catch(error){pdfError=error;}
  }catch(error){operationError=error;}
  await tx(async c=>{
   const {job,invoice}=await jobLock(c,jobId);if(job.claim_id!==claim.claimId)return;
   if(operationError){
    if(!claim.get&&operationError.notSent===true){
     // Another worker may receive Retry-After after our claim but before our
     // local transport gate. No HTTP request happened: do not invent ambiguity.
     const priorAttempts=Math.max(0,job.attempts-1),reset=priorAttempts===0&&!job.uncertain_at;
     await c.query(`UPDATE provider_invoice_jobs SET status=$2,attempts=$3,request_ciphertext=CASE WHEN $4 THEN NULL ELSE request_ciphertext END,request_hash=CASE WHEN $4 THEN NULL ELSE request_hash END,intended_issue_date=CASE WHEN $4 THEN NULL ELSE intended_issue_date END,claim_id=NULL,claim_until=NULL,last_error_code='ECEG_RATE_LIMIT_WAIT',last_error_at=$5,next_attempt_at=$6,updated_at=$5 WHERE id=$1`,[job.id,reset?'queued':'uncertain',priorAttempts,reset,clock(),new Date(clock().getTime()+Math.max(60,Number(operationError.retryAfter)||0)*1000)]);
     await event(c,'invoice_send_deferred',{job,details:{not_sent:true,prior_attempts:priorAttempts}});return;
    }
    const midnight=!claim.get&&dateString(job.intended_issue_date)!==budapestDate(clock()),code=midnight?'INVOICE_MIDNIGHT_REVIEW':safeCode(operationError.code),candidate=remoteIdValid(operationError.invoiceId)?operationError.invoiceId:null;
    const definitive=!claim.get&&job.attempts===1&&!job.uncertain_at&&!operationError.uncertain&&/^ECEG_HTTP_(400|401|403|413|415|422)$/.test(code);
    const uncertain=!claim.get&&!definitive;
    const status=midnight?'manual_attention':claim.get?(job.invoice_status==='issued'&&!job.review_required?'issued':job.invoice_status==='draft'?'draft':'manual_attention'):definitive?'manual_attention':operationError.retryable||operationError.uncertain?'uncertain':'manual_attention';
    const delay=Math.max(60,Number(operationError.retryAfter)||0);
    await c.query('UPDATE provider_invoice_jobs SET status=$2,provider_invoice_id=COALESCE(provider_invoice_id,$3),creation_rejected=$4,uncertain_at=CASE WHEN $5 THEN COALESCE(uncertain_at,$6) ELSE uncertain_at END,last_error_code=$7,last_error_at=$6,claim_id=NULL,claim_until=NULL,next_attempt_at=$8,updated_at=$6,review_required=review_required OR $9 WHERE id=$1',[job.id,status,candidate,definitive,uncertain,clock(),code,new Date(clock().getTime()+delay*1000),midnight||!!candidate&&job.invoice_status!=='issued']);
    await event(c,'invoice_request_failed',{job,details:{error_code:code,uncertain,definitive_rejection:definitive}});return;
   }
   const midnight=!claim.get&&dateString(job.intended_issue_date)!==budapestDate(clock()),draft=normalized.invoice_status==='draft',review=job.review_required||draft||midnight;
   let status=midnight?'manual_attention':draft?'draft':review?'manual_attention':'issued',code=midnight?'INVOICE_MIDNIGHT_REVIEW':draft?'ECEG_DRAFT_REVIEW_REQUIRED':review?'ECEG_ISSUED_DRAFT_REVIEW_REQUIRED':pdfError?safeCode(pdfError.code):['REJECTED','UNKNOWN'].includes(normalized.nav_status)?'ECEG_NAV_'+normalized.nav_status:null;
   if(invoice.invoice_number&&invoice.invoice_number!==normalized.invoice_number&&!draft){status='manual_attention';code='MANUAL_INVOICE_CONFLICT';}
   const safe=normalized.invoice_status==='issued'&&!review&&code!=='MANUAL_INVOICE_CONFLICT';
   await c.query(`UPDATE provider_invoice_jobs SET status=$2,provider_invoice_id=$3,invoice_status=$4,invoice_number=$5,nav_status=$6,response_ciphertext=$7,review_required=$8,claim_id=NULL,claim_until=NULL,last_error_code=$9,last_error_at=CASE WHEN $9::text IS NULL THEN NULL ELSE $10::timestamptz END,next_attempt_at=$11,checked_at=$10,updated_at=$10,
    pdf_ciphertext=CASE WHEN $12::bytea IS NULL THEN pdf_ciphertext ELSE $12 END,pdf_sha256=CASE WHEN $13::text IS NULL THEN pdf_sha256 ELSE $13 END,pdf_stored_at=CASE WHEN $12::bytea IS NULL THEN pdf_stored_at ELSE $10::timestamptz END WHERE id=$1`,[job.id,status,normalized.invoice_id,normalized.invoice_status,normalized.invoice_number||null,normalized.nav_status||null,seal(normalized),review,code,clock(),new Date(clock().getTime()+(pdfError?60000:normalized.nav_status==='DONE'?24*3600000:5*60000)),pdf?encrypt(pdf):null,pdf?crypto.createHash('sha256').update(pdf).digest('hex'):null]);
   if(safe){
    const schema=sourceInfo(job.source),hasPdf=!!pdf||!!job.pdf_ciphertext;
    await c.query(`UPDATE ${schema.invoices} SET status=CASE WHEN status='pending' THEN 'issued' ELSE status END,invoice_number=COALESCE(invoice_number,$2),invoice_url=CASE WHEN $3::text IS NULL THEN invoice_url ELSE COALESCE(invoice_url,$3) END,issued_at=COALESCE(issued_at,$4) WHERE id=$1`,[invoice.id,normalized.invoice_number,hasPdf?privateUrl(job.source,invoice.id):null,clock()]);
   }
   await event(c,'invoice_state_verified',{job,details:{status,invoice_status:normalized.invoice_status,nav_status:normalized.nav_status||null,pdf_available:!!pdf||!!job.pdf_ciphertext,error_code:code}});
  });
 }
 async function assertManualAllowed(c,source,invoiceId,action){
  sourceInfo(source);const job=(await c.query('SELECT * FROM provider_invoice_jobs WHERE source=$1 AND invoice_id=$2 FOR UPDATE',[source,invoiceId])).rows[0];if(!job)return;
  if(action==='credited'){
   if(activeClaim(job)||job.status==='sending'||job.status==='uncertain')throw fail('INVOICE_AUTOMATION_BUSY','A számla állapotának ellenőrzése folyamatban van. Próbáld újra később.');
   return;
  }
  if(action!=='issued')throw fail('INVALID_INVOICE','Érvénytelen számlázási művelet.');
  if(job.status==='manual')return;
  if(!manualSafe(job))throw fail('INVOICE_AUTOMATION_LOCKED','Ehhez a fizetéshez az eCÉG-ben már létrejöhetett bizonylat. Előbb a meglévő számla állapotát ellenőrizd; ne állíts ki új számlát.');
  await c.query("UPDATE provider_invoice_jobs SET status='manual',manualized_at=$2,manual_actor='manual-admin',claim_id=NULL,claim_until=NULL,updated_at=$2 WHERE id=$1",[job.id,clock()]);await event(c,'invoice_manual_takeover',{job,actor:'admin'});
 }
 function project(job,source,invoiceId,{admin=false}={}){
  if(!job)return null;
  const canRefresh=!!job.provider_invoice_id&&bindingMatches(job)&&!!config.configured&&!activeClaim(job)&&job.status!=='manual';
  const hasPdf=job.has_pdf??!!job.pdf_ciphertext,downloadable=(hasPdf&&job.invoice_status==='issued'&&(!job.review_required||admin)&&job.status!=='manual')||(admin&&job.invoice_status==='draft'&&job.provider_invoice_id&&bindingMatches(job)&&config.configured);
  return {job_id:job.id,status:job.status,nav_status:job.nav_status||null,error_code:job.last_error_code||null,needs_attention:admin&&(['REJECTED','UNKNOWN'].includes(job.nav_status)||['manual_attention','blocked','uncertain','draft'].includes(job.status)),can_retry:admin&&retryPossible(job),can_refresh:admin&&canRefresh,can_record_manual:admin&&(job.status==='manual'||manualSafe(job)),can_record_credit:admin&&!activeClaim(job)&&!['sending','uncertain'].includes(job.status),can_link:admin&&(job.has_request??!!job.request_ciphertext)&&job.attempts>0&&!job.provider_invoice_id&&job.status!=='manual'&&!activeClaim(job)&&bindingMatches(job)&&!!config.configured,can_accept_review:admin&&job.review_required&&job.invoice_status==='issued'&&!!job.invoice_number&&hasPdf&&!activeClaim(job),pdf_url:downloadable?privateUrl(source,invoiceId,{admin}):null,last_checked_at:job.checked_at||null,...(admin?{external_id:job.external_id}: {})};
 }
 async function decorateInvoices(source,rows,{admin=false}={}){
  sourceInfo(source);if(!Array.isArray(rows)||!rows.length)return rows;
  const ids=[...new Set(rows.map(row=>row.invoice_id||row.id).filter(id=>UUID.test(String(id||''))))];if(!ids.length)return rows;
  const jobs=(await pool.query('SELECT '+projectionColumns+' FROM provider_invoice_jobs WHERE source=$1 AND invoice_id=ANY($2::uuid[])',[source,ids])).rows,map=new Map(jobs.map(j=>[j.invoice_id,j]));
  return rows.map(row=>{const id=row.invoice_id||row.id,job=map.get(id);return {...row,automation:project(job,source,id,{admin}),...(job?.invoice_status==='issued'&&job.has_pdf&&!job.review_required?{invoice_url:privateUrl(source,id,{admin})}:{})};});
 }
 async function getProjection(source,id,{admin=false}={}){sourceInfo(source);const job=(await pool.query('SELECT '+projectionColumns+' FROM provider_invoice_jobs WHERE source=$1 AND invoice_id=$2',[source,id])).rows[0];return project(job,source,id,{admin});}
 async function overview(){
  const rows=(await pool.query('SELECT '+projectionColumns+' FROM provider_invoice_jobs ORDER BY updated_at DESC LIMIT 100')).rows;
  const counts=Object.fromEntries(JOB_STATES.map(state=>[state,0]));for(const row of (await pool.query('SELECT status,count(*)::int AS n FROM provider_invoice_jobs GROUP BY status')).rows)counts[row.status]=row.n;
  counts.nav_attention=(await pool.query("SELECT count(*)::int AS n FROM provider_invoice_jobs WHERE nav_status IN ('REJECTED','UNKNOWN')")).rows[0].n;
  return {configuration:configuration(),activation:activationOf(await rollout()),counts,items:rows.map(row=>({source:row.source,invoice_id:row.invoice_id,payment_id:row.payment_id,...project(row,row.source,row.invoice_id,{admin:true})}))};
 }
 async function refreshJob(id,actor='admin'){await processJob(id,{manual:true,refreshOnly:true});await event(pool,'invoice_refresh_requested',{job:(await pool.query('SELECT * FROM provider_invoice_jobs WHERE id=$1',[id])).rows[0],actor});const row=(await pool.query('SELECT * FROM provider_invoice_jobs WHERE id=$1',[id])).rows[0];return {ok:true,automation:project(row,row.source,row.invoice_id,{admin:true})};}
 async function retryJob(id,actor='admin'){
  if(!UUID.test(String(id||'')))throw fail('INVOICE_JOB_NOT_FOUND','A számlázási feladat nem található.',404);const row=(await pool.query('SELECT * FROM provider_invoice_jobs WHERE id=$1',[id])).rows[0];if(!row)throw fail('INVOICE_JOB_NOT_FOUND','A számlázási feladat nem található.',404);
  if(!retryPossible(row))throw fail('INVOICE_RETRY_BLOCKED','Ez a bizonylat nem küldhető be újra automatikusan. Ellenőrizd a meglévő számlát és a jelzett okot.');
  await event(pool,'invoice_retry_requested',{job:row,actor});await processJob(id,{manual:true});const current=(await pool.query('SELECT * FROM provider_invoice_jobs WHERE id=$1',[id])).rows[0];return {ok:true,automation:project(current,row.source,row.invoice_id,{admin:true})};
 }
 async function acceptReviewedInvoice(id,body,actor){
  if(body?.confirmed!==true||typeof body.reason!=='string'||Array.from(body.reason.trim()).length<10||Array.from(body.reason).length>2000)throw fail('INVOICE_REVIEW_REQUIRED','Az eCÉG-ben ellenőrzött számla elfogadásához indoklás és kifejezett megerősítés kell.');
  await tx(async c=>{const {job,invoice}=await jobLock(c,id);if(!job.review_required||job.invoice_status!=='issued'||!job.invoice_number||!job.pdf_ciphertext||activeClaim(job)||invoice.invoice_number&&invoice.invoice_number!==job.invoice_number)throw fail('INVOICE_REVIEW_UNAVAILABLE','Csak ellenőrzött, már kiállított és letölthető számla fogadható el.');const schema=sourceInfo(job.source);
   await c.query("UPDATE provider_invoice_jobs SET review_required=false,review_accepted_at=$2,review_accepted_by=$3,status='issued',last_error_code=NULL,updated_at=$2 WHERE id=$1",[id,clock(),actor]);
   await c.query(`UPDATE ${schema.invoices} SET status=CASE WHEN status='pending' THEN 'issued' ELSE status END,invoice_number=COALESCE(invoice_number,$2),invoice_url=COALESCE(invoice_url,$3),issued_at=COALESCE(issued_at,$4) WHERE id=$1`,[invoice.id,job.invoice_number,privateUrl(job.source,invoice.id),clock()]);await event(c,'invoice_review_accepted',{job,actor,details:{reason:body.reason.trim()}});
  });return {ok:true};
 }
 async function linkJob(id,body,actor='admin'){
  const providerId=body?.provider_invoice_id,reason=body?.reason;
  if(!remoteIdValid(providerId)||typeof reason!=='string'||Array.from(reason.trim()).length<10||Array.from(reason).length>2000)throw fail('INVOICE_LINK_INVALID','A megtalált eCÉG-bizonylat 32 karakteres azonosítója és érdemi indoklás szükséges.');
  await verifiedConnection({fresh:true});
  const claim=await tx(async c=>{const {job}=await jobLock(c,id);if(!bindingMatches(job)||!job.request_ciphertext||job.attempts<1||job.provider_invoice_id||job.status==='manual'||activeClaim(job))throw fail('INVOICE_LINK_BLOCKED','Ehhez a feladathoz most nem kapcsolható kézzel talált bizonylat.');const claimId=crypto.randomUUID();await c.query('UPDATE provider_invoice_jobs SET claim_id=$2,claim_until=$3 WHERE id=$1',[id,claimId,new Date(clock().getTime()+90000)]);return {job,claimId};});
  let normalized,error;
  try{const raw=await callGateway(()=>client.getInvoice(providerId));normalized=normalizeInvoice(raw,{...expectedInvoice(claim.job),invoiceId:providerId});if(normalized.connection_mode!=='final'||normalized.environment!=='live')throw fail('ECEG_CONNECTION_MISMATCH','A számlázási kapcsolat eltér.');}catch(caught){error=caught;}
  await tx(async c=>{const {job}=await jobLock(c,id);if(job.claim_id!==claim.claimId)throw fail('INVOICE_CLAIM_CHANGED','A feladat időközben változott.');
   if(error){await c.query('UPDATE provider_invoice_jobs SET claim_id=NULL,claim_until=NULL,last_error_code=$2,last_error_at=$3 WHERE id=$1',[id,safeCode(error.code),clock()]);await event(c,'invoice_link_rejected',{job,actor,details:{error_code:safeCode(error.code)}});return;}
   await c.query("UPDATE provider_invoice_jobs SET provider_invoice_id=$2,invoice_status=$3,invoice_number=$4,nav_status=$5,response_ciphertext=$6,review_required=true,status=CASE WHEN $3='draft' THEN 'draft' ELSE 'manual_attention' END,last_error_code='ECEG_LINK_REVIEW_REQUIRED',claim_id=NULL,claim_until=NULL,next_attempt_at=$7,updated_at=$7 WHERE id=$1",[id,normalized.invoice_id,normalized.invoice_status,normalized.invoice_number||null,normalized.nav_status||null,seal(normalized),clock()]);
   await event(c,'invoice_linked_for_review',{job,actor,details:{reason:reason.trim()}});
  });
  if(error)throw fail('INVOICE_LINK_VERIFICATION_FAILED','A megadott bizonylat nem volt hitelesen összerendelhető a mentett megrendeléssel.');
  await processJob(id,{manual:true,refreshOnly:true});const current=(await pool.query('SELECT '+projectionColumns+' FROM provider_invoice_jobs WHERE id=$1',[id])).rows[0];return {ok:true,automation:project(current,current.source,current.invoice_id,{admin:true})};
 }
 async function getPdf(source,id,accountId=null,{admin=false}={}){
  const invoice=await sourceInvoice(pool,source,id);if(!invoice||!admin&&String(invoice.account_id)!==String(accountId))throw fail('INVOICE_NOT_FOUND','A számla nem található.',404);
  let job=(await pool.query('SELECT * FROM provider_invoice_jobs WHERE source=$1 AND invoice_id=$2',[source,id])).rows[0];
  if(!job?.provider_invoice_id||!['draft','issued'].includes(job.invoice_status)||!admin&&(job.invoice_status!=='issued'||job.review_required))throw fail('INVOICE_PDF_UNAVAILABLE','A végleges számla még nem tölthető le.',409);
  if(!job.pdf_ciphertext){await processJob(job.id,{manual:true,refreshOnly:true});job=(await pool.query('SELECT * FROM provider_invoice_jobs WHERE id=$1',[job.id])).rows[0];}
  if(!job.pdf_ciphertext&&admin&&job.invoice_status==='draft'&&bindingMatches(job)){
   await verifiedConnection();const response=await callGateway(()=>client.downloadPdf(job.provider_invoice_id));if(response.mime_type!=='application/pdf'||!Buffer.isBuffer(response.data)||response.data.length>PDF_LIMIT||response.data.subarray(0,5).toString('ascii')!=='%PDF-')throw fail('ECEG_INVALID_PDF','A számlafájl ellenőrzése sikertelen.',502);return {data:response.data,mime_type:'application/pdf',filename:'szamla-tervezet-'+id+'.pdf'};
  }
  if(!job.pdf_ciphertext||!admin&&(job.review_required||job.invoice_status!=='issued'))throw fail('INVOICE_PDF_UNAVAILABLE','A számla PDF-je átmenetileg nem érhető el.',503);
  const data=decrypt(job.pdf_ciphertext);if(data.length>PDF_LIMIT||data.subarray(0,5).toString('ascii')!=='%PDF-'||crypto.createHash('sha256').update(data).digest('hex')!==job.pdf_sha256)throw fail('INVOICE_PDF_INTEGRITY','A tárolt számla ellenőrzése sikertelen.',503);
  return {data,mime_type:'application/pdf',filename:'szamla-'+id+'.pdf'};
 }
 async function runWorker(){
  if(busy||!dbState.ready)return;busy=true;
  try{
   await discover();
   const jobs=(await pool.query("SELECT id FROM provider_invoice_jobs WHERE (status IN ('queued','sending','uncertain') OR (provider_invoice_id IS NOT NULL AND status IN ('draft','issued','manual_attention'))) AND next_attempt_at<=$1 AND (claim_until IS NULL OR claim_until<=$1) ORDER BY next_attempt_at,created_at LIMIT 20",[clock()])).rows;
   for(const job of jobs)try{await processJob(job.id);}catch(error){console.error('[provider-invoicing]',safeCode(error.code));}
  }catch(error){console.error('[provider-invoicing]',safeCode(error.code));}finally{busy=false;}
 }
 function wrap(fn,{write=false}={}){return async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
  if(!dbState.ready)return res.status(503).json({code:'INVOICING_UNAVAILABLE',error:'A számlázás átmenetileg nem érhető el.'});
  try{if(write)accounts.protect(req);await fn(req,res);}catch(error){const known=error.httpStatus>=400&&error.httpStatus<500;res.status(known?error.httpStatus:503).json({ok:false,code:safeCode(error.code),error:known?error.message:'A számlázási művelet nem fejezhető be. A rögzített bizonylatot megőriztük; ne készíts másik számlát ugyanarra a fizetésre.'});if(!known)console.error('[provider-invoicing]',safeCode(error.code));}
 };}
 function register(app){
  const base='/api/admin/provider-invoicing';
  app.get(base,auth,wrap(async(_req,res)=>res.json(await overview())));
  app.post(base+'/connection/check',auth,wrap(async(_req,res)=>res.json(await checkConnection()),{write:true}));
  app.post(base+'/activate',auth,wrap(async(req,res)=>res.json(await activate(req.body,req.user.email)),{write:true}));
  app.post(base+'/deactivate',auth,wrap(async(req,res)=>res.json(await deactivate(req.user.email)),{write:true}));
  app.post(base+'/jobs/:id/refresh',auth,wrap(async(req,res)=>res.json(await refreshJob(req.params.id,req.user.email)),{write:true}));
  app.post(base+'/jobs/:id/retry',auth,wrap(async(req,res)=>res.json(await retryJob(req.params.id,req.user.email)),{write:true}));
  app.post(base+'/jobs/:id/link',auth,wrap(async(req,res)=>res.json(await linkJob(req.params.id,req.body,req.user.email)),{write:true}));
  app.post(base+'/jobs/:id/accept',auth,wrap(async(req,res)=>res.json(await acceptReviewedInvoice(req.params.id,req.body,req.user.email)),{write:true}));
  const pdfResponse=(res,pdf)=>res.set({'X-Content-Type-Options':'nosniff','Content-Disposition':'attachment; filename="'+pdf.filename+'"','Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"sandbox; default-src 'none'"}).type(pdf.mime_type).send(pdf.data);
  app.get('/api/provider/invoices/:source/:id/pdf',accounts.requireAccount,wrap(async(req,res)=>pdfResponse(res,await getPdf(req.params.source,req.params.id,req.providerUser.id))));
  app.get('/api/admin/provider-invoices/:source/:id/pdf',auth,wrap(async(req,res)=>pdfResponse(res,await getPdf(req.params.source,req.params.id,null,{admin:true}))));
 }
 return {register,start(){if(timer)return;timer=setInterval(()=>{void runWorker();},60000);timer.unref?.();setImmediate(()=>{void runWorker();});},stop(){if(timer)clearInterval(timer);timer=null;},runWorker,overview,configuration,checkConnection,activate,deactivate,refreshJob,retryJob,linkJob,acceptReviewedInvoice,assertManualAllowed,decorateInvoices,getProjection,getPdf,
  _test:{discover,processJob,seal,unseal,config,digest}};
}
module.exports={createProviderInvoicingService,SOURCES,JOB_STATES,PDF_LIMIT};
