'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('sharp');
const {prepareProviderPhoto,IMAGE_LIMITS}=require('../lib/provider-photo-images.cjs');
const {cleanMetadata,photoObject,LIMITS}=require('../lib/provider-photos.cjs');

test('real image decode normalizes orientation, strips metadata and makes bounded WebP versions',async()=>{
  const source=await sharp({create:{width:2400,height:1200,channels:3,background:{r:70,g:110,b:160}}}).withMetadata({orientation:6}).jpeg().toBuffer();
  const result=await prepareProviderPhoto({buffer:source,mimetype:'application/octet-stream',originalname:'unsafe.html'});
  assert.equal(result.mime_type,'image/webp');
  assert.equal(result.width,960);assert.equal(result.height,1920);
  assert.equal(result.thumbnail_width,300);assert.equal(result.thumbnail_height,600);
  assert.equal(result.bytes,result.data.length);assert(result.bytes<LIMITS.image_bytes);
  for(const data of [result.data,result.thumbnail_data]) {
    const metadata=await sharp(data).metadata();
    assert.equal(metadata.format,'webp');assert.equal(metadata.exif,undefined);assert.equal(metadata.icc,undefined);assert.equal(metadata.xmp,undefined);assert.equal(metadata.orientation,undefined);
  }
});

test('small PNG and WebP decode without enlargement and never trust the declared file type',async()=>{
  for(const type of ['png','webp']) {
    const source=await sharp({create:{width:48,height:32,channels:4,background:{r:20,g:100,b:55,alpha:0.7}}})[type]().toBuffer();
    const result=await prepareProviderPhoto({buffer:source,mimetype:'image/svg+xml',originalname:'<script>.svg'});
    assert.equal(result.width,48);assert.equal(result.height,32);assert.equal(result.thumbnail_width,48);assert.equal(result.mime_type,'image/webp');
  }
});

test('spoofed, corrupt, excessive and missing upload data cannot enter storage',async()=>{
  const png=await sharp({create:{width:8,height:8,channels:3,background:'red'}}).png().toBuffer();
  const corrupt=Buffer.from(png);const idat=corrupt.indexOf(Buffer.from('IDAT'));assert(idat>0);corrupt[idat+5]^=0xff;
  const enormous=Buffer.from(png);enormous.writeUInt32BE(10000,16);enormous.writeUInt32BE(10000,20);
  for(const source of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),png.subarray(0,40),corrupt,enormous]) {
    await assert.rejects(prepareProviderPhoto({buffer:source,mimetype:'image/png'}),error=>error.code==='INVALID_IMAGE');
  }
  await assert.rejects(prepareProviderPhoto({buffer:Buffer.alloc(IMAGE_LIMITS.image_bytes+1)}),error=>error.code==='IMAGE_TOO_LARGE');
  await assert.rejects(prepareProviderPhoto({buffer:Buffer.alloc(0)}),error=>error.code==='IMAGE_REQUIRED');
});

test('photo metadata rejects ownership fields and invalid limits/order while emitting safe local URLs',()=>{
  assert.deepEqual(cleanMetadata({kind:'cover',alt_text:'  Rendelő  ',caption:'Üdvözlünk!'}),{alt_text:'Rendelő',caption:'Üdvözlünk!'});
  for(const body of [{kind:'cover',listing_id:'2'},{kind:'cover',alt_text:'a'.repeat(201)},{kind:'cover',caption:'x'.repeat(401)},{kind:'cover',alt_text:'bad\0text'},{kind:'whatever'}])assert.throws(()=>cleanMetadata(body));
  assert.throws(()=>cleanMetadata({position:1.5},{},'update'));
  assert.throws(()=>cleanMetadata({position:10},{},'update'));
  const row={id:'11111111-2222-4333-8444-555555555555',listing_id:'12',kind:'cover',position:0,alt_text:'Portré',caption:'',width:100,height:100,bytes:1000,mime_type:'image/webp',thumbnail_width:100,thumbnail_height:100};
  assert.equal(photoObject(row).url,'/provider-photos/'+row.id);
  assert.equal(photoObject(row,{privatePhoto:true}).thumbnail_url,'/api/account/provider-profile/photos/'+row.id+'/file?size=thumb');
  assert.equal(photoObject(row,{privatePhoto:true,admin:true}).url,'/api/admin/directory/listings/12/photos/'+row.id+'/file');
});
