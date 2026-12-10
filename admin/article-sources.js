(() => {
  'use strict';
  const root=document.getElementById('articleSourcesView');
  if(!root)return;
  const $=selector=>root.querySelector(selector);
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const state={open:false,generation:0,items:[],types:{},page:1,pages:1,csrf:'',busy:false,editing:null,dirty:false,controller:null};
  root.innerHTML='<header class="source-admin-head"><div><h2>A kutatásfigyelő forrásai</h2><p>Itt kezelheted a kutatásfigyelő kiinduló forrásait. Az aktív források a figyelő számára is elérhető listába kerülnek.</p><p class="source-admin-hint">A kezdőlistában a mentett figyelőbeállítás három név szerint megadott forrása szerepel: PubMed, Europe PMC és NIMH. A cikkekben továbbra is az adott tanulmány pontos hivatkozása szerepel.</p></div><button type="button" class="primary" data-source-new>+ Új forrás</button></header>'+
    '<form data-source-filter class="source-admin-filters" role="search"><label>Keresés<input type="search" data-source-search maxlength="200" placeholder="Név, webcím vagy megjegyzés"></label><label>Állapot<select data-source-filter-status><option value="">Minden forrás</option><option value="active">Aktív</option><option value="inactive">Szüneteltetett</option></select></label><button type="submit">Keresés</button><button type="button" data-source-refresh>Frissítés</button></form>'+
    '<p class="msg" data-source-message role="status" aria-live="polite"></p><p data-source-count class="source-admin-count"></p><div data-source-list class="source-admin-list" role="region" tabindex="0" aria-label="Cikkforrások listája"></div><nav class="source-admin-pages" aria-label="Forráslista lapozása"><button type="button" data-source-previous disabled>Előző oldal</button><span data-source-page></span><button type="button" data-source-next disabled>Következő oldal</button></nav>'+
    '<section data-source-editor class="source-admin-editor" aria-labelledby="sourceEditorHeading" hidden><h3 id="sourceEditorHeading" tabindex="-1">Új forrás</h3><form data-source-form><div class="source-admin-grid"><label>Forrás neve<input name="name" maxlength="200" required></label><label>Típus<select name="source_type" required></select></label></div><label>Webcím<input name="url" type="url" maxlength="2048" placeholder="https://" required></label><div class="source-admin-grid"><label>Sorrend (1–100)<input name="priority" type="number" min="1" max="100" step="1" required><span class="source-admin-hint">A kisebb szám előrébb kerül.</span></label><label class="source-admin-checkbox"><input type="checkbox" name="enabled"> Aktív forrás a kutatásfigyelőben</label></div><label>Rövid leírás<textarea name="description" maxlength="1500" rows="3"></textarea><span class="source-admin-hint">Ez a leírás a kutatásfigyelő nyilvános forráslistájában is látható.</span></label><label>Belső szerkesztőségi megjegyzés<textarea name="admin_notes" maxlength="4000" rows="4"></textarea><span class="source-admin-hint">Csak az adminisztrációban jelenik meg.</span></label><p data-source-origin class="source-admin-hint"></p><div class="source-admin-actions"><button type="submit" class="primary">Forrás mentése</button><button type="button" data-source-cancel>Mégse</button><button type="button" class="danger" data-source-delete hidden>Forrás törlése</button></div><p data-source-form-message class="msg" role="status" aria-live="polite"></p></form></section>';

  const form=$('[data-source-form]');
  const field=name=>form.elements.namedItem(name);
  function notice(message,error=false,editor=false){const node=$(editor?'[data-source-form-message]':'[data-source-message]');node.textContent=message;node.className='msg'+(error?' error':'');node.setAttribute('role',error?'alert':'status');}
  function controls(){
    root.setAttribute('aria-busy',String(state.busy));
    root.querySelectorAll('button,input,select,textarea').forEach(node=>{node.disabled=state.busy;});
    $('[data-source-previous]').disabled=state.busy||state.page<=1;
    $('[data-source-next]').disabled=state.busy||state.page>=state.pages;
    form.querySelector('button[type="submit"]').disabled=state.busy||!state.csrf;
    $('[data-source-new]').disabled=state.busy||!state.csrf;
  }
  async function api(url,{method='GET',body,signal}={}){
    const generation=state.generation;
    const response=await fetch(url,{method,signal,credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json','X-Provider-CSRF':state.csrf})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json().catch(()=>({}));
    if(response.status===401&&generation===state.generation){reset();window.showLogin?.();}
    if(!response.ok)throw new Error(data.error||'A források most nem kezelhetők. Próbáld újra később.');
    return data;
  }
  function safeLink(value){try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:'';}catch{return '';}}
  function render(data){
    state.items=Array.isArray(data.items)?data.items:[];state.page=Number(data.page)||1;state.pages=Number(data.pages)||1;state.csrf=data.csrf_token||state.csrf;state.types=data.types||state.types;
    $('[data-source-count]').textContent=(Number(data.total)||0)+' forrás';$('[data-source-page]').textContent=state.page+' / '+state.pages+'. oldal';
    $('[data-source-list]').innerHTML=state.items.length?'<table class="table"><thead><tr><th>Forrás</th><th>Típus</th><th>Sorrend</th><th>Állapot</th><th>Művelet</th></tr></thead><tbody>'+state.items.map(row=>'<tr data-source-row="'+esc(row.id)+'"><td><button type="button" class="source-admin-name" data-source-edit="'+esc(row.id)+'">'+esc(row.name)+'</button>'+(safeLink(row.url)?'<a class="source-admin-url" href="'+esc(safeLink(row.url))+'" target="_blank" rel="noopener noreferrer">'+esc(row.url)+' ↗</a>':'')+(row.description?'<p>'+esc(row.description)+'</p>':'')+'<span class="source-admin-origin">'+(row.origin==='research_watcher'?'Kutatásfigyelő eredeti beállítása':'Szerkesztőség által felvett forrás')+'</span></td><td>'+esc(state.types[row.source_type]||row.source_type)+'</td><td>'+esc(row.priority)+'</td><td><span class="badge'+(row.enabled?' published':'')+'">'+(row.enabled?'Aktív':'Szüneteltetett')+'</span></td><td><div class="source-admin-row-actions"><button type="button" data-source-edit="'+esc(row.id)+'">Szerkesztés</button><button type="button" data-source-toggle="'+esc(row.id)+'">'+(row.enabled?'Szüneteltetés':'Aktiválás')+'</button></div></td></tr>').join('')+'</tbody></table>':'<p class="source-admin-empty">Nincs a keresésnek megfelelő forrás.</p>';
    const selected=field('source_type').value;field('source_type').innerHTML=Object.entries(state.types).map(([key,label])=>'<option value="'+esc(key)+'">'+esc(label)+'</option>').join('');if(Object.hasOwn(state.types,selected))field('source_type').value=selected;
    controls();
  }
  async function load({message=''}={}){
    state.controller?.abort();state.controller=new AbortController();const generation=state.generation;
    const query=new URLSearchParams({q:$('[data-source-search]').value,status:$('[data-source-filter-status]').value,page:String(state.page)});
    state.busy=true;controls();notice('Források betöltése…');
    try {const data=await api('/api/admin/article-sources?'+query,{signal:state.controller.signal});if(generation!==state.generation)return;render(data);notice(message);}
    catch(error){if(error.name!=='AbortError'&&generation===state.generation)notice(error.message,true);}
    finally{if(generation===state.generation){state.busy=false;controls();}}
  }
  function allowChange(){return !state.dirty||window.confirm('A forrás szerkesztése még nincs elmentve. Elveted a módosításokat?');}
  function edit(row=null){
    if(state.busy||!allowChange())return;
    state.editing=row?{...row}:null;state.dirty=false;form.reset();
    for(const key of ['name','url','description','admin_notes'])field(key).value=row?.[key]||'';
    field('source_type').value=row?.source_type||'other';field('priority').value=row?.priority??50;field('enabled').checked=row?.enabled??true;
    $('[data-source-editor]').hidden=false;$('[data-source-delete]').hidden=!row;
    $('#sourceEditorHeading').textContent=row?'Forrás szerkesztése':'Új forrás';
    $('[data-source-origin]').textContent=row?.origin==='research_watcher'?'Eredet: a MENTÁL.hu kutatásfigyelő 2026. december 10-én ellenőrzött beállítása.':'';
    notice('',false,true);$('#sourceEditorHeading').focus();
  }
  function clearEditor(){state.editing=null;state.dirty=false;form.reset();$('[data-source-editor]').hidden=true;notice('',false,true);}
  const rowBody=row=>({name:row.name,url:row.url,source_type:row.source_type,description:row.description,admin_notes:row.admin_notes,enabled:row.enabled,priority:row.priority,revision:row.revision});
  async function change(operation,message,{editor=false,clear=false}={}){
    if(state.busy)return;state.busy=true;controls();const generation=state.generation;notice('Mentés…',false,editor);
    try {await operation();if(generation!==state.generation)return;if(clear)clearEditor();notice('',false,editor);await load({message});if(clear&&generation===state.generation)$('[data-source-new]').focus({preventScroll:true});}
    catch(error){if(generation===state.generation)notice(error.message,true,editor);}
    finally{if(generation===state.generation){state.busy=false;controls();}}
  }
  $('[data-source-filter]').addEventListener('submit',event=>{event.preventDefault();if(!state.busy){state.page=1;void load();}});
  $('[data-source-refresh]').addEventListener('click',()=>{if(!state.busy)void load();});
  $('[data-source-previous]').addEventListener('click',()=>{if(!state.busy&&state.page>1){state.page--;void load();}});
  $('[data-source-next]').addEventListener('click',()=>{if(!state.busy&&state.page<state.pages){state.page++;void load();}});
  $('[data-source-new]').addEventListener('click',()=>edit());
  $('[data-source-cancel]').addEventListener('click',()=>{if(allowChange()){clearEditor();$('[data-source-new]').focus();}});
  form.addEventListener('input',()=>{state.dirty=true;});form.addEventListener('change',()=>{state.dirty=true;});
  form.addEventListener('submit',event=>{
    event.preventDefault();if(state.busy||!form.reportValidity())return;
    const body={name:field('name').value.trim(),url:field('url').value.trim(),source_type:field('source_type').value,description:field('description').value,admin_notes:field('admin_notes').value,enabled:field('enabled').checked,priority:Number(field('priority').value)};
    const id=state.editing?.id;if(id)body.revision=state.editing.revision;
    void change(()=>api('/api/admin/article-sources'+(id?'/'+encodeURIComponent(id):''),{method:id?'PUT':'POST',body}),'A forrást elmentettük.',{editor:true,clear:true});
  });
  $('[data-source-delete]').addEventListener('click',()=>{
    const row=state.editing;if(state.busy||!row)return;
    if(!window.confirm('Törlöd ezt a forrást: '+row.name+'? Ha csak átmenetileg nem szeretnéd használni, szüneteltesd.'))return;
    void change(()=>api('/api/admin/article-sources/'+encodeURIComponent(row.id),{method:'DELETE',body:{revision:row.revision}}),'A forrást töröltük.',{editor:true,clear:true});
  });
  $('[data-source-list]').addEventListener('click',event=>{
    const button=event.target.closest('[data-source-edit],[data-source-toggle]');if(!button||state.busy)return;
    const id=button.dataset.sourceEdit||button.dataset.sourceToggle,row=state.items.find(item=>String(item.id)===id);if(!row)return;
    if(button.dataset.sourceEdit){edit(row);return;}
    const editsCurrent=String(state.editing?.id)===id;if(editsCurrent&&!allowChange())return;
    void change(()=>api('/api/admin/article-sources/'+encodeURIComponent(id),{method:'PUT',body:{...rowBody(row),enabled:!row.enabled}}),row.enabled?'A forrást szüneteltettük.':'A forrást aktiváltuk.',{clear:editsCurrent});
  });
  function close(){state.open=false;state.generation++;state.controller?.abort();state.busy=false;controls();}
  function reset(){close();state.items=[];state.csrf='';state.page=1;state.pages=1;clearEditor();$('[data-source-search]').value='';$('[data-source-filter-status]').value='';$('[data-source-list]').replaceChildren();$('[data-source-count]').textContent='';notice('');controls();}
  async function open(){close();state.open=true;await load();}
  window.MentalArticleSourcesAdmin={open,close,reset};
  controls();
})();
