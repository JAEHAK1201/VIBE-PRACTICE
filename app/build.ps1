# 독하닭 키우기 무설치 앱 만들기
# 실행: PowerShell에서  powershell -ExecutionPolicy Bypass -File app\build.ps1
# 결과: app\dist\독하닭 키우기\  폴더 (이 폴더를 통째로 복사해서 쓰면 돼요)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $here 'dist\독하닭 키우기'
New-Item -ItemType Directory -Force $out | Out-Null

$csc = Get-ChildItem "$env:WINDIR\Microsoft.NET\Framework64\v4*\csc.exe" | Select-Object -Last 1
if (-not $csc) { throw 'C# 컴파일러(csc.exe)를 찾지 못했어요.' }

& $csc.FullName /nologo /codepage:65001 /optimize+ /target:winexe `
  "/out:$out\독하닭 키우기.exe" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll `
  "/resource:$(Join-Path $here 'src\egg.png'),egg.png" `
  (Join-Path $here 'src\Launcher.cs')
if ($LASTEXITCODE -ne 0) { throw '빌드 실패' }

Copy-Item (Join-Path $here '..\index.html') (Join-Path $out 'index.html') -Force
Copy-Item (Join-Path $here 'README.txt') (Join-Path $out '사용법.txt') -Force
Write-Host "완성: $out"
