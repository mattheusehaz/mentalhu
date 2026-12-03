'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {parseDocument}=require('htmlparser2');
const {renderProviderPublicationsPage,renderProviderPublicationPaymentPage}=require('../lib/provider-publication-views.cjs');
const {renderProviderPage}=require('../lib/provider-views.cjs');
const ui=require('../provider-publications.js');
const {FREE_LAUNCH_UNTIL}=require('../lib/provider-promotions.cjs');
const {PUBLICATION_TERMS_VERSION,publicationTerms}=require('../lib/provider-publication-terms.cjs');
const AFTER_PROMOTION=new Date(FREE_LAUNCH_UNTIL);
const all=node=>[node,...(node.children||[]).flatMap(all)];
const nodes=markup=>all(parseDocument(markup));
const text=node=>(node.type==='text'?node.data:'')+(node.children||[]).map(text).join('');

test('private publication views have unique IDs, working accessible references and noindex',()=>{
  for(const render of [renderProviderPublicationsPage,renderProviderPublicationPaymentPage]){
    const markup=render(),elements=nodes(markup),ids=elements.map(node=>node.attribs?.id).filter(Boolean);
    assert.equal(new Set(ids).size,ids.length);
    for(const node of elements)for(const attr of ['for','aria-labelledby','aria-describedby','aria-controls'])for(const id of (node.attribs?.[attr]||'').split(' ').filter(Boolean))assert(ids.includes(id),'Missing '+id);
    assert.match(markup,/<meta name="robots" content="noindex, nofollow">/);
    for(const path of ['/aszf','/fizetesi-tajekoztato','/fizetesi-adatkezeles','/impresszum'])assert(elements.some(node=>node.name==='a'&&node.attribs.href===path),path);
  }
});

test('editor discloses total character, image, price and calendar-month limits',()=>{
  const elements=nodes(renderProviderPublicationsPage()),main=elements.find(node=>node.attribs?.id==='tartalom'),copy=text(main);
  assert.match(copy,/10 000 Ft \+ áfa/);assert.match(copy,/12 700 Ft/);assert.match(copy,/30 000 Ft \+ áfa/);
  assert.match(copy,/naptári hónaponként legfeljebb 2 cikk/i);assert.match(copy,/cím, a bevezető és a törzs együtt/i);
  assert.match(copy,/2028 végéig/);assert.match(copy,/tagságon felül/);
  const upload=elements.find(node=>node.attribs?.id==='publicationImageFile');assert.equal(upload.attribs.accept,'image/jpeg,image/png,image/webp');
  assert(!elements.some(node=>node.attribs?.id==='publicationCheckoutForm'),'checkout must stay on its separate page');
});

test('neutral checkout contains four unchecked required consents and no manuscript editor or recurring order',()=>{
  const markup=renderProviderPublicationPaymentPage(AFTER_PROMOTION),elements=nodes(markup),form=elements.find(node=>node.attribs?.id==='publicationCheckoutForm');assert(form);
  const controls=all(form).filter(node=>['input','select','button'].includes(node.name));
  for(const name of ['terms_accepted','privacy_accepted','rights_accepted','service_start_accepted']){
    const box=controls.find(node=>node.attribs.name===name);assert(box,name);assert.equal(box.attribs.type,'checkbox');assert(Object.hasOwn(box.attribs,'required'));assert(!Object.hasOwn(box.attribs,'checked'));
  }
  assert(!controls.some(node=>/recurring|card|cvc|cvv|kartyaszam/i.test(node.attribs.name||'')));
  for(const id of ['publicationEditor','publicationTitle','publicationExcerpt','publicationBody','publicationImages','publicationPreview'])assert(!elements.some(node=>node.attribs?.id===id),id+' leaks editor DOM');
  const pay=controls.find(node=>node.attribs.id==='publicationPay');assert.match(text(pay),/Megrendelés és fizetés.*12 700 Ft/);assert(Object.hasOwn(pay.attribs,'disabled'));
  assert(markup.indexOf('/assets/barion-banner.svg')<markup.indexOf('id="publicationCheckoutForm"'));
  assert.match(markup,/width="567" height="108"/);
});

test('character limits count Unicode code points across all manuscript fields',()=>{
  const values={title:'😀'.repeat(200),excerpt:'á'.repeat(500),body:'🙂'.repeat(4300),category:'Szakértői tartalom'};
  assert.equal(ui.characterCount(values),5000);assert.equal(ui.textError(values,{submit:true}),'');
  assert.match(ui.textError({...values,body:values.body+'!'}),/5 000/);
  assert.match(ui.textError({...values,title:'😀'.repeat(201)}),/200/);
  assert.equal(ui.count('e\u0301'),2,'combining marks are separate code points, not grapheme clusters');
  assert.match(ui.textError({title:'Cím',body:'Rövid',excerpt:'',category:'Téma'},{submit:true}),/5 karakter/);
});

test('plain text preview escapes markup and preserves paragraph boundaries',()=>{
  const preview=ui.paragraphs('<img src=x onerror=alert(1)>\n\nMásodik <script>bad()</script>\nsor');
  const elements=nodes(preview);assert.equal(elements.filter(node=>node.name==='p').length,2);
  assert(!elements.some(node=>['script','img','iframe','a'].includes(node.name)));
  assert.match(text(parseDocument(preview)),/<img src=x onerror=alert\(1\)>/);
  assert.match(preview,/Második &lt;script&gt;bad\(\)&lt;\/script&gt;\nsor/);
});

test('image metadata and private image URLs cannot cross the declared boundaries',()=>{
  assert.equal(ui.imageTextError({alt_text:'Kép leírása',credit:'Saját fotó',caption:''}),'');
  assert.match(ui.imageTextError({alt_text:'',credit:'Saját fotó'}),/alt/);
  assert.match(ui.imageTextError({alt_text:'a'.repeat(200),credit:'b'.repeat(200),caption:'c'.repeat(201)}),/600/);
  const path='/api/provider/publications/12345678-1234-1234-1234-123456789abc/images/abcdefab-abcd-abcd-abcd-abcdefabcdef',origin='https://mental.hu';
  assert.equal(ui.privateImageUrl(path,origin),path);assert.equal(ui.privateImageUrl('https://tracker.invalid'+path,origin),'');assert.equal(ui.privateImageUrl(path+'?title=private',origin),'');
  assert.equal(ui.privateImageUrl('/media/private.jpg',origin),'');
});

test('checkout validates exact one-time pricing and an actual Barion redirect host',()=>{
  const plan={net:10000,vat:2700,gross:12700,currency:'HUF',recurring:false};assert(ui.planMatches(plan));
  for(const changed of [{gross:6350},{currency:'EUR'},{recurring:true},{vat:0}])assert(!ui.planMatches({...plan,...changed}));
  assert.equal(ui.gatewayUrl('https://secure.barion.com/Pay?id=abc'),'https://secure.barion.com/Pay?id=abc');
  for(const url of ['https://secure.barion.com.evil.invalid/','https://secure.barion.com@evil.invalid/','http://secure.barion.com/','javascript:alert(1)','https://secure.barion.com:444/'])assert.equal(ui.gatewayUrl(url),'');
});

test('account entry links and admin mount are separate from the existing article editor',()=>{
  const account=nodes(renderProviderPage('account'));
  for(const id of ['providerPublicationsCard','providerPublicationsLink']){const link=account.find(node=>node.attribs?.id===id);assert(link);assert.equal(link.attribs.href,'/fiokom/cikkek');assert((link.attribs.rel||'').split(' ').includes('noreferrer'));}
  const markup=readFileSync(require.resolve('../admin/index.html'),'utf8'),admin=nodes(markup);
  assert.equal(admin.filter(node=>node.attribs?.id==='publicationsView').length,1);
  assert(admin.some(node=>node.name==='button'&&node.attribs['data-view']==='publications'));
  assert(markup.indexOf('/admin/publications.js')<markup.indexOf('/admin/admin.js'));
});

test('publication views switch from free to unchanged one-time pricing at the Budapest end-of-day boundary',()=>{
  for(const [now,free] of [[new Date(Date.parse(FREE_LAUNCH_UNTIL)-1),true],[AFTER_PROMOTION,false]]){
    const editor=nodes(renderProviderPublicationsPage(now)),launch=editor.find(node=>node.attribs?.id==='publicationLaunch');
    assert.equal(!Object.hasOwn(launch.attribs,'hidden'),free);
    const price=editor.find(node=>node.attribs?.id==='publicationPrice');
    assert.match(text(price),free?/0 Ft/:/10 000 Ft \+ áfa/);assert.match(text(price),/12 700 Ft/);assert.match(text(price),/30 000 Ft/);
    const steps=editor.find(node=>node.attribs?.id==='publicationChargeStep');
    assert.match(text(steps),free?/Díjmentes megjelenés/:/Egyszeri fizetés/);
    const payment=nodes(renderProviderPublicationPaymentPage(now)),summary=payment.find(node=>node.attribs?.id==='publicationPaymentSummary');
    assert.match(text(summary),free?/0 Ft/:/12 700 Ft/);
    const checkout=payment.find(node=>node.attribs?.id==='publicationCheckout');assert(Object.hasOwn(checkout.attribs,'hidden'));
    assert(Object.hasOwn(payment.find(node=>node.attribs?.id==='publicationPay').attribs,'disabled'));
  }
});

test('free publication status stays distinct from a paid article and cannot initiate a charge',()=>{
  const revision='12345678-1234-1234-1234-123456789abc';
  const paid={ready:true,offer:{active:false},membership:{active:true,reason:'legacy_free',free_until:'2028-12-31T23:00:00Z'},plan:{net:10000,vat:2700,gross:12700,currency:'HUF',recurring:false},publication:{status:'approved',revision,approved_revision:revision,can_checkout:true},payments:[]};
  assert(ui.canOrderPublication(paid),'legacy free listing alone does not grant free articles after March 2027');
  const launch={...paid,ready:false,offer:{active:true},publication:{...paid.publication,is_free:true,can_publish:true}};
  assert(!ui.canOrderPublication(launch));assert.match(ui.publicationLabel(launch.publication,launch),/díjmentes közzétételre vár/);
  assert(!ui.canOrderPublication({...launch,ready:true}),'payment capability cannot override an active launch offer');
  const published={...paid.publication,status:'published',is_free:true,free_grant:{revision,reason:'launch_2027q1'}};
  assert.equal(ui.publicationLabel(published,paid),'Díjmentesen megjelent');
  assert(!ui.canOrderPublication({...paid,publication:published}));assert(ui.publicationPresentation(paid,published).granted);
  assert.equal(ui.publicationLabel({...paid.publication,is_free:false},paid),'Elfogadva, fizetésre vár');
  assert(!ui.canOrderPublication({...paid,payments:[{status:'pending'}]}));
});

test('publication conditions preserve free grants without extending unfulfilled approvals or legacy listing discounts',()=>{
  const copy=text(parseDocument(publicationTerms()));
  assert.match(PUBLICATION_TERMS_VERSION,/launch-2027q1/);
  assert.match(copy,/ténylegesen közzétett cikkváltozathoz/);
  assert.match(copy,/nem foglal díjmentes megjelenést az időszak utánra/);
  assert.match(copy,/cikkek általános díjmentes időszakát nem hosszabbítja meg/);
  assert.match(copy,/nem indít automatikus fizetést/);
  assert.match(copy,/12 700 Ft/);assert.match(copy,/38 100 Ft/);
});
