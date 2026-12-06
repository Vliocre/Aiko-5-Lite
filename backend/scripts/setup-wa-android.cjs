const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'../node_modules/@whiskeysockets/baileys');
const version = JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version;
if (version !== '6.7.24') throw new Error('Android backport requires reviewed Baileys 6.7.24; got '+version);
const file = path.join(root,'lib/Utils/validate-connection.js');
const marker = '// Aiko Android companion backport: WhiskeySockets/Baileys#2201';
const changes = [
  ['platform: proto.ClientPayload.UserAgent.Platform.WEB,',
   'platform: config.browser[1].toLowerCase().includes(\'android\') ? proto.ClientPayload.UserAgent.Platform.ANDROID : proto.ClientPayload.UserAgent.Platform.WEB,'],
  ['payload.webInfo = getWebInfo(config);',
   'if (!config.browser[1].toLowerCase().includes(\'android\')) payload.webInfo = getWebInfo(config);'],
  ['const platformType = platform.toUpperCase();',
   'const platformType = platform.toUpperCase();\n    if (platformType === \'ANDROID\') return proto.DeviceProps.PlatformType.ANDROID_PHONE;'],
];
function patchedSource(source) {
  if (source.includes(marker)) {
    if (!changes.every(([,replacement])=>source.includes(replacement))) throw new Error('Incomplete Android backport.');
    return source;
  }
  let result = source;
  for (const [original,replacement] of changes) {
    if (result.split(original).length !== 2) throw new Error('Unexpected Baileys handshake source. Refusing to patch.');
    result = result.replace(original,replacement);
  }
  return marker+'\n'+result;
}
const source = fs.readFileSync(file,'utf8');
const result = patchedSource(source);
if (source !== result) fs.writeFileSync(file,result);
console.log('Baileys 6.7.24 Android companion backport ready.');
