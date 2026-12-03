'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {ENDPOINT,JSON_LIMIT,PDF_LIMIT,ecegConfig,buildInvoiceRequest,validateInvoiceRequest,normalizeConnection,normalizeInvoice,createEcegClient}=require('../lib/eceg-invoices.cjs');

// Every transport is injected. No eCÉG request, invoice, or email is created.
const env={ECEG_API_URL:ENDPOINT,ECEG_COMPANY_ID:'1',ECEG_API_KEY:'eceg_invoice_'+('synthetic_').repeat(6),ECEG_INVOICING_ENABLED:'1'};
const billing={billing_name:'Izolált Tesztvevő Kft.',billing_country:'HU',billing_postal_code:'1111',billing_city:'Budapest',billing_address:'Minta utca 1.',billing_tax_number:'12345678-2-41'};
const payment={id:'11111111-1111-4111-8111-111111111111',environment:'production',status:'succeeded',applied_at:'2026-12-03T22:30:01Z',completed_at:'2026-12-03T22:30:00Z',barion_payment_id:'22222222222242228222222222222222',net:5000,vat:1350,gross:6350,currency:'HUF',refund_amount:0};
const input={kind:'subscription',payment,billing,deliveryDate:'2026-12-04',dueDate:'2026-12-03'};
const connection={ok:true,company:{id:1},connection:{mode:'issue',environment:'live'}};
const remote='a'.repeat(32);
const expected={companyId:'1',externalId:'MENTAL-SUB-'+payment.id,net:5000,vat:1350,gross:6350,currency:'HUF'};
const invoiceResponse={...connection,created:true,replayed:false,invoice:{id:remote,external_id:expected.externalId,status:'issued',currency:'HUF',number:'SYNTHETIC-2026-1',totals:{net:'5000.00',vat:'1350.00',gross:'6350.00'},nav_status:'QUEUED'}};
const json=(value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json; charset=utf-8',...headers}});
const pdf=()=>new Response('%PDF-1.7\nSynthetic fixture only\n%%EOF',{status:200,headers:{'Content-Type':'application/pdf'}});
const errorCode=(code,extra={})=>error=>{assert.equal(error.code,code);for(const [key,value] of Object.entries(extra))assert.equal(error[key],value,key);return true;};

test('eCÉG credentials bind one explicit company and fixed HTTPS endpoint; disabled jobs retain read access',async()=>{
  assert.equal(ecegConfig({}).configured,false);
  const config=ecegConfig(env);assert.equal(config.configured,true);assert.equal(config.ready,true);assert.equal(config.enabled,true);assert.equal(config.companyId,'1');assert.equal(config.keyFingerprint,crypto.createHash('sha256').update(env.ECEG_API_KEY).digest('hex'));assert(!JSON.stringify(config).includes(env.ECEG_API_KEY));assert(!Object.hasOwn(config,'key'));
  for(const ECEG_API_URL of ['http://belepes.eceg.hu/invoice-api.php','https://belepes.eceg.hu.evil.example/invoice-api.php','https://attacker.example/invoice-api.php',ENDPOINT+'?resource=connection',ENDPOINT+'#fragment','https://user:secret@belepes.eceg.hu/invoice-api.php'])assert.equal(ecegConfig({...env,ECEG_API_URL}).configured,false);
  for(const ECEG_COMPANY_ID of ['',0,'-1','1 OR 1=1','1.0'])assert.equal(ecegConfig({...env,ECEG_COMPANY_ID}).configured,false);
  for(const ECEG_API_KEY of ['','eceg_invoice_short',env.ECEG_API_KEY+'\r\nInjected: yes'])assert.equal(ecegConfig({...env,ECEG_API_KEY}).configured,false);
  assert.notEqual(config.keyFingerprint,ecegConfig({...env,ECEG_API_KEY:env.ECEG_API_KEY+'other'}).keyFingerprint,'Changing the connection key changes its immutable identity binding');
  const calls=[],client=createEcegClient({env:{...env,ECEG_INVOICING_ENABLED:'0'},fetchImpl:async(url)=>{calls.push(url);return url.includes('resource=pdf')?pdf():json(url.includes('resource=connection')?connection:invoiceResponse);}});
  assert.equal(client.config.ready,true);assert.equal(client.config.enabled,false);assert.equal((await client.connection()).companyId,'1');await client.getInvoice(remote);assert((await client.downloadPdf(remote)).data.subarray(0,5).equals(Buffer.from('%PDF-')));
  await assert.rejects(client.createInvoice(buildInvoiceRequest(input)),errorCode('ECEG_DISABLED'));assert.equal(calls.length,3,'Disabling submission does not remove existing invoice/PDF access');
});

test('Fixed subscription/publication requests preserve explicit dates, B2B buyer, decimals and external identity',()=>{
  const request=buildInvoiceRequest(input);assert.deepEqual(request,buildInvoiceRequest(structuredClone(input)));assert.equal(request.external_id,expected.externalId);
  assert.equal(request.invoice.delivery_date,'2026-12-04','An explicit delivery date is not silently replaced by the payment date');assert.equal(request.invoice.due_date,'2026-12-03');
  assert.deepEqual(request.invoice.buyer,{name:billing.billing_name,country:'HU',postal:'1111',city:'Budapest',address:'Minta utca 1.',status:'DOMESTIC',tax:'12345678-2-41'});
  assert.equal(request.invoice.payment,'OTHER');assert(request.invoice.note.includes('Barion-fizetéssel kiegyenlítve'));assert(!request.invoice.note.includes('bankkártyás'));
  assert.deepEqual([request.invoice.lines[0].quantity,request.invoice.lines[0].price,request.invoice.lines[0].vat_code],['1','5000','27']);
  const periodNote='Barion-fizetéssel kiegyenlítve. Elszámolási időszak: 2026-12-03 – 2027-01-03.';
  const withPeriod=buildInvoiceRequest({...input,note:periodNote});assert(withPeriod.invoice.note.startsWith(periodNote));assert(withPeriod.invoice.note.includes(payment.id));assert.deepEqual(withPeriod,buildInvoiceRequest({...structuredClone(input),note:periodNote}));
  assert.throws(()=>buildInvoiceRequest({...input,note:'x'.repeat(1801)}),errorCode('ECEG_INVALID_NOTE'));
  for(const field of ['number','issue_date','seller','company_id','environment','mode','gross','email','paid'])assert(!Object.hasOwn(request.invoice,field),'The eCÉG server owns '+field);
  const appearance=buildInvoiceRequest({...input,kind:'publication',payment:{...payment,net:10000,vat:2700,gross:12700}});assert.equal(appearance.external_id,'MENTAL-PUB-'+payment.id);assert.equal(appearance.invoice.lines[0].price,'10000');assert.equal(appearance.invoice.lines[0].unit,'db');assert.notEqual(appearance.external_id,request.external_id);
});

test('Unverified, sandbox, refunded, malformed buyer or ambiguous dates cannot create a request',()=>{
  for(const patch of [{environment:'sandbox'},{status:'pending'},{applied_at:null},{completed_at:null},{id:'invalid'},{barion_payment_id:''}])assert.throws(()=>buildInvoiceRequest({...input,payment:{...payment,...patch}}),errorCode('ECEG_UNVERIFIED_PAYMENT'));
  for(const patch of [{net:1},{vat:1},{gross:1},{currency:'EUR'},{refund_amount:1},{refunded_at:'2026-12-04T00:00:00Z'}])assert.throws(()=>buildInvoiceRequest({...input,payment:{...payment,...patch}}),errorCode('ECEG_PAYMENT_AMOUNT_REVIEW'));
  for(const patch of [{billing_country:'DE'},{billing_tax_number:''},{billing_postal_code:'11111'},{billing_name:'Minta\nRejtett sor'},{billing_address:''}])assert.throws(()=>buildInvoiceRequest({...input,billing:{...billing,...patch}}),errorCode('ECEG_INVALID_BUYER'));
  for(const date of [undefined,null,'','2026-02-29','2026-12-03T00:00:00Z','2026-13-01'])assert.throws(()=>buildInvoiceRequest({...input,deliveryDate:date}),errorCode('ECEG_INVALID_DATE'));
  assert.equal(buildInvoiceRequest({...input,deliveryDate:'2028-02-29'}).invoice.delivery_date,'2028-02-29');
});

test('Request validation rejects numbering/issuer overrides and number-vs-string replay changes',()=>{
  for(const change of [request=>{request.external_id=1;},request=>{request.company_id='2';},request=>{request.invoice.number='MY-NUMBER';},request=>{request.invoice.mode='issue';},request=>{request.invoice.lines[0].quantity=1;},request=>{request.invoice.lines[0].price=5000;},request=>{request.invoice.lines[0].price='5e3';},request=>{request.invoice.lines[0].quantity='0';},request=>{request.invoice.lines[0].vat_code='28';},request=>{request.invoice.buyer.status='PRIVATE_PERSON';}]){
    const request=buildInvoiceRequest(input);change(request);assert.throws(()=>validateInvoiceRequest(request),errorCode('ECEG_INVALID_REQUEST'));
  }
  const request=buildInvoiceRequest(input);request.invoice.lines[0].price='5000.000000';assert.equal(validateInvoiceRequest(request),request);request.invoice.lines[0].price='5000.0000000';assert.throws(()=>validateInvoiceRequest(request),errorCode('ECEG_INVALID_REQUEST'));
});

test('Connection responses use only known source fields and reject conflicts, wrong company and non-final modes',()=>{
  assert.deepEqual(normalizeConnection(connection,'1'),{companyId:'1',environment:'live',mode:'final'});
  for(const mode of ['issue','issued','finalize','final','finalized'])assert.equal(normalizeConnection({...connection,connection:{environment:'live',mode}},'1').mode,'final');
  assert.equal(normalizeConnection({...connection,connection:{mode:'draft',environment:'test'}},'1',{requireFinal:false}).environment,'test');
  assert.throws(()=>normalizeConnection(connection,'2'),errorCode('ECEG_COMPANY_MISMATCH'));
  assert.throws(()=>normalizeConnection({...connection,company_id:2},'1'),errorCode('ECEG_COMPANY_SHAPE'));
  assert.throws(()=>normalizeConnection({...connection,environment:'test'},'1'),errorCode('ECEG_ENVIRONMENT_SHAPE'));
  assert.throws(()=>normalizeConnection({...connection,connection:{mode:'draft',environment:'live'}},'1'),errorCode('ECEG_NOT_FINAL_MODE'));
  assert.throws(()=>normalizeConnection({...connection,connection:{mode:'issue',environment:'test'}},'1'),errorCode('ECEG_NOT_LIVE'));
  assert.throws(()=>normalizeConnection({...connection,connection:{mode:'custom-final',environment:'live'}},'1'),errorCode('ECEG_MODE_SHAPE'));
  assert.throws(()=>normalizeConnection({ok:true,data:connection},'1'),errorCode('ECEG_COMPANY_SHAPE'),'Unknown response envelopes are not guessed');
  assert(!Object.hasOwn(normalizeConnection(connection,'1'),'connectionId'),'No undocumented remote connection identity is fabricated');
});

test('Invoice normalization binds remote ID, company, external order and HUF totals without treating NAV queue as acceptance',()=>{
  const normalized=normalizeInvoice(invoiceResponse,expected);assert.deepEqual(normalized,{invoice_id:remote,invoice_status:'issued',invoice_number:'SYNTHETIC-2026-1',nav_status:'QUEUED',company_id:'1',environment:'live',connection_mode:'final'});
  const opaque='Ab9_-'.repeat(6)+'Az';assert.equal(opaque.length,32);assert.equal(normalizeInvoice({...invoiceResponse,invoice:{...invoiceResponse.invoice,id:opaque}},expected).invoice_id,opaque,'The documented 32-character ID is opaque, not assumed hexadecimal');
  assert.equal(normalizeInvoice(invoiceResponse,{...expected,invoiceId:remote}).invoice_id,remote);
  for(const [patch,code] of [[{id:'b'.repeat(32)},'ECEG_INVOICE_ID_MISMATCH'],[{external_id:'foreign-order'},'ECEG_EXTERNAL_ID_MISMATCH'],[{currency:'EUR'},'ECEG_CURRENCY_MISMATCH'],[{status:'paid'},'ECEG_INVOICE_STATE'],[{number:''},'ECEG_NUMBER_SHAPE'],[{nav_status:'ACCEPTED'},'ECEG_NAV_SHAPE'],[{totals:{gross:'1'}},'ECEG_TOTAL_MISMATCH'],[{totals:{}},'ECEG_GROSS_SHAPE']]){
    assert.throws(()=>normalizeInvoice({...invoiceResponse,invoice:{...invoiceResponse.invoice,...patch}},{...expected,invoiceId:remote}),errorCode(code,{uncertain:true}));
  }
  for(const gross of ['6350.01','6.35e3',-6350,NaN])assert.throws(()=>normalizeInvoice({...invoiceResponse,invoice:{...invoiceResponse.invoice,totals:{gross}}},expected),errorCode('ECEG_GROSS_SHAPE'));
  assert.throws(()=>normalizeInvoice({...invoiceResponse,invoice:{...invoiceResponse.invoice,gross:1}},expected),errorCode('ECEG_GROSS_SHAPE',{invoiceId:remote}),'Conflicting known aliases retain the known invoice ID for manual reconciliation');
  assert.throws(()=>normalizeInvoice({...invoiceResponse,invoice:{...invoiceResponse.invoice,external_id:'foreign-order'}},expected),error=>{assert.equal(error.code,'ECEG_EXTERNAL_ID_MISMATCH');assert.equal(error.invoiceId,undefined);return true;});
  const draft={...invoiceResponse,invoice:{...invoiceResponse.invoice,status:'draft',number:'',nav_status:''}};assert.equal(normalizeInvoice(draft,expected).invoice_status,'draft','A draft stays a draft and must not be announced as an issued invoice');
  for(const nav_status of ['REJECTED','UNKNOWN','DONE'])assert.equal(normalizeInvoice({...invoiceResponse,invoice:{...invoiceResponse.invoice,nav_status}},expected).nav_status,nav_status);
});

test('Transport has exact bearer-only URL/methods, forbids redirects and replays unchanged JSON',async()=>{
  const calls=[];const client=createEcegClient({env,fetchImpl:async(url,options)=>{calls.push({url,options});if(url.includes('resource=connection'))return json(connection);if(url.includes('resource=pdf'))return pdf();return json(invoiceResponse,options.method==='POST'?(calls.length===2?201:200):200);}});
  await client.connection();const request=buildInvoiceRequest(input);await client.createInvoice(request);await client.createInvoice(request);await client.getInvoice(remote);const downloaded=await client.downloadPdf(remote);
  assert.equal(calls[0].url,ENDPOINT+'?resource=connection');assert.equal(calls[1].url,ENDPOINT+'?resource=invoices');assert.equal(calls[3].url,ENDPOINT+'?resource=invoice&id='+remote);assert.equal(calls[4].url,ENDPOINT+'?resource=pdf&id='+remote);
  assert.deepEqual(calls.map(call=>call.options.method),['GET','POST','POST','GET','GET']);assert.equal(calls[1].options.body,calls[2].options.body);assert.equal(calls[1].options.headers['Content-Type'],'application/json; charset=utf-8');
  for(const call of calls){assert.equal(call.options.redirect,'error');assert.equal(call.options.headers.Authorization,'Bearer '+env.ECEG_API_KEY);assert(call.options.signal instanceof AbortSignal);assert(!call.url.includes(env.ECEG_API_KEY));assert(!call.options.headers.Cookie);}
  assert.equal(downloaded.mime_type,'application/pdf');assert(downloaded.data instanceof Buffer);assert(downloaded.data.toString().startsWith('%PDF-'));
  assert.equal(Object.keys(client).sort().join(','),'config,connection,createInvoice,downloadPdf,getInvoice','No guessed email, storno, list, external-ID lookup or destructive endpoint is exposed');
});

test('Invalid endpoint configuration, unknown resource IDs and disabled submissions never touch transport',async()=>{
  let calls=0;const fetchImpl=async()=>{calls++;throw Error('Forbidden network call');};
  const invalid=createEcegClient({env:{...env,ECEG_API_URL:'https://127.0.0.1/invoice-api.php'},fetchImpl});await assert.rejects(invalid.connection(),errorCode('ECEG_NOT_CONFIGURED'));
  const client=createEcegClient({env,fetchImpl});for(const id of [undefined,null,'',remote+'?other=1','https://evil.example/x','../'+remote]){await assert.rejects(client.getInvoice(id),errorCode('ECEG_INVALID_INVOICE_ID'));await assert.rejects(client.downloadPdf(id),errorCode('ECEG_INVALID_INVOICE_ID'));}
  const malformed=buildInvoiceRequest(input);malformed.invoice.mode='issue';await assert.rejects(client.createInvoice(malformed),errorCode('ECEG_INVALID_REQUEST'));assert.equal(calls,0);
});

test('HTTP conflicts are manual, rate limits and outages retry with immutable identity and Retry-After',async()=>{
  const request=buildInvoiceRequest(input);
  for(const [status,retryable,uncertain] of [[400,false,false],[401,false,false],[403,false,false],[404,false,false],[409,false,true],[422,false,false],[429,true,false],[503,true,true]]){
    const client=createEcegClient({env,fetchImpl:async()=>json({ok:false,code:'sensitive',message:env.ECEG_API_KEY},status,{'Retry-After':'120'})});
    await assert.rejects(client.createInvoice(request),error=>{assert.equal(error.code,'ECEG_HTTP_'+status);assert.equal(error.retryable,retryable);assert.equal(error.uncertain,uncertain);assert.equal(error.retryAfter,120);assert(!JSON.stringify(error).includes(env.ECEG_API_KEY));assert(!error.message.includes(env.ECEG_API_KEY));return true;});
  }
  const date=new Date(Date.now()+65000).toUTCString(),throttle=createEcegClient({env,fetchImpl:async()=>json({ok:false},429,{'Retry-After':date})});
  await assert.rejects(throttle.createInvoice(request),error=>{assert(error.retryAfter>=60&&error.retryAfter<=65);return true;});
  let calls=0;const redirected=createEcegClient({env,fetchImpl:async()=>{calls++;return new Response(null,{status:302,headers:{location:'https://attacker.example/steal'}});}});await assert.rejects(redirected.createInvoice(request),errorCode('ECEG_HTTP_302',{uncertain:true,retryable:false}));assert.equal(calls,1);
});

test('Unknown POST responses retain uncertainty and never expose upstream bodies or secret causes',async()=>{
  const request=buildInvoiceRequest(input);
  for(const [response,code] of [[()=>new Response(env.ECEG_API_KEY,{status:201,headers:{'Content-Type':'application/json'}}),'ECEG_INVALID_JSON'],[()=>new Response('{}',{status:201,headers:{'Content-Type':'text/html'}}),'ECEG_RESPONSE_CONTENT_TYPE'],[()=>json({ok:false,message:env.ECEG_API_KEY},201),'ECEG_REJECTED_RESPONSE'],[()=>new Response(null,{status:204}),'ECEG_RESPONSE_STATUS']]){
    const client=createEcegClient({env,fetchImpl:async()=>response()});await assert.rejects(client.createInvoice(request),error=>{assert.equal(error.code,code);assert.equal(error.uncertain,true);assert(!String(error.stack).includes(env.ECEG_API_KEY));assert(!JSON.stringify(error).includes(env.ECEG_API_KEY));return true;});
  }
  const network=createEcegClient({env,fetchImpl:async()=>{throw new Error('URL contains '+env.ECEG_API_KEY);}});await assert.rejects(network.createInvoice(request),errorCode('ECEG_NETWORK',{retryable:true,uncertain:true}));await assert.rejects(network.getInvoice(remote),errorCode('ECEG_NETWORK',{uncertain:false}));
});

test('JSON/PDF body caps cover both declared and streamed sizes; PDF must have correct type and signature',async()=>{
  const request=buildInvoiceRequest(input);
  const declared=createEcegClient({env,fetchImpl:async()=>new Response('{}',{status:201,headers:{'Content-Type':'application/json','Content-Length':String(JSON_LIMIT+1)}})});await assert.rejects(declared.createInvoice(request),errorCode('ECEG_RESPONSE_TOO_LARGE',{uncertain:true}));
  const chunked=createEcegClient({env,fetchImpl:async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array(JSON_LIMIT));controller.enqueue(new Uint8Array(1));controller.close();}}),{status:201,headers:{'Content-Type':'application/json'}})});await assert.rejects(chunked.createInvoice(request),errorCode('ECEG_RESPONSE_TOO_LARGE',{uncertain:true}));
  const hugePdf=createEcegClient({env,fetchImpl:async()=>new Response('%PDF-',{status:200,headers:{'Content-Type':'application/pdf','Content-Length':String(PDF_LIMIT+1)}})});await assert.rejects(hugePdf.downloadPdf(remote),errorCode('ECEG_RESPONSE_TOO_LARGE',{uncertain:false}));
  for(const [type,body] of [['application/pdf','<html>not a PDF</html>'],['text/html','%PDF-1.7'],['application/json','%PDF-1.7']]){const client=createEcegClient({env,fetchImpl:async()=>new Response(body,{status:200,headers:{'Content-Type':type}})});await assert.rejects(client.downloadPdf(remote),errorCode('ECEG_INVALID_PDF'));}
});

test('One deadline covers connection and stalled response bodies, without exposing lower-level errors',async()=>{
  const never=createEcegClient({env,timeoutMs:20,fetchImpl:()=>new Promise(()=>{})});await assert.rejects(never.createInvoice(buildInvoiceRequest(input)),errorCode('ECEG_TIMEOUT',{retryable:true,uncertain:true}));
  const body=createEcegClient({env,timeoutMs:20,fetchImpl:async()=>new Response(new ReadableStream({start(controller){controller.enqueue(Buffer.from('{'));}}),{status:201,headers:{'Content-Type':'application/json'}})});await assert.rejects(body.createInvoice(buildInvoiceRequest(input)),errorCode('ECEG_TIMEOUT',{retryable:true,uncertain:true}));
});
