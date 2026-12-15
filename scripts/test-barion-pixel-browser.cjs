'use strict';

// Run only in the isolated GitHub browser job. No database or application
// workers start here, and all third-party requests are intercepted before IO.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
assert.equal(process.env.CI, 'true', 'This browser regression runs in remote CI only');
assert(process.env.BROWSER_TOOLS, 'Use the isolated browser tools installed by CI');
const {chromium} = require(process.env.BROWSER_TOOLS);

// This synthetic public identifier never reaches a Barion server.
const PIXEL_ID = 'BP-0123456789-00';
Object.assign(process.env, {NODE_ENV:'test', BARION_PIXEL_ID:PIXEL_ID,
  BARION_PIXEL_MODE:'full', BARION_PIXEL_ENVIRONMENT:'production', BARION_PAYMENTS_ENABLED:'0'});
const {createPixelRequestGuard,PIXEL_VERSION,PIXEL_ORIGIN} = require('../lib/barion-pixel.cjs');
const subscriptionViews = require('../lib/subscription-views.cjs');
const publicationViews = require('../lib/provider-publication-views.cjs');
const {siteShell} = require('../lib/site-shell.cjs');
const ROOT = path.resolve(__dirname, '..');
const ARTIFACTS = path.join(ROOT, 'test-artifacts');
const CHOICE_KEY = 'mental_barion_consent';
const EMAIL = 'Provider.Pixel@example.test';
const EMAIL_HASH = crypto.createHash('sha1').update(EMAIL.toLowerCase()).digest('hex');
const PUB_ID = '40000000-0000-4000-8000-000000000001';
const ORDER_ID = '40000000-0000-4000-8000-000000000002';
const PAYMENT_ID = '40000000-0000-4000-8000-000000000003';
const FORGED_ID = '40000000-0000-4000-8000-000000000099';
const REVISION = 'f'.repeat(64);
const GATEWAY = 'https://secure.barion.com/Pay?Id=' + PAYMENT_ID;
const BILLING = {billing_name:'Pixel fixture Kft.',billing_tax_number:'12345678-2-42',
  billing_postal_code:'1054',billing_city:'Budapest',billing_address:'Synthetic utca 1.',billing_country:'HU'};
const report = {checks:[],network:'all Barion and gateway requests mocked; other external requests rejected'};
const contexts = [], scenarios = new Map(), fixtureErrors = [];
let server, browser, base;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function consent(choice='granted', expired=false) {
  const decided = Date.now() - (expired ? 31*86400000 : 1000);
  return {version:PIXEL_VERSION,pixel_id:PIXEL_ID,choice,decided_at:decided,expires_at:decided+30*86400000};
}
function payment(key, status='pending', overrides={}) {
  return {id:ORDER_ID,payment_id:PAYMENT_ID,status,gross:key==='subscription'?6350:12700,
    currency:'HUF',environment:'production',kind:'initial',gateway_url:GATEWAY,
    created_at:'2027-04-02T10:00:00Z',revision:REVISION,...overrides};
}
function plan(key) {
  return key==='subscription' ? {net:5000,vat:1350,gross:6350,currency:'HUF'}
    : {net:10000,vat:2700,gross:12700,currency:'HUF',recurring:false};
}
function snapshot(s,key) {
  const payments=s.payments[key];
  const common={plan:plan(key),offer:{active:s.free},ready:true,environment:'production',
    payments,billing:{...BILLING},membership:{active:true}};
  if(key==='subscription')return {...common,can_checkout:!s.free,
    entitlement:s.free?{active:true,reason:'launch_free',free_until:'2027-03-31T22:00:00Z'}:{active:false},
    listing:{id:'17',name:'Isolated provider'},subscription:null};
  return {...common,publication:{id:PUB_ID,revision:REVISION,approved_revision:REVISION,
    status:payments.some(p=>p.status==='succeeded')?'paid':'approved',can_checkout:!s.free,is_free:s.free}};
}
const sameId = (a,b) => String(a||'').replace(/-/g,'').toLowerCase()===String(b||'').replace(/-/g,'').toLowerCase();
const routeFor = key => key==='subscription'?'/fiokom/elofizetes':'/fiokom/cikkfizetes?id='+PUB_ID;
const returnRoute = (key,id=PAYMENT_ID) => routeFor(key)+(key==='subscription'?'?':'&')+'paymentId='+id;
const tracks = (s,name) => s.calls.filter(x=>x.args[0]==='track'&&(!name||x.args[1]===name));
const identity = s => s.calls.filter(x=>x.args[0]==='identity');
const consents = (s,name) => s.calls.filter(x=>x.args[0]==='consent'&&x.args[1]===name);
async function until(predicate, label, timeout=10000) {
  const end=Date.now()+timeout;
  while(Date.now()<end){if(await predicate())return;await wait(30);}
  throw new Error('Timed out: '+label);
}
function assertProduct(item,gross) {
  assert.equal(item.contentType,'Product');assert.equal(item.currency,'HUF');
  assert.equal(item.quantity,1);assert.equal(item.unitPrice,gross);
  assert.equal(typeof item.id,'string');assert(item.id.length>0);
  assert.equal(typeof item.name,'string');assert(item.name.length>0);
  assert.equal(typeof item.unit,'string');assert(item.unit.length>0);
}
function assertOrder(call,gross,step) {
  assert(call,'The expected order event was emitted');
  const value=call.args[2];
  assert.equal(value.currency,'HUF');assert.equal(value.revenue,gross);assert.equal(value.step,step);
  assert.equal(value.contentType,'Product');assert.equal(value.contents.length,1);
  assertProduct(value.contents[0],gross);assert.equal(value.contents[0].totalItemPrice,gross);
  if(step!==1)assert(value.orderNumber,'Payment events carry an opaque order number');
}
function noPersonalData(s) {
  const wire=JSON.stringify(s.calls.map(x=>x.args));
  for(const secret of [EMAIL,EMAIL.toLowerCase(),BILLING.billing_name,BILLING.billing_address,'private-health-sentinel'])
    assert(!wire.includes(secret),'A tracking payload contains private/raw personal text');
}

async function startFixture() {
  const app=express();
  app.use(cookieParser());app.use(express.json());
  app.use(helmet({referrerPolicy:{policy:'same-origin'},contentSecurityPolicy:{directives:{
    defaultSrc:["'self'"],scriptSrc:["'self'",PIXEL_ORIGIN],styleSrc:["'self'"],
    fontSrc:["'self'"],imgSrc:["'self'",'data:',PIXEL_ORIGIN],connectSrc:["'self'",PIXEL_ORIGIN],
    frameSrc:[PIXEL_ORIGIN],objectSrc:["'none'"],formAction:["'self'"],upgradeInsecureRequests:null}}}));
  app.use(createPixelRequestGuard());
  const state=req=>{
    const s=scenarios.get(req.cookies.pixel_fixture);
    assert(s,'Every dynamic fixture request belongs to an isolated browser context');
    return s;
  };
  app.use('/api',(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  app.get(['/api/account/session','/api/account/me'],(req,res)=>{
    const s=state(req);s.apiReads.push(req.path);
    const user=s.user==='anonymous'?null:{id:'synthetic-provider',email:EMAIL,display_name:'Fixture provider',
      email_verified:true,approved:true,disabled:false,is_provider:s.user==='provider',has_provider_profile:s.user==='provider'};
    res.json({authenticated:!!user,...(user?{user}:{}),csrf_token:'synthetic-csrf',mail_ready:false});
  });
  app.get('/api/provider/subscription',(req,res)=>res.json(snapshot(state(req),'subscription')));
  app.get('/api/provider/publications/:id/payment-summary',(req,res)=>{
    assert.equal(req.params.id,PUB_ID);res.json(snapshot(state(req),'publication'));
  });
  for(const [key,prefix] of [['subscription','/api/provider/subscription'],['publication','/api/provider/publications']]){
    app.get(prefix+'/payments/:id',(req,res)=>{
      const s=state(req);s.apiReads.push(req.path);
      const p=s.payments[key].find(value=>sameId(value.id,req.params.id)||sameId(value.payment_id,req.params.id));
      if(!p)return res.status(404).json({error:'Unknown synthetic payment',code:'PAYMENT_NOT_FOUND'});
      if(s.nextStatus[key]){p.status=s.nextStatus[key];delete s.nextStatus[key];}
      return res.json({payment:p});
    });
    app.post(prefix+(key==='publication'?'/:id':'')+'/checkout',(req,res)=>{
      const s=state(req);assert.equal(s.free,false,'Free launch must not post a checkout');
      assert.equal(req.get(key==='subscription'?'X-Account-CSRF':'X-Provider-CSRF'),'synthetic-csrf');
      if(key==='publication'){assert.equal(req.params.id,PUB_ID);assert.equal(req.body.expected_revision,REVISION);}
      for(const field of Object.keys(BILLING))assert.equal(req.body[field],BILLING[field]);
      const needed=['terms_accepted','privacy_accepted','service_start_accepted',key==='subscription'?'recurring_accepted':'rights_accepted'];
      for(const field of needed)assert.equal(req.body[field],true);
      s.posts.push({key,at:Date.now()});
      if(s.checkoutError)return res.status(503).json({error:'Synthetic payment preparation failed'});
      const p=payment(key);s.payments[key]=[p];
      res.json({payment:p,gateway_url:GATEWAY});
    });
  }
  app.get('/szolgaltatoi-elofizetes',(_req,res)=>res.type('html').send(subscriptionViews.renderProviderPricingPage()));
  app.get('/fiokom/elofizetes',(req,res)=>res.type('html').send(subscriptionViews.renderSubscriptionPage(new Date(state(req).free?'2026-12-15':'2027-04-02'))));
  app.get('/fiokom/cikkfizetes',(req,res)=>res.type('html').send(publicationViews.renderProviderPublicationPaymentPage(new Date(state(req).free?'2026-12-15':'2027-04-02'))));
  app.get('/fizetesi-adatkezeles',(_req,res)=>res.type('html').send(subscriptionViews.renderPaymentPrivacy()));
  app.get('/cikk/private-health-sentinel',(_req,res)=>res.type('html').send(siteShell('Private URL fixture',
    '<main id="tartalom"><h1>Isolated article</h1><a id="commerce-link" href="/szolgaltatoi-elofizetes">Commerce</a></main>',{canonical:'/cikk/private-health-sentinel'})));
  app.get('/api/public/articles',(_req,res)=>res.json([]));
  app.post('/api/public/statistics/view',(_req,res)=>res.status(204).end());
  app.use(express.static(ROOT,{index:false,fallthrough:true}));
  app.use((error,_req,res,_next)=>{fixtureErrors.push(error.message);res.status(500).json({error:'Fixture failure'});});
  server=await new Promise(resolve=>{const listening=app.listen(0,'127.0.0.1',()=>resolve(listening));});
  base='http://127.0.0.1:'+server.address().port;
}

// Substitute only the vendor SDK. Its queued API calls are still produced by
// the real client, consent UI and checkout scripts served above.
const SDK_STUB=`(()=>{
  const queue=Array.from(window.bp?.q||[]);
  window.__recordBarion({kind:'sdk',cookie:document.cookie,url:location.href,referrer:document.referrer});
  const record=(...args)=>{window.__recordBarion({kind:'call',args:JSON.parse(JSON.stringify(args)),url:location.href});};
  record.q=[];record.l=window.bp?.l;window.bp=record;
  for(const args of queue)record(...Array.from(args));
})();`;

async function newBrowser({user='provider',free=false,choice,staleCookie=false,blocked=false,viewport={width:1440,height:1000}}={}) {
  const id=crypto.randomBytes(10).toString('hex');
  const s={id,user,free,calls:[],sdk:[],external:[],gateways:[],apiReads:[],posts:[],errors:[],
    payments:{subscription:[],publication:[]},nextStatus:{}};
  scenarios.set(id,s);
  const context=await browser.newContext({viewport,reducedMotion:'reduce'});contexts.push(context);
  context.setDefaultTimeout(10000);
  await context.addCookies([{name:'pixel_fixture',value:id,url:base}]);
  if(staleCookie)await context.addCookies([{name:'BarionMarketingConsent.123456',value:'1',url:base}]);
  await context.exposeBinding('__recordBarion',(_source,value)=>{
    if(value.kind==='sdk')s.sdk.push(value);else s.calls.push(value);
  });
  if(choice!==undefined)await context.addInitScript(({key,value,origin})=>{
    if(location.origin===origin&&!sessionStorage.getItem('pixel-fixture-seeded')){
      localStorage.setItem(key,typeof value==='string'?value:JSON.stringify(value));
      sessionStorage.setItem('pixel-fixture-seeded','1');
    }
  },{key:CHOICE_KEY,value:choice,origin:base});
  context.on('page',page=>page.on('pageerror',error=>s.errors.push(error.message)));
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin===base)return route.continue();
    if(url.origin===PIXEL_ORIGIN&&url.pathname==='/bp.js'){
      if(blocked)return route.abort('blockedbyclient');
      return route.fulfill({status:200,contentType:'application/javascript',body:SDK_STUB});
    }
    if(url.origin==='https://secure.barion.com'&&url.pathname==='/Pay'){
      s.gateways.push({url:url.href,at:Date.now()});
      return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Synthetic gateway</title><p>No payment was made.</p>'});
    }
    s.external.push(url.href);return route.abort('blockedbyclient');
  });
  const page=await context.newPage();
  return {context,page,s};
}
async function load(f,route,{pixel=true}={}) {
  await f.page.goto(base+route,{waitUntil:'networkidle'});
  if(pixel){
    await f.page.waitForFunction(()=>!!window.MentalBarionPixel);
    await until(()=>f.s.sdk.length>0,'Stubbed SDK received the actual Base code');
  }
}
async function accept(f) {
  await f.page.locator('#barion-consent-accept').click();
  await until(()=>consents(f.s,'grantConsent').length>0,'Explicit marketing grant');
}
async function completeForm(f,key) {
  const form=f.page.locator('#'+(key==='subscription'?'subscriptionCheckoutForm':'publicationCheckoutForm'));
  await form.waitFor({state:'visible'});
  for(const [name,value] of Object.entries(BILLING)){
    const field=form.locator('[name="'+name+'"]');
    if(name==='billing_country')await field.selectOption(value);else await field.fill(value);
  }
  for(const checkbox of await form.locator('input[type="checkbox"][required]').all())await checkbox.check();
  return form;
}
async function checkout(f,key) {
  await completeForm(f,key);
  await Promise.all([f.page.waitForURL('https://secure.barion.com/Pay?**'),
    f.page.locator('#'+(key==='subscription'?'subscriptionPay':'publicationPay')).click()]);
  assert.equal(f.s.posts.length,1);assert.equal(f.s.gateways.length,1);
  assert(f.s.gateways[0].at>=f.s.posts[0].at,'A valid fixture server response preceded redirect');
}
async function check(name,run) {
  await run();report.checks.push({name,result:'pass'});console.log('PASS '+name);
}

async function main() {
  await startFixture();fs.mkdirSync(ARTIFACTS,{recursive:true});browser=await chromium.launch({headless:true});
  await check('Default consent is off; real paid form needs a separate explicit marketing choice',async()=>{
    const f=await newBrowser();await load(f,routeFor('subscription'));
    assert(f.s.calls.some(x=>x.args[0]==='init'),'Base initializes even with BARION_PAYMENTS_ENABLED=0');
    assert.equal(tracks(f.s).length,0);assert.equal(identity(f.s).length,0);
    assert(consents(f.s,'rejectConsent').length>0,'Absent consent is rejected');
    await f.page.locator('#barion-consent-close').click();
    await completeForm(f,'subscription');
    assert.equal(tracks(f.s).length,0,'Billing and mandatory checkout checkboxes do not grant marketing');
    await f.page.locator('#barion-consent-settings').click();
    await accept(f);
    await until(()=>tracks(f.s,'contentView').length>0&&identity(f.s).length>0,'Accepted provider product view and hashed identity');
    assertProduct(tracks(f.s,'contentView').at(-1).args[2],6350);
    assert(identity(f.s).every(x=>x.args[1]==='setEncryptedEmail'&&x.args[2]===EMAIL_HASH));noPersonalData(f.s);
    await f.context.close();
  });
  await check('Mobile consent settings are keyboard operable and revocation suppresses further Full events',async()=>{
    const f=await newBrowser({choice:consent(),viewport:{width:390,height:844}});await load(f,routeFor('subscription'));
    await until(()=>tracks(f.s,'contentView').length>0,'Previously accepted product view');
    const settings=f.page.locator('#barion-consent-settings');await settings.focus();await f.page.keyboard.press('Enter');
    await f.page.locator('#barion-consent-panel').waitFor({state:'visible'});
    const dimensions=await f.page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
    assert(dimensions.document<=dimensions.viewport+1,'Consent UI fits a mobile viewport');
    await f.page.screenshot({path:path.join(ARTIFACTS,'barion-pixel-consent-mobile.png')});
    await f.page.locator('#barion-consent-reject').focus();await f.page.keyboard.press('Space');
    await until(()=>consents(f.s,'rejectConsent').length>0,'Marketing consent withdrawn');
    const previous=tracks(f.s).length;
    await f.page.evaluate(()=>{
      window.MentalBarionPixel.productView('publication',{gross:12700,environment:'production'});
      window.MentalBarionPixel.beginCheckout('subscription',{gross:6350,environment:'production'});
    });
    await f.page.waitForLoadState('networkidle');assert.equal(tracks(f.s).length,previous);
    await settings.focus();await f.page.keyboard.press('Enter');
    await f.page.locator('#barion-consent-panel').waitFor({state:'visible'});await f.page.keyboard.press('Escape');
    await f.page.locator('#barion-consent-panel').waitFor({state:'hidden'});
    assert.equal(await settings.evaluate(node=>node===document.activeElement),true,'Closing settings restores keyboard focus');
    noPersonalData(f.s);await f.context.close();
  });
  await check('Expired or malformed consent clears stale Barion grants before SDK initialization',async()=>{
    for(const choice of [consent('granted',true),'{broken-json', {...consent(),pixel_id:'BP-9999999999-99'}]){
      const f=await newBrowser({choice,staleCookie:true});await load(f,routeFor('subscription'));
      assert(!f.s.sdk[0].cookie.includes('BarionMarketingConsent.123456=1'),'Stale vendor consent was cleared before SDK loaded');
      assert.equal(tracks(f.s).length,0);assert.equal(identity(f.s).length,0);
      await f.page.locator('#barion-consent-panel').waitFor({state:'visible'});await f.context.close();
    }
  });
  await check('Consent allows public product views without identifying anonymous or reader accounts',async()=>{
    for(const user of ['anonymous','reader']){
      const f=await newBrowser({user});await load(f,'/szolgaltatoi-elofizetes');await accept(f);
      await until(()=>tracks(f.s,'contentView').length>=2,'Both public service offers are described');
      const isFree=await f.page.locator('script[data-barion-pixel-id]').getAttribute('data-barion-offer-free');
      for(const call of tracks(f.s,'contentView'))assertProduct(call.args[2],isFree==='1'?0:call.args[2].unitPrice);
      if(isFree!=='1')assert.deepEqual([...new Set(tracks(f.s,'contentView').map(x=>x.args[2].unitPrice))].sort((a,b)=>a-b),[6350,12700]);
      assert.equal(identity(f.s).length,0,'Only authenticated providers may supply identity');noPersonalData(f.s);await f.context.close();
    }
  });
  await check('Free listing and publication offers never begin checkout or report a purchase',async()=>{
    for(const key of ['subscription','publication']){
      const f=await newBrowser({free:true,choice:consent()});await load(f,routeFor(key));
      await until(()=>tracks(f.s,'contentView').length>0,'Free product view');
      assertProduct(tracks(f.s,'contentView').at(-1).args[2],0);
      assert.equal(await f.page.locator('#'+(key==='subscription'?'subscriptionCheckoutForm':'publicationCheckoutForm')).isVisible(),false);
      assert.equal(f.s.posts.length,0);assert.equal(tracks(f.s).filter(x=>x.args[1]!=='contentView').length,0);await f.context.close();
    }
  });
  await check('Paid subscription and publication checkouts emit valid funnel events before the mocked gateway',async()=>{
    for(const key of ['subscription','publication']){
      const f=await newBrowser({choice:consent()});await load(f,routeFor(key));await checkout(f,key);
      await until(()=>tracks(f.s,'initiatePurchase').length===1,'Purchase initiation before redirect');
      const gross=plan(key).gross,cart=tracks(f.s,'addToCart');
      assert.equal(cart.length,1);assertProduct(cart[0].args[2],gross);assert.equal(cart[0].args[2].totalItemPrice,gross);
      assertOrder(tracks(f.s,'initiateCheckout')[0],gross,1);assertOrder(tracks(f.s,'initiatePurchase')[0],gross,2);
      assert.equal(tracks(f.s,'purchase').length,0,'Gateway arrival is not payment confirmation');
      noPersonalData(f.s);await f.context.close();
    }
  });
  await check('Server-confirmed success and failure are measured once; page reload does not duplicate purchases',async()=>{
    for(const key of ['subscription','publication'])for(const status of ['succeeded','failed']){
      const f=await newBrowser({choice:consent()});f.s.payments[key]=[payment(key,status)];
      await load(f,returnRoute(key));await until(()=>tracks(f.s,'purchase').length===1,'Verified terminal payment');
      assertOrder(tracks(f.s,'purchase')[0],plan(key).gross,status==='succeeded'?3:-1);
      await load(f,returnRoute(key));assert.equal(tracks(f.s,'purchase').length,1,'A repeat return URL is deduplicated');
      noPersonalData(f.s);await f.context.close();
    }
  });
  await check('Pending result refresh and resume use only the payment supplied by the authenticated API',async()=>{
    for(const key of ['subscription','publication']){
      const f=await newBrowser({choice:consent()});f.s.payments[key]=[payment(key)];await load(f,routeFor(key));
      assert.equal(tracks(f.s,'purchase').length,0);
      f.s.nextStatus[key]='succeeded';
      await f.page.locator('#'+(key==='subscription'?'subscriptionRefresh':'publicationPaymentRefresh')).click();
      await until(()=>tracks(f.s,'purchase').length===1,'Pending payment verified after refresh');
      assertOrder(tracks(f.s,'purchase')[0],plan(key).gross,3);await f.context.close();
      const resumed=await newBrowser({choice:consent()});resumed.s.payments[key]=[payment(key)];await load(resumed,routeFor(key));
      await Promise.all([resumed.page.waitForURL('https://secure.barion.com/Pay?**'),
        resumed.page.locator('#'+(key==='subscription'?'subscriptionResume':'publicationPaymentResume')).click()]);
      await until(()=>tracks(resumed.s,'initiatePurchase').length===1,'Resumed verified payment initiation');
      assert.equal(resumed.s.posts.length,0,'Resume does not create another checkout');
      assert.equal(tracks(resumed.s,'purchase').length,0);await resumed.context.close();
    }
  });
  await check('Forged return URLs, historical payments, renewals and refunds do not manufacture purchases',async()=>{
    for(const key of ['subscription','publication']){
      for(const sample of [
        {record:payment(key,'succeeded'),url:routeFor(key)},
        {record:payment(key,'succeeded'),url:returnRoute(key,FORGED_ID)},
        {record:payment(key,'refunded'),url:returnRoute(key)},
        {record:payment(key,'succeeded',{refund_amount:100}),url:returnRoute(key)},
        ...(key==='subscription'?[{record:payment(key,'succeeded',{kind:'renewal'}),url:returnRoute(key)}]:[])
      ]){
        const f=await newBrowser({choice:consent()});f.s.payments[key]=[sample.record];await load(f,sample.url);
        assert.equal(tracks(f.s,'purchase').length,0);await f.context.close();
      }
    }
  });
  await check('Blocked SDK and throwing or stalled measurement helpers never block valid payment redirects',async()=>{
    for(const mode of ['blocked','throws','stalls']){
      const key=mode==='throws'?'publication':'subscription',f=await newBrowser({choice:consent(),blocked:mode==='blocked'});
      await load(f,routeFor(key),{pixel:mode!=='blocked'});
      if(mode!=='blocked')await f.page.evaluate(mode=>{
        window.MentalBarionPixel={...window.MentalBarionPixel,paymentStarted:()=>{
          if(mode==='throws')throw new Error('Synthetic analytics failure');return new Promise(()=>{});
        }};
      },mode);
      await checkout(f,key);
      assert(f.s.gateways[0].at-f.s.posts[0].at<1800,'Analytics cannot hold a prepared payment indefinitely');
      await f.context.close();
    }
  });
  await check('Sensitive incoming URLs are normalized before any vendor code reads document context',async()=>{
    const f=await newBrowser({user:'anonymous'});await load(f,'/cikk/private-health-sentinel',{pixel:false});
    assert.equal(f.s.sdk.length,0,'A mental-health article does not load a commerce tracker');
    await f.page.locator('#commerce-link').click();await f.page.waitForLoadState('networkidle');
    await until(()=>f.s.sdk.length>0,'Safe commerce document initializes its Base');
    assert.equal(new URL(f.page.url()).pathname,'/szolgaltatoi-elofizetes');assert.equal(f.s.sdk[0].referrer,'');
    assert(!JSON.stringify(f.s.sdk).includes('private-health-sentinel'));
    await load(f,'/szolgaltatoi-elofizetes?private=private-health-sentinel');
    assert.equal(new URL(f.page.url()).search,'');
    assert(f.s.sdk.every(x=>!x.url.includes('private-health-sentinel')&&!x.referrer.includes('private-health-sentinel')));
    await f.context.close();
  });
  assert.deepEqual(fixtureErrors,[],'Fixture APIs encountered no unexpected failures');
  for(const s of scenarios.values()){
    assert.deepEqual(s.external,[],'An unexpected external request escaped the allowlist');
    assert.deepEqual(s.errors,[],'Browser code raised no unhandled exceptions');
    noPersonalData(s);
  }
  report.result='pass';report.contexts=scenarios.size;
}

(async()=>{
  try {await main();}
  catch(error){report.result='fail';report.error=error.stack;console.error(error.stack);process.exitCode=1;}
  finally {
    for(const context of contexts)await context.close().catch(()=>{});
    if(browser)await browser.close();
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    fs.mkdirSync(ARTIFACTS,{recursive:true});
    fs.writeFileSync(path.join(ARTIFACTS,'barion-pixel-browser.json'),JSON.stringify(report,null,2)+'\n');
  }
})();
