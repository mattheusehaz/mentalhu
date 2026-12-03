'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createProviderSubscriptionService,nextBillingDate,validateBilling,validateSucceeded,PLAN,CONSENT_VERSION}=require('../lib/provider-subscriptions.cjs');
const {FREE_LAUNCH_UNTIL}=require('../lib/provider-promotions.cjs');
const {barionConfig,createBarionClient,gatewayUrl}=require('../lib/barion.cjs');
const crypto=require('node:crypto');
const env={BARION_ENVIRONMENT:'production',BARION_POS_KEY:crypto.randomUUID(),BARION_PAYEE_EMAIL:'payee@example.test',BARION_PAYMENTS_ENABLED:'1',BARION_RECURRING_ENABLED:'1',BARION_PIXEL_ID:'BP-1234567890-01'};
const billing={billing_name:'Teszt Szolgáltató Kft.',billing_tax_number:'12345678-2-42',billing_postal_code:'1162',billing_city:'Budapest',billing_address:'Teszt utca 1.',billing_country:'HU',terms_accepted:true,privacy_accepted:true,recurring_accepted:true,service_start_accepted:true};
test('Fixed price, consent and Hungarian B2B billing',()=>{
 assert.deepEqual([PLAN.net,PLAN.vat,PLAN.gross],[5000,1350,6350]);assert.equal(validateBilling(billing).billing_country,'HU');
 assert.match(CONSENT_VERSION,/launch-2027q1-v3$/);
 for(const field of ['terms_accepted','privacy_accepted','recurring_accepted','service_start_accepted'])assert.throws(()=>validateBilling({...billing,[field]:false}),{code:'CONSENT_REQUIRED'});
 assert.throws(()=>validateBilling({...billing,billing_tax_number:''}),{code:'BILLING_REQUIRED'});
 assert.throws(()=>validateBilling({...billing,billing_country:'DE'}),{code:'INVALID_BILLING'});
});
test('Free launch refuses a paid order before collecting billing or creating a mandate, even without Barion credentials',async()=>{
 let dbCalls=0,starts=0;const pool={query:async()=>{dbCalls++;throw new Error('Unexpected database call');},connect:async()=>{dbCalls++;throw new Error('Unexpected transaction');}};
 for(const configured of [false,true]){
  const service=createProviderSubscriptionService({pool,dbState:{ready:true},accounts:{},auth:()=>{},secret:'isolated-promo-unit-secret',env:configured?env:{},gateway:{config:barionConfig(configured?env:{}),start:async()=>{starts++;}},now:()=>new Date(Date.parse(FREE_LAUNCH_UNTIL)-1)});
  await assert.rejects(service.checkout(1,{}),{code:'LAUNCH_FREE',httpStatus:409});
 }
 assert.equal(dbCalls,0);assert.equal(starts,0);
 const after=createProviderSubscriptionService({pool,dbState:{ready:true},accounts:{},auth:()=>{},secret:'isolated-promo-unit-secret',env:{},now:()=>new Date(FREE_LAUNCH_UNTIL)});
 await assert.rejects(after.checkout(1,{}),{code:'CONSENT_REQUIRED'},'At the exact Budapest end boundary, a fresh paid order again requires explicit consent');
 assert.equal(dbCalls,0);
});
test('Calendar renewals retain Budapest month/day anchor through February and DST',()=>{
 const feb=nextBillingDate('2028-01-31T11:00:00Z',31);assert.equal(feb.toISOString(),'2028-02-29T11:00:00.000Z');
 const mar=nextBillingDate(feb,31);assert.equal(mar.toISOString(),'2028-03-31T10:00:00.000Z');
 assert.equal(nextBillingDate('2026-01-31T11:00:00Z',31).toISOString(),'2026-02-28T11:00:00.000Z');
 assert.equal(nextBillingDate('2028-12-15T11:00:00Z',15).toISOString(),'2029-01-15T11:00:00.000Z');
});
test('Readiness defaults off and redirect accepts exact environment and payment',()=>{
 assert.equal(barionConfig({}).ready,false);assert.equal(barionConfig({...env,BARION_RECURRING_ENABLED:'false'}).ready,false);assert.equal(barionConfig(env).ready,true);
 const id=crypto.randomUUID(),config=barionConfig(env);
 assert(gatewayUrl('https://secure.barion.com/Pay?Id='+id,config,id));
 for(const url of ['https://secure.barion.com.evil.example/Pay?Id='+id,'https://secure.test.barion.com/Pay?Id='+id,'https://secure.barion.com/Pay?Id='+crypto.randomUUID(),'http://secure.barion.com/Pay?Id='+id])assert.equal(gatewayUrl(url,config,id),null);
});
test('Barion state uses v4 + secret header; starts reuse fixed idempotency header',async()=>{
 const calls=[],id=crypto.randomUUID(),key=crypto.randomUUID();
 const api=createBarionClient({env,fetchImpl:async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({PaymentId:id})};}});
 await api.start({PaymentRequestId:id},key);await api.start({PaymentRequestId:id},key);await api.state(id);
 assert.equal(calls[0].options.headers['Idempotency-Key'],key);assert.equal(calls[1].options.body,calls[0].options.body);
 assert.equal(calls[2].url,'https://api.barion.com/v4/payment/'+id+'/paymentstate');assert.equal(calls[2].options.headers['x-pos-key'],env.BARION_POS_KEY);assert(!calls[2].url.includes(env.BARION_POS_KEY));
});
test('Payment validation binds success to currency, amount, order and payee',()=>{
 const id=crypto.randomUUID(),p={barion_payment_id:id,payment_request_id:id};
 const req={Transactions:[{POSTransactionId:id,Payee:'payee@example.test'}]};
 const tx={POSTransactionId:id,Total:6350,Currency:'HUF',Status:'Succeeded',TransactionType:'CardPayment',Payee:{Email:'payee@example.test'}};
 const state={PaymentId:id,PaymentRequestId:id,Total:6350,Currency:'HUF',PaymentType:'Immediate',Transactions:[tx]};
 assert.equal(validateSucceeded(state,p,req).valid,true);
 for(const patch of [{Total:1},{Currency:'EUR'},{PaymentRequestId:crypto.randomUUID()},{PaymentId:crypto.randomUUID()},{Transactions:[{...tx,Payee:{Email:'thief@example.test'}}]},{Transactions:[{...tx,Total:1}]},{Transactions:[{...tx,Status:'Prepared'}]}])assert(!validateSucceeded({...state,...patch},p,req).valid);
});
