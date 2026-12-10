'use strict';

// Every fixture lives in its own schema in a disposable loopback test database.
// Payments are an in-memory Barion simulator and email delivery always fails.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const cookieParser=require('cookie-parser');
const {Pool}=require('pg');
const {createProviderAccountService,hash}=require('../lib/provider-accounts.cjs');
const {createMcpMediaService}=require('../lib/mcp-media.cjs');
const {createArticleService}=require('../lib/public-articles.cjs');
const {barionConfig,normalizeId}=require('../lib/barion.cjs');

const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5CYAAAAASUVORK5CYII=','base64');
const BILLING=Object.freeze({billing_name:'Izolált publikációs teszt Kft.',billing_tax_number:'12345678-2-42',billing_postal_code:'1162',billing_city:'Budapest',billing_address:'Teszt utca 1.',billing_country:'HU',terms_accepted:true,privacy_accepted:true,service_start_accepted:true,rights_accepted:true});
const CONTENT=Object.freeze({title:'Szakmai cikk izolált teszthez',excerpt:'Személyes adatok és valós ügyfél nélkül.',body:'A szakmai bemutatkozás egy szintetikus tesztszöveg. A cikk szerkesztési, fizetési és publikációs folyamatát ellenőrzi.',category:'Önismeret'});

function fakeGateway(env,now=()=>new Date()){
  const config=barionConfig(env,{mode:'one_time'}),calls=[],states=new Map(),byKey=new Map();
  let uncertainStarts=0,stateCalls=0;
  return {config,calls,states,byKey,get stateCalls(){return stateCalls;},uncertain(count=1){uncertainStarts=count;},
    async start(request,key){
      assert.equal(typeof key,'string');
      calls.push({request:structuredClone(request),key});
      let record=byKey.get(key);
      if(record)assert.deepEqual(request,record.request,'An idempotency key cannot replay a different payment request');
      else {
        record={id:crypto.randomUUID(),request:structuredClone(request)};byKey.set(key,record);
        states.set(normalizeId(record.id),{PaymentId:record.id,PaymentRequestId:request.PaymentRequestId,Status:'Prepared',PaymentType:'Immediate',FundingSource:'BankCard',Total:12700,Currency:'HUF',Transactions:[{TransactionId:crypto.randomUUID(),POSTransactionId:request.Transactions[0].POSTransactionId,TransactionTime:now().toISOString(),Total:12700,Currency:'HUF',Status:'Prepared',TransactionType:'CardPayment',Payee:{Email:config.payee},Payer:{Email:'synthetic-cardholder@example.test'}}]});
      }
      if(uncertainStarts>0){uncertainStarts--;throw Object.assign(new Error('Simulated lost start response'),{code:'BARION_RESULT_UNCERTAIN',uncertain:true});}
      return {PaymentId:record.id,Status:'Prepared',GatewayUrl:'https://'+config.gatewayHost+'/Pay?Id='+record.id};
    },
    async state(id){stateCalls++;const state=states.get(normalizeId(id));assert(state,'Only fake payment identifiers may be queried');return structuredClone(state);},
    succeed(id,patch={}){const state=states.get(normalizeId(id));assert(state);state.Transactions[0].Status='Succeeded';Object.assign(state,{Status:'Succeeded',CompletedAt:now().toISOString(),...patch});return state;},
    refund(id,amount=12700){const state=this.succeed(id);state.Total=12700-amount;state.Transactions.push({TransactionId:crypto.randomUUID(),RelatedId:state.Transactions[0].TransactionId,TransactionType:'RefundToBankCard',TransactionTime:now().toISOString(),Status:'Succeeded',Total:amount,Currency:'HUF'});return state;}
  };
}

// Paid-flow tests run after the launch offer. Promotion tests pass an explicit
// boundary clock; no clock override reaches the application or a real service.
async function createFixture({environment='production',at='2027-04-15T10:00:00.000Z'}={}){
  const connectionString=process.env.TEST_DATABASE_URL;
  assert(connectionString,'TEST_DATABASE_URL must identify disposable local PostgreSQL');
  const url=new URL(connectionString);
  assert(['postgres:','postgresql:'].includes(url.protocol)&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&/^\/[A-Za-z0-9_]*test[A-Za-z0-9_]*$/i.test(url.pathname),'Disposable loopback PostgreSQL test database required');
  const schema='provider_publications_test_'+crypto.randomBytes(8).toString('hex');
  const control=new Pool({connectionString,ssl:false}),db=new Pool({connectionString,ssl:false,options:'-c search_path='+schema+',pg_catalog',max:12});
  const root=path.resolve(__dirname,'..'),dbState={ready:true},secret=crypto.randomBytes(32).toString('hex');
  const env={NODE_ENV:'test',BARION_ENVIRONMENT:environment,BARION_POS_KEY:crypto.randomUUID(),BARION_PAYEE_EMAIL:'publication-merchant@example.test',BARION_PAYMENTS_ENABLED:'1',BARION_RECURRING_ENABLED:'0',BARION_PIXEL_ID:'BP-1234567890-01'};
  let clock=new Date(at),clockSync=Promise.resolve(),server,accounts,service,created=false,mailAttempts=0,base,closed=false;
  // Keep the existing synchronous test-clock API. Every subsequent pool query
  // or transaction waits for its schema-private PostgreSQL clock to catch up.
  const connect=db.connect.bind(db);
  db.connect=function(callback){if(typeof callback==='function'){void clockSync.then(()=>connect(callback)).catch(callback);return;}return clockSync.then(()=>connect());};
  const now=()=>new Date(clock),gateway=fakeGateway(env,now),auditEvents=[];
  const mailer={ready:async()=>false,seal:JSON.stringify,unseal:JSON.parse,send:async()=>{mailAttempts++;throw Error('Real email is prohibited in publication tests');}};
  const auth=(req,res,next)=>{if(req.get('X-Test-Admin')!=='yes')return res.status(401).json({code:'ADMIN_REQUIRED'});req.user={email:'publication-admin@example.test',role:'admin'};next();};

  async function close(){
    if(closed)return;closed=true;service?.stop();accounts?.stop();
    if(server)await new Promise(resolve=>server.close(resolve));
    await clockSync;await db.end();if(created)await control.query('DROP SCHEMA '+schema+' CASCADE');await control.end();
  }
  function client(cookies={},admin=false){
    const jar={...cookies};let csrf='';
    return {jar,async call(route,{method='GET',data,form,origin=base,withCsrf=true,crossSite=false,raw=false}={}){
      assert(route.startsWith('/')&&!route.startsWith('//'),'Fixture HTTP requests must stay on the local server');
      const response=await fetch(base+route,{method,headers:{Origin:origin,Accept:'application/json',Cookie:Object.entries(jar).map(([name,value])=>name+'='+value).join('; '),...(!form?{'Content-Type':'application/json'}:{}),...(withCsrf&&csrf?{'X-Account-CSRF':csrf}:{}),...(crossSite?{'Sec-Fetch-Site':'cross-site'}:{}),...(admin?{'X-Test-Admin':'yes'}:{})},...(form?{body:form}:data===undefined?{}:{body:JSON.stringify(data)})});
      for(const value of response.headers.getSetCookie()){const [name,token]=value.split(';')[0].split('=');if(token)jar[name]=token;else delete jar[name];}
      const type=response.headers.get('content-type')||'';
      const body=raw?Buffer.from(await response.arrayBuffer()):type.includes('application/json')?await response.json():await response.text();
      if(body?.csrf_token)csrf=body.csrf_token;
      return {status:response.status,body,headers:response.headers};
    },bootstrap(){return this.call('/api/account/session');}};
  }
  async function seedAccount(label,{membership='legacy',provider=true,approved=true,verified=true,disabled=false,listingStatus='published'}={}){
    const account=(await db.query(`INSERT INTO provider_accounts(email,display_name,email_verified_at,approved_at,disabled_at,provider_profile_started_at,consent_at,consent_version)
      VALUES($1,$2,CASE WHEN $3 THEN now() END,CASE WHEN $4 THEN now() END,CASE WHEN $5 THEN now() END,CASE WHEN $6 THEN now() END,now(),'publication-test') RETURNING *`,[label+'@example.test','Teszt szakértő '+label,verified,approved,disabled,provider])).rows[0];
    const token=crypto.randomBytes(32).toString('hex');
    // Fixture sessions span synthetic month/year jumps; account-expiry behavior
    // is covered by the dedicated account tests, not these billing scenarios.
    await db.query("INSERT INTO provider_account_sessions(session_hash,account_id,expires_at) VALUES($1,$2,now()+interval '20 years')",[hash(token),account.id]);
    const browser=client({mental_provider:token});await browser.bootstrap();
    let listing=null;
    if(provider){
      listing=(await db.query(`INSERT INTO directory_listings(slug,name,email,status,kind,short_description,description,city)
        VALUES($1,$2,$3,$4,'provider','Izolált szakmai tesztadatlap','Személyes adatokat nem tartalmazó szintetikus szakmai tesztadatlap.','Budapest') RETURNING *`,['publication-'+crypto.randomBytes(8).toString('hex'),account.display_name,account.email,listingStatus])).rows[0];
      await db.query('INSERT INTO provider_listing_owners(account_id,listing_id) VALUES($1,$2)',[account.id,listing.id]);
      await db.query("INSERT INTO directory_listing_categories(listing_id,category_id) SELECT $1,id FROM directory_categories WHERE slug='pszichologusok'",[listing.id]);
      if(membership==='legacy')await db.query("INSERT INTO provider_listing_entitlements(listing_id,free_until,reason) VALUES($1,now()+interval '10 years','legacy_published')",[listing.id]);
      if(['paid','expired','sandbox'].includes(membership))await db.query(`INSERT INTO provider_subscriptions(id,account_id,listing_id,environment,status,auto_renew,paid_until,period_end)
        VALUES($1,$2,$3,$4,$5,false,now()+$6::interval,now()+$6::interval)`,[crypto.randomUUID(),account.id,listing.id,membership==='sandbox'?'sandbox':'production',membership==='expired'?'expired':'active',membership==='expired'?'-1 day':'10 years']);
    }
    return {...account,listing,token,client:browser};
  }
  try{
    const guard=await control.connect();
    try {assert(['127.0.0.1','localhost','::1'].includes(guard.connectionParameters.host)&&/test/i.test(guard.connectionParameters.database));assert(/test/i.test((await guard.query('SELECT current_database() AS name')).rows[0].name));}finally{guard.release();}
    await control.query('CREATE SCHEMA '+schema);created=true;
    await db.query('CREATE TABLE fixture_clock(singleton boolean PRIMARY KEY CHECK(singleton),current_at timestamptz NOT NULL)');
    await db.query('INSERT INTO fixture_clock VALUES(true,$1)',[clock]);
    await db.query("CREATE FUNCTION now() RETURNS timestamptz LANGUAGE SQL STABLE AS 'SELECT current_at FROM fixture_clock WHERE singleton'");
    for(const name of ['001_init.sql','002_directory.sql','009_articles_editorial.sql','013_mcp_article_drafts.sql','014_mcp_media.sql','016_provider_accounts.sql','017_submission_trash.sql','018_provider_listing_owners.sql','021_reader_accounts.sql','024_provider_subscriptions.sql','025_provider_publications.sql','027_provider_free_launch.sql','029_article_rich_text.sql','032_article_homepage_positions.sql'])await db.query(fs.readFileSync(path.join(root,'migrations',name),'utf8'));
    const app=express();app.use(express.json({limit:'1mb'}));app.use(express.urlencoded({extended:false}));app.use(cookieParser());
    server=await new Promise(resolve=>{const listener=app.listen(0,'127.0.0.1',()=>resolve(listener));});base='http://127.0.0.1:'+server.address().port;
    accounts=createProviderAccountService({pool:db,dbState,secret,baseUrl:base,mailer,env});accounts.register(app);
    const {createProviderPublicationService}=require('../lib/provider-publications.cjs');
    service=createProviderPublicationService({pool:db,dbState,accounts,auth,secret,baseUrl:base,env,audit:(...args)=>auditEvents.push(args),mailer,gateway,now});service.register(app);
    createMcpMediaService({pool:db}).register(app,{getAdminUser:req=>req.get('X-Test-Admin')==='yes'?{email:'publication-admin@example.test',role:'admin'}:null});
    createArticleService({pool:db,dbState,cleanHtml:require('sanitize-html')}).register(app);
    app.use((error,_req,res,_next)=>res.status(error.httpStatus||500).json({code:error.code||'UNEXPECTED_TEST_ERROR',error:error.message}));
    const admin=client({},true);await admin.bootstrap();
    return {db,base,root,schema,env,accounts,service,gateway,admin,client,seedAccount,close,now,setNow(value){clock=new Date(value);assert(Number.isFinite(clock.valueOf()));const stamp=new Date(clock);clockSync=clockSync.then(()=>control.query('UPDATE '+schema+'.fixture_clock SET current_at=$1',[stamp]));return clockSync;},get mailAttempts(){return mailAttempts;},auditEvents};
  }catch(error){await close();throw error;}
}

module.exports={createFixture,fakeGateway,PNG,BILLING,CONTENT};
