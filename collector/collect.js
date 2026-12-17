#!/usr/bin/env node
'use strict';
/**
 * ArenaLog 아레나 매치 수집기 (스탠드얼론 CLI)
 *
 * Riot 의 match-v5 는 요청당 100개가 상한일 뿐 start 오프셋으로 계속 페이징할 수 있다.
 * 이 스크립트는 큐별로 끝까지 페이징해 내 아레나 매치를 JSONL 아카이브에 영구 보관한다.
 * Riot 이 매치 데이터를 만료시키기 전에 긁어 두는 것이 목적이므로 주기 실행을 전제로 한다.
 *
 *   node collector/collect.js            # 증분 수집 (신규만)
 *   node collector/collect.js --full     # 전체 백필 (끝까지 페이징)
 *   node collector/collect.js --stats    # 아카이브 현황만 출력
 */
const fs = require('fs');
const path = require('path');

const { loadConfig } = require('./lib/config');
const { RiotClient, RateLimiter, AuthError, ARENA_QUEUES } = require('./lib/riot');
const archive = require('./lib/archive');

const PAGE_SIZE = 100;
const FLUSH_EVERY = 25;
const LOG_MAX_BYTES = 2 * 1024 * 1024;

// ── CLI ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = { full: false, maxPages: 50, seed: true, dryRun: false, stats: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '--full':      args.full = true; break;
      case '--stats':     args.stats = true; break;
      case '--no-seed':   args.seed = false; break;
      case '--dry-run':   args.dryRun = true; break;
      case '--quiet':     args.quiet = true; break;
      case '--max-pages': args.maxPages = Math.max(1, parseInt(next(), 10) || 50); break;
      case '--data-dir':  args.dataDir = next(); break;
      case '--key':       args.key = next(); break;
      case '--puuid':     args.puuid = next(); break;
      case '-h':
      case '--help':      args.help = true; break;
      default:
        if (a.startsWith('-')) throw new Error('알 수 없는 옵션: ' + a);
    }
  }
  return args;
}

const HELP = [
  'ArenaLog 아레나 매치 수집기',
  '',
  '사용법: node collector/collect.js [옵션]',
  '',
  '  --full            큐별로 끝까지 페이징해 전체 백필 (최초 1회 권장)',
  '  --max-pages N     큐당 최대 페이지 수 (기본 50 = 5000매치)',
  '  --no-seed         match_cache.json 에서 초기 시드 가져오지 않음',
  '  --stats           수집하지 않고 아카이브 현황만 출력',
  '  --dry-run         API 는 호출하되 파일에 쓰지 않음',
  '  --data-dir PATH   ArenaLog 데이터 폴더 직접 지정',
  '  --key KEY         Riot API 키 직접 지정',
  '  --puuid PUUID     대상 puuid 직접 지정',
  '  --quiet           진행 로그 최소화 (파일 로그는 그대로)',
  '',
  '키 탐색 순서: --key > RIOT_API_KEY 환경변수/.env > settings.json',
  '개발용 키(RGAPI-)는 24시간마다 만료되므로 무인 실행 시 갱신이 필요합니다.',
].join('\n');

// ── 로깅 ───────────────────────────────────────────────────────────────────
function createLogger(logFile, quiet) {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > LOG_MAX_BYTES) {
      fs.renameSync(logFile, logFile + '.1');
    }
  } catch { /* 로테이션 실패는 치명적이지 않음 */ }

  return function log(msg, { force = false } = {}) {
    const line = '[' + new Date().toISOString() + '] ' + msg;
    if (!quiet || force) console.log(msg);
    try { fs.appendFileSync(logFile, line + '\n', 'utf8'); } catch { /* 무시 */ }
  };
}

const fmtDate = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : '-');

function printStats(log, s) {
  log('  아카이브 총 ' + s.count + '건', { force: true });
  if (s.count) {
    log('  기간: ' + fmtDate(s.oldest) + ' ~ ' + fmtDate(s.newest), { force: true });
    const queues = Object.entries(s.byQueue)
      .sort((a, b) => b[1] - a[1])
      .map(([q, n]) => q + ':' + n)
      .join('  ');
    log('  큐별: ' + queues, { force: true });
  }
}

// ── 키 선택 ────────────────────────────────────────────────────────────────
async function pickClient(apiKeys, limiter, log) {
  for (const { key, source } of apiKeys) {
    const client = new RiotClient(key, { limiter, log });
    if (await client.checkKey()) {
      log('API 키: ' + source + ' (...' + key.slice(-4) + ') 유효');
      return client;
    }
    log('API 키: ' + source + ' (...' + key.slice(-4) + ') 만료/무효 - 다음 후보로');
  }
  return null;
}

// ── 매치 ID 수집 ───────────────────────────────────────────────────────────
async function collectMatchIds(client, puuid, index, { full, maxPages }, log) {
  const candidates = new Set();

  for (const queue of ARENA_QUEUES) {
    let start = 0;
    let page = 0;
    let queueNew = 0;

    for (; page < maxPages; page++) {
      const ids = await client.getMatchIds(puuid, { queue, start, count: PAGE_SIZE });
      if (!ids.length) {
        log('  큐 ' + queue + ': start=' + start + ' 에서 빈 페이지 - 여기가 이 계정의 바닥');
        break;
      }

      const fresh = ids.filter((id) => !index.has(id) && !candidates.has(id));
      fresh.forEach((id) => candidates.add(id));
      queueNew += fresh.length;

      // 증분 모드: 신규가 하나도 없는 페이지를 만나면 그 뒤는 이미 다 가지고 있다.
      if (!full && fresh.length === 0) {
        log('  큐 ' + queue + ': start=' + start + ' 부터 전부 보유 중 - 중단');
        break;
      }
      if (ids.length < PAGE_SIZE) {
        log('  큐 ' + queue + ': start=' + start + ' 에서 마지막 페이지(' + ids.length + '건)');
        break;
      }
      start += PAGE_SIZE;
    }

    if (page >= maxPages) {
      log('  큐 ' + queue + ': --max-pages(' + maxPages + ') 도달 - 더 남았을 수 있음');
    }
    if (queueNew) log('  큐 ' + queue + ': 신규 ' + queueNew + '건');
  }

  return [...candidates];
}

// ── 메인 ───────────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return 0; }

  const cfg = loadConfig(args);
  const log = createLogger(cfg.logFile, args.quiet);
  const startedAt = Date.now();

  log('-'.repeat(60));
  log('수집 시작 - ' + cfg.summoner + ' | ' + (args.full ? '전체 백필' : '증분') + (args.dryRun ? ' | dry-run' : ''));
  log('데이터 폴더: ' + cfg.dataDir);

  const index = await archive.loadIndex(cfg.archiveFile);
  log('기존 아카이브: ' + index.size + '건');

  if (args.stats) {
    printStats(log, await archive.stats(cfg.archiveFile));
    return 0;
  }

  const pending = [];
  const flush = () => {
    if (!pending.length) return;
    if (!args.dryRun) archive.append(cfg.archiveFile, pending);
    pending.length = 0;
  };

  // 1) match_cache.json 에서 공짜 시드 (API 호출 0회)
  let seeded = 0;
  if (args.seed) {
    const cacheFile = path.join(cfg.dataDir, 'match_cache.json');
    for (const rec of archive.seedFromMatchCache(cacheFile)) {
      if (index.has(rec.metadata.matchId)) continue;
      index.add(rec.metadata.matchId);
      pending.push(rec);
      seeded++;
    }
    flush();
    if (seeded) log('match_cache.json 에서 ' + seeded + '건 시드 (API 호출 없음)');
  }

  // 2) 키 검증
  const limiter = new RateLimiter();
  const client = await pickClient(cfg.apiKeys, limiter, log);
  if (!client) {
    log('사용 가능한 API 키가 없습니다. 개발용 키라면 24시간 만료됐을 가능성이 높습니다.', { force: true });
    return 2;
  }

  // 3) 매치 ID 페이징
  log('매치 ID 조회 중...');
  const newIds = await collectMatchIds(client, cfg.puuid, index, args, log);
  log('신규 매치 ID ' + newIds.length + '건');

  // 4) 상세 수집
  let fetched = 0;
  let skipped = 0;
  process.on('SIGINT', () => { flush(); process.exit(130); });

  try {
    for (let i = 0; i < newIds.length; i++) {
      const id = newIds[i];
      const detail = await client.getMatchDetail(id);
      if (!detail || !archive.isArena(detail)) { skipped++; continue; }

      const rec = archive.slim(detail);
      if (!rec) { skipped++; continue; }

      index.add(id);
      pending.push(rec);
      fetched++;

      if (pending.length >= FLUSH_EVERY) {
        flush();
        log('  진행 ' + (i + 1) + '/' + newIds.length + ' (' + Math.round(((i + 1) / newIds.length) * 100) + '%)');
      }
    }
  } finally {
    flush();
  }

  // 5) 요약 + 상태 저장
  const s = await archive.stats(cfg.archiveFile);
  const elapsed = Math.round((Date.now() - startedAt) / 1000);

  log('완료 - 신규 ' + fetched + '건'
    + (seeded ? ' (+시드 ' + seeded + '건)' : '')
    + (skipped ? ', 건너뜀 ' + skipped + '건' : ''), { force: true });
  log('  API 요청 ' + client.requestCount + '회 · ' + elapsed + '초', { force: true });
  printStats(log, s);
  log('  아카이브: ' + cfg.archiveFile, { force: true });

  if (!args.dryRun) {
    fs.writeFileSync(cfg.stateFile, JSON.stringify({
      last_run_at: new Date().toISOString(),
      mode: args.full ? 'full' : 'incremental',
      total: s.count,
      oldest: s.oldest ? new Date(s.oldest).toISOString() : null,
      newest: s.newest ? new Date(s.newest).toISOString() : null,
      by_queue: s.byQueue,
      last_run_new: fetched,
      last_run_requests: client.requestCount,
    }, null, 2), 'utf8');
  }

  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('오류: ' + err.message);
    if (process.env.DEBUG) console.error(err.stack);
    process.exit(err instanceof AuthError ? 2 : 1);
  });
