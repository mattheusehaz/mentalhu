'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const express = require('express');
const sharp = require('sharp');
const {articleSocialImage,createArticleSocialImageService,prepareSocialImage,LIMITS} = require('../lib/article-social-images.cjs');

const raster = (width=400,height=600) => sharp({create:{width,height,channels:3,background:{r:40,g:90,b:120}}});
const row = id => ({id:String(id),hero_image_id:String(id),hero_image_path:null,updated_at:'2026-12-11T10:20:30.000Z'});
async function pixel(data,left,top) {return [...await sharp(data).extract({left,top,width:1,height:1}).raw().toBuffer()];}
function red(rgb) {assert(rgb[0]>210 && rgb[1]<40 && rgb[2]<40,JSON.stringify(rgb));}
function blue(rgb) {assert(rgb[2]>210 && rgb[0]<40 && rgb[1]<40,JSON.stringify(rgb));}

test('AVIF, PNG, WebP and JPEG become bounded 1200×630 RGB JPEGs without metadata', async () => {
  for (const format of ['avif','png','webp','jpeg']) {
    const source = await raster()[format]().toBuffer();
    const result = await prepareSocialImage(source);
    assert.equal(result.mime_type,'image/jpeg');assert.equal(result.bytes,result.data.length);
    assert(result.bytes<LIMITS.output_bytes);
    const actual = await sharp(result.data).metadata();
    assert.equal(actual.format,'jpeg');assert.equal(actual.width,1200);assert.equal(actual.height,630);assert.equal(actual.channels,3);
    assert.equal(actual.space,'srgb');assert.equal(actual.exif,undefined);assert.equal(actual.icc,undefined);assert.equal(actual.xmp,undefined);assert.equal(actual.orientation,undefined);
  }
});

test('portraits retain their top and bottom; EXIF orientation is applied before fitting',async () => {
  const top = await sharp({create:{width:400,height:120,channels:3,background:'red'}}).png().toBuffer();
  const bottom = await sharp({create:{width:400,height:120,channels:3,background:'blue'}}).png().toBuffer();
  const portrait = await raster(400,800).composite([{input:top,left:0,top:0},{input:bottom,left:0,top:680}]).png().toBuffer();
  const normal = await prepareSocialImage(portrait);
  red(await pixel(normal.data,600,20));blue(await pixel(normal.data,600,610));
  const upsideDown = await sharp(portrait).withMetadata({orientation:3}).jpeg({quality:95}).toBuffer();
  const oriented = await prepareSocialImage(upsideDown);
  blue(await pixel(oriented.data,600,20));red(await pixel(oriented.data,600,610));
});

test('transparent images flatten to an opaque JPEG and landscape images retain both ends',async () => {
  const wide = await sharp({create:{width:1800,height:400,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([
    {input:await sharp({create:{width:200,height:400,channels:4,background:'red'}}).png().toBuffer(),left:0,top:0},
    {input:await sharp({create:{width:200,height:400,channels:4,background:'blue'}}).png().toBuffer(),left:1600,top:0}
  ]).png().toBuffer();
  const result = await prepareSocialImage(wide);
  red(await pixel(result.data,20,315));blue(await pixel(result.data,1180,315));
  const middle = await pixel(result.data,600,315);assert(middle.every(value=>value>225));
  assert.equal((await sharp(result.data).metadata()).hasAlpha,false);
});

test('trusted repository SVG permits embedded raster images but rejects external resources',async () => {
  const image = await raster(200,100).jpeg().toBuffer();
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630"><image width="1200" height="630" xlink:href="data:image/jpeg;base64,'+image.toString('base64')+'"/></svg>');
  assert.equal((await prepareSocialImage(svg,{trustedSvg:true})).width,1200);
  await assert.rejects(prepareSocialImage(svg),{code:'SOCIAL_SOURCE_FORMAT'});
  for (const reference of ['https://example.test/photo.png','file:///etc/passwd','data:image/svg+xml;base64,PHN2Zy8+']) {
    const external = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><image href="'+reference+'"/></svg>');
    await assert.rejects(prepareSocialImage(external,{trustedSvg:true}),{code:'SOCIAL_SVG_UNSAFE'});
  }
  const legacy = fs.readFileSync(path.join(__dirname,'../assets/mental-research-s00103-026-04330-7.svg'));
  assert.equal((await prepareSocialImage(legacy,{trustedSvg:true})).mime_type,'image/jpeg');
});

test('bad, excessive and unsupported input fails before a public derivative is cached',async () => {
  await assert.rejects(prepareSocialImage(Buffer.alloc(0)),{code:'SOCIAL_SOURCE_SIZE'});
  await assert.rejects(prepareSocialImage(Buffer.alloc(LIMITS.source_bytes+1)),{code:'SOCIAL_SOURCE_SIZE'});
  await assert.rejects(prepareSocialImage(Buffer.from('<html>Not an image</html>')),{code:'SOCIAL_SOURCE_FORMAT'});
  const png = await raster(20,20).png().toBuffer();
  await assert.rejects(prepareSocialImage(png.subarray(0,40)),{code:'SOCIAL_SOURCE_INVALID'});
  const enormous = Buffer.from(png);enormous.writeUInt32BE(50000,16);enormous.writeUInt32BE(50000,20);
  await assert.rejects(prepareSocialImage(enormous),failure=>failure.code==='SOCIAL_SOURCE_INVALID' || failure.code==='SOCIAL_SOURCE_FORMAT');
});

test('version URLs normalize dates and change on hero/revision or static asset content changes',async () => {
  const original = row(10), descriptor = articleSocialImage(original);
  assert.match(descriptor.url,/^\/og\/articles\/10\/[a-f0-9]{24}\.jpg$/);
  assert.equal(articleSocialImage({...original,updated_at:new Date(original.updated_at)}).url,descriptor.url);
  assert.notEqual(articleSocialImage({...original,hero_image_id:'11'}).url,descriptor.url);
  assert.notEqual(articleSocialImage({...original,updated_at:'2026-12-11T10:21:30Z'}).url,descriptor.url);
  for (const id of [null,undefined,'0','-1','1x','9223372036854775808',Number.MAX_SAFE_INTEGER+1]) assert.equal(articleSocialImage({...original,id}),null);
  assert.equal(articleSocialImage({...original,hero_image_id:null,hero_image_path:'/media/10'}).url,descriptor.url);
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'mental-social-assets-'));
  try {
    fs.mkdirSync(path.join(root,'assets'));
    const imagePath = path.join(root,'assets','hero.png');
    fs.writeFileSync(imagePath,await raster(20,20).png().toBuffer());
    const article = {...original,hero_image_id:null,hero_image_path:'/assets/hero.png'};
    const before = articleSocialImage(article,{root}).url;
    fs.writeFileSync(imagePath,await sharp({create:{width:30,height:30,channels:3,background:'red'}}).png().toBuffer());
    assert.notEqual(articleSocialImage(article,{root}).url,before);
    const outside = path.join(root,'outside.png');fs.writeFileSync(outside,fs.readFileSync(imagePath));
    fs.symlinkSync(outside,path.join(root,'assets','link.png'));
    const link = {...article,hero_image_path:'/assets/link.png'};
    const linkedBefore = articleSocialImage(link,{root}).url;
    fs.writeFileSync(outside,await raster(40,40).png().toBuffer());
    assert.equal(articleSocialImage(link,{root}).url,linkedBefore,'A symlink target is never opened or fingerprinted');
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('concurrent requests share one conversion and the cache evicts old article images',async () => {
  const source = await raster(40,60).png().toBuffer();
  let mediaReads = 0;
  const pool = {async query(sql,params) {
    if (sql.startsWith('SELECT id,')) return {rows:[row(params[0])]};
    if (sql.startsWith('SELECT data')) {mediaReads++;return {rows:[{data:source}]};}
    throw new Error('Unexpected query');
  }};
  const app = express();createArticleSocialImageService({pool,dbState:{ready:true},cacheEntries:2}).register(app);
  const server = app.listen(0,'127.0.0.1');await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const request = async id => {const response=await fetch(base+articleSocialImage(row(id)).url);assert.equal(response.status,200);await response.arrayBuffer();};
  try {
    await Promise.all(Array.from({length:8},()=>request(1)));assert.equal(mediaReads,1);
    await request(2);await request(1);assert.equal(mediaReads,2);
    await request(3);await request(2);assert.equal(mediaReads,4);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('a full conversion queue returns retryable503 and transient source errors are not cached',async () => {
  const source = await raster(40,60).png().toBuffer();
  let unblock, signalStarted, failSource = false, mediaReads = 0;
  const started = new Promise(resolve=>{signalStarted=resolve;});
  const blocked = new Promise(resolve=>{unblock=resolve;});
  const pool = {async query(sql,params) {
    if (sql.startsWith('SELECT id,')) return {rows:[row(params[0])]};
    mediaReads++;
    if (params[0]==='1') {signalStarted();await blocked;}
    if (failSource) throw Object.assign(new Error('Temporary database issue'),{code:'TEST_TRANSIENT'});
    return {rows:[{data:source}]};
  }};
  const app = express();createArticleSocialImageService({pool,dbState:{ready:true},concurrency:1,maxQueue:0}).register(app);
  const server = app.listen(0,'127.0.0.1');await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const request = id=>fetch(base+articleSocialImage(row(id)).url);
  try {
    const first = request(1);await started;
    const busy = await request(2);assert.equal(busy.status,503);assert.equal(busy.headers.get('retry-after'),'5');assert.match(busy.headers.get('cache-control'),/no-store/);
    unblock();assert.equal((await first).status,200);
    failSource=true;assert.equal((await request(2)).status,503);
    failSource=false;assert.equal((await request(2)).status,200);assert.equal(mediaReads,3);
  } finally {unblock();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
