# ArenaLog 수집기

Riot 이 매치 데이터를 만료시키기 전에 내 아레나 매치를 긁어 **영구 보관**하는 스탠드얼론 CLI.
Electron 앱과 독립적으로 동작하며, 앱이 꺼져 있어도 작업 스케줄러가 주기 실행합니다.

## 왜 필요한가

`match-v5` 의 `count` 는 **요청당** 상한 100일 뿐이고, `start` 오프셋으로 계속 페이징할 수 있습니다.
진짜 한계는 **Riot 의 매치 데이터 보존 기간**이고, 이건 계정별이 아니라 매치 단위(전역)라서
같이 플레이한 사람의 히스토리를 타고 들어가도 더 과거로는 못 갑니다.
만료되기 전에 로컬에 쌓아 두는 것만이 유일한 방법입니다.

## 사용법

```bash
node collector/collect.js            # 증분 수집 (신규만) — 스케줄 실행용
node collector/collect.js --full     # 전체 백필 (큐별로 끝까지 페이징)
node collector/collect.js --stats    # 아카이브 현황만 출력
node collector/collect.js --help     # 전체 옵션
```

`npm run collect` / `npm run collect:full` / `npm run collect:stats` 로도 실행됩니다.

### 주요 옵션

| 옵션 | 설명 |
|---|---|
| `--full` | 큐별로 빈 페이지가 나올 때까지 페이징. 최초 1회 권장 |
| `--max-pages N` | 큐당 최대 페이지 수 (기본 50 = 5000매치) |
| `--no-seed` | `match_cache.json` 에서 초기 시드를 가져오지 않음 |
| `--dry-run` | API 는 호출하되 파일에 쓰지 않음 |
| `--data-dir PATH` | ArenaLog 데이터 폴더 직접 지정 |
| `--key KEY` | Riot API 키 직접 지정 |
| `--quiet` | 콘솔 로그 최소화 (파일 로그는 그대로) |

## 스케줄 등록

```powershell
# 6시간마다 수집
powershell -ExecutionPolicy Bypass -File collector\install-task.ps1

# 3시간마다
powershell -ExecutionPolicy Bypass -File collector\install-task.ps1 -IntervalHours 3

# 해제
powershell -ExecutionPolicy Bypass -File collector\install-task.ps1 -Unregister
```

로그온 5분 뒤 최초 실행되고, 이후 지정한 간격마다 반복합니다.

## 저장 위치

앱의 `userData` 폴더(`%APPDATA%\arenolog` 또는 `%APPDATA%\ArenaLog`)에 만들어집니다.

| 파일 | 내용 |
|---|---|
| `arena_archive.jsonl` | 매치 1건 = 1줄. 영구 누적, 상한 없음 |
| `arena_archive.state.json` | 마지막 실행 결과 요약 |
| `collector.log` | 실행 로그 (2MB 초과 시 `.1` 로 로테이션) |

`match_cache.json`(앱이 쓰는 200개 상한 캐시)과는 **별개 파일**이라 서로 간섭하지 않습니다.

### 레코드 구조

매치 상세 원본(약 137KB)에서 앱이 실제로 쓰는 필드만 남깁니다(약 8KB, **17배 축소**).
`renderer/app.js` 가 기대하는 `{ metadata, info.participants[] }` 구조를 그대로 유지하므로
아카이브 레코드를 앱의 기존 렌더링 경로에 그대로 넣을 수 있습니다.

보관 필드: `queueId`, `gameCreation`, `gameEndTimestamp`, `gameDuration`, `gameVersion`,
참가자별 `puuid` / `riotIdGameName` / `championName` / `championId` / `placement` /
`playerSubteamId` / `subteamPlacement` / KDA / `item0~6` / `playerAugment1~6`.

## API 키

탐색 순서: `--key` → `RIOT_API_KEY` 환경변수(또는 저장소 루트 `.env`) → `settings.json`.
앞의 키가 401/403 이면 다음 후보로 자동 전환합니다.

> **개발용 키(`RGAPI-`)는 24시간마다 만료됩니다.**
> 무인 스케줄 실행 중 만료되면 수집이 실패하고(`종료 코드 2`) `collector.log` 에 기록됩니다.
> 매일 키를 갱신하거나 프로덕션 키를 발급받아야 무인 운영이 가능합니다.

## Rate Limit

개발용 키 기준 20req/1초 · 100req/2분에 맞춰 슬라이딩 윈도우로 **18 / 95** 로 제한합니다.
429 를 받으면 `Retry-After` 만큼 대기 후 재시도하며, 5xx·타임아웃은 지수 백오프로 최대 4회 재시도합니다.

신규 매치 1건당 요청 1회이므로 **100건 수집에 약 2분**이 걸립니다.

## 알아둘 것

- 첫 실행 시 `match_cache.json` 에 이미 있는 아레나 매치를 **API 호출 없이** 아카이브로 옮깁니다.
- 25건마다 디스크에 flush 하므로 중간에 죽어도 다음 실행이 이어서 받습니다.
- 참가자 16명 전원의 `puuid` 와 라이엇 ID가 저장됩니다. 로컬 파일이지만
  Riot 개발자 정책상 PUUID 는 외부 노출 금지 대상이니 아카이브를 공유하지 마세요.
