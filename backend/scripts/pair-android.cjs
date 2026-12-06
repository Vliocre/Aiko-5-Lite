const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config();
if (process.env.WA_DEVICE_MODE === 'android') throw new Error('Bot utama sudah memakai auth Android. Hentikan bot atau kembali ke mode web sebelum pairing ulang.');
process.umask(0o077);
const qrcode = require('qrcode');
const {WAConnection} = require('../dist/bot/connection');
const root = path.resolve(__dirname,'..');
const stateDir = path.join(root,'data/android-pair');
const statusPath = path.join(stateDir,'status.json');
const qrPath = path.join(stateDir,'qr.png');
const wa = new WAConnection('auth_info_baileys_android',false,'android');
let stopped = false;
let pairingSocket;
let pairingDetails;
let qrWork = Promise.resolve();
const writeStatus = async value => fs.writeFile(statusPath,JSON.stringify({...value,updatedAt:new Date().toISOString()}),{mode:0o600});
const timeout = setTimeout(()=>finish('expired'),5*60*1000);
async function finish(phase,error) {
  if(stopped)return;
  stopped=true;
  clearTimeout(timeout);
  await writeStatus({phase,error});
  await fs.rm(qrPath,{force:true});
  wa.stop();
  process.exitCode = phase==='connected' ? 0 : 1;
}
wa.eventEmitter.on('qr',qr=>{
  qrWork = qrWork.then(async()=>{
    if(stopped)return;
    await fs.writeFile(qrPath,await qrcode.toBuffer(qr,{width:480,margin:2}),{mode:0o600});
    const socket = wa.getSock();
    await writeStatus(socket === pairingSocket && pairingDetails ? pairingDetails : {phase:'qr'});
    if(process.argv.includes('--code') && socket && pairingSocket!==socket) {
      pairingSocket=socket;
      try {
        const previous=JSON.parse(await fs.readFile(path.join(root,'auth_info_baileys/creds.json'),'utf8'));
        const phone=previous.me?.id?.split(':')[0].split('@')[0];
        if(!/^\d{8,15}$/.test(phone||''))throw new Error('Nomor sesi web belum tersedia; gunakan QR.');
        const code=await socket.requestPairingCode(phone);
        pairingDetails={phase:'code',code,accountSuffix:phone.slice(-4)};
        if(!stopped)await writeStatus(pairingDetails);
      } catch(error) {if(!stopped)await writeStatus({phase:'qr',error:error.message});}
    }
  }).catch(error=>finish('failed',error.message));
});
wa.eventEmitter.on('disconnected',()=>{
  if(!stopped)writeStatus({phase:'retrying',error:wa.getStatus().lastError}).catch(console.error);
});
wa.eventEmitter.on('connected',()=>{
  setTimeout(()=>finish('connected').catch(console.error),2000);
});
process.on('SIGTERM',()=>finish('stopped').catch(console.error));
process.on('SIGINT',()=>finish('stopped').catch(console.error));
(async()=>{
  await fs.mkdir(stateDir,{recursive:true,mode:0o700});
  await writeStatus({phase:'starting'});
  await wa.connect();
})().catch(error=>finish('failed',error.message));
