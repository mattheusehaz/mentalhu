'use strict';

const {validEmail,emailOf}=require('./provider-accounts.cjs');
const {UUID}=require('./barion.cjs');
const fail=(code,message,httpStatus=400)=>Object.assign(new Error(message),{code,httpStatus});
const positiveId=value=>typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;
function invoiceMetadata(body){
  if(!body||!['issued','credited'].includes(body.status))throw fail('INVALID_INVOICE','Válaszd ki a számla állapotát.');
  const number=typeof body.invoice_number==='string'?body.invoice_number.trim():'';
  if(number.length<2||number.length>100||/[\x00-\x1f<>]/.test(number))throw fail('INVALID_INVOICE','Add meg a ténylegesen kiállított számla vagy jóváíró bizonylat számát.');
  const link=typeof body.invoice_url==='string'?body.invoice_url.trim():'';
  let url;
  try{url=new URL(link);}catch{throw fail('INVALID_INVOICE_URL','A számlázó biztonságos HTTPS-letöltési hivatkozását add meg.');}
  if(link.length>2000||url.protocol!=='https:'||url.username||url.password||/[\x00-\x1f<>]/.test(link))throw fail('INVALID_INVOICE_URL','A számlázó biztonságos HTTPS-letöltési hivatkozását add meg.');
  return {status:body.status,number,url:url.href};
}
function createProviderBillingAdmin({pool,dbState,auth,accounts,audit=()=>{},invoicing=null}){
  async function tx(fn){const c=await pool.connect();try{await c.query('BEGIN');const value=await fn(c);await c.query('COMMIT');return value;}catch(error){await c.query('ROLLBACK').catch(()=>{});throw error;}finally{c.release();}}
  const wrap=handler=>async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'});
    if(!dbState.ready)return res.status(503).json({code:'BILLING_UNAVAILABLE',error:'Az előfizetések átmenetileg nem érhetők el.'});
    try{accounts.protect(req);await handler(req,res);}catch(error){
      const known=error.httpStatus&&error.httpStatus<500;
      if(!known)console.error('[billing-admin]',/^[A-Z0-9_]{2,50}$/.test(error.code||'')?error.code:'BILLING_UNAVAILABLE');
      res.status(known?error.httpStatus:503).json({code:known?error.code:'BILLING_UNAVAILABLE',error:known?error.message:'A módosítás most nem menthető.'});
    }
  };
  function register(app){
    app.post('/api/admin/provider-subscriptions/link-listing',auth,wrap(async(req,res)=>{
      const listingId=String(req.body.listing_id||''),email=emailOf(req.body.account_email);
      if(!positiveId(listingId)||!validEmail(email))throw fail('INVALID_LINK','Az adatlap azonosítóját és a megerősített fiók e-mail-címét add meg.');
      const result=await tx(async c=>{
        // Ownership is granted only by this explicit, authenticated admin action.
        // A public listing's contact email is never an ownership credential.
        const account=(await c.query('SELECT * FROM provider_accounts WHERE email=$1 FOR UPDATE',[email])).rows[0];
        if(!account||!account.email_verified_at||account.disabled_at)throw fail('ACCOUNT_NOT_AVAILABLE','Ezzel a címmel nincs aktív, megerősített fiók.',409);
        const listing=(await c.query('SELECT id,name,status,kind FROM directory_listings WHERE id=$1 FOR UPDATE',[listingId])).rows[0];
        if(!listing||!['provider','organization'].includes(listing.kind))throw fail('LISTING_NOT_FOUND','A szolgáltatói adatlap nem található.',404);
        const owners=(await c.query('SELECT * FROM provider_listing_owners WHERE account_id=$1 OR listing_id=$2',[account.id,listingId])).rows;
        if(owners.some(o=>String(o.account_id)!==String(account.id)||String(o.listing_id)!==listingId))throw fail('OWNERSHIP_CONFLICT','A fiók vagy az adatlap már másik összerendeléshez tartozik. Automatikus áthelyezés nem végezhető.',409);
        const subscriptions=(await c.query('SELECT account_id FROM provider_subscriptions WHERE listing_id=$1',[listingId])).rows;
        if(subscriptions.some(s=>String(s.account_id)!==String(account.id)))throw fail('SUBSCRIPTION_CONFLICT','Az adatlaphoz másik fiók fizetési előzménye tartozik.',409);
        await c.query('INSERT INTO provider_listing_owners(account_id,listing_id) VALUES($1,$2) ON CONFLICT(account_id) DO NOTHING',[account.id,listingId]);
        await c.query('UPDATE provider_accounts SET provider_profile_started_at=COALESCE(provider_profile_started_at,now()),approved_at=COALESCE(approved_at,now()),updated_at=now() WHERE id=$1',[account.id]);
        await c.query("INSERT INTO provider_account_events(account_id,event_type,actor,details) VALUES($1,'listing_linked_by_admin','admin',$2)",[account.id,{listing_id:listingId,actor:req.user.email}]);
        return {account_id:account.id,listing_id:listingId,listing_name:listing.name};
      });
      audit('billing_listing_linked','directory_listing',listingId,req.user.email,{account_id:result.account_id});
      res.json({ok:true,...result,message:'Az adatlapot a megerősített fiókhoz kapcsoltuk. A korábbi díjmentesség és a fizetési előzmények megmaradtak.'});
    }));
    app.post('/api/admin/provider-subscriptions/invoices/:id',auth,wrap(async(req,res)=>{
      if(!UUID.test(req.params.id))throw fail('INVOICE_NOT_FOUND','A számlázási feladat nem található.',404);
      const details=invoiceMetadata(req.body);
      const result=await tx(async c=>{
        const row=(await c.query(`SELECT i.*,p.environment,p.status AS payment_status,p.refund_amount
          FROM provider_subscription_invoices i JOIN provider_subscription_payments p ON p.id=i.payment_id
          WHERE i.id=$1 FOR UPDATE OF i`,[req.params.id])).rows[0];
        if(!row)throw fail('INVOICE_NOT_FOUND','A számlázási feladat nem található.',404);
        if(row.environment!=='production')throw fail('SANDBOX_INVOICE','Tesztfizetéshez nem rögzíthető valódi számla.',409);
        const same=details.status==='credited'
          ?row.status==='credited'&&row.credit_note_number===details.number&&row.credit_note_url===details.url
          :row.invoice_number===details.number&&row.invoice_url===details.url;
        if(same)return {id:row.id,status:row.status,invoice_number:row.invoice_number,invoice_url:row.invoice_url,credit_note_number:row.credit_note_number,credit_note_url:row.credit_note_url};
        if(details.status==='issued'&&(row.invoice_number||!['pending','credit_required','credited'].includes(row.status)||!['succeeded','refunded'].includes(row.payment_status)))throw fail('INVOICE_STATE_CONFLICT','Ehhez a fizetéshez most nem rögzíthető új normál számla. A már rögzített eredeti számla megmarad.',409);
        if(details.status==='credited'&&(row.status!=='credit_required'||!['succeeded','refunded'].includes(row.payment_status)||Number(row.refund_amount)<=0))throw fail('INVOICE_STATE_CONFLICT','Jóváíró bizonylat csak ellenőrzött részleges vagy teljes visszatérítéshez rögzíthető.',409);
        if(details.status==='credited'&&!row.invoice_number)throw fail('ORIGINAL_INVOICE_REQUIRED','Először az eredeti számla számát és letöltési hivatkozását rögzítsd, majd a hozzá tartozó jóváíró bizonylatot.',409);
        if(invoicing)await invoicing.assertManualAllowed(c,'subscription',row.id,details.status);
        const fields=details.status==='credited'?'credit_note_number=$3,credit_note_url=$4,credited_at=now()':'invoice_number=$3,invoice_url=$4,issued_at=now()';
        const status=details.status==='issued'&&row.status!=='pending'?row.status:details.status;
        return (await c.query('UPDATE provider_subscription_invoices SET status=$2,'+fields+' WHERE id=$1 RETURNING id,status,invoice_number,invoice_url,credit_note_number,credit_note_url',[row.id,status,details.number,details.url])).rows[0];
      });
      audit('billing_invoice_recorded','provider_invoice',result.id,req.user.email,{status:result.status,invoice_number:result.invoice_number,credit_note_number:result.credit_note_number});
      res.json({ok:true,invoice:result,message:'A ténylegesen kiállított bizonylatot rögzítettük. A szolgáltató a fizetési előzményeknél éri el.'});
    }));
  }
  return {register};
}
module.exports={createProviderBillingAdmin,invoiceMetadata,positiveId};
