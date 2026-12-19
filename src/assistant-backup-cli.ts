import { join } from 'node:path';
import { homedir } from 'node:os';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { createBackup, restoreBackup } from './assistant-backup';

async function passphrase(confirm:boolean) {
  const terminal=!!process.stdin.isTTY;
  const reader=createInterface({input:process.stdin,output:new Writable({write(_chunk,_encoding,done){done();}}),terminal,historySize:0});
  try {
    if (terminal) process.stderr.write('Lösenfras (minst 12 tecken, visas inte) ');
    const value=await reader.question('');
    if (terminal) process.stderr.write('\n');
    if (terminal && confirm) {
      process.stderr.write('Upprepa lösenfrasen ');
      const repeated=await reader.question('');
      process.stderr.write('\n');
      if (repeated!==value) throw new Error('Lösenfraserna skiljer sig.');
    }
    return value;
  } finally { reader.close(); }
}

try {
  const [action,file,target,...extra]=process.argv.slice(2);
  if (!['create','restore'].includes(action) || !file || (action==='restore')!==!!target || extra.length)
    throw new Error('Använd npm run backup -- create FIL eller npm run backup -- restore FIL NY_KATALOG.');
  const root=process.env.CCMCP_MODULE_CONFIG_DIR || process.env.CCMCP_CONFIG_DIR || join(homedir(),'.claude-chrome-mcp');
  const password=await passphrase(action==='create');
  const count=action==='create'?createBackup(root,file,password):restoreBackup(file,target,password);
  console.log(action==='create'?count+' filer krypterade.':count+' filer återställda i en ny profil. Granska inställningarna innan du aktiverar scheman och automatiska svar igen.');
} catch (error) {
  console.error(error instanceof SyntaxError ? 'En sparad fil är skadad.' : error instanceof Error ? error.message : 'Säkerhetskopieringen misslyckades.');
  process.exitCode=1;
}
