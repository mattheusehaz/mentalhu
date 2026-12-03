/* Base Barion Pixel, limited to the provider purchase flow.
 * https://docs.barion.com/Implementing_the_Base_Barion_Pixel
 * No Full Pixel events or marketing authorization are sent. */
(() => {
  'use strict';
  const pages=new Set(['/szolgaltatoi-elofizetes','/fiokom/elofizetes','/fiokom/cikkfizetes','/aszf','/fizetesi-tajekoztato','/fizetesi-adatkezeles']);
  if(!pages.has(window.location.pathname))return;
  const id=document.currentScript?.dataset.barionPixelId;
  if(!/^BP-[A-Za-z0-9]{10}-\d{2}$/.test(id||''))return;
  // Unknown URL parameters/fragments might contain sensitive user-entered text.
  const params=new URLSearchParams(window.location.search);
  const allowedParam=(name,value)=>name==='id'&&window.location.pathname==='/fiokom/cikkfizetes'
    ? /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)
    : ['paymentId','paymentid','PaymentId'].includes(name)&&/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(value);
  if(window.location.hash||[...params].some(([name,value])=>!allowedParam(name,value)))return;
  // Links from reader/CRM pages use noreferrer. Fail closed if a different
  // same-site page nevertheless supplies its potentially sensitive referrer.
  if(document.referrer){
    let referrer;try{referrer=new URL(document.referrer);}catch{return;}
    if(referrer.origin===window.location.origin&&(!pages.has(referrer.pathname)||referrer.search||referrer.hash))return;
    if(referrer.origin!==window.location.origin&&!['https://secure.barion.com','https://secure.test.barion.com'].includes(referrer.origin))return;
  }
  window.bp=window.bp||function(){(window.bp.q=window.bp.q||[]).push(arguments);};
  window.bp.l=Date.now();
  window.barion_pixel_id=id;
  const script=document.createElement('script');
  script.async=true;script.src='https://pixel.barion.com/bp.js';script.referrerPolicy='no-referrer';
  document.head.appendChild(script);
  window.bp('init','addBarionPixelId',id);
})();
