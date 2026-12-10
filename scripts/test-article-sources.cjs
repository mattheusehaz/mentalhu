'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {sourceInput,publicSourceUrl,publicSource}=require('../lib/article-sources.cjs');
const valid={name:'Kutatási forrás',url:'https://journals.example.org/studies',source_type:'journal',description:'Új kutatások',admin_notes:'Belső megjegyzés',enabled:true,priority:20};

test('source links canonicalize host/default ports and remove fragments without fetching',()=>{
  assert.equal(publicSourceUrl('https://PUBMED.NCBI.NLM.NIH.GOV:443/#latest'),'https://pubmed.ncbi.nlm.nih.gov/');
  assert.equal(publicSourceUrl('https://www.nimh.nih.gov/news'),'https://www.nimh.nih.gov/news');
});

test('unsafe links, credentials, private addresses and unsupported schemes are rejected',()=>{
  for(const url of ['javascript:alert(1)','data:text/html,test','file:///etc/passwd','https://user:password@example.org/','https://localhost/','http://127.0.0.1/','http://2130706433/','http://0x7f000001/','http://[::1]/','http://10.0.0.1/','http://192.168.0.1/','https://printer.local/','https://service.internal/','https://example.test/','https://example.org:8080/','https://example.org/\n','https://example.org\\@localhost/'])assert.throws(()=>publicSourceUrl(url),{code:'INVALID_SOURCE_URL'},url);
});

test('source validation accepts only bounded editorial fields and requires revision on update',()=>{
  assert.deepEqual(sourceInput({...valid,name:'  Kutatási forrás  '}),valid);
  for(const changes of [{origin:'research_watcher'},{seed_key:'x'},{id:1},{source_type:'script'},{enabled:'true'},{priority:0},{priority:101},{priority:2.5},{name:''},{name:'Név\nMásik'},{name:'x'.repeat(201)},{description:'x'.repeat(1501)},{admin_notes:'x'.repeat(4001)}])assert.throws(()=>sourceInput({...valid,...changes}));
  assert.throws(()=>sourceInput(valid,{update:true}),{code:'SOURCE_REVISION_REQUIRED'});
  assert.equal(sourceInput({...valid,revision:7},{update:true}).revision,7);
});

test('public projection contains no private notes, automation references or revision metadata',()=>{
  const result=publicSource({...valid,id:'1',revision:4,origin_reference:'private-task-reference',seed_key:'seed',created_at:new Date(),updated_at:new Date()});
  assert.deepEqual(Object.keys(result),['id','name','url','source_type','description','priority']);
  assert(!JSON.stringify(result).includes('Belső megjegyzés'));
});
