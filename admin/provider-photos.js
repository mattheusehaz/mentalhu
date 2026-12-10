'use strict';

(() => {
  const panel=document.getElementById('providerPhotosAdmin');
  if(!panel)return;
  const $=selector=>panel.querySelector(selector);
  const state={id:'',generation:0,busy:false,photos:{cover:null,gallery:[]},drafts:new Map(),csrf:null,unauthorized:null};
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const photoUrl=value=>/^\/api\/admin\/directory\/listings\/[1-9]\d*\/photos\/[a-f0-9-]{36}\/file(?:\?size=thumb)?$/.test(String(value||''))?value:'';
  const base=()=>'/api/admin/directory/listings/'+encodeURIComponent(state.id)+'/photos';
  function message(text,error=false){const node=$('[data-photos-message]');node.textContent=text;node.className='msg'+(error?' error':' ok');}
  function controls(){
    panel.setAttribute('aria-busy',String(state.busy));
    panel.querySelectorAll('button,input,textarea').forEach(node=>{node.disabled=state.busy||!state.id;});
    $('[data-photos-save-first]').hidden=!!state.id;
    const gallery=state.photos.gallery||[];
    if(gallery.length>=10){$('[data-photos-files="gallery"]').disabled=true;$('[data-photos-upload="gallery"]').disabled=true;}
    panel.querySelectorAll('[data-photos-move]').forEach(node=>{const index=Number(node.dataset.index);if(index===0&&node.dataset.photosMove==='-1'||index===gallery.length-1&&node.dataset.photosMove==='1')node.disabled=true;});
  }
  async function request(url,{method='GET',body}={}){
    const headers={},generation=state.generation;
    if(method!=='GET')headers['X-Provider-CSRF']=await state.csrf();
    if(generation!==state.generation)throw new Error('Az adatlap időközben megváltozott.');
    if(body&&!(body instanceof FormData))headers['Content-Type']='application/json';
    const response=await fetch(url,{method,headers,credentials:'same-origin',cache:'no-store',body:body instanceof FormData?body:body?JSON.stringify(body):undefined});
    const data=await response.json().catch(()=>({error:'A képek most nem érhetők el. Próbáld újra később.'}));
    if(response.status===401&&generation===state.generation)state.unauthorized?.();
    if(!response.ok)throw new Error(data.error||'A képművelet nem sikerült.');
    return data;
  }
  function card(photo,index){
    const cover=photo.kind==='cover',source=photoUrl(photo.thumbnail_url||photo.preview_url),fields=state.drafts.get(photo.id)||photo;
    return '<article class="admin-provider-photo" data-photos-id="'+esc(photo.id)+'">'+
      (source?'<img src="'+esc(source)+'" alt="'+esc(photo.alt_text||'Szolgáltatói kép előnézete')+'" loading="lazy">':'')+
      '<div class="admin-provider-photo-fields"><strong>'+(cover?'Főkép':(index+1)+'. galériakép')+'</strong>'+
      '<label>Képleírás (akadálymentesítés)<input data-photo-alt maxlength="200" value="'+esc(fields.alt_text||'')+'"></label>'+
      '<label>Képaláírás<input data-photo-caption maxlength="400" value="'+esc(fields.caption||'')+'"></label>'+
      '<div class="admin-provider-photo-actions"><button type="button" data-photos-action="save">Feliratok mentése</button>'+
      (cover?'':'<button type="button" data-photos-action="cover">Legyen a főkép</button><button type="button" data-photos-move="-1" data-index="'+index+'" aria-label="'+(index+1)+'. kép előrébb">←</button><button type="button" data-photos-move="1" data-index="'+index+'" aria-label="'+(index+1)+'. kép hátrébb">→</button>')+
      '<button type="button" class="danger" data-photos-action="delete">Kép törlése</button></div></div></article>';
  }
  function render(data){
    state.photos=data.photos||{cover:null,gallery:[]};
    const existing=new Set([state.photos.cover,...(state.photos.gallery||[])].filter(Boolean).map(photo=>photo.id));
    for(const id of state.drafts.keys())if(!existing.has(id))state.drafts.delete(id);
    if(state.photos.cover){const legacy=document.getElementById('listingProfileImage');if(legacy)legacy.value='';}
    $('[data-photos-cover]').innerHTML=state.photos.cover?card(state.photos.cover,0):'<p class="admin-photo-empty">Még nincs feltöltött főkép.</p>';
    const gallery=state.photos.gallery||[];
    $('[data-photos-gallery]').innerHTML=gallery.length?gallery.map(card).join(''):'<p class="admin-photo-empty">A galériába a rendelőről, helyszínről vagy a szolgáltatásról tölthetsz fel képeket.</p>';
    $('[data-photos-count]').textContent=gallery.length+' / 10 kép';
    controls();
  }
  function rememberFocus(){
    const node=document.activeElement;
    if(!node||!panel.contains(node))return null;
    return {node,id:node.closest('[data-photos-id]')?.dataset.photosId,action:node.dataset.photosAction,move:node.dataset.photosMove};
  }
  function restoreFocus(focus){
    if(!focus||(document.activeElement!==document.body&&document.activeElement!==focus.node))return;
    let node=focus.node;
    if(focus.id){
      const card=[...panel.querySelectorAll('[data-photos-id]')].find(item=>item.dataset.photosId===focus.id);
      node=card&&[...card.querySelectorAll('button')].find(button=>!button.disabled&&((focus.action&&button.dataset.photosAction===focus.action)||(focus.move&&button.dataset.photosMove===focus.move)));
      if(!node)node=card?.querySelector('button:not(:disabled)')||$('[data-photos-upload="gallery"]:not(:disabled)')||$('[data-photos-upload="cover"]:not(:disabled)');
    }
    if(node?.isConnected&&!node.disabled)node.focus({preventScroll:true});
  }
  async function operation(fn,success,{savedPhotoId=null}={}){
    if(state.busy||!state.id)return;
    const generation=state.generation,focus=rememberFocus();state.busy=true;controls();message('Feldolgozás…');
    try{
      const data=await fn();if(generation!==state.generation)return;
      if(savedPhotoId)state.drafts.delete(savedPhotoId);
      render(data);message(success);
    }catch(error){if(generation===state.generation)message(error.message,true);}
    finally{if(generation===state.generation){state.busy=false;controls();restoreFocus(focus);}}
  }
  panel.addEventListener('input',event=>{
    if(!event.target.matches('[data-photo-alt],[data-photo-caption]'))return;
    const item=event.target.closest('[data-photos-id]');
    if(item)state.drafts.set(item.dataset.photosId,{alt_text:item.querySelector('[data-photo-alt]').value,caption:item.querySelector('[data-photo-caption]').value});
  });
  panel.addEventListener('click',event=>{
    const upload=event.target.closest('[data-photos-upload]');
    if(upload){
      const kind=upload.dataset.photosUpload,input=$('[data-photos-files="'+kind+'"]'),files=[...input.files];
      if(!files.length){message('Előbb válassz képfájlt.',true);input.focus();return;}
      if(kind==='gallery'&&files.length+state.photos.gallery.length>10){message('A galériában legfeljebb 10 kép lehet. Válassz kevesebb fájlt.',true);return;}
      if(files.some(file=>file.size>5*1024*1024||!['image/jpeg','image/png','image/webp'].includes(file.type))){message('JPG, PNG vagy WebP képet válassz, fájlonként legfeljebb 5 MB méretben.',true);return;}
      const route=base(),generation=state.generation;
      void operation(async()=>{
        let data,uploaded=0;
        try{
          for(const file of files){
            if(generation!==state.generation)break;
            const form=new FormData();form.append('file',file);form.append('kind',kind);
            data=await request(route,{method:'POST',body:form});uploaded++;
            if(generation===state.generation){render(data);message('Feltöltve: '+uploaded+' / '+files.length);}
          }
        }catch(error){throw new Error((uploaded?uploaded+' képet már elmentettünk. A többit válaszd ki újra. ':'')+error.message);}
        finally{if(generation===state.generation)input.value='';}
        return data;
      },kind==='cover'?'A főképet elmentettük.':'A galériaképeket elmentettük.');
      return;
    }
    const button=event.target.closest('[data-photos-action],[data-photos-move]');if(!button)return;
    const item=button.closest('[data-photos-id]'),id=item?.dataset.photosId;if(!id)return;
    const route=base()+'/'+encodeURIComponent(id),action=button.dataset.photosAction;
    if(action==='delete'){
      if(!window.confirm('Törlöd ezt a képet az adatlapról?'))return;
      void operation(()=>request(route,{method:'DELETE'}),'A képet töröltük.');
    }else if(action==='save'){
      void operation(()=>request(route,{method:'PATCH',body:{alt_text:item.querySelector('[data-photo-alt]').value,caption:item.querySelector('[data-photo-caption]').value}}),'A képfeliratokat elmentettük.',{savedPhotoId:id});
    }else if(action==='cover'){
      void operation(()=>request(route,{method:'PATCH',body:{kind:'cover'}}),'Az új főképet beállítottuk.');
    }else if(button.dataset.photosMove){
      void operation(()=>request(route,{method:'PATCH',body:{position:Number(button.dataset.index)+Number(button.dataset.photosMove)}}),'A képek sorrendjét elmentettük.');
    }
  });
  function reset(){
    state.generation++;state.id='';state.busy=false;state.photos={cover:null,gallery:[]};state.drafts.clear();
    panel.querySelectorAll('input[type="file"]').forEach(input=>{input.value='';});
    render({photos:state.photos});message('');
  }
  async function open(id,options){
    reset();state.csrf=options.csrf;state.unauthorized=options.unauthorized;
    if(!/^[1-9]\d{0,18}$/.test(String(id||'')))return;
    state.id=String(id);const generation=state.generation;
    state.busy=true;controls();message('Képek betöltése…');
    try{const data=await request(base());if(generation===state.generation){render(data);message('');}}
    catch(error){if(generation===state.generation)message(error.message,true);}
    finally{if(generation===state.generation){state.busy=false;controls();}}
  }
  window.MentalProviderPhotosAdmin={open,reset};
  reset();
})();
