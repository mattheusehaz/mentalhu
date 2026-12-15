'use strict';

const {freeLaunchActive} = require('./provider-promotions.cjs');
const PIXEL_ORIGIN='https://pixel.barion.com';
const PIXEL_PAGES=new Set(['/szolgaltatoi-elofizetes','/fiokom/elofizetes','/fiokom/cikkfizetes','/aszf','/fizetesi-tajekoztato','/fizetesi-adatkezeles']);
// This identifier is public browser configuration, supplied by the site owner.
// It is not a POSKey and cannot authorize a payment.
const PRODUCTION_PIXEL_ID='BP-1Hmbn0wbGR-58';
const PIXEL_VERSION='20261215-v1';
const validPixelId=value=>typeof value==='string'&&/^BP-[A-Za-z0-9]{10}-\d{2}$/.test(value);
const opaqueId=value=>/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value||'');
const paymentId=value=>/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(value||'');

function pixelConfig(env=process.env){
  const supplied=typeof env.BARION_PIXEL_ID==='string'?env.BARION_PIXEL_ID.trim():'';
  const explicit=Boolean(supplied);
  const validOverride=validPixelId(supplied);
  const invalidOverride=explicit&&!validOverride;
  const mode=env.BARION_PIXEL_MODE===undefined||env.BARION_PIXEL_MODE===''?'full':String(env.BARION_PIXEL_MODE).toLowerCase();
  const environment=['production','sandbox'].includes(env.BARION_PIXEL_ENVIRONMENT)?env.BARION_PIXEL_ENVIRONMENT:explicit&&env.BARION_ENVIRONMENT==='sandbox'?'sandbox':'production';
  // An old placeholder must not suppress the owner-approved public production
  // ID. Recovery retains both host locks and never supplies an ID to sandbox or
  // isolated tests. Payment activation still rejects the malformed override.
  const id=validOverride?supplied:env.NODE_ENV!=='test'&&environment==='production'?PRODUCTION_PIXEL_ID:'';
  const source=validOverride?'environment':id?'owner-default':env.NODE_ENV==='test'?'test-disabled':'unconfigured';
  return {id,mode:['full','base','off'].includes(mode)?mode:'off',environment,
    enabled:Boolean(id)&&['full','base'].includes(mode),host:validOverride?'':'mental.hu',consent_version:PIXEL_VERSION,
    source,invalid_override:invalidOverride};
}
function pixelEnabled(env=process.env){return pixelConfig(env).enabled;}
function pixelPagePath(pathname){
  const path=typeof pathname==='string'?pathname.replace(/\/+$/,''):'';
  return PIXEL_PAGES.has(path)?path:'';
}
function allowedParameter(path,name,value){
  return name==='id'&&path==='/fiokom/cikkfizetes'?opaqueId(value):['paymentId','paymentid','PaymentId'].includes(name)&&paymentId(value);
}
function pixelContextAllowed({path,search='',hash='',referrer='',origin='https://mental.hu'}={}){
  if(!PIXEL_PAGES.has(path)||hash&&hash!=='#barion-sutik')return false;
  const params=new URLSearchParams(search),names=new Set();
  for(const [name,value] of params){
    const key=name.toLowerCase();
    if(!allowedParameter(path,name,value)||names.has(key))return false;
    names.add(key);
  }
  if(referrer){
    try{
      const url=new URL(referrer);
      if(url.username||url.password)return false;
      if(url.origin===origin){if(!PIXEL_PAGES.has(url.pathname)||url.search||url.hash)return false;}
      else if(!['https://secure.barion.com','https://secure.test.barion.com'].includes(url.origin))return false;
    }catch{return false;}
  }
  return true;
}

// A commerce page entered from an article/search/email starts a clean document
// before any vendor code runs. The redirect's policy removes the incoming
// referrer; unknown query strings are discarded, while real payment IDs survive.
// This keeps the Base available without exposing health topics to its automatic
// URL/referrer collection. It does not create or alter any payment.
function createPixelRequestGuard({env=process.env}={}){
  return (req,res,next)=>{
    const path=pixelPagePath(req.path);
    if(!['GET','HEAD'].includes(req.method)||!path||!pixelEnabled(env))return next();
    const url=new URL(req.originalUrl||req.url,'https://mental.hu');
    const origin=req.protocol+'://'+req.get('host');
    if(req.path===path&&pixelContextAllowed({path,search:url.search,referrer:req.get('referer')||'',origin}))return next();
    const params=new URLSearchParams();
    for(const [name,value] of url.searchParams){
      const key=name==='id'?'id':'paymentId';
      if(allowedParameter(path,name,value)&&!params.has(key))params.set(key,value);
    }
    const clean=path+(params.size?'?'+params.toString():'');
    res.set({'Referrer-Policy':'no-referrer','Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'});
    return res.redirect(303,clean);
  };
}

function pixelMarkup(canonical,env=process.env){
  const config=pixelConfig(env);
  if(!PIXEL_PAGES.has(canonical)||!config.enabled)return '';
  return '<link rel="stylesheet" href="/barion-pixel.css?v='+PIXEL_VERSION+'">'
    +'<script src="/barion-pixel.js?v='+PIXEL_VERSION+'" data-barion-pixel-id="'+config.id+'" data-barion-pixel-mode="'+config.mode+'" data-barion-environment="'+config.environment+'" data-barion-host="'+config.host+'" data-barion-offer-free="'+(freeLaunchActive()?'1':'0')+'" data-barion-consent-version="'+config.consent_version+'" defer></script>';
}
function pixelNoScript(canonical,env=process.env){
  const config=pixelConfig(env);
  if(!PIXEL_PAGES.has(canonical)||!config.enabled)return '';
  const source=config.host?'/barion-pixel/noscript.gif':PIXEL_ORIGIN+'/a.gif?ba_pixel_id='+config.id+'&amp;ev=contentView&amp;noscript=1';
  return '<noscript><img hidden width="1" height="1" alt="" referrerpolicy="no-referrer" src="'+source+'"></noscript>';
}
function createPixelNoScriptHandler({env=process.env}={}){
  return (req,res)=>{
    const config=pixelConfig(env);
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'});
    // The production fallback needs the same host lock with JavaScript off.
    if(!config.enabled||config.host&&(req.hostname!==config.host||req.protocol!=='https'))return res.status(204).end();
    return res.redirect(302,PIXEL_ORIGIN+'/a.gif?ba_pixel_id='+config.id+'&ev=contentView&noscript=1');
  };
}
module.exports={PIXEL_ORIGIN,PIXEL_PAGES,PIXEL_VERSION,PRODUCTION_PIXEL_ID,validPixelId,pixelConfig,pixelEnabled,pixelPagePath,pixelContextAllowed,createPixelRequestGuard,createPixelNoScriptHandler,pixelMarkup,pixelNoScript};
