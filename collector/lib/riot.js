'use strict';
const axios = require('axios');

const ACCOUNT_HOST = 'https://asia.api.riotgames.com';
const STATUS_HOST  = 'https://kr.api.riotgames.com';

// 1700: Arena / 1710: Arena 16인 로비 / 1740: Bravery Arena / 1750: Arena 3x6
const ARENA_QUEUES = [1700, 1710, 1740, 1750];

const MATCH_ID_RE = /^[A-Z0-9_]{1,32}$/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class AuthError extends Error {
  constructor(status) {
    super(status === 401 ? 'API 키가 유효하지 않습니다 (401)' : 'API 키가 만료됐거나 권한이 없습니다 (403)');
    this.name = 'AuthError';
    this.status = status;
  }
}

/**
 * 슬라이딩 윈도우 레이트 리미터.
 * 개발용 키 기준 20req/1초 · 100req/2분 — 여유를 두고 18 / 95 로 잡는다.
 */
class RateLimiter {
  constructor(windows = [{ max: 18, ms: 1000 }, { max: 95, ms: 120000 }]) {
    this.windows = windows.map((w) => ({ ...w, hits: [] }));
  }

  async take() {
    for (;;) {
      const now = Date.now();
      let wait = 0;
      for (const w of this.windows) {
        while (w.hits.length && now - w.hits[0] >= w.ms) w.hits.shift();
        if (w.hits.length >= w.max) wait = Math.max(wait, w.ms - (now - w.hits[0]) + 25);
      }
      if (!wait) {
        for (const w of this.windows) w.hits.push(now);
        return;
      }
      await sleep(wait);
    }
  }

  /** 429 를 맞았을 때 해당 시간만큼 모든 윈도우를 막는다. */
  block(ms) {
    const until = Date.now() + ms;
    for (const w of this.windows) {
      // 윈도우가 가득 찬 것처럼 만들어 until 까지 통과하지 못하게 한다.
      w.hits = new Array(w.max).fill(until - w.ms);
    }
  }
}

class RiotClient {
  constructor(apiKey, { limiter, log = () => {}, maxRetries = 4 } = {}) {
    this.apiKey = apiKey;
    this.limiter = limiter || new RateLimiter();
    this.log = log;
    this.maxRetries = maxRetries;
    this.requestCount = 0;
  }

  async get(url) {
    for (let attempt = 0; ; attempt++) {
      await this.limiter.take();
      this.requestCount++;
      try {
        const res = await axios.get(url, {
          headers: { 'X-Riot-Token': this.apiKey },
          timeout: 15000,
        });
        return res.data;
      } catch (err) {
        const status = err?.response?.status;

        if (status === 401 || status === 403) throw new AuthError(status);
        if (status === 404) return null;

        if (status === 429) {
          const retryAfter = parseInt(err.response.headers?.['retry-after'], 10);
          const waitMs = (Number.isFinite(retryAfter) ? retryAfter : 10) * 1000 + 500;
          this.log(`  429 Rate Limit — ${Math.round(waitMs / 1000)}초 대기`);
          this.limiter.block(waitMs);
          continue; // 429 는 재시도 횟수에 포함하지 않는다
        }

        const retryable = !status || status >= 500 || err.code === 'ECONNABORTED' || err.code === 'ECONNRESET';
        if (retryable && attempt < this.maxRetries) {
          const backoff = Math.min(1000 * 2 ** attempt, 15000);
          this.log(`  ${status || err.code} — ${backoff}ms 후 재시도 (${attempt + 1}/${this.maxRetries})`);
          await sleep(backoff);
          continue;
        }
        throw err;
      }
    }
  }

  /** 키 유효성 검증. 유효하면 true, 401/403 이면 false. */
  async checkKey() {
    try {
      await this.get(`${STATUS_HOST}/lol/status/v4/platform-data`);
      return true;
    } catch (err) {
      if (err instanceof AuthError) return false;
      throw err;
    }
  }

  /** 특정 큐의 매치 ID 한 페이지. */
  async getMatchIds(puuid, { queue, start = 0, count = 100 }) {
    const url = `${ACCOUNT_HOST}/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids` +
                `?queue=${queue}&start=${start}&count=${count}`;
    const data = await this.get(url);
    return Array.isArray(data) ? data.filter((id) => MATCH_ID_RE.test(id)) : [];
  }

  async getMatchDetail(matchId) {
    if (!MATCH_ID_RE.test(matchId)) throw new Error(`Invalid matchId: ${matchId}`);
    return this.get(`${ACCOUNT_HOST}/lol/match/v5/matches/${matchId}`);
  }
}

module.exports = { RiotClient, RateLimiter, AuthError, ARENA_QUEUES, MATCH_ID_RE, sleep };
