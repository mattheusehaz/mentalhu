'use strict';

const PIXEL_ORIGIN='https://pixel.barion.com';
const PIXEL_PAGES=new Set(['/szolgaltatoi-elofizetes','/fiokom/elofizetes','/fiokom/cikkfizetes','/aszf','/fizetesi-tajekoztato','/fizetesi-adatkezeles']);
const validPixelId=value=>typeof value==='string'&&/^BP-[A-Za-z0-9]{10}-\d{2}$/.test(value);
function pixelEnabled(env=process.env){
  return validPixelId(env.BARION_PIXEL_ID)&&['1','true'].includes(String(env.BARION_PAYMENTS_ENABLED||'').toLowerCase());
}
function pixelMarkup(canonical,env=process.env){
  if(!PIXEL_PAGES.has(canonical)||!pixelEnabled(env))return '';
  return '<script src="/barion-pixel.js?v=20261203" data-barion-pixel-id="'+env.BARION_PIXEL_ID+'" defer></script>';
}
module.exports={PIXEL_ORIGIN,PIXEL_PAGES,validPixelId,pixelEnabled,pixelMarkup};
