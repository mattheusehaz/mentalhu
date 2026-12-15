'use strict';

const {pixelConfig}=require('./barion-pixel.cjs');

// Official contracts: https://docs.barion.com/Calling_the_API
// https://docs.barion.com/Payment-PaymentState-v4
// https://docs.barion.com/Token_payment_3D_Secure
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BARION_ID=/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const error=(code,{uncertain=false,status=503}={})=>Object.assign(new Error(code),{code,uncertain,httpStatus:status});
const enabled=value=>['1','true'].includes(String(value||'').toLowerCase());
function barionConfig(env=process.env,{mode='recurring'}={}) {
 const environment=env.BARION_ENVIRONMENT==='production'?'production':'sandbox';
 const explicitEnvironment=['production','sandbox'].includes(env.BARION_ENVIRONMENT);
 const posKey=String(env.BARION_POS_KEY||'').trim();
 const payee=String(env.BARION_PAYEE_EMAIL||'').trim().toLowerCase();
 const credentials=BARION_ID.test(posKey)&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payee);
 const flags=enabled(env.BARION_PAYMENTS_ENABLED)&&(mode==='one_time'||enabled(env.BARION_RECURRING_ENABLED));
 const pixel=pixelConfig(env);
 const pixelConfigured=pixel.enabled&&!pixel.invalid_override&&pixel.environment===environment;
 return {environment,posKey,payee,credentials,ready:explicitEnvironment&&credentials&&flags&&pixelConfigured,pixel_configured:pixelConfigured,
  payments_enabled:enabled(env.BARION_PAYMENTS_ENABLED),recurring_enabled:enabled(env.BARION_RECURRING_ENABLED),
  api:environment==='production'?'https://api.barion.com':'https://api.test.barion.com',
  gatewayHost:environment==='production'?'secure.barion.com':'secure.test.barion.com'};
}
function gatewayUrl(value,config,paymentId) {
 try{const u=new URL(value);if(u.protocol!=='https:'||u.hostname!==config.gatewayHost||u.port||u.username||u.password||u.hash||u.pathname.toLowerCase()!=='/pay')return null;
 const id=u.searchParams.get('Id')||u.searchParams.get('id');
 if(!BARION_ID.test(id||'')||normalizeId(id)!==normalizeId(paymentId))return null;
 return u.href;
 }catch{return null;}
}
const normalizeId=value=>String(value||'').replace(/-/g,'').toLowerCase();
function createBarionClient({env=process.env,fetchImpl=fetch,mode='recurring'}={}) {
 const config=barionConfig(env,{mode});
 async function request(url,options) {
  let response;try{response=await fetchImpl(url,{...options,signal:AbortSignal.timeout(10000),redirect:'error'});}catch{throw error('BARION_RESULT_UNCERTAIN',{uncertain:true});}
  let body;try{body=await response.json();}catch{throw error('BARION_RESULT_UNCERTAIN',{uncertain:true});}
  if(!response.ok){
   if(response.status===409||response.status===429||response.status>=500)throw error('BARION_RETRY_LATER',{uncertain:true});
   const codes=Array.isArray(body?.Errors)?body.Errors.map(x=>String(x?.ErrorCode||'')).filter(x=>/^[A-Za-z0-9_]{2,100}$/.test(x)):[];
   throw Object.assign(error('BARION_REJECTED',{status:502}),{barionCodes:codes});
  }
  if(!body||typeof body!=='object')throw error('BARION_RESULT_UNCERTAIN',{uncertain:true});
  if(body.Errors?.length)throw Object.assign(error('BARION_REJECTED',{status:502}),{barionCodes:body.Errors.map(x=>String(x?.ErrorCode||'')).filter(x=>/^[A-Za-z0-9_]{2,100}$/.test(x))});
  return body;
 }
 return {config,
  async start(payload,idempotencyKey){
   if(!config.ready)throw error('PAYMENTS_NOT_CONFIGURED');
   if(!UUID.test(idempotencyKey))throw error('INVALID_IDEMPOTENCY_KEY');
   return request(config.api+'/v2/Payment/Start',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':idempotencyKey},body:JSON.stringify({...payload,POSKey:config.posKey})});
  },
  async state(paymentId){
   if(!config.ready)throw error('PAYMENTS_NOT_CONFIGURED');
   if(!BARION_ID.test(paymentId||''))throw error('INVALID_PAYMENT_ID');
   return request(config.api+'/v4/payment/'+encodeURIComponent(paymentId)+'/paymentstate',{method:'GET',headers:{'x-pos-key':config.posKey,Accept:'application/json'}});
  }
 };
}
module.exports={createBarionClient,barionConfig,gatewayUrl,normalizeId,UUID,BARION_ID,enabled};
