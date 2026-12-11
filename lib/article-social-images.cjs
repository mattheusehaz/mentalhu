'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const {Parser} = require('htmlparser2');

const ROOT = path.resolve(__dirname, '..');
const PIPELINE = 'article-social-jpeg-20261211-1';
const LIMITS = Object.freeze({width:1200,height:630,source_bytes:12*1024*1024,source_pixels:40000000,output_bytes:2*1024*1024,cache_bytes:24*1024*1024,cache_entries:96,concurrency:2,queue:8});
const FALLBACK = '/assets/mental-og.png';
const assetFingerprints = new Map();
const error = code => Object.assign(new Error(code), {code});
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

function positiveId(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  const text = String(value ?? '');
  return /^[1-9]\d{0,18}$/.test(text) && BigInt(text) <= 9223372036854775807n ? text : null;
}

// Repository assets are the only filesystem inputs. Symlinks, encoded paths,
// dot segments, credentials and arbitrary network URLs are never followed.
function checkedAsset(root, url) {
  if (typeof url !== 'string' || !/^\/assets\/[a-zA-Z0-9._/-]+$/.test(url)) return null;
  if (url.slice(1).split('/').some(part => !part || part === '.' || part === '..')) return null;
  const directory = path.resolve(root, 'assets');
  const file = path.resolve(root, url.slice(1));
  if (!file.startsWith(directory + path.sep)) return null;
  try {
    if (fs.realpathSync(file) !== file || fs.realpathSync(directory) !== directory) return null;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 1 || stat.size > LIMITS.source_bytes) return null;
    return {file, stat};
  } catch { return null; }
}

function assetFingerprint(root, url) {
  const asset = checkedAsset(root, url);
  if (!asset) return 'unavailable';
  const stamp = [asset.stat.size,asset.stat.mtimeMs,asset.stat.ctimeMs,asset.stat.ino].join(':');
  const saved = assetFingerprints.get(asset.file);
  if (saved?.stamp === stamp) return saved.hash;
  try {
    const hash = digest(fs.readFileSync(asset.file));
    assetFingerprints.delete(asset.file);
    assetFingerprints.set(asset.file, {stamp,hash});
    while (assetFingerprints.size > 256) assetFingerprints.delete(assetFingerprints.keys().next().value);
    return hash;
  } catch { return 'unavailable'; }
}

function articleSource(article) {
  const mediaId = positiveId(article?.hero_image_id);
  if (mediaId) return {kind:'media',id:mediaId,key:'media:'+mediaId};
  const imagePath = typeof article?.hero_image_path === 'string' ? article.hero_image_path : '';
  const pathId = imagePath.match(/^\/media\/([1-9]\d{0,18})$/)?.[1];
  if (positiveId(pathId)) return {kind:'media',id:pathId,key:'media:'+pathId};
  if (imagePath.startsWith('/assets/')) return {kind:'asset',path:imagePath,key:'asset:'+imagePath};
  return {kind:'none',key:'none'};
}

function articleSocialImage(article, {root=ROOT} = {}) {
  const id = positiveId(article?.id);
  if (!id) return null;
  const source = articleSource(article);
  const changed = article.updated_at ? new Date(article.updated_at) : null;
  const updated = changed && Number.isFinite(changed.getTime()) ? changed.toISOString() : '';
  const fingerprint = source.kind === 'asset' ? assetFingerprint(root,source.path) : source.kind === 'none' ? assetFingerprint(root,FALLBACK) : '';
  const version = digest(JSON.stringify([PIPELINE,id,updated,source.key,fingerprint])).slice(0,24);
  return {url:'/og/articles/'+id+'/'+version+'.jpg',type:'image/jpeg',width:LIMITS.width,height:LIMITS.height,version};
}

function checkSvg(data) {
  const xml = data.toString('utf8');
  if (/<!\s*(?:doctype|entity)\b/i.test(xml) || /@import|\\/i.test(xml)) throw error('SOCIAL_SVG_UNSAFE');
  let valid = true, found = false;
  const parser = new Parser({
    onopentag(name, attributes) {
      name = name.toLowerCase();
      if (name === 'svg') found = true;
      if (['script','foreignobject','iframe','object','embed'].includes(name)) valid = false;
      for (const [attribute,value] of Object.entries(attributes)) {
        if (/^on/i.test(attribute)) valid = false;
        if (/(?:^|:)(?:href|src)$/i.test(attribute) && !/^#[\w:.-]+$/.test(value) && !/^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-zA-Z0-9+/=\s]+$/.test(value)) valid = false;
      }
    }
  }, {xmlMode:true,decodeEntities:true});
  parser.write(xml); parser.end();
  for (const reference of xml.matchAll(/url\s*\(([^)]*)\)/gi)) if (!/^\s*['"]?#[\w:.-]+['"]?\s*$/.test(reference[1])) valid = false;
  if (!valid || !found) throw error('SOCIAL_SVG_UNSAFE');
}

function rasterSignature(data) {
  return data.length >= 12 && (
    data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff ||
    data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ||
    data.toString('ascii',0,4) === 'RIFF' && data.toString('ascii',8,12) === 'WEBP' ||
    /^GIF8[79]a$/.test(data.toString('ascii',0,6)) ||
    data.toString('ascii',4,8) === 'ftyp' && /avif|avis/.test(data.toString('ascii',8,Math.min(data.length,64)))
  );
}

async function prepareSocialImage(data, {trustedSvg=false} = {}) {
  if (!Buffer.isBuffer(data) || !data.length || data.length > LIMITS.source_bytes) throw error('SOCIAL_SOURCE_SIZE');
  const svg = !rasterSignature(data);
  if (svg) {
    if (!trustedSvg) throw error('SOCIAL_SOURCE_FORMAT');
    checkSvg(data);
  }
  const input = {limitInputPixels:LIMITS.source_pixels,failOn:'warning',sequentialRead:true,animated:false};
  try {
    const metadata = await sharp(data,input).timeout({seconds:10}).metadata();
    if (!['jpeg','png','webp','gif','heif','svg'].includes(metadata.format) || metadata.format === 'svg' && !trustedSvg || !metadata.width || !metadata.height || metadata.width*metadata.height > LIMITS.source_pixels) throw error('SOCIAL_SOURCE_FORMAT');
    // Keep the entire photograph, including the top and bottom of portraits.
    // A softened version fills only the unused space in the landscape card.
    const foreground = await sharp(data,input).timeout({seconds:10}).rotate().toColourspace('srgb').flatten({background:'#f7f5ef'})
      .resize(LIMITS.width,LIMITS.height,{fit:'inside',withoutEnlargement:false}).png().toBuffer({resolveWithObject:true});
    let result;
    if (foreground.info.width === LIMITS.width && foreground.info.height === LIMITS.height) {
      result = sharp(foreground.data);
    } else {
      const background = await sharp(foreground.data).timeout({seconds:10}).resize(LIMITS.width,LIMITS.height,{fit:'fill'}).blur(24).modulate({brightness:0.72}).png().toBuffer();
      result = sharp(background).composite([{input:foreground.data,left:Math.floor((LIMITS.width-foreground.info.width)/2),top:Math.floor((LIMITS.height-foreground.info.height)/2)}]);
    }
    const jpeg = await result.timeout({seconds:10}).toColourspace('srgb').removeAlpha().jpeg({quality:86,chromaSubsampling:'4:2:0',progressive:false}).toBuffer();
    if (!jpeg.length || jpeg.length > LIMITS.output_bytes) throw error('SOCIAL_OUTPUT_SIZE');
    return {data:jpeg,width:LIMITS.width,height:LIMITS.height,mime_type:'image/jpeg',bytes:jpeg.length};
  } catch (failure) {
    if (failure.code?.startsWith('SOCIAL_')) throw failure;
    throw error('SOCIAL_SOURCE_INVALID');
  }
}

function createArticleSocialImageService({pool,dbState,root=ROOT,cacheEntries=LIMITS.cache_entries,cacheBytes=LIMITS.cache_bytes,concurrency=LIMITS.concurrency,maxQueue=LIMITS.queue} = {}) {
  const cache = new Map(), pending = new Map(), queue = [];
  let bytes = 0, running = 0, fallback;
  cacheEntries = Math.max(1,Math.min(LIMITS.cache_entries,Math.floor(cacheEntries)||LIMITS.cache_entries));
  cacheBytes = Math.max(LIMITS.output_bytes,Math.min(LIMITS.cache_bytes,Math.floor(cacheBytes)||LIMITS.cache_bytes));
  concurrency = Math.max(1,Math.min(LIMITS.concurrency,Math.floor(concurrency)||LIMITS.concurrency));
  maxQueue = Math.max(0,Math.min(LIMITS.queue,Math.floor(maxQueue)||0));
  const readArticle = async id => (await pool.query("SELECT id,hero_image_id,hero_image_path,updated_at FROM articles WHERE id=$1 AND status='published' AND (published_at IS NULL OR published_at<=now())",[id])).rows[0];

  function schedule(work) {
    if (running >= concurrency && queue.length >= maxQueue) return Promise.reject(error('SOCIAL_BUSY'));
    return new Promise((resolve,reject) => {
      const start = () => {
        running++;
        Promise.resolve().then(work).then(resolve,reject).finally(() => {running--;queue.shift()?.();});
      };
      if (running < concurrency) start(); else queue.push(start);
    });
  }

  async function brandImage() {
    if (!fallback) fallback = (async () => {
      const asset = checkedAsset(root,FALLBACK);
      if (!asset) throw error('SOCIAL_FALLBACK_UNAVAILABLE');
      return prepareSocialImage(await fs.promises.readFile(asset.file));
    })().catch(failure => {fallback=null;throw failure;});
    return fallback;
  }

  async function build(article) {
    const source = articleSource(article);
    let data, trustedSvg = false;
    if (source.kind === 'media') {
      // The article gate was checked before this read. Only its linked hero may
      // be loaded, and the SQL size condition avoids loading arbitrary blobs.
      const media = (await pool.query('SELECT data FROM media WHERE id=$1 AND octet_length(data) BETWEEN 1 AND $2',[source.id,LIMITS.source_bytes])).rows[0];
      data = media?.data;
    } else if (source.kind === 'asset') {
      const asset = checkedAsset(root,source.path);
      if (asset) {
        try {data=await fs.promises.readFile(asset.file);trustedSvg=path.extname(asset.file).toLowerCase()==='.svg';}
        catch { /* Missing repository images use the site artwork. */ }
      }
    }
    if (data) {
      try { return {...await prepareSocialImage(data,{trustedSvg}),fallback:false}; }
      catch { /* A bad photograph must not make its article unshareable. */ }
    }
    return {...await brandImage(),fallback:true};
  }

  function remember(key, value) {
    const old = cache.get(key);
    if (old) {bytes-=old.value.bytes;cache.delete(key);}
    cache.set(key,{value,expires:Date.now()+(value.fallback?60000:30*60*1000)});
    bytes+=value.bytes;
    while (cache.size > cacheEntries || bytes > cacheBytes) {
      const oldest = cache.keys().next().value;
      bytes-=cache.get(oldest).value.bytes;cache.delete(oldest);
    }
  }

  async function imageFor(article, descriptor) {
    const key = descriptor.url, saved = cache.get(key);
    if (saved && saved.expires > Date.now()) {
      cache.delete(key);cache.set(key,saved);
      return {value:saved.value,cached:true};
    }
    if (saved) {bytes-=saved.value.bytes;cache.delete(key);}
    let task = pending.get(key);
    if (!task) {
      task = schedule(async () => {
        const value = await build(article);
        value.etag='"'+digest(value.data)+'"';
        remember(key,value);
        return value;
      }).finally(() => pending.delete(key));
      pending.set(key,task);
    }
    return {value:await task,cached:false};
  }

  const noStore = res => res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
  async function serve(req,res) {
    noStore(res);
    if (!positiveId(req.params.id) || !/^[a-f0-9]{24}$/.test(req.params.version)) return res.status(404).end();
    if (!dbState?.ready) return res.status(503).set('Retry-After','15').end();
    try {
      const article = await readArticle(req.params.id);
      if (!article) return res.status(404).end();
      const descriptor = articleSocialImage(article,{root});
      if (descriptor.version !== req.params.version) return res.status(404).end();
      const result = await imageFor(article,descriptor);
      // Generation can overlap an editor unpublishing or changing the image.
      // Cached responses already used the publication check above.
      if (!result.cached) {
        const current = await readArticle(req.params.id);
        if (!current || articleSocialImage(current,{root}).version !== descriptor.version) return res.status(404).end();
      }
      const value = result.value;
      res.set({'Content-Type':'image/jpeg','Content-Length':String(value.bytes),'Cache-Control':'public, max-age=0, must-revalidate','Cross-Origin-Resource-Policy':'cross-origin','ETag':value.etag});
      if (req.fresh) return res.status(304).end();
      if (req.method === 'HEAD') return res.end();
      return res.send(value.data);
    } catch (failure) {
      noStore(res);
      console.warn('[social-images] Image temporarily unavailable:',failure.code || 'READ_FAILED');
      return res.status(503).set('Retry-After',failure.code==='SOCIAL_BUSY'?'5':'15').end();
    }
  }

  function register(app) { app.route('/og/articles/:id/:version.jpg').head(serve).get(serve); }
  return {register};
}

module.exports = {articleSocialImage,createArticleSocialImageService,prepareSocialImage,LIMITS};
