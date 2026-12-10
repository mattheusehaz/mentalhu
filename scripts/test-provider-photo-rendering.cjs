'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {listingCards,renderProfile} = require('../lib/directory-views.cjs');
const {pageOfListings} = require('../lib/public-catalog.cjs');

const photo = (n,overrides = {}) => ({
  id:'3d44d2f3-46bf-4f4e-9fd0-' + String(n).padStart(12,'0'),
  url:'/provider-photos/3d44d2f3-46bf-4f4e-9fd0-' + String(n).padStart(12,'0'),
  thumbnail_url:'/provider-photos/3d44d2f3-46bf-4f4e-9fd0-' + String(n).padStart(12,'0') + '/thumb',
  width:1200,height:800,alt_text:'A szolgáltató rendelője',caption:'Világos, nyugodt környezet.',...overrides
});
const listing = {id:'42',slug:'pelda-szakember',name:'Példa szakember',city:'Budapest',description:'Bemutatkozás a szakmai tevékenységről.',categories:[]};

test('new cover is visible on the search card and profile while gallery stays inside the profile',() => {
  const cover = photo(1),inside = photo(2);
  const record = {...listing,cover_photo:cover,photos:[inside]};
  const cards = listingCards([record]),profile = renderProfile(record);
  assert.ok(cards.includes('class="listing-cover-photo"'));
  assert.ok(cards.includes('src="' + cover.thumbnail_url + '"'));
  assert.ok(!cards.includes(inside.url));
  assert.ok(profile.includes('class="profile-cover-photo" href="' + cover.url + '"'));
  assert.ok(profile.includes('src="' + inside.thumbnail_url + '"'));
  assert.ok(profile.includes('href="' + inside.url + '" data-provider-photo'));
  assert.ok(profile.includes('<figcaption>Világos, nyugodt környezet.</figcaption>'));
  assert.equal((profile.match(/<dialog /g) || []).length,1);
  assert.ok(profile.includes('data-photo-previous aria-label="Előző fénykép"'));
  assert.ok(profile.includes('data-photo-next aria-label="Következő fénykép"'));
});

test('legacy images and photo-free profiles continue to render without empty galleries',() => {
  const legacy = {...listing,profile_image_id:81};
  assert.ok(listingCards([legacy]).includes('src="/media/81"'));
  assert.ok(renderProfile(legacy).includes('src="/media/81"'));
  assert.ok(!renderProfile(legacy).includes('profile-gallery-title'));
  assert.ok(!renderProfile(listing).includes('<dialog'));
  assert.ok(renderProfile(listing).includes('profile-monogram'));
  assert.ok(listingCards([listing]).includes('listing-monogram'));
});

test('owner-provided captions and alt text are escaped; arbitrary media URLs are rejected',() => {
  const malicious = '" onerror="alert(1)"><script>alert(1)</script>';
  const legitimate = photo(3,{alt_text:malicious,caption:malicious,thumbnail_url:'https://tracking.invalid/image.jpg'});
  const markup = renderProfile({...listing,cover_photo:photo(4,{url:'javascript:alert(1)'}),photos:[
    legitimate,
    photo(5,{url:'https://tracking.invalid/picture.jpg'}),
    photo(6,{url:'/provider-photos/../../../private'}),
    photo(7,{url:'/api/account/provider-profile/photos/anything'})
  ]});
  assert.ok(markup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!markup.includes('<script>'));
  assert.ok(!markup.includes('" onerror="'));
  assert.ok(!markup.includes('tracking.invalid'));
  assert.ok(!markup.includes('javascript:'));
  assert.ok(!markup.includes('profile-cover-photo'));
  assert.ok(markup.includes('src="' + legitimate.url + '"'));
  assert.equal((markup.match(/class="profile-gallery-item"/g) || []).length,1);
});

test('gallery preserves order, removes duplicate URLs and respects the ten image limit',() => {
  const photos = [photo(1),photo(1),...Array.from({length:12},(_,i) => photo(i + 2))];
  const markup = renderProfile({...listing,photos});
  assert.equal((markup.match(/class="profile-gallery-item"/g) || []).length,10);
  assert.ok(markup.indexOf(photo(1).url) < markup.indexOf(photo(2).url));
  assert.ok(!markup.includes(photo(11).url));
});

test('catalog loads cover metadata once for the page and retains legacy cover fallbacks',async () => {
  const cover = photo(9),calls = [];
  const pool = {async query(sql) {
    if (sql.startsWith('SELECT count')) return {rows:[{total:2}]};
    return {rows:[{...listing,profile_image_id:81},{...listing,id:'43',slug:'masik-szakember',profile_image_id:82}]};
  }};
  const service = {async publicForListings(ids,options) {
    calls.push({ids,options});
    return new Map([['42',{cover_photo:cover,photos:[]}]]);
  }};
  const result = await pageOfListings(pool,{},1,24,service);
  assert.deepEqual(calls,[{ids:['42','43'],options:{gallery:false}}]);
  assert.equal(result.items[0].profile_image_url,cover.thumbnail_url);
  assert.deepEqual(result.items[0].cover_photo,cover);
  assert.equal(result.items[1].profile_image_url,'/media/82');
  assert.equal(result.items[1].cover_photo,null);
});

test('empty catalog pages do not issue image queries',async () => {
  let queries = 0;
  const pool = {async query(sql) {return {rows:sql.startsWith('SELECT count') ? [{total:0}] : []};}};
  const service = {async publicForListings() {queries++;return new Map();}};
  const result = await pageOfListings(pool,{},1,24,service);
  assert.equal(result.items.length,0);
  assert.equal(queries,0);
});
