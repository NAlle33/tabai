import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { lstatSync, readdirSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMissing, readPrivateFile } from './private-storage';
import * as z from 'zod';
import { assistantStateSchema } from './assistant-controller';
import { conversationStateSchema, legacyChatSchema } from './assistant-conversations';
import { fileStateSchema } from './assistant-files';
import { methodStateSchema } from './assistant-mail-methods';
import { routineStateSchema } from './assistant-routines';
import { watchStateSchema } from './assistant-watches';
import { profileStateSchema } from './assistant-profile';
import { assistantRunSchema, assistantItemSchema } from '../shared/assistant';
import { validateRecord } from './run-history';

const MAGIC=Buffer.from('TABAI-BACKUP-1\n');
const MAX=256*1024*1024;
const groups: Record<string,RegExp> = {
  assistant:/^(?:workspace|chat|profile|mail-methods|routines|watches)\.json$/,
  'assistant/attachments':/^(?:files\.json|[a-f0-9-]{36}\.(?:source|text))$/,
  'assistant/scans':/^[a-f0-9-]{36}\.json$/,
  'assistant/archive':/^[a-zA-Z0-9_-]{1,100}\.json$/,
  runs:/^[a-f0-9-]{36}\.json$/,
};
function derive(password:string,salt:Buffer) {
  if (password.length<12 || password.length>1024) throw new Error('Använd en lösenfras på 12–1024 tecken.');
  return scryptSync(password,salt,32,{N:65536,r:8,p:1,maxmem:128*1024*1024});
}
function directory(path:string) {
  try {
    if (!lstatSync(path).isDirectory()) throw new Error('Katalogen måste vara en vanlig katalog utan symbolisk länk.');
    return true;
  } catch (error) { if (isMissing(error)) return false; throw error; }
}
function collect(root:string) {
  if (!directory(root)) throw new Error('Datakatalogen saknas.');
  const files=new Map<string,Buffer>();
  let total=0;
  for (const [group,pattern] of Object.entries(groups)) {
    const folder=join(root,group);
    if (!directory(folder)) continue;
    for (const name of readdirSync(folder).filter(n=>pattern.test(n)).sort()) {
      const bytes=readPrivateFile(join(folder,name),MAX-total);
      files.set(group+'/'+name,bytes); total+=bytes.length;
    }
  }
  if (!files.has('assistant/workspace.json')) throw new Error('Inget sparat arbetsutrymme hittades.');
  return files;
}
const schemas: Record<string,z.ZodType> = {
  'assistant/workspace.json':z.object({state:assistantStateSchema}).strict(),
  'assistant/chat.json':z.object({chat:z.union([conversationStateSchema,legacyChatSchema])}).strict(),
  'assistant/mail-methods.json':z.object({state:methodStateSchema}).strict(),
  'assistant/attachments/files.json':z.object({state:fileStateSchema}).strict(),
  'assistant/profile.json':z.object({state:profileStateSchema}).strict(),
  'assistant/routines.json':z.object({state:routineStateSchema}).strict(),
  'assistant/watches.json':z.object({state:watchStateSchema}).strict(),
};
// Use the same validators in both directions. Never log a rejected private field.
function validate(path:string,bytes:Buffer) {
  try {
    const json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if (path.startsWith('runs/')) {
      if (validateRecord(json).runId!==path.slice(5,-5)) throw new Error();
    } else if (path.startsWith('assistant/archive/')) {
      if (assistantItemSchema.parse(json.item).id!==path.slice(18,-5)) throw new Error();
    } else if (path.startsWith('assistant/scans/')) {
      if (assistantRunSchema.parse(json.run).id!==path.slice(16,-5)) throw new Error();
    } else schemas[path].parse(json);
    return json;
  } catch { throw new Error('Ogiltig eller oläsbar post i '+path+'.'); }
}
/** Capture only the enumerated user records, never credentials, process state, browser profiles or logs. */
export function createBackup(root:string, output:string, password:string) {
  const files=collect(resolve(root)), salt=randomBytes(16), iv=randomBytes(12);
  for (const [path,bytes] of files) if (path.endsWith('.json')) validate(path,bytes);
  const cipher=createCipheriv('aes-256-gcm',derive(password,salt),iv);
  cipher.setAAD(MAGIC);
  const encrypted:Buffer[]=[MAGIC,salt,iv];
  for (const [name,bytes] of files) {
    const path=Buffer.from(name), sizes=Buffer.alloc(8);
    sizes.writeUInt32BE(path.length); sizes.writeUInt32BE(bytes.length,4);
    encrypted.push(cipher.update(sizes),cipher.update(path),cipher.update(bytes));
  }
  encrypted.push(cipher.final(),cipher.getAuthTag());
  const data=Buffer.concat(encrypted);
  if (data.length>MAX) throw new Error('Säkerhetskopian överskrider 256 MB.');
  // Refuse a moving snapshot rather than pairing an old chat index with newly deleted evidence.
  const second=collect(resolve(root));
  if (files.size!==second.size || [...files].some(([name,bytes])=>!second.get(name)?.equals(bytes)))
    throw new Error('Underlaget ändrades under kopieringen. Försök igen när Tabai är inaktivt.');
  writeFileSync(output,data,{flag:'wx',mode:0o600,flush:true});
  return files.size;
}
function decode(input:string,password:string) {
  const envelope=readPrivateFile(input,MAX);
  const i=MAGIC.length;
  if (envelope.length<i+44 || !envelope.subarray(0,i).equals(MAGIC)) throw new Error('Okänt format.');
  const decipher=createDecipheriv('aes-256-gcm',derive(password,envelope.subarray(i,i+16)),envelope.subarray(i+16,i+28));
  decipher.setAAD(MAGIC); decipher.setAuthTag(envelope.subarray(-16));
  let data:Buffer;
  try { data=Buffer.concat([decipher.update(envelope.subarray(i+28,-16)),decipher.final()]); }
  catch { throw new Error('Fel lösenfras eller skadad säkerhetskopia. Inget har återställts.'); }
  const files=new Map<string,Buffer>();
  for (let at=0;at<data.length;) {
    const n=data.readUInt32BE(at), size=data.readUInt32BE(at+4); at+=8;
    if (n>160 || at+n+size>data.length) throw new Error('Ogiltig filstorlek.');
    const path=data.subarray(at,at+n).toString('utf8'), slash=path.lastIndexOf('/');
    const group=path.slice(0,slash), name=path.slice(slash+1);
    if (!Object.hasOwn(groups,group) || !groups[group].test(name) || files.has(path)) throw new Error('Ogiltig filsökväg.');
    at+=n;
    let bytes=data.subarray(at,at+size); at+=size;
    if (path.endsWith('.json')) {
      const json=validate(path,bytes);
      // The backup may predate a completed action. Restoring it cannot authorize a fresh dispatch.
      if (path==='assistant/workspace.json') {
        const {settings}=json.state.workspace;
        settings.autoAcknowledgements=false;
        if (settings.morning) settings.morning.enabled=false;
        delete json.state.workspace.schedule;
        if (json.state.daily) {
          delete json.state.daily.weekly;
          delete json.state.daily.retentionDays;
          delete json.state.daily.proposal;
        }
      }
      if (path.startsWith('runs/')) {
        // Image capabilities are session-local. A restored record must never promise those bytes.
        delete json.imageSession; delete json.imagesIncomplete;
        json.screenshot=false;
        for (const step of json.steps) delete step.images;
      }
      if (path==='assistant/routines.json') for (const r of json.state.routines) r.enabled=false;
      if (path==='assistant/watches.json') for (const w of json.state.watches) w.enabled=false;
      if (path==='assistant/chat.json') for (const chat of json.chat.conversations ?? [json.chat]) {
        for (const m of chat.messages ?? []) if (m.card?.status==='pending') m.card.status='dismissed';
      }
      bytes=Buffer.from(JSON.stringify(json));
      validate(path,bytes);
    }
    files.set(path,bytes);
  }
  if (!files.has('assistant/workspace.json')) throw new Error('Arbetsutrymmet saknas.');
  return files;
}
/** Authenticate and validate the entire archive before creating a new, exclusively owned target. */
export function restoreBackup(input:string, target:string, password:string) {
  const files=decode(input,password);
  const root=resolve(target);
  mkdirSync(root,{mode:0o700});
  try {
    for (const [path,bytes] of files) {
      const file=join(root,path);
      mkdirSync(dirname(file),{recursive:true,mode:0o700});
      writeFileSync(file,bytes,{flag:'wx',mode:0o600,flush:true});
    }
  } catch (e) { rmSync(root,{recursive:true,force:true}); throw e; }
  return files.size;
}
