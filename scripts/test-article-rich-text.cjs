'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {cleanBodyHtml,cleanExcerptHtml,plainText,normalizeArticleExcerpt,safeHref}=require('../lib/article-rich-text.cjs');

test('rich introduction keeps formatting and derives decoded, separated plain text',()=>{
  const input='<p><strong>Őszinte &amp; pontos</strong> <em>lead</em>&nbsp;🙂</p><p><u>Második</u> &lt; 3.</p>';
  const actual=normalizeArticleExcerpt({excerpt:'untrusted redundant text',excerpt_html:input});
  assert.match(actual.excerpt_html,/<strong>Őszinte &amp; pontos<\/strong>/);
  assert.equal(actual.excerpt,'Őszinte & pontos lead 🙂 Második < 3.');
  assert.equal(plainText('<p>Első.</p><p>Második<br>Harmadik.</p>'),'Első. Második Harmadik.');
});

test('rich text strips executable markup, unsafe schemes, styles and foreign media',()=>{
  const bad='<script>alert(1)</script><style>body{display:none}</style><svg onload="alert(1)"><text>svg</text></svg><p onclick="alert(1)" style="color:red">Szöveg <a href="javascript:alert(1)">link</a><a href="java&#x09;script:alert(1)">másik</a><a href="//evil.test/x">harmadik</a></p><img src="https://evil.test/pixel" onerror="alert(1)"><iframe src="https://evil.test"></iframe>';
  const body=cleanBodyHtml(bad);
  assert.doesNotMatch(body,/<script|<style|<svg|<iframe|onclick|onerror|javascript:|href=|<img|style=/i);
  assert.match(body,/Szöveg/);
  assert.doesNotMatch(cleanExcerptHtml('<h2>Bevezető</h2><img src="/media/1"><p><video src="/media/2"></video>Lead</p>'),/<img|<video|<h2/);
  assert.equal(cleanExcerptHtml('<p><br></p>'),'');
});

test('body keeps established local figures, captions, image dimensions and videos',()=>{
  const rich='<h4>Alcím</h4><figure class="article-image"><img src="/media/12" alt="Kép" width="900" height="600"><figcaption class="credit"><em>Fotós</em></figcaption></figure><figure class="article-video"><video poster="/assets/poster.webp" aria-label="Riport"><source src="/video/ai-identitas.mp4" type="video/mp4"></video><figcaption>Videó</figcaption></figure><video src="/media/13"></video><ol start="3"><li>Pont</li></ol>';
  const output=cleanBodyHtml(rich);
  assert.match(output,/<h4>Alcím<\/h4>/);
  assert.match(output,/<figure class="article-image">/);
  assert.match(output,/<figcaption class="credit"><em>Fotós<\/em><\/figcaption>/);
  assert.match(output,/src="\/media\/12"[^>]+width="900"[^>]+height="600"/);
  assert.match(output,/poster="\/assets\/poster.webp"/);
  assert.match(output,/src="\/video\/ai-identitas.mp4" type="video\/mp4"/);
  assert.match(output,/<video src="\/media\/13" controls playsinline preload="metadata"><\/video>/);
  assert.match(output,/<ol start="3">/);
  assert.equal(cleanBodyHtml('<img src="/assets/../bad.webp"><img src="data:image/png;base64,abc"><source src="https://evil.test/a.mp4">'),'');
});

test('links allow useful protocols and same-site paths without credentials or script URLs',()=>{
  for(const value of ['javascript:alert(1)','data:text/html,x','//evil.test/a','/\\evil.test','https://user:pass@example.org/','https://example.org/ bad','file:///etc/passwd'])assert.equal(safeHref(value),'');
  assert.equal(safeHref('https://pubmed.ncbi.nlm.nih.gov/42/'),'https://pubmed.ncbi.nlm.nih.gov/42/');
  assert.equal(safeHref('/cikk/tema'),'/cikk/tema');
  assert.equal(safeHref('mailto:szerkesztoseg@example.org'),'mailto:szerkesztoseg@example.org');
  assert.equal(cleanExcerptHtml('<a href="https://example.org" target="_blank" rel="opener">Forrás</a>'),'<a href="https://example.org/" rel="noopener noreferrer" target="_blank">Forrás</a>');
});

test('legacy clients preserve unchanged rich leads but cannot leave stale formatting after text changes',()=>{
  const existing={excerpt:'Régi lead',excerpt_html:'<p><strong>Régi lead</strong></p>'};
  assert.deepEqual(normalizeArticleExcerpt({excerpt:'Új lead'},existing),{excerpt:'Új lead',excerpt_html:''});
  assert.deepEqual(normalizeArticleExcerpt({excerpt:'Régi lead'},existing),existing);
  assert.deepEqual(normalizeArticleExcerpt({},existing),existing);
  assert.deepEqual(normalizeArticleExcerpt({excerpt_html:''},existing),{excerpt:'',excerpt_html:''});
  assert.deepEqual(normalizeArticleExcerpt({excerpt:'Szorongás < 3 napja & ma'}),{excerpt:'Szorongás < 3 napja & ma',excerpt_html:''});
});
