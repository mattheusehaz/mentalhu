'use strict';

// Browser-facing behaviour without a browser or an outbound vendor connection.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const code=fs.readFileSync(path.join(__dirname,'../barion-pixel.js'),'utf8');
const PIXEL='BP-1234567890-01',CHOICE='mental_barion_consent',EVENTS='mental_barion_events',AGE=30*24*60*60*1000;
const NOW=Date.parse('2026-12-15T12:00:00Z');
const record=(choice='granted',overrides={})=>({version:'20261215-v1',pixel_id:PIXEL,choice,decided_at:NOW-1000,expires_at:NOW-1000+AGE,...overrides});
const payment=(overrides={})=>({id:'10000000-0000-4000-8000-000000000001',payment_id:'20000000-0000-4000-8000-000000000001',status:'pending',gross:6350,currency:'HUF',environment:'production',kind:'initial',...overrides});
const clone=value=>JSON.parse(JSON.stringify(value));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function waitFor(predicate){for(let i=0;i<100;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,2));}assert(predicate(),'Asynchronous operation completed');}

function fixture(options={}){
  let now=NOW,timerId=0;
  const storage=options.storage||new Map(),cookies=new Map(Object.entries(options.cookies||{}));
  const calls=[],scripts=[],cookieWrites=[],fetches=[],appendCookies=[],timers=new Map(),elements=new Map();
  const windowListeners=new Map(),documentListeners=new Map();
  const location=new URL(options.url||'https://mental.hu/fiokom/elofizetes');
  const document={referrer:options.referrer||'',hidden:false,activeElement:null};
  class Element{
    constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.attributes={};this.listeners=new Map();this.hidden=false;this.textContent='';}
    set id(value){this._id=value;elements.set(value,this);}get id(){return this._id;}
    setAttribute(name,value){this.attributes[name]=String(value);}getAttribute(name){return this.attributes[name]??null;}
    appendChild(child){this.children.push(child);child.parent=this;return child;}
    addEventListener(name,fn){const listeners=this.listeners.get(name)||[];listeners.push(fn);this.listeners.set(name,listeners);}
    emit(name,event={}){for(const fn of this.listeners.get(name)||[])fn({target:this,currentTarget:this,preventDefault(){},...event});}
    click(){this.emit('click');}focus(){document.activeElement=this;}
    contains(node){return this===node||this.children.some(child=>child.contains?.(node));}
  }
  document.head=new Element('head');
  document.head.appendChild=node=>{scripts.push(node);appendCookies.push(Object.fromEntries(cookies));return node;};
  document.body=new Element('body');document.activeElement=document.body;
  const settingsLink=new Element('button');settingsLink.setAttribute('data-barion-settings','');
  document.createElement=tag=>new Element(tag);
  document.querySelectorAll=selector=>selector==='[data-barion-settings]'?[settingsLink]:[];
  document.addEventListener=(name,fn)=>{const listeners=documentListeners.get(name)||[];listeners.push(fn);documentListeners.set(name,listeners);};
  const dataset={barionPixelId:PIXEL,barionPixelMode:'full',barionEnvironment:'production',barionOfferFree:'0',barionConsentVersion:'20261215-v1',...options.dataset};
  document.currentScript={dataset};
  Object.defineProperty(document,'cookie',{
    get(){if(options.cookieThrows)throw new Error('Cookies unavailable');return [...cookies].map(([key,value])=>key+'='+value).join('; ');},
    set(value){if(options.cookieThrows)throw new Error('Cookies unavailable');cookieWrites.push(value);const first=value.split(';')[0],at=first.indexOf('=');const key=first.slice(0,at),content=first.slice(at+1);if(/Max-Age=0/.test(value))cookies.delete(key);else cookies.set(key,content);}
  });
  const window={location,crypto:options.crypto||crypto.webcrypto,TextEncoder,AbortController,
    localStorage:{getItem(key){if(options.storageThrows)throw new Error('Storage unavailable');return storage.get(key)||null;},setItem(key,value){if(options.storageThrows)throw new Error('Storage unavailable');storage.set(key,String(value));},removeItem(key){if(options.storageThrows)throw new Error('Storage unavailable');storage.delete(key);}},
    setTimeout(fn,delay){const id=++timerId;timers.set(id,{fn,at:now+delay,delay});return id;},clearTimeout(id){timers.delete(id);},
    addEventListener(name,fn){const listeners=windowListeners.get(name)||[];listeners.push(fn);windowListeners.set(name,listeners);},
    fetch:async(url,settings)=>{fetches.push({url,settings});return options.fetch?options.fetch(url,settings):{ok:true,json:async()=>({authenticated:false})};}
  };
  if(!options.ownQueue)window.bp=(...args)=>{if(options.vendorThrows)throw new Error('Vendor unavailable');calls.push(clone(args));};
  class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  vm.runInNewContext(code,{window,document,URL,URLSearchParams,Date:Clock});
  return {window,document,elements,storage,cookies,cookieWrites,calls,scripts,fetches,appendCookies,timers,settingsLink,
    api:window.MentalBarionPixel,
    click(id){assert(elements.has(id),'Known control '+id);elements.get(id).click();},
    emitWindow(name,event={}){for(const fn of windowListeners.get(name)||[])fn(event);},
    emitDocument(name,event={}){for(const fn of documentListeners.get(name)||[])fn(event);},
    advance(milliseconds){now+=milliseconds;for(let i=0;i<20;i++){const due=[...timers].find(([,timer])=>timer.at<=now);if(!due)return;timers.delete(due[0]);due[1].fn();}throw new Error('Unexpected repeating timer');},
    drainSdk(){const queue=window.bp.q||[];window.bp=(...args)=>calls.push(clone(args));for(const args of queue)window.bp(...args);}
  };
}
const tracks=f=>f.calls.filter(call=>call[0]==='track');
const identities=f=>f.calls.filter(call=>call[0]==='identity');

test('Base loads with marketing rejected; only the current product view is sent after an explicit grant',()=>{
  const f=fixture();
  assert.equal(f.scripts.length,1);assert.equal(f.scripts[0].src,'https://pixel.barion.com/bp.js');assert.equal(f.scripts[0].referrerPolicy,'no-referrer');
  assert.deepEqual(f.calls,[['init','addBarionPixelId',PIXEL],['consent','rejectConsent']]);
  assert.equal(f.elements.get('barion-consent-panel').hidden,false);assert.equal(f.fetches.length,0);
  f.api.productView('subscription',{gross:6350,environment:'production'});
  f.api.beginCheckout('subscription',{gross:6350,environment:'production'});
  f.api.paymentResult('subscription',payment({status:'succeeded'}));
  assert.equal(tracks(f).length,0);
  f.click('barion-consent-accept');
  assert.deepEqual(tracks(f).map(call=>call[1]),['contentView']);
  assert.equal(f.elements.get('barion-consent-panel').hidden,true);
  const saved=JSON.parse(f.storage.get(CHOICE));assert.equal(saved.choice,'granted');assert.equal(saved.expires_at-saved.decided_at,AGE);
  f.api.productView('subscription',{gross:6350,environment:'production'});
  f.click('barion-consent-accept');assert.equal(tracks(f).length,1,'Repeated render/confirmation does not duplicate the current view');
  assert.equal(f.elements.get('barion-consent-accept').className,f.elements.get('barion-consent-reject').className,'Both decisions have equal prominence');
});

test('the provider identity is hashed with SHA-1 after consent; payment events contain only neutral service fields',async()=>{
  const f=fixture({fetch:async()=>({ok:true,json:async()=>({authenticated:true,user:{email:' Provider@Example.test ',email_verified:true,is_provider:true,display_name:'PRIVATE NAME'}})})});
  f.api.productView('subscription',{gross:6350,environment:'production',title:'PRIVATE HEALTH TITLE'});f.click('barion-consent-accept');
  await waitFor(()=>identities(f).length===1);
  assert.deepEqual(identities(f),[['identity','setEncryptedEmail',crypto.createHash('sha1').update('provider@example.test').digest('hex')]]);
  assert.equal(f.fetches[0].url,'/api/account/me');assert.equal(f.fetches[0].settings.referrerPolicy,'no-referrer');
  f.api.beginCheckout('subscription',{gross:6350,environment:'production',billing_name:'PRIVATE NAME'});
  const started=f.api.paymentStarted('subscription',payment({billing_address:'PRIVATE ADDRESS',title:'PRIVATE HEALTH TITLE'}));
  f.advance(120);assert.equal(await started,true);
  f.api.paymentResult('subscription',payment({status:'succeeded',billing:{email:'private@example.test'},listing:{name:'PRIVATE NAME'}}));
  f.api.paymentResult('subscription',payment({status:'succeeded'}));
  assert.deepEqual(tracks(f).map(call=>call[1]),['contentView','addToCart','initiateCheckout','initiatePurchase','purchase']);
  const purchase=tracks(f).find(call=>call[1]==='purchase')[2];
  assert.equal(purchase.step,3);assert.equal(purchase.revenue,6350);assert.equal(purchase.orderNumber,payment().id);
  assert.deepEqual(purchase.contents,[{contentType:'Product',currency:'HUF',id:'MENTAL_PROVIDER_MONTH',name:'MENTÁL.hu szolgáltatói megjelenés',quantity:1,unit:'month',unitPrice:6350,totalItemPrice:6350}]);
  assert.doesNotMatch(JSON.stringify(f.calls),/PRIVATE|provider@example|billing|listing|payment_id/);
  assert.doesNotMatch([...f.storage.values()].join(''),/@|PRIVATE|[a-f0-9]{40}/,'The optional store contains no customer identity');
});

test('rejecting or withdrawing consent clears vendor grants and stops new events without disabling payment APIs',async()=>{
  const f=fixture();f.click('barion-consent-accept');f.cookies.set('BarionMarketingConsent.example','true');f.cookies.set('ba_vid.example','fraud-id');
  f.api.beginCheckout('publication',{gross:12700,environment:'production'});
  f.click('barion-consent-settings');assert.equal(f.elements.get('barion-consent-panel').hidden,false);
  f.click('barion-consent-reject');const count=f.calls.length;
  assert.equal(f.cookies.has('BarionMarketingConsent.example'),false);assert.equal(f.cookies.get('ba_vid.example'),'fraud-id');
  assert.equal(JSON.parse(f.storage.get(CHOICE)).choice,'rejected');assert.equal(f.storage.has(EVENTS),false);
  assert.equal(f.api.beginCheckout('publication',{gross:12700,environment:'production'}),false);
  assert.equal(await f.api.paymentStarted('publication',payment({gross:12700})),false);
  assert.equal(f.api.paymentResult('publication',payment({status:'succeeded',gross:12700})),false);
  assert.equal(f.calls.length,count);assert.equal(f.calls.at(-1)[1],'rejectConsent');
});

test('expired, corrupt, future or wrong-policy storage cannot retain a stale Barion marketing cookie',()=>{
  const invalid=[null,'{invalid',JSON.stringify(record('granted',{version:'old'})),JSON.stringify(record('granted',{pixel_id:'BP-0987654321-01'})),JSON.stringify(record('granted',{decided_at:NOW+1000,expires_at:NOW+1000+AGE})),JSON.stringify(record('granted',{decided_at:NOW-AGE-1,expires_at:NOW-1})),JSON.stringify(record('granted',{expires_at:NOW+5*AGE}))];
  for(const choice of invalid){
    const storage=new Map(choice?[[CHOICE,choice]]:[]);
    const f=fixture({storage,cookies:{'BarionMarketingConsent.abc123':'true','ba_vid.abc123':'fraud-visitor','ba_sid':'fraud-session'}});
    assert.equal(f.appendCookies.length,1);
    assert.equal(f.appendCookies[0]['BarionMarketingConsent.abc123'],undefined,'Vendor grant removed before SDK append');
    assert.equal(f.appendCookies[0]['ba_vid.abc123'],'fraud-visitor');assert.equal(f.appendCookies[0].ba_sid,'fraud-session');
    assert(!f.calls.some(call=>call[1]==='grantConsent'));assert.equal(f.elements.get('barion-consent-panel').hidden,false);
    assert.equal(storage.has(CHOICE),false,'Invalid or expired stored decisions are removed');
  }
});

test('a valid prior choice is restored and automatically expires after thirty days',()=>{
  const storage=new Map([[CHOICE,JSON.stringify(record())]]);
  const f=fixture({storage,cookies:{'BarionMarketingConsent.abc':'true'}});
  assert.equal(f.appendCookies[0]['BarionMarketingConsent.abc'],'true');assert.equal(f.elements.get('barion-consent-panel').hidden,true);
  f.api.productView('subscription',{gross:6350,environment:'production'});assert.equal(tracks(f).length,1);
  f.advance(AGE+1000);
  assert.equal(f.elements.get('barion-consent-panel').hidden,false);assert.equal(f.cookies.has('BarionMarketingConsent.abc'),false);
  assert.match(f.elements.get('barion-consent-reminder').textContent,/Korábban engedélyezted/);
  assert.equal(f.api.beginCheckout('subscription',{gross:6350,environment:'production'}),false);
  assert.equal(f.calls.at(-1)[1],'rejectConsent');
});

test('cross-tab revocation and clearing site storage revoke this tab before further events',()=>{
  for(const storageEvent of [CHOICE,null]){
    const storage=new Map([[CHOICE,JSON.stringify(record())]]),f=fixture({storage});
    storage.delete(CHOICE);f.emitWindow('storage',{key:storageEvent});
    assert.equal(f.api.beginCheckout('subscription',{gross:6350,environment:'production'}),false);
    assert.equal(f.calls.at(-1)[1],'rejectConsent');assert.equal(f.elements.get('barion-consent-panel').hidden,false);
  }
});

test('revocation while identity lookup or hashing is pending never sends the email digest',async()=>{
  let respond;
  const f=fixture({fetch:()=>new Promise(resolve=>{respond=resolve;})});f.click('barion-consent-accept');
  assert.equal(f.fetches.length,1);f.click('barion-consent-reject');
  respond({ok:true,json:async()=>({authenticated:true,user:{email:'private@example.test',email_verified:true,is_provider:true}})});
  await tick();await tick();assert.equal(identities(f).length,0);assert.equal(f.fetches[0].settings.signal.aborted,true);
  let finishHash;
  const g=fixture({crypto:{subtle:{digest:()=>new Promise(resolve=>{finishHash=resolve;})}},fetch:async()=>({ok:true,json:async()=>({authenticated:true,user:{email:'private@example.test',email_verified:true,is_provider:true}})})});
  g.click('barion-consent-accept');await waitFor(()=>typeof finishHash==='function');g.click('barion-consent-reject');
  finishHash(new Uint8Array(20).buffer);await tick();assert.equal(identities(g).length,0);
});

test('reader accounts, unverified accounts, invalid email and failed lookups do not identify a person',async()=>{
  for(const user of [{email:'reader@example.test',email_verified:true,is_provider:false},{email:'provider@example.test',email_verified:false,is_provider:true},{email:'invalid',email_verified:true,is_provider:true}]){
    const f=fixture({fetch:async()=>({ok:true,json:async()=>({authenticated:true,user})})});f.click('barion-consent-accept');await tick();await tick();assert.equal(identities(f).length,0);
  }
  const f=fixture({fetch:async()=>{throw new Error('Offline');}});f.click('barion-consent-accept');await tick();assert.equal(identities(f).length,0);
});

test('free offers emit only zero-price views; unknown keys, wrong prices, environments and payment states are ignored',async()=>{
  const f=fixture({url:'https://mental.hu/szolgaltatoi-elofizetes',dataset:{barionOfferFree:'1'}});f.click('barion-consent-accept');
  assert.deepEqual(tracks(f).map(call=>call[2].unitPrice),[0,0]);
  for(const key of ['subscription','publication']){
    assert.equal(f.api.beginCheckout(key,{gross:0,environment:'production'}),false);
    assert.equal(await f.api.paymentStarted(key,payment({gross:0})),false);
    assert.equal(f.api.paymentResult(key,payment({gross:0,status:'succeeded'})),false);
  }
  for(const key of ['__proto__','constructor','other'])assert.equal(f.api.productView(key,{gross:0,environment:'production'}),false);
  assert.equal(f.api.productView({toString:()=> 'subscription'},{gross:0,environment:'production'}),false);
  for(const data of [{gross:'6350',environment:'production'},{gross:1,environment:'production'},{gross:6350,environment:'sandbox'},{environment:'production'}])assert.equal(f.api.beginCheckout('subscription',data),false);
  for(const extra of [{kind:'renewal'},{status:'pending'},{status:'manual_review'},{status:'refunded'},{id:'private-title'},{currency:'EUR'},{environment:'sandbox'},{gross:0}])assert.equal(f.api.paymentResult('subscription',payment({status:'succeeded',...extra})),false);
  assert.equal(tracks(f).length,2);
});

test('server-confirmed failures use step minus one and purchase events remain deduplicated across reloads',async()=>{
  const storage=new Map([[CHOICE,JSON.stringify(record())]]),f=fixture({storage});
  const p=payment({gross:12700,status:'failed'});assert.equal(f.api.paymentResult('publication',p),true);
  assert.equal(tracks(f)[0][2].step,-1);assert.equal(tracks(f)[0][2].revenue,12700);
  assert.equal(f.api.paymentResult('publication',p),false);
  const next=fixture({storage});assert.equal(next.api.paymentResult('publication',p),false);assert.equal(tracks(next).length,0);
  const pending=payment({gross:12700,id:'10000000-0000-4000-8000-000000000002'});
  const first=next.api.paymentStarted('publication',pending);next.advance(120);assert.equal(await first,true);
  assert.equal(await next.api.paymentStarted('publication',pending),false);
  const again=fixture({storage});assert.equal(await again.api.paymentStarted('publication',pending),false);
});

test('optional event storage stays bounded and contains only validated opaque event identifiers',()=>{
  const storage=new Map([[CHOICE,JSON.stringify(record())],[EVENTS,JSON.stringify([{key:PIXEL+'|private@example.test',at:NOW-100}])]]),f=fixture({storage});
  for(let i=1;i<=70;i++)f.api.paymentResult('subscription',payment({id:'10000000-0000-4000-8000-'+String(i).padStart(12,'0'),status:'succeeded'}));
  const stored=JSON.parse(storage.get(EVENTS));assert.equal(stored.length,64);assert(!JSON.stringify(stored).includes('@'));
  assert(stored.every(item=>item.key.startsWith(PIXEL+'|subscription|purchase|')&&item.at===NOW));
});

test('withdrawal removes queued marketing before SDK startup; blocked SDK and storage never break checkout',async()=>{
  const f=fixture({ownQueue:true});f.api.productView('subscription',{gross:6350,environment:'production'});f.click('barion-consent-accept');f.api.beginCheckout('subscription',{gross:6350,environment:'production'});f.click('barion-consent-reject');f.drainSdk();
  assert.equal(tracks(f).length,0);assert.equal(identities(f).length,0);assert(!f.calls.some(call=>call[1]==='grantConsent'));
  const g=fixture({storageThrows:true});g.click('barion-consent-accept');g.scripts[0].emit('error');
  assert.equal(await g.api.paymentStarted('subscription',payment()),false);assert.equal(g.api.paymentResult('subscription',payment({status:'succeeded'})),false);
  const blockedCookies=fixture({cookieThrows:true});assert.equal(blockedCookies.scripts.length,0,'Cannot load with an uncleared, unreadable consent state');
});

test('only safe commerce paths initialize and production ID cannot run on another host',()=>{
  for(const options of [
    {url:'https://mental.hu/cikk/szorongas'},{url:'https://mental.hu/fiokom/cikkek'},{url:'https://mental.hu/fiokom/ugyfelek'},{url:'https://mental.hu/admin/'},
    {url:'https://mental.hu/fiokom/elofizetes?q=private-health'},{url:'https://mental.hu/fiokom/elofizetes#private'},{referrer:'https://mental.hu/cikk/health'},{referrer:'https://external.test/private'},
    {url:'http://127.0.0.1:4173/fiokom/elofizetes',dataset:{barionHost:'mental.hu'}},{dataset:{barionPixelId:'invalid'}}
  ]){const f=fixture(options);assert.equal(f.scripts.length,0);assert.equal(f.api,undefined);}
  const safe=fixture({url:'https://mental.hu/fiokom/cikkfizetes?id='+payment().id+'&paymentId='+payment().payment_id,referrer:'https://secure.barion.com/Pay'});assert.equal(safe.scripts.length,1);
  const base=fixture({dataset:{barionPixelMode:'base'},storage:new Map([[CHOICE,JSON.stringify(record())]]),cookies:{'BarionMarketingConsent.abc':'true'}});
  assert.equal(base.scripts.length,1);assert(!base.elements.has('barion-consent-panel'));assert.equal(base.calls.at(-1)[1],'rejectConsent');assert.equal(base.api.productView('subscription',{gross:6350,environment:'production'}),false);
});

test('the privacy-page settings anchor and persistent controls reopen the same accessible panel',()=>{
  const f=fixture({url:'https://mental.hu/fizetesi-adatkezeles#barion-sutik',storage:new Map([[CHOICE,JSON.stringify(record('rejected'))]])});
  assert.equal(f.elements.get('barion-consent-panel').hidden,false);f.click('barion-consent-close');
  assert.equal(f.elements.get('barion-consent-panel').hidden,true);f.settingsLink.click();assert.equal(f.elements.get('barion-consent-panel').hidden,false);
  assert.equal(f.document.activeElement.id,'barion-consent-title');
  f.elements.get('barion-consent-panel').emit('keydown',{key:'Escape'});assert.equal(f.elements.get('barion-consent-panel').hidden,true);assert.equal(f.document.activeElement.id,'barion-consent-settings');
});
