'use strict';
const path=require('node:path');
const fs=require('node:fs');
const esbuild=require('esbuild');
const root=path.resolve(__dirname,'..');
esbuild.buildSync({
  entryPoints:[path.join(root,'admin/article-editor.entry.js')],
  outfile:path.join(root,'admin/article-editor.js'),
  bundle:true,minify:true,format:'iife',platform:'browser',target:['es2020'],
  legalComments:'none',
  banner:{js:'/*! MENTÁL.hu article editor. Includes ProseMirror (MIT). See /admin/ARTICLE_EDITOR_LICENSES.txt. Built with scripts/build-article-editor.cjs. */'}
});
const packages=['prosemirror-model','prosemirror-state','prosemirror-view','prosemirror-commands','prosemirror-history','prosemirror-keymap','prosemirror-schema-list','prosemirror-transform','orderedmap','w3c-keyname','rope-sequence'];
const notices=packages.map(name=>{
  const dir=path.join(root,'node_modules',name);
  const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
  const file=['LICENSE','LICENSE.txt','LICENSE.md'].find(filename=>fs.existsSync(path.join(dir,filename)));
  if(!file)throw new Error('Missing license for '+name);
  return name+' '+pkg.version+'\n'+fs.readFileSync(path.join(dir,file),'utf8').trim();
}).join('\n\n'+ '='.repeat(72)+'\n\n');
fs.writeFileSync(path.join(root,'admin/ARTICLE_EDITOR_LICENSES.txt'),notices+'\n');
console.log('Built local article editor and third-party license notices.');
