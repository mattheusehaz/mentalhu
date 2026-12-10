'use strict';

const sharp = require('sharp');
const {inspectMedia} = require('./mcp-media.cjs');

const IMAGE_LIMITS = Object.freeze({image_bytes:5*1024*1024,max_pixels:40000000,max_edge:1920,thumbnail_edge:600});
const fail = (code,message,httpStatus=400)=>Object.assign(new Error(message),{code,httpStatus});

// Re-encoding decodes the whole source, applies its EXIF orientation, and drops
// EXIF/GPS, comments and other source metadata. Neither a client MIME type nor
// the original filename can determine what the public image endpoint serves.
async function prepareProviderPhoto(file) {
  if(!Buffer.isBuffer(file?.buffer)||!file.buffer.length)throw fail('IMAGE_REQUIRED','Válassz egy JPG, PNG vagy WebP képet.');
  if(file.buffer.length>IMAGE_LIMITS.image_bytes)throw fail('IMAGE_TOO_LARGE','Legfeljebb 5 MB-os képet tölts fel.');
  try {
    const inspected=inspectMedia(file.buffer,'image');
    if(!['image/jpeg','image/png','image/webp'].includes(inspected.mime_type)||inspected.width*inspected.height>IMAGE_LIMITS.max_pixels)throw new Error('Unsupported source');
    const options={limitInputPixels:IMAGE_LIMITS.max_pixels,failOn:'warning',sequentialRead:true,animated:false};
    const metadata=await sharp(file.buffer,options).metadata();
    if(!['jpeg','png','webp'].includes(metadata.format)||(metadata.pages||1)>1)throw new Error('Animated or unsupported image');
    const image=await sharp(file.buffer,options).rotate().resize(IMAGE_LIMITS.max_edge,IMAGE_LIMITS.max_edge,{fit:'inside',withoutEnlargement:true}).webp({quality:85,effort:4}).toBuffer({resolveWithObject:true});
    const thumbnail=await sharp(image.data,options).resize(IMAGE_LIMITS.thumbnail_edge,IMAGE_LIMITS.thumbnail_edge,{fit:'inside',withoutEnlargement:true}).webp({quality:80,effort:4}).toBuffer({resolveWithObject:true});
    if(!image.data.length||image.data.length>IMAGE_LIMITS.image_bytes||!thumbnail.data.length)throw new Error('Invalid output');
    return {data:image.data,bytes:image.data.length,mime_type:'image/webp',width:image.info.width,height:image.info.height,thumbnail_data:thumbnail.data,thumbnail_width:thumbnail.info.width,thumbnail_height:thumbnail.info.height};
  } catch(error) {
    if(error.httpStatus)throw error;
    throw fail('INVALID_IMAGE','Érvényes, nem animált JPG, PNG vagy WebP képet tölts fel (legfeljebb 40 megapixel).');
  }
}

module.exports={IMAGE_LIMITS,prepareProviderPhoto};
