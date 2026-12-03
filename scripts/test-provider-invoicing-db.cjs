'use strict';

// Real, disposable PostgreSQL + actual auth/CSRF middleware; eCÉG is memory-only.
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const cookieParser=require('cookie-parser');
const {createFixture,BILLING}=require('./test-provider-publications-fixture.cjs');
const {createProviderInvoicingService}=require('../lib/provider-invoicing.cjs');
const {createProviderSubscriptionService}=require('../lib/provider-subscriptions.cjs');
const {ecegConfig}=require('../lib/eceg-invoices.cjs');
const operator=require('../lib/operator.cjs');
const PDF=Buffer.from('%PDF-1.4\nSynthetic invoice fixture only.\n%%EOF');
const TERMS=operator.legalName+' '+operator.taxNumber+' Havi megjelenés előre fizetve.';

function fakeEceg(env){
 const config=ecegConfig(env),calls=[],records=new Map(),gets=[];let next=null,gate=null;
 return {config,calls,records,gets,pdfCalls:0,connectionCalls:0,next(fn){next=fn;},hold(){let release,entered;const started=new Promise(resolve=>entered=resolve),waiting=new Promise(resolve=>release=resolve);gate={entered,waiting};return {started,release};},
  async connection(){this.connectionCalls++;return {companyId:config.companyId,environment:'live',mode:'final'};},
  async createInvoice(payload){
   calls.push(structuredClone(payload));let record=records.get(payload.external_id);
   if(record)assert.deepEqual(payload,record.payload,'The same external ID must use an identical immutable request');
   else {const net=Number(payload.invoice.lines[0].price);record={payload:structuredClone(payload),raw:{ok:true,company:{id:config.companyId},connection:{environment:'live',mode:'final'},invoice:{id:crypto.randomBytes(16).toString('hex'),external_id:payload.external_id,status:'issued',number:'TK-TEST-'+(records.size+1),currency:'HUF',totals:{net,vat:net*.27,gross:net*1.27},nav_status:'QUEUED'}}};records.set(payload.external_id,record);}
   if(gate){const waiting=gate;gate=null;waiting.entered();await waiting.waiting;}
   if(next){const fn=next;next=null;return fn(record);}
   return structuredClone(record.raw);
  },
  async getInvoice(id){gets.push(id);const record=[...records.values()].find(x=>x.raw.invoice.id===id);if(!record)throw Object.assign(new Error('ECEG_HTTP_404'),{code:'ECEG_HTTP_404'});return structuredClone(record.raw);},
  async downloadPdf(id){assert([...records.values()].some(x=>x.raw.invoice.id===id));this.pdfCalls++;return {data:Buffer.from(PDF),mime_type:'application/pdf'};}
 };
}

test('Common eCÉG invoicing: durable PostgreSQL worker, original ledgers and private HTTP access',{timeout:120000},async t=>{
 const f=await createFixture({at:'2027-01-15T10:00:00Z'});t.after(()=>f.close());
 await f.db.query(fs.readFileSync(path.join(f.root,'migrations/026_provider_invoicing.sql'),'utf8'));
 const env={ECEG_API_KEY:'eceg_invoice_'+crypto.randomBytes(32).toString('hex'),ECEG_COMPANY_ID:'1',ECEG_INVOICING_ENABLED:'1'},gateway=fakeEceg(env),secret=crypto.randomBytes(32).toString('hex');
 const sub=createProviderSubscriptionService({pool:f.db,dbState:{ready:true},accounts:f.accounts,auth:()=>{},mailer:{ready:async()=>false},secret:crypto.randomBytes(32).toString('hex'),baseUrl:f.base,env:f.env,gateway:f.gateway,now:f.now});
 const auth=(req,res,next)=>{if(req.get('X-Test-Admin')!=='yes')return res.status(401).json({code:'ADMIN_REQUIRED'});req.user={email:'test-invoice-admin@example.test',role:'admin'};next();};
 const serviceOptions={pool:f.db,dbState:{ready:true},accounts:f.accounts,auth,secret,env,gateway,now:f.now,billingReaders:{subscription:(id,c)=>sub.invoiceBilling(id,c),publication:(id,c)=>f.service.invoiceBilling(id,c)}};
 const service=createProviderInvoicingService(serviceOptions);t.after(()=>service.stop());
 const app=express();app.use(express.json());app.use(cookieParser());service.register(app);
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(()=>new Promise(resolve=>server.close(resolve)));const base='http://127.0.0.1:'+server.address().port;
 const advance=ms=>f.setNow(new Date(f.now().getTime()+ms));
 const job=async invoiceId=>(await f.db.query('SELECT * FROM provider_invoice_jobs WHERE invoice_id=$1',[invoiceId])).rows[0];
 const original=async item=>(await f.db.query('SELECT * FROM '+(item.source==='subscription'?'provider_subscription_invoices':'provider_publication_invoices')+' WHERE id=$1',[item.invoiceId])).rows[0];
 const customer=await f.seedAccount('invoice-owner'),foreign=await f.seedAccount('invoice-foreign');
 async function request(route,{method='GET',data,owner=customer,admin=false,csrf=true,origin=base}={}){
  const browser=admin?f.admin:owner?.client,session=browser?await browser.bootstrap():null;
  const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',Origin:origin,...(browser?{Cookie:Object.entries(browser.jar).map(([k,v])=>k+'='+v).join('; ')}:{}),...(csrf&&session?.body?.csrf_token?{'X-Account-CSRF':session.body.csrf_token}:{}),...(admin?{'X-Test-Admin':'yes'}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});
  const type=response.headers.get('content-type')||'';return {status:response.status,headers:response.headers,body:type.includes('application/json')?await response.json():Buffer.from(await response.arrayBuffer())};
 }
 async function activate(s=service){const checked=await s.checkConnection();return s.activate({review_token:checked.review_token},'test-admin@example.test');}
 let seedSequence=0;
 async function seed({source='subscription',at=f.now(),created=at,applied=at,environment='production',manual=false,terms=TERMS,refund=0,kind='initial'}={}){
  const paymentId=crypto.randomUUID(),invoiceId=crypto.randomUUID(),stamp=new Date(new Date(at).getTime()+seedSequence++),start=stamp,end=new Date(stamp.getTime()+31*86400000),billing={...BILLING,billing_email:customer.email};
  if(source==='subscription'){
   let s=(await f.db.query('SELECT id FROM provider_subscriptions WHERE listing_id=$1 AND environment=$2',[customer.listing.id,environment])).rows[0];if(!s)s=(await f.db.query("INSERT INTO provider_subscriptions(id,account_id,listing_id,environment,status,auto_renew,paid_until) VALUES($1,$2,$3,$4,'active',false,$5) RETURNING id",[crypto.randomUUID(),customer.id,customer.listing.id,environment,end])).rows[0];
   await f.db.query(`INSERT INTO provider_subscription_payments(id,subscription_id,account_id,listing_id,environment,kind,status,payment_request_id,idempotency_key,merchant_fingerprint,request_ciphertext,barion_payment_id,barion_transaction_id,consent_version,consent_at,terms_snapshot,period_start,period_end,created_at,applied_at,completed_at,refund_amount)
    VALUES($1,$2,$3,$4,$5,$6,$7,$1,$8,'fixture-merchant',$9,$10,$11,'fixture',$12,$13,$12,$14,$15,$16,$16,$17)`,[paymentId,s.id,customer.id,customer.listing.id,environment,kind,refund>=6350?'refunded':'succeeded',crypto.randomUUID(),sub._test.seal({fixture:true}),crypto.randomUUID(),crypto.randomUUID(),stamp,terms,end,created,applied,refund]);
   await f.db.query(`INSERT INTO provider_subscription_invoices(id,payment_id,billing_ciphertext,net,vat,gross,currency,created_at,status,invoice_number,invoice_url) VALUES($1,$2,$3,5000,1350,6350,'HUF',$4,$5,$6,$7)`,[invoiceId,paymentId,sub._test.seal(billing),stamp,manual?'issued':refund?'credit_required':'pending',manual?'MANUAL-OLD':null,manual?'https://issuer.example.test/old.pdf':null]);
  }else{
   const publicationId=crypto.randomUUID(),revision=crypto.randomUUID();await f.db.query("INSERT INTO provider_publications(id,account_id,listing_id,title,body,status,revision,approved_revision,approved_snapshot,paid_revision,paid_at) VALUES($1,$2,$3,'Szintetikus cikk',$4,'paid',$5,$5,'{}'::jsonb,$5,$6)",[publicationId,customer.id,customer.listing.id,'Szintetikus kézirat, kizárólag izolált számlázási teszt céljából.',revision,stamp]);
   await f.db.query(`INSERT INTO provider_publication_payments(id,publication_id,account_id,listing_id,revision,content_snapshot,environment,status,payment_request_id,idempotency_key,merchant_fingerprint,request_ciphertext,billing_ciphertext,terms_version,terms_snapshot,consents,consent_at,barion_payment_id,barion_transaction_id,created_at,applied_at,completed_at,refund_amount)
    VALUES($1,$2,$3,$4,$5,'{}'::jsonb,$6,'succeeded',$1,$7,'fixture-merchant',$8,$9,'fixture',$10,'{}'::jsonb,$11,$12,$13,$14,$15,$15,$16)`,[paymentId,publicationId,customer.id,customer.listing.id,revision,environment,crypto.randomUUID(),f.service._test.seal({fixture:true}),f.service._test.seal(billing),terms,stamp,crypto.randomUUID(),crypto.randomUUID(),created,applied,refund]);
   await f.db.query("INSERT INTO provider_publication_invoices(id,payment_id,billing_ciphertext,net,vat,gross,currency,created_at) VALUES($1,$2,$3,10000,2700,12700,'HUF',$4)",[invoiceId,paymentId,f.service._test.seal(billing),stamp]);
  }
  return {source,invoiceId,paymentId};
 }
 async function discover(item){await service._test.discover();const j=await job(item.invoiceId);assert(j);return j;}
 async function manualMark(item,number='MANUAL-TEST'){
  const c=await f.db.connect();try{await c.query('BEGIN');const table=item.source==='subscription'?'provider_subscription_invoices':'provider_publication_invoices';await c.query('SELECT id FROM '+table+' WHERE id=$1 FOR UPDATE',[item.invoiceId]);await service.assertManualAllowed(c,item.source,item.invoiceId,'issued');await c.query("UPDATE "+table+" SET status='issued',invoice_number=$2,invoice_url='https://issuer.example.test/manual.pdf' WHERE id=$1",[item.invoiceId,number]);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 }

 await t.test('Activation requires reviewed live connection, admin auth, CSRF and same origin',async()=>{
  assert.equal((await request('/api/admin/provider-invoicing',{owner:null})).status,401);
  for(const options of [{csrf:false},{origin:'https://foreign.example'}])assert.equal((await request('/api/admin/provider-invoicing/connection/check',{admin:true,method:'POST',data:{},...options})).status,403);
  const fresh=(await request('/api/admin/provider-invoicing',{admin:true}));assert.equal(fresh.status,200);assert.equal(fresh.body.activation.active,false);assert.equal(gateway.calls.length,0);
  assert.equal((await request('/api/admin/provider-invoicing/activate',{admin:true,method:'POST',data:{review_token:'forged'}})).status,409);
  const before=await seed({at:new Date(f.now().getTime()-10000)});t.beforeInvoice=before;
  await activate();assert.equal((await service.overview()).activation.active,true);assert.equal(gateway.calls.length,0);
 });
 await t.test('Only future-created verified production payments enter; history, in-flight cutover and manual invoices remain untouched',async()=>{
  const cutover=f.now();advance(1000);
  const pendingAtCutover=await seed({created:new Date(cutover.getTime()-1)}),manual=await seed({manual:true}),sandbox=await seed({environment:'sandbox'});
  await service._test.discover();for(const item of [t.beforeInvoice,pendingAtCutover,manual,sandbox])assert.equal(await job(item.invoiceId),undefined);
  assert.equal((await original(manual)).invoice_number,'MANUAL-OLD');assert.equal(gateway.calls.length,0);
  const oldContract=await seed({terms:'Proptech Digital Kft. korábbi szerződés',kind:'renewal'}),oldJob=await discover(oldContract);assert.equal(oldJob.status,'manual_attention');assert.equal(oldJob.last_error_code,'INVOICE_OPERATOR_REVIEW');await service._test.processJob(oldJob.id,{manual:true});assert.equal(gateway.calls.length,0);
 });
 let firstIssued;
 await t.test('Concurrent workers create one immutable subscription invoice with exact amount, period and cached private PDF',async()=>{
  advance(1000);firstIssued=await seed();const service2=createProviderInvoicingService(serviceOptions);t.after(()=>service2.stop());
  await Promise.all([service._test.discover(),service2._test.discover()]);const j=await job(firstIssued.invoiceId),before=gateway.calls.length;
  await Promise.all([service._test.processJob(j.id),service2._test.processJob(j.id),service._test.processJob(j.id)]);
  const current=await job(firstIssued.invoiceId);assert.equal(current.status,'issued');assert.equal(gateway.calls.length-before,1);assert.equal(gateway.records.size,1);
  const requestBody=gateway.calls.at(-1);assert.equal(requestBody.external_id,'MENTAL-SUB-'+firstIssued.paymentId);assert.equal(requestBody.invoice.lines[0].price,'5000');assert.equal(requestBody.invoice.lines[0].quantity,'1');assert.equal(requestBody.invoice.lines[0].vat_code,'27');assert.match(requestBody.invoice.note,/Elszámolási időszak/);assert.equal(requestBody.invoice.buyer.status,'DOMESTIC');assert.equal(requestBody.invoice.buyer.tax,BILLING.billing_tax_number);
  assert(!current.request_ciphertext.includes(BILLING.billing_name));assert.deepEqual(service._test.unseal(current.request_ciphertext),requestBody);assert(!current.pdf_ciphertext.equals(PDF));
  const stored=await original(firstIssued);assert.equal(stored.status,'issued');assert.match(stored.invoice_number,/^TK-TEST-/);assert.equal(stored.invoice_url,'/api/provider/invoices/subscription/'+firstIssued.invoiceId+'/pdf');
  const projected=(await service.decorateInvoices('subscription',[{invoice_id:firstIssued.invoiceId,id:firstIssued.paymentId}],{admin:false}))[0];assert(projected.automation.pdf_url);assert(!Object.hasOwn(projected.automation,'external_id'));for(const name of ['key_fingerprint','request_ciphertext','provider_invoice_id','billing_ciphertext'])assert(!JSON.stringify(projected).includes(name));
  const path='/api/provider/invoices/subscription/'+firstIssued.invoiceId+'/pdf';assert.equal((await request(path,{owner:null})).status,401);assert.equal((await request(path,{owner:foreign})).status,404);const pdf=await request(path);assert.equal(pdf.status,200);assert(pdf.body.equals(PDF));assert.match(pdf.headers.get('cache-control'),/private, no-store/);assert.match(pdf.headers.get('content-disposition'),/^attachment;/);
  const reads=gateway.pdfCalls;await request(path);assert.equal(gateway.pdfCalls,reads,'Repeat PDF uses immutable encrypted cache');
 });
 await t.test('A lost POST response replays exactly the same external ID and invoice body',async()=>{
  advance(1000);const item=await seed(),j=await discover(item);gateway.next(()=>{throw Object.assign(new Error('lost'),{code:'ECEG_NETWORK',uncertain:true,retryable:true});});await service._test.processJob(j.id);assert.equal((await job(item.invoiceId)).status,'uncertain');const first=gateway.calls.at(-1);
  await f.db.query('UPDATE provider_subscription_invoices SET billing_ciphertext=$2 WHERE id=$1',[item.invoiceId,sub._test.seal({...BILLING,billing_name:'Changed later, never replayed'})]);
  advance(61000);await service.retryJob(j.id,'test-admin');assert.deepEqual(gateway.calls.at(-1),first);assert.equal((await job(item.invoiceId)).status,'issued');assert.equal([...gateway.records.values()].filter(r=>r.payload.external_id===first.external_id).length,1);
 });
 await t.test('Unsent manual fallback wins atomically; in-flight or issued automation cannot be overwritten',async()=>{
  advance(1000);const unsent=await seed(),queued=await discover(unsent);await manualMark(unsent);const before=gateway.calls.length;await service._test.processJob(queued.id);assert.equal(gateway.calls.length,before);assert.equal((await job(unsent.invoiceId)).status,'manual');
  advance(1000);const inFlight=await seed(),j=await discover(inFlight),gate=gateway.hold();const operation=service._test.processJob(j.id);await gate.started;await assert.rejects(manualMark(inFlight),{code:'INVOICE_AUTOMATION_LOCKED'});gate.release();await operation;await assert.rejects(manualMark(inFlight),{code:'INVOICE_AUTOMATION_LOCKED'});
  assert.match((await original(inFlight)).invoice_number,/^TK-TEST-/);
 });
 await t.test('Publication prepayment remains an explicit manual task and can safely hand over to manual invoicing',async()=>{
  advance(1000);const item=await seed({source:'publication'}),j=await discover(item),before=gateway.calls.length;assert.equal(j.last_error_code,'PUBLICATION_ADVANCE_UNSUPPORTED');assert.equal(j.status,'manual_attention');await service._test.processJob(j.id,{manual:true});assert.equal(gateway.calls.length,before);assert.equal((await original(item)).status,'pending');
  await manualMark(item,'PUBLICATION-ADVANCE-MANUAL');assert.equal((await job(item.invoiceId)).status,'manual');assert.equal((await original(item)).invoice_number,'PUBLICATION-ADVANCE-MANUAL');
 });
 await t.test('Refund races preserve credit-required and credited records without another issue or API credit request',async()=>{
  advance(1000);const item=await seed(),j=await discover(item),gate=gateway.hold();const operation=service._test.processJob(j.id);await gate.started;
  await f.db.query("UPDATE provider_subscription_payments SET refund_amount=100,error_code='PARTIAL_REFUND_REVIEW' WHERE id=$1",[item.paymentId]);await f.db.query("UPDATE provider_subscription_invoices SET status='credit_required' WHERE id=$1",[item.invoiceId]);gate.release();await operation;
  const issued=await original(item);assert.equal(issued.status,'credit_required');assert.match(issued.invoice_number,/^TK-TEST-/);const before=gateway.calls.length;
  await f.db.query("UPDATE provider_subscription_invoices SET status='credited',credit_note_number='MANUAL-CR-1',credit_note_url='https://issuer.example.test/credit.pdf' WHERE id=$1",[item.invoiceId]);await service.refreshJob(j.id);const after=await original(item);assert.equal(after.status,'credited');assert.equal(after.invoice_number,issued.invoice_number);assert.equal(after.credit_note_number,'MANUAL-CR-1');assert.equal(gateway.calls.length,before);
  advance(1000);const prior=await seed({refund:6350}),held=await discover(prior);assert.equal(held.last_error_code,'REFUND_REQUIRES_MANUAL_INVOICE');await service._test.processJob(held.id,{manual:true});assert.equal(gateway.calls.length,before);
 });
 await t.test('NAV rejection requires attention but keeps the already issued document and customer PDF',async()=>{
  const j=await job(firstIssued.invoiceId),record=gateway.records.get(j.external_id),before=gateway.calls.length;record.raw.invoice.nav_status='REJECTED';await service.refreshJob(j.id);
  const p=await service.getProjection('subscription',firstIssued.invoiceId,{admin:true});assert.equal(p.status,'issued');assert.equal(p.nav_status,'REJECTED');assert.equal(p.needs_attention,true);assert.equal(p.error_code,'ECEG_NAV_REJECTED');assert(p.pdf_url);assert.equal((await original(firstIssued)).status,'issued');assert.equal((await request('/api/provider/invoices/subscription/'+firstIssued.invoiceId+'/pdf')).status,200);
  record.raw.invoice.nav_status='DONE';await service.refreshJob(j.id);assert.equal((await job(firstIssued.invoiceId)).nav_status,'DONE');assert.equal(gateway.calls.length,before);
 });
 await t.test('Unexpected drafts and semantically invalid known IDs retain a human review lock',async()=>{
  advance(1000);const item=await seed(),j=await discover(item);gateway.next(record=>{record.raw.invoice.status='draft';delete record.raw.invoice.number;return structuredClone(record.raw);});await service._test.processJob(j.id);
  const draft=await job(item.invoiceId);assert.equal(draft.status,'draft');assert.equal(draft.review_required,true);const adminProjection=await service.getProjection('subscription',item.invoiceId,{admin:true});assert(adminProjection.pdf_url);assert.equal((await service.getProjection('subscription',item.invoiceId)).pdf_url,null);assert.equal((await request(adminProjection.pdf_url,{admin:true})).status,200);
  const record=gateway.records.get(draft.external_id);record.raw.invoice.status='issued';record.raw.invoice.number='TK-DRAFT-FINAL';await service.refreshJob(j.id);assert.equal((await original(item)).invoice_number,null);assert.equal((await request('/api/provider/invoices/subscription/'+item.invoiceId+'/pdf')).status,409);
  const review=await service.getProjection('subscription',item.invoiceId,{admin:true});assert.equal(review.can_accept_review,true);const accepted=await request('/api/admin/provider-invoicing/jobs/'+j.id+'/accept',{admin:true,method:'POST',data:{confirmed:true,reason:'A vevőt és a tételsort a PDF-ben ellenőriztem.'}});assert.equal(accepted.status,200);assert.equal((await original(item)).invoice_number,'TK-DRAFT-FINAL');assert.equal((await request('/api/provider/invoices/subscription/'+item.invoiceId+'/pdf')).status,200);
  advance(1000);const mismatch=await seed(),bad=await discover(mismatch);gateway.next(record=>{const raw=structuredClone(record.raw);raw.invoice.totals.gross=1;return raw;});await service._test.processJob(bad.id);let mismatched=await job(mismatch.invoiceId);assert(mismatched.provider_invoice_id);assert.equal(mismatched.review_required,true);const postCount=gateway.calls.length;advance(86400000);await service.refreshJob(bad.id);mismatched=await job(mismatch.invoiceId);assert.equal(mismatched.status,'manual_attention');assert.equal((await original(mismatch)).invoice_number,null);assert.equal(gateway.calls.length,postCount,'A known ID is recovered with GET even on a later day');
 });
 await t.test('Unknown result crossing midnight cannot POST again; an administrator may link only the matching existing invoice',async()=>{
  f.setNow('2027-02-01T22:57:00Z');advance(1000);const item=await seed(),j=await discover(item);gateway.next(()=>{throw Object.assign(new Error('lost'),{code:'ECEG_NETWORK',uncertain:true,retryable:true});});await service._test.processJob(j.id);const known=gateway.records.get(j.external_id).raw.invoice.id,before=gateway.calls.length;
  f.setNow('2027-02-01T23:01:00Z');await service._test.processJob(j.id,{manual:true});let current=await job(item.invoiceId);assert.equal(current.last_error_code,'INVOICE_MIDNIGHT_REVIEW');assert.equal(current.status,'manual_attention');assert.equal(gateway.calls.length,before);assert.equal((await service.getProjection('subscription',item.invoiceId,{admin:true})).can_link,true);
  const wrong=(await job(firstIssued.invoiceId)).provider_invoice_id;await assert.rejects(service.linkJob(j.id,{provider_invoice_id:wrong,reason:'Másik bizonylat nem kapcsolható ehhez.'}),{code:'INVOICE_LINK_VERIFICATION_FAILED'});assert.equal((await job(item.invoiceId)).provider_invoice_id,null);
  await service.linkJob(j.id,{provider_invoice_id:known,reason:'Az external ID alapján megtalált meglévő bizonylat.'},'test-admin');current=await job(item.invoiceId);assert.equal(current.provider_invoice_id,known);assert.equal(current.review_required,true);assert.equal((await original(item)).invoice_number,null);assert.equal(gateway.calls.length,before);assert.equal((await service.getProjection('subscription',item.invoiceId,{admin:true})).can_accept_review,true);
 });
 await t.test('First-POST midnight guard defers request construction and holds a response that crosses the date boundary',async()=>{
  f.setNow('2027-02-02T22:58:30Z');const item=await seed(),j=await discover(item),before=gateway.calls.length;await service._test.processJob(j.id);assert.equal(gateway.calls.length,before);assert.equal((await job(item.invoiceId)).request_ciphertext,null);assert.equal((await job(item.invoiceId)).attempts,0);
  f.setNow('2027-02-02T23:02:00Z');await service._test.processJob(j.id);assert.equal((await job(item.invoiceId)).status,'issued');
  f.setNow('2027-02-03T22:57:00Z');const crossed=await seed(),crossJob=await discover(crossed);gateway.next(record=>{f.setNow('2027-02-03T23:00:01Z');return structuredClone(record.raw);});await service._test.processJob(crossJob.id);const held=await job(crossed.invoiceId);assert.equal(held.status,'manual_attention');assert.equal(held.last_error_code,'INVOICE_MIDNIGHT_REVIEW');assert.equal(held.review_required,true);assert(held.provider_invoice_id);assert(held.pdf_ciphertext);assert.equal((await original(crossed)).invoice_number,null);const after=gateway.calls.length;await service.refreshJob(crossJob.id);assert.equal(gateway.calls.length,after);assert.equal((await original(crossed)).invoice_number,null);
 });
 await t.test('Credential rotation cannot replay old jobs; cached customer invoices remain available',async()=>{
  advance(1000);const item=await seed(),j=await discover(item);const rotatedGateway=fakeEceg({...env,ECEG_API_KEY:'eceg_invoice_'+crypto.randomBytes(32).toString('hex')}),rotated=createProviderInvoicingService({...serviceOptions,gateway:rotatedGateway});t.after(()=>rotated.stop());
  await rotated._test.processJob(j.id,{manual:true});assert.equal((await job(item.invoiceId)).status,'blocked');assert.equal((await job(item.invoiceId)).last_error_code,'ECEG_CONNECTION_CHANGED');assert.equal(rotatedGateway.calls.length,0);const pdf=await rotated.getPdf('subscription',firstIssued.invoiceId,customer.id);assert(pdf.data.equals(PDF));assert.equal(rotatedGateway.gets.length,0);
 });
 await t.test('A shared cooldown recorded after the claim is a proven non-send, not a stranded unknown invoice',async()=>{
  advance(1000);const item=await seed(),j=await discover(item),before=gateway.calls.length;
  await f.db.query(`CREATE FUNCTION test_invoice_cooldown_race() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
   IF NEW.status='sending' AND OLD.attempts=0 THEN
    INSERT INTO provider_invoice_gateway_limits(company_id,cooldown_until) VALUES(NEW.company_id,NEW.updated_at+interval '2 days')
     ON CONFLICT(company_id) DO UPDATE SET cooldown_until=EXCLUDED.cooldown_until;
   END IF; RETURN NEW; END $$;
   CREATE TRIGGER test_invoice_cooldown_race AFTER UPDATE ON provider_invoice_jobs FOR EACH ROW EXECUTE FUNCTION test_invoice_cooldown_race()`);
  try {await service._test.processJob(j.id);}finally{await f.db.query('DROP TRIGGER test_invoice_cooldown_race ON provider_invoice_jobs; DROP FUNCTION test_invoice_cooldown_race()');}
  const held=await job(item.invoiceId);assert.equal(gateway.calls.length,before);assert.equal(held.status,'queued');assert.equal(held.attempts,0);assert.equal(held.uncertain_at,null);assert.equal(held.request_ciphertext,null);assert.equal(held.intended_issue_date,null);
  advance(2*86400000+1000);await service._test.processJob(j.id);assert.equal((await job(item.invoiceId)).status,'issued');assert.equal(gateway.calls.length,before+1);
 });
 await t.test('Retry-After is durable across workers and manual refresh without shortening a long wait',async()=>{
  advance(1000);const item=await seed(),j=await discover(item);const seconds=9*86400;gateway.next(()=>{throw Object.assign(new Error('throttled'),{code:'ECEG_HTTP_429',retryable:true,uncertain:false,retryAfter:seconds});});const at=f.now();await service._test.processJob(j.id);const paused=await job(item.invoiceId);assert.equal(new Date(paused.next_attempt_at)-at,seconds*1000);const reads=gateway.gets.length,posts=gateway.calls.length;
  await service.refreshJob((await job(firstIssued.invoiceId)).id);assert.equal(gateway.gets.length,reads);assert.equal(gateway.calls.length,posts);await assert.rejects(service.retryJob(j.id),{code:'INVOICE_RETRY_BLOCKED'});
  const second=createProviderInvoicingService(serviceOptions);t.after(()=>second.stop());await second.refreshJob((await job(firstIssued.invoiceId)).id);assert.equal(gateway.gets.length,reads,'Another process observes the issuer-wide cooldown');
 });
 await t.test('Disabling never silently adopts later or historic manual records on reactivation',async()=>{
  await service.deactivate('test-admin');assert.equal((await service.overview()).activation.active,false);advance(10*86400000);const duringPause=await seed();await service._test.discover();assert.equal(await job(duringPause.invoiceId),undefined);
  await activate();advance(1000);await service._test.discover();assert.equal(await job(duringPause.invoiceId),undefined);const newer=await seed(),j=await discover(newer);assert.equal(j.status,'queued');
 });
 console.log('PROVIDER_INVOICING_DB_OK: future-only issuer-bound activation, immutable snapshots, concurrent claim/idempotency, private cached PDF, manual races, publication advance limitation, refunds, independent NAV, draft and midnight review, read-only remote-ID recovery, rotation and durable Retry-After. No real API call, charge or email.');
});
