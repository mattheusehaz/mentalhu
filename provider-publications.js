/* Private manuscripts and the separate, neutral payment page share no article DOM. */
(() => {
  'use strict';
  const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const count=value=>Array.from(String(value??'')).length;
  const characterCount=values=>count(values.title)+count(values.excerpt)+count(values.body);
  const paragraphs=value=>String(value??'').replace(/\r\n?/g,'\n').split(/\n\s*\n/).filter(part=>part.trim()).map(part=>'<p>'+esc(part)+'</p>').join('');
  function textError(values,{submit=false}={}){
    if(count(values.title)>200)return 'A cím legfeljebb 200 karakter lehet.';
    if(count(values.excerpt)>500)return 'A bevezető legfeljebb 500 karakter lehet.';
    if(characterCount(values)>5000)return 'A cím, a bevezető és a törzs együtt legfeljebb 5 000 karakter lehet, szóközökkel.';
    if(submit&&count(String(values.title||'').trim())<5)return 'A beküldéshez legalább 5 karakteres cím szükséges.';
    if(submit&&count(String(values.body||'').trim())<50)return 'A beküldéshez legalább 50 karakteres cikkszöveg szükséges.';
    if(submit&&!String(values.category||'').trim())return 'Válassz témát a cikkhez.';
    return '';
  }
  function imageTextError(values,{required=true}={}){
    if(required&&(!String(values.alt_text||'').trim()||!String(values.credit||'').trim()))return 'Adj meg leíró alt szöveget és forrást / felhasználási engedélyt.';
    if(count(values.alt_text)>200||count(values.credit)>200||count(values.caption)>400)return 'Az alt szöveg és a forrás legfeljebb 200–200, a képaláírás legfeljebb 400 karakter lehet.';
    if(count(values.alt_text)+count(values.credit)+count(values.caption)>600)return 'Egy kép alt szövege, forrása és képaláírása együtt legfeljebb 600 karakter lehet.';
    return '';
  }
  function gatewayUrl(value){try{const url=new URL(value);return url.protocol==='https:'&&['secure.barion.com','secure.test.barion.com'].includes(url.hostname.toLowerCase())&&!url.port&&!url.username&&!url.password?url.href:'';}catch{return '';}}
  function privateImageUrl(value,origin){try{const url=new URL(value,origin);return url.origin===origin&&!url.search&&!url.hash&&/^\/api\/(?:provider\/publications|admin\/provider-publications)\/[a-f0-9-]{36}\/images\/[a-f0-9-]{36}$/i.test(url.pathname)?url.pathname:'';}catch{return '';}}
  const planMatches=plan=>plan?.net===10000&&plan?.vat===2700&&plan?.gross===12700&&plan?.currency==='HUF'&&plan?.recurring===false;
  const labels={draft:'Piszkozat',submitted:'Ellenőrzésre vár',changes_requested:'Javításra visszaküldve',rejected:'Elutasítva',approved:'Elfogadva, fizetésre vár',payment_pending:'Fizetés ellenőrzése',paid:'Kifizetve, közzétételre vár',published:'Megjelent',unpublished:'Megjelenés szünetel',refunded:'Visszatérítve',created:'Előkészítés alatt',starting:'Fizetés indítása',pending:'Fizetés folyamatban',succeeded:'Sikeres',failed:'Sikertelen',cancelled:'Megszakítva',expired:'Lejárt',uncertain:'Ellenőrzés alatt',manual_review:'Egyeztetés szükséges'};
  function publicationPresentation(data={},publication=data.publication||{}){
    const launch=data.offer?.active===true,granted=Boolean(publication.free_grant&&publication.free_grant.revision===publication.revision);
    return {launch,granted,free:publication.is_free===true||granted};
  }
  function publicationLabel(publication={},data={}){
    const {launch,free}=publicationPresentation(data,publication);
    if(publication.status==='approved'&&launch)return free?'Elfogadva, díjmentes közzétételre vár':'Elfogadva';
    if(publication.status==='published'&&free)return 'Díjmentesen megjelent';
    if(publication.status==='unpublished'&&free)return 'Díjmentes megjelenés szünetel';
    return labels[publication.status]||'Ellenőrzés alatt';
  }
  function canOrderPublication(data={}){
    const p=data.publication||{},promotion=publicationPresentation(data),payments=Array.isArray(data.payments)?data.payments:Array.isArray(p.payments)?p.payments:[];
    return !promotion.launch&&!promotion.free&&data.ready===true&&data.membership?.active===true&&p.status==='approved'&&p.can_checkout===true&&typeof p.revision==='string'&&p.revision.length>0&&p.revision===p.approved_revision&&planMatches(data.plan)&&!payments.some(payment=>['created','starting','pending','uncertain','manual_review'].includes(payment.status));
  }
  if(typeof module==='object'&&module.exports)module.exports={count,characterCount,paragraphs,textError,imageTextError,gatewayUrl,privateImageUrl,planMatches,publicationPresentation,publicationLabel,canOrderPublication};
  if(typeof document==='undefined')return;
  const root=document.querySelector('[data-publication-page]');if(!root)return;
  const paymentMode=root.dataset.publicationPage==='payment';
  const $=id=>document.getElementById(id);
  const pendingStatuses=new Set(['created','starting','pending','uncertain','manual_review']);
  const dateFmt=new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const date=value=>value&&Number.isFinite(new Date(value).getTime())?dateFmt.format(new Date(value)):'–';
  const money=value=>new Intl.NumberFormat('hu-HU',{style:'currency',currency:'HUF',maximumFractionDigits:0}).format(Number(value)||0);
  const badge=(status,publication={})=>'<span class="publication-badge" data-state="'+esc(status)+'">'+esc(publicationLabel({...publication,status},state.data||{}))+'</span>';
  const query=new URLSearchParams(location.search),requestedId=query.get('id')||'';
  const suppliedPayment=query.get('paymentId')||query.get('paymentid')||'';
  const state={csrf:'',data:null,items:[],publication:null,loading:false,busy:false,dirty:false,imageDrafts:new Map(),sequence:0,page:1,pages:1,total:0,selectedId:UUID.test(requestedId)?requestedId:'',returnId:/^(?:[a-f0-9]{32}|[a-f0-9-]{36})$/i.test(suppliedPayment)?suppliedPayment:'',billingFilled:false,poll:null,pollCount:0,refreshAfter:0,refreshing:false,redirecting:false,pendingId:'',pixelProductKey:''};
  // The neutral payment page alone may report commerce. Never pass manuscript,
  // account or billing objects to the optional, consent-managed Pixel helper.
  function pixelCall(method,payload,wait=false){
    if(!paymentMode)return wait?Promise.resolve():undefined;
    let result;
    try{
      const pixel=window.MentalBarionPixel;
      if(typeof pixel?.[method]!=='function')return wait?Promise.resolve():undefined;
      result=pixel[method]('publication',payload);
    }catch{return wait?Promise.resolve():undefined;}
    const finished=Promise.resolve(result).catch(()=>{});
    if(!wait)return;
    return new Promise(resolve=>{const timer=setTimeout(resolve,250);finished.then(()=>{clearTimeout(timer);resolve();});});
  }
  function pixelPayment(payment){
    if(!payment||payment.kind==='renewal'||Number(payment.refund_amount||0)>0)return null;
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
  function notice(text,error=false,id='publicationMessage'){
    const node=$(id);if(!node)return;node.textContent=text||'';node.className='provider-message'+(error?' is-error':'');node.setAttribute('role',error?'alert':'status');
  }
  async function api(path,{method='GET',body,form}={}){
    let response;
    try{response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(form?45000:25000),headers:{Accept:'application/json',...(method==='GET'?{}:{'X-Provider-CSRF':state.csrf}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(form?{body:form}:body===undefined?{}:{body:JSON.stringify(body)})});}
    catch{throw Object.assign(new Error(paymentMode?'A kapcsolat megszakadt vagy a válasz késik. Ellenőrizd a fizetés állapotát, mielőtt új fizetést indítanál.':'A kapcsolat megszakadt vagy a válasz késik. A nem mentett szöveg az űrlapon maradt; ellenőrizd az állapotot, mielőtt újrapróbálod.'),{code:'NETWORK_ERROR'});}
    let data;try{data=await response.json();}catch{throw new Error('A szolgáltatás most nem válaszol megfelelően. Próbáld újra később.');}
    if(data.csrf_token)state.csrf=data.csrf_token;
    if(!response.ok){const error=new Error(data.error||'A művelet nem sikerült.');error.code=data.code;error.status=response.status;throw error;}
    return data;
  }
  function loggedOut(){state.csrf='';state.pendingId='';stopPolling();$('publicationLoading').hidden=true;$('publicationLogin').hidden=false;if($('publicationApp'))$('publicationApp').hidden=true;if($('publicationPaymentApp'))$('publicationPaymentApp').hidden=true;}
  function setBusy(busy){state.busy=busy;root.setAttribute('aria-busy',String(busy));root.querySelectorAll('input,textarea,select').forEach(control=>control.disabled=busy);if(paymentMode){updatePayButton();$('publicationPaymentRefresh').disabled=busy||state.refreshing;}else updateEditorActions();}
  function selectedPath(suffix=''){return '/api/provider/publications/'+encodeURIComponent(state.publication?.id||state.selectedId)+suffix;}
  function sameRevision(a,b){return typeof a==='string'&&a.length>0&&a===b;}
  function paymentItems(data){return Array.isArray(data?.payments)?data.payments:Array.isArray(data?.publication?.payments)?data.publication.payments:[];}
  function invoiceCell(payment){return window.MentalInvoiceUI?window.MentalInvoiceUI.paymentCell(payment):esc(payment.invoice_number||'A számla állapotához frissítsd az oldalt.');}
  function paymentTable(payments){
    if(!payments.length)return '<p class="publication-small">Még nincs fizetési előzmény.</p>';
    return '<table><caption class="sr-only">A cikkmegjelenés fizetési előzményei</caption><thead><tr><th scope="col">Dátum és azonosító</th><th scope="col">Összeg</th><th scope="col">Állapot</th><th scope="col">Számla</th></tr></thead><tbody>'+payments.map(p=>'<tr><td>'+esc(date(p.created_at||p.paid_at))+'<small>'+esc(p.payment_id||p.barion_payment_id||p.id||'')+'</small>'+(p.environment==='sandbox'?'<small>Tesztfizetés</small>':'')+'</td><td>'+esc(money(p.gross??p.amount??12700))+'</td><td>'+badge(p.status)+'</td><td>'+invoiceCell(p)+'</td></tr>').join('')+'</tbody></table>';
  }
  function safeArticleUrl(value){try{const u=new URL(value,location.origin);return u.origin===location.origin&&/^\/cikk\/[a-zA-Z0-9%_-]+\/?$/.test(u.pathname)&&!u.search&&!u.hash?u.pathname:'';}catch{return '';}}
  function overview(data){
    state.data={...(state.data||{}),...data};
    if(Array.isArray(data.items))state.items=data.items;
    if(Number.isInteger(data.page))state.page=data.page;
    if(Number.isInteger(data.pages))state.pages=Math.max(1,data.pages);
    if(Number.isInteger(data.total))state.total=data.total;
    const membership=state.data.membership||{},quota=state.data.quota||{},launch=state.data.offer?.active===true;
    $('publicationApp').hidden=false;$('publicationLoading').hidden=true;$('publicationLogin').hidden=true;$('publicationRetry').hidden=true;
    $('publicationMembership').textContent=membership.active?['legacy_free','launch_free'].includes(membership.reason)?'Díjmentes tagság':'Aktív tagság':'Saját, elfogadott adatlap szükséges';
    const freeEnd=membership.free_until&&Number.isFinite(new Date(membership.free_until).getTime())?new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'long',day:'numeric'}).format(new Date(new Date(membership.free_until).getTime()-1)):'';
    $('publicationMembershipNote').textContent=(membership.listing_name||'A megjelenéshez a fiókodhoz rendelt saját szolgáltatói adatlap szükséges.')+(freeEnd?' · Díjmentes adatlap: '+freeEnd+' napjának végéig.':'');
    $('publicationLaunch').hidden=!launch;
    $('publicationBenefitIntro').textContent=launch?'2027. március 31. napjának végéig minden cikkmegjelenés díjmentes. A szerkesztőség az elfogadott változatot külön közzéteszi, bankkártya és fizetés nélkül.':'Oszd meg tapasztalatodat egy közérthető írásban. A szerkesztőség átnézi a kéziratot; az elfogadott változat után következik az egyszeri fizetés, majd a külön szerkesztőségi közzététel.';
    $('publicationPrice').innerHTML=(launch?'<span>2027. március 31. napjának végéig</span><strong>0 <span>Ft</span></strong><p>Bankkártya nélkül. Utána külön megrendeléssel 10 000 Ft + áfa, bruttó 12 700 Ft / cikk, a tagságon felül.</p>':'<span>Tagi megjelenési díj, cikkenként</span><strong>10 000 <span>Ft + áfa</span></strong><p>Bruttó <b>12 700 Ft</b> · egyszeri díj a tagságon felül</p>')+'<small>Referenciaár: 30 000 Ft + áfa / cikk</small>';
    $('publicationChargeStep').innerHTML=launch?'<span>Díjmentes megjelenés</span><small>Fizetés és bankkártya nélkül</small>':'<span>Egyszeri fizetés</span><small>Bruttó 12 700 Ft</small>';
    $('publicationSubmitIntro').textContent='A beküldés a most mentett változatot rögzíti. A szerkesztőség módosítást kérhet vagy indoklással elutasíthatja. '+(launch?'Az elfogadott változat 2027. március 31-ig fizetés nélkül közzétehető.':'Fizetés csak az elfogadás után következik.');
    $('publicationGate').hidden=membership.active===true;
    $('publicationGateText').textContent=(launch?'A díjmentes cikkbeküldéshez is a fiókodhoz rendelt saját, elfogadott szolgáltatói adatlap szükséges. A megjelenés 2027. március 31-ig díjmentes; bankkártyát nem kell megadnod. ':'Aktív fizetett tagsággal vagy a meglévő adatlapok 2028 végéig biztosított díjmentes tagságával küldhetsz be cikket. ')+'Saját adatlaphoz addig is készíthetsz és szerkeszthetsz piszkozatot. Ha a már nyilvános adatlapod még nincs a fiókodhoz rendelve, kérj hozzárendelést az Impresszumban megadott elérhetőségen.';
    $('publicationMonth').textContent=/^\d{4}-\d{2}$/.test(quota.month||'')?quota.month.replace('-','. ')+'. · megjelenési keret':'Havi megjelenési keret';
    const remaining=Number.isInteger(quota.remaining)?quota.remaining:0;
    $('publicationQuota').textContent=Math.max(0,remaining)+' szabad hely / '+(Number.isInteger(quota.limit)?quota.limit:2);
    $('publicationQuotaNote').textContent=(Number(quota.published)||0)+' megjelent ebben a hónapban; '+(Number(quota.reserved)||0)+' folyamatban lévő beküldés foglal helyet. A hónapváltás magyarországi idő szerint történik.';
    $('publicationNew').disabled=state.busy||!membership.listing_id;
    renderList();
  }
  function renderList(){
    const filter=$('publicationFilter').value,items=state.items.filter(item=>!filter||item.status===filter);
    $('publicationResults').textContent=state.total+' kézirat'+(filter?' a választott állapotban.':'.');
    $('publicationPageNumber').textContent=state.page+' / '+state.pages;
    $('publicationList').innerHTML=items.length?items.map(item=>'<button type="button" class="publication-item" data-publication-id="'+esc(item.id)+'" aria-pressed="'+String(item.id===state.publication?.id)+'"><strong>'+esc(item.title||'Cím nélküli kézirat')+'</strong>'+badge(item.status,item)+'<span class="publication-small">'+esc(date(item.updated_at||item.created_at))+' · '+esc(item.char_count??characterCount(item))+' karakter</span></button>').join(''):'<p class="provider-notice">'+(filter?'Ebben az állapotban nincs cikked.':'Még nincs kéziratod. Az „Új kézirat” gombbal kezdheted el az elsőt.')+'</p>';
  }
  function editorValues(){const form=$('publicationEditor');return {title:form.elements.title.value,excerpt:form.elements.excerpt.value,body:form.elements.body.value,category:form.elements.category.value};}
  function hasUnsaved(){return state.dirty||state.imageDrafts.size>0;}
  function mayLeave(){return !hasUnsaved()||window.confirm('Nem mentett változtatásaid vannak. Elhagyod ezt a kéziratot a változtatások mentése nélkül?');}
  function editable(){return state.publication?.can_edit===true&&['draft','changes_requested','rejected'].includes(state.publication.status);}
  function updateCounter(){
    const values=editorValues(),total=characterCount(values),error=textError(values);
    $('publicationCharCount').textContent=new Intl.NumberFormat('hu-HU').format(total)+' / 5 000 karakter';
    $('publicationCharCount').classList.toggle('is-over',Boolean(error));
    $('publicationBody').setCustomValidity(error);
    $('publicationSaveState').textContent=state.dirty?'Nem mentett változtatások':'Minden változtatás mentve';
    updateEditorActions();
  }
  function updateEditorActions(){
    if(paymentMode||!$('publicationNew'))return;
    $('publicationNew').disabled=state.busy||state.loading||!state.data?.membership?.listing_id;
    $('publicationRefresh').disabled=state.busy||state.loading;
    $('publicationFilter').disabled=state.busy||state.loading;
    $('publicationPrevious').disabled=state.busy||state.loading||state.page<=1;
    $('publicationNext').disabled=state.busy||state.loading||state.page>=state.pages;
    if(!state.publication)return;
    const canEdit=editable(),p=state.publication,quota=state.data?.quota||{};
    $('publicationSave').disabled=state.busy||state.loading||!canEdit;
    $('publicationSubmit').disabled=state.busy||state.loading||!canEdit||p.can_submit!==true||hasUnsaved()||!$('publicationRights').checked||Boolean(textError(editorValues(),{submit:true}))||Number(quota.remaining)<=0;
    $('publicationImageUpload').disabled=state.busy||state.loading||!canEdit||state.dirty||(p.images||[]).length>=3;
    $('publicationImages').querySelectorAll('button').forEach(button=>button.disabled=state.busy||state.loading||!canEdit||state.dirty);
    $('publicationNextActions').querySelectorAll('button').forEach(button=>button.disabled=state.busy||state.loading);
  }
  function fillCategory(value){const select=$('publicationCategory');if(value&&![...select.options].some(option=>option.value===value)){const option=document.createElement('option');option.value=value;option.textContent=value;select.append(option);}select.value=value||'Szakértői tartalom';}
  function renderPreview(values=state.publication){
    if(!values)return;
    const images=state.publication?.images||[],figure=image=>{const url=privateImageUrl(image.url,location.origin);return url?'<figure><img src="'+esc(url)+'" alt="'+esc(image.alt_text||'')+'" loading="lazy"><figcaption>'+esc([image.caption,image.credit].filter(Boolean).join(' · '))+'</figcaption></figure>':'';};
    $('publicationPreview').innerHTML='<p class="publication-preview-category">'+esc(values.category||'Szakértői tartalom')+'</p><h2>'+esc(values.title||'Cím nélküli kézirat')+'</h2>'+(values.excerpt?'<p class="publication-preview-excerpt">'+esc(values.excerpt)+'</p>':'')+(images[0]?figure(images[0]):'')+paragraphs(values.body)+images.slice(1).map(figure).join('');
  }
  function renderImages(){
    const p=state.publication,images=p.images||[],canEdit=editable();
    $('publicationImageCount').textContent=images.length+' / 3 kép';
    $('publicationImages').innerHTML=images.map((image,index)=>{
      const url=privateImageUrl(image.url,location.origin),draft=state.imageDrafts.get(String(image.id))||image;
      return '<div class="publication-image">'+(url?'<figure><img src="'+esc(url)+'" alt="'+esc(image.alt_text||'')+'" loading="lazy"><figcaption><strong>'+(index===0?'Borítókép':(index+1)+'. kép')+'</strong>'+esc(image.credit||'Forrás még nincs megadva')+(image.caption?'<br>'+esc(image.caption):'')+'</figcaption></figure>':'<p class="publication-small">A kép nem tölthető be.</p>')+(canEdit?'<details'+(state.imageDrafts.has(String(image.id))?' open':'')+'><summary>Képadatok szerkesztése</summary><form data-image-edit="'+esc(image.id)+'"><label class="provider-field"><span>Alt szöveg</span><input name="alt_text" maxlength="400" required value="'+esc(draft.alt_text||'')+'"></label><label class="provider-field"><span>Forrás / engedély</span><input name="credit" maxlength="400" required value="'+esc(draft.credit||'')+'"></label><label class="provider-field"><span>Képaláírás</span><input name="caption" maxlength="800" value="'+esc(draft.caption||'')+'"></label><button class="provider-button" type="submit">Képadatok mentése</button></form></details><button class="publication-image-remove" type="button" data-image-delete="'+esc(image.id)+'">Kép eltávolítása</button>':'')+'</div>';
    }).join('');
    $('publicationImageForm').hidden=!canEdit||images.length>=3;updateEditorActions();
  }
  function renderDetail(data,{focus=false,preserveImageDrafts=false}={}){
    if(!data.publication)throw new Error('A kézirat adatai hiányoznak a válaszból.');
    state.publication=data.publication;state.selectedId=data.publication.id;state.dirty=false;
    if(!preserveImageDrafts)state.imageDrafts.clear();
    overview(data);
    const p=state.publication,index=state.items.findIndex(item=>item.id===p.id);if(index>=0)state.items[index]=p;else state.items.unshift(p);
    $('publicationWelcome').hidden=true;$('publicationSelected').hidden=false;
    $('publicationDetailTitle').textContent=p.title||'Új kézirat';
    $('publicationRevision').textContent='Mentett változat: '+String(p.revision||'')+' · '+date(p.updated_at||p.created_at);
    $('publicationStatus').innerHTML=badge(p.status,p)+(p.approved_revision?'<p>Elfogadott változat: '+esc(p.approved_revision)+'</p>':'');
    $('publicationReviewNote').hidden=!p.review_note;$('publicationReviewNote').textContent=p.review_note?'Szerkesztőségi visszajelzés\n'+p.review_note:'';
    const canEdit=editable(),form=$('publicationEditor');form.hidden=!canEdit;
    for(const key of ['title','excerpt','body'])form.elements[key].value=p[key]||'';
    fillCategory(p.category);$('publicationRights').checked=false;
    $('publicationSubmitSection').hidden=!canEdit;
    $('publicationPreviewPanel').hidden=canEdit;$('publicationPreviewToggle').setAttribute('aria-expanded',String(!canEdit));
    renderPreview(p);renderImages();updateCounter();renderList();
    const notes={submitted:'A mentett kéziratot a szerkesztőség ellenőrzi. Ha változtatnál rajta, a beküldést előbb vond vissza.',changes_requested:'A szerkesztőség módosítást kért. Javítsd és mentsd a kéziratot, majd küldd be újra.',rejected:'A kéziratot a megadott indokkal elutasították. Ha átdolgozod, a mentett új változatot ismét beküldheted.',approved:'A szerkesztőség ezt a változatot elfogadta. Az egyszeri megjelenési díjat a külön fizetési oldalon rendezheted.',payment_pending:'A fizetés eredménye ellenőrzés alatt áll. A külön fizetési oldalon folytathatod vagy ellenőrizheted a tranzakciót.',paid:'A díj sikeresen visszaigazolva. A cikket külön a szerkesztőség teszi közzé, a havi keret figyelembevételével; ezért újabb díjat nem kell fizetned.',published:'A cikk megjelent. A kifizetett és közzétett változat ezen a felületen nem módosítható.',unpublished:'A cikk nyilvános megjelenését a szerkesztőség szünetelteti. Ez önmagában nem jelent visszatérítést; a részletekről a szerkesztőségtől kérhetsz tájékoztatást.',refunded:'A fizetés visszatérítését a rendszer visszaigazolta. A fizetési előzményekben ellenőrizheted a részleteket.'};
    const promotion=publicationPresentation(state.data,p),payments=paymentItems(data);
    if(promotion.launch&&p.status==='approved')notes.approved=promotion.free?'A szerkesztőség ezt a változatot elfogadta, és 2027. március 31. napjának végéig díjmentesen közzéteheti. Nem kell fizetned vagy bankkártyát megadnod. A jóváhagyás önmagában nem hosszabbítja meg a díjmentes időszakot.':'A szerkesztőség ezt a változatot elfogadta. A díjmentes közzétételhez saját, elfogadott és aktív szolgáltatói adatlap, valamint szabad havi keret szükséges.';
    if(promotion.launch&&p.status==='payment_pending')notes.payment_pending='Egy korábban indított fizetés eredménye ellenőrzés alatt áll. A díjmentes időszakban ne indíts vagy folytass új terhelést; a meglévő tranzakció állapota a fizetési oldalon ellenőrizhető.';
    if(promotion.free&&p.status==='published')notes.published='A cikk díjmentesen megjelent. A közzétett változat ezen a felületen nem módosítható; ezért a megjelenésért később sem számítunk fel visszamenőleges díjat.';
    if(promotion.free&&p.status==='unpublished')notes.unpublished='A díjmentesen megjelent cikk nyilvános megjelenését a szerkesztőség szünetelteti. A korábban jóváhagyott változat újra megjelentetése nem jár új díjjal.';
    let actions=notes[p.status]?'<p>'+esc(notes[p.status])+'</p>':'';
    if((!promotion.launch&&!promotion.free&&p.status==='approved')||payments.length)actions+='<a class="provider-button'+(p.status==='approved'&&!promotion.launch?' provider-button-primary':'')+'" href="/fiokom/cikkfizetes?id='+encodeURIComponent(p.id)+'" rel="noreferrer">'+(p.status==='approved'&&!promotion.launch&&!promotion.free?'Megjelenési díj rendezése':'Fizetés és számla megtekintése')+'</a>';
    if(p.can_withdraw===true)actions+='<button type="button" class="provider-button" data-publication-withdraw>Beküldés visszavonása javításhoz</button>';
    const publicUrl=safeArticleUrl(p.article_url);if(p.status==='published'&&publicUrl)actions+='<a class="provider-button" href="'+esc(publicUrl)+'" target="_blank" rel="noopener noreferrer">Megjelent cikk megnyitása</a>';
    if(canEdit&&!paymentItems(data).some(payment=>pendingStatuses.has(payment.status)||payment.status==='succeeded'))actions+='<button class="provider-text-button" type="button" data-publication-delete>Kézirat törlése</button>';
    $('publicationNextActions').innerHTML=actions;
    $('publicationHistorySection').hidden=!payments.length;$('publicationPayments').innerHTML=paymentTable(payments);
    history.replaceState(null,'','/fiokom/cikkek?id='+encodeURIComponent(p.id));
    updateEditorActions();if(focus)$('publicationDetailTitle').focus({preventScroll:true});
  }
  async function loadCollection({quiet=false}={}){
    if(state.loading||state.busy)return;state.loading=true;updateEditorActions();
    const params=new URLSearchParams({page:String(state.page),page_size:'20'}),filter=$('publicationFilter').value;if(filter)params.set('status',filter);
    try{overview(await api('/api/provider/publications?'+params));if(!quiet)notice('');}
    catch(error){if(error.status===401)loggedOut();else{notice(error.message,true);$('publicationRetry').hidden=false;}}
    finally{state.loading=false;$('publicationLoading').hidden=true;updateEditorActions();}
  }
  async function openPublication(id,{force=false}={}){
    if(state.busy||!UUID.test(String(id))||(!force&&!mayLeave()))return;
    const seq=++state.sequence;setBusy(true);notice('');notice('',false,'publicationDetailMessage');
    try{const data=await api('/api/provider/publications/'+encodeURIComponent(id));if(seq===state.sequence)renderDetail(data,{focus:true});}
    catch(error){if(error.status===401)loggedOut();else notice(error.message,true);}
    finally{if(seq===state.sequence)setBusy(false);}
  }
  async function mutate(path,body,{method='POST',form,message='',preserveImageDrafts=false}={}){
    if(state.busy||state.loading||!state.csrf)return null;setBusy(true);notice('',false,'publicationDetailMessage');let saved=false;
    try{const data=await api(path,{method,body,form});renderDetail(data,{preserveImageDrafts});notice(message,false,'publicationDetailMessage');saved=true;return data;}
    catch(error){if(error.status===401)loggedOut();else notice(error.message,true,'publicationDetailMessage');return null;}
    finally{setBusy(false);if(saved)await loadCollection({quiet:true});}
  }
  function imageValues(form){return {alt_text:form.elements.alt_text.value,credit:form.elements.credit.value,caption:form.elements.caption.value};}
  function setupEditor(){
    $('publicationNew').addEventListener('click',async()=>{if(state.busy||state.loading||!mayLeave())return;state.page=1;$('publicationFilter').value='';await mutate('/api/provider/publications',{}, {message:'A privát piszkozat elkészült. Írd meg és mentsd a kéziratodat.'});});
    $('publicationRefresh').addEventListener('click',async()=>{if(!mayLeave())return;if(state.publication)await openPublication(state.publication.id,{force:true});else await loadCollection();});
    $('publicationFilter').addEventListener('change',()=>{state.page=1;void loadCollection({quiet:true});});
    $('publicationPrevious').addEventListener('click',()=>{if(state.page>1){state.page--;void loadCollection({quiet:true});}});
    $('publicationNext').addEventListener('click',()=>{if(state.page<state.pages){state.page++;void loadCollection({quiet:true});}});
    $('publicationList').addEventListener('click',event=>{const button=event.target.closest('[data-publication-id]');if(button)void openPublication(button.dataset.publicationId);});
    $('publicationClose').addEventListener('click',()=>{if(state.busy||!mayLeave())return;state.publication=null;state.selectedId='';state.dirty=false;state.imageDrafts.clear();$('publicationSelected').hidden=true;$('publicationWelcome').hidden=false;history.replaceState(null,'','/fiokom/cikkek');renderList();});
    $('publicationEditor').addEventListener('input',()=>{state.dirty=true;$('publicationRights').checked=false;updateCounter();if(!$('publicationPreviewPanel').hidden)renderPreview(editorValues());});
    $('publicationEditor').addEventListener('change',()=>{state.dirty=true;$('publicationRights').checked=false;updateCounter();});
    $('publicationEditor').addEventListener('submit',async event=>{event.preventDefault();if(!editable()||state.busy)return;const values=editorValues(),error=textError(values);if(error){notice(error,true,'publicationDetailMessage');return;}await mutate(selectedPath(),{...values,expected_revision:state.publication.revision},{method:'PUT',message:'A kézirat új változatát elmentettük.',preserveImageDrafts:true});});
    $('publicationPreviewToggle').addEventListener('click',()=>{const show=$('publicationPreviewPanel').hidden;$('publicationPreviewPanel').hidden=!show;$('publicationPreviewToggle').setAttribute('aria-expanded',String(show));if(show)renderPreview(editorValues());});
    $('publicationRights').addEventListener('change',updateEditorActions);
    $('publicationSubmit').addEventListener('click',async()=>{if(state.busy||hasUnsaved()||!$('publicationRights').checked)return;const error=textError(editorValues(),{submit:true});if(error){notice(error,true,'publicationDetailMessage');return;}const invalidImage=(state.publication.images||[]).map(image=>imageTextError(image)).find(Boolean);if(invalidImage){notice(invalidImage,true,'publicationDetailMessage');return;}await mutate(selectedPath('/submit'),{expected_revision:state.publication.revision,rights_accepted:true},{message:'A mentett változatot beküldtük szerkesztőségi ellenőrzésre.'});});
    $('publicationImageForm').addEventListener('submit',async event=>{
      event.preventDefault();if(state.busy||!editable()||state.dirty)return;const form=event.currentTarget,values=imageValues(form),file=form.elements.file.files[0],error=imageTextError(values);
      if(error){notice(error,true,'publicationImageMessage');return;}
      if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5242880||file.size===0){notice('Válassz legfeljebb 5 MB méretű JPG, PNG vagy WebP képet.',true,'publicationImageMessage');return;}
      const fd=new FormData();fd.append('file',file);fd.append('expected_revision',state.publication.revision);for(const [key,value]of Object.entries(values))fd.append(key,value);
      const result=await mutate(selectedPath('/images'),undefined,{form:fd,message:'A kép privát feltöltése elkészült.',preserveImageDrafts:true});if(result){form.reset();notice('',false,'publicationImageMessage');}
    });
    $('publicationImages').addEventListener('input',event=>{const form=event.target.closest('form[data-image-edit]');if(form){state.imageDrafts.set(form.dataset.imageEdit,imageValues(form));$('publicationRights').checked=false;updateEditorActions();}});
    $('publicationImages').addEventListener('submit',async event=>{const form=event.target.closest('form[data-image-edit]');if(!form)return;event.preventDefault();if(state.busy||state.dirty)return;const id=form.dataset.imageEdit,values=imageValues(form),error=imageTextError(values);if(error){notice(error,true,'publicationDetailMessage');return;}const pending=state.imageDrafts.get(id);state.imageDrafts.delete(id);const result=await mutate(selectedPath('/images/'+encodeURIComponent(id)),{expected_revision:state.publication.revision,...values},{method:'PATCH',message:'A képadatokat elmentettük.',preserveImageDrafts:true});if(!result&&pending)state.imageDrafts.set(id,pending);updateEditorActions();});
    $('publicationImages').addEventListener('click',async event=>{const button=event.target.closest('[data-image-delete]');if(!button||state.busy||state.dirty)return;if(!window.confirm('Eltávolítod ezt a képet a kéziratból?'))return;const id=button.dataset.imageDelete;const result=await mutate(selectedPath('/images/'+encodeURIComponent(id)),{expected_revision:state.publication.revision},{method:'DELETE',message:'A képet eltávolítottuk.',preserveImageDrafts:true});if(result){state.imageDrafts.delete(id);renderImages();}});
    $('publicationNextActions').addEventListener('click',async event=>{
      if(state.busy)return;
      if(event.target.closest('[data-publication-withdraw]')){if(!window.confirm('Visszavonod a beküldést? A kézirat módosítható lesz, és az új változatot ismét el kell fogadnia a szerkesztőségnek.'))return;await mutate(selectedPath('/withdraw'),{expected_revision:state.publication.revision},{message:'A beküldést visszavontuk. Módosíthatod a kéziratot.'});}
      if(event.target.closest('[data-publication-delete]')){if(!window.confirm('Végleg törlöd ezt a kéziratot és a hozzá feltöltött privát képeket?'))return;setBusy(true);try{await api(selectedPath(),{method:'DELETE',body:{expected_revision:state.publication.revision}});state.publication=null;state.selectedId='';state.dirty=false;state.imageDrafts.clear();$('publicationSelected').hidden=true;$('publicationWelcome').hidden=false;history.replaceState(null,'','/fiokom/cikkek');notice('A kéziratot töröltük.');}catch(error){notice(error.message,true,'publicationDetailMessage');}finally{setBusy(false);}if(!state.publication)await loadCollection({quiet:true});}
    });
    window.addEventListener('beforeunload',event=>{if(hasUnsaved()){event.preventDefault();event.returnValue='';}});
  }
  function stopPolling(){if(state.poll)clearTimeout(state.poll);state.poll=null;}
  function canPay(){return !state.busy&&!state.refreshing&&!state.redirecting&&Boolean(state.csrf)&&canOrderPublication(state.data||{});}
  function updatePayButton(){if($('publicationPay'))$('publicationPay').disabled=!canPay();}
  function renderPayment(data){
    const paymentContext=state.returnId||state.pendingId;
    state.data=data;state.publication=data.publication;const p=data.publication;if(!p?.id)throw new Error('A megrendelés nem található.');state.selectedId=p.id;
    $('publicationPaymentApp').hidden=false;$('publicationLoading').hidden=true;$('publicationLogin').hidden=true;$('publicationRetry').hidden=true;
    $('publicationManuscriptLink').href='/fiokom/cikkek?id='+encodeURIComponent(p.id);
    const promotion=publicationPresentation(data,p),free=promotion.launch||promotion.free;
    pixelProduct(free?0:data.plan?.gross,data.environment);
    const descriptions={approved:'A megjelenés megrendelhető a szerkesztőség által elfogadott változatra.',payment_pending:'A fizetés eredményét ellenőrizzük.',paid:'A fizetést a szolgáltató sikeresnek igazolta vissza. A közzététel következő lépését a szerkesztőség végzi.',published:'A fizetés teljesült, a megjelenés elkészült.',unpublished:'A megjelenés jelenleg szünetel. Ez önmagában nem jelent visszatérítést.',refunded:'A fizetés visszatérítését a szolgáltató visszaigazolta.'};
    if(promotion.free&&p.status==='published')descriptions.published='A cikk díjmentesen megjelent; megjelenési díjat nem kell fizetned.';
    if(promotion.free&&p.status==='unpublished')descriptions.unpublished='A díjmentesen megjelent cikk megjelenése szünetel. Az elfogadott változat újra megjelentetése nem jár új díjjal.';
    if(promotion.launch&&p.status==='approved')descriptions.approved='A szerkesztőség által elfogadott változat 2027. március 31. napjának végéig díjmentesen közzétehető, a közzététel feltételeinek teljesülésekor.';
    $('publicationPaymentState').textContent=(!free&&data.environment==='sandbox'?'Tesztkörnyezet. A tesztfizetés nem jogosít éles közzétételre. ':'')+(descriptions[p.status]||(free?'A díjmentes megjelenéshez is szerkesztőségi elfogadás szükséges.':'A fizetéshez előbb szerkesztőségi elfogadás szükséges.'));
    $('publicationPaymentDescription').textContent=free?'Az elfogadott változat közzététele külön szerkesztőségi művelet. A díjmentes megjelenéshez bankkártyát nem kell megadnod.':'A fizetés egy szerkesztőségileg elfogadott kézirat megjelenési díja, a tagságon felül. A sikeres fizetés után a közzétételt külön a szerkesztőség végzi.';
    $('publicationPaymentFacts').innerHTML=[['Megrendelés',p.id],['Állapot',publicationLabel(p,data)],['Elfogadott változat',p.approved_revision||'Még nincs elfogadva']].map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('');
    $('publicationPaymentFree').hidden=!free;
    $('publicationPaymentFreeTitle').textContent=promotion.granted?'Ez a cikk díjmentesen jelent meg':'Díjmentes cikkmegjelenés 2027. március 31-ig';
    $('publicationPaymentFreeText').textContent=promotion.granted?'A díjmentességet a közzétett változathoz rögzítettük. Ehhez a megjelenéshez nem kapcsolódik későbbi fizetési kötelezettség.':'2027. március 31. napjának végéig, magyarországi idő szerint minden cikkmegjelenés díjmentes. A szerkesztőség a feltételek teljesülésekor közzéteheti az elfogadott változatot. A beküldés vagy elfogadás önmagában nem hosszabbítja meg a díjmentes időszakot.';
    $('publicationPaymentSummary').innerHTML=free?'<p class="publication-eyebrow">'+(promotion.granted?'Díjmentes megjelenés':'Díjmentes időszak')+'</p><strong>0 <span>Ft</span></strong><p>'+(promotion.granted?'A közzétett változathoz nem kapcsolódik megjelenési díj.':'2027. március 31. napjának végéig, bankkártya nélkül.')+'</p><hr><p>Az időszak után új cikkmegjelenés külön megrendeléssel: 10 000 Ft + áfa, bruttó 12 700 Ft / cikk, a tagságon felül.</p>':'<p class="publication-eyebrow">Tagsági kedvezmény</p><strong>12 700 <span>Ft</span></strong><p>10 000 Ft + 2 700 Ft áfa</p><hr><p>Egy elfogadott cikk megjelenése. Egyszeri díj a tagságon felül.</p>';
    const payments=paymentItems(data),pending=payments.find(payment=>pendingStatuses.has(payment.status));
    state.pendingId=pending?.id||pending?.payment_id||'';
    const checkout=canOrderPublication(data);$('publicationCheckout').hidden=!checkout;
    $('publicationCheckoutForm').querySelectorAll('fieldset').forEach(field=>field.disabled=!checkout);
    $('publicationPaymentPending').hidden=!pending;
    if(pending){
      $('publicationPaymentPendingText').textContent=pending.status==='manual_review'?'A fizetés kézi egyeztetést igényel. Kérjük, keresd az ügyfélszolgálatot az Impresszumban megadott elérhetőségen, a fizetési azonosítóval.':pending.status==='uncertain'?'A fizetés kimenetele még nem egyértelmű. Újabb fizetés helyett először ezt a tranzakciót ellenőrizzük.':'A fizetés folyamatban van, vagy a Barion végleges visszaigazolására várunk.';
      const url=free?'':gatewayUrl(pending.gateway_url||data.gateway_url);$('publicationPaymentResume').hidden=!url||['uncertain','manual_review'].includes(pending.status);if(url)$('publicationPaymentResume').href=url;else $('publicationPaymentResume').removeAttribute('href');
    }
    const final=['paid','published','unpublished','refunded'].includes(p.status);
    $('publicationPaymentUnavailable').hidden=free||checkout||Boolean(pending)||final;
    if(!$('publicationPaymentUnavailable').hidden){
      $('publicationPaymentUnavailableTitle').textContent=data.ready===true?'A fizetés feltételei még nem teljesülnek':'Az online fizetés előkészítés alatt áll';
      $('publicationPaymentUnavailableText').textContent=!planMatches(data.plan)?'A megrendelés díjadatai megváltoztak vagy nem tölthetők be biztonságosan. A folytatás előtt kérj segítséget az Impresszumban megadott elérhetőségen.':data.ready!==true?'A fizetési kapcsolódás még nincs bekapcsolva. A már elfogadott kéziratot a fiókodban megőriztük.':data.membership?.active!==true?'Az egyszeri tagi kedvezmény igénybevételéhez aktív tagság szükséges. A tagságodat a fiókodban ellenőrizheted.':'A kézirat aktuális változatát előbb el kell fogadnia a szerkesztőségnek. A kézirat oldalán láthatod a következő lépést.';
      if(data.environment==='sandbox'&&payments.some(payment=>payment.environment==='sandbox'&&payment.status==='succeeded'&&payment.revision===p.revision)){$('publicationPaymentUnavailableTitle').textContent='Ehhez a változathoz sikeres tesztfizetés tartozik';$('publicationPaymentUnavailableText').textContent='Ugyanerre a változatra nem indítunk újabb tesztfizetést. A teszt nem jogosít éles közzétételre. Új teszthez a Cikkeim oldalon vond vissza a beküldést, és készíts új változatot.';}
    }
    if(!state.billingFilled&&data.billing){const form=$('publicationCheckoutForm');for(const key of ['billing_name','billing_tax_number','billing_postal_code','billing_city','billing_address','billing_country'])if(typeof data.billing[key]==='string'&&form.elements[key])form.elements[key].value=data.billing[key];state.billingFilled=true;}
    $('publicationPaymentHistorySection').hidden=!payments.length;$('publicationPaymentHistory').innerHTML=paymentTable(payments);updatePayButton();
    const returned=payments.find(payment=>[payment.id,payment.payment_id,payment.barion_payment_id].filter(Boolean).some(value=>String(value).replace(/-/g,'').toLowerCase()===state.returnId.replace(/-/g,'').toLowerCase()));
    const outcome=payments.find(payment=>paymentMatches(payment,paymentContext));
    if(!free&&['succeeded','failed','expired'].includes(outcome?.status)){
      const payment=pixelPayment(outcome);if(payment)pixelCall('paymentResult',payment);
    }
    if(state.returnId&&returned&&!pendingStatuses.has(returned.status)){notice(returned.status==='succeeded'?(returned.environment==='sandbox'?'A tesztfizetés sikeres. Ez nem jogosít éles cikkmegjelenésre.':'A fizetést sikeresen visszaigazoltuk. A közzétételt külön a szerkesztőség végzi.'):'A fizetés állapota: '+(labels[returned.status]||'ellenőrzés alatt')+'.',returned.status!=='succeeded'&&returned.status!=='refunded');state.returnId='';history.replaceState(null,'','/fiokom/cikkfizetes?id='+encodeURIComponent(p.id));}
    stopPolling();if(pending&&!['manual_review','uncertain'].includes(pending.status)&&state.pollCount<6&&!document.hidden)state.poll=setTimeout(()=>{state.pollCount++;void refreshPayment(true);},6500);
  }
  async function refreshPayment(quiet=false){
    if(state.busy||state.refreshing)return;
    if(Date.now()<state.refreshAfter){if(!quiet)notice('A fizetési állapotot most ellenőriztük. Néhány másodperc múlva frissítheted újra.');return;}
    state.refreshing=true;state.refreshAfter=Date.now()+6000;updatePayButton();$('publicationPaymentRefresh').disabled=true;
    try{const pending=paymentItems(state.data).find(payment=>pendingStatuses.has(payment.status)),id=state.returnId||pending?.id||pending?.payment_id;if(id)await api('/api/provider/publications/payments/'+encodeURIComponent(id));const result=await api(selectedPath('/payment-summary'));state.refreshing=false;renderPayment(result);}
    catch(error){if(error.status===401)loggedOut();else if(!quiet)notice(error.message,true);}
    finally{state.refreshing=false;updatePayButton();$('publicationPaymentRefresh').disabled=false;}
  }
  function setupPayment(){
    const next='/fiokom/cikkfizetes'+(state.selectedId?'?id='+encodeURIComponent(state.selectedId):'');$('publicationLoginLink').href='/belepes?next='+encodeURIComponent(next);
    $('publicationPaymentRefresh').addEventListener('click',()=>void refreshPayment());
    let resumingPayment=false;
    $('publicationPaymentResume').addEventListener('click',async event=>{
      if(event.defaultPrevented)return;
      const data=state.data||{},promotion=publicationPresentation(data),pending=paymentItems(data).find(payment=>pendingStatuses.has(payment.status));
      const url=gatewayUrl(pending?.gateway_url||data.gateway_url),payment=pixelPayment(pending);
      if(promotion.launch||promotion.free||$('publicationPaymentResume').hidden||!url||!payment||!['created','starting','pending'].includes(pending.status))return;
      if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey){pixelCall('paymentStarted',payment);return;}
      event.preventDefault();if(resumingPayment)return;resumingPayment=true;
      try{await pixelCall('paymentStarted',payment,true);location.assign(url);}finally{resumingPayment=false;}
    });
    $('publicationCheckoutForm').addEventListener('submit',async event=>{
      event.preventDefault();const form=event.currentTarget;if(!canPay())return;
      if(!form.reportValidity()){notice('Ellenőrizd a számlázási adatokat és jelöld be a külön nyilatkozatokat.',true,'publicationCheckoutMessage');return;}
      const body={expected_revision:state.publication.revision};for(const key of ['billing_name','billing_tax_number','billing_postal_code','billing_city','billing_address','billing_country'])body[key]=form.elements[key].value.trim();for(const key of ['terms_accepted','privacy_accepted','rights_accepted','service_start_accepted'])body[key]=form.elements[key].checked;
      setBusy(true);stopPolling();notice('A fizetés előkészítése…',false,'publicationCheckoutMessage');
      pixelCall('beginCheckout',{gross:state.data?.plan?.gross,environment:state.data?.environment});
      try{const result=await api(selectedPath('/checkout'),{method:'POST',body});const url=gatewayUrl(result.gateway_url||result.payment?.gateway_url);if(url){state.redirecting=true;const payment=pixelPayment(result.payment);if(payment)await pixelCall('paymentStarted',payment,true);location.assign(url);return;}if(result.payment?.id)state.pendingId=result.payment.id;setBusy(false);renderPayment(result);notice(result.message||'A fizetés eredményét ellenőrizzük.',false,'publicationCheckoutMessage');}
      catch(error){state.redirecting=false;if(error.status===401)loggedOut();else{notice(error.message,true,'publicationCheckoutMessage');try{const result=await api(selectedPath('/payment-summary'));setBusy(false);renderPayment(result);}catch{if(state.data){state.data.ready=false;setBusy(false);updatePayButton();}$('publicationRetry').hidden=false;notice('A fizetés állapota most nem ellenőrizhető. Frissítsd az oldalt, mielőtt új fizetést indítanál.',true);}}}
      finally{setBusy(false);}
    });
    document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPolling();});
    window.addEventListener('pageshow',event=>{if(event.persisted){state.redirecting=false;void boot();}});
  }
  async function boot(){
    if(state.loading||state.busy)return;state.loading=true;$('publicationLoading').hidden=false;$('publicationRetry').hidden=true;notice('');
    try{
      const session=await api('/api/account/session');if(!session.authenticated&&!session.user){loggedOut();return;}state.csrf=session.csrf_token||state.csrf;
      if(paymentMode){if(!state.selectedId)throw new Error('A megrendelés hivatkozása hiányos. A Cikkeim oldalról nyisd meg a fizetést.');if(state.returnId)await api('/api/provider/publications/payments/'+encodeURIComponent(state.returnId));renderPayment(await api(selectedPath('/payment-summary')));}
      else{overview(await api('/api/provider/publications'));if(state.selectedId){const data=await api('/api/provider/publications/'+encodeURIComponent(state.selectedId));renderDetail(data);}}
    }catch(error){if(error.status===401)loggedOut();else{notice(error.message,true);$('publicationRetry').hidden=false;}}
    finally{state.loading=false;$('publicationLoading').hidden=true;if(!paymentMode)updateEditorActions();}
  }
  $('publicationRetry').addEventListener('click',()=>void boot());
  if(paymentMode)setupPayment();else setupEditor();
  void boot();
})();
