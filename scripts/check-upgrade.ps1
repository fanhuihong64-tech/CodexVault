# Run the installer handoff against a hidden test process, never the live app.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
$portable = Join-Path $root "dist\CodexVault-Tauri-Portable-$version-x64.exe"
$compiler = Join-Path $env:LOCALAPPDATA 'tauri\NSIS\makensis.exe'
$fixture = 'UpdateTrial-' + [guid]::NewGuid().ToString('N')
$trial = Join-Path $root "artifacts\$fixture"
New-Item -ItemType Directory -Path $trial | Out-Null
$source = Join-Path $trial 'Old.cs'
$program = Join-Path $trial 'codex-vault.exe'
$script = Join-Path $trial 'trial.nsi'
$setup = Join-Path $trial 'test-install.exe'
$code = @"
using System;
using System.Threading;
using System.Windows.Forms;
using System.Diagnostics;
using System.IO;
class Old : Form {
    [STAThread] static void Main(string[] args) {
        using(var mutex = new Mutex(false, @"Local\$fixture.SingleInstance")) {
            var form = new Old();
            form.ShowInTaskbar=false;
            form.Opacity=0;
            form.FormClosing += (s,e) => {
                if(e.CloseReason==CloseReason.UserClosing && args[0]=="legacy")e.Cancel=true;
            };
            var clock = new System.Windows.Forms.Timer();
            int n=0;
            clock.Interval=150;
            clock.Tick += (s,e) => {
                if (++n==1)File.WriteAllText(args[1],"ready");
                if (n>270) Application.Exit();
                if(args[0]=="legacy")return;
                EventWaitHandle ev;
                if(EventWaitHandle.TryOpenExisting(@"Local\CodexVault.Upgrade."+Process.GetCurrentProcess().Id,out ev)){
                    ev.Dispose();
                    Application.Exit();
                }
            };
            clock.Start();
            Application.Run(form);
        }
    }
}
"@
Set-Content -LiteralPath $source -Value $code -Encoding UTF8
$template=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'src-tauri\windows\installer.nsi')
$begin=$template.IndexOf('  upgrade_retry:')
$end=$template.IndexOf('  WriteUninstaller')
if ($begin -lt 0 -or $end -le $begin) {throw 'Installer handoff not found'}
$block=$template.Substring($begin,$end-$begin)
$body=@'
Unicode true
RequestExecutionLevel user
SilentInstall silent
!include LogicLib.nsh
!include WordFunc.nsh
!define PRODUCTNAME "__TRIAL__"
!define EXE "codex-vault.exe"
Var PreviousVersion
Var Upgrade
Var Stage
LangString WaitingForExit 1033 "Waiting"
LangString CloseFirst 1033 "Busy"
OutFile "test-install.exe"
Section
  StrCpy $Upgrade 1
  StrCpy $PreviousVersion "__VERSION__"
  StrCpy $INSTDIR "$EXEDIR"
  SetOutPath "$INSTDIR"
  GetTempFileName $Stage "$INSTDIR"
  File "/oname=$Stage" "__PORTABLE__"
__HANDOFF__
  SetErrorLevel 0
  Quit
  failed:
  SetErrorLevel 12
SectionEnd
'@
foreach($mode in @('legacy','cooperative')) {
    $previous = if($mode -eq 'legacy'){'2.7.0'}else{'2.8.0'}
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe "/out:$program" $source
    if ($LASTEXITCODE) {throw 'Fixture compilation failed'}
    $nsi=$body.Replace('__HANDOFF__',$block).Replace('__VERSION__',$previous).Replace('__TRIAL__',$fixture).Replace('__PORTABLE__',$portable)
    Set-Content -Encoding UTF8 -LiteralPath $script -Value $nsi
    & $compiler /V2 $script
    if ($LASTEXITCODE) {throw 'NSIS test build failed'}
    $ready=Join-Path $trial "$mode.ready"
    $old=Start-Process -FilePath $program -ArgumentList @($mode,('"' + $ready + '"')) -WorkingDirectory $trial -WindowStyle Hidden -PassThru
    for($i=0;$i -lt 50 -and !(Test-Path -LiteralPath $ready);$i++){Start-Sleep -Milliseconds 100}
    if(!(Test-Path -LiteralPath $ready)){throw 'Mock process not ready'}
    $saved=$env:APPDATA
    try {
        $env:APPDATA=$trial
        $result=Start-Process -FilePath $setup -WorkingDirectory $trial -WindowStyle Hidden -Wait -PassThru
    }finally{$env:APPDATA=$saved}
    if($result.ExitCode -ne 0 -or !$old.WaitForExit(3000)){throw "$mode handoff failed, exit $($result.ExitCode)"}
    if((Get-FileHash -LiteralPath $program).Hash -ne (Get-FileHash -LiteralPath $portable).Hash){throw 'Unexpected replacement bytes'}
    Write-Output "$mode automatic exit and full replacement passed"
}
