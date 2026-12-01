'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {invoiceMetadata,positiveId}=require('../lib/provider-billing-admin.cjs');
const {pixelMarkup,validPixelId}=require('../lib/barion-pixel.cjs');

test('invoice recording validates actual documents and rejects executable or insecure URLs',()=>{
  assert(positiveId('123'));assert(!positiveId('9223372036854775808'));assert(!positiveId('1;DROP'));
  assert.deepEqual(invoiceMetadata({status:'issued',invoice_number:'2026/001',invoice_url:'https://billing.example.test/invoice/123'}),{status:'issued',number:'2026/001',url:'https://billing.example.test/invoice/123'});
  for(const url of ['javascript:alert(1)','http://billing.example.test/1','https://user:pass@billing.example.test/1','/invoice.pdf'])assert.throws(()=>invoiceMetadata({status:'issued',invoice_number:'2026/001',invoice_url:url}));
  assert.throws(()=>invoiceMetadata({status:'paid',invoice_number:'1',invoice_url:'https://billing.example.test/1'}));
});

test('Base Pixel is limited to configured commerce pages and never adds marketing consent',()=>{
  const env={BARION_PIXEL_ID:'BP-1234567890-01',BARION_PAYMENTS_ENABLED:'1'};
  assert(validPixelId(env.BARION_PIXEL_ID));assert(!validPixelId('BPT-1234567890-01'));
  assert.match(pixelMarkup('/fiokom/elofizetes',env),/barion-pixel\.js/);
  for(const route of ['/','/cikkek','/cikk/szorongas','/fiokom','/fiokom/ugyfelek','/admin'])assert.equal(pixelMarkup(route,env),'');
  assert.equal(pixelMarkup('/fiokom/elofizetes',{...env,BARION_PAYMENTS_ENABLED:'0'}),'');
  assert.equal(pixelMarkup('/fiokom/elofizetes',{...env,BARION_PIXEL_ID:'<script>'}),'');
  const code=fs.readFileSync(require.resolve('../barion-pixel.js'),'utf8');
  const run=({path='/fiokom/elofizetes',search='',hash='',referrer=''}={})=>{
    const scripts=[],calls=[],window={location:{pathname:path,search,hash,origin:'https://mental.example.test'},bp:(...args)=>calls.push(args)};
    const document={currentScript:{dataset:{barionPixelId:env.BARION_PIXEL_ID}},referrer,createElement:()=>({}),head:{appendChild:node=>scripts.push(node)}};
    vm.runInNewContext(code,{window,document,URL,URLSearchParams,Set,Date});return {scripts,calls};
  };
  const allowed=run();assert.equal(allowed.scripts.length,1);assert.equal(allowed.scripts[0].src,'https://pixel.barion.com/bp.js');assert.equal(allowed.calls[0][0],'init');
  assert(!allowed.calls.some(c=>c[0]==='grantConsent'));
  for(const options of [{path:'/cikk/depresszio'},{search:'?q=mental-health'},{hash:'#private'},{referrer:'https://mental.example.test/cikk/depresszio'},{referrer:'https://health.example.test/private'}])assert.equal(run(options).scripts.length,0);
});
