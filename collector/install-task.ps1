<#
.SYNOPSIS
  ArenaLog 아레나 매치 수집기를 Windows 작업 스케줄러에 등록/해제합니다.

.DESCRIPTION
  지정한 간격마다 collector/collect.js 를 증분 모드로 실행합니다.
  앱이 꺼져 있어도 동작하며, 로그인한 사용자 계정으로 실행됩니다.

.EXAMPLE
  # 6시간마다 수집 (기본)
  powershell -ExecutionPolicy Bypass -File collector\install-task.ps1

.EXAMPLE
  # 3시간마다, 작업 이름 지정
  powershell -ExecutionPolicy Bypass -File collector\install-task.ps1 -IntervalHours 3

.EXAMPLE
  # 등록 해제
  powershell -ExecutionPolicy Bypass -File collector\install-task.ps1 -Unregister
#>
[CmdletBinding()]
param(
    [int]$IntervalHours = 6,
    [string]$TaskName = 'ArenaLog Collector',
    [switch]$Unregister,
    [switch]$Full
)

$ErrorActionPreference = 'Stop'

if ($Unregister) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "등록 해제 완료: $TaskName"
    } else {
        Write-Host "등록된 작업이 없습니다: $TaskName"
    }
    return
}

# ── 경로 확인 ──────────────────────────────────────────────────────────────
$repoRoot = Split-Path -Parent $PSScriptRoot
$script   = Join-Path $PSScriptRoot 'collect.js'

if (-not (Test-Path $script)) {
    throw "collect.js 를 찾을 수 없습니다: $script"
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
    throw 'node 를 PATH 에서 찾을 수 없습니다. Node.js 설치 후 다시 실행하세요.'
}

if ($IntervalHours -lt 1 -or $IntervalHours -gt 24) {
    throw "IntervalHours 는 1~24 사이여야 합니다 (입력: $IntervalHours)"
}

# ── 작업 정의 ──────────────────────────────────────────────────────────────
$scriptArgs = '"{0}" --quiet' -f $script
if ($Full) { $scriptArgs += ' --full' }

$action = New-ScheduledTaskAction -Execute $node -Argument $scriptArgs -WorkingDirectory $repoRoot

# 로그인 직후 1회 + 이후 IntervalHours 마다 반복
$trigger = New-ScheduledTaskTrigger -AtLogOn
$trigger.Delay = 'PT5M'
$repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) `
    -RepetitionInterval (New-TimeSpan -Hours $IntervalHours) `
    -RepetitionDuration ([TimeSpan]::MaxValue)).Repetition
$trigger.Repetition = $repetition

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Hours 2) `
    -MultipleInstances IgnoreNew

$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "기존 작업을 덮어씁니다: $TaskName"
}

Register-ScheduledTask -TaskName $TaskName `
    -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
    -Description 'ArenaLog: Riot 아레나 매치를 만료 전에 JSONL 아카이브로 수집' | Out-Null

Write-Host ""
Write-Host "등록 완료: $TaskName"
Write-Host "  실행     : $node $scriptArgs"
Write-Host "  주기     : $IntervalHours 시간마다 (로그온 5분 후 최초 실행)"
Write-Host "  로그     : $env:APPDATA\arenolog\collector.log"
Write-Host ""
Write-Host "지금 바로 한 번 실행:  Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "등록 해제           :  powershell -ExecutionPolicy Bypass -File collector\install-task.ps1 -Unregister"
Write-Host ""
Write-Host "주의: 개발용 API 키(RGAPI-)는 24시간마다 만료됩니다."
Write-Host "      만료되면 수집이 조용히 실패하고 collector.log 에 기록됩니다(종료 코드 2)."
