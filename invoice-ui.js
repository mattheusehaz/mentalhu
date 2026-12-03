/* Shared invoice display. This module never sends a request or creates an invoice. */
(() => {
  'use strict';
  const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const automationNames={queued:'Automatikus számlázásra vár',sending:'Beküldés folyamatban',uncertain:'A beküldés eredménye ellenőrzésre vár',draft:'eCÉG-számlatervezet',issued:'Számla kiállítva',manual_attention:'Kézi ellenőrzés szükséges',blocked:'Az automatikus számlázás blokkolva',manual:'Kézi számlázás',failed:'A beküldés nem sikerült'};
  const ownerNames={queued:'Számla előkészítés alatt',sending:'Számla előkészítés alatt',uncertain:'Számlázási egyeztetés folyamatban',draft:'Számla előkészítés alatt',manual_attention:'Számlázási egyeztetés folyamatban',blocked:'Számlázási egyeztetés folyamatban',manual:'Számla kiállításra vár',failed:'Számlázási egyeztetés folyamatban',issued:'Számla kiállítva'};
  const navNames={QUEUED:'Beküldésre vár',SENDING:'Beküldés folyamatban',PENDING:'Feldolgozás alatt',DONE:'A NAV elfogadta',REJECTED:'A NAV elutasította – egyeztetés szükséges',UNKNOWN:'A NAV eredménye nem egyértelmű'};
  const reasonNames={PUBLICATION_ADVANCE_UNSUPPORTED:'Előleg/végszámla kézi rendezése szükséges. A cikkmegjelenés előre fizetett díjához az eCÉG API nem készít előleg- vagy végszámlát.',ECEG_NOT_CONFIGURED:'Az eCÉG-kapcsolat még nincs beállítva.',ECEG_DISABLED:'Az automatikus számlázás ki van kapcsolva.',CONNECTION_CHANGED:'A kapcsolat megváltozott. A korábbi számla megfeleltetését az új beküldés előtt ellenőrizni kell.',ECEG_CONNECTION_CHANGED:'Az eCÉG-kapcsolat megváltozott. A korábban beküldött számlakérelmet és a hozzá tartozó bizonylatot kézzel kell egyeztetni.',MERCHANT_CONFIGURATION_CHANGED:'A számlázási kapcsolat megváltozott. A korábbi beküldés kézi ellenőrzést igényel.',INVOICE_OPERATOR_REVIEW:'A megrendelés korábbi üzemeltetőhöz tartozik; a számlakibocsátó kézi egyeztetést igényel.',INVOICE_MIDNIGHT_REVIEW:'A beküldés átlépte a budapesti naptári nap határát; a keltezés és a teljesítési dátum kézi ellenőrzése szükséges.'};
  const auto=row=>row?.automation&&typeof row.automation==='object'?row.automation:null;
  const legacyStatus=row=>row?.invoice_status||row?.status||'';
  const currentOrigin=()=>typeof location==='object'?location.origin:'https://mental.hu';
  function privatePdfUrl(value,{admin=false,origin=currentOrigin()}={}){
    if(typeof value!=='string'||!value)return '';
    try{
      const url=new URL(value,origin),prefix=admin?'/api/admin/provider-invoices/':'/api/provider/invoices/';
      if(url.origin!==origin||url.search||url.hash||url.username||url.password||!url.pathname.startsWith(prefix))return '';
      const [source,id,last,...extra]=url.pathname.slice(prefix.length).split('/');
      return ['subscription','publication'].includes(source)&&UUID.test(id||'')&&last==='pdf'&&!extra.length?url.pathname:'';
    }catch{return '';}
  }
  function documentUrl(value,options={}){
    const privateUrl=privatePdfUrl(value,options);if(privateUrl)return privateUrl;
    if(typeof value!=='string'||!/^https:\/\//i.test(value))return '';
    try{const url=new URL(value);if(url.origin===(options.origin||currentOrigin())&&url.pathname.startsWith('/api/'))return '';return url.protocol==='https:'&&!url.username&&!url.password?url.href:'';}catch{return '';}
  }
  function documentLink(value,label,options={}){
    const url=documentUrl(value,options);return url?'<a class="invoice-ui-document" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+'</a>':esc(label);
  }
  function navLabel(status,{admin=false}={}){
    if(!status)return '';
    const value=String(status).toUpperCase();
    if(!admin&&['REJECTED','UNKNOWN'].includes(value))return 'Egyeztetés folyamatban';
    return navNames[value]||'Ellenőrzésre vár';
  }
  function paymentCell(payment,{admin=false,origin=currentOrigin()}={}){
    const info=auto(payment),options={admin,origin},number=String(payment.invoice_number||''),status=legacyStatus(payment);
    let original='';
    if(payment.environment==='sandbox'&&!number&&!info)original='<span>Tesztfizetés</span>';
    else if(info?.can_accept_review===true&&!admin)original='<span>Számlázási egyeztetés folyamatban</span>';
    else if(info?.status==='issued'){
      const pdf=privatePdfUrl(info.pdf_url,options),label=number?'Számla: '+number:'Számla PDF';
      original=pdf?documentLink(pdf,label,options):number?'<span>Számla: '+esc(number)+'</span>':'<span>Számla kiállítva</span>';
    }else if(number&&(!info||info.status==='manual'))original=documentLink(payment.invoice_url,'Számla: '+number,options);
    else if(info)original='<span>'+esc((admin?automationNames:ownerNames)[info.status]||'Számlázási egyeztetés folyamatban')+'</span>';
    else original=payment.status==='succeeded'||['pending','pending_invoice','credit_required'].includes(status)?'<span>Számla kiállításra vár</span>':'<span>–</span>';
    const nav=info?.status==='issued'&&(admin||info.can_accept_review!==true)?navLabel(info.nav_status,{admin}):'';
    const credit=payment.credit_note_number?'<small>'+documentLink(payment.credit_note_url,'Jóváírás: '+payment.credit_note_number,options)+'</small>':status==='credit_required'?'<small>Jóváíró bizonylat készítése folyamatban</small>':'';
    return '<div class="invoice-ui-payment">'+original+(nav?'<small class="invoice-ui-nav">NAV-adatszolgáltatás: '+esc(nav)+'</small>':'')+credit+'</div>';
  }
  function manualPolicy(invoice){
    const info=auto(invoice),status=legacyStatus(invoice),hasOriginal=Boolean(invoice.invoice_number),needsCredit=['credit_required','credited'].includes(status);
    const allowed=!info||info.can_record_manual===true;
    const creditPending=hasOriginal&&status==='credit_required'&&!invoice.credit_note_number,creditAllowed=!info||info.can_record_credit===true;
    return {original:!hasOriginal&&allowed,credit:creditPending&&creditAllowed,creditLocked:creditPending&&!creditAllowed,needsCredit,needsOriginal:needsCredit&&!hasOriginal,locked:!hasOriginal&&!allowed};
  }
  function adminInvoiceState(invoice,{origin=currentOrigin()}={}){
    const info=auto(invoice);if(!info)return '<p class="invoice-ui-note">Ehhez a fizetéshez kézzel kiállított bizonylat rögzíthető.</p>';
    const code=/^[A-Z0-9_]{2,100}$/.test(String(info.error_code||''))?String(info.error_code):'';
    const job=UUID.test(String(info.job_id||''))?String(info.job_id):'';
    const nav=navLabel(info.nav_status,{admin:true}),pdf=privatePdfUrl(info.pdf_url,{admin:true,origin});
    const checked=info.last_checked_at&&Number.isFinite(new Date(info.last_checked_at).getTime())?new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',dateStyle:'medium',timeStyle:'short'}).format(new Date(info.last_checked_at)):'';
    let note=reasonNames[code]||'';
    if(!note&&info.status==='draft')note='A tervezet még nem számla. Az eCÉG felületén ellenőrizhető és véglegesíthető, majd itt frissíthető az állapota.';
    if(!note&&info.status==='uncertain')note='A korábbi beküldés eredményét ellenőrizni kell. Az újrapróbálás ugyanazt a rögzített kérést és azonosítót használja.';
    if(!note&&['manual_attention','blocked','failed'].includes(info.status))note='A számlázás folytatásához ellenőrizd a kapcsolatot és a feladat állapotát.';
    if(info.status==='issued'&&['REJECTED','UNKNOWN'].includes(String(info.nav_status||'').toUpperCase()))note='A végleges számla már létezik. A NAV-adatszolgáltatást az eCÉG felületén kell rendezni; ehhez nem készül új számla.';
    if(info.can_accept_review===true)note='Az eCÉG-ben már meglévő bizonylat számlaszámát, kiállítóját, vevőjét, tételeit és összegét ellenőrizd a PDF-ben. Elfogadás után az ellenőrzött számla a fizetéshez kapcsolódik, és a megrendelő is eléri.';
    const actions=[];
    if(pdf&&(info.status==='issued'||info.status==='draft'||info.can_accept_review===true))actions.push(documentLink(pdf,info.status==='draft'?'Tervezet PDF-előnézete':info.can_accept_review===true?'Ellenőrizendő számla PDF':'Számla PDF letöltése',{admin:true,origin}));
    if(job&&info.can_refresh===true)actions.push('<button type="button" data-invoice-job="'+esc(job)+'" data-invoice-action="refresh">Számlaállapot ellenőrzése</button>');
    if(job&&info.can_retry===true&&!['issued','draft','sending'].includes(info.status))actions.push('<button type="button" data-invoice-job="'+esc(job)+'" data-invoice-action="retry">Biztonságos újrapróbálás</button>');
    if(job&&info.can_accept_review===true)actions.push('<button type="button" data-invoice-job="'+esc(job)+'" data-invoice-action="accept">Ellenőrzött számla elfogadása</button>');
    const recovery=job&&info.can_link===true?'<details class="invoice-ui-recovery"><summary>Megtalált bizonylat kapcsolása</summary><p>Az eCÉG-ben keresd meg a korábbi kéréshez már elkészült bizonylatot. Az összekapcsolás a meglévő bizonylatot ellenőrzi; új számlát nem hoz létre.</p>'+(info.external_id?'<p>Keresési azonosító: <code>'+esc(info.external_id)+'</code></p>':'')+'<form data-invoice-link-job="'+esc(job)+'"><label>Az eCÉG-ben megtalált bizonylat azonosítója<input name="provider_invoice_id" required pattern="[A-Za-z0-9_-]{32}" minlength="32" maxlength="32" autocomplete="off" autocapitalize="off" spellcheck="false"><small>Az eCÉG 32 karakteres belső azonosítója.</small></label><label>Az egyeztetés indoklása<textarea name="reason" required rows="3" minlength="10" maxlength="4000" placeholder="Írd le, hol és hogyan azonosítottad a korábbi számlakérelmet (10–2 000 karakter)."></textarea></label><button type="submit">Meglévő bizonylat ellenőrzése és kapcsolása</button></form></details>':'';
    return '<section class="invoice-ui-automation" data-state="'+esc(info.status)+'" aria-label="Automatikus számlázás"><dl><div><dt>Számlázás</dt><dd><span class="invoice-ui-badge" data-state="'+esc(info.status)+'">'+esc(automationNames[info.status]||'Állapotellenőrzés szükséges')+'</span></dd></div>'+(nav?'<div><dt>NAV-adatszolgáltatás</dt><dd'+(['REJECTED','UNKNOWN'].includes(String(info.nav_status||'').toUpperCase())?' class="invoice-ui-nav-attention"':'')+'>'+esc(nav)+'</dd></div>':'')+(checked?'<div><dt>Utolsó ellenőrzés</dt><dd>'+esc(checked)+'</dd></div>':'')+'</dl>'+(note?'<p>'+esc(note)+'</p>':'')+(code?'<p class="invoice-ui-code">Jelzés: '+esc(code)+'</p>':'')+(actions.length?'<div class="invoice-ui-actions">'+actions.join('')+'</div>':'')+recovery+'</section>';
  }
  function manualForm(invoice,{publication=false}={}){
    const policy=manualPolicy(invoice),attribute=publication?'data-publication-invoice':'data-invoice-id';
    if(!policy.original&&!policy.credit)return policy.locked?'<p class="invoice-ui-note">A kézi számlarögzítés a korábbi automatikus beküldés ellenőrzéséig zárolt.</p>':policy.creditLocked?'<p class="invoice-ui-note">A jóváíró bizonylat rögzítése a folyamatban lévő állapotellenőrzés befejezéséig zárolt.</p>':'';
    return '<details class="invoice-ui-manual"'+(policy.needsCredit?' open':'')+'><summary>'+ (policy.credit?'Kiállított jóváíró bizonylat rögzítése':'Kézzel kiállított számla rögzítése')+'</summary><p>A ténylegesen elkészült bizonylat adatait add meg. Ez a művelet nem állít ki, nem módosít és nem sztornóz számlát; e-mailt sem küld.</p>'+(policy.needsOriginal?'<p>Először az eredeti számlaszámot és a bizonylat hivatkozását rögzítsd. A jóváíró bizonylat csak ezután rögzíthető.</p>':'')+(policy.credit?'<p>A jóváíró vagy sztornóbizonylatot a számlázóban kell elkészíteni. Az eCÉG API ezt a műveletet nem támogatja.</p>':'')+'<form '+attribute+'="'+esc(invoice.id)+'" class="billing-admin-invoice-form"><label>Bizonylat típusa<select name="status"><option value="issued"'+(policy.original?' selected':' disabled')+'>Kiállított számla</option><option value="credited"'+(policy.credit?' selected':' disabled')+'>Kiállított jóváíró bizonylat</option></select></label><label>Tényleges bizonylatszám<input name="invoice_number" required maxlength="100" value=""></label><label>Biztonságos letöltési hivatkozás<input name="invoice_url" type="url" required maxlength="2000" placeholder="https://…" value=""></label><button type="submit">Kiállított bizonylat rögzítése</button></form></details>';
  }
  function connectionCanActivate(data,{reviewed=false}={}){
    const c=data?.configuration||{},a=data?.activation||{};
    return reviewed===true&&c.configured===true&&c.enabled===true&&c.identity_verified===true&&c.environment==='live'&&c.connection_mode==='final'&&a.active!==true;
  }
  function connectionPanel(data,{reviewed=false,busy=false,issuerName='Technokrats Kft.'}={}){
    if(!data||data.unavailable)return '<section class="invoice-ui-connection" data-state="blocked"><h3>eCÉG-számlázókapcsolat</h3><p>A számlázókapcsolat állapota most nem ellenőrizhető. A korábbi számlák és a kézi számlázási feladatok továbbra is az alábbi listában láthatók.</p></section>';
    const c=data.configuration||{},a=data.activation||{},active=a.active===true;
    const eligible=c.configured===true&&c.enabled===true&&c.identity_verified===true&&c.environment==='live'&&c.connection_mode==='final';
    const title=active&&eligible?'Automatikus tagsági számlázás engedélyezve':!c.configured?'Kézi számlázás – az eCÉG-kapcsolat még nincs beállítva':active?'Az aktivált automatikus számlázás jelenleg blokkolva':c.enabled===false?'Az automatikus számlázás szerveroldalon ki van kapcsolva':c.environment==='test'?'Tesztkörnyezet – éles automatikus számlázás nincs engedélyezve':c.connection_mode==='draft'?'Tervezet mód – automatikus véglegesítés nem engedélyezett':c.identity_verified!==true?'A számlázókapcsolat ellenőrzésre vár':'Az automatikus számlázás még nincs aktiválva';
    const fields=[['Kiállító',issuerName],['Beállított cégazonosító',c.company_id||'Nincs beállítva'],['Környezet',c.environment==='live'?'Éles':c.environment==='test'?'Teszt':'Nincs ellenőrizve'],['Kapcsolat módja',c.connection_mode==='final'?'Végleges számla':c.connection_mode==='draft'?'Számlatervezet':'Nincs ellenőrizve'],['Cégazonosító ellenőrzése',c.identity_verified===true?'Egyezik a beállított azonosítóval':'Még nincs érvényes egyezés'],['Automatikus feldolgozás',active?(eligible?'Engedélyezve':'Aktivált, jelenleg blokkolva'):c.enabled===false?'Szerveroldalon kikapcsolva':'Nincs aktiválva']];
    const checked=c.checked_at&&Number.isFinite(new Date(c.checked_at).getTime())?new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',dateStyle:'medium',timeStyle:'short'}).format(new Date(c.checked_at)):'';
    if(checked)fields.push(['Utolsó ellenőrzés',checked]);
    const checkDisabled=busy||c.configured!==true,canActivate=connectionCanActivate(data,{reviewed});
    const actions=['<button type="button" data-invoicing-action="check"'+(checkDisabled?' disabled data-locked="true"':'')+'>Kapcsolat ellenőrzése</button>'];
    if(!active)actions.push('<button type="button" data-invoicing-action="activate"'+(!canActivate||busy?' disabled data-locked="true"':'')+'>Automatikus számlázás engedélyezése</button>');
    else actions.push('<button type="button" data-invoicing-action="deactivate"'+(busy?' disabled data-locked="true"':'')+'>Új automatikus beküldések leállítása</button>');
    const counts=data.counts||{},navAttention=Number.isInteger(counts.nav_attention)&&counts.nav_attention>0?'<p class="invoice-ui-nav-attention">NAV-egyeztetésre váró, már kiállított számlák: '+esc(counts.nav_attention)+'. A meglévő végleges bizonylatok továbbra is elérhetők.</p>':'';
    return '<section class="invoice-ui-connection" data-state="'+(active&&eligible?'active':c.configured?'blocked':'manual')+'"><h3>eCÉG-számlázókapcsolat</h3><p><strong>'+esc(title)+'</strong></p><dl>'+fields.map(([name,value])=>'<div><dt>'+esc(name)+'</dt><dd>'+esc(value)+'</dd></div>').join('')+'</dl><p>A támogatott havi tagsági díjakhoz a sikeres, ellenőrzött Barion-fizetés után készül számla. A cikkmegjelenések előleg- és végszámlázása külön kézi rendezést igényel.</p>'+navAttention+'<p class="invoice-ui-note">Aktiválás előtt ellenőrizd a kiállítót, a beállított cégazonosítót, az éles környezetet és a véglegesítési módot. A friss ellenőrzés jóváhagyása 10 percig használható fel. A NAV-adatszolgáltatás minden számlánál külön követhető.</p><div class="invoice-ui-actions">'+actions.join('')+'</div></section>';
  }
  const ui={paymentCell,adminInvoiceState,manualPolicy,manualForm,connectionCanActivate,connectionPanel,documentLink,documentUrl,privatePdfUrl,navLabel,automationNames};
  if(typeof module==='object'&&module.exports)module.exports=ui;
  if(typeof window==='object')window.MentalInvoiceUI=ui;
})();
