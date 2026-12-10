/* Reader accounts and optional provider self-service. Credentials and email tokens stay out of browser storage. */
(() => {
 'use strict';
 const main=document.querySelector('[data-provider-page]');
 if(!main)return;
 const mode=main.dataset.providerPage;
 const launchFree=main.dataset.freeLaunchActive==='true'&&new Date(main.dataset.freeLaunchUntil)>new Date();
 const byId=id=>document.getElementById(id);
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const fields=['name','kind','short_description','description','city','county','address','website_url','booking_url','email','phone','qualifications','specialties','languages','price_info'];
 let csrf='',session=null,profile=null,booting=false,profileBusy=false,billingGeneration=0;
 let photoState=null,photosBusy=false,photosLoading=false,photoGeneration=0;
 const photoDrafts=new Map();
 const photosPath='/api/account/provider-profile/photos';
 const safeNext=value=>window.MentalAccount?.safeNext(value)||'/fiokom';
 let next=safeNext(new URLSearchParams(window.location.search).get('next'));
 let showProfessional=new URLSearchParams(window.location.search).get('szolgaltato')==='1';
 function authLinks(){main.querySelectorAll('a[href]').forEach(link=>{const url=new URL(link.getAttribute('href'),location.origin);if(url.origin===location.origin&&['/belepes','/regisztracio','/elfelejtett-jelszo'].includes(url.pathname)){url.searchParams.set('next',next);link.href=url.pathname+url.search;}});}
 authLinks();
 let token=new URLSearchParams(window.location.hash.slice(1)).get('token')||'';
 if(token)history.replaceState(null,'',window.location.pathname+window.location.search);
 // An email link may open in the registration/reset page that is already open.
 // Restart the page so the incoming fragment follows the same one-time read,
 // removal and verification path, with fresh form state and no persisted token.
 window.addEventListener('hashchange',()=>{
  if(['register','reset'].includes(mode)&&new URLSearchParams(window.location.hash.slice(1)).get('token'))window.location.reload();
 });

 function showMessage(id,text,type='') {
  const element=byId(id);if(!element)return;
  element.textContent=text||'';
  element.className='provider-message'+(type?' is-'+type:'');
 }
 function busy(form,value) {
  if(!form)return;
  form.setAttribute('aria-busy',String(value));
  form.querySelectorAll('button[type="submit"]').forEach(button=>{button.disabled=value;});
 }
 async function api(path,{method='GET',data}={}) {
  const headers={Accept:'application/json'},multipart=data instanceof FormData;
  if(method!=='GET'){if(!multipart)headers['Content-Type']='application/json';headers['X-Account-CSRF']=csrf;}
  let response;
  try{response=await fetch(path,{method,headers,credentials:'same-origin',cache:'no-store',referrerPolicy:'same-origin',signal:AbortSignal.timeout(multipart?60000:20000),...(data===undefined?{}:{body:multipart?data:JSON.stringify(data)})});}
  catch(error){throw new Error(error.name==='TimeoutError'||error.name==='AbortError'?'A kérés túl sokáig tartott. Az adataid megmaradtak; próbáld újra.':'A kapcsolat megszakadt. Ellenőrizd az internetkapcsolatot, és próbáld újra.');}
  let result;
  try{result=await response.json();}catch{throw new Error('A szolgáltatás most nem válaszol megfelelően. Próbáld újra később.');}
  if(result.csrf_token)csrf=result.csrf_token;
  if(!response.ok){const error=new Error(result.error||'A művelet nem sikerült. Próbáld újra.');error.status=response.status;error.code=result.code;throw error;}
  return result;
 }
 function validForm(form) {
  form.querySelectorAll('input,textarea,select').forEach(input=>input.setCustomValidity(''));
  return form.reportValidity();
 }
 function validPasswords(form,passwordId,confirmationId) {
  const password=byId(passwordId),confirmation=byId(confirmationId);
  if(!validForm(form))return false;
  if(password.value.length<10)password.setCustomValidity('Legalább 10 karakteres jelszót adj meg.');
  else if(new TextEncoder().encode(password.value).length>72)password.setCustomValidity('Ez a jelszó túl hosszú. Válassz egy rövidebb, legalább 10 karakteres jelszót.');
  else if(password.value!==confirmation.value)confirmation.setCustomValidity('A két jelszó nem egyezik.');
  return form.reportValidity();
 }
 async function submit(form,handler,messageId='providerPageMessage') {
  if(form.getAttribute('aria-busy')==='true')return;
  busy(form,true);showMessage(messageId,'Feldolgozás…');
  try{await handler();}
  catch(error){showMessage(messageId,error.message,'error');}
  finally{busy(form,false);}
 }
 function updateHeader() {
  window.MentalAccount?.updateSession(session);
 }
 function showSignedIn() {
  const panel=byId('providerSignedIn');
  if(!panel)return;
  panel.hidden=false;byId('providerSignedInEmail').textContent=session.user?.email||'';const destination=panel.querySelector('a');destination.href=next;destination.textContent=next.startsWith('/szolgaltato/')?'Vissza a szolgáltatóhoz':'Fiókom';
  const form=byId(mode==='login'?'providerLoginForm':'providerRegisterForm');if(form)form.hidden=true;
 }
 async function logout(button) {
  button.disabled=true;showMessage('providerPageMessage','Kijelentkezés…');
  try{await api('/api/account/logout',{method:'POST',data:{}});window.location.assign('/belepes');}
  catch(error){showMessage('providerPageMessage',error.message,'error');button.disabled=false;}
 }
 function showTokenError(error) {
  showMessage('providerPageMessage',error.message||'A hivatkozás nem használható. Nyisd meg újra a levélben kapott linket.','error');
  const help=byId('providerTokenHelp');if(help)help.hidden=false;
  if(mode==='register'){
   byId('providerRegisterForm').hidden=false;
   byId('providerActivationForm').hidden=true;
  }
 }
 async function loadToken() {
  if(!token){showTokenError(new Error('A folytatáshoz nyisd meg az e-mailben kapott teljes hivatkozást.'));return;}
  if(mode==='register')byId('providerRegisterForm').hidden=true;
  const info=await api('/api/account/token-info',{method:'POST',data:{token}});
  if(info.next){next=safeNext(info.next);authLinks();}
  if(mode==='reset'){
   if(info.kind!=='reset')throw new Error('Ez a hivatkozás másik fiókművelethez tartozik. Nyisd meg a levélben szereplő teljes hivatkozást.');
   byId('providerResetEmail').textContent=info.email||'';byId('providerResetForm').hidden=false;busy(byId('providerResetForm'),false);
  }else{
   if(!['invite','setup'].includes(info.kind))throw new Error('Ez a hivatkozás jelszó-visszaállításhoz tartozik. Nyisd meg a levélben szereplő teljes hivatkozást.');
   byId('providerHeading').textContent=info.kind==='invite'?'Elfogadtuk a jelentkezésedet':'Fiókod aktiválása';
   byId('providerIntro').textContent=info.kind==='invite'?'Állíts be jelszót, majd töltsd ki a szolgáltatói adatlapodat.':'Állíts be jelszót a MENTÁL.hu olvasói fiókodhoz. Szolgáltatói adatlapot később is hozzáadhatsz.';
   byId('providerActivationEmail').value=info.email||'';
   byId('providerActivationName').value=info.display_name||'';
   byId('providerActivationForm').hidden=false;
   const notice=byId('providerInvitationNotice');notice.hidden=info.kind!=='invite';notice.textContent='A jelentkezésedet jóváhagytuk. A fiók aktiválása után kitöltheted az adatlapodat. A nyilvános megjelenéshez érvényes előfizetés vagy díjmentesség szükséges.';
   busy(byId('providerActivationForm'),false);
  }
 }
 function categoryInputs() {return [...document.querySelectorAll('#providerCategoryChoices input[type="checkbox"]')];}
 function updateCategoryCount() {byId('providerCategoryCount').textContent=categoryInputs().filter(input=>input.checked).length+' / 5 kategória kiválasztva';}
 function renderCategories(categories,selected) {
  const chosen=new Set(selected||[]),groups=new Map();
  for(const category of categories||[]){const group=category.group_name||'Kategóriák';if(!groups.has(group))groups.set(group,[]);groups.get(group).push(category);}
  byId('providerCategoryChoices').innerHTML=[...groups].map(([name,items])=>'<section class="provider-category-group"><h3>'+esc(name)+'</h3><div class="provider-category-options">'+items.map(category=>'<label class="provider-check"><input name="category_slugs" type="checkbox" value="'+esc(category.slug)+'"'+(chosen.has(category.slug)?' checked':'')+'><span>'+esc(category.name)+'</span></label>').join('')+'</div></section>').join('');
  for(const input of categoryInputs())input.addEventListener('change',()=>{
   if(categoryInputs().filter(item=>item.checked).length>5){input.checked=false;showMessage('providerProfileMessage','Legfeljebb 5 kategóriát választhatsz.','error');}
   updateCategoryCount();
  });
  updateCategoryCount();
 }
 function renderProfile(result) {
  if(!result?.user||!Array.isArray(result.categories))throw new Error('Az adatlap most nem tölthető be. Próbáld újra.');
  profile=result;session.user=result.user;
  const listing=result.listing||{},form=byId('providerProfileForm');
  for(const key of fields){const input=form.elements.namedItem(key);if(input)input.value=listing[key]??(key==='kind'?'provider':key==='languages'?'Magyar':'');}
  form.elements.email.value=result.user.email||'';
  form.elements.online_available.checked=Boolean(listing.online_available);
  renderCategories(result.categories,listing.category_slugs);
  byId('providerAccountName').textContent=result.user.display_name||'Saját fiókod';
  byId('providerAccountEmail').textContent=result.user.email||'';
  const status=listing.status||'draft';
  byId('providerProfileStatus').textContent=({draft:'Piszkozat',pending:'Ellenőrzésre vár',published:'Nyilvános',rejected:'Átdolgozásra vár'})[status]||'Piszkozat';
  byId('providerApprovalStatus').textContent=result.user.approved
   ? (status==='published'?'Az adatlapod elérhető a katalógusban. A mentett változtatások a nyilvános adatlapon is megjelennek.':'A jelentkezésedet elfogadtuk. A megfelelően kitöltött adatlapot közzéteheted a katalógusban.')
   : result.submission_status==='rejected'?'A korábbi jelentkezést nem fogadtuk el. Ellenőrizd és pontosítsd az adatlapot, majd küldd be újra.'
   : ['new','reviewed'].includes(result.submission_status)||status==='pending'?'A jelentkezésed ellenőrzésre vár. Addig is pontosíthatod a bemutatkozásodat és az elérhetőségeidet.'
   :'Töltsd ki az adatlapot, majd küldd be ellenőrzésre. A nyilvános megjelenéshez elfogadott jelentkezés szükséges.';
  byId('providerPublish').hidden=!result.user.approved||status==='published';
  byId('providerSubmitReview').hidden=Boolean(result.user.approved);
  byId('providerUnpublish').hidden=status!=='published';
  form.querySelector('button[value="save"]').textContent=status==='draft'?'Piszkozat mentése':'Változtatások mentése';
  const link=byId('providerPublicLink'),expected=listing.slug?'/szolgaltato/'+encodeURIComponent(listing.slug):'';
  link.hidden=!(status==='published'&&expected&&listing.url===expected);
  if(!link.hidden)link.href=expected;
  byId('providerAccountBody').hidden=false;byId('providerAccountLoading').hidden=true;
  void loadPhotos();
 }
 function renderAccount(result) {
  if(!result?.user)throw new Error('A fiókod most nem tölthető be. Próbáld újra.');
  profile=result;session.user=result.user;
  const hasProfile=result.has_provider_profile===true||result.user.is_provider===true||result.user.has_provider_profile===true;
  byId('providerAccountName').textContent=result.user.display_name||'Saját fiókod';
  byId('providerAccountEmail').textContent=result.user.email||'';
  byId('providerAccountBody').hidden=false;byId('providerAccountLoading').hidden=true;
  byId('providerStart').hidden=hasProfile;byId('providerEditorLink').hidden=!hasProfile;
  byId('providerCrmCard').hidden=!hasProfile;byId('providerCrmLink').hidden=!hasProfile;
  byId('providerPublicationsCard').hidden=!hasProfile;byId('providerPublicationsLink').hidden=!hasProfile;
  byId('providerSubscriptionCard').hidden=!hasProfile;byId('providerSubscriptionCardLink').hidden=!hasProfile;
  byId('readerProviderTitle').textContent=hasProfile?'Szolgáltatói adatlapod':'Szolgáltatóként is csatlakoznál?';
  byId('providerUpgradeIntro').textContent=hasProfile?'Szerkeszd a szakmai bemutatkozásodat és az elérhetőségeidet, vagy kezeld a megkereséseidet.':'Hozd létre a szakmai adatlapodat ebben a fiókban, töltsd ki a bemutatkozásodat, és küldd be ellenőrzésre. '+(launchFree?'2027. március 31-ig az adatlapos és a cikkes megjelenés is díjmentes, bankkártyát nem kell megadnod.':'A nyilvános megjelenéshez jóváhagyás és az új adatlapoknál havi 5 000 Ft + áfa előfizetés szükséges.');
  byId('readerDashboard').hidden=hasProfile&&showProfessional;
  byId('providerProfileWorkspace').hidden=!(hasProfile&&showProfessional);
  if(hasProfile){
   renderProfile(result);
   void loadSubscriptionStatus(result);
   byId('providerUpgradeState').hidden=false;
   byId('providerUpgradeState').textContent='Adatlapod állapota: '+byId('providerProfileStatus').textContent.toLocaleLowerCase('hu')+'.';
  }else byId('providerUpgradeState').hidden=true;
  if(showProfessional&&!hasProfile)byId('providerStart').focus({preventScroll:true});
  if(hasProfile&&showProfessional){byId('providerHeading').textContent='Szolgáltatói adatlapom';byId('providerIntro').textContent='Szerkeszd a szakmai bemutatkozásodat, majd küldd be ellenőrzésre a nyilvános megjelenéshez.';}
 }
 async function loadSubscriptionStatus(accountResult) {
  const generation=++billingGeneration;
  try {
   const result=await api('/api/provider/subscription');
   if(generation!==billingGeneration||profile?.user?.id!==accountResult.user.id)return;
   const entitlement=result.entitlement||{},subscription=result.subscription||{};
   const until=entitlement.paid_until||subscription.paid_until||subscription.period_end;
   const date=value=>value&&Number.isFinite(new Date(value).getTime())?new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'long',day:'numeric'}).format(new Date(value)):'';
   const free=entitlement.active&&entitlement.free_until&&new Date(entitlement.free_until)>new Date();
   byId('providerSubscriptionSummary').textContent=free?'Az adatlapod '+date(new Date(new Date(entitlement.free_until).getTime()-1))+' napjának végéig díjmentes. Bankkártyát nem kell megadnod.':entitlement.active?(subscription.auto_renew?'Aktív előfizetés, bruttó 6 350 Ft / hó. Következő terhelés: '+date(subscription.next_payment_at)+'.':'A megjelenésed '+date(until)+' időpontig kifizetett. Automatikus megújulás nincs.'):(result.message||'Az új szolgáltatói megjelenés díja havi 5 000 Ft + áfa, bruttó 6 350 Ft. Elfogadott adatlapodhoz itt indíthatsz előfizetést.');
   if(accountResult.user.approved&&accountResult.listing?.id&&!entitlement.active){
    byId('providerApprovalStatus').textContent='A jelentkezésedet elfogadtuk. A nyilvános megjelenéshez előfizetés szükséges; az Előfizetésem kezelése oldalon tudod elindítani.';
    if(accountResult.listing.status==='published'){byId('providerProfileStatus').textContent='Megjelenés szünetel';byId('providerPublicLink').hidden=true;}
   }
  }catch{if(generation===billingGeneration)byId('providerSubscriptionSummary').textContent='A megjelenési jogosultságot és a fizetési előzményeket az Előfizetésem kezelése oldalon ellenőrizheted.';}
 }
 function profilePayload(action) {
  const form=byId('providerProfileForm'),data={action};
  for(const key of fields)data[key]=form.elements.namedItem(key)?.value.trim()||'';
  data.online_available=form.elements.online_available.checked;
  data.category_slugs=categoryInputs().filter(input=>input.checked).map(input=>input.value);
  return data;
 }
 function validProfile(form,action) {
  if(!validForm(form))return false;
  if(['submit','publish'].includes(action)){
   const short=form.elements.short_description,description=form.elements.description,city=form.elements.city;
   if(short.value.trim().length<20){short.setCustomValidity('A rövid bemutatkozás legalább 20 karakter legyen.');return form.reportValidity();}
   if(description.value.trim().length<50){description.setCustomValidity('A részletes bemutatkozás legalább 50 karakter legyen.');return form.reportValidity();}
   if(!categoryInputs().some(input=>input.checked)){showMessage('providerProfileMessage','Válassz legalább egy, a tevékenységedhez illő kategóriát.','error');categoryInputs()[0]?.focus();return false;}
   if(!city.value.trim()&&!form.elements.online_available.checked){city.setCustomValidity('Adj meg települést, vagy jelöld be az online elérhetőséget.');return form.reportValidity();}
  }
  return true;
 }
 async function saveProfile(action) {
  const form=byId('providerProfileForm');
  if(profileBusy||photosBusy||!validProfile(form,action))return;
  profileBusy=true;busy(form,true);updatePhotoControls();byId('providerUnpublish').disabled=true;showMessage('providerProfileMessage','Mentés…');
  try{const result=await api('/api/account/provider-profile',{method:'PUT',data:profilePayload(action)});renderAccount(result);showMessage('providerProfileMessage',result.message||'Az adatlapot elmentettük.','success');}
  catch(error){if(error.status===401){showMessage('providerProfileMessage','A munkameneted lejárt. Jelentkezz be újra; a még el nem mentett szöveget előbb másold ki.','error');}else showMessage('providerProfileMessage',error.message,'error');}
  finally{profileBusy=false;busy(form,false);byId('providerUnpublish').disabled=false;updatePhotoControls();}
 }

 function photoList() {return photoState?[...(photoState.photos.cover?[photoState.photos.cover]:[]),...photoState.photos.gallery]:[];}
 function findPhoto(id) {return photoList().find(photo=>String(photo.id)===String(id));}
 function photoSource(photo,thumb=false) {
  const expected=photosPath+'/'+encodeURIComponent(String(photo.id))+'/file';
  const actual=thumb?photo.thumbnail_url:photo.url;
  return actual===expected+(thumb?'?size=thumb':'')?actual:expected+(thumb?'?size=thumb':'');
 }
 function photoCard(photo,index=0,total=0) {
  const id=String(photo.id),cover=photo.kind==='cover',draft=photoDrafts.get(id);
  const alt=draft?.alt_text??photo.alt_text??'',caption=draft?.caption??photo.caption??'';
  const suffix=id.replace(/[^a-zA-Z0-9_-]/g,'');
  const position=cover?'Főkép':'Galériakép '+(index+1);
  const controls=cover?'':'<button type="button" class="provider-photo-action" data-photo-action="cover">Legyen a főkép</button><div class="provider-photo-order"><button type="button" class="provider-photo-action" data-photo-action="earlier" aria-label="'+esc(position)+' előrébb helyezése"'+(index===0?' disabled data-photo-disabled':'')+'>← Előrébb</button><button type="button" class="provider-photo-action" data-photo-action="later" aria-label="'+esc(position)+' hátrébb helyezése"'+(index===total-1?' disabled data-photo-disabled':'')+'>Hátrébb →</button></div>';
  return '<article class="provider-photo-card'+(cover?' is-cover':'')+'" data-photo-id="'+esc(id)+'"><a class="provider-photo-preview" href="'+esc(photoSource(photo))+'" target="_blank" rel="noopener" aria-label="'+esc(position)+' megnyitása nagyban"><img src="'+esc(photoSource(photo,true))+'" alt="'+esc(photo.alt_text||position)+'" width="'+Number(photo.width||400)+'" height="'+Number(photo.height||300)+'" loading="lazy" decoding="async"></a><div class="provider-photo-info"><p class="provider-photo-caption">'+esc(photo.caption||position)+'</p><p class="provider-photo-size">'+Number(photo.width||0)+' × '+Number(photo.height||0)+' px</p><div class="provider-photo-actions">'+controls+'<button type="button" class="provider-photo-action provider-photo-delete" data-photo-action="delete" aria-label="'+esc(position)+' törlése">Kép törlése</button></div><details class="provider-photo-details"'+(draft?' open':'')+'><summary>Képaláírás és leírás'+(draft?' · nincs mentve':'')+'</summary><label class="provider-field" for="providerPhotoAlt_'+suffix+'"><span>A képet leíró szöveg</span><input id="providerPhotoAlt_'+suffix+'" data-photo-field="alt_text" type="text" maxlength="200" value="'+esc(alt)+'" aria-describedby="providerPhotoAltHelp_'+suffix+'"><small id="providerPhotoAltHelp_'+suffix+'" class="provider-hint">Röviden írd le, mi látható a képen. Ez a képernyőolvasót használóknak is segít.</small></label><label class="provider-field" for="providerPhotoCaption_'+suffix+'"><span>Képaláírás (nem kötelező)</span><textarea id="providerPhotoCaption_'+suffix+'" data-photo-field="caption" maxlength="400" rows="2">'+esc(caption)+'</textarea></label><button type="button" class="provider-photo-action" data-photo-action="metadata">Képszövegek mentése</button></details></div></article>';
 }
 function updatePhotoControls() {
  const panel=byId('providerPhotos');if(!panel)return;
  const locked=photosBusy||photosLoading||profileBusy,ready=Boolean(profile?.listing?.id&&photoState?.listing_id);
  panel.setAttribute('aria-busy',String(locked));
  panel.querySelectorAll('button,input,textarea').forEach(element=>{
   element.disabled=locked||element.hasAttribute('data-photo-disabled')||(!ready&&!['providerPhotosSaveProfile','providerPhotosRetry'].includes(element.id));
  });
  if(ready&&photoState.photos.gallery.length>=(photoState.photos.limits?.gallery||10))byId('providerGalleryFiles').disabled=true;
  byId('providerPhotosSaveFirst').hidden=Boolean(profile?.listing?.id);
  if(photosBusy){busy(byId('providerProfileForm'),true);byId('providerUnpublish').disabled=true;}
  else if(!profileBusy){busy(byId('providerProfileForm'),false);byId('providerUnpublish').disabled=false;}
 }
 function renderPhotos(result) {
  if(!result?.photos||!Array.isArray(result.photos.gallery))throw new Error('A képek most nem tölthetők be. Próbáld újra.');
  photoState=result;
  const cover=result.photos.cover,gallery=result.photos.gallery;
  const ids=new Set(photoList().map(photo=>String(photo.id)));
  for(const id of photoDrafts.keys())if(!ids.has(id))photoDrafts.delete(id);
  byId('providerPhotoCover').innerHTML=cover?photoCard(cover):'<p class="provider-photo-empty">Még nincs feltöltött főkép. Válassz portrét vagy a szolgáltatót bemutató képet.</p>';
  byId('providerCoverFileLabel').textContent=cover?'Főkép cseréje':'Főkép feltöltése';
  byId('providerPhotoGallery').innerHTML=gallery.length?gallery.map((photo,index)=>photoCard(photo,index,gallery.length)).join(''):'<p class="provider-photo-empty">A galériába még nem töltöttél fel képet.</p>';
  byId('providerPhotoCount').textContent=gallery.length+' / '+(result.photos.limits?.gallery||10)+' kép';
  byId('providerPhotosRetry').hidden=true;
  updatePhotoControls();
 }
 async function loadPhotos() {
  if(!byId('providerPhotos')||photosBusy)return;
  const generation=++photoGeneration;
  if(!profile?.listing?.id){photoState=null;photosLoading=false;renderPhotos({listing_id:null,photos:{cover:null,gallery:[],limits:{gallery:10,image_bytes:5242880}}});showMessage('providerPhotosMessage','');return;}
  photosLoading=true;updatePhotoControls();showMessage('providerPhotosMessage','Képek betöltése…');
  try{
   const result=await api(photosPath);
   if(generation!==photoGeneration)return;
   renderPhotos(result);showMessage('providerPhotosMessage','');
  }catch(error){
   if(generation!==photoGeneration)return;
   photoState=null;showMessage('providerPhotosMessage',error.status===401?'A munkameneted lejárt. Jelentkezz be újra a képek kezeléséhez.':error.message,'error');byId('providerPhotosRetry').hidden=false;
  }finally{if(generation===photoGeneration){photosLoading=false;updatePhotoControls();}}
 }
 async function refreshPhotosAfterError(error) {
  if(error.status&&error.status<500)return false;
  try{renderPhotos(await api(photosPath));return true;}catch{return false;}
 }
 function uploadProgress(done,total,text) {
  const panel=byId('providerPhotoProgress'),bar=byId('providerPhotoProgressBar');
  panel.hidden=!text;if(!text)return;
  byId('providerPhotoProgressText').textContent=text;
  if(total>1){bar.max=total;bar.value=done;}else bar.removeAttribute('value');
 }
 async function uploadPhotos(input,kind) {
  const files=[...input.files||[]];input.value='';
  if(!files.length||photosBusy||photosLoading||profileBusy)return;
  if(!profile?.listing?.id){showMessage('providerPhotosMessage','A képfeltöltéshez előbb mentsd el az adatlapot.','error');byId('providerPhotosSaveProfile').focus();return;}
  const limits=photoState?.photos.limits||{},maxBytes=limits.image_bytes||5242880;
  const remaining=(limits.gallery||10)-(photoState?.photos.gallery.length||0);
  if(kind==='gallery'&&files.length>remaining){showMessage('providerPhotosMessage','Még '+remaining+' képet tölthetsz fel a galériába. Válassz kevesebb fájlt.','error');return;}
  for(const file of files){
   if(file.size===0||file.size>maxBytes){showMessage('providerPhotosMessage','A(z) „'+file.name+'” fájl üres vagy meghaladja az 5 MB-os mérethatárt.','error');return;}
   if(!['image/jpeg','image/png','image/webp'].includes(file.type)&&!(!file.type&&/\.(jpe?g|png|webp)$/i.test(file.name))){showMessage('providerPhotosMessage','A(z) „'+file.name+'” nem támogatott kép. JPG, PNG vagy WebP fájlt válassz.','error');return;}
  }
  photosBusy=true;++photoGeneration;updatePhotoControls();let completed=0;
  showMessage('providerPhotosMessage','');
  try{
   for(const file of files){
    uploadProgress(completed,files.length,files.length>1?'Képek feltöltése: '+(completed+1)+' / '+files.length:'Kép feltöltése és feldolgozása…');
    const data=new FormData();data.append('file',file);data.append('kind',kind);
    renderPhotos(await api(photosPath,{method:'POST',data}));completed++;
   }
   showMessage('providerPhotosMessage',kind==='cover'?'A főképet elmentettük.':completed+' képet hozzáadtunk a galériához.','success');
  }catch(error){
   const message=error.status===401?'A munkameneted lejárt. Jelentkezz be újra a feltöltéshez.':error.message;
   const refreshed=await refreshPhotosAfterError(error);
   showMessage('providerPhotosMessage',(completed?completed+' kép feltöltése biztosan sikerült. ':'')+message+(refreshed?' A képek listáját frissítettük; ellenőrizd a feltöltött képeket az újabb próbálkozás előtt.':''),'error');
  }finally{photosBusy=false;uploadProgress(0,0,'');updatePhotoControls();}
 }
 async function changePhoto(card,action) {
  if(photosBusy||photosLoading||profileBusy)return;
  const id=card.dataset.photoId,photo=findPhoto(id);if(!photo)return;
  const hadCover=Boolean(photoState.photos.cover);let changed=false;
  let method='PATCH',data={};
  if(action==='delete')method='DELETE';
  else if(action==='cover')data={kind:'cover'};
  else if(action==='earlier'||action==='later'){
   const position=photoState.photos.gallery.findIndex(item=>String(item.id)===id)+(action==='earlier'?-1:1);
   if(position<0||position>=photoState.photos.gallery.length)return;
   data={position};
  }else if(action==='metadata'){
   data={alt_text:card.querySelector('[data-photo-field="alt_text"]').value.trim(),caption:card.querySelector('[data-photo-field="caption"]').value.trim()};
   if(data.alt_text.length>200||data.caption.length>400){showMessage('providerPhotosMessage','A képleírás legfeljebb 200, a képaláírás legfeljebb 400 karakter lehet.','error');return;}
  }else return;
  photosBusy=true;++photoGeneration;updatePhotoControls();showMessage('providerPhotosMessage','A kép módosítása…');
  try{
   const result=await api(photosPath+'/'+encodeURIComponent(id),{method,...(method==='DELETE'?{}:{data})});
   if(action==='metadata'||action==='delete')photoDrafts.delete(id);
   renderPhotos(result);
   showMessage('providerPhotosMessage',action==='delete'?'A képet töröltük.':action==='cover'?'Az új főképet beállítottuk.'+(hadCover?' A korábbi főkép a galériába került.':''):action==='metadata'?'A képszövegeket elmentettük.':'A képek sorrendjét elmentettük.','success');
   changed=true;
  }catch(error){
   const refreshed=await refreshPhotosAfterError(error);
   showMessage('providerPhotosMessage',(error.status===401?'A munkameneted lejárt. Jelentkezz be újra a képek kezeléséhez.':error.message)+(refreshed?' A képek listáját frissítettük.':''),'error');
  }
  finally{photosBusy=false;updatePhotoControls();}
  if(changed){
   const updated=[...byId('providerPhotos').querySelectorAll('[data-photo-id]')].find(item=>item.dataset.photoId===id);
   const button=updated?.querySelector('[data-photo-action="'+(action==='cover'?'delete':action)+'"]');
   if(button&&!button.disabled)button.focus({preventScroll:true});
   else if(action==='delete')(byId(photo.kind==='cover'?'providerCoverFile':'providerGalleryFiles')).focus({preventScroll:true});
  }
 }
 async function boot() {
  if(booting)return;booting=true;
  byId('providerRetry').hidden=true;showMessage('providerPageMessage','Betöltés…');
  main.querySelectorAll('[data-provider-submit]').forEach(button=>{button.disabled=true;});
  try{
   session=window.MentalAccount?await window.MentalAccount.session():await api('/api/account/session');
   if(session.csrf_token)csrf=session.csrf_token;
   if(!csrf)throw new Error('A fiókfelület nem tölthető be. Próbáld újra.');
   updateHeader();showMessage('providerPageMessage','');
   if(mode==='account'){
    if(!session.authenticated){window.location.replace('/belepes?next='+encodeURIComponent(showProfessional?'/fiokom?szolgaltato=1':'/fiokom'));return;}
    renderAccount(await api('/api/account/provider-profile'));
   }else if(mode==='reset'||mode==='register'&&token){
    try{await loadToken();}catch(error){showTokenError(error);}
   }else if(session.authenticated&&['login','register'].includes(mode)){showSignedIn();}
   else if(['register','forgot'].includes(mode)&&session.mail_ready===false){showMessage('providerPageMessage','A levélküldés beállítása folyamatban van. A kérésedet rögzítjük, és a hivatkozást a levélküldés elindulásakor kapod meg.');}
   else if(mode==='login'&&new URLSearchParams(window.location.search).get('jelszo')==='modositva'){showMessage('providerPageMessage','A jelszavad megváltozott. Jelentkezz be az új jelszóval.','success');}
   main.querySelectorAll('[data-provider-submit]').forEach(button=>{button.disabled=false;});
  }catch(error){showMessage('providerPageMessage',error.message,'error');byId('providerRetry').hidden=false;const loading=byId('providerAccountLoading');if(loading)loading.hidden=true;}
  finally{booting=false;}
 }

 main.querySelectorAll('[data-toggle-password]').forEach(button=>button.addEventListener('click',()=>{
  const input=byId(button.dataset.togglePassword),visible=input.type==='password';input.type=visible?'text':'password';button.textContent=visible?'Elrejtés':'Mutasd';button.setAttribute('aria-pressed',String(visible));button.setAttribute('aria-label',visible?'Jelszó elrejtése':'Jelszó megjelenítése');
 }));
 main.querySelectorAll('[data-provider-logout]').forEach(button=>button.addEventListener('click',()=>logout(button)));
 byId('providerRetry')?.addEventListener('click',boot);
 byId('providerLoginForm')?.addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;if(!validForm(form))return;
  void submit(form,async()=>{await api('/api/account/login',{method:'POST',data:{email:form.elements.email.value.trim(),password:form.elements.password.value}});form.elements.password.value='';window.location.assign(next);});
 });
 byId('providerRegisterForm')?.addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;if(!validForm(form))return;
  void submit(form,async()=>{
   const result=await api('/api/account/register',{method:'POST',data:{email:form.elements.email.value.trim(),display_name:form.elements.display_name.value.trim(),consent:form.elements.consent.checked,next}});
   showMessage('providerPageMessage','');form.hidden=true;
   const panel=byId('providerRegistrationResult');panel.hidden=false;panel.querySelector('h2').textContent=result.mail_ready===false?'A kérésedet rögzítettük':'Ellenőrizd a leveleidet';
   byId('providerRegistrationResultMessage').textContent=result.message||'A regisztrációs kérésedet rögzítettük. A fiók létrehozásához kövesd az e-mailben kapott hivatkozást.';
  });
 });
 byId('providerActivationForm')?.addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;if(!validPasswords(form,'providerActivationPassword','providerActivationConfirm'))return;
  void submit(form,async()=>{const result=await api('/api/account/activate',{method:'POST',data:{token,password:form.elements.password.value,display_name:form.elements.display_name.value.trim(),consent:form.elements.consent.checked}});token='';form.elements.password.value='';form.elements.password_confirmation.value='';window.location.assign(result.next?safeNext(result.next):next);});
 });
 byId('providerForgotForm')?.addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;if(!validForm(form))return;
  void submit(form,async()=>{const result=await api('/api/account/forgot-password',{method:'POST',data:{email:form.elements.email.value.trim(),next}});form.hidden=true;showMessage('providerPageMessage','');byId('providerForgotResult').hidden=false;byId('providerForgotResultMessage').textContent=result.message||'Ha ehhez az e-mail-címhez aktív fiók tartozik, elküldjük a jelszó-visszaállító hivatkozást.';});
 });
 byId('providerResetForm')?.addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;if(!validPasswords(form,'providerResetPassword','providerResetConfirm'))return;
  void submit(form,async()=>{const result=await api('/api/account/reset-password',{method:'POST',data:{token,password:form.elements.password.value}});if(result.next){next=safeNext(result.next);authLinks();}token='';form.reset();form.hidden=true;showMessage('providerPageMessage','');byId('providerResetResult').hidden=false;});
 });

 byId('providerPhotosSaveProfile')?.addEventListener('click',()=>{void saveProfile('save');});
 byId('providerPhotosRetry')?.addEventListener('click',()=>{void loadPhotos();});
 byId('providerCoverFile')?.addEventListener('change',event=>{void uploadPhotos(event.currentTarget,'cover');});
 byId('providerGalleryFiles')?.addEventListener('change',event=>{void uploadPhotos(event.currentTarget,'gallery');});
 byId('providerPhotos')?.addEventListener('click',event=>{
  const button=event.target.closest('[data-photo-action]'),card=button?.closest('[data-photo-id]');
  if(button&&!button.disabled&&card){event.preventDefault();void changePhoto(card,button.dataset.photoAction);}
 });
 byId('providerPhotos')?.addEventListener('input',event=>{
  if(!event.target.matches('[data-photo-field]'))return;
  const card=event.target.closest('[data-photo-id]');if(!card)return;
  photoDrafts.set(card.dataset.photoId,{alt_text:card.querySelector('[data-photo-field="alt_text"]').value,caption:card.querySelector('[data-photo-field="caption"]').value});
  card.querySelector('summary').textContent='Képaláírás és leírás · nincs mentve';
 });
 byId('providerPhotos')?.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&event.target.matches('input[data-photo-field]')){
   event.preventDefault();const card=event.target.closest('[data-photo-id]');if(card)void changePhoto(card,'metadata');
  }
 });
 byId('providerProfileForm')?.addEventListener('submit',event=>{event.preventDefault();void saveProfile(event.submitter?.value||'save');});
 byId('providerUnpublish')?.addEventListener('click',()=>{void saveProfile('unpublish');});
 byId('providerStart')?.addEventListener('click',async()=>{
  const button=byId('providerStart');if(button.disabled)return;button.disabled=true;showMessage('providerUpgradeMessage','Az adatlap létrehozása…');
  try{
   const result=await api('/api/account/provider-profile/start',{method:'POST',data:{}});
   showProfessional=true;history.replaceState(null,'','/fiokom?szolgaltato=1');renderAccount(result);showMessage('providerUpgradeMessage','');
   byId('providerProfileWorkspace').scrollIntoView({block:'start',behavior:'instant'});byId('providerProfile_name').focus({preventScroll:true});
  }catch(error){showMessage('providerUpgradeMessage',error.message,'error');}
  finally{button.disabled=false;}
 });
 byId('providerChangePasswordForm')?.addEventListener('submit',event=>{
  event.preventDefault();const form=event.currentTarget;if(!validPasswords(form,'providerNewPassword','providerNewPasswordConfirm'))return;
  void submit(form,async()=>{await api('/api/account/change-password',{method:'POST',data:{current_password:form.elements.current_password.value,password:form.elements.password.value}});form.reset();window.location.assign('/belepes?jelszo=modositva');},'providerPasswordMessage');
 });
 void boot();
})();
