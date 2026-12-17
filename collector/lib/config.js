'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// Electron app.getName()이 dev(package.json name)와 packaged(build.productName)에서
// 다르므로 두 후보를 모두 확인한다.
const APP_DIR_CANDIDATES = ['ArenaLog', 'arenolog'];

function roamingDir() {
  return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
}

function resolveDataDir(override) {
  if (override) return path.resolve(override);
  const found = APP_DIR_CANDIDATES
    .map((name) => path.join(roamingDir(), name))
    .filter((dir) => fs.existsSync(path.join(dir, 'settings.json')))
    .map((dir) => ({ dir, mtime: fs.statSync(path.join(dir, 'settings.json')).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  if (!found.length) {
    throw new Error(
      `ArenaLog 데이터 폴더를 찾지 못했습니다. 앱을 한 번 실행해 소환사를 등록하거나 --data-dir 로 직접 지정하세요.\n` +
      `  확인한 경로: ${APP_DIR_CANDIDATES.map((n) => path.join(roamingDir(), n)).join(', ')}`
    );
  }
  return found[0].dir;
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// 키 후보를 우선순위대로 반환. 개발용 키는 24시간마다 만료되므로
// 한 곳이 죽어 있어도 다른 곳으로 넘어갈 수 있도록 여러 개를 모아 둔다.
function collectApiKeys({ cliKey, settings }) {
  const out = [];
  const push = (value, source) => {
    if (typeof value === 'string' && value.trim() && !out.some((k) => k.key === value.trim())) {
      out.push({ key: value.trim(), source });
    }
  };
  push(cliKey, '--key');
  push(process.env.RIOT_API_KEY, 'RIOT_API_KEY 환경변수/.env');
  push(settings.riot_api_key, 'settings.json');
  return out;
}

function loadConfig(args) {
  // 저장소 루트의 .env 를 읽어 RIOT_API_KEY 를 채운다(이미 설정돼 있으면 덮지 않음).
  try {
    require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
  } catch { /* dotenv 없거나 .env 없음 — 무시 */ }

  const dataDir = resolveDataDir(args.dataDir);
  const settings = readJSON(path.join(dataDir, 'settings.json'), {});
  const puuid = args.puuid || settings.puuid;

  if (!puuid) {
    throw new Error(`settings.json 에 puuid 가 없습니다. 앱에서 소환사를 등록한 뒤 다시 실행하세요. (${dataDir})`);
  }

  const apiKeys = collectApiKeys({ cliKey: args.key, settings });
  if (!apiKeys.length) {
    throw new Error('Riot API 키를 찾지 못했습니다. --key, RIOT_API_KEY 환경변수, settings.json 중 하나에 넣어 주세요.');
  }

  return {
    dataDir,
    puuid,
    apiKeys,
    summoner: settings.summoner_name && settings.tag_line
      ? `${settings.summoner_name}#${settings.tag_line}`
      : '(알 수 없음)',
    archiveFile: path.join(dataDir, 'arena_archive.jsonl'),
    stateFile: path.join(dataDir, 'arena_archive.state.json'),
    logFile: path.join(dataDir, 'collector.log'),
  };
}

module.exports = { loadConfig, resolveDataDir, readJSON };
