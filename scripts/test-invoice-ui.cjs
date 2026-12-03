'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {parseDocument}=require('htmlparser2');
const ui=require('../invoice-ui.js');
const all=node=>[node,...(node.children||[]).flatMap(all)];
const elements=markup=>all(parseDocument(markup));
const text=node=>(node.type==='text'?node.data:'')+(node.children||[]).map(text).join('');
const copy=markup=>text(parseDocument(markup));
const id='11111111-2222-4333-8444-555555555555',job='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const origin='https://mental.hu';
const ownerPdf='/api/provider/invoices/subscription/'+id+'/pdf';
const adminPdf='/api/admin/provider-invoices/subscription/'+id+'/pdf';

test('owner sees generic pending states and never draft PDF, automation errors or internal identifiers',()=>{
  for(const status of ['queued','sending','uncertain','draft','manual_attention','blocked']){
    const markup=ui.paymentCell({status:'succeeded',invoice_status:'pending',invoice_number:'unverified-number',automation:{status,job_id:job,provider_invoice_id:'remote-invoice-secret',error_code:'INVOICE_OPERATOR_REVIEW',pdf_url:ownerPdf,request:{token:'never-print-this'}}},{origin});
    assert(!elements(markup).some(node=>node.name==='a'),status+' exposed PDF');
    for(const secret of [job,'remote-invoice-secret','never-print-this','INVOICE_OPERATOR_REVIEW','unverified-number'])assert(!markup.includes(secret),status+' exposed '+secret);
    assert.match(copy(markup),/Számla|Számlázási/);
  }
});

test('verified issued invoice has an owner PDF independently of NAV acceptance',()=>{
  for(const nav_status of ['QUEUED','PENDING','DONE','REJECTED','UNKNOWN']){
    const markup=ui.paymentCell({status:'succeeded',invoice_number:'TK-2026-001',automation:{status:'issued',nav_status,pdf_url:ownerPdf}},{origin});
    const link=elements(markup).find(node=>node.name==='a');assert.equal(link.attribs.href,ownerPdf);assert.match(copy(markup),/TK-2026-001/);assert.match(copy(markup),/NAV-adatszolgáltatás/);
    if(nav_status==='DONE')assert.match(copy(markup),/NAV elfogadta/);else assert(!copy(markup).includes('NAV elfogadta'));
  }
});

test('private PDF links require exact same-origin scope, source and local UUID without query or fragment',()=>{
  assert.equal(ui.privatePdfUrl(ownerPdf,{origin}),ownerPdf);assert.equal(ui.privatePdfUrl(origin+ownerPdf,{origin}),ownerPdf);
  assert.equal(ui.privatePdfUrl(adminPdf,{origin,admin:true}),adminPdf);
  for(const value of [adminPdf,ownerPdf+'?token=secret',ownerPdf+'#fragment','https://outside.invalid'+ownerPdf,'javascript:alert(1)','/api/provider/invoices/unknown/'+id+'/pdf','/api/provider/invoices/subscription/not-a-uuid/pdf'])assert.equal(ui.privatePdfUrl(value,{origin}),'');
  assert.equal(ui.documentUrl(origin+adminPdf,{origin}),'' ,'full absolute URL cannot bypass private scope');
  assert.equal(ui.documentUrl('https://user:password@documents.invalid/invoice.pdf',{origin}),'');
  assert.equal(ui.documentUrl('https://documents.invalid/invoice.pdf',{origin}),'https://documents.invalid/invoice.pdf');
});

test('admin draft and reviewed-finalization states show distinct PDF actions without issuing a new invoice',()=>{
  const draft=ui.adminInvoiceState({automation:{status:'draft',job_id:job,pdf_url:adminPdf,can_refresh:true,can_retry:true}},{origin});
  assert.match(copy(draft),/számlatervezet/i);assert.match(copy(draft),/Tervezet PDF-előnézete/);assert(!draft.includes('data-invoice-action="retry"'));
  const pending={status:'manual_attention',job_id:job,pdf_url:adminPdf,can_accept_review:true,can_refresh:true};
  const markup=ui.adminInvoiceState({automation:pending},{origin});assert.match(copy(markup),/Ellenőrizendő számla PDF/);assert(markup.includes('data-invoice-action="accept"'));
  const owner=ui.paymentCell({invoice_number:'TK-REVIEW',automation:{...pending,status:'issued',pdf_url:ownerPdf}},{origin});assert(!elements(owner).some(node=>node.name==='a'));assert(!owner.includes('TK-REVIEW'));assert.match(copy(owner),/egyeztetés/);
});

test('NAV rejection never offers creation retry for an already issued invoice',()=>{
  const markup=ui.adminInvoiceState({automation:{status:'issued',nav_status:'REJECTED',job_id:job,pdf_url:adminPdf,can_retry:true,can_refresh:true}},{origin});
  assert.match(copy(markup),/NAV elutasította/);assert.match(copy(markup),/végleges számla már létezik/);assert(markup.includes('data-invoice-action="refresh"'));assert(!markup.includes('data-invoice-action="retry"'));
});

test('manual original invoice fallback is locked whenever the server disallows it',()=>{
  for(const status of ['queued','sending','uncertain','draft','issued','manual_attention','manual']){
    const invoice={id,status:'pending',automation:{status,can_record_manual:false}};
    assert.equal(ui.manualPolicy(invoice).original,false);assert(!elements(ui.manualForm(invoice)).some(node=>node.name==='form'));
  }
  const manual={id,status:'pending',automation:{status:'manual_attention',error_code:'PUBLICATION_ADVANCE_UNSUPPORTED',can_record_manual:true}};
  assert.equal(ui.manualPolicy(manual).original,true);assert(elements(ui.manualForm(manual,{publication:true})).some(node=>node.name==='form'&&node.attribs['data-publication-invoice']===id));
  assert.equal(ui.manualPolicy({id,status:'pending'}).original,true,'legacy manual fallback remains available');
});

test('credit recording needs an actual original invoice and never reuses its number',()=>{
  const missing={id,status:'credit_required'};assert.equal(ui.manualPolicy(missing).credit,false);assert.match(copy(ui.manualForm(missing)),/Először az eredeti számlaszámot/);
  const existing={id,status:'credit_required',invoice_number:'TK-ORIGINAL',invoice_url:'https://documents.invalid/original.pdf'};
  assert.equal(ui.manualPolicy(existing).credit,true);
  const form=elements(ui.manualForm(existing));assert(form.some(node=>node.name==='option'&&node.attribs.value==='credited'&&Object.hasOwn(node.attribs,'selected')));
  for(const name of ['invoice_number','invoice_url'])assert.equal(form.find(node=>node.name==='input'&&node.attribs.name===name).attribs.value,'');
  assert.equal(ui.manualPolicy({...existing,status:'credited',credit_note_number:'TK-CREDIT'}).credit,false);
  assert.equal(ui.manualPolicy({...existing,automation:{status:'uncertain',can_record_credit:false}}).credit,false);
  assert.equal(ui.manualPolicy({...existing,automation:{status:'issued',can_record_credit:true}}).credit,true);
});

test('activation needs a fresh review and verified live-final configuration; missing credentials remain manual',()=>{
  const data={configuration:{configured:true,enabled:true,company_id:'verified-company',environment:'live',connection_mode:'final',identity_verified:true},activation:{active:false}};
  assert(ui.connectionCanActivate(data,{reviewed:true}));assert(!ui.connectionCanActivate(data,{reviewed:false}));
  for(const change of [{configured:false},{enabled:false},{environment:'test'},{connection_mode:'draft'},{identity_verified:false}])assert(!ui.connectionCanActivate({...data,configuration:{...data.configuration,...change}},{reviewed:true}));
  assert(!ui.connectionCanActivate({...data,activation:{active:true}},{reviewed:true}));
  const unconfigured=ui.connectionPanel({configuration:{configured:false},activation:{active:false}});assert.match(copy(unconfigured),/Kézi számlázás/);assert.match(copy(unconfigured),/Technokrats Kft/);
  assert(elements(unconfigured).filter(node=>node.name==='button').every(node=>Object.hasOwn(node.attribs,'disabled')));
  const unknown=ui.connectionPanel({configuration:{configured:true,enabled:true},activation:{active:false}});assert.match(copy(unknown),/ellenőrzésre vár/);assert(!copy(unknown).includes('Tesztkörnyezet'));
});

test('operator, midnight and unsupported advance reasons are admin-only and markup remains escaped',()=>{
  const reasons={INVOICE_OPERATOR_REVIEW:/korábbi üzemeltetőhöz/,INVOICE_MIDNIGHT_REVIEW:/budapesti naptári nap/,ECEG_CONNECTION_CHANGED:/kapcsolat megváltozott/,PUBLICATION_ADVANCE_UNSUPPORTED:/Előleg\/végszámla kézi rendezése/};
  for(const [code,expected]of Object.entries(reasons))assert.match(copy(ui.adminInvoiceState({automation:{status:'manual_attention',error_code:code}},{origin})),expected);
  const html=ui.paymentCell({invoice_number:'<img src=x onerror=alert(1)>',invoice_url:'https://documents.invalid/invoice.pdf'},{origin});assert(!elements(html).some(node=>node.name==='img'));assert.match(copy(html),/<img/);
  const hostile=ui.adminInvoiceState({automation:{status:'<script>bad()</script>',error_code:'<img src=x>',job_id:'" onclick="bad()'}});assert(!elements(hostile).some(node=>['script','img'].includes(node.name)));
});

test('existing-invoice recovery is admin-only and requires an explicit server capability',()=>{
  const info={status:'uncertain',job_id:job,can_link:true,external_id:'MENTAL-SUB-'+id};
  const markup=ui.adminInvoiceState({automation:info},{origin}),form=elements(markup).find(node=>node.name==='form');
  assert(form);assert.equal(form.attribs['data-invoice-link-job'],job);assert.match(copy(markup),/új számlát nem hoz létre/);
  const input=all(form).find(node=>node.name==='input');assert.equal(input.attribs.name,'provider_invoice_id');assert.equal(input.attribs.pattern,'[A-Za-z0-9_-]{32}');assert(Object.hasOwn(input.attribs,'required'));
  assert(!elements(ui.adminInvoiceState({automation:{...info,can_link:false}},{origin})).some(node=>node.name==='form'));
  const owner=ui.paymentCell({status:'succeeded',automation:info},{origin});assert(!owner.includes(info.external_id));assert(!owner.includes(job));assert(!elements(owner).some(node=>node.name==='form'));
});
