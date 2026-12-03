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
    f.setNow('2027-01-31T22:59:59Z');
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
      f.setNow('2027-01-31T23:00:00Z'); // February 1, 00:00 in Budapest; still January UTC.
      const nextMonth=await submit(owner,remaining);assert.equal(nextMonth.status,'submitted');
      const approved=publication(await action(nextMonth,'approve')),order=await checkout(owner,approved),settled=await settle(owner,order),last=publication(await action(settled,'publish'));
      assert.equal((await row(last.id)).published_at.toISOString(),'2027-01-31T23:00:00.000Z');
      const months=(await f.db.query("SELECT to_char(published_at AT TIME ZONE 'Europe/Budapest','YYYY-MM') AS month,count(*)::int AS n FROM provider_publications WHERE account_id=$1 AND published_at IS NOT NULL GROUP BY month ORDER BY month",[owner.id])).rows;
      assert.deepEqual(months,[{month:'2027-01',n:2},{month:'2027-02',n:1}]);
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
