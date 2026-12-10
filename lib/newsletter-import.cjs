'use strict';

const crypto = require('node:crypto');
const {validEmail} = require('./provider-accounts.cjs');

const MAX_ROWS = 1000;
const MAX_BYTES = 512 * 1024;
const MAX_COLUMNS = 40;
const PREVIEW_MINUTES = 30;
const IMPORT_CONSENT_VERSION = 'newsletter-admin-import-20261210-v1';
const IMPORT_CONSENT_TEXT = 'Az importáló adminisztrátor igazolja, hogy az új címzettek a MENTÁL.hu hírlevelének fogadásához korábban már hozzájárultak. A rögzítés nem jelent új e-mailes megerősítést.';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const failure = (code, httpStatus=400) => Object.assign(new Error(code),{code,httpStatus});
const normalizeHeader = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const ALIASES = {
  name:new Set(['nev','teljesnev','name','fullname']),
  email:new Set(['email','emailcim','emailaddress','emailcime','mail','mailcim','emailaddress1']),
  note:new Set(['megjegyzes','megjegyzesek','note','notes','comment','comments'])
};

function parseDelimited(text, delimiter) {
  const rows=[];
  let cells=[],cell='',quoted=false,closed=false,atStart=true;
  const finishCell=()=>{cells.push(cell);cell='';closed=false;atStart=true;if(cells.length>MAX_COLUMNS)throw failure('IMPORT_TOO_MANY_COLUMNS');};
  const finishRow=()=>{finishCell();if(cells.some(value=>value.trim()!==''))rows.push(cells);cells=[];if(rows.length>MAX_ROWS+1)throw failure('IMPORT_TOO_MANY_ROWS');};
  for(let index=0;index<text.length;index++) {
    const char=text[index];
    if(quoted) {
      if(char==='"') {if(text[index+1]==='"'){cell+='"';index++;}else{quoted=false;closed=true;}}
      else cell+=char==='\r'?(text[index+1]==='\n'?(index++,'\n'):'\n'):char;
    } else if(char===delimiter) finishCell();
    else if(char==='\n'||char==='\r') {if(char==='\r'&&text[index+1]==='\n')index++;finishRow();}
    else if(closed) {if(char!==' '&&char!=='\t')throw failure('IMPORT_CSV_INVALID');}
    else if(char==='"') {if(!atStart)throw failure('IMPORT_CSV_INVALID');quoted=true;atStart=false;}
    else {cell+=char;atStart=false;}
    if(cell.length>20000)throw failure('IMPORT_FIELD_TOO_LONG');
  }
  if(quoted)throw failure('IMPORT_CSV_INVALID');
  if(cell.length||cells.length||closed)finishRow();
  return rows;
}

function delimiterOf(text, supplied='auto') {
  if([',',';','\t'].includes(supplied))return supplied;
  if(supplied!=='auto')throw failure('IMPORT_DELIMITER_INVALID');
  // Count separators only outside quoted values, including multiline fields.
  const counts={',':0,';':0,'\t':0};
  let quoted=false;
  for(let index=0;index<text.length;index++) {
    const char=text[index];
    if(char==='"') {if(quoted&&text[index+1]==='"')index++;else quoted=!quoted;}
    else if(!quoted) {if(char==='\r'||char==='\n')break;if(Object.hasOwn(counts,char))counts[char]++;}
  }
  return Object.keys(counts).sort((a,b)=>counts[b]-counts[a])[0];
}

function parseImport(body={}) {
  if(!body||typeof body!=='object'||Array.isArray(body))throw failure('IMPORT_OPTIONS_INVALID');
  if(typeof body.text!=='string'||!body.text.trim())throw failure('IMPORT_EMPTY');
  if(Buffer.byteLength(body.text,'utf8')>MAX_BYTES)throw failure('IMPORT_TOO_LARGE');
  if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/.test(body.text))throw failure('IMPORT_ENCODING_INVALID');
  const text=body.text.replace(/^\ufeff/,'');
  const hasHeader=body.has_header!==false,delimiter=delimiterOf(text,body.delimiter||'auto');
  const rows=parseDelimited(text,delimiter);
  if(!rows.length)throw failure('IMPORT_EMPTY');
  const headers=hasHeader?rows.shift():rows[0].map((_,index)=>(index+1)+'. oszlop');
  if(!rows.length)throw failure('IMPORT_EMPTY');
  if(rows.length>MAX_ROWS)throw failure('IMPORT_TOO_MANY_ROWS');
  const columns=headers.map((value,index)=>({index,label:value.trim().slice(0,120)||((index+1)+'. oszlop'),sample:(rows[0][index]||'').slice(0,160)}));
  const mapping={};
  if(body.mapping!==undefined&&(body.mapping===null||typeof body.mapping!=='object'||Array.isArray(body.mapping)))throw failure('IMPORT_MAPPING_INVALID');
  for(const field of ['name','email','note']) {
    const inferred=hasHeader?headers.findIndex(value=>ALIASES[field].has(normalizeHeader(value))):['name','email','note'].indexOf(field);
    const value=body.mapping===undefined?(inferred>=0&&inferred<headers.length?inferred:null):body.mapping[field];
    if(value===null||value===undefined||value==='')mapping[field]=null;
    else if(!Number.isInteger(value)||value<0||value>=headers.length)throw failure('IMPORT_MAPPING_INVALID');
    else mapping[field]=value;
  }
  const selected=Object.values(mapping).filter(value=>value!==null);
  if(new Set(selected).size!==selected.length)throw failure('IMPORT_MAPPING_INVALID');
  const mode=body.mode||'pending';
  if(!['pending','active'].includes(mode))throw failure('IMPORT_MODE_INVALID');
  if(body.update_existing!==undefined&&typeof body.update_existing!=='boolean')throw failure('IMPORT_OPTIONS_INVALID');
  const result={columns,mapping,delimiter,has_header:hasHeader,mode,update_existing:body.update_existing===true,rows:[],needs_mapping:mapping.email===null};
  if(result.needs_mapping)return result;
  const seen=new Set();
  for(let index=0;index<rows.length;index++) {
    const cells=rows[index],email=String(cells[mapping.email]||'').trim().toLowerCase();
    const name=mapping.name===null?'':String(cells[mapping.name]||'').trim().replace(/\s+/g,' ');
    const note=mapping.note===null?'':String(cells[mapping.note]||'').trim().replace(/\r\n?/g,'\n');
    const row={row:index+(hasHeader?2:1),name:name.slice(0,120),email:email.slice(0,254),note:note.slice(0,2000),action:'new',reason:''};
    if(cells.length>headers.length) {row.action='invalid';row.reason='Az oszlopok száma több a fejlécénél.';}
    else if(!validEmail(email)) {row.action='invalid';row.reason='Érvénytelen e-mail-cím.';}
    else if(name.length>120) {row.action='invalid';row.reason='A név legfeljebb 120 karakter lehet.';}
    else if(note.length>2000) {row.action='invalid';row.reason='A megjegyzés legfeljebb 2000 karakter lehet.';}
    else if(seen.has(email)) {row.action='duplicate';row.reason='Ez a cím már szerepel az importban; az első érvényes sor számít.';}
    else seen.add(email);
    result.rows.push(row);
  }
  return result;
}

function classify(row, existing, updateExisting) {
  if(['invalid','duplicate'].includes(row.action))return {...row};
  if(!existing)return {...row,action:'new',reason:''};
  if(existing.status==='unsubscribed')return {...row,action:'unsubscribed',reason:'Korábban leiratkozott; az import nem módosítja.'};
  if(!updateExisting)return {...row,action:'existing',reason:'Már szerepel a listában; változatlanul hagyjuk.'};
  if((!row.name||row.name===existing.name)&&(!row.note||row.note===existing.note))return {...row,action:'unchanged',reason:'A megadott adatok már szerepelnek a listában.'};
  return {...row,action:'update',reason:'A név és a megjegyzés frissül. Az állapot és a témák megmaradnak.'};
}

function summaryFor(rows) {
  const result={total:rows.length,new:0,update:0,invalid:0,duplicate:0,existing:0,unsubscribed:0,unchanged:0};
  for(const row of rows)result[row.action]++;
  result.writable=result.new+result.update;
  return result;
}

function createNewsletterImporter({pool,mailer,audit=()=>{},clock=()=>new Date()}) {
  const now=()=>new Date(clock());
  async function cleanup(client=pool) {await client.query('DELETE FROM newsletter_import_previews WHERE expires_at<=$1',[now()]);}
  async function preview(body, actor) {
    const parsed=parseImport(body);
    if(parsed.needs_mapping)return {...parsed,summary:summaryFor([]),preview_id:null,limits:{rows:MAX_ROWS,bytes:MAX_BYTES}};
    const emails=parsed.rows.filter(row=>row.action==='new').map(row=>row.email);
    const existing=new Map((await pool.query('SELECT email,name,note,status FROM newsletter_subscribers WHERE lower(btrim(email))=ANY($1::text[]) AND merged_into_id IS NULL',[emails])).rows.map(row=>[row.email.trim().toLowerCase(),row]));
    const rows=parsed.rows.map(row=>classify(row,existing.get(row.email),parsed.update_existing));
    const id=crypto.randomUUID(),expires=new Date(now().valueOf()+PREVIEW_MINUTES*60000);
    await cleanup();
    await pool.query('INSERT INTO newsletter_import_previews(id,actor_email,payload_ciphertext,created_at,expires_at) VALUES($1,$2,$3,$4,$5)',
      [id,actor,mailer.seal({rows:parsed.rows,mode:parsed.mode,update_existing:parsed.update_existing}),now(),expires]);
    return {...parsed,rows,summary:summaryFor(rows),preview_id:id,expires_at:expires.toISOString(),limits:{rows:MAX_ROWS,bytes:MAX_BYTES}};
  }
  async function commit(body={}, actor) {
    if(!body||typeof body!=='object'||Array.isArray(body))throw failure('IMPORT_OPTIONS_INVALID');
    if(typeof body.preview_id!=='string'||!UUID.test(body.preview_id))throw failure('IMPORT_PREVIEW_INVALID');
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const batch=(await client.query('SELECT * FROM newsletter_import_previews WHERE id=$1 AND actor_email=$2 FOR UPDATE',[body.preview_id,actor])).rows[0];
      if(!batch||new Date(batch.expires_at)<=now())throw failure('IMPORT_PREVIEW_EXPIRED',410);
      if(batch.committed_at) {await client.query('COMMIT');return {...batch.result,replayed:true};}
      const data=mailer.unseal(batch.payload_ciphertext);
      if(data.mode==='active'&&body.consent_confirmed!==true)throw failure('IMPORT_CONSENT_REQUIRED');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('newsletter-import'))");
      const validRows=data.rows.filter(row=>row.action==='new').sort((a,b)=>a.email.localeCompare(b.email,'en'));
      const saved=[];
      for(const row of validRows) {
        // Use the same address lock as public signup. Status is checked again
        // under a row lock so an opt-out after preview always wins.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['newsletter-address:'+row.email]);
        const existing=(await client.query('SELECT * FROM newsletter_subscribers WHERE lower(btrim(email))=$1 AND merged_into_id IS NULL FOR UPDATE',[row.email])).rows[0];
        const classified=classify(row,existing,data.update_existing);
        if(classified.action==='new') {
          const active=data.mode==='active';
          await client.query(`INSERT INTO newsletter_subscribers(email,name,note,status,topics,source,unsubscribe_token,
            consent_text,consent_version,consent_at,imported_at,imported_by,import_consent_at,import_consent_actor,import_consent_text)
            VALUES($1,$2,$3,$4,$5,'admin_import',$6,$7,$8,$9,$9,$10,$11,$12,$13)`,
            [row.email,row.name,row.note,active?'active':'pending',active?['all']:[],crypto.randomBytes(32).toString('hex'),
              active?IMPORT_CONSENT_TEXT:'',active?IMPORT_CONSENT_VERSION:'',now(),actor,active?now():null,active?actor:null,active?IMPORT_CONSENT_TEXT:null]);
        } else if(classified.action==='update') {
          await client.query("UPDATE newsletter_subscribers SET name=CASE WHEN $2='' THEN name ELSE $2 END,note=CASE WHEN $3='' THEN note ELSE $3 END,updated_at=$4 WHERE id=$1",
            [existing.id,row.name,row.note,now()]);
        }
        saved.push(classified);
      }
      const summary=summaryFor([...data.rows.filter(row=>['invalid','duplicate'].includes(row.action)),...saved]);
      const result={ok:true,summary,mode:data.mode,message:'Az import elkészült. Új címzett: '+summary.new+'; frissített: '+summary.update+'.'};
      await client.query('UPDATE newsletter_import_previews SET result=$2,payload_ciphertext=NULL,committed_at=$3 WHERE id=$1',[batch.id,JSON.stringify(result),now()]);
      await client.query('COMMIT');
      try {Promise.resolve(audit('import_committed','newsletter_import',batch.id,actor,{...summary,mode:data.mode})).catch(()=>{});}catch{}
      return result;
    } catch(error) {await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally {client.release();}
  }
  return {preview,commit,cleanup};
}

module.exports={parseDelimited,delimiterOf,parseImport,classify,summaryFor,createNewsletterImporter,MAX_ROWS,MAX_BYTES,PREVIEW_MINUTES,IMPORT_CONSENT_TEXT,IMPORT_CONSENT_VERSION};
