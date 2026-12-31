# API 허브를 Windows 서비스로 등록하고 같은 네트워크의 접속만 허용한다. 관리자 PowerShell에서 실행
#   등록: powershell -ExecutionPolicy Bypass -File scripts\service.ps1
#   제거: powershell -ExecutionPolicy Bypass -File scripts\service.ps1 -Uninstall
param(
  [string]$Nssm = 'C:\nssm\win64\nssm.exe',
  [int]$Port = 8000,
  [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$service = 'api-hub'
$rule = 'api-hub (LocalSubnet)'
$root = Split-Path -Parent $PSScriptRoot

$me = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '관리자 PowerShell에서 실행하세요.' }
if (-not (Test-Path $Nssm)) { throw "nssm을 찾을 수 없습니다: $Nssm. -Nssm으로 경로를 지정하세요." }

function Invoke-Nssm {
  & $Nssm @args | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "nssm $($args[0]) 실패 (종료 코드 $LASTEXITCODE)" }
}

$existing = Get-Service $service -ErrorAction SilentlyContinue
if ($Uninstall) {
  if ($existing) {
    if ($existing.Status -ne 'Stopped') { Stop-Service $service }
    Invoke-Nssm remove $service confirm
  }
  Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Write-Host '서비스와 방화벽 규칙을 제거했습니다. 명세와 등록 정보는 남아 있습니다.'
  return
}

if ($existing) { throw '이미 등록되어 있습니다. 다시 등록하려면 먼저 -Uninstall로 제거하세요.' }
if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) { throw "포트 $Port 를 다른 프로그램이 사용 중입니다. 직접 켜 둔 허브가 있으면 먼저 끄세요." }
$node = (Get-Command node -CommandType Application | Select-Object -First 1).Source

# 시스템 계정(LocalSystem)으로 실행하므로 암호가 필요 없다. 대신 허브가 켜는 서버도 같은 권한으로 실행된다.
# 시스템 계정은 사용자 PATH와 사용자 환경 변수를 읽지 못한다
$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$gitDir = Split-Path -Parent (Get-Command git -CommandType Application | Select-Object -First 1).Source
$nodeDir = Split-Path -Parent $node
$path = (@($nodeDir, $gitDir) + $machinePath.Split(';') | Where-Object { $_ } | Select-Object -Unique) -join ';'
$gradleHome = if ($env:GRADLE_USER_HOME) { $env:GRADLE_USER_HOME } else { Join-Path $env:USERPROFILE '.gradle' }

New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null
$log = Join-Path $root 'data\hub.log'
Invoke-Nssm install $service $node 'src\main.mjs'
try {
  Invoke-Nssm set $service AppDirectory $root
  # PATH처럼 \로 끝나는 값은 명령줄로 넘기면 따옴표가 깨지므로 nssm이 읽는 레지스트리에 직접 쓴다
  New-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$service\Parameters" -Name AppEnvironmentExtra -PropertyType MultiString -Force -Value @("HUB_PORT=$Port", "PATH=$path", "GRADLE_USER_HOME=$gradleHome", "JAVA_HOME=$env:JAVA_HOME") | Out-Null
  Invoke-Nssm set $service AppStdout $log
  Invoke-Nssm set $service AppStderr $log
  Invoke-Nssm set $service AppRotateFiles 1
  Invoke-Nssm set $service AppRotateBytes 10485760
  # 켜져 있는 프로젝트 서버를 끌 시간을 준다
  Invoke-Nssm set $service AppStopMethodConsole 30000
  Invoke-Nssm set $service Start SERVICE_AUTO_START
  Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $rule -Direction Inbound -Action Allow -Protocol TCP -LocalPort @("$Port", '8010-8999') -RemoteAddress LocalSubnet | Out-Null
  Start-Service $service
} catch {
  & $Nssm remove $service confirm | Out-Null
  Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  throw
}

for ($i = 0; $i -lt 20; $i++) {
  try {
    Invoke-RestMethod "http://127.0.0.1:$Port/api/projects" -TimeoutSec 5 | Out-Null
    Write-Host "허브가 실행 중입니다: http://localhost:$Port"
    return
  } catch { Start-Sleep 1 }
}
throw "서비스는 등록했지만 응답이 없습니다. 로그를 확인하세요: $log"
