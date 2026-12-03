'use strict';

// Request contract: owner-supplied eCÉG "Külső számlabeküldési API", v1.
// Response aliases are limited to the existing eTIX adapter at:
// mattheusehaz/etix@22ca67d54176e5829ad093e05a1f0d22f5cd9fe4/eceg-invoicing.mjs
// That source and v1 document do not provide a literal server response schema or
// a remote connection ID. Unknown/conflicting responses require reconciliation.
const crypto=require('node:crypto');
const {UUID,BARION_ID}=require('./barion.cjs');

const ENDPOINT='https://belepes.eceg.hu/invoice-api.php';
const JSON_LIMIT=1024*1024,PDF_LIMIT=8*1024*1024;
const REMOTE_ID=/^[A-Za-z0-9_-]{32}$/;
const EXTERNAL_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const COMPANY_ID=/^[1-9]\d{0,14}$/;
const FINAL_MODES=new Set(['issue','issued','finalize','final','finalized']);
const NAV_STATES=new Set(['QUEUED','SENDING','PENDING','DONE','REJECTED','UNKNOWN']);
const VAT_CODES=new Set(['27','18','5','0','AAM','TAM','KBAET','EAM','EUFAD37','HO','ATK','FAD']);
const trueValue=value=>['1','true'].includes(String(value||'').toLowerCase());
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'||typeof value==='number'?String(value):'';
function failure(code,{httpStatus=502,retryable=false,uncertain=false,retryAfter=0}={}){
  // Never attach URLs, API response text, billing data, a key, or a fetch cause.
  return Object.assign(new Error(code),{code,httpStatus,retryable,uncertain,retryAfter});
}
function ecegConfig(env=process.env){
  const requestedUrl=String(env.ECEG_API_URL||ENDPOINT).trim();
  const companyId=String(env.ECEG_COMPANY_ID||'').trim();
  const key=String(env.ECEG_API_KEY||'').trim();
  const endpointValid=requestedUrl===ENDPOINT;
  const credentials=COMPANY_ID.test(companyId)&&/^eceg_invoice_[A-Za-z0-9_-]+$/.test(key)&&key.length>=30&&key.length<=500;
  const configured=endpointValid&&credentials;
  // Internal configuration only: keyFingerprint must not enter public responses.
  // A key belongs to one connection; rotating it requires explicit reconciliation.
  return Object.freeze({url:ENDPOINT,endpointValid,companyId:COMPANY_ID.test(companyId)?companyId:'',configured,ready:configured,
    enabled:trueValue(env.ECEG_INVOICING_ENABLED),keyFingerprint:configured?crypto.createHash('sha256').update(key).digest('hex'):''});
}
function calendar(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw failure('ECEG_INVALID_DATE',{httpStatus:400});
  const parsed=new Date(value+'T12:00:00.000Z');
  if(!Number.isFinite(parsed.valueOf())||parsed.toISOString().slice(0,10)!==value)throw failure('ECEG_INVALID_DATE',{httpStatus:400});
  return value;
}
function validTimestamp(value){return value!==null&&value!==undefined&&value!==''&&Number.isFinite(new Date(value).valueOf());}
function buyerField(value,max){
  if(typeof value!=='string'||!value.trim()||Array.from(value.trim()).length>max||/[\u0000-\u001f\u007f]/.test(value))throw failure('ECEG_INVALID_BUYER',{httpStatus:400});
  return value.trim();
}
function buildInvoiceRequest({kind,payment,billing,deliveryDate,dueDate,note}={}){
  if(!['subscription','publication'].includes(kind)||!object(payment)||!object(billing))throw failure('ECEG_INVALID_SOURCE',{httpStatus:400});
  if(payment.environment!=='production'||payment.status!=='succeeded'||!validTimestamp(payment.applied_at)||!validTimestamp(payment.completed_at)||!UUID.test(String(payment.id||''))||!BARION_ID.test(String(payment.barion_payment_id||'')))throw failure('ECEG_UNVERIFIED_PAYMENT',{httpStatus:409});
  const net=kind==='subscription'?5000:10000,vat=net*27/100,gross=net+vat;
  if(payment.net!==net||payment.vat!==vat||payment.gross!==gross||payment.currency!=='HUF'||Number(payment.refund_amount||0)!==0||payment.refunded_at)throw failure('ECEG_PAYMENT_AMOUNT_REVIEW',{httpStatus:409});
  if(billing.billing_country!=='HU')throw failure('ECEG_INVALID_BUYER',{httpStatus:400});
  const buyer={name:buyerField(billing.billing_name,200),country:'HU',postal:buyerField(billing.billing_postal_code,4),city:buyerField(billing.billing_city,120),address:buyerField(billing.billing_address,250),status:'DOMESTIC',tax:buyerField(billing.billing_tax_number,13)};
  if(!/^\d{4}$/.test(buyer.postal)||!/^\d{8}-[1-5]-\d{2}$/.test(buyer.tax))throw failure('ECEG_INVALID_BUYER',{httpStatus:400});
  // The caller must persist a reviewed date policy. A payment date is not
  // automatically the VAT delivery date; pre-publication advances are separate.
  if(note!==undefined&&!safeString(note,1800))throw failure('ECEG_INVALID_NOTE',{httpStatus:400});
  const external_id=(kind==='subscription'?'MENTAL-SUB-':'MENTAL-PUB-')+payment.id.toLowerCase();
  const result={external_id,invoice:{buyer,delivery_date:calendar(deliveryDate),due_date:calendar(dueDate),currency:'HUF',payment:'OTHER',
    note:(note===undefined?'Barion-fizetéssel kiegyenlítve.':note.trim())+' MENTÁL.hu rendelés: '+payment.id+'. Barion fizetés: '+payment.barion_payment_id+'.',
    lines:[{name:kind==='subscription'?'MENTÁL.hu szolgáltatói megjelenés – 1 hónap':'MENTÁL.hu eseti szakértői cikkmegjelenés',unit:kind==='subscription'?'hó':'db',quantity:'1',price:String(net),vat_code:'27'}]}};
  validateInvoiceRequest(result);return result;
}
function hasOnly(value,allowed){return object(value)&&Object.keys(value).every(key=>allowed.includes(key));}
function safeString(value,max,{empty=false}={}){return typeof value==='string'&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)&&(empty||value.trim().length>0);}
function decimal(value,{positive=false}={}){return typeof value==='string'&&/^\d+(?:\.\d{1,6})?$/.test(value)&&Number.isFinite(Number(value))&&(!positive||Number(value)>0);}
function validateInvoiceRequest(payload){
  const invalid=()=>{throw failure('ECEG_INVALID_REQUEST',{httpStatus:400});};
  if(!hasOnly(payload,['external_id','invoice'])||typeof payload.external_id!=='string'||!EXTERNAL_ID.test(payload.external_id))invalid();
  const invoice=payload.invoice;
  if(!hasOnly(invoice,['buyer','delivery_date','due_date','currency','payment','note','lines','exchange_rate','exchange_source']))invalid();
  calendar(invoice.delivery_date);calendar(invoice.due_date);
  if(invoice.currency!=='HUF'||!['TRANSFER','CASH','CARD','OTHER'].includes(invoice.payment))invalid();
  if(invoice.exchange_rate!==undefined&&invoice.exchange_rate!=='1')invalid();
  if(invoice.exchange_source!==undefined&&!safeString(invoice.exchange_source,200))invalid();
  if(invoice.note!==undefined&&!safeString(invoice.note,2000,{empty:true}))invalid();
  const buyer=invoice.buyer;
  if(!hasOnly(buyer,['name','country','postal','city','address','status','tax','eu_tax','bank'])||buyer.country!=='HU'||buyer.status!=='DOMESTIC')invalid();
  for(const field of ['name','country','postal','city','address','status','tax'])if(!safeString(buyer[field],250))invalid();
  if(!/^\d{4}$/.test(buyer.postal)||!/^\d{8}-[1-5]-\d{2}$/.test(buyer.tax))invalid();
  for(const field of ['eu_tax','bank'])if(buyer[field]!==undefined&&!safeString(buyer[field],200,{empty:true}))invalid();
  if(!Array.isArray(invoice.lines)||invoice.lines.length<1||invoice.lines.length>100)invalid();
  for(const line of invoice.lines){
    if(!hasOnly(line,['name','unit','quantity','price','vat_code'])||!safeString(line.name,1000)||!safeString(line.unit,100)||!decimal(line.quantity,{positive:true})||!decimal(line.price)||!VAT_CODES.has(line.vat_code))invalid();
  }
  let bytes;try{bytes=Buffer.byteLength(JSON.stringify(payload),'utf8');}catch{invalid();}
  if(bytes>JSON_LIMIT)throw failure('ECEG_REQUEST_TOO_LARGE',{httpStatus:413});
  return payload;
}
function exact(values,normalize,code,{required=true}={}){
  const normalized=values.filter(value=>value!==undefined&&value!==null&&value!=='').map(normalize);
  if(!normalized.length){if(required)throw failure(code);return '';}
  if(normalized.some(value=>!value||value!==normalized[0]))throw failure(code);
  return normalized[0];
}
function normalizeConnection(response,expectedCompanyId,{requireFinal=true}={}){
  if(!COMPANY_ID.test(String(expectedCompanyId||'')))throw failure('ECEG_EXPECTED_COMPANY_INVALID',{httpStatus:400});
  if(!object(response)||response.ok!==true)throw failure('ECEG_CONNECTION_RESPONSE');
  const company=response.company,connection=response.connection;
  const companyId=exact([object(company)?company.id:company,company?.company_id,connection?.company_id,response.company_id],text,'ECEG_COMPANY_SHAPE');
  if(companyId!==String(expectedCompanyId))throw failure('ECEG_COMPANY_MISMATCH');
  const environment=exact([connection?.environment,response.environment,connection?.env,response.env],value=>text(value).toLowerCase(),'ECEG_ENVIRONMENT_SHAPE');
  const mode=exact([connection?.mode,response.mode],value=>{const raw=text(value).toLowerCase();return FINAL_MODES.has(raw)?'final':raw;},'ECEG_MODE_SHAPE');
  if(!['live','test'].includes(environment))throw failure('ECEG_ENVIRONMENT_SHAPE');
  if(mode!=='draft'&&!FINAL_MODES.has(mode))throw failure('ECEG_MODE_SHAPE');
  if(requireFinal&&environment!=='live')throw failure('ECEG_NOT_LIVE');
  if(requireFinal&&!FINAL_MODES.has(mode))throw failure('ECEG_NOT_FINAL_MODE');
  return {companyId,environment,mode};
}
function money(value){
  if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)return String(value);
  if(typeof value==='string'&&/^\d+(?:\.0{1,6})?$/.test(value)&&Number.isSafeInteger(Number(value)))return String(Number(value));
  return '';
}
function totalCandidates(invoice,key){
  const totals=invoice.totals||{},amounts=invoice.amounts||{};
  return [invoice[key],invoice[key+'_total'],invoice['total_'+key],invoice[key+'_huf'],invoice[key+'_amount'],invoice[key+'_total_huf'],totals[key],totals[key+'_total'],totals['total_'+key],totals[key+'_huf'],totals[key+'_amount'],amounts[key],amounts[key+'_total']];
}
function normalizeInvoice(response,expected){
  if(!object(expected)||!EXTERNAL_ID.test(expected.externalId||'')||expected.currency!=='HUF'||![expected.net,expected.vat,expected.gross].every(value=>Number.isSafeInteger(value)&&value>=0)||expected.net+expected.vat!==expected.gross)throw failure('ECEG_EXPECTED_INVOICE_INVALID',{httpStatus:400});
  let identity;
  try{identity=normalizeConnection(response,expected.companyId,{requireFinal:false});}catch(error){error.uncertain=true;throw error;}
  if(identity.environment!=='live')throw failure('ECEG_NOT_LIVE',{uncertain:true});
  const invoice=response.invoice,candidate=invoice?.id;
  if(typeof candidate!=='string'||!REMOTE_ID.test(candidate)||(expected.invoiceId&&candidate!==expected.invoiceId))throw failure('ECEG_INVOICE_ID_MISMATCH',{uncertain:true});
  if(invoice.external_id!==expected.externalId)throw failure('ECEG_EXTERNAL_ID_MISMATCH',{uncertain:true});
  try{
    const status=exact([invoice.status,invoice.state],value=>text(value).toLowerCase(),'ECEG_INVOICE_STATE');
    if(!['draft','issued'].includes(status))throw failure('ECEG_INVOICE_STATE');
    if(text(invoice.currency).toUpperCase()!=='HUF')throw failure('ECEG_CURRENCY_MISMATCH');
    const gross=exact(totalCandidates(invoice,'gross'),money,'ECEG_GROSS_SHAPE');
    const net=exact(totalCandidates(invoice,'net'),money,'ECEG_NET_SHAPE',{required:false}),vat=exact(totalCandidates(invoice,'vat'),money,'ECEG_VAT_SHAPE',{required:false});
    if(gross!==String(expected.gross)||(net&&net!==String(expected.net))||(vat&&vat!==String(expected.vat)))throw failure('ECEG_TOTAL_MISMATCH');
    const number=exact([invoice.number,invoice.invoice_number,invoice.serial_number,invoice.invoice_no],text,'ECEG_NUMBER_SHAPE',{required:status==='issued'});
    if(number.length>150||/[\u0000-\u001f\u007f]/.test(number))throw failure('ECEG_NUMBER_SHAPE');
    const nav=exact([invoice.nav_status,invoice.nav_state,invoice.nav_delivery_status,invoice.nav?.status,invoice.nav?.state,typeof invoice.nav==='string'?invoice.nav:undefined],value=>text(value).toUpperCase(),'ECEG_NAV_SHAPE',{required:false});
    if(nav&&!NAV_STATES.has(nav))throw failure('ECEG_NAV_SHAPE');
    return {invoice_id:candidate,invoice_status:status,invoice_number:number,nav_status:nav,company_id:identity.companyId,environment:identity.environment,connection_mode:identity.mode};
  }catch(error){error.uncertain=true;error.invoiceId=candidate;throw error;}
}
function retryAfter(headers,now=Date.now()){
  const value=headers.get('retry-after')||'';
  const seconds=/^\d+$/.test(value)?Number(value):Math.ceil((Date.parse(value)-now)/1000);
  return Number.isSafeInteger(seconds)&&seconds>0?Math.min(seconds,2147483647):0;
}
async function abortable(promise,signal){
  if(signal.aborted)throw failure('ECEG_TIMEOUT',{retryable:true});
  return new Promise((resolve,reject)=>{
    const aborted=()=>reject(failure('ECEG_TIMEOUT',{retryable:true}));signal.addEventListener('abort',aborted,{once:true});
    Promise.resolve(promise).then(value=>{signal.removeEventListener('abort',aborted);resolve(value);},error=>{signal.removeEventListener('abort',aborted);reject(error);});
  });
}
async function limitedBody(response,max,signal){
  if(Number(response.headers.get('content-length'))>max){void response.body?.cancel().catch(()=>{});throw failure('ECEG_RESPONSE_TOO_LARGE');}
  if(!response.body)throw failure('ECEG_EMPTY_RESPONSE');
  const reader=response.body.getReader(),chunks=[];let size=0;
  try{
    for(;;){
      const {done,value}=await abortable(reader.read(),signal);if(done)break;
      if(!(value instanceof Uint8Array))throw failure('ECEG_INVALID_RESPONSE_BODY');
      size+=value.length;if(size>max)throw failure('ECEG_RESPONSE_TOO_LARGE');chunks.push(Buffer.from(value));
    }
    if(!size)throw failure('ECEG_EMPTY_RESPONSE');return Buffer.concat(chunks,size);
  }catch(error){void reader.cancel().catch(()=>{});throw error;}
  finally{try{reader.releaseLock();}catch{}}
}
function createEcegClient({env=process.env,fetchImpl=globalThis.fetch,timeoutMs=12000}={}){
  const config=ecegConfig(env),key=config.configured?String(env.ECEG_API_KEY).trim():'';
  if(typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw failure('ECEG_INVALID_CLIENT',{httpStatus:400});
  async function request(resource,{id,payload,pdf=false}={}){
    if(!config.configured)throw failure('ECEG_NOT_CONFIGURED',{httpStatus:503});
    const mutating=resource==='invoices';
    if(mutating&&!config.enabled)throw failure('ECEG_DISABLED',{httpStatus:503});
    if(['invoice','pdf'].includes(resource)&&(typeof id!=='string'||!REMOTE_ID.test(id)))throw failure('ECEG_INVALID_INVOICE_ID',{httpStatus:400});
    if(mutating)validateInvoiceRequest(payload);
    const url=new URL(ENDPOINT);url.searchParams.set('resource',resource);if(id!==undefined)url.searchParams.set('id',id);
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
    let response;
    try{
      try{response=await abortable(fetchImpl(url.href,{method:mutating?'POST':'GET',headers:{Authorization:'Bearer '+key,Accept:pdf?'application/pdf':'application/json',...(mutating?{'Content-Type':'application/json; charset=utf-8'}:{})},...(mutating?{body:JSON.stringify(payload)}:{}),redirect:'error',signal:controller.signal}),controller.signal);}
      catch(error){throw failure(error.code==='ECEG_TIMEOUT'?'ECEG_TIMEOUT':'ECEG_NETWORK',{httpStatus:503,retryable:true,uncertain:mutating});}
      if(!response.ok){
        const status=response.status,backoff=retryAfter(response.headers);void response.body?.cancel().catch(()=>{});
        const retryable=status===429||status>=500;
        throw failure('ECEG_HTTP_'+status,{httpStatus:status===429?503:502,retryable,uncertain:mutating&&(status>=500||status===409||status>=300&&status<400),retryAfter:backoff});
      }
      if(!(mutating?[200,201]:[200]).includes(response.status)){void response.body?.cancel().catch(()=>{});throw failure('ECEG_RESPONSE_STATUS',{uncertain:mutating});}
      let bytes;
      try{bytes=await limitedBody(response,pdf?PDF_LIMIT:JSON_LIMIT,controller.signal);}
      catch(error){
        if(error.code?.startsWith('ECEG_')){error.uncertain=mutating;throw error;}
        throw failure('ECEG_RESPONSE_READ',{retryable:true,uncertain:mutating});
      }
      if(pdf){
        if(!/^application\/pdf\b/i.test(response.headers.get('content-type')||'')||bytes.subarray(0,5).toString('ascii')!=='%PDF-')throw failure('ECEG_INVALID_PDF');
        return {data:bytes,mime_type:'application/pdf'};
      }
      if(!/^application\/json\b/i.test(response.headers.get('content-type')||''))throw failure('ECEG_RESPONSE_CONTENT_TYPE',{uncertain:mutating});
      let result;try{result=JSON.parse(bytes.toString('utf8'));}catch{throw failure('ECEG_INVALID_JSON',{uncertain:mutating});}
      if(!object(result)||result.ok!==true)throw failure('ECEG_REJECTED_RESPONSE',{uncertain:mutating});
      return result;
    }finally{clearTimeout(timer);}
  }
  return {config,
    connection:async(options={})=>normalizeConnection(await request('connection'),config.companyId,options),
    createInvoice:payload=>request('invoices',{payload}),
    getInvoice:id=>request('invoice',{id}),
    downloadPdf:id=>request('pdf',{id,pdf:true})};
}

module.exports={ENDPOINT,JSON_LIMIT,PDF_LIMIT,ecegConfig,buildInvoiceRequest,validateInvoiceRequest,normalizeConnection,normalizeInvoice,createEcegClient};
