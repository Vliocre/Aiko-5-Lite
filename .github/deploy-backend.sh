#!/usr/bin/env bash
set -euo pipefail

sha="$1"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || exit 1
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
  source "$NVM_DIR/nvm.sh"
  nvm use 22
fi
command -v npm >/dev/null
command -v pm2 >/dev/null

cd "$HOME/Aiko-5-Lite"
exec 9>"$HOME/.aiko-lite-deploy.lock"
flock -w 600 9
git diff --quiet
git diff --cached --quiet
git fetch origin main
if [[ "$(git rev-parse origin/main)" != "$sha" ]]; then
  echo "Commit main sudah berubah, deployment lama dilewati."
  exit 0
fi
git merge-base --is-ancestor HEAD "$sha"
test -d backend/dist
test -d backend/node_modules
test -f backend/.env

stage="$(mktemp -d "$HOME/.aiko-lite-build.XXXXXX")"
previous="$(mktemp -d "$HOME/.aiko-lite-previous.XXXXXX")"
backend="$PWD/backend"
replacing=false
cleanup() {
  result=$?
  trap - EXIT
  set +e
  if [[ "$result" != 0 && "$replacing" == true ]]; then
    for name in dist node_modules tools; do
      if [[ -d "$previous/$name" ]]; then
        rm -rf -- "$backend/$name"
        mv "$previous/$name" "$backend/$name"
      fi
    done
    (cd "$backend" && pm2 restart ecosystem.config.cjs --update-env)
    echo "Deployment gagal, artefak backend sebelumnya dipulihkan." >&2
  fi
  rm -rf -- "$stage" "$previous"
  exit "$result"
}
trap cleanup EXIT

git archive "$sha" backend | tar -x -C "$stage"
(cd "$stage/backend" && npm ci --no-audit --no-fund && npm run setup:media && npm run build)
git merge --ff-only "$sha"
mkdir -p "$backend/tools"
pm2 stop aiko-5-lite
replacing=true
for name in dist node_modules tools; do
  mv "$backend/$name" "$previous/$name"
  mv "$stage/backend/$name" "$backend/$name"
done
cd "$backend"
pm2 restart ecosystem.config.cjs --update-env

# An unauthenticated status request must reach Express and return 401.
node <<'NODE'
require('dotenv').config();
(async () => {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const url = `http://127.0.0.1:${process.env.PORT || 3105}/api/status`;
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.status === 401) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Backend tidak lolos pemeriksaan /api/status.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
NODE
pm2 save
replacing=false
echo "Deploy $sha selesai."
