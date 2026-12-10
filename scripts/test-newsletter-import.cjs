'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseImport,parseDelimited,MAX_BYTES,classify,summaryFor}=require('../lib/newsletter-import.cjs');

test('Hungarian CSV headers, BOM, quoted delimiters and multiline notes round-trip',()=>{
  const parsed=parseImport({text:'\ufeffNév;E-mail-cím;Megjegyzés\r\n"Kiss; Éva"; EVA@Example.Test ;"Első sor\r\nMásodik ""idézet"""\r\n'});
  assert.equal(parsed.delimiter,';');assert.deepEqual(parsed.mapping,{name:0,email:1,note:2});
  assert.deepEqual(parsed.rows[0],{row:2,name:'Kiss; Éva',email:'eva@example.test',note:'Első sor\nMásodik "idézet"',action:'new',reason:''});
  assert.equal(parsed.mode,'pending');assert.equal(parsed.update_existing,false);
});

test('pasted spreadsheet tabs and explicit column mapping support reordered columns',()=>{
  const pasted=parseImport({text:'email\tNotes\tName\nreader@example.test\tBelső megjegyzés\tOlvasó Név'});
  assert.equal(pasted.delimiter,'\t');assert.deepEqual(pasted.mapping,{name:2,email:0,note:1});
  const unknown=parseImport({text:'Kapcsolat,Leírás\nreader@example.test,Adat'});
  assert.equal(unknown.needs_mapping,true);
  const mapped=parseImport({text:'Kapcsolat,Leírás\nreader@example.test,Adat',mapping:{email:0,note:1,name:null}});
  assert.equal(mapped.rows[0].name,'');assert.equal(mapped.rows[0].note,'Adat');
  const noHeader=parseImport({text:'Olvasó,reader@example.test,Jegyzet',has_header:false});
  assert.equal(noHeader.rows[0].row,1);assert.equal(noHeader.rows[0].email,'reader@example.test');
  const optionalNote=parseImport({text:'Név;Email;Megjegyzés\nOlvasó;reader@example.test'});
  assert.equal(optionalNote.rows[0].action,'new');assert.equal(optionalNote.rows[0].note,'');
});

test('case-insensitive duplicates and invalid rows are reported without losing good rows',()=>{
  const data=parseImport({text:'Név;Email;Megjegyzés\nElső;one@example.test;Jó\nMásodik;ONE@example.test;Ismétlés\nHibás;nem-email;Rossz\nJó;good@example.test;Jegyzet\nEltérő;other@example.test;Jegyzet;Többlet'});
  assert.deepEqual(data.rows.map(row=>row.action),['new','duplicate','invalid','new','invalid']);
  assert.deepEqual(summaryFor(data.rows),{total:5,new:2,update:0,invalid:2,duplicate:1,existing:0,unsubscribed:0,unchanged:0,writable:2});
});

test('bounded input rejects malformed quotes, duplicate mappings and invalid encodings',()=>{
  for(const text of ['Név;Email\n"broken;reader@example.test','Név;Email\nA"B;reader@example.test','Név;Email\n"A"extra;reader@example.test'])assert.throws(()=>parseImport({text}),{code:'IMPORT_CSV_INVALID'});
  assert.throws(()=>parseImport({text:'Név;Email\nA;reader@example.test',mapping:{name:0,email:0,note:null}}),{code:'IMPORT_MAPPING_INVALID'});
  assert.throws(()=>parseImport({text:'Név;Email\nA;reader@example.test',mode:'unsubscribed'}),{code:'IMPORT_MODE_INVALID'});
  assert.throws(()=>parseImport({text:'Név;Email\nA;reader@example.test\ufffd'}),{code:'IMPORT_ENCODING_INVALID'});
  assert.throws(()=>parseImport({text:'a'.repeat(MAX_BYTES+1)}),{code:'IMPORT_TOO_LARGE'});
  assert.throws(()=>parseImport({text:'Név;Email\n'+Array.from({length:1001},(_,i)=>'Név;reader'+i+'@example.test').join('\n')}),{code:'IMPORT_TOO_MANY_ROWS'});
  assert.throws(()=>parseDelimited(Array.from({length:41},()=> 'x').join(','),','),{code:'IMPORT_TOO_MANY_COLUMNS'});
});

test('metadata updates preserve opt-outs and skip empty or identical values',()=>{
  const row={name:'Új név',email:'reader@example.test',note:'Megjegyzés',action:'new',reason:''};
  assert.equal(classify(row,{status:'unsubscribed'},true).action,'unsubscribed');
  assert.equal(classify(row,{status:'pending'},false).action,'existing');
  assert.equal(classify(row,{status:'pending'},true).action,'update');
  assert.equal(classify({...row,name:'',note:''},{name:'Megmarad',note:'Megmarad',status:'active'},true).action,'unchanged');
  assert.equal(classify(row,{...row,status:'active'},true).action,'unchanged');
});
