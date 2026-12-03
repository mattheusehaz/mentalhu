'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {parseDocument}=require('htmlparser2');
const views=require('../lib/subscription-views.cjs');
const {renderProviderPage}=require('../lib/provider-views.cjs');
const {subscriptionPresentation}=require('../subscription.js');
const {FREE_LAUNCH_UNTIL}=require('../lib/provider-promotions.cjs');
const AFTER_PROMOTION=new Date(FREE_LAUNCH_UNTIL);
const all=node=>[node,...(node.children||[]).flatMap(all)];
const elements=markup=>all(parseDocument(markup));
const text=node=>(node.type==='text'?node.data:'')+(node.children||[]).map(text).join('');
const main=markup=>elements(markup).find(node=>node.attribs?.id==='tartalom');

test('checkout has independent unselected consents, all billing fields and an explicit price commitment',()=>{
  const nodes=elements(views.renderSubscriptionPage(AFTER_PROMOTION));
  const form=nodes.find(node=>node.attribs?.id==='subscriptionCheckoutForm');assert(form);
  const controls=all(form).filter(node=>['input','select','button'].includes(node.name));
  for(const name of ['terms_accepted','privacy_accepted','recurring_accepted','service_start_accepted']){
    const box=controls.find(node=>node.attribs.name===name);assert(box,name);assert.equal(box.attribs.type,'checkbox');
    assert(Object.hasOwn(box.attribs,'required'));assert(!Object.hasOwn(box.attribs,'checked'),'consent must not be preselected');
  }
  for(const name of ['billing_name','billing_tax_number','billing_postal_code','billing_city','billing_address','billing_country'])assert(controls.some(node=>node.attribs.name===name),name);
  assert(!controls.some(node=>/card|cvc|cvv|kartyaszam/i.test(node.attribs.name||'')),'card details are entered only with Barion');
  const pay=controls.find(node=>node.attribs.id==='subscriptionPay');assert.match(text(pay),/Előfizetés és fizetés.*6 350 Ft/);assert(Object.hasOwn(pay.attribs,'disabled'));
});

test('financial pages consistently disclose the gross monthly price and preserved free period',()=>{
  for(const name of ['renderSubscriptionPage','renderProviderPricingPage','renderSubscriptionTerms','renderPaymentInformation']){
    const copy=text(main(views[name]()));
    assert.match(copy,/5 000 Ft/,name);assert.match(copy,/6 350 Ft/,name);assert.match(copy,/2028\. december 31/,name);
    assert.match(copy,/lemond/i,name);
  }
  const terms=text(main(views.renderSubscriptionTerms()));
  assert.match(terms,/Barion Payment Zrt/);assert.match(terms,/bankszámlakivonaton/i);
  assert.match(terms,/kedvezmény végén automatikus terhelés nem indul/i);
  assert.match(terms,/nem azonos a már teljesített időszak díjának visszatérítésével/i);
});

test('subscription pages keep ID and accessible form references unique and include clear payment information links',()=>{
  for(const name of ['renderSubscriptionPage','renderProviderPricingPage','renderSubscriptionTerms','renderPaymentInformation','renderPaymentPrivacy']){
    const nodes=elements(views[name]()),ids=nodes.map(node=>node.attribs?.id).filter(Boolean);
    assert.equal(new Set(ids).size,ids.length,name+' duplicate id');
    for(const node of nodes){
      for(const attr of ['for','aria-labelledby','aria-describedby'])for(const id of (node.attribs?.[attr]||'').split(' ').filter(Boolean))assert(ids.includes(id),name+' missing '+id);
    }
    const links=nodes.filter(node=>node.name==='a').map(node=>node.attribs?.href);
    for(const link of ['/aszf','/fizetesi-tajekoztato','/fizetesi-adatkezeles','/impresszum'])assert(links.includes(link),name+' missing '+link);
  }
});

test('private checkout is noindex, Barion logo precedes billing, and payment result is not embedded as query-provided success',()=>{
  const markup=views.renderSubscriptionPage();
  assert.match(markup,/<meta name="robots" content="noindex, nofollow">/);
  assert(markup.indexOf('/assets/barion-banner.svg')<markup.indexOf('id="subscriptionCheckoutForm"'));
  assert.match(markup,/width="567" height="108"/);
  assert.match(markup,/visszatérés önmagában még nem igazolja a sikeres fizetést/);
  assert.match(markup,/<div id="subscriptionDashboard" hidden>/);
});

test('after the promotion the reader account advertises the paid provider option without collecting card data',()=>{
  const markup=renderProviderPage('account',AFTER_PROMOTION);
  assert.match(markup,/id="providerSubscriptionCard"/);assert.match(markup,/href="\/fiokom\/elofizetes"/);
  assert.match(markup,/5 000 Ft \+ áfa \/ hó/);assert.match(markup,/bruttó 6 350 Ft/);
  assert.match(renderProviderPage('privacy'),/fizetesi-adatkezeles/);
});

test('listing launch offer ends at Budapest midnight and preserves later prices and legacy rights',()=>{
  const lastFree=new Date(Date.parse(FREE_LAUNCH_UNTIL)-1);
  for(const [now,free] of [[lastFree,true],[AFTER_PROMOTION,false]]){
    const account=elements(views.renderSubscriptionPage(now)),launch=account.find(node=>node.attribs?.id==='subscriptionLaunch');
    assert.equal(!Object.hasOwn(launch.attribs,'hidden'),free);
    const pricing=elements(views.renderProviderPricingPage(now));
    const plan=pricing.find(node=>(node.attribs?.class||'').split(' ').includes('subscription-pricing-plan'));
    const price=all(plan).find(node=>(node.attribs?.class||'').split(' ').includes('subscription-price'));
    assert.match(text(price),free?/0 Ft/:/5 000 Ft \+ áfa/);
    const copy=text(main(views.renderProviderPricingPage(now)));
    assert.match(copy,/6 350 Ft/);assert.match(copy,/2028\. december 31/);
    if(free){assert.match(copy,/bankkártyát/i);assert.match(copy,/nem indít automatikus fizetést/);}
  }
  const terms=text(main(views.renderSubscriptionTerms()));
  assert.match(terms,/2027\. március 31\. napjának végéig/);assert.match(terms,/Europe\/Budapest/);
  assert.match(terms,/külön aktiválása és fizetési felhatalmazása/);
});

test('authenticated listing UI uses server eligibility and cannot start checkout during the general or legacy free period',()=>{
  const paid={ready:true,can_checkout:true,payments:[],offer:{active:false},entitlement:{active:false,reason:'payment_required'}};
  assert.equal(subscriptionPresentation(paid).canCheckout,true);
  const launch={...paid,ready:false,offer:{active:true},entitlement:{active:true,reason:'launch_free',free_until:FREE_LAUNCH_UNTIL}};
  assert.deepEqual(subscriptionPresentation(launch),{launch:true,free:true,legacy:false,canCheckout:false});
  const legacy={...launch,entitlement:{active:true,reason:'legacy_free',free_until:'2028-12-31T23:00:00.000Z'}};
  assert.equal(subscriptionPresentation(legacy).legacy,true);assert.equal(subscriptionPresentation(legacy).canCheckout,false);
  assert.equal(subscriptionPresentation({...legacy,offer:{active:false},ready:true}).canCheckout,false);
  assert.equal(subscriptionPresentation({...paid,offer:{active:true}}).canCheckout,false,'even a contradictory server checkout flag cannot offer a payment during launch');
  assert.equal(subscriptionPresentation({...paid,payments:[{status:'uncertain'}]}).canCheckout,false);
});
