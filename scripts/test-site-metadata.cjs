'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {Parser} = require('htmlparser2');
const {siteMetadata,HOME_TITLE,HOME_DESCRIPTION} = require('../lib/site-metadata.cjs');

function readTags(markup) {
  const tags = new Map(), links = [];
  const parser = new Parser({onopentag(name,attrs) {
    if (name === 'link') links.push(attrs);
    if (name !== 'meta') return;
    const key = attrs.property || attrs.name;
    if (!key) return;
    assert(!tags.has(key),'A metadata property must appear exactly once: '+key);
    tags.set(key,attrs.content);
  }},{decodeEntities:true});
  parser.end(markup);
  return {tags,links};
}

test('article share metadata describes the JPEG with exact dimensions and matching Twitter image',()=>{
  const image = '/og/articles/42/0123456789abcdef01234567.jpg';
  const {tags,links} = readTags(siteMetadata('Keresőbarát cím',{
    type:'article',socialTitle:'A kutatás és az alvás',description:'<p>Első <strong>bekezdés</strong> &amp; rész.</p><p>Második rész.</p>',
    canonical:'/cikk/alvas',image,imageType:'image/jpeg',imageWidth:1200,imageHeight:630,
    imageAlt:'Egy ember & a reggeli fény',publishedAt:'2026-12-10T09:00:00Z',modifiedAt:'2026-12-11T09:00:00Z',section:'Test és lélek'
  }));
  assert.equal(tags.get('og:type'),'article');
  assert.equal(tags.get('og:locale'),'hu_HU');
  assert.equal(tags.get('og:site_name'),'MENTÁL.hu');
  assert.equal(tags.get('og:title'),'A kutatás és az alvás');
  assert.equal(tags.get('twitter:title'),tags.get('og:title'));
  assert.equal(tags.get('description'),'Első bekezdés & rész. Második rész.');
  assert.equal(tags.get('og:description'),tags.get('description'));
  assert.equal(tags.get('twitter:description'),tags.get('description'));
  assert.equal(tags.get('og:image'),'https://mental.hu'+image);
  assert.equal(tags.get('og:image:secure_url'),tags.get('og:image'));
  assert.equal(tags.get('twitter:image'),tags.get('og:image'));
  assert.equal(tags.get('og:image:type'),'image/jpeg');
  assert.equal(tags.get('og:image:width'),'1200');
  assert.equal(tags.get('og:image:height'),'630');
  assert.equal(tags.get('og:image:alt'),'Egy ember & a reggeli fény');
  assert.equal(tags.get('twitter:image:alt'),tags.get('og:image:alt'));
  assert.equal(tags.get('twitter:card'),'summary_large_image');
  assert.equal(tags.get('og:url'),'https://mental.hu/cikk/alvas');
  assert.equal(links.find(link=>link.rel==='canonical').href,tags.get('og:url'));
  assert.equal(tags.get('article:published_time'),'2026-12-10T09:00:00.000Z');
  assert.equal(tags.get('article:modified_time'),'2026-12-11T09:00:00.000Z');
  assert.equal(tags.get('article:section'),'Test és lélek');
});

test('home and invalid image URLs retain the real dimensions and MIME of the brand fallback',()=>{
  for (const image of ['', '//external.example/image.jpg','https://external.example/image.jpg','/assets/a\n.jpg']) {
    const {tags} = readTags(siteMetadata('',{image,imageType:'image/jpeg',imageWidth:12,imageHeight:13}));
    assert.equal(tags.get('og:title'),HOME_TITLE);
    assert.equal(tags.get('og:description'),HOME_DESCRIPTION);
    assert.equal(tags.get('og:image'),'https://mental.hu/assets/mental-og.png?v=20261123');
    assert.equal(tags.get('og:image:type'),'image/png');
    assert.equal(tags.get('og:image:width'),'1200');
    assert.equal(tags.get('og:image:height'),'630');
    assert(!tags.has('article:published_time'));
  }
});

test('metadata escapes text and does not invent dimensions or accept off-site canonical URLs',()=>{
  const markup = siteMetadata('Egy "idézet" &amp; szó – MENTÁL.hu',{
    type:'article',description:'<p>Biztonságos</p><script>hibás()</script>',
    canonical:'https://external.example/a',image:'/media/123',imageType:'image/jpeg',
    imageWidth:'1200\"/><script>bad()</script>',imageHeight:630,imageAlt:'" onload="bad()',publishedAt:'invalid'
  });
  const {tags} = readTags(markup);
  assert.equal(tags.get('og:title'),'Egy "idézet" & szó');
  assert.equal(tags.get('og:description'),'Biztonságos');
  assert.equal(tags.get('og:url'),'https://mental.hu/');
  assert.equal(tags.get('og:image:alt'),'" onload="bad()');
  assert(!tags.has('og:image:width'));
  assert(!tags.has('og:image:height'));
  assert(!tags.has('article:published_time'));
  assert(!markup.includes('<script>'));
  assert(!markup.includes('hibás()'));
});
