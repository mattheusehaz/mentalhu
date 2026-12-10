'use strict';

const net=require('node:net');
const TYPES=Object.freeze({database:'Kutatási adatbázis',journal:'Tudományos folyóirat',institution:'Kutatóintézet / hivatalos szerv',news:'Kutatási hírek',other:'Egyéb forrás'});
const LIMITS=Object.freeze({name:200,url:2048,description:1500,admin_notes:4000,sources:1000});
const FIELDS='id,name,url,source_type,description,admin_notes,enabled,priority,origin,origin_reference,revision,created_at,updated_at';
const fail=(code,message,status=400)=>Object.assign(new Error(message),{code,status});
const validId=value=>/^[1-9]\d{0,18}$/.test(String(value||''))&&BigInt(value)<=9223372036854775807n;
const text=(value,key)=>{
  if(typeof value!=='string'||value.length>LIMITS[key]||/[\0-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw fail('INVALID_SOURCE_TEXT','A forrás szöveges mezői túl hosszúak vagy érvénytelen karaktert tartalmaznak.');
  return value.trim();
};

function publicSourceUrl(value) {
  if(typeof value!=='string'||value.length>LIMITS.url||/[\s\u0000-\u001f\u007f\\]/.test(value))throw fail('INVALID_SOURCE_URL','Teljes, nyilvános http:// vagy https:// forráscímet adj meg.');
  let url;
  try {url=new URL(value);}catch{throw fail('INVALID_SOURCE_URL','Teljes, nyilvános http:// vagy https:// forráscímet adj meg.');}
  const host=url.hostname.replace(/^\[|\]$/g,'').toLowerCase();
  // Only passive links are stored, but local/private addresses should never be
  // offered to the watcher or opened from an editorial source list.
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!host.includes('.')||net.isIP(host)||/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)||url.port)throw fail('INVALID_SOURCE_URL','Nyilvános weboldal címét add meg, bejelentkezési adatok és egyedi port nélkül.');
  url.hash='';
  if(url.href.length>LIMITS.url)throw fail('INVALID_SOURCE_URL','A forrás címe legfeljebb 2048 karakter lehet.');
  return url.href;
}

function sourceInput(body,{update=false}={}) {
  if(!body||typeof body!=='object'||Array.isArray(body))throw fail('INVALID_SOURCE','Érvénytelen forrásadatok.');
  const allowed=new Set(['name','url','source_type','description','admin_notes','enabled','priority',...(update?['revision']:[])]);
  if(Object.keys(body).some(key=>!allowed.has(key)))throw fail('INVALID_SOURCE_FIELD','A forráshoz nem tartozó mezőt adtál meg.');
  const name=text(body.name,'name');
  if(!name||/[\r\n]/.test(name))throw fail('INVALID_SOURCE_NAME','Adj meg egy legfeljebb 200 karakteres forrásnevet.');
  if(!Object.hasOwn(TYPES,body.source_type))throw fail('INVALID_SOURCE_TYPE','Válassz forrástípust.');
  if(typeof body.enabled!=='boolean')throw fail('INVALID_SOURCE_STATUS','Válassz aktív vagy szüneteltetett állapotot.');
  if(!Number.isInteger(body.priority)||body.priority<1||body.priority>100)throw fail('INVALID_SOURCE_PRIORITY','A sorrend 1 és 100 közötti egész szám legyen.');
  if(update&&(!Number.isSafeInteger(body.revision)||body.revision<1))throw fail('SOURCE_REVISION_REQUIRED','A forrás mentéséhez töltsd be újra az aktuális változatot.',409);
  return {name,url:publicSourceUrl(body.url),source_type:body.source_type,description:text(body.description??'','description'),admin_notes:text(body.admin_notes??'','admin_notes'),enabled:body.enabled,priority:body.priority,...(update?{revision:body.revision}:{})};
}

function publicSource(row) {
  return {id:row.id,name:row.name,url:row.url,source_type:row.source_type,description:row.description,priority:row.priority};
}

function createArticleSourceService({pool,dbState,auth,accounts,audit=()=>{}}) {
  const headers=res=>res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'});
  const log=(action,row,actor)=>{try{Promise.resolve(audit('source_'+action,'article_source',row.id,actor,{name:row.name,enabled:row.enabled,revision:row.revision})).catch(()=>{});}catch{}};
  async function transaction(fn) {
    const client=await pool.connect();
    try {await client.query('BEGIN');const result=await fn(client);await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
  async function list(query={}) {
    const values=[],terms=[];
    const q=typeof query.q==='string'?query.q.trim().slice(0,200):'';
    if(q){values.push('%'+q.replace(/[\\%_]/g,'\\$&')+'%');terms.push('(name ILIKE $1 OR url ILIKE $1 OR description ILIKE $1 OR admin_notes ILIKE $1)');}
    if(['active','inactive'].includes(query.status)){values.push(query.status==='active');terms.push('enabled=$'+values.length);}
    const where=terms.length?' WHERE '+terms.join(' AND '):'';
    const total=Number((await pool.query('SELECT count(*)::int AS total FROM article_sources'+where,values)).rows[0].total);
    const pages=Math.max(1,Math.ceil(total/50)),page=Math.min(pages,/^[1-9]\d{0,5}$/.test(String(query.page||''))?Number(query.page):1);
    const items=(await pool.query('SELECT '+FIELDS+' FROM article_sources'+where+' ORDER BY priority,lower(name),id LIMIT 50 OFFSET $'+(values.length+1),[...values,(page-1)*50])).rows;
    return {items,total,page,pages,page_size:50,types:TYPES,limits:LIMITS};
  }
  async function active() {
    const items=(await pool.query('SELECT id,name,url,source_type,description,priority FROM article_sources WHERE enabled ORDER BY priority,lower(name),id LIMIT $1',[LIMITS.sources])).rows.map(publicSource);
    return {items,total:items.length,registry:'MENTÁL.hu kutatásfigyelő',selection_note:'A lista a kutatásfigyelő szerkesztett kiinduló forrásait tartalmazza. A központi eredményeket mindig az eredeti tudományos közleményben kell ellenőrizni.'};
  }
  async function create(body,actor='admin') {
    const input=sourceInput(body);
    const row=await transaction(async client=>{
      await client.query('LOCK TABLE article_sources IN SHARE ROW EXCLUSIVE MODE');
      if(Number((await client.query('SELECT count(*)::int AS total FROM article_sources')).rows[0].total)>=LIMITS.sources)throw fail('SOURCE_LIMIT','Legfeljebb 1000 forrás tárolható.',409);
      return (await client.query('INSERT INTO article_sources(name,url,source_type,description,admin_notes,enabled,priority) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING '+FIELDS,[input.name,input.url,input.source_type,input.description,input.admin_notes,input.enabled,input.priority])).rows[0];
    });
    log('created',row,actor);return row;
  }
  async function update(id,body,actor='admin') {
    if(!validId(id))throw fail('SOURCE_NOT_FOUND','A forrás nem található.',404);
    const input=sourceInput(body,{update:true});
    const row=await transaction(async client=>{
      const current=(await client.query('SELECT id,revision FROM article_sources WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!current)throw fail('SOURCE_NOT_FOUND','A forrás nem található.',404);
      if(current.revision!==input.revision)throw fail('SOURCE_CHANGED','Ezt a forrást közben módosították. Töltsd be újra, majd ismételd meg a módosítást.',409);
      return (await client.query('UPDATE article_sources SET name=$2,url=$3,source_type=$4,description=$5,admin_notes=$6,enabled=$7,priority=$8,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING '+FIELDS,[id,input.name,input.url,input.source_type,input.description,input.admin_notes,input.enabled,input.priority])).rows[0];
    });
    log('updated',row,actor);return row;
  }
  async function remove(id,body,actor='admin') {
    if(!validId(id))throw fail('SOURCE_NOT_FOUND','A forrás nem található.',404);
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(key=>key!=='revision')||!Number.isSafeInteger(body.revision)||body.revision<1)throw fail('SOURCE_REVISION_REQUIRED','A törléshez töltsd be újra az aktuális forrást.',409);
    const row=await transaction(async client=>{
      const current=(await client.query('SELECT '+FIELDS+' FROM article_sources WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!current)throw fail('SOURCE_NOT_FOUND','A forrás nem található.',404);
      if(current.revision!==body.revision)throw fail('SOURCE_CHANGED','Ezt a forrást közben módosították. Töltsd be újra a törlés előtt.',409);
      await client.query('DELETE FROM article_sources WHERE id=$1',[id]);return current;
    });
    log('deleted',row,actor);return {ok:true};
  }
  function wrap(fn,{write=false}={}) {return async(req,res)=>{
    headers(res);
    if(!dbState.ready)return res.status(503).json({code:'SOURCES_UNAVAILABLE',error:'A cikkforrások most nem érhetők el.'});
    try {if(write){accounts.protect(req);if(!req.is('application/json'))throw fail('JSON_REQUIRED','Érvénytelen kérésformátum.',415);}await fn(req,res);}
    catch(error){
      const duplicate=error.code==='23505',status=error.status||error.httpStatus,known=Number(status)>=400&&Number(status)<500;
      if(!duplicate&&!known)console.error('[article-sources]',/^[A-Z0-9_]{2,50}$/.test(error.code||'')?error.code:'READ_WRITE_FAILED');
      const knownMessage=error.code==='FORM_EXPIRED'?'A munkamenet biztonsági ellenőrzése lejárt. Frissítsd a listát, majd próbáld újra.':error.code==='ORIGIN_REJECTED'?'A művelet csak a MENTÁL.hu adminfelületéről indítható.':error.message;
      res.status(duplicate?409:known?status:503).json({code:duplicate?'SOURCE_EXISTS':known?error.code:'SOURCES_UNAVAILABLE',error:duplicate?'Ez a forráscím már szerepel a listában. Nyisd meg a meglévő bejegyzést.':known?knownMessage:'A cikkforrások most nem kezelhetők. Próbáld újra később.'});
    }
  };}
  function register(app) {
    if(typeof auth!=='function'||typeof accounts?.protect!=='function'||typeof accounts?.csrfFor!=='function')throw new Error('ARTICLE_SOURCE_AUTH_REQUIRED');
    const privateHeaders=(_req,res,next)=>{headers(res);next();};
    app.get('/api/public/article-sources',wrap(async(_req,res)=>res.json(await active())));
    app.get('/api/admin/article-sources',privateHeaders,auth,wrap(async(req,res)=>res.json({...await list(req.query),csrf_token:accounts.csrfFor(req,res)})));
    app.post('/api/admin/article-sources',privateHeaders,auth,wrap(async(req,res)=>res.status(201).json({item:await create(req.body,req.user?.email)}),{write:true}));
    app.put('/api/admin/article-sources/:id',privateHeaders,auth,wrap(async(req,res)=>res.json({item:await update(req.params.id,req.body,req.user?.email)}),{write:true}));
    app.delete('/api/admin/article-sources/:id',privateHeaders,auth,wrap(async(req,res)=>res.json(await remove(req.params.id,req.body,req.user?.email)),{write:true}));
  }
  return {register,list,active,create,update,remove};
}

module.exports={createArticleSourceService,sourceInput,publicSourceUrl,publicSource,TYPES,LIMITS};
