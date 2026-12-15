/* Subscription state comes only from authenticated server-side Barion verification. */
(() => {
  'use strict';
  function subscriptionPresentation(data={}){
    data=data||{};
    const entitlement=data.entitlement||{},launch=data.offer?.active===true;
    const free=entitlement.active===true&&['legacy_free','launch_free'].includes(entitlement.reason);
    const pending=(Array.isArray(data.payments)?data.payments:[]).some(payment=>['created','starting','pending','uncertain','manual_review'].includes(payment.status));
    return {launch,free,legacy:free&&entitlement.reason==='legacy_free',canCheckout:!launch&&!free&&data.can_checkout===true&&data.ready===true&&!pending};
  }
  if(typeof module==='object'&&module.exports)module.exports={subscriptionPresentation};
  if(typeof document==='undefined')return;
  const root=document.querySelector('[data-subscription-page="account"]');
  if(!root)return;
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const money=value=>new Intl.NumberFormat('hu-HU',{style:'currency',currency:'HUF',maximumFractionDigits:0}).format(Number.isFinite(Number(value))?Number(value):0);
  const date=value=>value&&Number.isFinite(new Date(value).getTime())?fmt.format(new Date(value)):'–';
  const state={csrf:'',data:null,loading:false,mutation:false,billingFilled:false,refreshing:false,refreshAfter:0,pollTimer:null,pollCount:0,returnId:'',pendingId:'',pixelProductKey:''};
  const statusLabels={active:'Aktív előfizetés',cancelled:'Megújulás lemondva',past_due:'A megújulás nem sikerült',requires_action:'Fizetési megerősítés szükséges',pending:'Fizetésre vár',starting:'Fizetés indítása',created:'Előkészítés alatt',succeeded:'Sikeres',failed:'Sikertelen',expired:'Lejárt',uncertain:'Ellenőrzés folyamatban',manual_review:'Egyeztetés szükséges',refunded:'Visszatérítve'};
  const pendingStatuses=new Set(['created','starting','pending','uncertain','manual_review']);
  const query=new URLSearchParams(location.search);
  const suppliedId=query.get('paymentId')||query.get('paymentid')||'';
  if(/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(suppliedId))state.returnId=suppliedId;
  // Tracking receives only neutral product/payment fields. A failed or slow
  // optional Pixel must never prevent an otherwise valid Barion redirect.
  function pixelCall(method,payload,wait=false){
    let result;
    try{
      const pixel=window.MentalBarionPixel;
      if(typeof pixel?.[method]!=='function')return wait?Promise.resolve():undefined;
      result=pixel[method]('subscription',payload);
    }catch{return wait?Promise.resolve():undefined;}
    const finished=Promise.resolve(result).catch(()=>{});
    if(!wait)return;
    return new Promise(resolve=>{const timer=setTimeout(resolve,250);finished.then(()=>{clearTimeout(timer);resolve();});});
  }
  function pixelPayment(payment){
    if(!payment||payment.kind!=='initial'||Number(payment.refund_amount||0)>0)return null;
    return {id:payment.id,payment_id:payment.payment_id,status:payment.status,gross:payment.gross,currency:payment.currency,environment:payment.environment,kind:payment.kind};
  }
  function paymentMatches(payment,id){
    const normalized=String(id||'').replace(/-/g,'').toLowerCase();
    return /^[a-f0-9]{32}$/.test(normalized)&&[payment?.id,payment?.payment_id].some(value=>String(value||'').replace(/-/g,'').toLowerCase()===normalized);
  }
  function pixelProduct(gross,environment){
    if(typeof gross!=='number'||!Number.isFinite(gross))return;
    const key=environment+':'+gross;if(state.pixelProductKey===key)return;
    state.pixelProductKey=key;pixelCall('productView',{gross,environment});
  }
  function notice(message,error=false,target='subscriptionMessage') {
    const element=$(target);if(!element)return;
    element.textContent=message||'';
    element.className='subscription-message'+(error?' is-error':'');
    element.setAttribute('role',error?'alert':'status');
  }
  function gatewayUrl(value) {
    try {const url=new URL(value);return url.protocol==='https:'&&['secure.barion.com','secure.test.barion.com'].includes(url.hostname.toLowerCase())&&!url.port&&!url.username&&!url.password?url.href:null;}catch{return null;}
  }
  async function api(path,{method='GET',body}={}) {
    let response;
    try {
      response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',referrerPolicy:'same-origin',headers:{Accept:'application/json',...(method==='GET'?{}:{'Content-Type':'application/json','X-Account-CSRF':state.csrf})},signal:AbortSignal.timeout(25000),...(body===undefined?{}:{body:JSON.stringify(body)})});
    } catch(error) {
      throw Object.assign(new Error('A kapcsolat megszakadt vagy a válasz késik. Ellenőrizd a fizetés állapotát, mielőtt új fizetést indítanál.'),{code:'NETWORK_ERROR'});
    }
    let data;
    try{data=await response.json();}catch{throw new Error('Az előfizetési szolgáltatás most nem válaszol megfelelően. Próbáld újra később.');}
    if(data.csrf_token)state.csrf=data.csrf_token;
    if(!response.ok){const error=new Error(data.error||'A művelet nem sikerült. Próbáld újra később.');error.code=data.code;error.status=response.status;throw error;}
    return data;
  }
  function loggedOut() {
    $('subscriptionLoading').hidden=true;$('subscriptionDashboard').hidden=true;$('subscriptionLogin').hidden=false;
    state.csrf='';state.data=null;state.pendingId='';stopPolling();
  }
  function stopPolling(){if(state.pollTimer)clearTimeout(state.pollTimer);state.pollTimer=null;}
  function invoiceLinks(p) {
    return window.MentalInvoiceUI?window.MentalInvoiceUI.paymentCell(p):esc(p.invoice_number||'A számla állapotához frissítsd az oldalt.');
  }
  function paymentRows(payments) {
    const target=$('subscriptionPayments');
    if(!payments.length){target.innerHTML='<p>Még nincs fizetési előzmény.</p>';return;}
    target.innerHTML='<table><caption class="sr-only">Előfizetési fizetések</caption><thead><tr><th scope="col">Dátum és azonosító</th><th scope="col">Összeg</th><th scope="col">Állapot</th><th scope="col">Időszak</th><th scope="col">Számla</th></tr></thead><tbody>'+payments.map(p=>'<tr><td>'+esc(date(p.created_at||p.paid_at))+'<small>'+esc(p.payment_id||p.barion_payment_id||p.id||'')+'</small>'+(p.environment==='sandbox'?'<small>Tesztfizetés</small>':'')+'</td><td>'+esc(money(p.gross??p.amount??6350))+'</td><td><span class="subscription-state" data-state="'+esc(p.status)+'">'+esc(statusLabels[p.status]||'Ellenőrzés alatt')+'</span></td><td>'+esc(p.period_start&&p.period_end?date(p.period_start)+' – '+date(p.period_end):'–')+'</td><td>'+invoiceLinks(p)+'</td></tr>').join('')+'</tbody></table>';
  }
  function render(data) {
    const paymentContext=state.returnId||state.pendingId;
    state.data=data;
    const entitlement=data.entitlement||{},subscription=data.subscription||{},listing=data.listing||{},payments=Array.isArray(data.payments)?data.payments:[];
    const {free,launch,legacy,canCheckout}=subscriptionPresentation(data);
    pixelProduct(free||launch?0:data.plan?.gross,data.environment);
    const freeEnd=entitlement.free_until&&Number.isFinite(new Date(entitlement.free_until).getTime())?new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'long',day:'numeric'}).format(new Date(new Date(entitlement.free_until).getTime()-1)):'';
    const active=entitlement.active===true;
    const paidUntil=entitlement.paid_until||subscription.paid_until||subscription.period_end;
    const hasPaidPeriod=Boolean(paidUntil&&new Date(paidUntil)>new Date());
    const pending=payments.find(p=>pendingStatuses.has(p.status));
    state.pendingId=pending?.id||pending?.payment_id||'';
    $('subscriptionDashboard').hidden=false;$('subscriptionLoading').hidden=true;$('subscriptionLogin').hidden=true;$('subscriptionRetry').hidden=true;
    $('subscriptionListingName').textContent=listing.name||'Még nincs szolgáltatói adatlapod.';
    $('subscriptionStatusTitle').textContent=free?'Díjmentes megjelenés':active?(subscription.auto_renew?'Aktív havi előfizetés':'Kifizetett megjelenési időszak'):statusLabels[subscription.status]||'Előfizetés szükséges';
    let description=data.message||'';
    if(free)description=(legacy?'A korábbi adatlapod díjmentessége megmarad. ':'')+'Ehhez az adatlaphoz '+freeEnd+' napjának végéig nem kapcsolódik megjelenési díj. Bankkártyát nem kell megadnod.';
    else if(active&&subscription.auto_renew)description='A megjelenési jogosultságod aktív. A következő hónap díja a megadott időpontban automatikusan megújul.';
    else if(active&&!subscription.auto_renew)description='A kifizetett időszak végéig megmarad a megjelenési jogosultságod. Automatikus új terhelést nem indítunk.';
    else if(!description)description='A nyilvános megjelenéshez elfogadott adatlap és érvényes előfizetés vagy díjmentesség szükséges.';
    $('subscriptionStatusDescription').textContent=description;
    const facts=[];
    if(free)facts.push(['Díjmentesség vége',freeEnd+' napjának vége (magyarországi idő)']);
    if(subscription.period_start)facts.push(['Aktuális időszak kezdete',date(subscription.period_start)]);
    if(paidUntil&&!free)facts.push(['Kifizetett időszak vége',date(paidUntil)]);
    if(subscription.auto_renew&&subscription.next_payment_at&&!launch)facts.push(['Következő terhelés',date(subscription.next_payment_at)+' · '+money(data.plan?.gross??6350)]);
    if(launch)facts.push(['Fizetés','A díjmentes időszakban nem indítunk új terhelést. A fizetős folytatáshoz külön aktiválás szükséges.']);
    if(subscription.cancelled_at)facts.push(['Megújulás lemondva',date(subscription.cancelled_at)]);
    if(data.environment==='sandbox')facts.push(['Fizetési környezet','Tesztfizetés; nem aktivál nyilvános megjelenést.']);
    $('subscriptionDates').innerHTML=facts.map(([name,value])=>'<div><dt>'+esc(name)+'</dt><dd>'+esc(value)+'</dd></div>').join('');
    $('subscriptionLaunch').hidden=!launch;
    $('subscriptionFree').hidden=!free||(launch&&!legacy);
    $('subscriptionFreeTitle').textContent=legacy?'A korábbi adatlapod díjmentessége megmarad':'Díjmentes megjelenés';
    $('subscriptionFreeText').textContent='Ez az adatlap '+freeEnd+' napjának végéig díjmentes. Ehhez nem kell bankkártyát megadnod vagy előfizetést indítanod.';
    $('subscriptionPlanIntro').textContent=launch?'Díjmentes bevezető időszak':'Egy adatlap, havi díj';
    $('subscriptionPlanPrice').innerHTML=launch?'0 <span>Ft</span>':'5 000 <span>Ft + áfa / hó</span>';
    $('subscriptionPlanGross').textContent=launch?'2027. március 31. napjának végéig':'Bruttó 6 350 Ft / hó';
    $('subscriptionPlanLater').hidden=!launch;
    $('subscriptionCheckout').hidden=!canCheckout;
    $('subscriptionCheckoutForm').querySelectorAll('fieldset').forEach(field=>field.disabled=!canCheckout);
    $('subscriptionPay').disabled=!canCheckout||state.mutation||!state.csrf;
    $('subscriptionPreparation').hidden=free||canCheckout||Boolean(pending)||active;
    if(!$('subscriptionPreparation').hidden){
      $('subscriptionPreparationTitle').textContent=!listing.id?'Készítsd el a szolgáltatói adatlapodat':launch?'Készítsd elő a díjmentes megjelenésedet':!data.ready?'Az online előfizetés még nem indítható':'Az adatlap előkészítése szükséges';
      $('subscriptionPreparationText').textContent=launch?'A saját fiókodban töltsd ki és küldd be szakmai adatlapodat ellenőrzésre. Az elfogadott, hiánytalan adatlap 2027. március 31. napjának végéig bankkártya és fizetés nélkül megjelentethető.':data.message||(!listing.id?'A fiókodban indítsd el és töltsd ki szakmai adatlapodat, majd küldd be ellenőrzésre. Csak az elfogadott adatlap után rendelhető meg a fizetős megjelenés.':!data.ready?'A megjelenés megrendelése jelenleg előkészítés alatt áll. Az adatlapodat addig is kitöltheted és beküldheted ellenőrzésre.':'Ellenőrizd, hogy az adatlapod hiánytalan-e, és a jelentkezésedet elfogadta-e a szerkesztőség.');
    }
    $('subscriptionOrderListing').textContent=listing.name||'';
    const preview=data.checkout_preview||{};
    $('subscriptionOrderPeriod').textContent=preview.period_start&&preview.period_end?date(preview.period_start)+' – '+date(preview.period_end)+'. A végleges kezdet az első sikeres fizetés időpontja.':'Az első sikeres fizetéstől egy hónap.';
    $('subscriptionOrderRenewal').textContent=preview.next_payment_at?date(preview.next_payment_at)+' · '+money(data.plan?.gross??6350):'Az első sikeres fizetéstől egy hónap múlva, bruttó 6 350 Ft.';
    $('subscriptionMandateExpiry').textContent=preview.recurring_expiry?'Az ismétlődő fizetési felhatalmazás legkésőbbi lejárata: '+date(preview.recurring_expiry)+'. A megújulást ennél korábban is bármikor lemondhatod.':'';
    const billing=data.billing||{};
    if(!state.billingFilled&&Object.keys(billing).length){
      for(const field of ['billing_name','billing_tax_number','billing_postal_code','billing_city','billing_address','billing_country'])if(typeof billing[field]==='string'&&$(field))$(field).value=billing[field];
      state.billingFilled=true;
    }
    $('subscriptionCancelSection').hidden=subscription.auto_renew!==true;
    $('subscriptionCancelOpen').disabled=state.mutation;
    $('subscriptionCancelUntil').textContent=hasPaidPeriod?'A megjelenési jogosultságod '+date(paidUntil)+' időpontig megmarad. A következő hónap díját nem indítjuk el.':'Az új havi terheléseket leállítjuk. A már kezdeményezett fizetés állapotát külön ellenőrizzük.';
    const returned=payments.find(p=>[p.id,p.payment_id,p.barion_payment_id].filter(Boolean).some(id=>String(id).replace(/-/g,'').toLowerCase()===state.returnId.replace(/-/g,'').toLowerCase()));
    const outcome=payments.find(payment=>paymentMatches(payment,paymentContext));
    if(!free&&!launch&&['succeeded','failed','expired'].includes(outcome?.status)){
      const payment=pixelPayment(outcome);if(payment)pixelCall('paymentResult',payment);
    }
    $('subscriptionPending').hidden=!pending;
    if(pending){
      $('subscriptionPendingText').textContent=pending.status==='manual_review'?'A fizetés egyeztetést igényel. Kérjük, keresd az ügyfélszolgálatot az Impresszumban megadott elérhetőségen, a fizetési azonosítóval. Újabb terhelés helyett először ezt ellenőrizzük.':pending.status==='uncertain'?'A fizetési szolgáltató válasza még nem egyértelmű. Ellenőrizzük a tranzakciót; ez idő alatt ne indíts újabb fizetést.':'A fizetés folyamatban van, vagy a Barion végleges visszaigazolására várunk.';
      const url=launch||free?null:gatewayUrl(pending.gateway_url||data.gateway_url);
      $('subscriptionResume').hidden=!url||pending.status==='manual_review'||pending.status==='uncertain';
      if(url)$('subscriptionResume').href=url;else $('subscriptionResume').removeAttribute('href');
    }
    if(state.returnId&&returned&&!pendingStatuses.has(returned.status)){
      const successful=returned.status==='succeeded';
      notice(successful?(returned.environment==='sandbox'||data.environment==='sandbox'?'A tesztfizetés sikeres. Ez a teszt nem aktivál nyilvános megjelenést.':'A fizetés sikeresen visszaigazolva. A kifizetett előfizetési időszak aktív.'):returned.status==='refunded'?'Ezt a fizetést visszatérítették.':('A fizetés állapota: '+(statusLabels[returned.status]||'ellenőrzés alatt')+'. Új előfizetést csak a fiókban elérhető lehetőséggel indíts.'),!successful&&returned.status!=='refunded');
      state.returnId='';
      if(query.has('paymentId')||query.has('paymentid')){query.delete('paymentId');query.delete('paymentid');history.replaceState(null,'',location.pathname+(query.toString()?'?'+query:''));}
    }
    paymentRows(payments);
    if(pending&&pending.status!=='manual_review')schedulePoll();else stopPolling();
  }
  function schedulePoll(){
    stopPolling();
    if(state.pollCount>=6||document.hidden||state.mutation)return;
    state.pollTimer=setTimeout(()=>{state.pollCount++;void refreshPayment(true);},6500);
  }
  async function refreshPayment(quiet=false){
    if(state.refreshing||state.mutation)return;
    const now=Date.now();
    if(now<state.refreshAfter){if(!quiet)notice('A fizetési állapotot most ellenőriztük. Néhány másodperc múlva frissítheted újra.');schedulePoll();return;}
    state.refreshing=true;state.refreshAfter=now+6000;$('subscriptionRefresh').disabled=true;
    try {
      const id=state.returnId||state.pendingId;
      if(id)await api('/api/provider/subscription/payments/'+encodeURIComponent(id));
      render(await api('/api/provider/subscription'));
    }catch(error){if(error.status===401)loggedOut();else if(!quiet)notice(error.message,true);}
    finally{state.refreshing=false;$('subscriptionRefresh').disabled=false;}
  }
  async function boot(){
    if(state.loading||state.mutation)return;
    state.loading=true;$('subscriptionLoading').hidden=false;$('subscriptionRetry').hidden=true;notice('');
    try{
      const session=await api('/api/account/session');
      window.MentalAccount?.updateSession(session);
      if(!session.authenticated){loggedOut();return;}
      render(await api('/api/provider/subscription'));
      if(state.returnId)await refreshPayment();
    }catch(error){if(error.status===401)loggedOut();else{notice(error.message,true);$('subscriptionRetry').hidden=false;}}
    finally{state.loading=false;$('subscriptionLoading').hidden=true;}
  }
  $('subscriptionCheckoutForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    if(state.mutation||!subscriptionPresentation(state.data).canCheckout)return;
    if(!form.reportValidity())return;
    const body={};
    for(const key of ['billing_name','billing_tax_number','billing_postal_code','billing_city','billing_address','billing_country'])body[key]=form.elements[key].value.trim();
    for(const key of ['terms_accepted','privacy_accepted','recurring_accepted','service_start_accepted'])body[key]=form.elements[key].checked;
    state.mutation=true;state.billingFilled=true;stopPolling();form.setAttribute('aria-busy','true');$('subscriptionPay').disabled=true;notice('Fizetés előkészítése…',false,'subscriptionCheckoutMessage');
    pixelCall('beginCheckout',{gross:state.data?.plan?.gross,environment:state.data?.environment});
    try{
      const result=await api('/api/provider/subscription/checkout',{method:'POST',body});
      const redirect=gatewayUrl(result.gateway_url||result.redirect_url||result.payment?.gateway_url);
      if(redirect){const payment=pixelPayment(result.payment);if(payment)await pixelCall('paymentStarted',payment,true);window.location.assign(redirect);return;}
      notice(result.message||'A fizetés előkészítése folyamatban van. Az állapotát itt ellenőrizzük.');
      if(result.payment?.id)state.pendingId=result.payment.id;
      render(await api('/api/provider/subscription'));
    }catch(error){
      notice(error.message,true,'subscriptionCheckoutMessage');notice(error.message,true);
      if(error.status===401)loggedOut();
      else try{render(await api('/api/provider/subscription'));}catch{}
    }finally{
      state.mutation=false;form.setAttribute('aria-busy','false');
      $('subscriptionPay').disabled=!subscriptionPresentation(state.data).canCheckout||Boolean(state.pendingId);
      if(state.pendingId)schedulePoll();
    }
  });
  let resumingPayment=false;
  $('subscriptionResume').addEventListener('click',async event=>{
    if(event.defaultPrevented)return;
    const data=state.data||{},presentation=subscriptionPresentation(data),pending=(Array.isArray(data.payments)?data.payments:[]).find(payment=>pendingStatuses.has(payment.status));
    const url=gatewayUrl(pending?.gateway_url||data.gateway_url),payment=pixelPayment(pending);
    if(presentation.free||presentation.launch||$('subscriptionResume').hidden||!url||!payment||!['created','starting','pending'].includes(pending.status))return;
    if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey){pixelCall('paymentStarted',payment);return;}
    event.preventDefault();if(resumingPayment)return;resumingPayment=true;
    try{await pixelCall('paymentStarted',payment,true);window.location.assign(url);}finally{resumingPayment=false;}
  });
  $('subscriptionCancelOpen').addEventListener('click',()=>{$('subscriptionCancelConfirm').hidden=false;$('subscriptionCancelOpen').hidden=true;$('subscriptionCancel').focus();});
  $('subscriptionKeep').addEventListener('click',()=>{$('subscriptionCancelConfirm').hidden=true;$('subscriptionCancelOpen').hidden=false;$('subscriptionCancelOpen').focus();});
  $('subscriptionCancel').addEventListener('click',async()=>{
    if(state.mutation)return;
    state.mutation=true;stopPolling();$('subscriptionCancel').disabled=true;$('subscriptionKeep').disabled=true;notice('Lemondás feldolgozása…');
    try{
      const result=await api('/api/provider/subscription/cancel',{method:'POST',body:{}});
      render(await api('/api/provider/subscription'));
      $('subscriptionCancelConfirm').hidden=true;$('subscriptionCancelOpen').hidden=false;
      notice(result.message||'Az automatikus megújulást lemondtad. A már kifizetett időszak végéig megmarad a megjelenési jogosultságod.');
    }catch(error){notice(error.message,true);if(error.status===401)loggedOut();else try{render(await api('/api/provider/subscription'));}catch{}}
    finally{state.mutation=false;$('subscriptionCancel').disabled=false;$('subscriptionKeep').disabled=false;$('subscriptionCancelOpen').disabled=false;}
  });
  $('subscriptionRefresh').addEventListener('click',()=>{state.pollCount=0;void refreshPayment();});
  $('subscriptionRetry').addEventListener('click',boot);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPolling();else if(state.pendingId)schedulePoll();});
  window.addEventListener('pagehide',stopPolling);
  void boot();
})();
