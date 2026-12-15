'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const path=require('node:path');
const {barionConfig,createBarionClient}=require('../lib/barion.cjs');
const {pixelContextAllowed}=require('../lib/barion-pixel.cjs');
const {safeAccountNext}=require('../lib/provider-accounts.cjs');
const {renderArticle,renderHomeFeatured}=require('../lib/article-views.cjs');
const {createMcpArticleService}=require('../lib/mcp-articles.cjs');
const {renderProviderPricingPage,renderSubscriptionTerms,renderPaymentInformation}=require('../lib/subscription-views.cjs');

const env={BARION_ENVIRONMENT:'production',BARION_POS_KEY:crypto.randomUUID(),BARION_PAYEE_EMAIL:'merchant@example.test',BARION_PAYMENTS_ENABLED:'true',BARION_RECURRING_ENABLED:'false',BARION_PIXEL_ID:'BP-1234567890-01'};

test('one-time payments work independently of recurring approval while all merchant gates remain required',async()=>{
  assert.equal(barionConfig(env).ready,false,'a subscription still requires recurrence approval');
  assert.equal(barionConfig(env,{mode:'one_time'}).ready,true);
  assert.equal(barionConfig(env,{mode:'one_time'}).recurring_enabled,false);
  for(const field of ['BARION_ENVIRONMENT','BARION_POS_KEY','BARION_PAYEE_EMAIL','BARION_PAYMENTS_ENABLED']){
    assert.equal(barionConfig({...env,[field]:''},{mode:'one_time'}).ready,false,field);
  }
  assert.equal(barionConfig({...env,BARION_PIXEL_ID:'invalid'},{mode:'one_time'}).ready,false);
  assert.equal(barionConfig({...env,BARION_PIXEL_ENVIRONMENT:'sandbox'},{mode:'one_time'}).ready,false);
  let calls=0;
  const fetchImpl=async()=>{calls++;return {ok:true,json:async()=>({PaymentId:crypto.randomUUID()})};};
  await assert.rejects(createBarionClient({env,fetchImpl}).start({},crypto.randomUUID()),{code:'PAYMENTS_NOT_CONFIGURED'});
  assert.equal(calls,0);
  await createBarionClient({env,fetchImpl,mode:'one_time'}).start({PaymentRequestId:crypto.randomUUID()},crypto.randomUUID());
  assert.equal(calls,1);
});

test('the publication payment Pixel excludes manuscript URLs and sensitive query/referrer content',()=>{
  const id=crypto.randomUUID();
  const allowed=(path,search='',referrer='')=>pixelContextAllowed({path,search,referrer,origin:'https://mental.hu'});
  assert(allowed('/fiokom/cikkfizetes','?id='+id));
  assert(allowed('/fiokom/cikkfizetes','?id='+id+'&paymentId='+crypto.randomUUID()));
  for(const route of ['/fiokom/cikkek','/fiokom/ugyfelek','/api/provider/publications/'+id+'/preview'])assert(!allowed(route));
  for(const query of ['?id=private-title','?id='+id+'&title=Private','?id='+id+'&note=Private'])assert(!allowed('/fiokom/cikkfizetes',query));
  assert(!allowed('/fiokom/cikkfizetes','?id='+id,'https://mental.hu/fiokom/cikkek?title=Private'));
  assert(!allowed('/fiokom/elofizetes','?id='+id),'publication ID is only accepted on the dedicated payment page');
});

test('account return paths retain only the internal publication page and a valid opaque payment id',()=>{
  const payment='/fiokom/cikkfizetes?id='+crypto.randomUUID();
  assert.equal(safeAccountNext('/fiokom/cikkek'),'/fiokom/cikkek');
  assert.equal(safeAccountNext(payment),payment);
  for(const input of ['//evil.example','https://mental.hu.evil.example/fiokom/cikkek',payment+'&next=https://evil.example','/fiokom/cikkfizetes?id=health-title'])assert.equal(safeAccountNext(input),'/fiokom');
});

test('paid expert articles are labelled on the reader and homepage while other editorial articles retain their identity',()=>{
  const article={slug:'expert-test',title:'Szakmai cikk',category:'Önismeret',excerpt:'Bevezető',content_html:'<p>Szakmai szöveg.</p>',author_name:'Teszt szakértő',publication_origin:'provider_publication'};
  assert.match(renderArticle(article),/Fizetett szakértői megjelenés/);
  assert.match(renderHomeFeatured([article]),/Fizetett szakértői megjelenés/);
  assert.doesNotMatch(renderArticle({...article,publication_origin:'cms'}),/Fizetett szakértői megjelenés/);
  const freeArticle={...article,publication_funding:'free_launch'};
  assert.match(renderArticle(freeArticle),/Szakértői megjelenés/);
  assert.match(renderArticle(freeArticle),/díjmentes induló időszakban jelent meg/);
  assert.doesNotMatch(renderArticle(freeArticle),/Fizetett szakértői megjelenés|díj ellenében megjelenő/);
  assert.doesNotMatch(renderHomeFeatured([freeArticle]),/Fizetett szakértői megjelenés/);
  for(const render of [renderProviderPricingPage,renderSubscriptionTerms,renderPaymentInformation]){
    const body=render();assert.match(body,/10 000 Ft/);assert.match(body,/12 700 Ft/);assert.match(body,/30 000 Ft/);
  }
});

test('the generic editorial connector cannot change or republish a paid member article',async()=>{
  const calls=[];
  const client={release(){},async query(sql){calls.push(sql);if(sql.startsWith('SELECT a.* FROM articles'))return {rows:[{id:'25',publication_origin:'provider_publication'}]};return {rows:[]};}};
  const service=createMcpArticleService({pool:{connect:async()=>client},root:path.resolve(__dirname,'..')});
  const actor={email:'admin@example.test',clientId:'publication-test'};
  await assert.rejects(service.updateArticle({article_id:25,expected_revision:'a'.repeat(64),approved:true,title:'Bypass'},actor),{code:'PROVIDER_PUBLICATION_USE_ADMIN_WORKFLOW'});
  await assert.rejects(service.publishArticle({article_id:25,expected_revision:'a'.repeat(64),confirm_publish:true},actor),{code:'PROVIDER_PUBLICATION_USE_ADMIN_WORKFLOW'});
  assert(!calls.some(sql=>/^\s*(INSERT|UPDATE|DELETE)\b/.test(sql)));
});
