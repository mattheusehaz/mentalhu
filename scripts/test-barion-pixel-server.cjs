'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const crypto=require('node:crypto');
const {pixelConfig,pixelEnabled,pixelMarkup,pixelNoScript,pixelContextAllowed,createPixelRequestGuard,createPixelNoScriptHandler,PRODUCTION_PIXEL_ID}=require('../lib/barion-pixel.cjs');
const {barionConfig}=require('../lib/barion.cjs');
const {siteShell}=require('../lib/site-shell.cjs');
const {renderPaymentPrivacy}=require('../lib/subscription-views.cjs');
const env={NODE_ENV:'test',BARION_PIXEL_ID:'BP-1234567890-01',BARION_PIXEL_MODE:'full',BARION_PIXEL_ENVIRONMENT:'production',BARION_PAYMENTS_ENABLED:'0'};

test('owner-supplied public Pixel is independent of payment credentials and has safe testing overrides',()=>{
  assert.equal(PRODUCTION_PIXEL_ID,'BP-1Hmbn0wbGR-58');
  assert.equal(pixelConfig({NODE_ENV:'production'}).id,PRODUCTION_PIXEL_ID);
  assert.equal(pixelConfig({NODE_ENV:'production'}).host,'mental.hu');
  assert(pixelEnabled(env));
  assert.equal(barionConfig(env).ready,false,'The Pixel must not activate payments');
  assert.equal(pixelEnabled({NODE_ENV:'test'}),false,'No real tracking by default in isolated tests');
  assert.equal(pixelEnabled({...env,BARION_PIXEL_ID:'BP-invalid'}),false);
  assert.equal(pixelEnabled({...env,BARION_PIXEL_MODE:'off'}),false);
  assert.equal(pixelEnabled({...env,BARION_PIXEL_MODE:'unknown'}),false);
  assert.equal(pixelConfig({...env,BARION_PIXEL_MODE:'base'}).mode,'base');
  assert.equal(pixelConfig(env).host,'');
});

test('commerce markup supplies complete configuration, while private and editorial pages stay excluded',()=>{
  for(const path of ['/szolgaltatoi-elofizetes','/fiokom/elofizetes','/fiokom/cikkfizetes','/aszf','/fizetesi-tajekoztato','/fizetesi-adatkezeles']){
    const markup=pixelMarkup(path,env),noscript=pixelNoScript(path,env);
    assert.match(markup,/data-barion-pixel-mode="full"/);
    assert.match(markup,/data-barion-environment="production"/);
    assert.match(markup,/data-barion-consent-version="20261215-v1"/);
    assert.match(markup,/barion-pixel\.css/);
    assert.match(markup,/defer><\/script>/);
    assert.match(noscript,/https:\/\/pixel\.barion\.com\/a\.gif\?ba_pixel_id=BP-1234567890-01&amp;ev=contentView&amp;noscript=1/);
    assert.match(noscript,/referrerpolicy="no-referrer"/);
  }
  for(const path of ['/','/cikk/depresszio','/szolgaltato/szakember','/fiokom','/fiokom/cikkek','/fiokom/ugyfelek','/admin/','/api/account/me']){
    assert.equal(pixelMarkup(path,env),'');assert.equal(pixelNoScript(path,env),'');
  }
  const previous=process.env.BARION_PIXEL_ID;
  try{
    process.env.BARION_PIXEL_ID=env.BARION_PIXEL_ID;
    const markup=siteShell('Fizetés','<main>Szolgáltatói megrendelés</main>',{canonical:'/fiokom/elofizetes'});
    assert(markup.indexOf('<noscript>')>markup.indexOf('<body'),'The image fallback belongs in the body');
    assert(markup.includes('href="/fizetesi-adatkezeles#barion-sutik" rel="noreferrer"'));
  }finally{if(previous===undefined)delete process.env.BARION_PIXEL_ID;else process.env.BARION_PIXEL_ID=previous;}
  const privacy=renderPaymentPrivacy();
  for(const word of ['Full Barion Pixel','30 nap','BarionMarketingConsent.xxx','mental_barion_consent','mental_barion_events','data-barion-settings','2026. december 15.'])assert(privacy.includes(word),word);
  assert(!privacy.includes('nem kapcsol be Full Barion Pixelt'));
});

test('a malformed production override recovers only the host-locked public Pixel and never enables payments',()=>{
  const production={NODE_ENV:'production',BARION_PIXEL_ID:'BP-placeholder',BARION_ENVIRONMENT:'production',
    BARION_POS_KEY:crypto.randomUUID(),BARION_PAYEE_EMAIL:'merchant@example.test',BARION_PAYMENTS_ENABLED:'1',BARION_RECURRING_ENABLED:'1'};
  const recovered=pixelConfig(production);
  assert.equal(recovered.id,PRODUCTION_PIXEL_ID);
  assert.equal(recovered.source,'owner-default');
  assert.equal(recovered.invalid_override,true);
  assert.equal(recovered.host,'mental.hu');
  assert.equal(recovered.environment,'production');
  assert.equal(recovered.enabled,true);
  for(const mode of ['recurring','one_time']){
    assert.equal(barionConfig(production,{mode}).ready,false,'Malformed environment must still block payment activation');
    assert.equal(barionConfig({...production,BARION_PIXEL_ID:PRODUCTION_PIXEL_ID},{mode}).ready,true);
  }
  assert.equal(pixelConfig({...production,BARION_PIXEL_MODE:'off'}).enabled,false);
  assert.equal(pixelConfig({...production,BARION_PIXEL_MODE:'base'}).mode,'base');
  for(const changes of [{NODE_ENV:'test'},{BARION_ENVIRONMENT:'sandbox'},{BARION_PIXEL_ENVIRONMENT:'sandbox'}]){
    const isolated=pixelConfig({...production,...changes});
    assert.equal(isolated.id,'');assert.equal(isolated.enabled,false);
  }
  assert.equal(pixelConfig({...production,NODE_ENV:'test'}).source,'test-disabled');
});

test('unsafe commerce entry is redirected before vendor markup and preserves only actual payment identifiers',async()=>{
  const app=express();app.use(createPixelRequestGuard({env}));
  app.use((req,res)=>res.type('html').send('Clean commerce document'));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+server.address().port;
  const id=crypto.randomUUID(),paymentId=crypto.randomUUID();
  const request=(path,headers={})=>fetch(base+path,{redirect:'manual',headers,signal:AbortSignal.timeout(5000)});
  try{
    for(const [path,headers,expected] of [
      ['/szolgaltatoi-elofizetes?utm_term=private-health-topic',{},'/szolgaltatoi-elofizetes'],
      ['/szolgaltatoi-elofizetes',{Referer:'https://search.example/health'},'/szolgaltatoi-elofizetes'],
      ['/fiokom/cikkfizetes?id='+id+'&note=private&paymentId='+paymentId,{},'/fiokom/cikkfizetes?id='+id+'&paymentId='+paymentId],
      ['/fiokom/cikkfizetes?id='+id,{Referer:base+'/fiokom/cikkek?title=private'},'/fiokom/cikkfizetes?id='+id],
      ['/fiokom/elofizetes/',{},'/fiokom/elofizetes'],
      ['/fiokom/elofizetes?paymentId='+paymentId+'&paymentid='+crypto.randomUUID(),{},'/fiokom/elofizetes?paymentId='+paymentId]
    ]){
      const response=await request(path,headers);
      assert.equal(response.status,303,path);
      assert.equal(response.headers.get('location'),expected);
      assert.equal(response.headers.get('referrer-policy'),'no-referrer');
      assert.match(response.headers.get('cache-control'),/no-store/);
      const text=await response.text();assert(!text.includes('private-health-topic'));assert(!text.includes('pixel.barion.com'));
      assert.equal((await request(expected)).status,200,'Clean follow-up does not loop');
    }
    for(const [path,headers] of [
      ['/szolgaltatoi-elofizetes',{}],
      ['/fiokom/elofizetes?paymentId='+paymentId,{Referer:'https://secure.barion.com/Pay'}],
      ['/fizetesi-adatkezeles',{Referer:base+'/aszf'}],
      ['/cikk/mental-health?note=private',{Referer:'https://search.example/health'}]
    ])assert.equal((await request(path,headers)).status,200,path);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('only known settings fragment and safe payment context may initialize the browser Pixel',()=>{
  assert(pixelContextAllowed({path:'/fizetesi-adatkezeles',hash:'#barion-sutik'}));
  assert(!pixelContextAllowed({path:'/fizetesi-adatkezeles',hash:'#private-health-topic'}));
  assert(!pixelContextAllowed({path:'/fiokom/elofizetes',referrer:'https://mental.hu/cikk/szorongas'}));
  assert(!pixelContextAllowed({path:'/fiokom/elofizetes',search:'?email=private@example.test'}));
  assert(!pixelContextAllowed({path:'/fiokom/elofizetes',search:'?id='+crypto.randomUUID()}));
  assert(!pixelContextAllowed({path:'/fiokom/elofizetes',referrer:'https://user:pass@mental.hu/aszf'}));
});

test('JavaScript-free fallback cannot use the real production Pixel from a copied or local site',async()=>{
  const app=express();app.set('trust proxy',1);
  const recoveredEnv={NODE_ENV:'production',BARION_PIXEL_ID:'BP-placeholder'};
  app.get('/barion-pixel/noscript.gif',createPixelNoScriptHandler({env:recoveredEnv}));
  assert.match(pixelNoScript('/szolgaltatoi-elofizetes',recoveredEnv),/src="\/barion-pixel\/noscript\.gif"/);
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url='http://127.0.0.1:'+server.address().port+'/barion-pixel/noscript.gif';
  try{
    for(const headers of [{},{'X-Forwarded-Host':'copied.example','X-Forwarded-Proto':'https'},{'X-Forwarded-Host':'mental.hu','X-Forwarded-Proto':'http'}]){
      const response=await fetch(url,{headers,redirect:'manual'});
      assert.equal(response.status,204);assert.equal(response.headers.get('location'),null);
    }
    const response=await fetch(url,{headers:{'X-Forwarded-Host':'mental.hu','X-Forwarded-Proto':'https'},redirect:'manual'});
    assert.equal(response.status,302);
    assert.equal(response.headers.get('location'),'https://pixel.barion.com/a.gif?ba_pixel_id='+PRODUCTION_PIXEL_ID+'&ev=contentView&noscript=1');
    assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
