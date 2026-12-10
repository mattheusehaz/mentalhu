'use strict';

const sanitizeHtml = require('sanitize-html');
const { Parser } = require('htmlparser2');

const BODY_TAGS = ['p','h2','h3','h4','strong','em','b','i','u','blockquote','ul','ol','li','a','br','hr','figure','figcaption','img','video','source'];
const EXCERPT_TAGS = ['p','strong','em','b','i','u','a','br'];
const IMAGE_PATH = /^\/(?:media\/[1-9]\d*|assets\/[a-zA-Z0-9._/-]+\.(?:jpg|jpeg|png|webp|avif))$/i;
const VIDEO_PATH = /^\/(?:media\/[1-9]\d*|video\/[a-z0-9-]+\.mp4)$/;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);

function safeHref(value) {
  const href = String(value || '').trim();
  if (!href || /[\u0000-\u0020\u007f<>]/.test(href) || href.startsWith('//') || href.includes('\\')) return '';
  if (/^(?:\/(?!\/)|#)/.test(href)) return href;
  try {
    const url = new URL(href);
    if (!['http:','https:','mailto:'].includes(url.protocol) || url.username || url.password) return '';
    return url.href;
  } catch { return ''; }
}

function imagePath(value) {
  return typeof value === 'string' && IMAGE_PATH.test(value) && !value.includes('..') ? value : '';
}

function dimension(value) {
  return /^\d{1,5}$/.test(String(value || '')) && Number(value) > 0 && Number(value) <= 20000 ? String(Number(value)) : undefined;
}

function linkTransform(_tag, attrs) {
  const href = safeHref(attrs.href);
  if (!href) return {tagName:'a', attribs:{}};
  return {tagName:'a', attribs:{href, rel:'noopener noreferrer', ...(attrs.target === '_blank' ? {target:'_blank'} : {})}};
}

function cleanBodyHtml(value = '') {
  return sanitizeHtml(String(value ?? ''), {
    allowedTags: BODY_TAGS,
    allowedAttributes: {
      a:['href','target','rel'], figure:['class'], figcaption:['class'],
      img:['src','alt','width','height','loading'],
      video:['src','controls','preload','playsinline','poster','aria-label'], source:['src','type'],
      ol:['start']
    },
    allowedSchemes:['http','https','mailto'],
    allowProtocolRelative:false,
    transformTags: {
      a:linkTransform,
      img:(_tag,attrs) => {
        const src=imagePath(attrs.src);
        if (!src) return {tagName:'span',attribs:{}};
        return {tagName:'img',attribs:{src,alt:attrs.alt || '',loading:'lazy',...(dimension(attrs.width)?{width:dimension(attrs.width)}:{}),...(dimension(attrs.height)?{height:dimension(attrs.height)}:{})}};
      },
      video:(_tag,attrs) => ({tagName:'video',attribs:{
        ...(/^\/media\/[1-9]\d*$/.test(attrs.src || '')?{src:attrs.src}:{}),
        ...(imagePath(attrs.poster)?{poster:imagePath(attrs.poster)}:{}),
        ...(attrs['aria-label']?{'aria-label':attrs['aria-label']}:{}),
        controls:'',playsinline:'',preload:'metadata'
      }}),
      source:(_tag,attrs) => VIDEO_PATH.test(attrs.src || '')
        ? {tagName:'source',attribs:{src:attrs.src,type:'video/mp4'}}
        : {tagName:'span',attribs:{}},
      ol:(_tag,attrs) => ({tagName:'ol',attribs:dimension(attrs.start)?{start:dimension(attrs.start)}:{}})
    }
  });
}

function cleanExcerptHtml(value = '') {
  const html = sanitizeHtml(String(value ?? ''), {
    allowedTags:EXCERPT_TAGS,
    allowedAttributes:{a:['href','target','rel']},
    allowedSchemes:['http','https','mailto'],
    allowProtocolRelative:false,
    transformTags:{a:linkTransform}
  }).trim();
  return plainText(html) ? html : '';
}

// Text for metadata, cards, search and newsletter excerpts: entities must be
// decoded once, while paragraphs need separators even when HTML is compact.
function plainText(value = '') {
  const html = sanitizeHtml(String(value ?? ''), {
    allowedTags:['p','br','li','h2','h3','h4','blockquote','figcaption'],
    allowedAttributes:{}
  });
  let text = '';
  const blocks = new Set(['p','li','h2','h3','h4','blockquote','figcaption']);
  const parser = new Parser({
    onopentag(name) { if (name==='br' || blocks.has(name)) text+=' '; },
    ontext(value) { text+=value; },
    onclosetag(name) { if (blocks.has(name)) text+=' '; }
  }, {decodeEntities:true});
  parser.write(html); parser.end();
  return text.replace(/\s+/gu,' ').trim();
}

function normalizeArticleExcerpt(input = {}, existing = {}) {
  if (own(input,'excerpt_html')) {
    const excerpt_html=cleanExcerptHtml(input.excerpt_html);
    return {excerpt:plainText(excerpt_html),excerpt_html};
  }
  const excerpt=own(input,'excerpt') ? String(input.excerpt ?? '') : String(existing.excerpt ?? '');
  const unchanged=!own(input,'excerpt') || excerpt===String(existing.excerpt ?? '');
  return {excerpt,excerpt_html:unchanged ? cleanExcerptHtml(existing.excerpt_html || '') : ''};
}

module.exports={cleanBodyHtml,cleanExcerptHtml,normalizeArticleExcerpt,plainText,safeHref};
