'use strict';

const crypto=require('node:crypto');
const multer=require('multer');
const {rateLimit}=require('express-rate-limit');
const {IMAGE_LIMITS,prepareProviderPhoto}=require('./provider-photo-images.cjs');

const LIMITS=Object.freeze({gallery:10,image_bytes:IMAGE_LIMITS.image_bytes,alt_text:200,caption:400});
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const META_FIELDS='id,listing_id,kind,position,mime_type,bytes,width,height,thumbnail_width,thumbnail_height,alt_text,caption';
const fail=(code,message,httpStatus=400)=>Object.assign(new Error(message),{code,httpStatus});
const validId=value=>/^[1-9]\d{0,18}$/.test(String(value||''))&&BigInt(value)<=9223372036854775807n;
const emptyPublic=()=>({cover_photo:null,photos:[]});

function cleanMetadata(body,previous={},mode='upload') {
  if(!body||typeof body!=='object'||Array.isArray(body))throw fail('INVALID_PHOTO','Érvénytelen képadatok.');
  const allowed=new Set(['kind','alt_text','caption',...(mode==='update'?['position']:[])]);
  if(Object.keys(body).some(key=>!allowed.has(key)))throw fail('INVALID_PHOTO_FIELD','A képhez nem tartozó mezőt adtál meg.');
  const result={};
  for(const key of ['alt_text','caption']) {
    const value=Object.hasOwn(body,key)?body[key]:previous[key]||'';
    if(typeof value!=='string'||value.length>LIMITS[key]||/[\0\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(value))throw fail('INVALID_PHOTO_TEXT','A képleírás legfeljebb 200, a képaláírás legfeljebb 400 karakter lehet.');
    result[key]=value.trim();
  }
  if(mode==='upload'&&!['cover','gallery'].includes(body.kind))throw fail('INVALID_PHOTO_KIND','Válassz főképet vagy galériaképet.');
  if(mode==='update'&&Object.hasOwn(body,'kind')&&body.kind!=='cover')throw fail('INVALID_PHOTO_KIND','A galériaképet főképpé állíthatod.');
  if(mode==='update'&&Object.hasOwn(body,'position')&&(!Number.isInteger(body.position)||body.position<0||body.position>=LIMITS.gallery))throw fail('INVALID_PHOTO_POSITION','Érvénytelen képsorrend.');
  return result;
}

function photoObject(row,{admin=false,privatePhoto=false}={}) {
  const base=admin?'/api/admin/directory/listings/'+row.listing_id+'/photos/':'/api/account/provider-profile/photos/';
  const url=privatePhoto?base+row.id+'/file':'/provider-photos/'+row.id;
  return {id:row.id,kind:row.kind,position:row.position,alt_text:row.alt_text,caption:row.caption,width:row.width,height:row.height,
    bytes:row.bytes,mime_type:row.mime_type,url,preview_url:url,thumbnail_url:privatePhoto?url+'?size=thumb':url+'/thumb',thumbnail_width:row.thumbnail_width,thumbnail_height:row.thumbnail_height};
}

function createProviderPhotoService({pool,dbState,auth,accounts,audit=()=>{}}) {
  let uploadsInProgress=0;
  const privateHeaders=res=>res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'});
  async function transaction(fn) {
    const c=await pool.connect();
    try {await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value;}
    catch(error){await c.query('ROLLBACK').catch(()=>{});throw error;}
    finally{c.release();}
  }
  async function context(c,scope,{lock=false,required=false}={}) {
    let listing,account=null;
    if(scope.admin) {
      if(!validId(scope.listingId))throw fail('PROFILE_NOT_FOUND','Az adatlap nem található.',404);
      listing=(await c.query('SELECT id,name,status,slug FROM directory_listings WHERE id=$1'+(lock?' FOR UPDATE':''),[scope.listingId])).rows[0];
      if(!listing)throw fail('PROFILE_NOT_FOUND','Az adatlap nem található.',404);
    } else {
      if(!validId(scope.accountId))throw fail('LOGIN_REQUIRED','Jelentkezz be a MENTÁL.hu-fiókodba.',401);
      account=(await c.query('SELECT id,email,provider_profile_started_at,email_verified_at,disabled_at FROM provider_accounts WHERE id=$1'+(lock?' FOR UPDATE':''),[scope.accountId])).rows[0];
      if(!account||!account.email_verified_at||account.disabled_at)throw fail('LOGIN_REQUIRED','Jelentkezz be újra a MENTÁL.hu-fiókodba.',401);
      if(!account.provider_profile_started_at)throw fail('PROVIDER_PROFILE_REQUIRED','Előbb indítsd el a szolgáltatói adatlapodat.',403);
      listing=(await c.query('SELECT l.id,l.name,l.status,l.slug FROM provider_listing_owners o JOIN directory_listings l ON l.id=o.listing_id WHERE o.account_id=$1'+(lock?' FOR UPDATE OF l':''),[account.id])).rows[0];
      if(!listing&&required)throw fail('PROFILE_REQUIRED','A képfeltöltés előtt mentsd el az adatlapodat.',409);
    }
    return {listing,account,scope};
  }
  async function rows(c,listingId) {
    return (await c.query('SELECT '+META_FIELDS+' FROM provider_profile_photos WHERE listing_id=$1 ORDER BY kind,position,created_at,id',[listingId])).rows;
  }
  async function envelope(c,ctx) {
    const pictures=ctx.listing?await rows(c,ctx.listing.id):[];
    return {listing_id:ctx.listing?.id||null,photos:{cover:pictures.find(p=>p.kind==='cover')?photoObject(pictures.find(p=>p.kind==='cover'),{privatePhoto:true,admin:ctx.scope.admin}):null,
      gallery:pictures.filter(p=>p.kind==='gallery').map(p=>photoObject(p,{privatePhoto:true,admin:ctx.scope.admin})),limits:LIMITS}};
  }
  async function get(scope) {return envelope(pool,await context(pool,scope));}
  async function record(c,ctx,action,details={}) {
    await c.query('UPDATE directory_listings SET updated_at=now() WHERE id=$1',[ctx.listing.id]);
    if(ctx.account)await c.query('INSERT INTO provider_account_events(account_id,event_type,actor,details) VALUES($1,$2,$3,$4)',[ctx.account.id,'profile_photo_'+action,'provider',{listing_id:ctx.listing.id,...details}]);
    try {Promise.resolve(audit('profile_photo_'+action,'directory_listing',ctx.listing.id,ctx.scope.actor||ctx.account?.email||'admin',details)).catch(()=>{});}catch{}
  }
  async function resequence(c,pictures) {
    for(let i=0;i<pictures.length;i++)if(pictures[i].position!==i)await c.query('UPDATE provider_profile_photos SET position=$2,updated_at=now() WHERE id=$1',[pictures[i].id,i]);
  }
  async function upload(scope,body,file) {
    const metadata=cleanMetadata(body);
    // Fail ownership/profile checks before starting an expensive image decode.
    const before=await context(pool,scope,{required:true});
    if(body.kind==='gallery'&&(await rows(pool,before.listing.id)).filter(p=>p.kind==='gallery').length>=LIMITS.gallery)throw fail('PHOTO_LIMIT_REACHED','Legfeljebb tíz galériaképet tölthetsz fel.',409);
    const prepared=await prepareProviderPhoto(file);
    return transaction(async c=>{
      const ctx=await context(c,scope,{lock:true,required:true}),pictures=await rows(c,ctx.listing.id);
      const gallery=pictures.filter(p=>p.kind==='gallery');
      if(body.kind==='gallery'&&gallery.length>=LIMITS.gallery)throw fail('PHOTO_LIMIT_REACHED','Legfeljebb tíz galériaképet tölthetsz fel.',409);
      if(body.kind==='cover') {
        await c.query("DELETE FROM provider_profile_photos WHERE listing_id=$1 AND kind='cover'",[ctx.listing.id]);
        await c.query('UPDATE directory_listings SET profile_image_id=NULL WHERE id=$1',[ctx.listing.id]);
      }
      const id=crypto.randomUUID();
      await c.query('INSERT INTO provider_profile_photos(id,listing_id,kind,position,mime_type,data,bytes,width,height,thumbnail_data,thumbnail_width,thumbnail_height,alt_text,caption) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
        [id,ctx.listing.id,body.kind,body.kind==='cover'?0:gallery.length,prepared.mime_type,prepared.data,prepared.bytes,prepared.width,prepared.height,prepared.thumbnail_data,prepared.thumbnail_width,prepared.thumbnail_height,metadata.alt_text,metadata.caption]);
      await record(c,ctx,'uploaded',{photo_id:id,kind:body.kind,bytes:prepared.bytes});
      return envelope(c,ctx);
    });
  }
  async function update(scope,id,body) {
    if(!UUID.test(String(id||'')))throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
    return transaction(async c=>{
      const ctx=await context(c,scope,{lock:true,required:true}),pictures=await rows(c,ctx.listing.id),photo=pictures.find(p=>p.id===id);
      if(!photo)throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
      const metadata=cleanMetadata(body,photo,'update');
      if(Object.hasOwn(body,'position')&&(photo.kind!=='gallery'||body.kind==='cover'))throw fail('INVALID_PHOTO_POSITION','Csak galériaképek sorrendje módosítható.');
      await c.query('UPDATE provider_profile_photos SET alt_text=$2,caption=$3,updated_at=now() WHERE id=$1',[id,metadata.alt_text,metadata.caption]);
      const gallery=pictures.filter(p=>p.kind==='gallery');
      if(body.kind==='cover'&&photo.kind==='gallery') {
        const cover=pictures.find(p=>p.kind==='cover');
        if(cover)await c.query("UPDATE provider_profile_photos SET kind='gallery',position=$2,updated_at=now() WHERE id=$1",[cover.id,photo.position]);
        await c.query("UPDATE provider_profile_photos SET kind='cover',position=0,updated_at=now() WHERE id=$1",[id]);
        await c.query('UPDATE directory_listings SET profile_image_id=NULL WHERE id=$1',[ctx.listing.id]);
        if(!cover)await resequence(c,gallery.filter(p=>p.id!==id));
      } else if(Object.hasOwn(body,'position')) {
        if(body.position>=gallery.length)throw fail('INVALID_PHOTO_POSITION','A kiválasztott hely nincs a galériában.');
        const reordered=gallery.filter(p=>p.id!==id);reordered.splice(body.position,0,photo);await resequence(c,reordered);
      }
      await record(c,ctx,'updated',{photo_id:id});
      return envelope(c,ctx);
    });
  }
  async function remove(scope,id) {
    if(!UUID.test(String(id||'')))throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
    return transaction(async c=>{
      const ctx=await context(c,scope,{lock:true,required:true});
      const deleted=(await c.query('DELETE FROM provider_profile_photos WHERE listing_id=$1 AND id=$2 RETURNING kind',[ctx.listing.id,id])).rows[0];
      if(!deleted)throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
      if(deleted.kind==='cover')await c.query('UPDATE directory_listings SET profile_image_id=NULL WHERE id=$1',[ctx.listing.id]);
      await resequence(c,(await rows(c,ctx.listing.id)).filter(p=>p.kind==='gallery'));
      await record(c,ctx,'deleted',{photo_id:id});
      return envelope(c,ctx);
    });
  }
  async function privateImage(scope,id,{thumbnail=false}={}) {
    if(!UUID.test(String(id||'')))throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
    const ctx=await context(pool,scope,{required:true});
    const row=(await pool.query('SELECT id,mime_type,'+(thumbnail?'thumbnail_data':'data')+' AS data FROM provider_profile_photos WHERE listing_id=$1 AND id=$2',[ctx.listing.id,id])).rows[0];
    if(!row)throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
    return row;
  }
  const visible=`l.status='published' AND mental_listing_entitled(l.id) AND NOT EXISTS(SELECT 1 FROM provider_listing_owners o JOIN provider_accounts a ON a.id=o.account_id WHERE o.listing_id=l.id AND (a.disabled_at IS NOT NULL OR a.email_verified_at IS NULL))`;
  async function publicForListings(ids,{gallery=true}={}) {
    const selected=[...new Set((Array.isArray(ids)?ids:[]).filter(validId).map(String))].slice(0,500);
    const result=new Map(selected.map(id=>[id,emptyPublic()]));
    if(!selected.length)return result;
    const pictures=(await pool.query('SELECT '+META_FIELDS.split(',').map(f=>'p.'+f).join(',')+' FROM provider_profile_photos p JOIN directory_listings l ON l.id=p.listing_id WHERE p.listing_id=ANY($1::bigint[]) AND '+visible+(gallery?'':" AND p.kind='cover'")+' ORDER BY p.listing_id,p.kind,p.position,p.created_at,p.id',[selected])).rows;
    for(const photo of pictures) {
      const entry=result.get(String(photo.listing_id));
      if(photo.kind==='cover')entry.cover_photo=photoObject(photo);else entry.photos.push(photoObject(photo));
    }
    return result;
  }
  async function publicForListing(id) {return (await publicForListings([id])).get(String(id))||emptyPublic();}
  async function publicImage(id,{thumbnail=false}={}) {
    if(!UUID.test(String(id||'')))throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
    const row=(await pool.query('SELECT p.id,p.mime_type,p.'+(thumbnail?'thumbnail_data':'data')+' AS data FROM provider_profile_photos p JOIN directory_listings l ON l.id=p.listing_id WHERE p.id=$1 AND '+visible,[id])).rows[0];
    if(!row)throw fail('PHOTO_NOT_FOUND','A kép nem található.',404);
    return row;
  }
  function respondError(res,error) {
    const multerError=error instanceof multer.MulterError;
    const known=Number(error.httpStatus)>=400&&Number(error.httpStatus)<500;
    const code=multerError?(error.code==='LIMIT_FILE_SIZE'?'IMAGE_TOO_LARGE':'INVALID_IMAGE_UPLOAD'):known?error.code:'PHOTOS_UNAVAILABLE';
    if(!known&&!multerError)console.error('[provider-photos]',/^[A-Z0-9_]{2,50}$/.test(error.code||'')?error.code:'PHOTO_ERROR');
    res.status(multerError?400:known?error.httpStatus:503).json({code,error:multerError?(error.code==='LIMIT_FILE_SIZE'?'Legfeljebb 5 MB-os képet tölts fel.':'Egyszerre egy JPG, PNG vagy WebP képet tölts fel.'):known?error.message:'A képek most nem kezelhetők. Próbáld újra később.'});
  }
  function wrap(fn,{write=false}={}) {return async(req,res)=>{
    privateHeaders(res);
    if(!dbState.ready)return res.status(503).json({code:'PHOTOS_UNAVAILABLE',error:'A képek átmenetileg nem érhetők el.'});
    try {if(write)accounts.protect(req);await fn(req,res);}catch(error){respondError(res,error);}
  };}
  function sendImage(res,row) {
    res.set({'X-Content-Type-Options':'nosniff','Content-Disposition':'inline; filename="provider-photo-'+row.id+'.webp"','Cross-Origin-Resource-Policy':'same-origin'}).type('image/webp').send(row.data);
  }
  function register(app) {
    const uploadLimiter=rateLimit({windowMs:15*60000,limit:60,standardHeaders:true,legacyHeaders:false,handler:(_req,res)=>{privateHeaders(res);res.status(429).json({code:'RATE_LIMITED',error:'Túl sok képfeltöltés. Próbáld újra később.'});}});
    const multipart=multer({storage:multer.memoryStorage(),limits:{fileSize:LIMITS.image_bytes,files:1,fields:3,fieldSize:2000,parts:5}}).single('file');
    const uploadHandler=scopeFor=>wrap(async(req,res)=>{
      if(uploadsInProgress>=2)throw fail('UPLOAD_BUSY','Most több kép feldolgozása zajlik. Pár másodperc múlva próbáld újra.',429);
      uploadsInProgress++;
      try {
        await context(pool,scopeFor(req),{required:true});
        await new Promise((resolve,reject)=>multipart(req,res,error=>error?reject(error):resolve()));
        res.status(201).json(await upload(scopeFor(req),req.body||{},req.file));
      } finally {uploadsInProgress--;}
    },{write:true});
    const addRoutes=(base,guard,scopeFor)=>{
      const headers=(_req,res,next)=>{privateHeaders(res);next();};
      app.get(base,headers,guard,wrap(async(req,res)=>res.json(await get(scopeFor(req)))));
      app.post(base,headers,uploadLimiter,guard,uploadHandler(scopeFor));
      app.get(base+'/:photoId/file',headers,guard,wrap(async(req,res)=>sendImage(res,await privateImage(scopeFor(req),req.params.photoId,{thumbnail:req.query.size==='thumb'}))));
      app.patch(base+'/:photoId',headers,guard,wrap(async(req,res)=>res.json(await update(scopeFor(req),req.params.photoId,req.body||{})),{write:true}));
      app.delete(base+'/:photoId',headers,guard,wrap(async(req,res)=>res.json(await remove(scopeFor(req),req.params.photoId)),{write:true}));
    };
    for(const base of ['/api/account/provider-profile/photos','/api/provider/profile/photos'])addRoutes(base,accounts.requireAccount,req=>({accountId:req.providerUser.id}));
    if(auth)addRoutes('/api/admin/directory/listings/:listingId/photos',auth,req=>({admin:true,listingId:req.params.listingId,actor:req.user?.email||'admin'}));
    app.get('/provider-photos/:photoId/thumb',wrap(async(req,res)=>sendImage(res,await publicImage(req.params.photoId,{thumbnail:true}))));
    app.get('/provider-photos/:photoId',wrap(async(req,res)=>sendImage(res,await publicImage(req.params.photoId))));
  }
  return {register,publicForListing,publicForListings,publicImage,
    getPhotos:accountId=>get({accountId}),uploadPhoto:(accountId,body,file)=>upload({accountId},body,file),updatePhoto:(accountId,id,body)=>update({accountId},id,body),deletePhoto:(accountId,id)=>remove({accountId},id),privateImage:(accountId,id,options)=>privateImage({accountId},id,options),
    adminGetPhotos:listingId=>get({admin:true,listingId}),adminUploadPhoto:(listingId,body,file,actor)=>upload({admin:true,listingId,actor},body,file),adminUpdatePhoto:(listingId,id,body,actor)=>update({admin:true,listingId,actor},id,body),adminDeletePhoto:(listingId,id,actor)=>remove({admin:true,listingId,actor},id)};
}

module.exports={createProviderPhotoService,LIMITS,cleanMetadata,photoObject};
