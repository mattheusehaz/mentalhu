'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const cookieParser=require('cookie-parser');
const {Pool}=require('pg');
const {createProviderAccountService,hash}=require('../lib/provider-accounts.cjs');
const {createProviderProfileService}=require('../lib/provider-profiles.cjs');
const {createProviderSubscriptionService,PLAN}=require('../lib/provider-subscriptions.cjs');
const {FREE_LAUNCH_UNTIL}=require('../lib/provider-promotions.cjs');
const {barionConfig,normalizeId}=require('../lib/barion.cjs');
const connectionString=process.env.TEST_DATABASE_URL;
assert(connectionString,'TEST_DATABASE_URL must point to disposable local PostgreSQL');
const dburl=new URL(connectionString);assert(['localhost','127.0.0.1','[::1]'].includes(dburl.hostname)&&/test/.test(dburl.pathname));
const billing={billing_name:'Teszt Szolgáltató Kft.',billing_tax_number:'12345678-2-42',billing_postal_code:'1162',billing_city:'Budapest',billing_address:'Teszt utca 1.',billing_country:'HU',terms_accepted:true,privacy_accepted:true,recurring_accepted:true,service_start_accepted:true};
const profile={name:'Teszt szakértő',short_description:'Személyes és online konzultáció.',description:'Izolált tesztben használt teljes szolgáltatói adatlap, valós ügyfél nélkül.',city:'Budapest',category_slugs:['pszichologusok']};
const baseEnv={NODE_ENV:'test',BARION_ENVIRONMENT:'production',BARION_POS_KEY:crypto.randomUUID(),BARION_PAYEE_EMAIL:'payee@example.test',BARION_PAYMENTS_ENABLED:'1',BARION_RECURRING_ENABLED:'1',BARION_PIXEL_ID:'BP-1234567890-01'};
function fakeGateway(env=baseEnv,clock=()=>new Date()){
 const config=barionConfig(env),byKey=new Map(),states=new Map(),calls=[];let uncertainty=0,stateCalls=0,mode='Prepared';
 const fake={config,calls,states,byKey,get stateCalls(){return stateCalls;},uncertain(n){uncertainty=n;},setMode(value){mode=value;},
  async start(request,key){calls.push({request:JSON.parse(JSON.stringify(request)),key});
   let record=byKey.get(key);
   if(!record){const id=crypto.randomUUID();record={id,request};byKey.set(key,record);states.set(normalizeId(id),{PaymentId:id,PaymentRequestId:request.PaymentRequestId,Status:mode,PaymentType:'Immediate',FundingSource:'BankCard',TraceId:'0000 original trace  ',Total:6350,Currency:'HUF',CompletedAt:clock().toISOString(),Transactions:[{TransactionId:crypto.randomUUID(),POSTransactionId:request.Transactions[0].POSTransactionId,Total:6350,Currency:'HUF',Status:'Succeeded',TransactionType:'CardPayment',Payee:{Email:config.payee}}]});}
   if(uncertainty>0){uncertainty--;throw Object.assign(new Error('uncertain'),{code:'BARION_RESULT_UNCERTAIN',uncertain:true});}
   return {PaymentId:record.id,Status:mode,GatewayUrl:'https://'+config.gatewayHost+'/Pay?Id='+record.id};
  },
  async state(id){stateCalls++;const s=states.get(normalizeId(id));if(!s)throw Error('Unknown fake payment');return structuredClone(s);},
  succeed(id,patch={}){Object.assign(states.get(normalizeId(id)),{Status:'Succeeded',CompletedAt:clock().toISOString(),...patch});}
 };return fake;
}

test('PostgreSQL: grandfather snapshot, signed payment lifecycle, recurrence, races and isolation',async()=>{
 const schema='provider_billing_test_'+crypto.randomBytes(7).toString('hex'),admin=new Pool({connectionString,ssl:false}),db=new Pool({connectionString,ssl:false,options:'-c search_path='+schema+',pg_catalog'});
 let clock=new Date('2027-04-02T10:00:00.000Z');const now=()=>new Date(clock);
 let server,accounts,service;const env={...baseEnv},gateway=fakeGateway(env,now),dbState={ready:true};
 const sent=[],mailer={ready:async()=>false,send:async payload=>sent.push(payload),seal:JSON.stringify,unseal:JSON.parse};
 let origin;
 async function query(sql,args=[]){return db.query(sql,args);}
 async function setNow(value){clock=new Date(value);await query('UPDATE subscription_test_clock SET current_at=$1',[clock]);}
 async function eligible(id){return (await query('SELECT mental_listing_entitled($1::bigint) AS value',[id])).rows[0].value;}
 async function payment(id){return (await query('SELECT * FROM provider_subscription_payments WHERE id=$1',[id])).rows[0];}
 async function sub(id){return (await query('SELECT * FROM provider_subscriptions WHERE id=$1',[id])).rows[0];}
 async function releasePoll(id){await query("UPDATE provider_subscription_payments SET checked_at=now()-interval '6 seconds',check_claim_until=NULL WHERE id=$1",[id]);}
 function browser(cookies={},adminAccess=false){let csrf;const jar={...cookies};return {jar,async call(route,{method='GET',body,token=true,requestOrigin=origin}={}){
  const response=await fetch(origin+route,{method,headers:{'Content-Type':'application/json',Cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),Origin:requestOrigin,...(csrf&&token?{'X-Provider-CSRF':csrf}:{}),...(adminAccess?{'X-Test-Admin':'yes'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  for(const item of response.headers.getSetCookie()){const [k,v]=item.split(';')[0].split('=');if(v)jar[k]=v;else delete jar[k];}
  const result=(response.headers.get('content-type')||'').includes('application/json')?await response.json():await response.text();if(result?.csrf_token)csrf=result.csrf_token;return {status:response.status,body:result};
 },bootstrap(){return this.call('/api/provider/session');}};}
 async function provider(name,{approved=true,oldListing=null}={}){
  const a=(await query("INSERT INTO provider_accounts(email,display_name,email_verified_at,approved_at,provider_profile_started_at,consent_at,consent_version) VALUES($1,$2,now(),CASE WHEN $3 THEN now() END,now(),now(),'test') RETURNING *",[name+'@example.test',name,approved])).rows[0];
  const token=crypto.randomBytes(32).toString('hex');await query("INSERT INTO provider_account_sessions(session_hash,account_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[hash(token),a.id]);
  const browserClient=browser({mental_provider:token});await browserClient.bootstrap();
  if(oldListing)await query('INSERT INTO provider_listing_owners(account_id,listing_id) VALUES($1,$2)',[a.id,oldListing]);
  else {const saved=await browserClient.call('/api/provider/profile',{method:'PUT',body:profile});assert.equal(saved.status,200,JSON.stringify(saved.body));}
  const listing=(await query('SELECT l.* FROM provider_listing_owners o JOIN directory_listings l ON l.id=o.listing_id WHERE o.account_id=$1',[a.id])).rows[0];return {...a,client:browserClient,listing};
 }
 try{
  await admin.query('CREATE SCHEMA '+schema);
  // Only this disposable schema shadows now(). SQL gates/defaults and the
  // injected application clock therefore test the same Budapest boundary.
  await query('CREATE TABLE subscription_test_clock(current_at timestamptz NOT NULL)');
  await query('INSERT INTO subscription_test_clock VALUES($1)',[clock]);
  await query('CREATE FUNCTION '+schema+'.now() RETURNS timestamptz LANGUAGE sql STABLE AS $$SELECT current_at FROM '+schema+'.subscription_test_clock LIMIT 1$$');
  for(const file of ['001_init.sql','002_directory.sql','016_provider_accounts.sql','017_submission_trash.sql','018_provider_listing_owners.sql','021_reader_accounts.sql'])await query(fs.readFileSync(path.join(__dirname,'../migrations',file),'utf8'));
  const legacy=(await query("INSERT INTO directory_listings(slug,name,status,short_description,description,city) VALUES('legacy','Korábban nyilvános','published',$1,$2,'Budapest') RETURNING id",[profile.short_description,profile.description])).rows[0].id;
  await query("INSERT INTO directory_listing_categories(listing_id,category_id) SELECT $1,id FROM directory_categories WHERE slug='pszichologusok'",[legacy]);
  const migration=fs.readFileSync(path.join(__dirname,'../migrations/024_provider_subscriptions.sql'),'utf8');await query(migration);
  assert.equal(await eligible(legacy),true);
  const late=(await query("INSERT INTO directory_listings(slug,name,status) VALUES('late','Későbbi','published') RETURNING id")).rows[0].id;
  await query(migration);assert.equal(await eligible(late),false,'Migration replay cannot grant new free listing');
  assert.equal((await query('SELECT free_until FROM provider_listing_entitlements WHERE listing_id=$1',[legacy])).rows[0].free_until.toISOString(),'2028-12-31T23:00:00.000Z');
  const event=(await query("INSERT INTO directory_listings(slug,name,kind,status) VALUES('event','Esemény','event','published') RETURNING id")).rows[0].id;assert.equal(await eligible(event),true);
  const app=express();app.use(express.json());app.use(express.urlencoded({extended:false}));app.use(cookieParser());
  accounts=createProviderAccountService({pool:db,dbState,secret:'isolated-billing-account-secret',baseUrl:'http://127.0.0.1',mailer,env});accounts.register(app);
  const auth=(req,res,next)=>{if(req.get('X-Test-Admin')!=='yes')return res.status(401).json({error:'admin required'});req.user={email:'admin@example.test'};next();};
  service=createProviderSubscriptionService({pool:db,dbState,accounts,auth,secret:'isolated-billing-encryption-secret',baseUrl:'http://127.0.0.1',mailer,env,gateway,now});service.register(app);
  createProviderProfileService({pool:db,dbState,accounts,auth,subscriptions:service}).register(app);
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});origin='http://127.0.0.1:'+server.address().port;
  const anonymous=browser();await anonymous.bootstrap();assert.equal((await anonymous.call('/api/provider/subscription')).status,401);
  const grandfather=await provider('grandfather',{oldListing:legacy});
  assert.equal((await service.getStatus(grandfather.id)).entitlement.reason,'legacy_free');
  await assert.rejects(service.checkout(grandfather.id,billing),{code:'FREE_LISTING'});
  const waiting=await provider('waiting',{approved:false});assert.equal((await waiting.client.call('/api/provider/subscription/checkout',{method:'POST',body:billing})).status,403);
  const a=await provider('provider-a'),b=await provider('provider-b');
  const denied=await a.client.call('/api/provider/profile',{method:'PUT',body:{...profile,action:'publish'}});assert.equal(denied.status,402);assert.equal(await eligible(a.listing.id),false);
  assert.equal((await a.client.call('/api/provider/subscription/checkout',{method:'POST',body:billing,token:false})).status,403);
  assert.equal((await a.client.call('/api/provider/subscription/checkout',{method:'POST',body:billing,requestOrigin:'https://evil.example'})).status,403);
  const concurrent=await Promise.all([service.checkout(a.id,billing),service.checkout(a.id,billing)]);
  assert.equal(concurrent[0].payment.id,concurrent[1].payment.id);assert.equal(gateway.calls.length,1,'Concurrent checkout sends one start');
  const first=(await service.getStatus(a.id)).payments[0];assert(first.gateway_url);assert.equal(first.status,'pending');
  assert.equal((await b.client.call('/api/provider/subscription/payments/'+first.id)).status,404,'Foreign payment not disclosed');
  let gatewayId=(await payment(first.id)).barion_payment_id;
  const callsBefore=gateway.stateCalls;await releasePoll(first.id);
  await Promise.all([service.refreshPayment(first.id),service.refreshPayment(first.id),service.refreshPayment(first.id)]);assert.equal(gateway.stateCalls-callsBefore,1,'Database poll claim coalesces');
  await a.client.call('/api/barion/callback',{method:'POST',body:{PaymentId:gatewayId,Status:'Succeeded',Total:6350}});await new Promise(resolve=>setImmediate(resolve));assert.equal(await eligible(a.listing.id),false,'Spoofed callback does not grant access');
  gateway.succeed(gatewayId);await service._test.applyState(first.id,await gateway.state(gatewayId));
  assert.equal(await eligible(a.listing.id),true);assert.equal((await query('SELECT status FROM directory_listings WHERE id=$1',[a.listing.id])).rows[0].status,'published');
  const active=await service.getStatus(a.id);assert.equal(active.subscription.auto_renew,true);assert.equal(active.payments[0].status,'succeeded');const paidUntil=active.subscription.paid_until.toISOString();
  const activeSub=await sub(active.subscription.id);assert.equal(service._test.unseal(activeSub.trace_ciphertext),'0000 original trace  ');
  await service._test.applyState(first.id,await gateway.state(gatewayId));assert.equal((await service.getStatus(a.id)).subscription.paid_until.toISOString(),paidUntil,'Duplicate success adds no second month');
  assert.equal((await query('SELECT count(*)::int AS n FROM provider_subscription_invoices WHERE payment_id=$1',[first.id])).rows[0].n,1);
  await query("UPDATE provider_subscription_invoices SET status='issued',invoice_number='TEST-1',invoice_url='https://invoices.example.test/test1' WHERE payment_id=$1",[first.id]);assert.equal((await service.getStatus(a.id)).payments[0].invoice_number,'TEST-1');
  assert(!(JSON.stringify(active).includes('original trace')));assert(!JSON.stringify(active).includes('recurrence_ciphertext'));
  // Initial success arriving after cancellation grants only the paid month.
  const bOrder=await service.checkout(b.id,billing);await service.cancel(b.id);gateway.succeed(bOrder.payment.payment_id);await releasePoll(bOrder.payment.id);await service.refreshPayment(bOrder.payment.id);
  const bState=await service.getStatus(b.id);assert.equal(bState.subscription.auto_renew,false);assert.equal(bState.subscription.status,'cancelled');assert.equal(bState.entitlement.active,true);
  // Due renewal contains original untouched trace, not PurchaseInformation, once.
  await query("UPDATE provider_subscriptions SET period_end=now()-interval '1 minute',next_payment_at=now()-interval '1 minute',paid_until=now()-interval '1 minute' WHERE id=$1",[active.subscription.id]);
  gateway.setMode('Succeeded');const beforeRenew=gateway.calls.length;
  await Promise.all([service._test.dueRenewals(),service._test.dueRenewals()]);assert.equal(gateway.calls.length-beforeRenew,1,'Concurrent workers create one renewal');
  const renewal=gateway.calls.at(-1).request;assert.equal(renewal.InitiateRecurrence,false);assert.equal(renewal.TraceId,'0000 original trace  ');assert(!Object.hasOwn(renewal,'PurchaseInformation'));assert.equal((await service.getStatus(a.id)).subscription.auto_renew,true);
  // Cancellation prevents a next renewal even while its previously paid month remains.
  const cancelResult=await service.cancel(a.id);assert(cancelResult.entitlement.active);assert.equal(cancelResult.subscription.next_payment_at,null);
  const n=gateway.calls.length;await service._test.dueRenewals();assert.equal(gateway.calls.length,n);
  // Unknown create responses preserve request and idempotency; cancellation never drops ambiguity.
  gateway.setMode('Prepared');const c=await provider('uncertain');gateway.uncertain(1);const uncertain=await service.checkout(c.id,billing);assert.equal(uncertain.payment.status,'uncertain');
  const sameKey=gateway.calls.at(-1).key;await service._test.startPayment(uncertain.payment.id);assert.equal(gateway.calls.at(-1).key,sameKey);assert.equal((await payment(uncertain.payment.id)).status,'pending');
  const d=await provider('cancel-uncertain');gateway.uncertain(1);const uncertainCancelled=await service.checkout(d.id,billing);await service.cancel(d.id);const startCount=gateway.calls.length;await service._test.startPayment(uncertainCancelled.payment.id);assert.equal(gateway.calls.length,startCount);assert.equal((await payment(uncertainCancelled.payment.id)).status,'manual_review');assert.equal((await service.getStatus(d.id)).can_checkout,false);
  // Incorrect currency/amount/order/payee never grants an entitlement.
  for(const [name,patch] of [['wrong-amount',{Total:1}],['wrong-currency',{Currency:'EUR'}],['wrong-order',{PaymentRequestId:crypto.randomUUID()}],['wrong-payee',{Payee:'attacker@example.test'}]]){
   const x=await provider(name),order=await service.checkout(x.id,billing);const state=gateway.states.get(normalizeId(order.payment.payment_id));if(patch.Payee)state.Transactions[0].Payee.Email=patch.Payee;else Object.assign(state,patch);state.Status='Succeeded';await releasePoll(order.payment.id);await service.refreshPayment(order.payment.id);assert.equal(await eligible(x.listing.id),false,name);assert.equal((await payment(order.payment.id)).status,'manual_review');
  }
  // Successful card payment lacking recurring proof grants the month but cannot renew.
  const missingTrace=await provider('missing-trace'),traceOrder=await service.checkout(missingTrace.id,billing);gateway.succeed(traceOrder.payment.payment_id,{TraceId:null});await releasePoll(traceOrder.payment.id);await service.refreshPayment(traceOrder.payment.id);assert.equal((await service.getStatus(missingTrace.id)).subscription.auto_renew,false);assert.equal(await eligible(missingTrace.listing.id),true);
  const balance=await provider('balance'),balanceOrder=await service.checkout(balance.id,billing);gateway.succeed(balanceOrder.payment.payment_id,{TraceId:null,FundingSource:'Balance'});await releasePoll(balanceOrder.payment.id);await service.refreshPayment(balanceOrder.payment.id);assert.equal((await service.getStatus(balance.id)).subscription.auto_renew,true);
  // Sandbox never grants production visibility, and creates no tax invoice task.
  const sandboxEnv={...env,BARION_ENVIRONMENT:'sandbox'},sandboxGateway=fakeGateway(sandboxEnv,now),sandbox=createProviderSubscriptionService({pool:db,dbState,accounts,auth,secret:'isolated-billing-encryption-secret',baseUrl:'http://127.0.0.1',mailer,env:sandboxEnv,gateway:sandboxGateway,now});
  const sandboxProvider=await provider('sandbox'),sandboxOrder=await sandbox.checkout(sandboxProvider.id,billing);sandboxGateway.succeed(sandboxOrder.payment.payment_id);await releasePoll(sandboxOrder.payment.id);await sandbox.refreshPayment(sandboxOrder.payment.id);assert.equal(await eligible(sandboxProvider.listing.id),false);assert.equal((await query('SELECT count(*)::int AS n FROM provider_subscription_invoices WHERE payment_id=$1',[sandboxOrder.payment.id])).rows[0].n,0);
  // Refunds cannot be reactivated by duplicate success callbacks.
  const refundedPayment=bOrder.payment.id,refundState=gateway.states.get(normalizeId(bOrder.payment.payment_id));refundState.Total=0;refundState.Transactions.push({TransactionType:'Refund',Status:'Succeeded',Total:6350});await releasePoll(refundedPayment);await service.refreshPayment(refundedPayment);assert.equal(await eligible(b.listing.id),false);assert.equal((await payment(refundedPayment)).status,'refunded');refundState.Total=6350;refundState.Transactions=refundState.Transactions.slice(0,1);await service._test.applyState(refundedPayment,refundState);assert.equal(await eligible(b.listing.id),false);assert.equal((await query('SELECT status FROM provider_subscription_invoices WHERE payment_id=$1',[refundedPayment])).rows[0].status,'credit_required');
  // A historical failure callback cannot cancel a later successful mandate.
  const historical=await provider('historical-terminal'),oldFailed=await service.checkout(historical.id,billing);
  gateway.states.get(normalizeId(oldFailed.payment.payment_id)).Status='Failed';await releasePoll(oldFailed.payment.id);await service.refreshPayment(oldFailed.payment.id);
  const newSuccess=await service.checkout(historical.id,billing);gateway.succeed(newSuccess.payment.payment_id);await releasePoll(newSuccess.payment.id);await service.refreshPayment(newSuccess.payment.id);
  assert.equal((await service.getStatus(historical.id)).subscription.auto_renew,true);
  await releasePoll(oldFailed.payment.id);await service.refreshPayment(oldFailed.payment.id);
  assert.equal((await service.getStatus(historical.id)).subscription.status,'active');assert.equal((await service.getStatus(historical.id)).subscription.auto_renew,true,'Historical terminal callback leaves new mandate intact');
  // Rejected/incomplete profiles cannot start either first or recurring charges.
  const rejected=await provider('rejected');await query("UPDATE directory_listings SET status='rejected' WHERE id=$1",[rejected.listing.id]);
  assert.equal((await service.getStatus(rejected.id)).can_checkout,false);await assert.rejects(service.checkout(rejected.id,billing),{code:'INCOMPLETE_PROFILE'});
  const rejectedRenew=await provider('rejected-renewal'),rejectedOrder=await service.checkout(rejectedRenew.id,billing);gateway.succeed(rejectedOrder.payment.payment_id);await releasePoll(rejectedOrder.payment.id);await service.refreshPayment(rejectedOrder.payment.id);
  const rejectedSub=(await service.getStatus(rejectedRenew.id)).subscription.id;await query("UPDATE directory_listings SET status='rejected' WHERE id=$1",[rejectedRenew.listing.id]);await query("UPDATE provider_subscriptions SET next_payment_at=now()-interval '1 minute',period_end=now()-interval '1 minute' WHERE id=$1",[rejectedSub]);
  const rejectedCalls=gateway.calls.length;await service._test.dueRenewals();assert.equal(gateway.calls.length,rejectedCalls);assert.equal((await sub(rejectedSub)).auto_renew,false);
  // Uncertain requests that become ineligible or stale are never sent anew.
  const stale=await provider('stale-unknown');gateway.uncertain(1);const staleOrder=await service.checkout(stale.id,billing);await query("UPDATE provider_subscription_payments SET created_at=now()-interval '16 minutes' WHERE id=$1",[staleOrder.payment.id]);const staleCalls=gateway.calls.length;await service._test.startPayment(staleOrder.payment.id);assert.equal(gateway.calls.length,staleCalls);assert.equal((await payment(staleOrder.payment.id)).status,'manual_review');
  const changed=await provider('changed-unknown');gateway.uncertain(1);const changedOrder=await service.checkout(changed.id,billing);await query("UPDATE directory_listings SET status='rejected' WHERE id=$1",[changed.listing.id]);const changedCalls=gateway.calls.length;await service._test.startPayment(changedOrder.payment.id);assert.equal(gateway.calls.length,changedCalls);assert.equal((await payment(changedOrder.payment.id)).status,'manual_review');
  // A partial goodwill refund keeps the paid month and flags a credit task.
  const partialState=gateway.states.get(normalizeId(balanceOrder.payment.payment_id));partialState.Total=6349;partialState.Transactions.push({TransactionType:'Refund',Status:'Succeeded',Total:1});await releasePoll(balanceOrder.payment.id);await service.refreshPayment(balanceOrder.payment.id);
  assert.equal(await eligible(balance.listing.id),true);assert.equal((await payment(balanceOrder.payment.id)).status,'succeeded');assert.equal((await payment(balanceOrder.payment.id)).refund_amount,1);assert.equal((await service.getStatus(balance.id)).subscription.auto_renew,true);assert.equal((await query('SELECT status FROM provider_subscription_invoices WHERE payment_id=$1',[balanceOrder.payment.id])).rows[0].status,'credit_required');
  // Refunding a historical mandate cannot cancel a newer active mandate.
  const historicRefund=await provider('historic-refund'),pastOrder=await service.checkout(historicRefund.id,billing);gateway.succeed(pastOrder.payment.payment_id);await releasePoll(pastOrder.payment.id);await service.refreshPayment(pastOrder.payment.id);
  const historicSub=(await service.getStatus(historicRefund.id)).subscription.id;await query("UPDATE provider_subscriptions SET paid_until=now()-interval '1 day',period_end=now()-interval '1 day',auto_renew=false,next_payment_at=NULL WHERE id=$1",[historicSub]);await query("UPDATE provider_subscription_payments SET period_start=now()-interval '2 months',period_end=now()-interval '1 month' WHERE id=$1",[pastOrder.payment.id]);
  const currentOrder=await service.checkout(historicRefund.id,billing);gateway.succeed(currentOrder.payment.payment_id);await releasePoll(currentOrder.payment.id);await service.refreshPayment(currentOrder.payment.id);
  gateway.states.get(normalizeId(pastOrder.payment.payment_id)).Total=0;await releasePoll(pastOrder.payment.id);await service.refreshPayment(pastOrder.payment.id);assert.equal((await service.getStatus(historicRefund.id)).subscription.auto_renew,true);assert.equal(await eligible(historicRefund.listing.id),true);
  const latestInvoice=(await query('SELECT billing_ciphertext FROM provider_subscription_invoices WHERE payment_id=$1',[currentOrder.payment.id])).rows[0];assert.equal(service._test.unseal(latestInvoice.billing_ciphertext).billing_email,historicRefund.email);
  // Callback/cancel take account then subscription locks; no FK-lock deadlock.
  for(let i=0;i<3;i++){
   const racer=await provider('cancel-race-'+i),racerOrder=await service.checkout(racer.id,billing);gateway.succeed(racerOrder.payment.payment_id);
   await Promise.all([service._test.applyState(racerOrder.payment.id,await gateway.state(racerOrder.payment.payment_id)),service.cancel(racer.id)]);
   assert.equal((await service.getStatus(racer.id)).subscription.auto_renew,false);assert.equal(await eligible(racer.listing.id),true);
  }
  // Existing orders predate this offer; seed their immutable records explicitly
  // because the current checkout correctly refuses all orders during the offer.
  async function oldOrder(name,{kind='initial',status='created',attempts=0,known=false}={}){
   const owner=await provider(name),subscriptionId=crypto.randomUUID(),id=crypto.randomUUID(),recurrence=crypto.randomUUID(),gatewayId=known?crypto.randomUUID():null;
   const consentAt=new Date('2026-12-01T10:00:00Z'),template=await payment(first.id),request=service._test.unseal(template.request_ciphertext);
   Object.assign(request,{PaymentRequestId:id,OrderNumber:id,PayerHint:owner.email,RecurrenceId:recurrence,InitiateRecurrence:kind==='initial'});request.Transactions[0].POSTransactionId=id;
   if(kind==='renewal'){delete request.PurchaseInformation;request.TraceId='old-offer-trace';}
   await query(`INSERT INTO provider_subscriptions(id,account_id,listing_id,environment,status,auto_renew,consent_version,consent_at,terms_snapshot,recurrence_ciphertext,trace_ciphertext,funding_source,mandate_expires_at,billing_ciphertext,period_start,period_end,paid_until,next_payment_at)
    VALUES($1,$2,$3,'production','active',true,'old-consent',$4,'Original accepted contract',$5,$6,'BankCard','2031-12-01T10:00:00Z',$7,now()-interval '1 month',now()-interval '1 minute',now()-interval '1 minute',now()-interval '1 minute')`,[subscriptionId,owner.id,owner.listing.id,consentAt,service._test.seal(recurrence),service._test.seal('old-offer-trace'),service._test.seal({...billing,billing_email:owner.email})]);
   await query(`INSERT INTO provider_subscription_payments(id,subscription_id,account_id,listing_id,environment,kind,status,payment_request_id,idempotency_key,merchant_fingerprint,request_ciphertext,consent_version,consent_at,terms_snapshot,start_attempts,barion_payment_id,created_at)
    VALUES($1,$2,$3,$4,'production',$5,$6,$1,$7,$8,$9,'old-consent',$10,'Original accepted contract',$11,$12,$10)`,[id,subscriptionId,owner.id,owner.listing.id,kind,status,crypto.randomUUID(),template.merchant_fingerprint,service._test.seal(request),consentAt,attempts,gatewayId?normalizeId(gatewayId):null]);
   if(known)gateway.states.set(normalizeId(gatewayId),{PaymentId:gatewayId,PaymentRequestId:id,Status:'Prepared',PaymentType:'Immediate',FundingSource:'BankCard',TraceId:'old-offer-trace',Total:6350,Currency:'HUF',Transactions:[{TransactionId:crypto.randomUUID(),POSTransactionId:id,Total:6350,Currency:'HUF',Status:'Succeeded',TransactionType:'CardPayment',Payee:{Email:env.BARION_PAYEE_EMAIL}}]});
   return {owner,subscriptionId,id,gatewayId};
  }
  await setNow(new Date(Date.parse(FREE_LAUNCH_UNTIL)-1));
  const freeProvider=await provider('free-launch'),freeStatus=await service.getStatus(freeProvider.id);
  assert.equal(freeStatus.offer.active,true);assert.equal(freeStatus.offer.timezone,'Europe/Budapest');assert.equal(freeStatus.entitlement.reason,'launch_free');assert.equal(freeStatus.entitlement.active,true);assert.equal(freeStatus.entitlement.free_until,FREE_LAUNCH_UNTIL);assert.equal(freeStatus.can_checkout,false);assert.equal(freeStatus.subscription,null);
  const stillLegacy=await service.getStatus(grandfather.id);assert.equal(stillLegacy.entitlement.reason,'legacy_free');assert.equal(new Date(stillLegacy.entitlement.free_until).toISOString(),'2028-12-31T23:00:00.000Z');assert.equal(new Date(stillLegacy.entitlement.legacy_free_until).toISOString(),'2028-12-31T23:00:00.000Z');
  const disabledGateway=fakeGateway({...env,BARION_PAYMENTS_ENABLED:'0'},now),disabledPayments=createProviderSubscriptionService({pool:db,dbState,accounts,auth,secret:'isolated-billing-encryption-secret',baseUrl:'http://127.0.0.1',mailer,env:{...env,BARION_PAYMENTS_ENABLED:'0'},gateway:disabledGateway,now});
  const noPayments=await disabledPayments.getStatus(freeProvider.id);assert.equal(noPayments.ready,false);assert.equal(noPayments.entitlement.active,true);assert.equal(noPayments.entitlement.reason,'launch_free');
  const freeBefore=(await query('SELECT count(*)::int AS n FROM provider_subscriptions')).rows[0].n,launchStarts=gateway.calls.length,launchMail=(await query('SELECT count(*)::int AS n FROM provider_subscription_mail')).rows[0].n;
  assert.equal((await freeProvider.client.call('/api/provider/subscription/checkout',{method:'POST',body:{}})).body.code,'LAUNCH_FREE');
  assert.equal((await query('SELECT count(*)::int AS n FROM provider_subscriptions')).rows[0].n,freeBefore);assert.equal((await query('SELECT count(*)::int AS n FROM provider_subscription_mail')).rows[0].n,launchMail);assert.equal(gateway.calls.length,launchStarts);
  const unsent=await oldOrder('launch-unsent'),unknown=await oldOrder('launch-unknown',{status:'uncertain',attempts:1}),oldRenewal=await oldOrder('launch-renewal',{kind:'renewal'}),sentOrder=await oldOrder('launch-sent',{status:'pending',attempts:1,known:true});
  const originals=new Map();for(const item of [unsent,unknown,oldRenewal,sentOrder])originals.set(item.id,await payment(item.id));
  await Promise.all([service._test.startPayment(unsent.id),service._test.startPayment(unknown.id),service._test.startPayment(oldRenewal.id)]);
  assert.equal(gateway.calls.length,launchStarts);assert.equal((await payment(unsent.id)).status,'cancelled');assert.equal((await payment(oldRenewal.id)).status,'cancelled');assert.equal((await payment(unknown.id)).status,'manual_review');assert.equal((await payment(unknown.id)).error_code,'LAUNCH_FREE_PAYMENT_UNCERTAIN');
  // A disabled gateway still permanently pauses existing renewal permissions.
  await disabledPayments._test.dueRenewals();assert.equal(disabledGateway.calls.length,0);
  for(const item of [unsent,unknown,oldRenewal,sentOrder]){
   const paused=await sub(item.subscriptionId),current=await payment(item.id),original=originals.get(item.id);
   assert.equal(paused.auto_renew,false);assert.equal(paused.next_payment_at,null);assert.equal(paused.status,'requires_action');assert.equal(paused.terms_snapshot,'Original accepted contract');assert.equal(paused.consent_at.toISOString(),'2026-12-01T10:00:00.000Z');
   for(const field of ['request_ciphertext','idempotency_key','consent_version','terms_snapshot'])assert.equal(current[field],original[field],field+' is immutable');assert.equal(current.consent_at.toISOString(),original.consent_at.toISOString());
  }
  gateway.succeed(sentOrder.gatewayId);const launchReads=gateway.stateCalls;await service.refreshPayment(sentOrder.id);
  assert(gateway.stateCalls>launchReads);assert.equal((await payment(sentOrder.id)).status,'succeeded');assert.equal((await sub(sentOrder.subscriptionId)).auto_renew,false);assert.equal((await sub(sentOrder.subscriptionId)).next_payment_at,null);assert.equal((await query('SELECT count(*)::int AS n FROM provider_subscription_invoices WHERE payment_id=$1',[sentOrder.id])).rows[0].n,1,'An already sent successful payment keeps its invoice history');
  assert.equal((await service.adminOverview()).offer.active,true);assert.equal(gateway.calls.length,launchStarts);
  await setNow(FREE_LAUNCH_UNTIL);
  const expiredOffer=await service.getStatus(freeProvider.id);assert.equal(expiredOffer.offer.active,false);assert.equal(expiredOffer.entitlement.active,false);assert.equal(expiredOffer.entitlement.free_until,FREE_LAUNCH_UNTIL);assert.equal(expiredOffer.entitlement.reason,'payment_required');assert.equal(expiredOffer.can_checkout,true);assert.equal(expiredOffer.subscription,null,'The free offer did not create an automatic mandate');
  assert.equal((await service.getStatus(grandfather.id)).entitlement.reason,'legacy_free');
  // A process that missed the whole offer also cannot charge an old mandate.
  const offline=await oldOrder('launch-offline',{kind:'renewal'});await service._test.dueRenewals();await service._test.startPayment(offline.id);await service._test.startPayment(unknown.id);
  assert.equal((await sub(offline.subscriptionId)).auto_renew,false);assert.equal((await sub(offline.subscriptionId)).last_error_code,'LAUNCH_FREE_RENEWAL_PAUSED');assert.equal(gateway.calls.length,launchStarts);
  gateway.setMode('Prepared');const freshOrder=await service.checkout(freeProvider.id,billing);assert.equal(gateway.calls.length,launchStarts+1);assert.equal(freshOrder.payment.status,'pending');
  const freshSub=await sub(freshOrder.subscription.id);assert.equal(freshSub.consent_at.toISOString(),FREE_LAUNCH_UNTIL);assert.match(freshSub.consent_version,/launch-2027q1-v3$/);
  gateway.succeed(freshOrder.payment.payment_id);await service._test.applyState(freshOrder.payment.id,await gateway.state(freshOrder.payment.payment_id));assert.equal((await sub(freshSub.id)).auto_renew,true,'Only a fresh explicit order after the exact cutoff enables paid renewal');
  // Disabled owner suppresses even grandfathered visibility.
  await query('UPDATE provider_accounts SET disabled_at=now() WHERE id=$1',[grandfather.id]);assert.equal(await eligible(legacy),false);
  const adminClient=browser({},true);await adminClient.bootstrap();const overview=await adminClient.call('/api/admin/provider-subscriptions');assert.equal(overview.status,200);assert(overview.body.counts.manual_review>=5);assert(!JSON.stringify(overview.body).includes(env.BARION_POS_KEY));assert(!JSON.stringify(overview.body).includes('original trace'));assert.equal(sent.length,0);
  console.log('PROVIDER_SUBSCRIPTIONS_DB_OK: snapshot, explicit ownership, CSRF, checkout concurrency, callbacks, v4 polling coalescing, verified payments, recurrence, cancellation, refunds, sandbox, invoice metadata, Budapest free-launch boundary, no free-period charges, immutable old mandates, known-payment reconciliation and fresh opt-in after expiry. No real charges or emails.');
 }finally{service?.stop();accounts?.stop();if(server)await new Promise(resolve=>server.close(resolve));await db.end();await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await admin.end();}
});
