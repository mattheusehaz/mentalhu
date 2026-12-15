/* Barion Base + consent-controlled Full Pixel for the provider purchase flow.
 * Vendor APIs: https://docs.barion.com/Barion_Pixel_API_reference
 * No manuscript, reader, profile or CRM data is passed to the Pixel. */
(() => {
  'use strict';
  const pages=new Set(['/szolgaltatoi-elofizetes','/fiokom/elofizetes','/fiokom/cikkfizetes','/aszf','/fizetesi-tajekoztato','/fizetesi-adatkezeles']);
  if(!pages.has(window.location.pathname)||window.MentalBarionPixel)return;
  const configuration=document.currentScript?.dataset||{},id=configuration.barionPixelId;
  if(!/^BP-[A-Za-z0-9]{10}-\d{2}$/.test(id||''))return;
  const ownUrl=new URL(window.location.origin);
  // The checked-in public production ID must never contact Barion from a local
  // preview or a copied site. Explicit test configurations omit this host lock.
  if(configuration.barionHost&&(ownUrl.hostname!==configuration.barionHost||ownUrl.protocol!=='https:'))return;
  const params=new URLSearchParams(window.location.search);
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
  const barionId=/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;
  const allowedParam=(name,value)=>name==='id'&&window.location.pathname==='/fiokom/cikkfizetes'
    ? uuid.test(value) : ['paymentId','paymentid','PaymentId'].includes(name)&&barionId.test(value);
  if(window.location.hash&&window.location.hash!=='#barion-sutik'||[...params].some(([name,value])=>!allowedParam(name,value)))return;
  if(document.referrer){
    let referrer;try{referrer=new URL(document.referrer);}catch{return;}
    if(referrer.username||referrer.password)return;
    if(referrer.origin===window.location.origin&&(!pages.has(referrer.pathname)||referrer.search||referrer.hash))return;
    if(referrer.origin!==window.location.origin&&!['https://secure.barion.com','https://secure.test.barion.com'].includes(referrer.origin))return;
  }

  const full=configuration.barionPixelMode==='full';
  const environment=['production','sandbox'].includes(configuration.barionEnvironment)?configuration.barionEnvironment:null;
  const version=configuration.barionConsentVersion||'20261215-v1';
  const CHOICE_KEY='mental_barion_consent',EVENT_KEY='mental_barion_events',AGE=30*24*60*60*1000;
  const definitions=Object.freeze({
    subscription:Object.freeze({id:'MENTAL_PROVIDER_MONTH',name:'MENTÁL.hu szolgáltatói megjelenés',gross:6350,unit:'month'}),
    publication:Object.freeze({id:'MENTAL_EXPERT_ARTICLE',name:'MENTÁL.hu kedvezményes cikkmegjelenés',gross:12700,unit:'db'})
  });
  let choice=null,previousChoice='',epoch=0,identityEpoch=-1,identityController=null,expiryTimer=null,vendorFailed=false,ui=null;
  const currentViews=new Map(),viewed=new Set();
  let savedEvents=[];
  const storageRead=key=>{try{return window.localStorage.getItem(key);}catch{return null;}};
  const storageWrite=(key,value)=>{try{window.localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}};
  const storageRemove=key=>{try{window.localStorage.removeItem(key);}catch{}};
  function choiceRecord(value){
    const now=Date.now();
    return value&&value.version===version&&value.pixel_id===id&&['granted','rejected'].includes(value.choice)
      &&Number.isSafeInteger(value.decided_at)&&Number.isSafeInteger(value.expires_at)
      &&value.decided_at>0&&value.decided_at<=now&&value.expires_at===value.decided_at+AGE;
  }
  const validChoice=value=>choiceRecord(value)&&value.expires_at>Date.now();
  function storedChoice(){
    try{
      const raw=storageRead(CHOICE_KEY),value=raw&&raw.length<1000?JSON.parse(raw):null;
      if(validChoice(value))return value;
      if(choiceRecord(value))previousChoice=value.choice;
      return null;
    }catch{return null;}
  }
  function pruneEvents(){
    const now=Date.now();
    savedEvents=savedEvents.filter(item=>{
      if(!item||typeof item.key!=='string'||item.key.length>=200||!Number.isSafeInteger(item.at)||item.at<=now-AGE||item.at>now)return false;
      const parts=item.key.split('|');
      return parts.length===4&&parts[0]===id&&['subscription','publication'].includes(parts[1])&&['initiatePurchase','purchase'].includes(parts[2])&&uuid.test(parts[3]);
    }).slice(-64);
  }
  function loadEvents(){
    try{const raw=storageRead(EVENT_KEY),value=raw&&raw.length<20000?JSON.parse(raw):[];savedEvents=Array.isArray(value)?value:[];}catch{savedEvents=[];}
    pruneEvents();
  }
  function eventOnce(key,send){
    pruneEvents();
    if(savedEvents.some(item=>item.key===key)||!send())return false;
    savedEvents.push({key,at:Date.now()});pruneEvents();storageWrite(EVENT_KEY,savedEvents);return true;
  }

  // The vendor chooses its base/marketing iframe before draining bp.q. Clearing
  // stale first-party grant cookies BEFORE loading the SDK is therefore needed;
  // a queued rejectConsent alone is too late at startup. Fraud cookies remain.
  function clearVendorConsent(){
    try{
      const names=String(document.cookie||'').split(';').map(part=>part.trim().split('=')[0])
        .filter(name=>/^BarionMarketingConsent(?:\.[A-Za-z0-9_-]+)?$/.test(name));
      const domains=new Set(['',ownUrl.hostname,'.'+ownUrl.hostname]);
      const parts=ownUrl.hostname.split('.');
      for(let index=1;index<parts.length-1;index++)domains.add('.'+parts.slice(index).join('.'));
      const paths=new Set(['/']);let prefix='';
      for(const part of window.location.pathname.split('/').filter(Boolean)){prefix+='/'+part;paths.add(prefix);paths.add(prefix+'/');}
      for(const name of names)for(const domain of domains)for(const path of paths){
        document.cookie=name+'=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path='+path+'; SameSite=Lax'
          +(ownUrl.protocol==='https:'?'; Secure':'')+(domain?'; Domain='+domain:'');
      }
      return !String(document.cookie||'').split(';').some(part=>/^BarionMarketingConsent(?:\.[A-Za-z0-9_-]+)?=/.test(part.trim()));
    }catch{return false;}
  }
  const ownStub=function(){(ownStub.q=ownStub.q||[]).push(arguments);};
  function purgeQueuedMarketing(){
    if(window.bp===ownStub&&Array.isArray(ownStub.q))ownStub.q=ownStub.q.filter(call=>call[0]==='init'||call[0]==='consent'&&call[1]==='rejectConsent');
  }
  function dispatch(...args){
    if(vendorFailed||typeof window.bp!=='function')return false;
    try{window.bp(...args);return true;}catch{return false;}
  }
  function isGranted(){
    if(choice&&!validChoice(choice))applyChoice(null);
    return full&&choice?.choice==='granted'&&!vendorFailed;
  }
  function armExpiry(){
    if(expiryTimer)window.clearTimeout(expiryTimer);
    expiryTimer=null;
    if(choice)expiryTimer=window.setTimeout(()=>{
      if(choice&&!validChoice(choice))applyChoice(null);else armExpiry();
    },Math.min(Math.max(1,choice.expires_at-Date.now()),2147483647));
  }
  function refreshUi(){
    if(!ui)return;
    const accepted=choice?.choice==='granted';
    ui.status.textContent=accepted?'A Barion marketingcélú mérése engedélyezve.':choice?'A Barion marketingcélú mérése elutasítva.':'A Barion marketingcélú mérése nincs engedélyezve.';
    ui.accept.setAttribute('aria-pressed',String(accepted));
    ui.reject.setAttribute('aria-pressed',String(choice?.choice==='rejected'));
    ui.reminder.hidden=!previousChoice;
    ui.reminder.textContent=previousChoice?'A 30 napos beállításod lejárt. Korábban '+(previousChoice==='granted'?'engedélyezted':'elutasítottad')+' a marketingmérést. Az új választásodig a marketingmérés nincs engedélyezve.':'';
    if(!choice)openSettings(false);
  }
  function applyChoice(value){
    const alreadyGranted=choice?.choice==='granted'&&validChoice(choice);
    if(choiceRecord(choice)&&!validChoice(choice))previousChoice=choice.choice;
    choice=full&&validChoice(value)?value:null;
    if(choice)previousChoice='';
    epoch++;identityEpoch=-1;
    if(!alreadyGranted||choice?.choice!=='granted')viewed.clear();
    identityController?.abort();identityController=null;
    if(choice?.choice==='granted'){
      loadEvents();dispatch('consent','grantConsent');sendCurrentViews();void identify();
    }else{
      purgeQueuedMarketing();clearVendorConsent();dispatch('consent','rejectConsent');
      savedEvents=[];storageRemove(EVENT_KEY);
      if(!choice)storageRemove(CHOICE_KEY);
    }
    armExpiry();refreshUi();
  }
  function choose(value){
    const now=Date.now(),record={version,pixel_id:id,choice:value,decided_at:now,expires_at:now+AGE};
    storageWrite(CHOICE_KEY,record);applyChoice(record);closeSettings();
  }

  function item(key,gross){
    if(typeof key!=='string'||!Object.prototype.hasOwnProperty.call(definitions,key))return null;
    const definition=definitions[key];
    if(!definition||typeof gross!=='number'||!Number.isFinite(gross)||![0,definition.gross].includes(gross))return null;
    return {contentType:'Product',currency:'HUF',id:definition.id,name:definition.name,quantity:1,unit:definition.unit,unitPrice:gross,totalItemPrice:gross};
  }
  function matchingEnvironment(value){return environment!==null&&value===environment;}
  function sendCurrentViews(){
    if(!isGranted())return;
    for(const [key,view] of currentViews){
      const signature=key+'|'+view.gross+'|'+view.environment;
      if(viewed.has(signature))continue;
      const content=item(key,view.gross);
      if(content&&dispatch('track','contentView',{...content,list:window.location.pathname==='/szolgaltatoi-elofizetes'?'ProductPage':'Checkout'}))viewed.add(signature);
    }
  }
  function productView(key,data={}){
    try{
      if(!item(key,data.gross)||!matchingEnvironment(data.environment))return false;
      currentViews.set(key,{gross:data.gross,environment:data.environment});sendCurrentViews();
      return isGranted();
    }catch{return false;}
  }
  function beginCheckout(key,data={}){
    try{
      const content=item(key,data.gross);
      if(!content||content.unitPrice===0||!matchingEnvironment(data.environment)||!isGranted())return false;
      dispatch('track','addToCart',{...content,list:'Checkout'});
      return dispatch('track','initiateCheckout',{contentType:'Product',contents:[content],currency:'HUF',revenue:content.totalItemPrice,step:1,list:'Checkout'});
    }catch{return false;}
  }
  function paymentData(key,payment){
    if(!payment||!uuid.test(String(payment.id||''))||payment.currency!=='HUF'||!matchingEnvironment(payment.environment)
      ||key==='subscription'&&payment.kind!=='initial')return null;
    const content=item(key,payment.gross);
    if(!content||content.unitPrice===0)return null;
    return {contentType:'Product',contents:[content],currency:'HUF',revenue:content.totalItemPrice,orderNumber:String(payment.id).toLowerCase(),list:'Checkout'};
  }
  function paymentStarted(key,payment){
    try{
      const content=paymentData(key,payment);
      if(!content||!['created','starting','pending'].includes(payment.status)||!isGranted())return Promise.resolve(false);
      const sent=eventOnce(id+'|'+key+'|initiatePurchase|'+content.orderNumber,()=>dispatch('track','initiatePurchase',{...content,step:2}));
      // The event has no acknowledgement API. Allow a brief dispatch window,
      // bounded well below checkout's own timeout; tracking never blocks payment.
      return sent?new Promise(resolve=>window.setTimeout(()=>resolve(true),120)):Promise.resolve(false);
    }catch{return Promise.resolve(false);}
  }
  function paymentResult(key,payment){
    try{
      const content=paymentData(key,payment);
      if(!content||!['succeeded','failed','expired'].includes(payment.status)||!isGranted())return false;
      return eventOnce(id+'|'+key+'|purchase|'+content.orderNumber,()=>dispatch('track','purchase',{...content,step:payment.status==='succeeded'?3:-1}));
    }catch{return false;}
  }

  async function identify(){
    if(!isGranted()||identityEpoch===epoch||typeof window.fetch!=='function'||!window.crypto?.subtle||typeof window.TextEncoder!=='function')return;
    const attempt=epoch;identityEpoch=attempt;
    const controller=typeof window.AbortController==='function'?new window.AbortController():null;
    identityController=controller;
    const timer=controller?window.setTimeout(()=>controller.abort(),5000):null;
    try{
      const response=await window.fetch('/api/account/me',{credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',headers:{Accept:'application/json'},...(controller?{signal:controller.signal}:{})});
      if(!response.ok||attempt!==epoch||!isGranted())return;
      const data=await response.json(),user=data?.user;
      if(!data?.authenticated||user?.email_verified!==true||user?.is_provider!==true||typeof user.email!=='string')return;
      const email=user.email.trim().toLowerCase();
      if(email.length>254||!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)||attempt!==epoch||!isGranted())return;
      const bytes=await window.crypto.subtle.digest('SHA-1',new window.TextEncoder().encode(email));
      const digest=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
      if(attempt===epoch&&isGranted()&&/^[a-f0-9]{40}$/.test(digest))dispatch('identity','setEncryptedEmail',digest);
    }catch{ /* Identity is optional without a verified provider or usable API. */ }
    finally{if(timer)window.clearTimeout(timer);if(identityController===controller)identityController=null;}
  }

  function element(tag,className,text){
    const node=document.createElement(tag);if(className)node.className=className;if(text)node.textContent=text;return node;
  }
  function openSettings(focus=true){
    if(!ui)return false;
    ui.previousFocus=document.activeElement;ui.panel.hidden=false;ui.settings.setAttribute('aria-expanded','true');
    if(focus)ui.heading.focus();return true;
  }
  function closeSettings(){
    if(!ui)return;
    ui.panel.hidden=true;ui.settings.setAttribute('aria-expanded','false');
    const target=ui.previousFocus;
    if(target&&typeof target.focus==='function'&&!ui.panel.contains(target))target.focus();
  }
  function setupUi(){
    if(!full||ui||!document.body)return;
    const panel=element('section','barion-consent-panel');panel.id='barion-consent-panel';panel.hidden=true;
    panel.setAttribute('role','region');panel.setAttribute('aria-labelledby','barion-consent-title');
    const header=element('div','barion-consent-header'),heading=element('h2','','Barion sütibeállítások');heading.id='barion-consent-title';heading.tabIndex=-1;
    const close=element('button','barion-consent-close','Bezárás');close.id='barion-consent-close';close.type='button';close.setAttribute('aria-label','A sütibeállítások bezárása');
    header.appendChild(heading);header.appendChild(close);panel.appendChild(header);
    const reminder=element('p','barion-consent-reminder');reminder.id='barion-consent-reminder';reminder.hidden=true;panel.appendChild(reminder);
    panel.appendChild(element('p','','A fizetésbiztonsághoz szükséges Base Barion Pixel a megrendelési felületeken működik. Külön engedélyeddel a Barion a szolgáltatások megtekintését és megrendelését, valamint az e-mail-címedből képzett azonosítót marketingméréshez és személyre szabott hirdetésekhez is felhasználhatja. Az adatokat média-, hirdetési és elemzési partnereivel is megoszthatja, akik ezeket más adataikkal összekapcsolhatják.'));
    panel.appendChild(element('p','barion-consent-note','Az elutasítás nem akadályozza a szolgáltatás igénybevételét. A döntésedet bármikor módosíthatod a Sütibeállítások gombbal.'));
    const link=element('a','barion-consent-policy','Részletes fizetési adatkezelési és sütitájékoztató');link.href='/fizetesi-adatkezeles#barion-sutik';link.rel='noreferrer';panel.appendChild(link);
    const actions=element('div','barion-consent-actions'),accept=element('button','barion-consent-choice','Marketing engedélyezése'),reject=element('button','barion-consent-choice','Marketing elutasítása');
    accept.id='barion-consent-accept';reject.id='barion-consent-reject';accept.type='button';reject.type='button';actions.appendChild(accept);actions.appendChild(reject);panel.appendChild(actions);
    const settings=element('button','barion-consent-settings','Sütibeállítások');settings.id='barion-consent-settings';settings.type='button';settings.setAttribute('aria-controls',panel.id);settings.setAttribute('aria-expanded','false');
    const status=element('span','barion-consent-status');status.id='barion-consent-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    document.body.appendChild(panel);document.body.appendChild(settings);document.body.appendChild(status);
    ui={panel,heading,settings,status,accept,reject,reminder,previousFocus:null};
    accept.addEventListener('click',()=>choose('granted'));reject.addEventListener('click',()=>choose('rejected'));close.addEventListener('click',closeSettings);settings.addEventListener('click',()=>openSettings());
    panel.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();closeSettings();settings.focus();}});
    for(const button of document.querySelectorAll('[data-barion-settings]'))button.addEventListener('click',()=>openSettings());
    refreshUi();if(window.location.hash==='#barion-sutik')openSettings(false);
  }

  choice=full?storedChoice():null;
  if(full&&!choice)storageRemove(CHOICE_KEY);
  if(choice?.choice!=='granted'&&!clearVendorConsent())vendorFailed=true;
  if(choice?.choice==='granted')loadEvents();else{storageRemove(EVENT_KEY);savedEvents=[];}
  window.bp=window.bp||ownStub;if(!window.bp.l)window.bp.l=Date.now();
  window.barion_pixel_id=id;
  dispatch('init','addBarionPixelId',id);
  dispatch('consent',choice?.choice==='granted'?'grantConsent':'rejectConsent');
  const script=document.createElement('script');script.async=true;script.src='https://pixel.barion.com/bp.js';script.referrerPolicy='no-referrer';
  script.addEventListener?.('error',()=>{vendorFailed=true;purgeQueuedMarketing();identityController?.abort();});
  if(!vendorFailed)document.head.appendChild(script);
  window.MentalBarionPixel=Object.freeze({productView,beginCheckout,paymentStarted,paymentResult,openSettings});
  if(full){
    armExpiry();
    if(document.body)setupUi();else document.addEventListener('DOMContentLoaded',setupUi,{once:true});
    window.addEventListener('storage',event=>{
      if(event.key!==CHOICE_KEY&&event.key!==null)return;
      const next=storedChoice();
      if(JSON.stringify(next)!==JSON.stringify(choice))applyChoice(next);
    });
    const refresh=()=>{
      const next=storedChoice();
      if(JSON.stringify(next)!==JSON.stringify(choice))applyChoice(next);
    };
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});window.addEventListener('pageshow',event=>{if(event.persisted)refresh();});
    if(window.location.pathname==='/szolgaltatoi-elofizetes'&&environment){
      for(const [key,definition] of Object.entries(definitions))productView(key,{gross:configuration.barionOfferFree==='1'?0:definition.gross,environment});
    }
    if(choice?.choice==='granted')void identify();
  }
})();
