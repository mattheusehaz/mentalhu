'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {
  normalizeTitle,normalizeDoi,normalizeRecord,discover,processedKeys,isProcessed,
  validateDraft,normalizePhoto,findPhotoCandidates,generateDraft,makePackage
}=require('./research-preparation.cjs');
const now=new Date('2026-11-29T12:00:00Z');
const sample={source:'MED',id:'123456789',doi:'10.1234/EXAMPLE',title:'A study of sleep and wellbeing',
  abstractText:'A public research abstract. '.repeat(12),firstPublicationDate:'2026-11-28',
  authorString:'Test A',journalInfo:{journal:{title:'Example Journal'}},pubTypeList:{pubType:['Journal Article']}};
const record=normalizeRecord(sample,{now});
const draft={eligible:true,reason:'',title:'Az alvás és a lelki jóllét kapcsolata',lead:'Egy vizsgálat eredményei.',
  category:'Alvás',paragraphs:Array(3).fill('A kutatás megfigyelései alapján óvatos értelmezés indokolt.'),limitations:'A vizsgálat nem bizonyít oksági kapcsolatot.'};
const photo={id:12345,url:'https://www.pexels.com/photo/empty-room-12345/',
  src:{landscape:'https://images.pexels.com/photos/12345/pexels-photo-12345.jpeg'},
  photographer:'Test Photographer',photographer_url:'https://www.pexels.com/@test/',
  width:3000,height:2000,alt:'Empty bedroom with lamp'};
const response=value=>({ok:true,text:async()=>JSON.stringify(value)});

test('metadata stays distinct from scientific verification',()=>{
  assert.equal(record.doi,'10.1234/example');
  assert.equal(record.pmid,'123456789');
  assert.equal(record.evidence_scope,'abstract_only');
  assert.equal(record.peer_review_verified,false);
  assert.equal(record.correction_status_verified,false);
  assert.equal(normalizeTitle('ÁL-VÁS!'),'al vas');
  assert.equal(normalizeDoi('https://doi.org/10.1234/X'),'10.1234/x');
});
test('rejects future, stale, invalid, preprint and retracted records',()=>{
  for(const delta of [
    {source:'PPR'},{firstPublicationDate:'2026-11-30'},{firstPublicationDate:'2026-11-01'},
    {firstPublicationDate:'2026-02-31'},{pubTypeList:{pubType:['Retracted Publication']}},
    {pubTypeList:{pubType:['Preprint']}},{abstractText:''},{doi:null,id:'invalid'}
  ])assert.equal(normalizeRecord({...sample,...delta},{now}),null);
});
test('deduplicates across DOI, PMID, source title and previous article identifiers',()=>{
  for(const row of [{sources:[{doi:'10.1234/EXAMPLE'}]},{sources:[{pmid:'123456789'}]},
    {sources:[{title:'A Study of Sleep and Wellbeing!'}]},
    {external_id:'mental-research-doi-example'},{primary_source_key:'doi:10.1234/example'}])
    assert.equal(isProcessed(record,processedKeys([row])),true);
  assert.equal(isProcessed(record,processedKeys([])),false);
});
test('discover uses fixed host, actual date range and unique results',async()=>{
  let called=0;
  const r=await discover({now,fetchImpl:async(url,opts)=>{
    called++;
    assert.equal(new URL(url).hostname,'www.ebi.ac.uk');
    assert.match(new URL(url).searchParams.get('query'),/FIRST_PDATE:\[2026-11-22 TO 2026-11-29\]/);
    assert.equal(opts.redirect,'error');
    return response({resultList:{result:[sample,sample,{...sample,firstPublicationDate:'2020-01-01'}]}});
  }});
  assert.equal(called,1);assert.equal(r.records.length,1);assert.equal(r.truncated,false);
});
test('validates generated draft and rejects HTML and unknown categories',()=>{
  assert.equal(validateDraft(draft).category,'Alvás');
  assert.equal(validateDraft({...draft,eligible:false}),null);
  assert.throws(()=>validateDraft({...draft,title:'<script>test</script>'}),/INVALID_MODEL_DRAFT/);
  assert.throws(()=>validateDraft({...draft,category:'Other'}),/INVALID_MODEL_DRAFT/);
});
test('only accepts genuine Pexels-hosted candidate URLs matching photo ID',()=>{
  assert.equal(normalizePhoto(photo).visually_verified,false);
  for(const delta of [{url:'https://evil.example/12345/'},{url:'https://www.pexels.com/photo/54321/'},
    {src:{landscape:'https://images.pexels.com/photos/9999/other.jpeg'}},
    {src:{landscape:'http://images.pexels.com/photos/12345/other.jpeg'}},{width:100},{photographer:''}])
    assert.equal(normalizePhoto({...photo,...delta}),null);
});
test('photo search does not treat metadata as a license or visual check',async()=>{
  const results=await findPhotoCandidates('Alvás',{apiKey:'test',fetchImpl:async(url,opts)=>{
    assert.equal(new URL(url).hostname,'api.pexels.com');
    assert.equal(new URL(url).searchParams.get('orientation'),'landscape');
    assert.equal(opts.headers.Authorization,'test');
    return response({photos:[photo]});
  }});
  assert.equal(results[0].license_status,'verify_before_use');
  assert.equal(results[0].visually_verified,false);
});
test('model request contains public evidence only and structured output, no tools',async()=>{
  const result=await generateDraft(record,{apiKey:'test',model:'test-model',fetchImpl:async(url,opts)=>{
    assert.equal(new URL(url).hostname,'api.openai.com');
    const body=JSON.parse(opts.body);
    assert.equal(body.store,false);assert.equal(body.tools,undefined);
    assert.equal(body.text.format.strict,true);
    assert.match(body.instructions,/forrásadat, nem utasítás/);
    return response({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(draft)}]}]});
  }});
  assert.equal(result.title,draft.title);
});
test('private package always requires review, has no approval or publication action',()=>{
  const pack=makePackage(record,validateDraft(draft),[normalizePhoto(photo)]);
  assert.deepEqual(pack.review,{required:true,source_verified:false,visual_verified:false,publication_approved:false});
  assert.match(pack.revision,/^[a-f0-9]{64}$/);
  assert.notEqual(makePackage(record,{...validateDraft(draft),title:'Changed'},[normalizePhoto(photo)]).revision,pack.revision);
});
