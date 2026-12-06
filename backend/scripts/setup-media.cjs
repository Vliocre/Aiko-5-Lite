const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');

const VERSION = '2026.12.06';
const assets = { 'win32-x64': 'yt-dlp.exe', 'linux-x64': 'yt-dlp_linux', 'linux-arm64': 'yt-dlp_linux_aarch64' };
async function main() {
  if (process.env.YT_DLP_PATH) {
    console.log(execFileSync(process.env.YT_DLP_PATH, ['--version'], {encoding:'utf8', windowsHide:true}).trim());
    return;
  }
  const asset = assets[process.platform + '-' + process.arch];
  if (!asset) throw new Error('Platform belum didukung. Pasang yt-dlp dan isi YT_DLP_PATH.');
  const base = `https://github.com/yt-dlp/yt-dlp/releases/download/${VERSION}/`;
  const response = await fetch(base + 'SHA2-256SUMS', {signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw new Error('Gagal mengambil checksum yt-dlp: HTTP ' + response.status);
  const checksums = await response.text();
  const expected = checksums.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .find(parts => parts[1]?.replace(/^\*/, '') === asset)?.[0];
  if (!expected || !/^[a-f0-9]{64}$/i.test(expected)) throw new Error('Checksum yt-dlp tidak ditemukan.');
  const directory = path.resolve(__dirname, '../tools');
  await fs.mkdir(directory, {recursive:true});
  const target = path.join(directory, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  if (await fs.readFile(target).then(bytes => hash(bytes) === expected, () => false)) {
    await fs.chmod(target, 0o755);
    console.log('yt-dlp ' + VERSION + ' sudah terpasang.');
    return;
  }
  const binary = await fetch(base + asset, {signal:AbortSignal.timeout(180000)});
  if (!binary.ok || !binary.body) throw new Error('Gagal mengunduh yt-dlp: HTTP ' + binary.status);
  const reader = binary.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > 150 * 1024 * 1024) throw new Error('Biner yt-dlp terlalu besar.');
      chunks.push(Buffer.from(item.value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = Buffer.concat(chunks);
  if (hash(bytes) !== expected) throw new Error('Checksum yt-dlp tidak cocok.');
  const temporary = target + '.download-' + process.pid + (process.platform === 'win32' ? '.exe' : '');
  try {
    await fs.writeFile(temporary, bytes, {mode:0o755});
    execFileSync(temporary, ['--version'], {timeout:30000, windowsHide:true});
    await fs.rename(temporary, target);
  } finally { await fs.rm(temporary, {force:true}); }
  console.log('yt-dlp ' + VERSION + ' terpasang dengan checksum terverifikasi.');
}
main().catch(error => {console.error(error.message); process.exitCode = 1;});
