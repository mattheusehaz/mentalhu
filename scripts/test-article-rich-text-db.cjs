'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Pool}=require('pg');
const db=process.env.TEST_DATABASE_URL;

test('database invalidates stale rich introductions from legacy writers while preserving genuine rich revisions',{skip:!db},async()=>{
  const pool=new Pool({connectionString:db});
  const schema='rich_excerpt_'+process.pid;
  const client=await pool.connect();
  try{
    await client.query('CREATE SCHEMA '+schema);
    await client.query('SET search_path TO '+schema);
    await client.query("CREATE TABLE articles(id BIGSERIAL PRIMARY KEY, excerpt TEXT NOT NULL DEFAULT '', content_html TEXT NOT NULL DEFAULT '')");
    const migration=fs.readFileSync(path.join(__dirname,'../migrations/029_article_rich_text.sql'),'utf8');
    await client.query(migration);await client.query(migration);
    const {rows:[created]}=await client.query("INSERT INTO articles(excerpt,excerpt_html) VALUES ('Régi lead','<p><strong>Régi lead</strong></p>') RETURNING *");
    await client.query("UPDATE articles SET content_html='<p>Új törzs</p>' WHERE id=$1",[created.id]);
    assert.equal((await client.query('SELECT excerpt_html FROM articles WHERE id=$1',[created.id])).rows[0].excerpt_html,created.excerpt_html);
    await client.query("UPDATE articles SET excerpt='Új lead',excerpt_html='<p><em>Új lead</em></p>' WHERE id=$1",[created.id]);
    assert.equal((await client.query('SELECT excerpt_html FROM articles WHERE id=$1',[created.id])).rows[0].excerpt_html,'<p><em>Új lead</em></p>');
    await client.query("UPDATE articles SET excerpt='Legacy csatoló új leadje' WHERE id=$1",[created.id]);
    assert.equal((await client.query('SELECT excerpt_html FROM articles WHERE id=$1',[created.id])).rows[0].excerpt_html,'');
    await client.query("UPDATE articles SET excerpt_html='<p><u>Legacy csatoló új leadje</u></p>' WHERE id=$1",[created.id]);
    await client.query("UPDATE articles SET excerpt='Legacy csatoló új leadje' WHERE id=$1",[created.id]);
    assert.equal((await client.query('SELECT excerpt_html FROM articles WHERE id=$1',[created.id])).rows[0].excerpt_html,'<p><u>Legacy csatoló új leadje</u></p>');
  }finally{await client.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');client.release();await pool.end()}
});
