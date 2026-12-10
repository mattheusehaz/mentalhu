/* Build with node scripts/build-article-editor.cjs. ProseMirror is MIT licensed. */
import {Schema, DOMParser as PMParser, DOMSerializer} from 'prosemirror-model';
import {EditorState, TextSelection} from 'prosemirror-state';
import {EditorView} from 'prosemirror-view';
import {baseKeymap, chainCommands, toggleMark, setBlockType, wrapIn, lift} from 'prosemirror-commands';
import {history, undo, redo} from 'prosemirror-history';
import {keymap} from 'prosemirror-keymap';
import {wrapInList, splitListItem, liftListItem, sinkListItem} from 'prosemirror-schema-list';

const imagePattern=/^\/(?:media\/[1-9]\d*|assets\/[a-zA-Z0-9._/-]+\.(?:jpg|jpeg|png|webp|avif))$/i;
const sourcePattern=/^\/(?:media\/[1-9]\d*|video\/[a-z0-9-]+\.mp4)$/;
const imagePath=value=>typeof value==='string'&&imagePattern.test(value)&&!value.includes('..')?value:'';
const numberAttr=value=>/^\d{1,5}$/.test(String(value||''))&&Number(value)>0&&Number(value)<=20000?String(Number(value)):null;

function safeHref(value){
  const href=String(value||'').trim();
  if(!href||/[\u0000-\u0020\u007f<>]/.test(href)||href.startsWith('//')||href.includes('\\'))return '';
  if(/^(?:\/(?!\/)|#)/.test(href))return href;
  try{const u=new URL(href);return ['http:','https:','mailto:'].includes(u.protocol)&&!u.username&&!u.password?u.href:''}catch{return ''}
}

function escapedText(value){const box=document.createElement('span');box.textContent=String(value||'');return box.innerHTML}
function plainHtml(value){return String(value||'').split(/\n\s*\n/).map(x=>'<p>'+escapedText(x).replace(/\n/g,'<br>')+'</p>').join('')}

// Detached template contents are inert. Only this allowlist is inserted into the
// editor; the server repeats its own independent sanitization before storage.
function safeDOM(value,kind){
  const template=document.createElement('template');template.innerHTML=String(value||'');
  template.content.querySelectorAll('script,style,iframe,object,embed,svg,math,noscript,template,form,input,button,textarea,select').forEach(el=>el.remove());
  const allowed=new Set(kind==='excerpt'?['p','br','strong','em','b','i','u','a']:['p','br','strong','em','b','i','u','a','h2','h3','h4','blockquote','ul','ol','li','hr','figure','figcaption','img','video','source']);
  for(const el of Array.from(template.content.querySelectorAll('*'))){
    if(!el.parentNode)continue;
    const tag=el.tagName.toLowerCase();
    const old=Object.fromEntries(Array.from(el.attributes).map(a=>[a.name,a.value]));
    // Pasted word processor emphasis becomes semantic markup, without keeping
    // arbitrary CSS from another document.
    if(el.style&&el.childNodes.length){
      const wrappers=[];
      if(el.style.fontWeight==='bold'||Number(el.style.fontWeight)>=600)wrappers.push('strong');
      if(el.style.fontStyle==='italic')wrappers.push('em');
      if(el.style.textDecorationLine.includes('underline')||el.style.textDecoration.includes('underline'))wrappers.push('u');
      for(const name of wrappers){const mark=document.createElement(name);mark.append(...el.childNodes);el.append(mark)}
    }
    if(!allowed.has(tag)){
      // Keep pasted block boundaries (Word/web copy often uses div or h1)
      // instead of joining adjacent paragraphs into a single word.
      if(/^(?:div|section|article|address|pre|h[1-6]|li)$/.test(tag)&&!el.querySelector('p,div,section,article,blockquote,ul,ol,li,h1,h2,h3,h4,h5,h6,figure')){
        const paragraph=document.createElement('p');paragraph.append(...el.childNodes);el.replaceWith(paragraph);
      }else el.replaceWith(...el.childNodes);
      continue;
    }
    for(const attr of Array.from(el.attributes))el.removeAttribute(attr.name);
    if(tag==='a'){
      const href=safeHref(old.href);if(href)el.setAttribute('href',href);
      el.setAttribute('rel','noopener noreferrer');if(old.target==='_blank')el.setAttribute('target','_blank');
    }else if(tag==='img'){
      const src=imagePath(old.src);if(!src){el.remove();continue}
      el.setAttribute('src',src);el.setAttribute('alt',old.alt||'');el.setAttribute('loading','lazy');
      for(const key of ['width','height'])if(numberAttr(old[key]))el.setAttribute(key,numberAttr(old[key]));
    }else if(tag==='video'){
      if(/^\/media\/[1-9]\d*$/.test(old.src||''))el.setAttribute('src',old.src);
      if(imagePath(old.poster))el.setAttribute('poster',old.poster);
      if(old['aria-label'])el.setAttribute('aria-label',old['aria-label']);
      el.setAttribute('controls','');el.setAttribute('playsinline','');el.setAttribute('preload','metadata');
    }else if(tag==='source'){
      if(!sourcePattern.test(old.src||'')){el.remove();continue}
      el.setAttribute('src',old.src);el.setAttribute('type','video/mp4');
    }else if(tag==='figure'||tag==='figcaption'){
      if(old.class)el.setAttribute('class',old.class);
    }else if(tag==='ol'&&numberAttr(old.start))el.setAttribute('start',numberAttr(old.start));
  }
  return template;
}

const imageAttrs={src:{},alt:{default:''},width:{default:null},height:{default:null}};
function readImage(dom){const src=imagePath(dom.getAttribute('src'));return src?{src,alt:dom.getAttribute('alt')||'',width:numberAttr(dom.getAttribute('width')),height:numberAttr(dom.getAttribute('height'))}:false}
function imageDOM(node){const a={src:node.attrs.src,alt:node.attrs.alt,loading:'lazy'};for(const k of ['width','height'])if(node.attrs[k])a[k]=node.attrs[k];return ['img',a]}
const marks={
  strong:{parseDOM:[{tag:'strong'},{tag:'b'}],toDOM(){return ['strong',0]}},
  em:{parseDOM:[{tag:'em'},{tag:'i'}],toDOM(){return ['em',0]}},
  underline:{parseDOM:[{tag:'u'}],toDOM(){return ['u',0]}},
  link:{attrs:{href:{},target:{default:null}},inclusive:false,
    parseDOM:[{tag:'a[href]',getAttrs:dom=>safeHref(dom.getAttribute('href'))?{href:safeHref(dom.getAttribute('href')),target:dom.getAttribute('target')==='_blank'?'_blank':null}:false}],
    toDOM(node){return ['a',{href:node.attrs.href,rel:'noopener noreferrer',...(node.attrs.target?{target:node.attrs.target}:{})},0]}}
};

function makeSchema(kind){
  const nodes={
    doc:{content:'block+'},
    paragraph:{content:'inline*',group:'block',parseDOM:[{tag:'p'}],toDOM(){return ['p',0]}},
    text:{group:'inline'},
    hard_break:{inline:true,group:'inline',selectable:false,parseDOM:[{tag:'br'}],toDOM(){return ['br']}}
  };
  if(kind==='body')Object.assign(nodes,{
    heading:{attrs:{level:{default:2}},content:'inline*',group:'block',defining:true,parseDOM:[2,3,4].map(level=>({tag:'h'+level,attrs:{level}})),toDOM(node){return ['h'+node.attrs.level,0]}},
    blockquote:{content:'block+',group:'block',defining:true,parseDOM:[{tag:'blockquote'}],toDOM(){return ['blockquote',0]}},
    bullet_list:{content:'list_item+',group:'block',parseDOM:[{tag:'ul'}],toDOM(){return ['ul',0]}},
    ordered_list:{attrs:{order:{default:1}},content:'list_item+',group:'block',parseDOM:[{tag:'ol',getAttrs:dom=>({order:Number(numberAttr(dom.getAttribute('start'))||1)})}],toDOM(node){return ['ol',node.attrs.order===1?{}:{start:node.attrs.order},0]}},
    list_item:{content:'paragraph block*',defining:true,parseDOM:[{tag:'li'}],toDOM(){return ['li',0]}},
    horizontal_rule:{group:'block',parseDOM:[{tag:'hr'}],toDOM(){return ['hr']}},
    figure:{attrs:{class:{default:null}},content:'block+',group:'block',defining:true,isolating:true,parseDOM:[{tag:'figure',getAttrs:dom=>({class:dom.getAttribute('class')})}],toDOM(node){return ['figure',node.attrs.class?{class:node.attrs.class}:{},0]}},
    figcaption:{attrs:{class:{default:null}},content:'inline*',group:'block',parseDOM:[{tag:'figcaption',getAttrs:dom=>({class:dom.getAttribute('class')})}],toDOM(node){return ['figcaption',node.attrs.class?{class:node.attrs.class}:{},0]}},
    image_block:{attrs:imageAttrs,group:'block',draggable:true,parseDOM:[{tag:'figure > img[src]',getAttrs:readImage}],toDOM:imageDOM},
    image:{attrs:imageAttrs,inline:true,group:'inline',draggable:true,parseDOM:[{tag:'img[src]',getAttrs:readImage}],toDOM:imageDOM},
    video:{attrs:{src:{default:null},poster:{default:null},label:{default:null},sources:{default:[]},fallback:{default:''}},group:'block',atom:true,draggable:true,
      parseDOM:[{tag:'video',getAttrs:dom=>({src:/^\/media\/[1-9]\d*$/.test(dom.getAttribute('src')||'')?dom.getAttribute('src'):null,poster:imagePath(dom.getAttribute('poster'))||null,label:dom.getAttribute('aria-label'),sources:Array.from(dom.querySelectorAll('source')).map(el=>el.getAttribute('src')).filter(src=>sourcePattern.test(src||'')),fallback:dom.textContent||''})}],
      toDOM(node){const a={controls:'',playsinline:'',preload:'metadata'};if(node.attrs.src)a.src=node.attrs.src;if(node.attrs.poster)a.poster=node.attrs.poster;if(node.attrs.label)a['aria-label']=node.attrs.label;return ['video',a,...node.attrs.sources.map(src=>['source',{src,type:'video/mp4'}]),...(node.attrs.fallback?[node.attrs.fallback]:[])]}}
  });
  return new Schema({nodes,marks});
}

function element(tag,className,text){const el=document.createElement(tag);if(className)el.className=className;if(text!==undefined)el.textContent=text;return el}
function ancestor(state,type){for(let d=state.selection.$from.depth;d>0;d--)if(state.selection.$from.node(d).type===type)return {node:state.selection.$from.node(d),pos:state.selection.$from.before(d)};return null}
function activeMark(state,type){const {from,to,empty,$from}=state.selection;return empty?!!type.isInSet(state.storedMarks||$from.marks()):state.doc.rangeHasMark(from,to,type)}
function selectedLink(state){
  const {from,to,$from}=state.selection;const type=state.schema.marks.link;
  if(from!==to){let mark=null;state.doc.nodesBetween(from,to,node=>{if(!mark)mark=type.isInSet(node.marks)});return {from,to,mark}}
  const offset=$from.parentOffset;let match=null;const pieces=[];
  $from.parent.forEach((node,start)=>pieces.push({node,start,end:start+node.nodeSize,mark:type.isInSet(node.marks)}));
  const index=pieces.findIndex(x=>x.mark&&x.start<=offset&&x.end>=offset);
  if(index<0)return {from,to,mark:type.isInSet($from.marks())||null};
  let first=index,last=index;match=pieces[index].mark;
  while(first>0&&pieces[first-1].mark&&pieces[first-1].mark.eq(match))first--;
  while(last+1<pieces.length&&pieces[last+1].mark&&pieces[last+1].mark.eq(match))last++;
  return {from:$from.start()+pieces[first].start,to:$from.start()+pieces[last].end,mark:match};
}

class ArticleEditor{
  constructor(textarea,kind,label){
    this.textarea=textarea;this.kind=kind;this.label=label;this.schema=makeSchema(kind);this.raw=false;this.dirty=false;this.sourceDirty=false;this.original='';this.buttons=[];
    const wrapper=this.wrapper=element('div','article-rich-editor');wrapper.dataset.editor=kind;textarea.after(wrapper);textarea.hidden=true;
    const modeBar=element('div','article-rich-modes');modeBar.append(element('span','article-rich-mode-label','Vizuális szövegszerkesztő'));
    const modeButtons=element('div','article-rich-mode-buttons');
    for(const [name,text] of [['visual','Vizuális'],['source','HTML']]){const button=element('button','article-rich-mode',text);button.type='button';button.setAttribute('aria-label',label+' – '+(name==='visual'?'Vizuális nézet':'HTML nézet'));button.setAttribute('aria-pressed',name==='visual'?'true':'false');button.addEventListener('click',()=>this.switchMode(name==='source'));modeButtons.append(button);this[name+'Button']=button}
    modeBar.append(modeButtons);wrapper.append(modeBar);
    this.toolbar=element('div','article-rich-toolbar');this.toolbar.setAttribute('role','toolbar');this.toolbar.setAttribute('aria-label',label+' formázás');wrapper.append(this.toolbar);
    if(kind==='body'){
      const labelEl=element('label','article-rich-select-label');labelEl.append(element('span','article-rich-sr','Bekezdéstípus'));
      this.blockType=element('select');this.blockType.setAttribute('aria-label','Bekezdéstípus');
      for(const [value,name] of [['p','Bekezdés'],['h2','Alcím 2'],['h3','Alcím 3'],['h4','Alcím 4']]){const option=element('option','',name);option.value=value;this.blockType.append(option)}
      this.blockType.addEventListener('change',()=>this.run(this.blockType.value==='p'?setBlockType(this.schema.nodes.paragraph):setBlockType(this.schema.nodes.heading,{level:Number(this.blockType.value.slice(1))})));
      labelEl.append(this.blockType);this.toolbar.append(labelEl);
    }
    this.addButton('Félkövér','B',toggleMark(this.schema.marks.strong),state=>activeMark(state,this.schema.marks.strong),'rich-bold');
    this.addButton('Dőlt','I',toggleMark(this.schema.marks.em),state=>activeMark(state,this.schema.marks.em),'rich-italic');
    this.addButton('Aláhúzott','U',toggleMark(this.schema.marks.underline),state=>activeMark(state,this.schema.marks.underline),'rich-underline');
    if(kind==='body'){
      this.addButton('Felsorolás','• Lista',this.listCommand('bullet_list'),state=>!!ancestor(state,this.schema.nodes.bullet_list));
      this.addButton('Számozott lista','1. Lista',this.listCommand('ordered_list'),state=>!!ancestor(state,this.schema.nodes.ordered_list));
      this.addButton('Idézet','„ ”',(state,dispatch,view)=>ancestor(state,this.schema.nodes.blockquote)?lift(state,dispatch,view):wrapIn(this.schema.nodes.blockquote)(state,dispatch,view),state=>!!ancestor(state,this.schema.nodes.blockquote));
    }
    this.addButton('Hivatkozás','Link',()=>{this.openLink();return true},state=>activeMark(state,this.schema.marks.link));
    this.addButton('Szövegformázás törlése','Tx',(state,dispatch)=>{if(dispatch)dispatch(state.tr.removeMark(state.selection.from,state.selection.to).setStoredMarks([]));return true});
    this.addButton('Visszavonás','↶',undo,null,'',true);
    this.addButton('Újra','↷',redo,null,'',true);
    this.buildLinkPanel();
    this.surface=element('div','article-rich-surface');wrapper.append(this.surface);
    this.source=element('textarea','article-rich-source');this.source.hidden=true;this.source.rows=kind==='excerpt'?5:18;this.source.spellcheck=false;this.source.setAttribute('aria-label',label+' – HTML');this.source.id=textarea.id+'Source';this.source.addEventListener('input',()=>{this.sourceDirty=true;this.dirty=true;this.updateCount()});wrapper.append(this.source);
    this.help=element('p','article-rich-help',kind==='excerpt'?'A bevezető formázása a cikkoldalon is megjelenik.':'Ctrl/Cmd+B: félkövér · Ctrl/Cmd+I: dőlt · Ctrl/Cmd+K: hivatkozás');wrapper.append(this.help);
    this.count=element('span','article-rich-count');this.help.append(this.count);
    this.notice=element('p','article-rich-notice');this.notice.setAttribute('role','status');this.notice.hidden=true;wrapper.append(this.notice);
    const keys={'Mod-b':toggleMark(this.schema.marks.strong),'Mod-i':toggleMark(this.schema.marks.em),'Mod-u':toggleMark(this.schema.marks.underline),'Mod-z':undo,'Shift-Mod-z':redo,'Mod-y':redo,'Mod-k':()=>{this.openLink();return true},'Shift-Enter':(state,dispatch)=>{if(dispatch)dispatch(state.tr.replaceSelectionWith(this.schema.nodes.hard_break.create()).scrollIntoView());return true}};
    if(kind==='body')Object.assign(keys,{'Enter':chainCommands(splitListItem(this.schema.nodes.list_item),baseKeymap.Enter),'Tab':sinkListItem(this.schema.nodes.list_item),'Shift-Tab':liftListItem(this.schema.nodes.list_item)});
    this.plugins=[history(),keymap(keys),keymap(baseKeymap)];
    this.view=new EditorView(this.surface,{
      state:EditorState.create({schema:this.schema,plugins:this.plugins}),
      attributes:{role:'textbox','aria-multiline':'true','aria-label':label+' – vizuális szerkesztő',class:'article-rich-content',spellcheck:'true'},
      transformPastedHTML:html=>safeDOM(html,kind).innerHTML,
      dispatchTransaction:transaction=>{this.view.updateState(this.view.state.apply(transaction));if(transaction.docChanged)this.dirty=true;this.updateToolbar();this.updateCount()}
    });
    this.toolbar.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||event.target.tagName==='SELECT')return;
      const items=Array.from(this.toolbar.querySelectorAll('button:not(:disabled),select'));const index=items.indexOf(event.target);if(index<0)return;
      const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowRight'?1:-1)+items.length)%items.length;event.preventDefault();items[next].focus();
    });
    this.set(kind==='excerpt'?plainHtml(textarea.value):textarea.value);
  }
  parse(html){return PMParser.fromSchema(this.schema).parse(safeDOM(html,this.kind).content)}
  serialize(){const box=document.createElement('div');box.append(DOMSerializer.fromSchema(this.schema).serializeFragment(this.view.state.doc.content));return box.innerHTML}
  text(){return this.view.state.doc.textBetween(0,this.view.state.doc.content.size,' ',' ').replace(/\s+/gu,' ').trim()}
  addButton(label,text,command,active,className='',check=false){
    const button=element('button','article-rich-button '+className,text);button.type='button';button.title=label;button.setAttribute('aria-label',label);if(active)button.setAttribute('aria-pressed','false');
    button.addEventListener('mousedown',event=>event.preventDefault());button.addEventListener('click',()=>this.run(command));this.toolbar.append(button);this.buttons.push({button,command,active,check});
  }
  run(command){if(this.raw)return false;const result=command(this.view.state,this.view.dispatch,this.view);if(this.linkPanel.hidden)this.view.focus();this.updateToolbar();return result}
  listCommand(name){return (state,dispatch,view)=>{const wanted=this.schema.nodes[name],current=ancestor(state,this.schema.nodes.bullet_list)||ancestor(state,this.schema.nodes.ordered_list);if(current){if(current.node.type===wanted)return liftListItem(this.schema.nodes.list_item)(state,dispatch,view);if(dispatch)dispatch(state.tr.setNodeMarkup(current.pos,wanted));return true}return wrapInList(wanted)(state,dispatch,view)}}
  set(html){
    this.original=safeDOM(html,this.kind).innerHTML;const doc=this.parse(this.original);
    this.view.updateState(EditorState.create({schema:this.schema,doc,plugins:this.plugins}));this.dirty=false;this.sourceDirty=false;this.raw=false;this.source.value=this.original;this.applyMode();this.closeLink(false);this.notice.hidden=true;this.updateToolbar();this.updateCount();this.sync();
  }
  flushSource(){if(!this.raw||!this.sourceDirty)return;const doc=this.parse(this.source.value);this.view.dispatch(this.view.state.tr.replaceWith(0,this.view.state.doc.content.size,doc.content));this.sourceDirty=false;this.source.value=this.serialize()}
  html(){this.flushSource();const html=this.dirty?this.serialize():this.original;return this.kind==='excerpt'&&!this.text()?'':html}
  sync(){const html=this.html();this.textarea.value=this.kind==='excerpt'?this.text():html;return html}
  switchMode(raw){
    if(raw===this.raw)return;
    if(raw){this.source.value=this.html();this.sourceDirty=false;this.closeLink(false)}else this.flushSource();
    this.raw=raw;this.applyMode();if(raw)this.source.focus();else this.view.focus();this.updateCount();
  }
  applyMode(){this.source.hidden=!this.raw;this.surface.hidden=this.raw;this.toolbar.hidden=this.raw;this.visualButton.setAttribute('aria-pressed',String(!this.raw));this.sourceButton.setAttribute('aria-pressed',String(this.raw));this.help.firstChild.textContent=this.raw?'A mentés csak a támogatott, biztonságos HTML-formázást tartja meg.':this.kind==='excerpt'?'A bevezető formázása a cikkoldalon is megjelenik.':'Ctrl/Cmd+B: félkövér · Ctrl/Cmd+I: dőlt · Ctrl/Cmd+K: hivatkozás'}
  updateToolbar(){if(!this.view)return;for(const {button,command,active,check}of this.buttons){if(active)button.setAttribute('aria-pressed',String(active(this.view.state)));if(check)button.disabled=!command(this.view.state)}if(this.blockType){const node=this.view.state.selection.$from.parent;this.blockType.value=node.type===this.schema.nodes.heading?'h'+node.attrs.level:'p'}}
  updateCount(){if(!this.view)return;const count=this.raw?Array.from(safeDOM(this.source.value,this.kind).content.textContent||'').length:Array.from(this.text()).length;this.count.textContent=new Intl.NumberFormat('hu-HU').format(count)+' karakter'}
  buildLinkPanel(){
    const panel=this.linkPanel=element('div','article-rich-link-panel');panel.hidden=true;panel.setAttribute('role','group');panel.setAttribute('aria-label','Hivatkozás szerkesztése');
    const urlLabel=element('label','','Hivatkozás címe');this.linkUrl=element('input');this.linkUrl.type='text';this.linkUrl.inputMode='url';this.linkUrl.placeholder='https://…';this.linkUrl.setAttribute('aria-label','Hivatkozás címe');urlLabel.append(this.linkUrl);
    const textLabel=this.linkTextLabel=element('label','','Megjelenő szöveg');this.linkText=element('input');this.linkText.type='text';this.linkText.setAttribute('aria-label','Hivatkozás szövege');textLabel.append(this.linkText);
    const actions=element('div','article-rich-link-actions');
    for(const [name,label]of [['save','Hivatkozás mentése'],['remove','Hivatkozás törlése'],['cancel','Mégse']]){const button=element('button',name==='save'?'primary':'',label);button.type='button';button.addEventListener('click',()=>name==='save'?this.saveLink():name==='remove'?this.removeLink():this.closeLink());actions.append(button);if(name==='remove')this.removeLinkButton=button}
    this.linkError=element('p','article-rich-link-error');this.linkError.setAttribute('role','alert');panel.append(urlLabel,textLabel,actions,this.linkError);this.wrapper.append(panel);
    panel.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();this.closeLink()}else if(event.key==='Enter'&&event.target.tagName==='INPUT'){event.preventDefault();this.saveLink()}});
  }
  openLink(){
    if(this.raw)return;
    const selection=this.linkSelection=selectedLink(this.view.state);this.linkUrl.value=selection.mark?selection.mark.attrs.href:'';this.linkText.value=this.view.state.doc.textBetween(selection.from,selection.to,' ');this.linkTextLabel.hidden=selection.from!==selection.to;this.removeLinkButton.hidden=!selection.mark;this.linkError.textContent='';this.linkPanel.hidden=false;this.linkUrl.focus();
  }
  saveLink(){
    const href=safeHref(this.linkUrl.value);if(!href){this.linkError.textContent='Adj meg teljes http:// vagy https:// címet, e-mail-hivatkozást vagy / jellel kezdődő belső útvonalat.';this.linkUrl.focus();return}
    const {from,to}=this.linkSelection||this.view.state.selection;let tr=this.view.state.tr;
    if(from===to){const text=this.linkText.value.trim()||href;tr=tr.insertText(text,from,to).addMark(from,from+text.length,this.schema.marks.link.create({href,target:'_blank'}));tr.setSelection(TextSelection.create(tr.doc,from+text.length))}
    else tr=tr.addMark(from,to,this.schema.marks.link.create({href,target:this.linkSelection.mark?this.linkSelection.mark.attrs.target:'_blank'}));
    this.view.dispatch(tr);this.closeLink();
  }
  removeLink(){const selection=this.linkSelection||this.view.state.selection;this.view.dispatch(this.view.state.tr.removeMark(selection.from,selection.to,this.schema.marks.link));this.closeLink()}
  closeLink(focus=true){if(!this.linkPanel)return;this.linkPanel.hidden=true;this.linkSelection=null;if(focus&&this.view)this.view.focus()}
}

let leadEditor=null,bodyEditor=null;
function init(){
  const lead=document.getElementById('excerpt'),body=document.getElementById('contentHtml');
  if(!lead||!body)return false;
  if(!leadEditor)leadEditor=new ArticleEditor(lead,'excerpt','Bevezető');
  if(!bodyEditor)bodyEditor=new ArticleEditor(body,'body','Cikk törzse');
  return true;
}
function set(article={}){if(!init())return;leadEditor.set(article.excerpt_html||plainHtml(article.excerpt||''));bodyEditor.set(article.content_html||'')}
function get(){if(!init())return {};const excerpt_html=leadEditor.sync(),content_html=bodyEditor.sync();return {excerpt:leadEditor.text(),excerpt_html,content_html}}
window.MentalArticleEditor={init,set,get,reset:()=>set({}),flush:get};
