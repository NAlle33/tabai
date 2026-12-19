import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBackup, restoreBackup } from '../dist/assistant-backup.mjs';
import { AssistantController } from '../dist/assistant-controller.mjs';
const root=mkdtempSync(join(tmpdir(),'tabai-vault-')), dir=join(root,'assistant'), out=join(root,'private.tabai'), restored=join(root,'restored');
const pass=randomUUID();
let app=new AssistantController(process.cwd(),dir);
try {
  await app.request('correct',{action:'case-create',title:'Privat ärende'});
  await app.request('correct',{action:'chat-send',messageId:randomUUID(),message:'När en faktura kommer via mejl föreslå ett ärende'});
  await app.close();
  writeFileSync(join(dir,'berget-api-key'),'private-key');
  writeFileSync(join(dir,'zoho-mail-oauth.json'),'private-token');
  mkdirSync(join(dir,'attachments'),{recursive:true});
  const document=randomUUID()+'.source';
  writeFileSync(join(dir,'attachments',document),'känsligt underlag');
  mkdirSync(join(root,'runs'));
  const runId=randomUUID();
  writeFileSync(join(root,'runs',runId+'.json'),JSON.stringify({runId,startedAt:new Date().toISOString(),durationMs:0,status:'failed',totalSteps:1,completedSteps:0,screenshot:true,steps:[]}));
  const chatPath=join(dir,'chat.json'), original=readFileSync(chatPath);
  for (const broken of ['{','{"chat":{"version":9}}']) {
    writeFileSync(chatPath,broken);
    assert.throws(()=>createBackup(root,out,pass),/oläsbar/);
    assert.equal(existsSync(out),false);
  }
  writeFileSync(chatPath,original);
  createBackup(root,out,pass);
  const bytes=readFileSync(out);
  assert.ok(!bytes.includes('Privat ärende') && !bytes.includes('känsligt underlag'));
  assert.throws(()=>restoreBackup(out,restored,randomUUID()),/lösenfras/);
  assert.equal(existsSync(restored),false);
  bytes[bytes.length-20]^=1; writeFileSync(out+'.corrupt',bytes);
  assert.throws(()=>restoreBackup(out+'.corrupt',restored,pass),/skadad/);
  assert.equal(existsSync(restored),false);
  restoreBackup(out,restored,pass);
  assert.throws(()=>restoreBackup(out,restored,pass),/EEXIST/);
  const {RunHistory}=await import('../dist/run-history.mjs');
  assert.equal(new RunHistory(join(restored,'runs')).get(runId).record.screenshot,false);
  assert.ok(!existsSync(join(restored,'assistant','berget-api-key')) && !existsSync(join(restored,'assistant','zoho-mail-oauth.json')));
  assert.equal(readFileSync(join(restored,'assistant','attachments',document),'utf8'),'känsligt underlag');
  app=new AssistantController(process.cwd(),join(restored,'assistant'));
  const view=await app.request('status',{});
  assert.equal(view.assistant.cases[0].title,'Privat ärende');
  assert.equal(view.assistant.daily.proposal,undefined);
  assert.equal(view.assistant.settings.autoAcknowledgements,false);
  if (process.platform!=='win32') {
    symlinkSync(join(dir,'berget-api-key'),join(dir,'attachments',randomUUID()+'.source'));
    assert.throws(()=>createBackup(root,out+'.link',pass),/private regular file/);
  }
  console.log('assistant-backup: authenticated round-trip, tamper, wrong passphrase, no overwrite and credential isolation passed');
} finally { await app.close(); rmSync(root,{recursive:true,force:true}); }
