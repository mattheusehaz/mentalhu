(() => {
  'use strict';
  const root=document.getElementById('subscriptionsView');
  if(!root)return;
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const $=id=>document.getElementById(id);
  const state={open:false,controller:null,generation:0,data:null,csrf:'',busy:false,invoicing:null,reviewToken:'',reviewedAt:0};
  const fmt=new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const date=v=>v&&Number.isFinite(new Date(v).getTime())?fmt.format(new Date(v)):'–';
  const money=v=>new Intl.NumberFormat('hu-HU',{style:'currency',currency:'HUF',maximumFractionDigits:0}).format(Number(v)||0);
  const labels={active:'Aktív',pending:'Fizetésre vár',past_due:'Lejárt / sikertelen megújulás',cancelled:'Lemondva',requires_action:'Új jóváhagyás szükséges',succeeded:'Sikeres',failed:'Sikertelen',expired:'Lejárt',uncertain:'Ellenőrzés alatt',manual_review:'Kézi ellenőrzés szükséges',refunded:'Visszatérítve',created:'Előkészítés alatt',issued:'Számla kiállítva',credited:'Jóváíró bizonylat rögzítve',credit_required:'Jóváíró bizonylat szükséges',pending_invoice:'Számlázásra vár'};
  const badge=value=>'<span class="billing-admin-badge" data-state="'+esc(value)+'">'+esc(labels[value]||value||'–')+'</span>';
  function notice(text,error=false){const el=$('billingAdminMessage');if(!el)return;el.textContent=text;el.className='msg'+(error?' error':'');el.setAttribute('role',error?'alert':'status');}
  function renderInvoicing(){const box=$('billingAdminInvoicing');if(box)box.innerHTML=window.MentalInvoiceUI?window.MentalInvoiceUI.connectionPanel(state.invoicing,{reviewed:Boolean(state.reviewToken)&&Date.now()-state.reviewedAt<600000,busy:state.busy}):'<p>Frissítsd az oldalt a számlázókapcsolat megjelenítéséhez.</p>';}
  function build(){
    root.innerHTML='<header class="billing-admin-heading"><div><h2>Szolgáltatói előfizetések</h2><p>Havi 5 000 Ft + áfa · bruttó 6 350 Ft / adatlap. A korábbi nyilvános adatlapok 2028 végéig díjmentesek.</p></div><button id="billingAdminRefresh" type="button">Frissítés</button></header><p id="billingAdminMessage" class="msg" role="status" aria-live="polite"></p><div id="billingAdminReadiness" class="billing-admin-readiness"></div><div id="billingAdminInvoicing"></div><div id="billingAdminCounts" class="billing-admin-counts"></div><section class="card billing-admin-section"><h3>Előfizetések és kedvezmények</h3><label class="billing-admin-filter" for="billingAdminSearch">Keresés a betöltött sorok között<input id="billingAdminSearch" type="search" placeholder="Név, e-mail-cím vagy adatlapazonosító"></label><div id="billingAdminSubscriptions" class="billing-admin-table-wrap"></div></section><section class="card billing-admin-section"><h3>Számlázási feladatok</h3><p>A Barion a fizetést kezeli. A támogatott tagsági díjakhoz az aktivált eCÉG-kapcsolat készít számlát; az eredmény és a NAV-adatszolgáltatás külön követhető. A kézzel kiállított eredeti és jóváíró bizonylatok rögzítése az alábbi feladatoknál érhető el.</p><div id="billingAdminInvoices" class="billing-admin-invoices"></div></section><section class="card billing-admin-section"><h3>Legutóbbi fizetések</h3><div id="billingAdminPayments" class="billing-admin-table-wrap"></div></section><section class="card billing-admin-section"><h3>Meglévő adatlap hozzárendelése fiókhoz</h3><p>Az importált, díjmentes vagy adminisztrátorként létrehozott adatlapot ellenőrzött tulajdonosi igény alapján rendeld a megerősített fiókhoz. Az e-mail-cím egyezése önmagában nem igazolja a tulajdonjogot. A hozzárendelés nem hoz létre új díjmentességet.</p><form id="billingAdminLinkForm" class="billing-admin-link-form"><label for="billingAdminListingId">Adatlap azonosítója<input id="billingAdminListingId" name="listing_id" inputmode="numeric" pattern="[1-9][0-9]{0,18}" maxlength="19" required></label><label for="billingAdminAccountEmail">A fiók megerősített e-mail-címe<input id="billingAdminAccountEmail" name="account_email" type="email" maxlength="254" required></label><button type="submit">Ellenőrzött tulajdonos hozzárendelése</button></form></section>';
    $('billingAdminRefresh').addEventListener('click',()=>void load());
    $('billingAdminSearch').addEventListener('input',renderSubscriptions);
    $('billingAdminLinkForm').addEventListener('submit',async e=>{
      e.preventDefault();const form=e.currentTarget;
      if(state.busy||!form.reportValidity())return;
      await mutate('/api/admin/provider-subscriptions/link-listing',{listing_id:form.elements.listing_id.value.trim(),account_email:form.elements.account_email.value.trim()},'A meglévő adatlapot a megerősített fiókhoz rendeltük.');
    });
    $('billingAdminInvoices').addEventListener('submit',async e=>{
      const form=e.target.closest('form[data-invoice-id]');if(!form)return;e.preventDefault();
      if(state.busy||!form.reportValidity())return;
      const invoiceId=form.dataset.invoiceId;
      if(!/^[a-zA-Z0-9-]{1,60}$/.test(invoiceId))return;
      const invoice_url=form.elements.invoice_url.value.trim();
      if(invoice_url){try{const u=new URL(invoice_url);if(u.protocol!=='https:'||u.username||u.password)throw new Error();}catch{notice('A számla hivatkozása teljes https:// cím lehet, jelszó nélkül.',true);return;}}
      await mutate('/api/admin/provider-subscriptions/invoices/'+encodeURIComponent(invoiceId),{status:form.elements.status.value,invoice_number:form.elements.invoice_number.value.trim(),invoice_url},'A kiállított bizonylat adatait rögzítettük.');
    });
    $('billingAdminInvoices').addEventListener('change',e=>{
      const select=e.target;if(!select.matches('select[name="status"]'))return;
      const form=select.closest('form[data-invoice-id]');if(!form)return;
      const invoice=(state.data?.invoices||[]).find(row=>String(row.id)===form.dataset.invoiceId);if(!invoice)return;
      const credit=select.value==='credited';
      form.elements.invoice_number.value=(credit?invoice.credit_note_number:invoice.invoice_number)||'';
      form.elements.invoice_url.value=(credit?invoice.credit_note_url:invoice.invoice_url)||'';
    });
  }
  async function api(url,{method='GET',body,signal}={}){
    const response=await fetch(url,{method,credentials:'same-origin',cache:'no-store',referrerPolicy:'same-origin',signal,headers:{Accept:'application/json',...(method==='GET'?{}:{'Content-Type':'application/json','X-Account-CSRF':state.csrf})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    let data;try{data=await response.json();}catch{throw new Error('Az előfizetési nyilvántartás most nem érhető el.');}
    if(response.status===401){reset();if(typeof window.showLogin==='function')window.showLogin();throw new Error('A munkamenet lejárt. Jelentkezz be újra.');}
    if(!response.ok)throw new Error(data.error||'A művelet nem sikerült.');
    if(data.csrf_token)state.csrf=data.csrf_token;
    return data;
  }
  function renderSubscriptions(){
    if(!state.data)return;
    const q=($('billingAdminSearch')?.value||'').trim().toLocaleLowerCase('hu');
    const launch=state.data.offer?.active===true;
    const effectiveFreeUntil=row=>launch&&(!row.free_until||new Date(row.free_until)<new Date(state.data.offer.free_until))?state.data.offer.free_until:row.free_until;
    const rows=(state.data.items||[]).filter(r=>!q||[r.listing_name,r.email,r.listing_id,r.account_id].join(' ').toLocaleLowerCase('hu').includes(q));
    $('billingAdminSubscriptions').innerHTML=rows.length?'<table class="table"><thead><tr><th scope="col">Adatlap és fiók</th><th scope="col">Állapot</th><th scope="col">Jogosultság</th><th scope="col">Következő terhelés</th></tr></thead><tbody>'+rows.map(r=>'<tr><td><strong>'+esc(r.listing_name||'Adatlap #'+r.listing_id)+'</strong><small>Adatlap: '+esc(r.listing_id)+' · fiók: '+esc(r.account_id||'még nincs hozzárendelve')+'</small><small>'+esc(r.email||'')+'</small></td><td>'+badge(r.status||(effectiveFreeUntil(r)?'Díjmentes':'Nincs előfizetés'))+'<small>'+esc(launch?'Díjmentes időszak; folytatás külön aktiválással':r.environment==='sandbox'?'TESZT':r.auto_renew?'Automatikus megújulás':'Nincs automatikus megújulás')+'</small></td><td>'+(effectiveFreeUntil(r)?'Díjmentes: '+esc(date(new Date(new Date(effectiveFreeUntil(r)).getTime()-1)))+' időpontig<br>':'')+(r.paid_until?'Kifizetve: '+esc(date(r.paid_until)):'')+'</td><td>'+esc(launch?'A díjmentes időszakban nincs új terhelés':r.auto_renew?date(r.next_payment_at):'–')+'</td></tr>').join('')+'</tbody></table>':'<p>Nincs a keresésnek megfelelő adatlap.</p>';
  }
  function renderInvoices(invoices){
    const ui=window.MentalInvoiceUI;
    $('billingAdminInvoices').innerHTML=invoices.length?invoices.map(invoice=>{
      const billing=invoice.billing||{},name=billing.billing_name||billing.name||'';
      const address=[billing.billing_country||billing.country,billing.billing_postal_code||billing.postal_code,billing.billing_city||billing.city,billing.billing_address||billing.address].filter(Boolean).join(', ');
      const facts=[['Számlázási név',name],['Adószám',billing.billing_tax_number||billing.tax_number||'–'],['Cím',address],['E-mail',invoice.email||billing.billing_email||billing.email||'–'],['Tranzakció',invoice.payment_id||''],['Szolgáltatás','MENTÁL.hu szolgáltatói megjelenés · 1 hónap'],['Összeg','5 000 Ft nettó + 1 350 Ft áfa (27%) = 6 350 Ft'],['Eredeti számla',invoice.invoice_number||'Még nincs kiállított számla'],['Jóváíró bizonylat',invoice.credit_note_number||'Még nincs rögzítve']];
      const statusNames={pending:'Számlázásra vár',pending_invoice:'Számlázásra vár',issued:'Számla kiállítva',credit_required:'Jóváíró bizonylat szükséges',credited:'Jóváíró bizonylat rögzítve'};
      const manual=ui?ui.manualForm(invoice):'<p>Frissítsd az oldalt a számlázási műveletek megjelenítéséhez.</p>';
      const documents=ui?ui.paymentCell({...invoice,invoice_status:invoice.status},{admin:true}):esc(invoice.invoice_number||'');
      return '<details class="billing-admin-invoice"><summary><strong>'+esc(invoice.listing_name||'Szolgáltatói előfizetés')+'</strong><span>'+esc(money(invoice.gross||6350))+' · '+esc(date(invoice.created_at))+'</span><span class="billing-admin-badge" data-state="'+esc(invoice.status)+'">'+esc(statusNames[invoice.status]||'Számlázási feladat')+'</span></summary>'+(ui?ui.adminInvoiceState(invoice):'')+'<div class="billing-admin-invoice-body'+(!manual?' invoice-ui-recorded':'')+'"><div><dl>'+facts.map(([label,value])=>'<div><dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl><div class="invoice-ui-existing">'+documents+'</div></div>'+manual+'</div></details>';
    }).join(''):'<p>Jelenleg nincs számlázási feladat.</p>';
  }
  function render(data){
    state.data=data;
    const config=data.configuration||{},c=data.counts||{};
    $('billingAdminReadiness').innerHTML=(data.offer?.active===true?'<strong>2027. március 31. napjának végéig minden megjelenés díjmentes.</strong><p>A megjelenéshez bankkártya és új terhelés nem szükséges. A 2028 végéig járó korábbi díjmentesség megmarad. A fizetős folytatáshoz külön tulajdonosi aktiválás kell.</p>':'')+'<strong>'+(data.ready?'A fizetési kapcsolódás működésre kész.':'A fizetések még nem indíthatók.')+'</strong><p>Környezet: '+esc(data.environment==='production'?'éles':'teszt')+'. '+(config.payments_enabled?'Fizetési indítás engedélyezett. ':'Fizetési indítás kikapcsolva. ')+(config.recurring_enabled?'Ismétlődő fizetés engedélyezett. ':'Ismétlődő fizetés kikapcsolva. ')+(config.credentials_present?'A kereskedői hitelesítési adatok rendelkezésre állnak. ':'A kereskedői hitelesítési adatok hiányoznak vagy hiányosak. ')+(config.pixel_configured?'A Barion Pixel azonosítója be van állítva.':'A Barion Pixel azonosítója hiányzik vagy hibás.')+'</p>';
    const stats=[['Aktív előfizetés',c.active],['Díjmentes adatlap',c.free],['Előfizetésre vár',c.needs_payment],['Számlázási feladat',c.pending_invoices],['Ellenőrzendő fizetés',c.manual_review]];
    $('billingAdminCounts').innerHTML=stats.map(([label,value])=>'<div><strong>'+new Intl.NumberFormat('hu-HU').format(Number(value)||0)+'</strong><span>'+esc(label)+'</span></div>').join('');
    renderSubscriptions();renderInvoices(Array.isArray(data.invoices)?data.invoices:[]);
    const payments=Array.isArray(data.payments)?data.payments:[];
    $('billingAdminPayments').innerHTML=payments.length?'<table class="table"><thead><tr><th scope="col">Fizetés</th><th scope="col">Adatlap</th><th scope="col">Összeg</th><th scope="col">Állapot</th><th scope="col">Számla</th></tr></thead><tbody>'+payments.map(p=>'<tr><td>'+esc(date(p.created_at))+'<small>'+esc(p.payment_id||p.barion_payment_id||p.id||'')+'</small></td><td>'+esc(p.listing_name||p.listing_id||'–')+(p.environment==='sandbox'?'<small>TESZT</small>':'')+'</td><td>'+esc(money(p.gross||p.amount||6350))+'</td><td>'+badge(p.status)+(p.failure_code?'<small>'+esc(p.failure_code)+'</small>':'')+'</td><td>'+(window.MentalInvoiceUI?window.MentalInvoiceUI.paymentCell(p,{admin:true}):esc(p.invoice_number||'–'))+'</td></tr>').join('')+'</tbody></table>':'<p>Még nincs fizetés.</p>';
  }
  async function load(){
    if(!state.open||state.busy)return;
    state.controller?.abort();state.controller=new AbortController();const generation=++state.generation;
    root.setAttribute('aria-busy','true');$('billingAdminRefresh').disabled=true;
    try{
      const [data,session,invoicing]=await Promise.all([api('/api/admin/provider-subscriptions',{signal:state.controller.signal}),api('/api/account/session',{signal:state.controller.signal}),api('/api/admin/provider-invoicing',{signal:state.controller.signal}).catch(error=>{if(error.name==='AbortError')throw error;return {unavailable:true};})]);
      if(!state.open||generation!==state.generation)return;
      if(session.csrf_token)state.csrf=session.csrf_token;
      state.invoicing=invoicing;state.reviewToken='';state.reviewedAt=0;
      render(data);
      renderInvoicing();
    }catch(error){if(error.name!=='AbortError'&&state.open)notice(error.message,true);}
    finally{if(state.open&&generation===state.generation){root.setAttribute('aria-busy','false');$('billingAdminRefresh').disabled=false;}}
  }
  async function mutate(url,body,message){
    if(state.busy||!state.csrf){notice('Frissítsd az oldalt a művelet folytatásához.',true);return;}
    state.busy=true;root.querySelectorAll('button').forEach(button=>button.disabled=true);notice('Mentés…');
    try{const result=await api(url,{method:'POST',body});notice(result.message||message);}
    catch(error){notice(error.message,true);}
    finally{state.busy=false;if(state.open){root.querySelectorAll('button').forEach(button=>button.disabled=button.dataset.locked==='true');await load();}}
  }
  async function invoicingAction(button){
    if(state.busy||!state.csrf)return;
    const action=button.dataset.invoicingAction||button.dataset.invoiceAction;
    const isJob=Boolean(button.dataset.invoiceAction),jobId=button.dataset.invoiceJob||'';
    if(isJob&&!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(jobId))return;
    if(!(isJob?['refresh','retry','accept']:['check','activate','deactivate']).includes(action))return;
    let acceptReason='';
    if(action==='accept'){
      const reason=window.prompt('Ellenőrizd a már elkészült számla PDF-jén a kiállítót, vevőt, tételeket és összeget. Írd le az ellenőrzés eredményét (10–2 000 karakter):');if(reason===null)return;acceptReason=reason.trim();
      if(Array.from(acceptReason).length<10||Array.from(acceptReason).length>2000){notice('Az ellenőrzéshez 10–2 000 karakteres indoklás szükséges.',true);return;}
      if(!window.confirm('A már meglévő, ellenőrzött számlát ehhez a fizetéshez kapcsolod? Elfogadás után a megrendelő eléri a bizonylatot. Új számla nem készül.'))return;
    }
    if(action==='activate'){
      const reviewed=Boolean(state.reviewToken)&&Date.now()-state.reviewedAt<600000;
      if(!window.MentalInvoiceUI?.connectionCanActivate(state.invoicing,{reviewed})){notice('Az aktiváláshoz ellenőrizd újra az éles, véglegesítő számlázókapcsolatot.',true);renderInvoicing();return;}
      if(!window.confirm('Engedélyezed a támogatott havi tagsági díjak automatikus számlázását a most ellenőrzött Technokrats Kft. eCÉG-kapcsolaton?'))return;
    }
    if(action==='deactivate'&&!window.confirm('Leállítod az új automatikus számlabeküldéseket? A már kiállított számlák megmaradnak.'))return;
    const suffix=isJob?'/jobs/'+encodeURIComponent(jobId)+'/'+action:action==='check'?'/connection/check':'/'+action;
    state.busy=true;root.querySelectorAll('button').forEach(node=>node.disabled=true);notice(action==='check'?'A számlázókapcsolat ellenőrzése…':'A számlázási művelet feldolgozása…');
    try{
      const result=await api('/api/admin/provider-invoicing'+suffix,{method:'POST',body:action==='activate'?{review_token:state.reviewToken}:action==='accept'?{confirmed:true,reason:acceptReason}:{}});
      if(!state.open)return;
      if(action==='check'){state.invoicing={...(state.invoicing||{}),configuration:result.configuration};state.reviewToken=typeof result.review_token==='string'?result.review_token:'';state.reviewedAt=Date.now();notice(state.reviewToken?'A kapcsolat ellenőrizve. Nézd át a kiállítót, a cégazonosítót és a módot az aktiválás előtt.':'Az ellenőrzés elkészült; a kapcsolat jelenlegi beállításaival még nem aktiválható.');}
      else notice(action==='activate'?'Az automatikus tagsági számlázást engedélyeztük.':action==='deactivate'?'Az új automatikus számlabeküldéseket leállítottuk.':'A számlázási feladat állapotát frissítettük.');
    }catch(error){if(state.open){if(action==='check'){state.reviewToken='';state.reviewedAt=0;if(state.invoicing?.configuration)state.invoicing={...state.invoicing,configuration:{...state.invoicing.configuration,identity_verified:false}};}notice(error.message,true);}}
    finally{state.busy=false;if(state.open){root.querySelectorAll('button').forEach(node=>node.disabled=node.dataset.locked==='true');if(action==='check')renderInvoicing();else await load();}}
  }
  async function linkInvoice(form){
    if(state.busy||!state.csrf||!form.reportValidity())return;
    const jobId=form.dataset.invoiceLinkJob,provider_invoice_id=form.elements.provider_invoice_id.value.trim(),reason=form.elements.reason.value.trim();
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(jobId)||!/^[A-Za-z0-9_-]{32}$/.test(provider_invoice_id))return;
    if(Array.from(reason).length<10||Array.from(reason).length>2000){notice('Az egyeztetéshez 10–2 000 karakteres indoklás szükséges.',true);return;}
    await mutate('/api/admin/provider-invoicing/jobs/'+encodeURIComponent(jobId)+'/link',{provider_invoice_id,reason},'A meglévő bizonylatot ellenőriztük. Nézd át a PDF-et, majd külön fogadd el az összerendelést.');
  }
  function open(){state.open=true;if(!$('billingAdminRefresh'))build();void load();}
  function reset(){state.open=false;state.controller?.abort();state.generation++;state.data=null;state.csrf='';state.busy=false;state.invoicing=null;state.reviewToken='';state.reviewedAt=0;root.innerHTML='';root.removeAttribute('aria-busy');}
  root.addEventListener('click',event=>{const button=event.target.closest('[data-invoicing-action],[data-invoice-action]');if(button&&!button.disabled)void invoicingAction(button);});
  root.addEventListener('submit',event=>{const form=event.target.closest('form[data-invoice-link-job]');if(form){event.preventDefault();void linkInvoice(form);}});
  window.MentalSubscriptionsAdmin={open,reset,reload:load};
  window.MENTAL_SUBSCRIPTIONS={initialize:open,reset,reload:load};
})();
