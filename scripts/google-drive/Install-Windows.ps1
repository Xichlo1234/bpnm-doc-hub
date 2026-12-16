# Install under the current account only. Do not store any backup key on this PC.
[CmdletBinding()]
param(
    [string]$Root = 'D:\SaoLuuDocHub',
    [string]$SgiiDrive = 'G:\My Drive\BACKUP SGII DOC HUB',
    [string]$BpnmDrive = 'G:\My Drive\BACKUP BPNM DOC HUB',
    [string]$Node = (Get-Command node.exe -CommandType Application).Source
)
$ErrorActionPreference = 'Stop'
$task = 'DocHub-Source-Releases'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$tools = Join-Path $env:LOCALAPPDATA 'DocHubSource'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) ($task + '.lnk')
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$git = (Get-Command git.exe -CommandType Application).Source
$origin = & $git -C $repo remote get-url origin
if ($LASTEXITCODE -ne 0 -or $origin -notmatch '^https://github\.com/Xichlo1234/bpnm-doc-hub(\.git)?$') { throw 'Check the repository origin.' }
if (-not [System.IO.Path]::IsPathRooted($Root) -or -not (Test-Path -LiteralPath $Node -PathType Leaf)) { throw 'Check Node and the backup path.' }
if ([version](& $Node -p 'process.versions.node') -lt [version]'22.13.0') { throw 'Use Node 22.13 or newer.' }
if ((Test-Path -LiteralPath $tools) -or (Test-Path -LiteralPath $startup) -or
    (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)) { throw 'Installation exists. Review the current configuration first.' }
foreach ($dir in @($Root,(Join-Path $Root 'SGII'),(Join-Path $Root 'BPNM'))) {
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    $info = Get-Item -LiteralPath $dir
    if (-not $info.PSIsContainer -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe output path.' }
}
New-Item -ItemType Directory -Path $tools | Out-Null
foreach ($name in @('windows.mjs','source-archive.mjs')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $tools
}
@{root=$Root;repo=$repo;git=$git;drive=@{'document-manage'=$SgiiDrive;bpnm=$BpnmDrive}} |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $tools 'settings.json') -Encoding UTF8
$argument = '"' + (Join-Path $tools 'windows.mjs') + '"'
$description = 'Doc Hub - check the release and copy only new source versions for SGII and BPNM.'
try {
    $action = New-ScheduledTaskAction -Execute $Node -Argument $argument -WorkingDirectory $tools
    $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $user),(New-ScheduledTaskTrigger -Daily -At '18:00'))
    $options = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $task -Action $action -Trigger $triggers -Settings $options -Principal $principal -Description $description | Out-Null
    Write-Output 'Installed for sign-in and a daily version check.'
} catch {
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { throw }
    # Standard user-only Startup shortcut on PCs without Task Scheduler rights.
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($startup)
    $shortcut.TargetPath = $Node
    $shortcut.Arguments = $argument
    $shortcut.WorkingDirectory = $tools
    $shortcut.Description = $description
    $shortcut.WindowStyle = 7
    $shortcut.Save()
    Write-Output 'Task Scheduler unavailable. Installed for sign-in only in Startup.'
}
Write-Output $tools
