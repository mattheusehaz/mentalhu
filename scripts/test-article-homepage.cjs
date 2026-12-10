'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {homepagePosition,orderHomepageArticles}=require('../lib/article-homepage.cjs');

test('homepage accepts only explicit positions 1–5 or automatic order',()=>{
  for(let n=1;n<=5;n++){assert.equal(homepagePosition(n),n);assert.equal(homepagePosition(String(n)),n);}
  assert.equal(homepagePosition(null),null);assert.equal(homepagePosition(''),null);
  for(const value of [undefined,0,6,-1,'1.0','01',true,{},[],NaN])assert.throws(()=>homepagePosition(value),{code:'INVALID_HOMEPAGE_POSITION'});
});

test('fixed positions stay exact and new articles fill gaps without duplicates',()=>{
  const rows=Array.from({length:40},(_,i)=>({id:i+1,homepage_position:null}));
  rows.push({id:900,homepage_position:1},{id:800,homepage_position:4});
  const items=orderHomepageArticles(rows,35);
  assert.deepEqual(items.slice(0,7).map(a=>a.id),[900,1,2,800,3,4,5]);
  assert.equal(items.length,35);assert.equal(new Set(items.map(a=>a.id)).size,35);
  assert.equal(items.at(-1).id,33);
});

test('all five pinned places are independent from recency',()=>{
  const rows=[{id:20},{id:15},{id:5,homepage_position:5},{id:3,homepage_position:3},{id:1,homepage_position:1},{id:4,homepage_position:4},{id:2,homepage_position:2}];
  assert.deepEqual(orderHomepageArticles(rows).map(a=>a.id),[1,2,3,4,5,20,15]);
});

test('empty and short catalogues do not manufacture or repeat content',()=>{
  assert.deepEqual(orderHomepageArticles([]),[]);
  assert.deepEqual(orderHomepageArticles([{id:1},{id:1},{id:2}]).map(a=>a.id),[1,2]);
  assert.deepEqual(orderHomepageArticles([{id:8,homepage_position:5},{id:9}]).map(a=>a.id),[9,8]);
});
