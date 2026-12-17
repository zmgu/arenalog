'use strict';
const fs = require('fs');
const readline = require('readline');

const ARENA_QUEUE_IDS = new Set([1700, 1710, 1740, 1750]);
const AUGMENT_SLOTS = 6; // playerAugment1 ~ playerAugment6
const ITEM_SLOTS = 7;    // item0 ~ item6

/**
 * 매치 상세 원본(≈137KB)에서 앱이 실제로 쓰는 필드만 남긴다.
 * renderer/app.js 가 기대하는 { metadata, info.participants[] } 구조를 그대로 유지하므로
 * 아카이브 레코드를 앱의 기존 렌더링 경로에 그대로 넣을 수 있다.
 */
function slim(match) {
  const info = match?.info;
  const matchId = match?.metadata?.matchId;
  if (!info || !matchId) return null;

  return {
    metadata: { matchId, dataVersion: match.metadata.dataVersion },
    info: {
      queueId: info.queueId,
      gameCreation: info.gameCreation,
      gameEndTimestamp: info.gameEndTimestamp,
      gameDuration: info.gameDuration,
      gameVersion: info.gameVersion,
      participants: (info.participants || []).map((p) => {
        const o = {
          puuid: p.puuid,
          riotIdGameName: p.riotIdGameName,
          riotIdTagline: p.riotIdTagline,
          championName: p.championName,
          championId: p.championId,
          placement: p.placement,
          playerSubteamId: p.playerSubteamId,
          subteamPlacement: p.subteamPlacement,
          kills: p.kills,
          deaths: p.deaths,
          assists: p.assists,
        };
        for (let i = 0; i < ITEM_SLOTS; i++) {
          if (p[`item${i}`]) o[`item${i}`] = p[`item${i}`];
        }
        for (let i = 1; i <= AUGMENT_SLOTS; i++) {
          if (p[`playerAugment${i}`]) o[`playerAugment${i}`] = p[`playerAugment${i}`];
        }
        return o;
      }),
    },
  };
}

function isArena(match) {
  return ARENA_QUEUE_IDS.has(match?.info?.queueId);
}

/** 아카이브를 스트리밍하며 matchId 집합만 만든다(전체 JSON.parse 회피). */
async function loadIndex(file) {
  const index = new Set();
  if (!fs.existsSync(file)) return index;

  const rl = readline.createInterface({
    input: fs.createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let broken = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    const m = /"matchId"\s*:\s*"([^"]+)"/.exec(line);
    if (m) index.add(m[1]);
    else broken++;
  }
  if (broken) console.warn(`  경고: 아카이브에서 matchId 를 못 읽은 줄 ${broken}개`);
  return index;
}

/** 슬림 레코드를 JSONL 로 이어붙인다. */
function append(file, records) {
  if (!records.length) return;
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

/**
 * 기존 match_cache.json(최대 200개, 원본 통째)에서 아레나 매치를 뽑아 슬림 변환.
 * API 호출 없이 공짜로 아카이브 시드를 만든다.
 */
function seedFromMatchCache(cacheFile) {
  if (!fs.existsSync(cacheFile)) return [];
  let cache;
  try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { return []; }
  const out = [];
  for (const match of Object.values(cache)) {
    if (!isArena(match)) continue;
    const rec = slim(match);
    if (rec) out.push(rec);
  }
  return out;
}

/** 아카이브 전체를 훑어 통계(건수, 최古/最新 타임스탬프)를 낸다. */
async function stats(file) {
  const out = { count: 0, oldest: null, newest: null, byQueue: {} };
  if (!fs.existsSync(file)) return out;

  const rl = readline.createInterface({
    input: fs.createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const ts = rec.info?.gameEndTimestamp || rec.info?.gameCreation || 0;
    out.count++;
    if (ts) {
      if (!out.oldest || ts < out.oldest) out.oldest = ts;
      if (!out.newest || ts > out.newest) out.newest = ts;
    }
    const q = rec.info?.queueId ?? 'unknown';
    out.byQueue[q] = (out.byQueue[q] || 0) + 1;
  }
  return out;
}

module.exports = { slim, isArena, loadIndex, append, seedFromMatchCache, stats, ARENA_QUEUE_IDS };
