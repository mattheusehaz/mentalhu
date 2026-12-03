'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {createProviderPublicationService,PLAN,LIMITS,TERMS_VERSION,characterCount,cleanText,imageMetadata,validateBilling,monthKey,validatePaymentState,publicPayment,snapshotHash}=require('../lib/provider-publications.cjs');
const {PUBLICATION_TERMS_VERSION}=require('../lib/provider-publication-terms.cjs');
const env={NODE_ENV:'test',BARION_ENVIRONMENT:'production',BARION_POS_KEY:crypto.randomUUID(),BARION_PAYEE_EMAIL:'merchant@example.test',BARION_PAYMENTS_ENABLED:'1',BARION_RECURRING_ENABLED:'0',BARION_PIXEL_ID:'BP-1234567890-01'};
const options={pool:null,dbState:{ready:true},accounts:{},auth:null,secret:crypto.randomBytes(32).toString('hex'),baseUrl:'https://mental.example.test',env};
const billing={billing_name:'Teszt Szolgáltató Kft.',billing_tax_number:'12345678-2-42',billing_postal_code:'1011',billing_city:'Budapest',billing_address:'Teszt utca 1.',billing_country:'HU',terms_accepted:true,privacy_accepted:true,service_start_accepted:true,rights_accepted:true};

 test('Fixed member price, separate list price, limits and legal version are immutable',()=>{
  assert.deepEqual(PLAN,{net:10000,vat:2700,vat_rate:27,gross:12700,reference_net:30000,currency:'HUF',recurring:false});
  assert(Object.isFrozen(PLAN));assert(Object.isFrozen(LIMITS));assert.equal(LIMITS.characters,5000);assert.equal(LIMITS.images,3);assert.equal(LIMITS.image_bytes,5242880);assert.equal(LIMITS.monthly,2);assert.equal(TERMS_VERSION,PUBLICATION_TERMS_VERSION);
 });
 test('Character counting counts code points, preserves interior whitespace and normalizes newlines',()=>{
  assert.equal(characterCount('😀 a'),3);
  const value=cleanText({title:'Teszt',excerpt:'egy kettő',body:('😀 '.repeat(2493)).slice(0,-1)+'a'});
  assert.equal(value.char_count,5000);assert.equal(characterCount(value.title+value.excerpt+value.body),5000);
  assert.throws(()=>cleanText({...value,body:value.body+'😀'}),/nem módosítható/); // Generated counts cannot be supplied by a caller.
  assert.throws(()=>cleanText({title:value.title,excerpt:value.excerpt,body:value.body+'😀'}),{code:'TEXT_LIMIT_EXCEEDED'});
  assert.equal(cleanText({title:'e\u0301kezet',body:'egy\r\n\r\nkettő'}).title,'ékezet');assert.equal(cleanText({body:'egy\r\n\r\nkettő'}).body,'egy\n\nkettő');
 });
 test('Manuscript inputs cannot overwrite identity, approval, status or server price',()=>{
  for(const field of ['account_id','listing_id','status','approved_revision','gross','char_count'])assert.throws(()=>cleanText({title:'Teszt',body:'szöveg',[field]:'forged'}),{code:'FIELD_NOT_ALLOWED'});
  assert.throws(()=>cleanText({body:'secret\0text'}),{code:'INVALID_PUBLICATION'});assert.throws(()=>cleanText({title:'x'.repeat(201)}),{code:'INVALID_PUBLICATION'});assert.throws(()=>cleanText({excerpt:'x'.repeat(501)}),{code:'INVALID_PUBLICATION'});
 });
 test('Image descriptions have a separate combined budget and use code points',()=>{
  const allowed=imageMetadata({alt_text:'😀'.repeat(200),caption:'b'.repeat(200),credit:'c'.repeat(200)});assert.equal(characterCount(allowed.alt_text+allowed.caption+allowed.credit),600);
  assert.throws(()=>imageMetadata({alt_text:'a'.repeat(200),caption:'b'.repeat(201),credit:'c'.repeat(200)}),{code:'IMAGE_TEXT_TOO_LONG'});
  assert.throws(()=>imageMetadata({alt_text:'x'.repeat(201)}),{code:'INVALID_PUBLICATION'});
 });
 test('Billing requires four explicit acknowledgements and validated Hungarian business fields',()=>{
  assert.equal(validateBilling(billing).billing_country,'HU');
  for(const key of ['terms_accepted','privacy_accepted','service_start_accepted','rights_accepted'])for(const wrong of [false,'true',1,undefined])assert.throws(()=>validateBilling({...billing,[key]:wrong}),{code:'CONSENT_REQUIRED'});
  for(const replacement of [{billing_tax_number:'123'},{billing_tax_number:'12345678-9-42'},{billing_country:'US'},{billing_postal_code:'1a11'}])assert.throws(()=>validateBilling({...billing,...replacement}),{code:'INVALID_BILLING'});
  const value=validateBilling({...billing,gross:1,account_id:999,recurring_accepted:true});assert(!Object.hasOwn(value,'gross'));assert(!Object.hasOwn(value,'account_id'));assert(!Object.hasOwn(value,'recurring_accepted'));
 });
 test('Calendar quotas use Budapest midnight during winter and summer',()=>{
  for(const [stamp,month] of [['2027-01-31T22:59:59Z','2027-01'],['2027-01-31T23:00:00Z','2027-02'],['2027-06-30T21:59:59Z','2027-06'],['2027-06-30T22:00:00Z','2027-07'],['2027-12-31T23:00:00Z','2028-01']])assert.equal(monthKey(stamp),month);
 });
 test('One-time orders contain no manuscript data or recurring mandate, even with recurring disabled',()=>{
  const service=createProviderPublicationService(options),id=crypto.randomUUID(),publicationId=crypto.randomUUID(),request=service._test.paymentRequest(id,publicationId,'member@example.test');
  assert.equal(service._test.config.ready,true);assert.equal(service._test.config.recurring_enabled,false);assert.equal(request.Transactions[0].Total,12700);assert.equal(request.Transactions[0].Payee,env.BARION_PAYEE_EMAIL);assert.equal(request.PaymentRequestId,id);assert.equal(request.Transactions[0].POSTransactionId,id);assert.equal(request.PayerHint,'member@example.test');
  for(const key of ['InitiateRecurrence','RecurrenceId','RecurrenceType','TraceId','PurchaseInformation','POSKey'])assert(!Object.hasOwn(request,key),key);
  assert.equal(request.RedirectUrl,'https://mental.example.test/fiokom/cikkfizetes?id='+publicationId);assert.equal(request.CallbackUrl,'https://mental.example.test/api/barion/publications/callback');
  assert(!JSON.stringify(request).includes('billing_tax_number'));assert.equal(request.Transactions[0].Items[0].ItemTotal,PLAN.gross);
 });
 test('Secrets and URL boundaries fail closed and ciphertext is authenticated',()=>{
  assert.throws(()=>createProviderPublicationService({...options,secret:'short'}),/PUBLICATION_SECRET_REQUIRED/);
  for(const baseUrl of ['https://user:pass@example.test','https://mental.example.test/other','https://mental.example.test/?url=x','http://mental.example.test'])assert.throws(()=>createProviderPublicationService({...options,baseUrl}),/PUBLICATION_BASE_URL_INVALID/);
  const service=createProviderPublicationService(options),sealed=service._test.seal({billing_email:'example@example.test',value:'árvíztűrő'});assert(!sealed.includes('example@example.test'));assert.deepEqual(service._test.unseal(sealed),{billing_email:'example@example.test',value:'árvíztűrő'});
  const bytes=Buffer.from(sealed,'base64');bytes[bytes.length-1]^=1;assert.throws(()=>service._test.unseal(bytes.toString('base64')),{code:'PAYMENT_DATA_UNAVAILABLE'});
  assert.equal(createProviderPublicationService({...options,env:{...env,NODE_ENV:'production'}})._test.config.ready,false);
 });
 test('Success binds payment, order, original transaction, merchant and exact integer HUF price',()=>{
  const id=crypto.randomUUID(),gatewayId=crypto.randomUUID(),txId=crypto.randomUUID(),payment={payment_request_id:id,barion_payment_id:gatewayId},request={Transactions:[{POSTransactionId:id,Payee:'merchant@example.test'}]};
  const state={PaymentId:gatewayId,PaymentRequestId:id,Status:'Succeeded',PaymentType:'Immediate',Total:12700,Currency:'HUF',Transactions:[{TransactionId:txId,POSTransactionId:id,Total:12700,Currency:'HUF',Status:'Succeeded',TransactionType:'CardPayment',Payee:{Email:'Merchant@Example.Test'}}]};
  assert.equal(validatePaymentState(state,payment,request).valid,true);
  for(const [field,value] of [['PaymentId',crypto.randomUUID()],['PaymentRequestId',crypto.randomUUID()],['PaymentType','Reservation'],['Total',12699.99],['Currency','EUR']])assert.equal(validatePaymentState({...state,[field]:value},payment,request).valid,false,field);
  for(const [field,value] of [['TransactionId',null],['POSTransactionId','wrong'],['Total',12700.01],['Status','Prepared'],['Currency','EUR'],['TransactionType','Fee'],['Payee',{Email:'foreign@example.test'}]])assert.equal(validatePaymentState({...state,Transactions:[{...state.Transactions[0],[field]:value}]},payment,request).valid,false,field);
  assert.equal(validatePaymentState({...state,PaymentId:undefined},{...payment,barion_payment_id:undefined},request).valid,false);
 });
 test('Public payment projection omits encrypted order data and exposes only actual issued documents',()=>{
  const source={id:crypto.randomUUID(),status:'pending',gross:12700,currency:'HUF',gateway_url:'https://secure.barion.com/Pay?Id=1',request_ciphertext:'secret',billing_ciphertext:'secret',merchant_fingerprint:'secret',invoice_status:'pending',invoice_url:'https://issuer.example.test/not-issued',credit_note_url:'https://issuer.example.test/not-credited'};
  const projected=publicPayment(source);for(const field of ['request_ciphertext','billing_ciphertext','merchant_fingerprint'])assert(!Object.hasOwn(projected,field));assert.equal(projected.invoice_url,null);assert.equal(projected.credit_note_url,null);
  const finished=publicPayment({...source,status:'succeeded',invoice_status:'credited',invoice_number:'INV-1',credit_note_number:'CR-1'});assert.equal(finished.gateway_url,null);assert.equal(finished.invoice_url,source.invoice_url);assert.equal(finished.credit_note_url,source.credit_note_url);
 });
 test('Approval hashes are stable across JSON object order but include image order, bytes digest and text',()=>{
  const a={revision:'abc',title:'Teszt',images:[{id:'a',sha256:'first',position:0},{id:'b',sha256:'second',position:1}]};
  const b={images:[{position:0,sha256:'first',id:'a'},{sha256:'second',id:'b',position:1}],title:'Teszt',revision:'abc'};
  assert.equal(snapshotHash(a),snapshotHash(b));assert.notEqual(snapshotHash(a),snapshotHash({...a,title:'Más'}));assert.notEqual(snapshotHash(a),snapshotHash({...a,images:[...a.images].reverse()}));
 });
