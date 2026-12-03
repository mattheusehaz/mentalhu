(() => {
  'use strict';
  const root=document.getElementById('publicationsView');if(!root)return;
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  const names={draft:'Piszkozat',submitted:'Ellenőrzésre vár',changes_requested:'Javításra visszaküldve',rejected:'Elutasítva',approved:'Elfogadva, fizetésre vár',payment_pending:'Fizetés ellenőrzése',paid:'Kifizetve, közzétételre vár',published:'Megjelent',unpublished:'Megjelenés szünetel',refunded:'Visszatérítve',created:'Előkészítés alatt',starting:'Fizetés indítása',pending:'Fizetés folyamatban',succeeded:'Sikeres',failed:'Sikertelen',cancelled:'Megszakítva',expired:'Lejárt',uncertain:'Ellenőrzés alatt',manual_review:'Egyeztetés szükséges'};
  const invoiceNames={pending:'Számlázásra vár',pending_invoice:'Számlázásra vár',issued:'Számla rögzítve',credit_required:'Jóváíró bizonylat szükséges',credited:'Jóváíró bizonylat rögzítve'};
  const state={open:false,csrf:'',busy:false,loading:false,controller:null,sequence:0,timer:null,page:1,pages:1,data:null,publication:null,selectedId:'',invoices:[]};
  const fmt=new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const date=value=>value&&Number.isFinite(new Date(value).getTime())?fmt.format(new Date(value)):'–';
  const money=value=>new Intl.NumberFormat('hu-HU',{style:'currency',currency:'HUF',maximumFractionDigits:0}).format(Number(value)||0);
  const badge=(status,invoice=false)=>'<span class="publication-admin-badge" data-state="'+esc(status)+'">'+esc((invoice?invoiceNames:names)[status]||status||'–')+'</span>';
  const paragraphs=value=>String(value||'').replace(/\r\n?/g,'\n').split(/\n\s*\n/).filter(part=>part.trim()).map(part=>'<p>'+esc(part)+'</p>').join('');
  function notice(text,error=false,id='publicationAdminMessage'){const node=$(id);if(!node)return;node.textContent=text||'';node.className='msg'+(error?' error':'');node.setAttribute('role',error?'alert':'status');}
  function privateImageUrl(value){try{const u=new URL(value,location.origin);return u.origin===location.origin&&!u.search&&!u.hash&&/^\/api\/admin\/provider-publications\/[a-f0-9-]{36}\/images\/[a-f0-9-]{36}$/i.test(u.pathname)?u.pathname:'';}catch{return '';}}
  function safeLink(value,{article=false}={}){try{const u=new URL(value,location.origin);return article?(u.origin===location.origin&&/^\/cikk\/[a-zA-Z0-9%_-]+\/?$/.test(u.pathname)&&!u.search&&!u.hash?u.pathname:''):(u.protocol==='https:'&&!u.username&&!u.password?u.href:'');}catch{return '';}}
  function documentLink(url,label){const safe=safeLink(url);return safe?'<a href="'+esc(safe)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+'</a>':esc(label);}
  async function api(url,{method='GET',body,signal}={}){
    const response=await fetch(url,{method,credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',signal:signal||AbortSignal.timeout(30000),headers:{Accept:'application/json',...(method==='GET'?{}:{'Content-Type':'application/json','X-Provider-CSRF':state.csrf})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    let data;try{data=await response.json();}catch{throw new Error('A cikkbeküldési nyilvántartás most nem érhető el.');}
    if(data.csrf_token)state.csrf=data.csrf_token;
    if(response.status===401){reset();if(typeof window.showLogin==='function')window.showLogin();throw new Error('A munkamenet lejárt. Jelentkezz be újra.');}
    if(!response.ok){const error=new Error(data.error||'A művelet nem sikerült.');error.code=data.code;error.status=response.status;throw error;}
    return data;
  }
  function setBusy(busy){state.busy=busy;root.setAttribute('aria-busy',String(busy||state.loading));root.querySelectorAll('button,input,textarea,select').forEach(control=>control.disabled=busy||control.dataset.locked==='true');updatePaging();}
  function updatePaging(){if(!$('publicationAdminPrevious'))return;$('publicationAdminPrevious').disabled=state.busy||state.loading||state.page<=1;$('publicationAdminNext').disabled=state.busy||state.loading||state.page>=state.pages;$('publicationAdminRefresh').disabled=state.busy||state.loading;}
  function build(){
    root.innerHTML='<header class="publication-admin-heading"><div><h2>Tagi cikkbeküldések</h2><p>10 000 Ft + áfa · bruttó 12 700 Ft / cikk. Előbb egy konkrét kéziratváltozat elfogadása, aztán egyszeri fizetés, végül külön közzététel.</p></div><button id="publicationAdminRefresh" type="button">Frissítés</button></header><p id="publicationAdminMessage" class="msg" role="status" aria-live="polite"></p><div id="publicationAdminReadiness" class="publication-admin-readiness"></div><div id="publicationAdminCounts" class="publication-admin-counts"></div><section class="card publication-admin-section"><h3>Beküldött kéziratok</h3><form id="publicationAdminFilters" class="publication-admin-filters"><label>Keresés<input id="publicationAdminSearch" name="q" type="search" maxlength="200" placeholder="Cím, szolgáltató vagy e-mail-cím"></label><label>Állapot<select id="publicationAdminFilter" name="status"><option value="">Minden állapot</option>'+['submitted','changes_requested','approved','payment_pending','paid','published','unpublished','rejected','refunded','draft'].map(status=>'<option value="'+status+'">'+names[status]+'</option>').join('')+'</select></label><button type="submit">Szűrés</button></form><p id="publicationAdminResults" class="publication-admin-small" role="status" aria-live="polite"></p><div id="publicationAdminList" class="publication-admin-table-wrap"></div><nav class="publication-admin-pagination" aria-label="Cikkbeküldések lapozása"><button id="publicationAdminPrevious" type="button">Előző</button><span id="publicationAdminPage"></span><button id="publicationAdminNext" type="button">Következő</button></nav></section><section id="publicationAdminDetail" class="card publication-admin-section" aria-labelledby="publicationAdminTitle" hidden><header class="publication-admin-detail-heading"><div><p id="publicationAdminRevision" class="publication-admin-small"></p><h3 id="publicationAdminTitle" tabindex="-1"></h3><p id="publicationAdminAuthor" class="publication-admin-small"></p></div><button id="publicationAdminClose" type="button">Bezárás</button></header><p id="publicationAdminDetailMessage" class="msg" role="status" aria-live="polite"></p><div id="publicationAdminStatus" class="publication-admin-status"></div><p id="publicationAdminReviewNote" class="publication-admin-review-note" hidden></p><div class="publication-admin-review-layout"><article id="publicationAdminPreview" class="publication-admin-preview"></article><aside class="publication-admin-review-controls"><h4>Szerkesztőségi döntés</h4><p>A művelet mindig a fent megjelölt mentett változatra vonatkozik. A szöveg javítását a szerzőtől kérheted; a fizetett változat nem írható át.</p><div id="publicationAdminActionFacts" class="publication-admin-action-facts"></div><label class="publication-admin-reason-label" for="publicationAdminReason">Visszajelzés / indok<textarea id="publicationAdminReason" rows="5" maxlength="4000" placeholder="Javításnál, elutasításnál és elrejtésnél legalább 10 karakteres, egyértelmű indok szükséges."></textarea></label><div id="publicationAdminActions" class="publication-admin-actions"></div><p id="publicationAdminPaidWarning" class="publication-admin-paid-warning" hidden>Kifizetett megrendelés. A megjelenés szüneteltetése nem indít automatikus visszatérítést. Az elszámolást és az esetleges visszatérítést külön kell rendezni, majd a fizetés állapotát ellenőrizni.</p><p class="publication-admin-small">A havi 2 megjelenés keretét a szerver magyarországi idő szerint ellenőrzi. A már kifizetett cikk következő hónapra várakozása nem jár újabb díjjal.</p></aside></div><section id="publicationAdminPaymentsSection" class="publication-admin-payments" hidden><h4>Fizetés és bizonylatok</h4><div id="publicationAdminPayments" class="publication-admin-table-wrap"></div></section></section><section class="card publication-admin-section"><h3>Cikkmegjelenések számlázása</h3><p>A Barion a fizetést kezeli. A tényleges számlát vagy jóváíró bizonylatot a vállalkozás számlázójában állítsd ki, majd az elkészült dokumentum számát és letöltési hivatkozását rögzítsd. Ez a felület nem állít ki és nem küld ki számlát.</p><div id="publicationAdminInvoices" class="publication-admin-invoices"></div></section>';
    $('publicationAdminRefresh').addEventListener('click',()=>void load({refreshDetail:true}));
    $('publicationAdminFilters').addEventListener('submit',event=>{event.preventDefault();clearTimeout(state.timer);state.page=1;void load();});
    $('publicationAdminSearch').addEventListener('input',()=>{clearTimeout(state.timer);state.timer=setTimeout(()=>{state.page=1;void load();},350);});
    $('publicationAdminFilter').addEventListener('change',()=>{state.page=1;void load();});
    $('publicationAdminPrevious').addEventListener('click',()=>{if(state.page>1){state.page--;void load();}});
    $('publicationAdminNext').addEventListener('click',()=>{if(state.page<state.pages){state.page++;void load();}});
    $('publicationAdminList').addEventListener('click',event=>{const button=event.target.closest('[data-publication-open]');if(button)void openDetail(button.dataset.publicationOpen);});
    $('publicationAdminClose').addEventListener('click',()=>{if(state.busy)return;state.publication=null;state.selectedId='';$('publicationAdminDetail').hidden=true;});
    $('publicationAdminActions').addEventListener('click',event=>{const button=event.target.closest('[data-publication-action]');if(button&&!button.disabled)void action(button.dataset.publicationAction);});
    $('publicationAdminInvoices').addEventListener('change',event=>{const select=event.target;if(!select.matches('select[name="status"]'))return;const form=select.closest('form[data-publication-invoice]'),invoice=state.invoices.find(item=>String(item.id)===form?.dataset.publicationInvoice);if(!invoice)return;const credit=select.value==='credited';form.elements.invoice_number.value=(credit?invoice.credit_note_number:invoice.invoice_number)||'';form.elements.invoice_url.value=(credit?invoice.credit_note_url:invoice.invoice_url)||'';});
    $('publicationAdminInvoices').addEventListener('submit',event=>{const form=event.target.closest('form[data-publication-invoice]');if(!form)return;event.preventDefault();void recordInvoice(form);});
  }
  function renderCollection(data){
    state.data=data;state.page=Number(data.page)||state.page;state.pages=Math.max(1,Number(data.pages)||1);
    const items=Array.isArray(data.items)?data.items:[],counts=data.counts||{};
    $('publicationAdminReadiness').innerHTML='<strong>'+(data.ready===true?'Az egyszeri Barion fizetés indítható.':'Az egyszeri Barion fizetés még nem indítható.')+'</strong><p>Környezet: '+esc(data.environment==='production'?'éles':'teszt')+'. A szerkesztőségi ellenőrzés és az elfogadás a fizetési kapcsolódástól függetlenül kezelhető.</p>';
    const stats=[['submitted','Ellenőrzésre vár'],['approved','Fizetésre vár'],['paid','Közzétételre vár'],['published','Megjelent'],['pending_invoices','Számlázási feladat']].filter(([key])=>Number.isFinite(Number(counts[key])));
    $('publicationAdminCounts').innerHTML=stats.map(([key,label])=>'<div><strong>'+esc(Number(counts[key]))+'</strong><span>'+esc(label)+'</span></div>').join('');
    $('publicationAdminResults').textContent=(Number.isFinite(Number(data.total))?Number(data.total):items.length)+' kézirat a választott szűrésben.';
    $('publicationAdminPage').textContent=state.page+' / '+state.pages+'. oldal';
    $('publicationAdminList').innerHTML=items.length?'<table class="table"><thead><tr><th scope="col">Kézirat</th><th scope="col">Szerző / szolgáltató</th><th scope="col">Állapot</th><th scope="col">Dátum</th><th scope="col">Művelet</th></tr></thead><tbody>'+items.map(p=>'<tr><td><strong>'+esc(p.title||'Cím nélküli kézirat')+'</strong><small>'+esc(p.category||'')+' · '+esc(p.char_count??'–')+' karakter</small></td><td>'+esc(p.listing_name||p.author_name||'–')+'<small>'+esc(p.email||p.account_email||'')+'</small></td><td>'+badge(p.status)+'</td><td>'+esc(date(p.submitted_at||p.updated_at||p.created_at))+'</td><td><button type="button" data-publication-open="'+esc(p.id)+'">Átnézés</button></td></tr>').join('')+'</tbody></table>':'<p>Nincs a szűrésnek megfelelő kézirat.</p>';
    if(Array.isArray(data.invoices)){state.invoices=data.invoices;renderInvoices();}updatePaging();
  }
  function renderDetail(data){
    const p=data.publication;if(!p)throw new Error('A kézirat részletei nem érhetők el.');state.publication=p;state.selectedId=p.id;
    $('publicationAdminDetail').hidden=false;$('publicationAdminTitle').textContent=p.title||'Cím nélküli kézirat';
    $('publicationAdminRevision').textContent='Vizsgált változat: '+String(p.revision||'')+' · '+date(p.updated_at||p.created_at);
    $('publicationAdminAuthor').textContent=[p.listing_name||data.membership?.listing_name,p.email||p.account_email].filter(Boolean).join(' · ');
    $('publicationAdminStatus').innerHTML=badge(p.status)+'<span>'+esc(p.char_count??(Array.from(p.title||'').length+Array.from(p.excerpt||'').length+Array.from(p.body||'').length))+' / 5 000 karakter · '+esc((p.images||[]).length)+' / 3 kép</span>';
    $('publicationAdminReviewNote').hidden=!p.review_note;$('publicationAdminReviewNote').textContent=p.review_note?'Korábbi szerkesztőségi visszajelzés\n'+p.review_note:'';
    $('publicationAdminReason').value='';
    const images=Array.isArray(p.images)?p.images:[],imageMarkup=image=>{const url=privateImageUrl(image.url);return url?'<figure><img src="'+esc(url)+'" alt="'+esc(image.alt_text||'')+'" loading="lazy"><figcaption><span>'+esc(image.caption||'')+'</span><span>Forrás: '+esc(image.credit||'Nincs megadva')+'</span><span>Alt szöveg: '+esc(image.alt_text||'Nincs megadva')+'</span></figcaption></figure>':'';};
    $('publicationAdminPreview').innerHTML='<p class="publication-admin-eyebrow">'+esc(p.category||'Szakértői tartalom')+'</p><h2>'+esc(p.title||'Cím nélküli kézirat')+'</h2>'+(p.excerpt?'<p class="publication-admin-excerpt">'+esc(p.excerpt)+'</p>':'')+(images[0]?imageMarkup(images[0]):'')+paragraphs(p.body)+images.slice(1).map(imageMarkup).join('');
    const quota=data.quota||{},membership=data.membership||{},payments=Array.isArray(p.payments)?p.payments:Array.isArray(data.payments)?data.payments:[];
    const hasPaid=payments.some(payment=>payment.status==='succeeded'&&payment.environment!=='sandbox')||['paid','published','unpublished'].includes(p.status);
    $('publicationAdminPaidWarning').hidden=!hasPaid;
    const facts=[['Tagság',membership.active===true?'Aktív':'Jelenleg nem aktív'],['Elfogadott változat',p.approved_revision||'Nincs elfogadott változat'],['Fizetés',hasPaid?'Visszaigazolt díjfizetés':'Még nincs éles díjfizetés']];
    if(quota.month)facts.push(['Havi keret',quota.month+': '+(Number(quota.published)||0)+' megjelent; '+(Number(quota.reserved)||0)+' foglalt hely']);
    if(p.published_at)facts.push(['Első közzététel',date(p.published_at)]);
    $('publicationAdminActionFacts').innerHTML='<dl>'+facts.map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl>';
    const button=(name,label,enabled=true)=>'<button type="button" data-publication-action="'+name+'"'+(!enabled?' disabled data-locked="true"':'')+'>'+label+'</button>';
    let actions='';
    if(p.status==='submitted'){actions+=button('approve','Ezt a változatot elfogadom');actions+=button('request_changes','Javítást kérek a szerzőtől');actions+=button('reject','Kézirat elutasítása');}
    if(p.status==='approved'){actions+=button('request_changes','Visszaküldés javításra');actions+=button('reject','Elfogadás visszavonása, elutasítás');}
    if(p.status==='paid'){actions+=button('publish','Kifizetett változat közzététele',p.can_publish===true);actions+='<p>A kifizetett jóváhagyás nem vonható vissza ezen a felületen. Ha a teljesítés akadályba ütközik, egyeztesd a megrendelővel és rendezd külön az elszámolást.</p>';}
    if(p.status==='published')actions+=button('unpublish','Nyilvános megjelenés szüneteltetése',p.can_unpublish===true);
    if(p.status==='unpublished')actions+=button('republish','Korábbi változat újra megjelenítése',p.can_republish===true);
    if(['payment_pending'].includes(p.status))actions+='<p>A fizetés ellenőrzése alatt a változat és a szerkesztőségi döntés zárolt.</p>';
    if(!actions)actions='<p>Ehhez az állapothoz most nem tartozik szerkesztőségi művelet.</p>';
    const publicUrl=safeLink(p.article_url,{article:true});if(p.status==='published'&&publicUrl)actions+='<a href="'+esc(publicUrl)+'" target="_blank" rel="noopener noreferrer">Megjelent cikk megnyitása</a>';
    $('publicationAdminActions').innerHTML=actions;
    $('publicationAdminPaymentsSection').hidden=!payments.length;
    $('publicationAdminPayments').innerHTML=payments.length?'<table class="table"><thead><tr><th scope="col">Fizetés</th><th scope="col">Összeg</th><th scope="col">Állapot</th><th scope="col">Bizonylat</th></tr></thead><tbody>'+payments.map(payment=>'<tr><td>'+esc(date(payment.created_at))+'<small>'+esc(payment.payment_id||payment.id||'')+'</small>'+(payment.environment==='sandbox'?'<small>TESZT</small>':'')+'</td><td>'+esc(money(payment.gross??payment.amount??12700))+'</td><td>'+badge(payment.status)+'</td><td>'+(payment.invoice_number?documentLink(payment.invoice_url,payment.invoice_number):'–')+(payment.credit_note_number?'<small>'+documentLink(payment.credit_note_url,'Jóváírás: '+payment.credit_note_number)+'</small>':payment.invoice_status==='credit_required'?'<small>Jóváíró bizonylat szükséges</small>':'')+'</td></tr>').join('')+'</tbody></table>':'';
    setBusy(state.busy);
  }
  function renderInvoices(){
    $('publicationAdminInvoices').innerHTML=state.invoices.length?state.invoices.map(invoice=>{
      const billing=invoice.billing||{},needsCredit=['credit_required','credited'].includes(invoice.status),credit=needsCredit&&Boolean(invoice.invoice_number);
      const number=(credit?invoice.credit_note_number:invoice.invoice_number)||'',url=(credit?invoice.credit_note_url:invoice.invoice_url)||'';
      const facts=[['Számlázási név',billing.billing_name||billing.name||''],['Adószám',billing.billing_tax_number||billing.tax_number||''],['Cím',[billing.billing_country||billing.country,billing.billing_postal_code||billing.postal_code,billing.billing_city||billing.city,billing.billing_address||billing.address].filter(Boolean).join(', ')],['E-mail',billing.billing_email||billing.email||invoice.email||''],['Tranzakció',invoice.payment_id||''],['Szolgáltatás','Tagi cikkmegjelenés · 1 cikk'],['Összeg','10 000 Ft nettó + 2 700 Ft áfa (27%) = 12 700 Ft'],['Eredeti számla',invoice.invoice_number||'Még nincs rögzítve'],['Számla hivatkozása',invoice.invoice_url||'–'],['Jóváíró bizonylat',invoice.credit_note_number||'Még nincs rögzítve'],['Jóváírás hivatkozása',invoice.credit_note_url||'–']];
      return '<details class="publication-admin-invoice"><summary><strong>'+esc(invoice.publication_title||invoice.title||invoice.listing_name||'Tagi cikkmegjelenés')+'</strong><span>'+esc(money(invoice.gross||12700))+' · '+esc(date(invoice.created_at))+'</span>'+badge(invoice.status||'pending',true)+'</summary><div class="publication-admin-invoice-body"><dl>'+facts.map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl><form data-publication-invoice="'+esc(invoice.id)+'">'+(needsCredit&&!invoice.invoice_number?'<p>Először az eredeti számlát rögzítsd. A jóváíró bizonylat ezután rögzíthető; a jóváírási feladat addig megmarad.</p>':'')+'<label>Bizonylat típusa<select name="status"><option value="issued"'+(!credit?' selected':'')+'>Kiállított számla</option><option value="credited"'+(credit?' selected':'')+(!invoice.invoice_number?' disabled':'')+'>Kiállított jóváíró bizonylat</option></select></label><label>Tényleges bizonylatszám<input name="invoice_number" required maxlength="100" value="'+esc(number)+'"></label><label>Biztonságos letöltési hivatkozás<input name="invoice_url" type="url" required maxlength="2000" placeholder="https://…" value="'+esc(url)+'"></label><button type="submit">Kiállított bizonylat rögzítése</button></form></div></details>';
    }).join(''):'<p>Jelenleg nincs cikkmegjelenéshez tartozó számlázási feladat.</p>';
  }
  async function load({refreshDetail=false}={}){
    if(!state.open||state.busy)return;clearTimeout(state.timer);state.controller?.abort();state.controller=new AbortController();const sequence=++state.sequence;state.loading=true;updatePaging();root.setAttribute('aria-busy','true');
    const params=new URLSearchParams({page:String(state.page),page_size:'25'}),status=$('publicationAdminFilter').value,q=$('publicationAdminSearch').value.trim();if(status)params.set('status',status);if(q)params.set('q',q);
    try{
      const [data,session]=await Promise.all([api('/api/admin/provider-publications?'+params,{signal:state.controller.signal}),api('/api/account/session',{signal:state.controller.signal})]);
      if(!state.open||sequence!==state.sequence)return;state.csrf=session.csrf_token||state.csrf;renderCollection(data);
      if(refreshDetail&&state.selectedId){const detail=await api('/api/admin/provider-publications/'+encodeURIComponent(state.selectedId),{signal:state.controller.signal});if(state.open&&sequence===state.sequence)renderDetail(detail);}
    }catch(error){if(error.name!=='AbortError'&&state.open&&sequence===state.sequence)notice(error.message,true);}
    finally{if(state.open&&sequence===state.sequence){state.loading=false;root.setAttribute('aria-busy',String(state.busy));updatePaging();}}
  }
  async function openDetail(id){
    if(!state.open||state.busy||!UUID.test(String(id)))return;state.controller?.abort();state.controller=new AbortController();const sequence=++state.sequence;state.loading=true;updatePaging();notice('',false,'publicationAdminDetailMessage');
    try{const data=await api('/api/admin/provider-publications/'+encodeURIComponent(id),{signal:state.controller.signal});if(!state.open||sequence!==state.sequence)return;renderDetail(data);$('publicationAdminTitle').focus({preventScroll:true});$('publicationAdminDetail').scrollIntoView({behavior:'smooth',block:'start'});}
    catch(error){if(error.name!=='AbortError'&&state.open&&sequence===state.sequence)notice(error.message,true);}
    finally{if(state.open&&sequence===state.sequence){state.loading=false;updatePaging();}}
  }
  async function action(name){
    const p=state.publication;if(!p||state.busy||!state.csrf||!['approve','request_changes','reject','publish','unpublish','republish'].includes(name))return;
    const reason=$('publicationAdminReason').value.trim(),length=Array.from(reason).length;
    if(length>2000||(['request_changes','reject','unpublish'].includes(name)&&length<10)){notice('Adj meg 10–2 000 karakteres indokot a szerző számára.',true,'publicationAdminDetailMessage');$('publicationAdminReason').focus();return;}
    const confirmations={approve:'Elfogadod az előnézetben látható, '+p.revision+' azonosítójú változatot? A szerző ezután fizethet érte.',publish:'Nyilvánosan közzéteszed a kifizetett, jóváhagyott változatot? Ez külön publikálási művelet.',republish:'Újra nyilvánossá teszed a korábban közzétett változatot? Új díjfizetés nem indul.',unpublish:'Szünetelteted a cikk nyilvános megjelenését? Ez nem indít automatikus visszatérítést.',reject:['paid','published','unpublished'].includes(p.status)?'Elutasítod a már kifizetett kéziratot? Visszatérítés nem indul automatikusan; a pénzügyi rendezést külön kell elvégezni.':'Elutasítod ezt a kéziratváltozatot a megadott indokkal?'};
    if(confirmations[name]&&!window.confirm(confirmations[name]))return;
    setBusy(true);notice('A szerkesztőségi művelet rögzítése…',false,'publicationAdminDetailMessage');
    try{const result=await api('/api/admin/provider-publications/'+encodeURIComponent(p.id)+'/action',{method:'POST',body:{action:name,expected_revision:p.revision,...(reason?{reason}:{})}});if(!state.open)return;renderDetail(result);notice(result.message||'A műveletet rögzítettük.',false,'publicationAdminDetailMessage');}
    catch(error){if(state.open)notice(error.message,true,'publicationAdminDetailMessage');}
    finally{setBusy(false);if(state.open)await load();}
  }
  async function recordInvoice(form){
    if(state.busy||!state.csrf||!form.reportValidity())return;const id=form.dataset.publicationInvoice;if(!UUID.test(String(id)))return;
    const invoice_url=form.elements.invoice_url.value.trim(),url=safeLink(invoice_url);if(!url||!/^https:\/\//i.test(invoice_url)){notice('A bizonylat hivatkozása teljes https:// cím lehet, jelszó nélkül.',true);return;}
    const body={status:form.elements.status.value,invoice_number:form.elements.invoice_number.value.trim(),invoice_url:url};setBusy(true);notice('Bizonylat rögzítése…');
    try{const result=await api('/api/admin/provider-publications/invoices/'+encodeURIComponent(id),{method:'POST',body});if(state.open)notice(result.message||'A kiállított bizonylat adatait rögzítettük.');}
    catch(error){if(state.open)notice(error.message,true);}
    finally{setBusy(false);if(state.open)await load({refreshDetail:true});}
  }
  function open(){state.open=true;if(!$('publicationAdminRefresh'))build();void load({refreshDetail:true});}
  function close(){state.open=false;state.controller?.abort();state.sequence++;state.loading=false;clearTimeout(state.timer);}
  function reset(){close();state.csrf='';state.busy=false;state.data=null;state.publication=null;state.selectedId='';state.invoices=[];state.page=1;state.pages=1;root.innerHTML='';root.removeAttribute('aria-busy');}
  window.MentalPublicationsAdmin={open,close,reset,reload:load};
})();
