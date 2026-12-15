'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {invoiceMetadata,positiveId}=require('../lib/provider-billing-admin.cjs');
const {pixelMarkup,validPixelId}=require('../lib/barion-pixel.cjs');

test('invoice recording validates actual documents and rejects executable or insecure URLs',()=>{
  assert(positiveId('123'));assert(!positiveId('9223372036854775808'));assert(!positiveId('1;DROP'));
  assert.deepEqual(invoiceMetadata({status:'issued',invoice_number:'2026/001',invoice_url:'https://billing.example.test/invoice/123'}),{status:'issued',number:'2026/001',url:'https://billing.example.test/invoice/123'});
  for(const url of ['javascript:alert(1)','http://billing.example.test/1','https://user:pass@billing.example.test/1','/invoice.pdf'])assert.throws(()=>invoiceMetadata({status:'issued',invoice_number:'2026/001',invoice_url:url}));
  assert.throws(()=>invoiceMetadata({status:'paid',invoice_number:'1',invoice_url:'https://billing.example.test/1'}));
});

test('Pixel is available for merchant review independently of payment enablement, only on commerce pages',()=>{
  const env={BARION_PIXEL_ID:'BP-1234567890-01',BARION_PAYMENTS_ENABLED:'0'};
  assert(validPixelId(env.BARION_PIXEL_ID));assert(!validPixelId('BPT-1234567890-01'));
  assert.match(pixelMarkup('/fiokom/elofizetes',env),/barion-pixel\.js/);
  assert.match(pixelMarkup('/fiokom/elofizetes',env),/data-barion-pixel-mode="full"/);
  for(const route of ['/','/cikkek','/cikk/szorongas','/fiokom','/fiokom/ugyfelek','/admin'])assert.equal(pixelMarkup(route,env),'');
  const recovered=pixelMarkup('/fiokom/elofizetes',{...env,BARION_PIXEL_ID:'<script>'});
  assert.match(recovered,/data-barion-pixel-id="BP-1Hmbn0wbGR-58"/);
  assert.match(recovered,/data-barion-host="mental.hu"/);
  assert(!recovered.includes('<script>'),'A malformed override is never reflected into markup');
  assert.equal(pixelMarkup('/fiokom/elofizetes',{...env,BARION_PIXEL_ID:'<script>',BARION_PIXEL_ENVIRONMENT:'sandbox'}),'');
  assert.equal(pixelMarkup('/fiokom/elofizetes',{...env,BARION_PIXEL_MODE:'off'}),'');
});
