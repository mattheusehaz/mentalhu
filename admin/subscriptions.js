(() => {
  'use strict';
  const root=document.getElementById('subscriptionsView');
  if(!root)return;
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const $=id=>document.getElementById(id);
  const state={open:false,controller:null,generation:0,data:null,csrf:'',busy:false};
  const fmt=new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const date=v=>v&&Number.isFinite(new Date(v).getTime())?fmt.format(new Date(v)):'–';
  const money=v=>new Intl.NumberFormat('hu-HU',{style:'currency',currency:'HUF',maximumFractionDigits:0}).format(Number(v)||0);
  const labels={active:'Aktív',pending:'Fizetésre vár',past_due:'Lejárt / sikertelen megújulás',cancelled:'Lemondva',requires_action:'Új jóváhagyás szükséges',succeeded:'Sikeres',failed:'Sikertelen',expired:'Lejárt',uncertain:'Ellenőrzés alatt',manual_review:'Kézi ellenőrzés szükséges',refunded:'Visszatérítve',created:'Előkészítés alatt',issued:'Számla kiállítva',credited:'Jóváíró bizonylat rögzítve',credit_required:'Jóváíró bizonylat szükséges',pending_invoice:'Számlázásra vár'};
  const badge=value=>'<span class="billing-admin-badge" data-state="'+esc(value)+'">'+esc(labels[value]||value||'–')+'</span>';
  function notice(text,error=false){const el=$('billingAdminMessage');if(!el)return;el.textContent=text;el.className='msg'+(error?' error':'');el.setAttribute('role',error?'alert':'status');}
  function build(){
    root.innerHTML='<header class="billing-admin-heading"><div><h2>Szolgáltatói előfizetések</h2><p>Havi 5 000 Ft + áfa · bruttó 6 350 Ft / adatlap. A korábbi nyilvános adatlapok 2028 végéig díjmentesek.</p></div><button id="billingAdminRefresh" type="button">Frissítés</button></header><p id="billingAdminMessage" class="msg" role="status" aria-live="polite"></p><div id="billingAdminReadiness" class="billing-admin-readiness"></div><div id="billingAdminCounts" class="billing-admin-counts"></div><section class="card billing-admin-section"><h3>Előfizetések és kedvezmények</h3><label class="billing-admin-filter" for="billingAdminSearch">Keresés a betöltött sorok között<input id="billingAdminSearch" type="search" placeholder="Név, e-mail-cím vagy adatlapazonosító"></label><div id="billingAdminSubscriptions" class="billing-admin-table-wrap"></div></section><section class="card billing-admin-section"><h3>Számlázási feladatok</h3><p>A Barion a fizetést kezeli. Az itt megjelenő feladatokhoz a számlát a vállalkozás számlázójában kell kiállítani, majd a tényleges számlaszámot itt rögzíteni. A rögzítés önmagában nem készít és nem küld ki számlát.</p><div id="billingAdminInvoices" class="billing-admin-invoices"></div></section><section class="card billing-admin-section"><h3>Legutóbbi fizetések</h3><div id="billingAdminPayments" class="billing-admin-table-wrap"></div></section><section class="card billing-admin-section"><h3>Meglévő adatlap hozzárendelése fiókhoz</h3><p>Az importált, díjmentes vagy adminisztrátorként létrehozott adatlapot ellenőrzött tulajdonosi igény alapján rendeld a megerősített fiókhoz. Az e-mail-cím egyezése önmagában nem igazolja a tulajdonjogot. A hozzárendelés nem hoz létre új díjmentességet.</p><form id="billingAdminLinkForm" class="billing-admin-link-form"><label for="billingAdminListingId">Adatlap azonosítója<input id="billingAdminListingId" name="listing_id" inputmode="numeric" pattern="[1-9][0-9]{0,18}" maxlength="19" required></label><label for="billingAdminAccountEmail">A fiók megerősített e-mail-címe<input id="billingAdminAccountEmail" name="account_email" type="email" maxlength="254" required></label><button type="submit">Ellenőrzött tulajdonos hozzárendelése</button></form></section>';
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
    const rows=(state.data.items||[]).filter(r=>!q||[r.listing_name,r.email,r.listing_id,r.account_id].join(' ').toLocaleLowerCase('hu').includes(q));
    $('billingAdminSubscriptions').innerHTML=rows.length?'<table class="table"><thead><tr><th scope="col">Adatlap és fiók</th><th scope="col">Állapot</th><th scope="col">Jogosultság</th><th scope="col">Következő terhelés</th></tr></thead><tbody>'+rows.map(r=>'<tr><td><strong>'+esc(r.listing_name||'Adatlap #'+r.listing_id)+'</strong><small>Adatlap: '+esc(r.listing_id)+' · fiók: '+esc(r.account_id||'még nincs hozzárendelve')+'</small><small>'+esc(r.email||'')+'</small></td><td>'+badge(r.status||(r.free_until?'Díjmentes':'Nincs előfizetés'))+'<small>'+esc(r.environment==='sandbox'?'TESZT':r.auto_renew?'Automatikus megújulás':'Nincs automatikus megújulás')+'</small></td><td>'+(r.free_until?'Díjmentes: '+esc(date(r.free_until))+'<br>':'')+(r.paid_until?'Kifizetve: '+esc(date(r.paid_until)):'')+'</td><td>'+esc(r.auto_renew?date(r.next_payment_at):'–')+'</td></tr>').join('')+'</tbody></table>':'<p>Nincs a keresésnek megfelelő adatlap.</p>';
  }
  function renderInvoices(invoices){
    $('billingAdminInvoices').innerHTML=invoices.length?invoices.map(invoice=>{
      const billing=invoice.billing||{},name=billing.billing_name||billing.name||'';
      const needsCredit=['credit_required','credited'].includes(invoice.status);
      const credit=needsCredit&&Boolean(invoice.invoice_number);
      const documentNumber=credit?(invoice.credit_note_number||''):(invoice.invoice_number||'');
      const documentUrl=credit?(invoice.credit_note_url||''):(invoice.invoice_url||'');
      const address=[billing.billing_country||billing.country,billing.billing_postal_code||billing.postal_code,billing.billing_city||billing.city,billing.billing_address||billing.address].filter(Boolean).join(', ');
      return '<details class="billing-admin-invoice"><summary><strong>'+esc(invoice.listing_name||'Szolgáltatói előfizetés')+'</strong><span>'+esc(money(invoice.gross||6350))+' · '+esc(date(invoice.created_at))+'</span>'+badge(invoice.status||'pending_invoice')+'</summary><div class="billing-admin-invoice-body"><dl><div><dt>Számlázási név</dt><dd>'+esc(name)+'</dd></div><div><dt>Adószám</dt><dd>'+esc(billing.billing_tax_number||billing.tax_number||'–')+'</dd></div><div><dt>Cím</dt><dd>'+esc(address)+'</dd></div><div><dt>E-mail</dt><dd>'+esc(invoice.email||billing.billing_email||billing.email||'–')+'</dd></div><div><dt>Tranzakció</dt><dd>'+esc(invoice.payment_id||'')+'</dd></div><div><dt>Szolgáltatás</dt><dd>MENTÁL.hu szolgáltatói megjelenés · 1 hónap</dd></div><div><dt>Összeg</dt><dd>5 000 Ft nettó + 1 350 Ft áfa (27%) = 6 350 Ft</dd></div><div><dt>Eredeti számla</dt><dd>'+esc(invoice.invoice_number||'Még nincs rögzítve')+'</dd></div><div><dt>Számla hivatkozása</dt><dd>'+esc(invoice.invoice_url||'–')+'</dd></div><div><dt>Jóváíró bizonylat</dt><dd>'+esc(invoice.credit_note_number||'Még nincs rögzítve')+'</dd></div><div><dt>Jóváírás hivatkozása</dt><dd>'+esc(invoice.credit_note_url||'–')+'</dd></div></dl><form data-invoice-id="'+esc(invoice.id)+'" class="billing-admin-invoice-form">'+(needsCredit&&!invoice.invoice_number?'<p>Először az eredeti számla számát és letöltési hivatkozását rögzítsd. A jóváíró bizonylat ezután rögzíthető; a jóváírási feladat addig megmarad.</p>':'')+'<label>Bizonylat típusa<select name="status"><option value="issued"'+(!credit?' selected':'')+'>Kiállított számla</option><option value="credited"'+(credit?' selected':'')+(!invoice.invoice_number?' disabled':'')+'>Kiállított jóváíró bizonylat</option></select></label><label>Tényleges bizonylatszám<input name="invoice_number" required maxlength="100" value="'+esc(documentNumber)+'"></label><label>Biztonságos letöltési hivatkozás<input name="invoice_url" type="url" required maxlength="2000" placeholder="https://…" value="'+esc(documentUrl)+'"></label><button type="submit">Kiállított bizonylat rögzítése</button></form></div></details>';
    }).join(''):'<p>Jelenleg nincs számlázási feladat.</p>';
  }
  function render(data){
    state.data=data;
    const config=data.configuration||{},c=data.counts||{};
    $('billingAdminReadiness').innerHTML='<strong>'+(data.ready?'A fizetési kapcsolódás működésre kész.':'A fizetések még nem indíthatók.')+'</strong><p>Környezet: '+esc(data.environment==='production'?'éles':'teszt')+'. '+(config.payments_enabled?'Fizetési indítás engedélyezett. ':'Fizetési indítás kikapcsolva. ')+(config.recurring_enabled?'Ismétlődő fizetés engedélyezett. ':'Ismétlődő fizetés kikapcsolva. ')+(config.credentials_present?'A kereskedői hitelesítési adatok rendelkezésre állnak. ':'A kereskedői hitelesítési adatok hiányoznak vagy hiányosak. ')+(config.pixel_configured?'A Barion Pixel azonosítója be van állítva.':'A Barion Pixel azonosítója hiányzik vagy hibás.')+'</p>';
    const stats=[['Aktív előfizetés',c.active],['Díjmentes adatlap',c.free],['Előfizetésre vár',c.needs_payment],['Számlázási feladat',c.pending_invoices],['Ellenőrzendő fizetés',c.manual_review]];
    $('billingAdminCounts').innerHTML=stats.map(([label,value])=>'<div><strong>'+new Intl.NumberFormat('hu-HU').format(Number(value)||0)+'</strong><span>'+esc(label)+'</span></div>').join('');
    renderSubscriptions();renderInvoices(Array.isArray(data.invoices)?data.invoices:[]);
    const payments=Array.isArray(data.payments)?data.payments:[];
    $('billingAdminPayments').innerHTML=payments.length?'<table class="table"><thead><tr><th scope="col">Fizetés</th><th scope="col">Adatlap</th><th scope="col">Összeg</th><th scope="col">Állapot</th></tr></thead><tbody>'+payments.map(p=>'<tr><td>'+esc(date(p.created_at))+'<small>'+esc(p.payment_id||p.barion_payment_id||p.id||'')+'</small></td><td>'+esc(p.listing_name||p.listing_id||'–')+(p.environment==='sandbox'?'<small>TESZT</small>':'')+'</td><td>'+esc(money(p.gross||p.amount||6350))+'</td><td>'+badge(p.status)+(p.failure_code?'<small>'+esc(p.failure_code)+'</small>':'')+'</td></tr>').join('')+'</tbody></table>':'<p>Még nincs fizetés.</p>';
  }
  async function load(){
    if(!state.open||state.busy)return;
    state.controller?.abort();state.controller=new AbortController();const generation=++state.generation;
    root.setAttribute('aria-busy','true');$('billingAdminRefresh').disabled=true;
    try{
      const [data,session]=await Promise.all([api('/api/admin/provider-subscriptions',{signal:state.controller.signal}),api('/api/account/session',{signal:state.controller.signal})]);
      if(!state.open||generation!==state.generation)return;
      if(session.csrf_token)state.csrf=session.csrf_token;
      render(data);
    }catch(error){if(error.name!=='AbortError'&&state.open)notice(error.message,true);}
    finally{if(state.open&&generation===state.generation){root.setAttribute('aria-busy','false');$('billingAdminRefresh').disabled=false;}}
  }
  async function mutate(url,body,message){
    if(state.busy||!state.csrf){notice('Frissítsd az oldalt a művelet folytatásához.',true);return;}
    state.busy=true;root.querySelectorAll('button').forEach(button=>button.disabled=true);notice('Mentés…');
    try{const result=await api(url,{method:'POST',body});notice(result.message||message);}
    catch(error){notice(error.message,true);}
    finally{state.busy=false;if(state.open){root.querySelectorAll('button').forEach(button=>button.disabled=false);await load();}}
  }
  function open(){state.open=true;if(!$('billingAdminRefresh'))build();void load();}
  function reset(){state.open=false;state.controller?.abort();state.generation++;state.data=null;state.csrf='';state.busy=false;root.innerHTML='';root.removeAttribute('aria-busy');}
  window.MentalSubscriptionsAdmin={open,reset,reload:load};
  window.MENTAL_SUBSCRIPTIONS={initialize:open,reset,reload:load};
})();
