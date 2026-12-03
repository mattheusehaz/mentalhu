'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {createFixture,PNG,BILLING,CONTENT}=require('./test-provider-publications-fixture.cjs');

const pathFor=id=>'/api/provider/publications/'+id;
const adminPath=id=>'/api/admin/provider-publications/'+id;
function status(response,expected){assert.equal(response.status,expected,JSON.stringify(response.body));return response.body;}
function privateResponse(response){
  assert.match(response.headers.get('cache-control')||'',/private/);
  assert.match(response.headers.get('cache-control')||'',/no-store/);
}
function publication(response){
  assert([200,201].includes(response.status),JSON.stringify(response.body));
  assert(response.body.publication?.id,'A mutation returns its current publication');
  return response.body.publication;
}
function uploadForm(revision,{bytes=PNG,type='image/png',name='synthetic.png',alt_text='Szintetikus tesztkép',caption='Teszt képaláírás',credit='Saját tesztkép'}={}){
  const form=new FormData();form.set('expected_revision',revision);form.set('alt_text',alt_text);form.set('caption',caption);form.set('credit',credit);form.set('file',new Blob([bytes],{type}),name);return form;
}
async function eventually(fn,label){
  const deadline=Date.now()+4000;let last;
  do {last=await fn();if(last)return last;await new Promise(resolve=>setTimeout(resolve,10));}while(Date.now()<deadline);
  assert.fail('Timed out waiting for '+label+'; last result: '+JSON.stringify(last));
}

test('Provider publication: isolated PostgreSQL, actual HTTP auth, content, payment and publication gates',{timeout:120000},async t=>{
  const f=await createFixture();t.after(()=>f.close());
  const originalNow=f.now();
  const row=async id=>(await f.db.query('SELECT * FROM provider_publications WHERE id=$1',[id])).rows[0];
  const payment=async id=>(await f.db.query('SELECT * FROM provider_publication_payments WHERE id=$1',[id])).rows[0];
  const images=async id=>(await f.db.query('SELECT * FROM provider_publication_images WHERE publication_id=$1 ORDER BY position',[id])).rows;
  const draft=async(owner,fields={})=>publication(await owner.client.call('/api/provider/publications',{method:'POST',data:{...CONTENT,...fields}}));
  const save=async(owner,p,fields={})=>publication(await owner.client.call(pathFor(p.id),{method:'PUT',data:{...CONTENT,...fields,expected_revision:p.revision}}));
  const submit=async(owner,p)=>publication(await owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:true}}));
  const action=async(p,name,extra={})=>f.admin.call(adminPath(p.id)+'/action',{method:'POST',data:{action:name,expected_revision:p.revision,...extra}});
  const approve=async(owner,p)=>publication(await action(await submit(owner,p),'approve'));
  const releasePoll=async id=>f.db.query("UPDATE provider_publication_payments SET checked_at='2000-01-01T00:00:00Z',check_claim_until=NULL WHERE id=$1",[id]);
  const expireMembership=async owner=>f.db.query('UPDATE provider_listing_entitlements SET free_until=$2 WHERE listing_id=$1',[owner.listing.id,new Date(f.now().valueOf()-1000)]);
  const checkout=async(owner,p,extra={})=>{
    const result=await owner.client.call(pathFor(p.id)+'/checkout',{method:'POST',data:{...BILLING,expected_revision:p.revision,...extra}});
    const body=status(result,200);assert(body.payment?.id,JSON.stringify(body));return body;
  };
  const settle=async(owner,order)=>{
    const current=await payment(order.payment.id);f.gateway.succeed(current.barion_payment_id);await releasePoll(current.id);await f.service.refreshPayment(current.id,owner.id);return row(current.publication_id);
  };
  const paid=async(owner,fields={})=>{
    const approved=await approve(owner,await draft(owner,fields)),order=await checkout(owner,approved);
    return {publication:await settle(owner,order),order};
  };

  await t.test('Anonymous requests, foreign manuscripts and CSRF/origin are rejected without mutations',async()=>{
    const owner=await f.seedAccount('auth-owner'),other=await f.seedAccount('auth-other'),anonymous=f.client();await anonymous.bootstrap();
    assert.equal((await anonymous.call('/api/provider/publications')).status,401);
    assert.equal((await anonymous.call('/api/provider/publications',{method:'POST',data:CONTENT})).status,401);
    for(const options of [{withCsrf:false},{origin:'https://foreign.example'},{crossSite:true}]){
      assert.equal((await owner.client.call('/api/provider/publications',{method:'POST',data:CONTENT,...options})).status,403);
    }
    for(const forged of [{account_id:other.id},{listing_id:other.listing.id}])assert.equal((await owner.client.call('/api/provider/publications',{method:'POST',data:{...CONTENT,...forged}})).status,400,'A supplied foreign account/profile cannot create a manuscript');
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publications')).rows[0].n,0);
    const p=await draft(owner);
    for(const suffix of ['', '/preview','/payment-summary'])assert.equal((await other.client.call(pathFor(p.id)+suffix)).status,404,suffix);
    for(const [suffix,method,data] of [['','PUT',{...CONTENT,expected_revision:p.revision}],['/submit','POST',{expected_revision:p.revision,rights_accepted:true}],['/checkout','POST',{...BILLING,expected_revision:p.revision}]]){
      assert.equal((await other.client.call(pathFor(p.id)+suffix,{method,data})).status,404,suffix);
    }
    assert.equal((await other.client.call(adminPath(p.id))).status,401,'Account membership is not administrator authorization');
    assert.equal((await row(p.id)).account_id,owner.id);
    assert.equal((await row(p.id)).listing_id,owner.listing.id);
    privateResponse(await owner.client.call(pathFor(p.id)));
    const reader=await f.seedAccount('auth-reader',{provider:false});
    assert.equal((await reader.client.call('/api/provider/publications',{method:'POST',data:CONTENT})).status,403,'An unrelated reader cannot create a provider manuscript');
    const disabled=await f.seedAccount('auth-disabled',{disabled:true}),unverified=await f.seedAccount('auth-unverified',{verified:false});
    for(const account of [disabled,unverified])assert.equal((await account.client.call('/api/provider/publications')).status,401);
  });

  await t.test('Exactly 5,000 Unicode code points including spaces fit; 5,001 and stale revisions fail atomically',async()=>{
    const owner=await f.seedAccount('unicode-owner');
    const title='Teszt',excerpt='egy kettő';
    const body='😀 '.repeat(2493); // 4,986 code points + title 5 + excerpt 9 = 5,000.
    assert.equal(Array.from(title+excerpt+body).length,5000);
    // Keep an interior space at the boundary; trimming a terminal space must not
    // make an over-limit manuscript accidentally pass.
    const exact={title,excerpt,body:body.slice(0,-1)+'a'};
    let p=await draft(owner,exact);assert.equal(p.char_count,5000);assert.equal((await row(p.id)).body,exact.body);
    const tooLong=await owner.client.call(pathFor(p.id),{method:'PUT',data:{...exact,body:exact.body+'😀',expected_revision:p.revision}});
    assert.equal(tooLong.status,400);assert.equal(tooLong.body.code,'TEXT_LIMIT_EXCEEDED');
    assert.equal((await row(p.id)).revision,p.revision);assert.equal((await row(p.id)).char_count,5000);
    const previous=p.revision;p=await save(owner,p,{title:'Új tesztcím',body:'😀'.repeat(60)});assert.notEqual(p.revision,previous);
    const stale=await owner.client.call(pathFor(p.id),{method:'PUT',data:{...CONTENT,expected_revision:previous}});
    assert.equal(stale.status,409);assert.equal(stale.body.code,'REVISION_CONFLICT');
    await assert.rejects(f.db.query('UPDATE provider_publications SET body=$2 WHERE id=$1',[p.id,'x'.repeat(5001)]),{code:'23514'},'The database also rejects bypassing the aggregate length limit');
    const persisted=await row(p.id);assert.equal(persisted.revision,p.revision);assert.equal(persisted.body,'😀'.repeat(60));
  });

  await t.test('Three byte-sniffed images remain private; fourth, spoofed bytes and oversized uploads fail',async()=>{
    const owner=await f.seedAccount('image-owner'),foreign=await f.seedAccount('image-foreign'),anonymous=f.client();await anonymous.bootstrap();
    let p=await draft(owner,{title:'Privát kézirat <script>alert(1)</script>',body:'Biztonságos szöveg: <img src=x onerror=alert(1)> és további szakmai tesztszöveg, legalább ötven karakterrel.'});
    for(const bytes of [Buffer.from('<html><script>alert(1)</script></html>'),Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),PNG.subarray(0,30)]){
      assert.equal((await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision,{bytes})})).status,400);
    }
    assert.equal((await images(p.id)).length,0);
    p=publication(await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision,{type:'image/jpeg',name:'misleading.jpg'})}));
    const first=(await images(p.id))[0];assert.equal(first.mime_type,'image/png','Real bytes determine the media type');assert(first.data.equals(PNG));assert.equal(first.media_id,null);
    const ownerImage=await owner.client.call(pathFor(p.id)+'/images/'+first.id,{raw:true});status(ownerImage,200);privateResponse(ownerImage);assert.match(ownerImage.headers.get('content-type'),/^image\/png/);assert(ownerImage.body.equals(PNG));
    assert.equal((await anonymous.call(pathFor(p.id)+'/images/'+first.id)).status,401);
    assert.equal((await foreign.client.call(pathFor(p.id)+'/images/'+first.id)).status,404);
    const adminImage=await f.admin.call(adminPath(p.id)+'/images/'+first.id,{raw:true});status(adminImage,200);privateResponse(adminImage);assert(adminImage.body.equals(PNG));
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM media')).rows[0].n,0,'Private image bytes do not enter the public media table');
    const preview=await owner.client.call(pathFor(p.id)+'/preview');status(preview,200);privateResponse(preview);assert(!preview.body.includes('<script>alert(1)</script>'));assert(!preview.body.includes('<img src=x onerror=alert(1)>'));assert(preview.body.includes('&lt;script&gt;'));
    status(await f.admin.call(adminPath(p.id)+'/preview'),200);
    for(let i=1;i<3;i++)p=publication(await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision,{name:'test-'+i+'.png'})}));
    const fourth=await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision)});assert.equal(fourth.status,400);assert.equal(fourth.body.code,'IMAGE_LIMIT_EXCEEDED');
    assert.equal((await images(p.id)).length,3);assert.equal((await row(p.id)).revision,p.revision);
    const separate=await draft(owner),oversize=Buffer.alloc(5*1024*1024+1);PNG.copy(oversize);
    const tooLarge=await owner.client.call(pathFor(separate.id)+'/images',{method:'POST',form:uploadForm(separate.revision,{bytes:oversize})});assert([400,413].includes(tooLarge.status),JSON.stringify(tooLarge.body));assert.equal((await images(separate.id)).length,0);
    const csrfDenied=await owner.client.call(pathFor(separate.id)+'/images',{method:'POST',form:uploadForm(separate.revision),withCsrf:false});assert.equal(csrfDenied.status,403);
  });

  await t.test('Submission freezes content and images; review approval binds the exact revised manuscript',async()=>{
    const owner=await f.seedAccount('revision-owner');let p=await draft(owner);
    p=publication(await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision,{credit:''})}));
    assert.equal((await owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:true}})).status,400,'Image rights/source are required before review');
    const image=(await images(p.id))[0];
    p=publication(await owner.client.call(pathFor(p.id)+'/images/'+image.id,{method:'PATCH',data:{expected_revision:p.revision,credit:'Saját tesztkép',alt_text:'Tesztkép',caption:''}}));
    assert.equal((await owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:false}})).status,400);
    p=await submit(owner,p);assert.equal(p.status,'submitted');const submittedRevision=p.revision;
    for(const [suffix,method,data] of [['','PUT',{...CONTENT,expected_revision:p.revision}],['/images/'+image.id,'PATCH',{expected_revision:p.revision,credit:'Más forrás'}],['/images/'+image.id,'DELETE',{expected_revision:p.revision}]]){
      const response=await owner.client.call(pathFor(p.id)+suffix,{method,data});assert.equal(response.status,409);assert.equal(response.body.code,'PUBLICATION_LOCKED');
    }
    assert.equal((await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision)})).status,409);
    for(const options of [{withCsrf:false},{origin:'https://foreign.example'}])assert.equal((await f.admin.call(adminPath(p.id)+'/action',{method:'POST',data:{action:'approve',expected_revision:p.revision},...options})).status,403);
    const badApproval=await action(p,'approve',{expected_revision:crypto.randomUUID()});assert.equal(badApproval.status,409);assert.equal(badApproval.body.code,'REVISION_CONFLICT');
    p=publication(await action(p,'request_changes',{reason:'Kérünk egy pontosított szakmai mondatot.'}));assert.equal(p.status,'changes_requested');
    p=await save(owner,p,{body:CONTENT.body+' A kért pontosítás bekerült.'});assert.notEqual(p.revision,submittedRevision);
    p=await submit(owner,p);assert.equal((await action(p,'approve',{expected_revision:submittedRevision})).status,409);
    p=publication(await action(p,'approve'));assert.equal(p.status,'approved');assert.equal(p.approved_revision,p.revision);
    assert.equal((await action(p,'publish')).status,402,'Approval alone does not publish an unpaid article');
    const approvedRevision=p.revision;p=await save(owner,p,{body:CONTENT.body+' Jóváhagyás után még egy pontosítás.'});
    assert.notEqual(p.revision,approvedRevision);assert.equal((await row(p.id)).approved_revision,null,'Editing approved but unpaid text invalidates approval');
    assert.equal((await owner.client.call(pathFor(p.id)+'/checkout',{method:'POST',data:{...BILLING,expected_revision:approvedRevision}})).status,409);
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_payments WHERE publication_id=$1',[p.id])).rows[0].n,0);
  });

  await t.test('Only legacy-free or production-paid membership permits review and checkout',async()=>{
    for(const membership of ['none','expired','sandbox']){
      const owner=await f.seedAccount('membership-'+membership,{membership}),p=await draft(owner);
      const denied=await owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:true}});
      assert.equal(denied.status,403,membership);assert.equal(denied.body.code,'MEMBERSHIP_REQUIRED');assert.equal((await row(p.id)).status,'draft');
    }
    for(const membership of ['legacy','paid']){
      const owner=await f.seedAccount('membership-'+membership,{membership}),p=await draft(owner);assert.equal((await submit(owner,p)).status,'submitted');
    }
    const owner=await f.seedAccount('membership-expires'),p=await submit(owner,await draft(owner));
    await expireMembership(owner);
    assert.equal((await action(p,'approve')).status,403,'Membership is rechecked at approval');
    await f.db.query("UPDATE provider_listing_entitlements SET free_until=now()+interval '10 years' WHERE listing_id=$1",[owner.listing.id]);
    const approved=publication(await action(p,'approve'));
    await expireMembership(owner);
    const before=f.gateway.calls.length;assert.equal((await owner.client.call(pathFor(p.id)+'/checkout',{method:'POST',data:{...BILLING,expected_revision:approved.revision}})).status,403);assert.equal(f.gateway.calls.length,before);
  });

  await t.test('Parallel checkout charges once, exposes a reduced summary and waits for explicit administrator publication',async()=>{
    const owner=await f.seedAccount('payment-owner'),foreign=await f.seedAccount('payment-foreign');let p=await draft(owner);
    p=publication(await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision)}));p=await approve(owner,p);
    const before=f.gateway.calls.length;
    const concurrent=await Promise.all([checkout(owner,p,{gross:1,net:1,currency:'EUR'}),checkout(owner,p),checkout(owner,p)]);
    assert.equal(new Set(concurrent.map(result=>result.payment.id)).size,1);assert.equal(f.gateway.calls.length-before,1);
    const order=concurrent[0],stored=await payment(order.payment.id),request=f.gateway.calls.at(-1).request;
    assert.equal(stored.gross,12700);assert.equal(stored.net,10000);assert.equal(stored.vat,2700);assert.equal(stored.revision,p.revision);
    assert.equal(request.Currency,'HUF');assert.equal(request.Transactions[0].Total,12700);assert.equal(request.Transactions[0].Payee,f.env.BARION_PAYEE_EMAIL);
    assert.notEqual(request.InitiateRecurrence,true);assert(!Object.hasOwn(request,'RecurrenceId'));assert(!Object.hasOwn(request,'TraceId'));
    assert.equal((await foreign.client.call('/api/provider/publications/payments/'+stored.id)).status,404);
    const summary=status(await owner.client.call(pathFor(p.id)+'/payment-summary'),200);
    for(const value of [CONTENT.title,CONTENT.body,owner.listing.name,'Saját tesztkép'])assert(!JSON.stringify(summary).includes(value),'Payment/Pixel summary excludes manuscript and profile data');
    assert.equal((await owner.client.call(pathFor(p.id),{method:'PUT',data:{...CONTENT,expected_revision:p.revision}})).status,409,'An open payment freezes its purchased revision');
    await releasePoll(stored.id);const readsBeforeSpoof=f.gateway.stateCalls;
    status(await owner.client.call('/api/barion/publications/callback',{method:'POST',data:{PaymentId:stored.barion_payment_id,Status:'Succeeded',Total:12700}}),200);
    await eventually(async()=>{const value=await payment(stored.id);return f.gateway.stateCalls>readsBeforeSpoof&&!value.check_claim_until&&value;},'spoof callback state lookup');
    assert.notEqual((await row(p.id)).status,'paid','The callback body is not payment evidence');
    const pending=await row(p.id);assert.equal(pending.article_id,null);
    f.gateway.succeed(stored.barion_payment_id);await releasePoll(stored.id);
    await Promise.all([owner.client.call('/api/barion/publications/callback',{method:'POST',data:{PaymentId:stored.barion_payment_id}}),owner.client.call('/api/barion/publications/callback',{method:'POST',data:{PaymentId:stored.barion_payment_id}})]);
    await eventually(async()=>{const value=await row(p.id);return value.status==='paid'&&value;},'verified callback payment');
    p=await row(p.id);assert.equal(p.article_id,null,'A settled charge never auto-publishes');
    assert.equal(status(await f.client().call('/api/public/articles?paginated=true&q='+encodeURIComponent(CONTENT.title)),200).total,0,'Paid manuscripts remain absent from the public article API');
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_invoices WHERE payment_id=$1',[stored.id])).rows[0].n,1);
    const paidAt=p.paid_at.toISOString();await f.service._test.applyState(stored.id,await f.gateway.state(stored.barion_payment_id));assert.equal((await row(p.id)).paid_at.toISOString(),paidAt);
    const published=publication(await action(p,'publish'));assert.equal(published.status,'published');
    const publishedRecord=await row(published.id),article=(await f.db.query('SELECT * FROM articles WHERE id=$1',[publishedRecord.article_id])).rows[0];assert.equal(article.status,'published');assert.equal(article.title,CONTENT.title);
    assert.equal(status(await f.client().call('/api/public/articles?paginated=true&q='+encodeURIComponent(CONTENT.title)),200).total,1);
    const publicPage=await f.client().call('/cikk/'+article.slug);status(publicPage,200);assert(publicPage.body.includes('Fizetett szakértői megjelenés'));
    const image=(await images(p.id))[0];assert(image.media_id);const publicImage=await f.client().call('/media/'+image.media_id,{raw:true});status(publicImage,200);assert(publicImage.body.equals(PNG));
    const articleCount=(await f.db.query('SELECT count(*)::int AS n FROM articles')).rows[0].n;
    const duplicated=publication(await action(published,'publish'));assert.equal((await row(duplicated.id)).article_id,publishedRecord.article_id);assert.equal((await f.db.query('SELECT count(*)::int AS n FROM articles')).rows[0].n,articleCount);
    assert.equal(f.mailAttempts,0);
  });

  await t.test('Authenticated payment state is bound to amount, currency, merchant, order and transaction',async()=>{
    const spoofs=[['amount',state=>{state.Total=1;}],['currency',state=>{state.Currency='EUR';}],['merchant',state=>{state.Transactions[0].Payee.Email='attacker@example.test';}],['order',state=>{state.PaymentRequestId=crypto.randomUUID();}],['payment',state=>{state.PaymentId=crypto.randomUUID();}],['transaction-order',state=>{state.Transactions[0].POSTransactionId='foreign-order';}],['transaction-amount',state=>{state.Transactions[0].Total=1;}],['transaction-currency',state=>{state.Transactions[0].Currency='EUR';}],['transaction-id',state=>{delete state.Transactions[0].TransactionId;}]];
    for(const [name,mutate] of spoofs){
      const owner=await f.seedAccount('spoof-'+name),p=await approve(owner,await draft(owner)),order=await checkout(owner,p),stored=await payment(order.payment.id);
      mutate(f.gateway.succeed(stored.barion_payment_id));await releasePoll(stored.id);await f.service.refreshPayment(stored.id,owner.id);
      assert.equal((await payment(stored.id)).status,'manual_review',name);assert.equal((await row(p.id)).paid_at,null,name);assert.equal((await row(p.id)).article_id,null,name);
      assert.equal((await action(await row(p.id),'publish')).status,402,name);
      assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_invoices WHERE payment_id=$1',[stored.id])).rows[0].n,0,name);
    }
  });

  await t.test('Uncertain start reuses its exact idempotent request and parallel state refresh coalesces',async()=>{
    const owner=await f.seedAccount('uncertain-owner'),p=await approve(owner,await draft(owner));f.gateway.uncertain();
    const order=await checkout(owner,p),before=await payment(order.payment.id);assert.equal(before.status,'uncertain');
    const firstCall=f.gateway.calls.at(-1);await f.service._test.startPayment(before.id);
    assert.equal(f.gateway.calls.at(-1).key,firstCall.key);assert.deepEqual(f.gateway.calls.at(-1).request,firstCall.request);assert.equal((await payment(before.id)).status,'pending');
    assert.equal(f.gateway.byKey.size,new Set(f.gateway.calls.map(call=>call.key)).size);
    await releasePoll(before.id);const reads=f.gateway.stateCalls;
    await Promise.all([f.service.refreshPayment(before.id,owner.id),f.service.refreshPayment(before.id,owner.id),f.service.refreshPayment(before.id,owner.id)]);
    assert.equal(f.gateway.stateCalls-reads,1,'A database claim prevents concurrent v4 polling');
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_payments WHERE publication_id=$1',[p.id])).rows[0].n,1);
  });

  await t.test('Late callbacks from a failed order cannot satisfy or overwrite its replacement order',async()=>{
    const owner=await f.seedAccount('historical-order'),p=await approve(owner,await draft(owner)),first=await checkout(owner,p),old=await payment(first.payment.id);
    const failed=await f.gateway.state(old.barion_payment_id);failed.Status='Failed';await f.service._test.applyState(old.id,failed);
    assert.equal((await row(p.id)).status,'approved');
    const second=await checkout(owner,await row(p.id));assert.notEqual(second.payment.id,old.id);assert.equal((await row(p.id)).current_payment_id,second.payment.id);
    await f.service._test.applyState(old.id,failed);assert.equal((await row(p.id)).status,'payment_pending');
    const lateSuccess=f.gateway.succeed(old.barion_payment_id);await f.service._test.applyState(old.id,lateSuccess);
    assert.equal((await row(p.id)).status,'payment_pending');assert.equal((await row(p.id)).paid_at,null);assert.equal((await payment(old.id)).error_code,'HISTORICAL_PAYMENT_REVIEW');
    const settled=await settle(owner,second);assert.equal(settled.status,'paid');const paidAt=settled.paid_at.toISOString();
    await f.service._test.applyState(old.id,failed);await f.service._test.applyState(old.id,f.gateway.refund(old.barion_payment_id));
    assert.equal((await row(p.id)).status,'paid');assert.equal((await row(p.id)).paid_at.toISOString(),paidAt);assert.equal((await row(p.id)).current_payment_id,second.payment.id);
    assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_invoices WHERE payment_id=$1',[second.payment.id])).rows[0].n,1);
  });

  await t.test('Concurrent reservations and publication obey two actual appearances per Budapest month',async()=>{
    f.setNow('2028-01-31T22:59:59Z');
    try{
      const owner=await f.seedAccount('quota-owner'),drafts=await Promise.all([draft(owner,{title:'Első havi tesztcikk'}),draft(owner,{title:'Második havi tesztcikk'}),draft(owner,{title:'Harmadik havi tesztcikk'})]);
      const attempts=await Promise.all(drafts.map(p=>owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:true}})));
      assert.equal(attempts.filter(result=>result.status===200).length,2);const blocked=attempts.find(result=>result.status===409);assert(blocked);assert.equal(blocked.body.code,'PUBLICATION_QUOTA_FULL');
      const accepted=attempts.filter(result=>result.status===200).map(publication);const charged=[];
      for(const submitted of accepted){const approved=publication(await action(submitted,'approve')),order=await checkout(owner,approved);charged.push(await settle(owner,order));}
      const results=await Promise.all(charged.map(p=>action(p,'publish')));assert(results.every(result=>result.status===200),JSON.stringify(results));const published=results.map(publication);
      const remaining=await row(drafts.find(p=>!accepted.some(a=>a.id===p.id)).id);
      assert.equal((await owner.client.call(pathFor(remaining.id)+'/submit',{method:'POST',data:{expected_revision:remaining.revision,rights_accepted:true}})).status,409);
      const originalPublished=await row(published[0].id),ledgerBefore=originalPublished.published_at.toISOString();
      const hidden=publication(await action(published[0],'unpublish',{reason:'Izolált teszt visszavonás.'}));assert.equal(hidden.status,'unpublished');assert.equal((await row(hidden.id)).published_at.toISOString(),ledgerBefore);
      assert.equal((await owner.client.call(pathFor(remaining.id)+'/submit',{method:'POST',data:{expected_revision:remaining.revision,rights_accepted:true}})).status,409,'Unpublishing does not refund the consumed monthly appearance');
      const calls=f.gateway.calls.length,republished=publication(await action(hidden,'republish'));assert.equal((await row(republished.id)).article_id,originalPublished.article_id);assert.equal(f.gateway.calls.length,calls);assert.equal((await row(hidden.id)).published_at.toISOString(),ledgerBefore);
      f.setNow('2028-01-31T23:00:00Z'); // February 1, 00:00 in Budapest; still January UTC.
      const nextMonth=await submit(owner,remaining);assert.equal(nextMonth.status,'submitted');
      const approved=publication(await action(nextMonth,'approve')),order=await checkout(owner,approved),settled=await settle(owner,order),last=publication(await action(settled,'publish'));
      assert.equal((await row(last.id)).published_at.toISOString(),'2028-01-31T23:00:00.000Z');
      const months=(await f.db.query("SELECT to_char(published_at AT TIME ZONE 'Europe/Budapest','YYYY-MM') AS month,count(*)::int AS n FROM provider_publications WHERE account_id=$1 AND published_at IS NOT NULL GROUP BY month ORDER BY month",[owner.id])).rows;
      assert.deepEqual(months,[{month:'2028-01',n:2},{month:'2028-02',n:1}]);
      const beforeDuplicate=(await row(last.id)).published_at.toISOString();await action(last,'publish');assert.equal((await row(last.id)).published_at.toISOString(),beforeDuplicate);
    }finally{f.setNow(originalNow);}
  });

  await t.test('Outstanding reservations survive a month change, including summer UTC offset',async()=>{
    f.setNow('2027-03-31T21:59:59Z');
    try{
      const owner=await f.seedAccount('rollover-owner'),one=await submit(owner,await draft(owner,{title:'Márciusi függő kézirat'})),two=await submit(owner,await draft(owner,{title:'Második függő kézirat'})),third=await draft(owner,{title:'Áprilisi új kézirat'});
      f.setNow('2027-03-31T22:00:00Z'); // April 1 in Budapest (UTC+2).
      assert.equal((await owner.client.call(pathFor(third.id)+'/submit',{method:'POST',data:{expected_revision:third.revision,rights_accepted:true}})).status,409,'Outstanding manuscripts still reserve publication capacity');
      publication(await owner.client.call(pathFor(two.id)+'/withdraw',{method:'POST',data:{expected_revision:two.revision}}));
      assert.equal((await submit(owner,third)).status,'submitted');
      const approved=publication(await action(one,'approve')),order=await checkout(owner,approved),settled=await settle(owner,order),published=publication(await action(settled,'publish'));
      const month=(await f.db.query("SELECT to_char(published_at AT TIME ZONE 'Europe/Budapest','YYYY-MM') AS month FROM provider_publications WHERE id=$1",[published.id])).rows[0].month;assert.equal(month,'2027-04');
    }finally{f.setNow(originalNow);}
  });

  await t.test('A paid appearance survives membership expiry but not disabled-account publication',async()=>{
    const owner=await f.seedAccount('paid-expiry'),result=await paid(owner);
    await expireMembership(owner);
    assert.equal(publication(await action(result.publication,'publish')).status,'published','The paid contractual appearance is fulfilled after membership expiry');
    const disabled=await f.seedAccount('paid-disabled'),pending=await paid(disabled);await f.db.query('UPDATE provider_accounts SET disabled_at=now() WHERE id=$1',[disabled.id]);
    const denied=await action(pending.publication,'publish');assert.equal(denied.status,409,JSON.stringify(denied.body));assert.equal(denied.body.code,'PROVIDER_UNAVAILABLE');assert.equal((await row(pending.publication.id)).article_id,null);
    assert.equal((await payment(pending.order.payment.id)).status,'succeeded','Disabling an account does not silently erase the settled charge');
  });

  await t.test('The immutable approved/payment snapshot rejects an out-of-band manuscript change',async()=>{
    const owner=await f.seedAccount('snapshot-mismatch'),result=await paid(owner);
    await f.db.query('UPDATE provider_publications SET body=body||$2 WHERE id=$1',[result.publication.id,' Másik író által módosított, jóvá nem hagyott szöveg.']);
    const denied=await action(result.publication,'publish');assert.equal(denied.status,409);assert.equal(denied.body.code,'APPROVAL_MISMATCH');assert.equal((await row(result.publication.id)).article_id,null);
    assert.equal((await payment(result.order.payment.id)).status,'succeeded','The paid amount remains available for manual fulfillment or refund');
  });

  await t.test('Full refunds block publication, withdraw a published article and cannot be undone by stale callbacks',async()=>{
    const owner=await f.seedAccount('refunded-owner'),result=await paid(owner),stored=await payment(result.order.payment.id);
    const staleSuccess=await f.gateway.state(stored.barion_payment_id);f.gateway.refund(stored.barion_payment_id);await releasePoll(stored.id);await f.service.refreshPayment(stored.id,owner.id);
    assert.equal((await payment(stored.id)).status,'refunded');assert.equal((await row(result.publication.id)).status,'refunded');
    assert((await action(await row(result.publication.id),'publish')).status>=400);assert.equal((await row(result.publication.id)).article_id,null);
    await f.service._test.applyState(stored.id,staleSuccess);assert.equal((await payment(stored.id)).status,'refunded');assert.equal((await row(result.publication.id)).status,'refunded');
    const after=await f.seedAccount('refund-after-publish');let manuscript=await draft(after);
    const jpeg=fs.readFileSync(path.join(f.root,'assets/hero-hq.jpg'));
    manuscript=publication(await after.client.call(pathFor(manuscript.id)+'/images',{method:'POST',form:uploadForm(manuscript.revision,{bytes:jpeg,type:'image/jpeg',name:'existing-test-asset.jpg'})}));
    manuscript=await approve(after,manuscript);const order=await checkout(after,manuscript),fulfilled={publication:await settle(after,order),order},published=publication(await action(fulfilled.publication,'publish'));
    const copiedImage=(await images(published.id))[0];status(await f.client().call('/media/'+copiedImage.media_id,{raw:true}),200);
    const paidPayment=await payment(fulfilled.order.payment.id),firstPublishedAt=(await row(published.id)).published_at.toISOString();status(await f.client().call(published.article_url),200);f.gateway.refund(paidPayment.barion_payment_id);await releasePoll(paidPayment.id);await f.service.refreshPayment(paidPayment.id,after.id);
    assert.equal((await row(published.id)).published_at.toISOString(),firstPublishedAt,'Refunds do not erase consumed monthly appearances');
    assert.equal((await f.db.query('SELECT status FROM articles WHERE id=$1',[(await row(published.id)).article_id])).rows[0].status,'draft');assert((await action(await row(published.id),'republish')).status>=400);
    status(await f.client().call(published.article_url),404);
    status(await f.client().call('/media/'+copiedImage.media_id),404);status(await after.client.call(pathFor(published.id)+'/images/'+copiedImage.id,{raw:true}),200);
    const invoice=(await f.db.query('SELECT status FROM provider_publication_invoices WHERE payment_id=$1',[paidPayment.id])).rows[0];assert.equal(invoice.status,'credit_required');
  });

  await t.test('Partial goodwill refunds retain fulfillment and create a credit-note task',async()=>{
    const owner=await f.seedAccount('partial-refund'),result=await paid(owner),stored=await payment(result.order.payment.id);f.gateway.refund(stored.barion_payment_id,1);await releasePoll(stored.id);await f.service.refreshPayment(stored.id,owner.id);
    assert.equal((await payment(stored.id)).refund_amount,1);assert.equal((await payment(stored.id)).status,'succeeded');assert.equal((await row(result.publication.id)).status,'paid');
    assert.equal((await f.db.query('SELECT status FROM provider_publication_invoices WHERE payment_id=$1',[stored.id])).rows[0].status,'credit_required');assert.equal(publication(await action(await row(result.publication.id),'publish')).status,'published');
  });

  await t.test('Sandbox success creates no live invoice and never makes an article publishable',async()=>{
    const sandbox=await createFixture({environment:'sandbox'});
    try{
      const owner=await sandbox.seedAccount('sandbox-owner');let p=publication(await owner.client.call('/api/provider/publications',{method:'POST',data:CONTENT}));
      p=publication(await owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:true}}));p=publication(await sandbox.admin.call(adminPath(p.id)+'/action',{method:'POST',data:{action:'approve',expected_revision:p.revision}}));
      const order=status(await owner.client.call(pathFor(p.id)+'/checkout',{method:'POST',data:{...BILLING,expected_revision:p.revision}}),200);
      const stored=(await sandbox.db.query('SELECT * FROM provider_publication_payments WHERE id=$1',[order.payment.id])).rows[0];sandbox.gateway.succeed(stored.barion_payment_id);await sandbox.db.query("UPDATE provider_publication_payments SET checked_at='2000-01-01T00:00:00Z',check_claim_until=NULL WHERE id=$1",[stored.id]);await sandbox.service.refreshPayment(stored.id,owner.id);
      assert.equal((await sandbox.db.query('SELECT status FROM provider_publication_payments WHERE id=$1',[stored.id])).rows[0].status,'succeeded');
      assert.equal((await sandbox.db.query('SELECT count(*)::int AS n FROM provider_publication_invoices')).rows[0].n,0);
      const denied=await sandbox.admin.call(adminPath(p.id)+'/action',{method:'POST',data:{action:'publish',expected_revision:p.revision}});assert.equal(denied.status,402);assert.equal((await sandbox.db.query('SELECT count(*)::int AS n FROM articles')).rows[0].n,0);assert.equal(sandbox.mailAttempts,0);
    }finally{await sandbox.close();}
  });

  assert.equal(f.mailAttempts,0);
  console.log('PROVIDER_PUBLICATIONS_DB_OK: owner/admin privacy, real session/CSRF/origin checks, 5000 Unicode characters, MIME bytes and 3-image limit, revision-bound approval/payment, production membership, one-time 12700 HUF, checkout/poll races, spoof rejection, Budapest quota/month rollovers, explicit publication, duplicate/refund ledger, sandbox and invoice separation. No real payment or email.');
});

test('Free launch: exact Budapest cutoff, audited free publication and preserved financial history',{timeout:120000},async t=>{
  const cutoff='2027-03-31T22:00:00.000Z',lastFree='2027-03-31T21:59:59.999Z';
  const f=await createFixture({at:lastFree});t.after(()=>f.close());
  const row=async id=>(await f.db.query('SELECT * FROM provider_publications WHERE id=$1',[id])).rows[0];
  const payment=async id=>(await f.db.query('SELECT * FROM provider_publication_payments WHERE id=$1',[id])).rows[0];
  const draft=async(owner,fields={})=>publication(await owner.client.call('/api/provider/publications',{method:'POST',data:{...CONTENT,...fields}}));
  const submit=async(owner,p)=>publication(await owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:true}}));
  const action=async(p,name,extra={})=>f.admin.call(adminPath(p.id)+'/action',{method:'POST',data:{action:name,expected_revision:p.revision,...extra}});
  const approve=async(owner,p)=>publication(await action(await submit(owner,p),'approve'));
  const count=async(table,id)=>(await f.db.query('SELECT count(*)::int AS n FROM '+table+(id?' WHERE publication_id=$1':''),id?[id]:[])).rows[0].n;
  const refresh=async(owner,id)=>{await f.db.query("UPDATE provider_publication_payments SET checked_at='2000-01-01T00:00:00Z',check_claim_until=NULL WHERE id=$1",[id]);return f.service.refreshPayment(id,owner.id);};
  // Persist synthetic pre-existing orders to exercise deployment with historical
  // pending/unknown payments. Only the in-memory gateway is ever contacted.
  async function historicalOrder(owner,p,{sent=false,uncertain=false}={}){
    const stored=await row(p.id),id=crypto.randomUUID(),idempotency=crypto.randomUUID(),config=f.service._test.config;
    const request=f.service._test.paymentRequest(id,p.id,owner.email);let response=null;
    if(sent){if(uncertain)f.gateway.uncertain();try{response=await f.gateway.start(request,idempotency);}catch(error){assert.equal(error.code,'BARION_RESULT_UNCERTAIN');}}
    const fingerprint=crypto.createHash('sha256').update(config.environment+'\0'+config.posKey+'\0'+config.payee).digest('hex');
    await f.db.query(`INSERT INTO provider_publication_payments(id,publication_id,account_id,listing_id,revision,content_snapshot,environment,status,payment_request_id,idempotency_key,merchant_fingerprint,request_ciphertext,billing_ciphertext,terms_version,terms_snapshot,consents,consent_at,created_at,updated_at,next_attempt_at,start_attempts,barion_payment_id,gateway_url)
      VALUES($1,$2,$3,$4,$5,$6,'production',$7,$1,$8,$9,$10,$11,'synthetic-historical-order','Synthetic historical order; no real charge.', '{}'::jsonb,$12,$12,$12,$12,$13,$14,$15)`,
      [id,p.id,owner.id,owner.listing.id,p.revision,stored.approved_snapshot,sent?(uncertain?'uncertain':'pending'):'created',idempotency,fingerprint,f.service._test.seal(request),f.service._test.seal({...BILLING,billing_email:owner.email}),f.now(),sent?1:0,response?response.PaymentId.replace(/-/g,'').toLowerCase():null,response?.GatewayUrl||null]);
    await f.db.query("UPDATE provider_publications SET status='payment_pending',current_payment_id=$2 WHERE id=$1",[p.id,id]);
    return payment(id);
  }
  let freePublished;

  await t.test('SQL uses the exclusive DST cutoff, preserves end-2028 grants and never renews grandfathering',async()=>{
    const fresh=await f.seedAccount('launch-sql-new',{membership:'none'}),legacy=await f.seedAccount('launch-sql-legacy'),paid=await f.seedAccount('launch-sql-paid',{membership:'paid'}),sandbox=await f.seedAccount('launch-sql-sandbox',{membership:'sandbox'}),disabled=await f.seedAccount('launch-sql-disabled',{membership:'none',disabled:true});
    await f.db.query("UPDATE provider_listing_entitlements SET free_until='2028-12-31T23:00:00Z' WHERE listing_id=$1",[legacy.listing.id]);
    const entitled=async(id,at)=>(await f.db.query('SELECT mental_listing_entitled_at($1,$2) AS active',[id,at])).rows[0].active;
    for(const id of [fresh.listing.id,sandbox.listing.id]){assert.equal(await entitled(id,lastFree),true);assert.equal(await entitled(id,cutoff),false);}
    assert.equal(await entitled(disabled.listing.id,lastFree),false);assert.equal(await entitled(fresh.listing.id,null),false);assert.equal(await entitled(999999999,lastFree),false);
    assert.equal(await entitled(paid.listing.id,cutoff),true);
    assert.equal(await entitled(legacy.listing.id,cutoff),true);assert.equal(await entitled(legacy.listing.id,'2028-12-31T22:59:59.999Z'),true);assert.equal(await entitled(legacy.listing.id,'2028-12-31T23:00:00Z'),false);
    await f.db.query("UPDATE directory_listings SET kind='organization' WHERE id=$1",[fresh.listing.id]);assert.equal(await entitled(fresh.listing.id,lastFree),true);assert.equal(await entitled(fresh.listing.id,cutoff),false);
    await f.db.query("UPDATE directory_listings SET kind='event' WHERE id=$1",[fresh.listing.id]);assert.equal(await entitled(fresh.listing.id,cutoff),true);
    const legacyCount=await count('provider_listing_entitlements');
    await f.db.query("UPDATE provider_subscriptions SET auto_renew=true,status='active',consent_at='2027-04-01T00:00:00Z',next_payment_at='2027-05-01T00:00:00Z' WHERE listing_id=$1",[paid.listing.id]);
    await f.db.query(fs.readFileSync(path.join(f.root,'migrations/027_provider_free_launch.sql'),'utf8'));
    assert.equal(await count('provider_listing_entitlements'),legacyCount);
    assert.equal((await f.db.query('SELECT auto_renew FROM provider_subscriptions WHERE listing_id=$1',[paid.listing.id])).rows[0].auto_renew,true,'Replaying the migration never cancels a later, newly authorized subscription');
    assert.equal((await f.db.query('SELECT free_until FROM provider_listing_entitlements WHERE listing_id=$1',[legacy.listing.id])).rows[0].free_until.toISOString(),'2028-12-31T23:00:00.000Z');
    assert.equal((await f.db.query('SELECT mental_listing_entitled($1) AS active',[sandbox.listing.id])).rows[0].active,true,'Production wrapper uses the same active launch policy');
    f.setNow(cutoff);assert.equal((await f.db.query('SELECT mental_listing_entitled($1) AS active',[sandbox.listing.id])).rows[0].active,false);f.setNow(lastFree);
  });

  await t.test('A new provider publishes for free without Barion credentials, payment rows or invoice tasks',async()=>{
    f.setNow(lastFree);const owner=await f.seedAccount('launch-free-owner',{membership:'none'}),legacy=await f.seedAccount('launch-effective-legacy');
    await f.db.query("UPDATE provider_listing_entitlements SET free_until='2028-12-31T23:00:00Z' WHERE listing_id=$1",[legacy.listing.id]);
    const overview=status(await owner.client.call('/api/provider/publications'),200);assert.equal(overview.offer.active,true);assert.equal(overview.offer.free_until,cutoff);assert.equal(overview.membership.reason,'launch_free');assert.equal(overview.membership.active,true);assert.equal(overview.membership.free_until,cutoff);
    assert.equal((await f.service.getOverview(legacy.id)).membership.free_until,'2028-12-31T23:00:00.000Z');
    let p=await draft(owner);p=publication(await owner.client.call(pathFor(p.id)+'/images',{method:'POST',form:uploadForm(p.revision)}));
    const privateBytes=await count('provider_publication_images',p.id);assert.equal(privateBytes,1);
    p=await approve(owner,p);assert.equal(p.is_free,true);assert.equal(p.free_grant,null);assert.equal(p.can_publish,true);assert.equal(p.can_checkout,false);assert.equal((await row(p.id)).free_granted_at,null);
    const calls=f.gateway.calls.length,ready=f.service._test.config.ready;f.service._test.config.ready=false;
    try{
      const forbidden=await owner.client.call(pathFor(p.id)+'/checkout',{method:'POST',data:{...BILLING,expected_revision:p.revision}});assert.equal(forbidden.status,409);assert.equal(forbidden.body.code,'FREE_LAUNCH_ACTIVE');assert.equal(forbidden.body.offer.active,true);
      const summary=status(await owner.client.call(pathFor(p.id)+'/payment-summary'),200);assert.equal(summary.offer.active,true);assert.equal(summary.publication.is_free,true);assert.equal(summary.publication.can_checkout,false);assert(!('title' in summary.publication));assert.deepEqual(summary.payments,[]);
      const unauthorized=await owner.client.call(adminPath(p.id)+'/action',{method:'POST',data:{action:'publish',expected_revision:p.revision}});assert.equal(unauthorized.status,401);
      const results=await Promise.all([action(p,'publish'),action(p,'publish')]);assert(results.every(result=>result.status===200),JSON.stringify(results));p=publication(results[0]);
    }finally{f.service._test.config.ready=ready;}
    const stored=await row(p.id);assert.equal(stored.status,'published');assert.equal(stored.paid_at,null);assert.equal(stored.paid_revision,null);assert.equal(stored.free_grant_revision,p.revision);assert.equal(stored.free_granted_at.toISOString(),lastFree);assert.equal(stored.free_granted_by,'publication-admin@example.test');assert.equal(stored.free_grant_reason,'launch_2027q1');
    assert.equal(p.free_grant.revision,p.revision);assert.equal(p.free_grant.free_until,cutoff);assert.equal(p.is_free,true);assert.equal(await count('provider_publication_payments',p.id),0);assert.equal(await count('provider_publication_invoices'),0);assert.equal(f.gateway.calls.length,calls);
    assert.equal((await f.db.query("SELECT count(*)::int AS n FROM provider_publication_events WHERE publication_id=$1 AND event_type='free_publication_granted'",[p.id])).rows[0].n,1);
    const article=(await f.db.query('SELECT * FROM articles WHERE id=$1',[stored.article_id])).rows[0];assert.equal(article.publication_origin,'provider_publication');assert.equal(article.publication_funding,'free_launch');
    const image=(await f.db.query('SELECT * FROM provider_publication_images WHERE publication_id=$1',[p.id])).rows[0];assert.equal(image.data,null);status(await f.client().call('/media/'+image.media_id,{raw:true}),200);status(await f.client().call(p.article_url),200);
    const admin=status(await f.admin.call('/api/admin/provider-publications'),200);assert.equal(admin.offer.active,true);assert(admin.items.some(item=>item.id===p.id&&item.free_grant));
    freePublished={owner,p,stored};
  });

  await t.test('Free publications still consume the two monthly reservations and cannot recycle a hidden slot',async()=>{
    f.setNow('2027-03-20T12:00:00Z');const owner=await f.seedAccount('launch-quota',{membership:'none'}),drafts=await Promise.all([draft(owner),draft(owner),draft(owner)]);
    const submitted=await Promise.all(drafts.map(p=>owner.client.call(pathFor(p.id)+'/submit',{method:'POST',data:{expected_revision:p.revision,rights_accepted:true}})));assert.equal(submitted.filter(r=>r.status===200).length,2);assert.equal(submitted.find(r=>r.status===409).body.code,'PUBLICATION_QUOTA_FULL');
    const accepted=[];for(const result of submitted.filter(r=>r.status===200))accepted.push(publication(await action(publication(result),'approve')));
    const results=await Promise.all(accepted.map(p=>action(p,'publish')));assert(results.every(r=>r.status===200));const one=publication(results[0]);
    const remaining=drafts.find(p=>!accepted.some(a=>a.id===p.id));publication(await action(one,'unpublish',{reason:'Tesztelt ingyenes cikk elrejtése.'}));
    const blocked=await owner.client.call(pathFor(remaining.id)+'/submit',{method:'POST',data:{expected_revision:remaining.revision,rights_accepted:true}});assert.equal(blocked.status,409);assert.equal(blocked.body.code,'PUBLICATION_QUOTA_FULL');
    const q=(await f.service.getOverview(owner.id)).quota;assert.equal(q.published,2);assert.equal(q.remaining,0);assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_payments WHERE account_id=$1',[owner.id])).rows[0].n,0);
  });

  await t.test('Approval alone grants nothing after midnight; the unchanged paid workflow then applies',async()=>{
    f.setNow(lastFree);const owner=await f.seedAccount('launch-unfulfilled'),approved=await approve(owner,await draft(owner));assert.equal(approved.free_grant,null);
    f.setNow(cutoff);const detail=status(await owner.client.call(pathFor(approved.id)),200);assert.equal(detail.offer.active,false);assert.equal(detail.publication.is_free,false);assert.equal(detail.publication.can_checkout,true);
    const forbidden=await action(approved,'publish');assert.equal(forbidden.status,402);assert.equal((await row(approved.id)).free_granted_at,null);assert.equal((await row(approved.id)).article_id,null);
    const order=status(await owner.client.call(pathFor(approved.id)+'/checkout',{method:'POST',data:{...BILLING,expected_revision:approved.revision}}),200);assert.equal(order.offer.active,false);const stored=await payment(order.payment.id);f.gateway.succeed(stored.barion_payment_id);await refresh(owner,stored.id);
    const fulfilled=publication(await action(await row(approved.id),'publish'));assert.equal(fulfilled.is_free,false);assert.equal(fulfilled.free_grant,null);
    const article=(await f.db.query('SELECT publication_funding FROM articles WHERE id=$1',[(await row(approved.id)).article_id])).rows[0];assert.equal(article.publication_funding,'paid');assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_invoices WHERE payment_id=$1',[stored.id])).rows[0].n,1);
  });

  await t.test('A fulfilled free revision can be hidden and republished after expiry without billing or a new quota entry',async()=>{
    f.setNow('2027-04-01T10:00:00Z');const {owner,p,stored}=freePublished;assert.equal((await f.service.getOverview(owner.id)).membership.active,false);
    const hidden=publication(await action(p,'unpublish',{reason:'Ideiglenes szerkesztőségi elrejtés.'}));assert.equal(hidden.can_republish,true);assert.equal(hidden.is_free,true);const calls=f.gateway.calls.length;
    const returned=publication(await action(hidden,'republish')),current=await row(returned.id);assert.equal(current.article_id,stored.article_id);assert.equal(current.published_at.toISOString(),stored.published_at.toISOString());assert.equal(current.free_granted_at.toISOString(),stored.free_granted_at.toISOString());assert.equal(current.free_grant_revision,stored.revision);assert.equal(f.gateway.calls.length,calls);assert.equal(await count('provider_publication_payments',p.id),0);assert.equal((await f.service.getOverview(owner.id)).quota.published,0,'Republishing does not consume a new April appearance');
    const fresh=await draft(owner);const denied=await owner.client.call(pathFor(fresh.id)+'/submit',{method:'POST',data:{expected_revision:fresh.revision,rights_accepted:true}});assert.equal(denied.status,403);assert.equal(denied.body.code,'MEMBERSHIP_REQUIRED');
    const again=publication(await action(returned,'unpublish',{reason:'Fiókállapot ellenőrzéséhez elrejtve.'}));await f.db.query('UPDATE provider_accounts SET disabled_at=now() WHERE id=$1',[owner.id]);const disabled=await action(again,'republish');assert.equal(disabled.status,409);assert.equal(disabled.body.code,'PROVIDER_UNAVAILABLE');assert.equal((await row(p.id)).free_grant_revision,p.revision);
  });

  await t.test('A free grant never replaces a pending debit, an uncertain request, a paid order or a refund',async()=>{
    f.setNow('2027-03-10T12:00:00Z');const owner=await f.seedAccount('launch-historical',{membership:'none'}),p=await approve(owner,await draft(owner)),pending=await historicalOrder(owner,p,{sent:true});const calls=f.gateway.calls.length;
    await f.service._test.startPayment(pending.id);assert.equal(f.gateway.calls.length,calls);assert.equal((await action(await row(p.id),'publish')).status,402);assert.equal((await row(p.id)).free_grant_revision,null);
    f.gateway.succeed(pending.barion_payment_id);await refresh(owner,pending.id);assert.equal((await row(p.id)).status,'paid');assert.equal((await payment(pending.id)).status,'succeeded');const published=publication(await action(await row(p.id),'publish'));assert.equal(published.is_free,false);assert.equal(published.free_grant,null);
    f.gateway.refund(pending.barion_payment_id);await refresh(owner,pending.id);assert.equal((await row(p.id)).status,'refunded');assert.equal((await payment(pending.id)).status,'refunded');assert.equal((await action(await row(p.id),'republish')).status,402);assert.equal((await row(p.id)).free_grant_revision,null);assert.equal((await f.db.query('SELECT status FROM provider_publication_invoices WHERE payment_id=$1',[pending.id])).rows[0].status,'credit_required');
    const uncertainOwner=await f.seedAccount('launch-uncertain',{membership:'none'}),uncertainDraft=await approve(uncertainOwner,await draft(uncertainOwner)),uncertain=await historicalOrder(uncertainOwner,uncertainDraft,{sent:true,uncertain:true}),before=f.gateway.calls.length;
    await f.service._test.startPayment(uncertain.id);await f.service._test.startPayment(uncertain.id);assert.equal(f.gateway.calls.length,before);assert.equal((await payment(uncertain.id)).status,'manual_review');assert.equal((await payment(uncertain.id)).error_code,'LAUNCH_FREE_PAYMENT_REVIEW');assert.equal((await row(uncertainDraft.id)).status,'payment_pending');assert.equal((await action(await row(uncertainDraft.id),'publish')).status,402);
    const unsentOwner=await f.seedAccount('launch-unsent',{membership:'none'}),unsentDraft=await approve(unsentOwner,await draft(unsentOwner)),unsent=await historicalOrder(unsentOwner,unsentDraft);const ready=f.service._test.config.ready;f.service._test.config.ready=false;
    try{await f.service._test.startPayment(unsent.id);}finally{f.service._test.config.ready=ready;}
    assert.equal((await payment(unsent.id)).status,'cancelled');assert.equal((await payment(unsent.id)).start_attempts,0);assert.equal((await payment(unsent.id)).error_code,'LAUNCH_FREE_PAYMENT_CANCELLED');assert.equal((await row(unsentDraft.id)).status,'approved');assert.equal(f.gateway.calls.length,before);
    const free=publication(await action(await row(unsentDraft.id),'publish'));assert.equal(free.is_free,true);assert.equal(free.payments[0].status,'cancelled','The cancelled, never-sent audit record is retained');assert.equal((await f.db.query('SELECT count(*)::int AS n FROM provider_publication_invoices WHERE payment_id=$1',[unsent.id])).rows[0].n,0);
  });

  await t.test('A worker first waking in April cancels an unsent old order and never replays an unknown old debit',async()=>{
    f.setNow('2027-03-01T10:00:00Z');const owner=await f.seedAccount('launch-offline-old'),draftOld=await approve(owner,await draft(owner)),unsent=await historicalOrder(owner,draftOld);
    const unknownOwner=await f.seedAccount('launch-offline-unknown'),unknownDraft=await approve(unknownOwner,await draft(unknownOwner)),unknown=await historicalOrder(unknownOwner,unknownDraft,{sent:true,uncertain:true}),calls=f.gateway.calls.length;
    f.setNow('2027-04-05T10:00:00Z');await f.service.runWorker();
    assert.equal(f.gateway.calls.length,calls,'Expiry itself must not create or replay any debit');assert.equal((await payment(unsent.id)).status,'cancelled');assert.equal((await payment(unsent.id)).start_attempts,0);assert.equal((await row(draftOld.id)).status,'approved');assert.equal((await payment(unknown.id)).status,'manual_review');assert.equal((await row(unknownDraft.id)).status,'payment_pending');
    const fresh=status(await owner.client.call(pathFor(draftOld.id)+'/checkout',{method:'POST',data:{...BILLING,expected_revision:draftOld.revision}}),200);assert.notEqual(fresh.payment.id,unsent.id);assert.equal(fresh.payment.status,'pending');assert.equal(f.gateway.calls.length,calls+1);assert((await payment(fresh.payment.id)).consent_at>=new Date(cutoff));assert.equal((await payment(unsent.id)).status,'cancelled');
  });

  await t.test('Free publication still requires approval, a valid owner and unchanged approved content',async()=>{
    f.setNow('2027-03-15T12:00:00Z');const owner=await f.seedAccount('launch-review',{membership:'none'}),p=await draft(owner);assert.equal((await action(p,'publish')).status,402);
    const approved=await approve(owner,p);await f.db.query('UPDATE provider_publications SET body=body||$2 WHERE id=$1',[approved.id,' Jóváhagyás után idegenül módosított szöveg.']);const mismatch=await action(approved,'publish');assert.equal(mismatch.status,409);assert.equal(mismatch.body.code,'APPROVAL_MISMATCH');assert.equal((await row(p.id)).free_grant_revision,null);
    const rejected=await f.seedAccount('launch-rejected',{membership:'none',listingStatus:'rejected'}),unapproved=await f.seedAccount('launch-unapproved',{membership:'none',approved:false});for(const author of [rejected,unapproved]){assert.equal((await f.service.getOverview(author.id)).membership.active,false);const draftOnly=await draft(author);assert.equal((await author.client.call(pathFor(draftOnly.id)+'/submit',{method:'POST',data:{expected_revision:draftOnly.revision,rights_accepted:true}})).status,403);}
    assert.equal(f.mailAttempts,0);
  });
});
