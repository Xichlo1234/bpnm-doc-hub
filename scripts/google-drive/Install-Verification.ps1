# Run with Windows PowerShell 5.1 as the user who owns Drive for desktop.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('document-manage','bpnm')][string]$Tenant,
    [Parameter(Mandatory)][string]$Drive,
    [Parameter(Mandatory)][string]$Keys,
    [Parameter(Mandatory)][string]$Work,
    [string]$Node = (Get-Command node.exe -CommandType Application).Source,
    [switch]$PrepareOnly
)
$ErrorActionPreference = 'Stop'
$task = "DocHub-Verify-$Tenant"
$tools = Join-Path $env:LOCALAPPDATA $task
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$system = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$env:NODE_OPTIONS = ''
$env:NODE_PATH = ''
if ((Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) -or
    (Test-Path -LiteralPath $tools) -or (Test-Path -LiteralPath $Work)) { throw 'Task or path already exists. Refusing to overwrite.' }
if ([version](& $Node -p 'process.versions.node') -lt [version]'24.14.0') { throw 'Use Node.js 24.14+.' }
if ($Work -notmatch '^[A-Za-z]:\\[a-zA-Z0-9_-]+$') { throw 'Choose a new top-level folder outside cloud sync.' }
$disk = [System.IO.DriveInfo]::new([IO.Path]::GetPathRoot($Work))
if ($disk.DriveType -ne 'Fixed' -or $disk.DriveFormat -ne 'NTFS') { throw 'Choose a fixed NTFS disk.' }
foreach ($path in @($Drive,$Keys)) {
    $folder = Get-Item -LiteralPath $path
    if (!$folder.PSIsContainer -or $folder.FullName -cne $path -or
        ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Use a real absolute path.' }
}
foreach ($kind in @('signature','cipher')) {
    $key = Get-Item -LiteralPath (Join-Path $Keys "$Tenant.$kind.hex")
    if ($key.PSIsContainer -or ($key.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid key file.' }
}
function New-PrivateVerifierFolder([string]$Path) {
    $acl = [System.Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($id in @($user.User,$system)) {
        $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
    }
    $dir = [System.IO.Directory]::CreateDirectory($Path,$acl)
    $current = $dir.GetAccessControl()
    $rules = $current.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])
    if (!$current.AreAccessRulesProtected -or $rules.Count -ne 2 -or $dir.GetFileSystemInfos().Count -or
        ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        @($rules | Where-Object {$_.IdentityReference.Value -notin @($user.User.Value,$system.Value)}).Count) { throw 'Unexpected work directory.' }
}
New-PrivateVerifierFolder $Work
New-PrivateVerifierFolder $tools
# Install only the verifier and its static dependencies. Never load code from a
# changing checkout, synced Drive, restored database or uploads at runtime.
$files = @('scripts/google-drive/auto-verify.mjs','scripts/google-drive/restore.mjs','scripts/google-drive/latest-recovery.mjs',
    'scripts/backup/archive.mjs','scripts/backup/snapshot.mjs','scripts/lib/tenant.mjs',
    'scripts/lib/preflight-core.mjs','scripts/preflight.mjs','src/server/utils/partnerCodes.mjs','wrangler.jsonc')
foreach ($schema in Get-ChildItem -LiteralPath (Join-Path $repo 'migrations') -File -Filter '*.sql') {
    $files += 'migrations/' + $schema.Name
}
foreach ($file in $files) {
    $src = Join-Path $repo $file
    $dest = Join-Path $tools $file
    [void][System.IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
    [IO.File]::Copy($src,$dest,$false)
    if ((Get-FileHash -LiteralPath $src).Hash -ne (Get-FileHash -LiteralPath $dest).Hash) { throw 'Installed file mismatch.' }
}
@{tenant=$Tenant;drive=$Drive;keys=$Keys;base=$Work} | ConvertTo-Json |
    Set-Content -LiteralPath (Join-Path $tools 'verifier.json') -Encoding UTF8
$entry = Join-Path $tools 'scripts\google-drive\auto-verify.mjs'
& $Node --check $entry
if ($LASTEXITCODE) { throw 'Invalid verifier.' }
if ($PrepareOnly) { Write-Output 'Prepared without registration or activation.'; return }
$start = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(2)) -RepetitionInterval (New-TimeSpan -Minutes 5)
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user.Name
$options = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
$principal = New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Limited
$launcher = Join-Path $tools 'Check.ps1'
@(
    '$ErrorActionPreference = "Stop"'
    '$env:NODE_OPTIONS = ""'
    '$env:NODE_PATH = ""'
    '$env:NODE_NO_WARNINGS = "1"'
    ('& ''' + $Node.Replace("'","''") + ''' (Join-Path $PSScriptRoot ''scripts\google-drive\auto-verify.mjs'')')
    'exit $LASTEXITCODE'
) | Set-Content -LiteralPath $launcher -Encoding UTF8
$action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument ('-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $launcher + '"') -WorkingDirectory $tools
Register-ScheduledTask -TaskName $task -Action $action -Trigger @($start,$logon) -Principal $principal -Settings $options -Description 'Verify completed Drive data backups in temporary local storage. Keep signed receipts only.' | Out-Null
& $Node $entry --activate
if ($LASTEXITCODE) {
    Disable-ScheduledTask -TaskName $task | Out-Null
    throw 'Pairing not confirmed. Task disabled. Fix connectivity or paths and retry activation.'
}
Start-ScheduledTask -TaskName $task
Write-Output "Installed $task"
