'use strict';

const operator = require('./operator.cjs');

const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clean = (value,max=300) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
const date = value => {
  const d=new Date(value);
  return Number.isNaN(d.valueOf())?'':new Intl.DateTimeFormat('hu-HU',{timeZone:'Europe/Budapest',year:'numeric',month:'long',day:'numeric'}).format(d);
};
function originOf(baseUrl='https://mental.hu') {
  const url=new URL(baseUrl);
  if(url.username||url.password||!['https:','http:'].includes(url.protocol)||url.protocol==='http:'&&!['localhost','127.0.0.1'].includes(url.hostname))throw new Error('INVALID_NEWSLETTER_ORIGIN');
  return url.origin;
}
function localUrl(value,origin,fallback='') {
  if(!value)return fallback;
  try{const url=new URL(value,origin);return url.origin===origin&&!url.username&&!url.password?url.href:fallback;}catch{return fallback;}
}
function imageUrl(article,origin){
  const value=localUrl(article.hero_url,origin);
  if(!value)return '';
  const path=new URL(value).pathname;
  return /^\/media\/[1-9]\d*$/.test(path)||/\.(?:png|jpe?g|webp|avif)$/i.test(path)?value:'';
}
function shell({origin,preheader,title,intro,content,footer}) {
  return '<!doctype html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+'</title></head><body style="margin:0;padding:0;background:#edf0e6;color:#183c33;font-family:Arial,Helvetica,sans-serif"><div style="display:none;font-size:1px;line-height:1px;color:#edf0e6;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">'+escape(preheader)+'</div><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#edf0e6"><tr><td align="center" style="padding:28px 12px"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="width:100%;max-width:600px;background:#fafbf7;border-top:5px solid #183c33"><tr><td style="padding:32px 28px 24px;border-bottom:1px solid #d4ddce"><a href="'+escape(origin)+'/" style="text-decoration:none"><img src="'+escape(origin)+'/assets/mental-newsletter-logo.png" width="280" alt="MENTÁL.hu" style="display:block;width:280px;max-width:100%;height:auto;border:0;color:#183c33;font:36px Georgia,serif"></a><p style="font-size:11px;line-height:1.6;letter-spacing:1px;margin:15px 0 0;color:#526953">PSZICHOLÓGIAI ÉS MENTÁLHIGIÉNÉS MAGAZIN</p></td></tr><tr><td style="padding:31px 28px 14px"><h1 style="font:normal 38px/1.12 Georgia,serif;letter-spacing:-1px;color:#183c33;margin:0 0 17px">'+escape(title)+'</h1>'+intro+'</td></tr>'+content+'<tr><td style="padding:28px;background:#e7ecdf;border-top:1px solid #d4ddce;font-size:12px;line-height:1.75;color:#526953">'+footer+'<p style="margin:20px 0 0;color:#183c33"><strong>MENTÁL.hu</strong><br>'+operator.shortName+'<br>'+operator.registeredOffice+'</p><p style="margin:12px 0 0"><a href="'+escape(origin)+'/hirlevel-adatkezeles" style="color:#36533e;text-decoration:underline">Adatkezelés</a> · <a href="'+escape(origin)+'/impresszum" style="color:#36533e;text-decoration:underline">Impresszum</a></p></td></tr></table></td></tr></table></body></html>';
}

function digestMessage({id,to,name,topics=[],articles=[],articleCount,windowStart,windowEnd,preferencesUrl,unsubscribeUrl,baseUrl='https://mental.hu',test=false}) {
  const origin=originOf(baseUrl),preferences=localUrl(preferencesUrl,origin),unsubscribe=localUrl(unsubscribeUrl,origin);
  if(!test&&(!preferences||!unsubscribe))throw new Error('NEWSLETTER_LINKS_REQUIRED');
  const selected=articles.slice(0,12).map(article=>({...article,title:clean(article.title,260),excerpt:clean(article.excerpt,260),category:clean(article.category,100),url:origin+'/cikk/'+encodeURIComponent(article.slug),image:imageUrl(article,origin)}));
  const topicLabels=topics.map(t=>clean(t,100)).filter(Boolean);
  const range=date(windowStart)+' – '+date(windowEnd);
  const subject=(test?'Teszt – ':'')+'A hét olvasnivalói – MENTÁL.hu';
  const greeting=clean(name,120)?'Kedves '+clean(name,120)+'!':'Kedves Olvasónk!';
  const intro='<p style="font-size:16px;line-height:1.7;color:#36533e;margin:0 0 14px">'+escape(greeting)+'</p><p style="font-size:16px;line-height:1.7;color:#46574b;margin:0 0 18px">'+(test?'Így néz ki a személyre szabott heti hírlevél. Ez a próbaküldés az elmúlt hét megjelent cikkeiből készült; nem hoz létre feliratkozást.':'Egy kis idő az olvasásra. Összegyűjtöttük az elmúlt hét új cikkeiből azokat, amelyek a választott témáidhoz kapcsolódnak.')+'</p><p style="font-size:12px;line-height:1.7;color:#58675a;margin:0 0 15px">'+escape(range)+(topicLabels.length?'<br>Témáid: '+escape(topicLabels.join(' · ')):'')+'</p>';
  const storyRows=selected.map(article=>'<tr><td style="padding:20px 28px 27px;border-bottom:1px solid #dce3d5">'+(article.image?'<a href="'+escape(article.url)+'" style="text-decoration:none"><img src="'+escape(article.image)+'" width="544" alt="" style="display:block;width:100%;max-width:544px;height:auto;border:0;margin:0 0 19px"></a>':'')+'<p style="font-size:12px;line-height:1.5;letter-spacing:.4px;color:#66765f;margin:0 0 9px">'+escape(article.category)+'</p><h2 style="font:normal 27px/1.18 Georgia,\'Times New Roman\',serif;margin:0 0 11px;color:#183c33"><a href="'+escape(article.url)+'" style="text-decoration:none;color:#183c33">'+escape(article.title)+'</a></h2>'+(article.excerpt?'<p style="font-size:15px;line-height:1.7;color:#46574b;margin:0 0 17px">'+escape(article.excerpt)+'</p>':'')+'<p style="font-size:13px;line-height:1.6;margin:0"><a href="'+escape(article.url)+'" style="font-weight:bold;color:#183c33;text-decoration:underline;text-underline-offset:3px">Elolvasom →</a>'+(Number(article.reading_minutes)>0?' <span style="color:#6a7864"> · '+Math.min(120,Math.ceil(Number(article.reading_minutes)))+' perc</span>':'')+'</p></td></tr>').join('');
  const content=(selected.length?storyRows:'<tr><td style="padding:20px 28px 30px"><p style="font-size:16px;line-height:1.7;color:#46574b">Ebben az időszakban nincs új cikk a választott témákban. Az éles heti küldés ilyenkor automatikusan kimarad.</p></td></tr>')+'<tr><td style="padding:27px 28px 32px">'+(Number(articleCount)>selected.length?'<p style="font-size:14px;line-height:1.7;color:#46574b;margin:0 0 17px">A levélben a '+selected.length+' legfrissebb cikket mutattuk meg. További olvasnivalókért látogass el a magazinba.</p>':'')+'<a href="'+escape(origin)+'/cikkek" style="display:inline-block;background:#183c33;color:#fafbf7;padding:13px 22px;text-decoration:none;font-size:14px;line-height:1.5;font-weight:bold;border-radius:2px">Tovább a magazinba</a></td></tr>';
  const footer=test?'<p style="margin:0">Ez egy adminisztrátori tesztlevél. Nem jár feliratkozással, és nem indít további küldést.</p>'+(preferences?'<p style="margin:12px 0 0"><a href="'+escape(preferences)+'" style="color:#183c33;text-decoration:underline">Hírlevél kezelése az adminban</a></p>':''):'<p style="margin:0">Azért kaptad ezt a levelet, mert feliratkoztál a MENTÁL.hu témák szerinti hírlevelére. Péntekenként küldünk válogatást, ha van új olvasnivaló a témáidban.</p><p style="margin:14px 0 0"><a href="'+escape(preferences)+'" style="color:#183c33;text-decoration:underline">Témáim módosítása</a><br><a href="'+escape(unsubscribe)+'" style="color:#183c33;text-decoration:underline">Leiratkozom a hírlevélről</a></p>';
  const text=[(test?'TESZT – ':'')+'MENTÁL.hu – A hét olvasnivalói',range,'',greeting,'',test?'Ez egy adminisztrátori tesztlevél, nem hoz létre feliratkozást.':'Válogatás az elmúlt hét új cikkeiből, a választott témáid alapján.',...(topicLabels.length?['Témáid: '+topicLabels.join(', ')]:[]),'',...selected.flatMap(article=>[article.category,article.title,article.excerpt,article.url,'']),...(!selected.length?['Ebben az időszakban nincs új cikk a választott témákban. Az éles küldés ilyenkor kimarad.','']:[]),'További olvasnivalók: '+origin+'/cikkek','',...(test?[...(preferences?['Admin: '+preferences]:[])]:['Témáim módosítása: '+preferences,'Leiratkozás: '+unsubscribe]),'','MENTÁL.hu – '+operator.shortName+'',operator.registeredOffice,'Adatkezelés: '+origin+'/hirlevel-adatkezeles'].join('\n');
  return {id,to,subject,text,html:shell({origin,preheader:selected.length?selected.length+' friss cikk a választott témáidból.':'A MENTÁL.hu heti hírlevelének előnézete.',title:'A hét olvasnivalói.',intro,content,footer}),scope:test?'mental-newsletter-test':'mental-newsletter',...(!test?{unsubscribeUrl:unsubscribe}:{})};
}

function confirmationMessage({id,to,name,topics=[],confirmationUrl,baseUrl='https://mental.hu'}) {
  const origin=originOf(baseUrl),url=localUrl(confirmationUrl,origin);
  if(!url)throw new Error('NEWSLETTER_CONFIRMATION_LINK_REQUIRED');
  const greeting=clean(name,120)?'Kedves '+clean(name,120)+'!':'Kedves Olvasónk!';
  const requestedTopics=topics.map(topic=>clean(topic,100)).filter(Boolean);
  const intro='<p style="font-size:16px;line-height:1.7;color:#36533e;margin:0 0 14px">'+escape(greeting)+'</p><p style="font-size:16px;line-height:1.7;color:#46574b;margin:0 0 14px">A MENTÁL.hu heti hírlevelére érkezett feliratkozási kérés ezzel az e-mail-címmel. Az alábbi hivatkozáson megerősítheted a feliratkozást és a választott témáidat.</p>'+(requestedTopics.length?'<p style="font-size:14px;line-height:1.7;color:#46574b;margin:0 0 14px">Kért témák: <strong>'+escape(requestedTopics.join(', '))+'</strong></p>':'');
  const content='<tr><td style="padding:10px 28px 32px"><a href="'+escape(url)+'" style="display:inline-block;background:#183c33;color:#fafbf7;padding:14px 24px;text-decoration:none;font-size:15px;line-height:1.5;font-weight:bold;border-radius:2px">Feliratkozás megerősítése →</a><p style="font-size:14px;line-height:1.7;color:#58675a;margin:22px 0 0">A megnyíló oldalon még egy kattintással erősíted meg a kérésedet. A válogatás péntekenként, magyar idő szerint reggel 8 órától érkezik.</p><p style="font-size:12px;line-height:1.7;color:#58675a;margin:18px 0 0">Ha a gomb nem nyílik meg, másold ezt a hivatkozást a böngészőbe:<br><a href="'+escape(url)+'" style="color:#183c33;text-decoration:underline;word-break:break-all">'+escape(url)+'</a></p></td></tr>';
  const footer='<p style="margin:0">Ha nem te kérted a feliratkozást, nincs teendőd. Megerősítés nélkül nem indítjuk el az új feliratkozást, és meglévő választásaidat sem módosítjuk.</p>';
  const text=['MENTÁL.hu – Feliratkozás megerősítése','',greeting,'','Ezzel az e-mail-címmel feliratkozást kértek a MENTÁL.hu témák szerinti heti hírlevelére. A megerősítéshez nyisd meg ezt a hivatkozást, majd kattints a megerősítés gombra:',url,'',...(requestedTopics.length?['Kért témák: '+requestedTopics.join(', '),'']:[]),'A válogatás péntekenként, magyar idő szerint reggel 8 órától érkezik.','Ha nem te kérted, nincs teendőd. Megerősítés nélkül nem indítjuk el az új feliratkozást, és meglévő választásaidat sem módosítjuk.','','MENTÁL.hu – '+operator.shortName+'',operator.registeredOffice,'Adatkezelés: '+origin+'/hirlevel-adatkezeles'].join('\n');
  return {id,to,subject:'Erősítsd meg a hírlevél-feliratkozásod – MENTÁL.hu',text,html:shell({origin,preheader:'Még egy kattintás, és kész a saját heti válogatásod.',title:'Még egy kattintás.',intro,content,footer}),scope:'mental-newsletter-confirm'};
}

module.exports = {digestMessage,confirmationMessage};
