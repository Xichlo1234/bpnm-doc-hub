# Windows PowerShell 5.1. Per-user SGII launcher for an existing offline kit.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$RecoveryFolder,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$Node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$Kit = Join-Path $env:LOCALAPPDATA 'DocHub-Verify-document-manage'
$App = Join-Path $env:LOCALAPPDATA 'DocHub-SGII-LocalRecovery'
$Source = Join-Path $PSScriptRoot 'open-local-recovery.mjs'
$Target = Join-Path $App 'open-local-recovery.mjs'
$Scheme = 'HKCU:\Software\Classes\sgii-recovery'
$UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$SystemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$env:NODE_OPTIONS = ''
$env:NODE_PATH = ''

function Assert-PrivateRecoveryDirectory([string]$Path) {
  $item = Get-Item -LiteralPath $Path
  if (!$item.PSIsContainer -or $item.FullName -cne $Path -or
    ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Use the original directory.' }
  $acl = $item.GetAccessControl()
  $rules = $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
  if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 2 -or
    @($rules | Where-Object { $_.IdentityReference.Value -notin @($UserSid.Value,$SystemSid.Value) }).Count) {
    throw 'Recovery directory must be private to this user and SYSTEM.'
  }
}
if ($RecoveryFolder -cnotmatch '^D:\\KhoiPhuc-SGII-\d{8}-\d{6}$') { throw 'Expected an SGII recovery folder on D.' }
Assert-PrivateRecoveryDirectory $RecoveryFolder
Assert-PrivateRecoveryDirectory $Kit
$config = Get-Content -LiteralPath (Join-Path $Kit 'verifier.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($config.tenant -cne 'document-manage') { throw 'Wrong tenant.' }
foreach ($kind in @('cipher','signature')) {
  $key = Get-Item -LiteralPath (Join-Path $config.keys "document-manage.$kind.hex")
  if ($key.PSIsContainer -or ($key.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid key file.' }
}
$index = Get-Content -LiteralPath (Join-Path $RecoveryFolder 'Bien-ban\SHA256.txt') -Encoding UTF8
foreach ($name in @('Khoi-phuc-SGII.mjs','1-Tu-o-D.cmd','2-Tu-Google-Drive.cmd')) {
  $file = Get-Item -LiteralPath (Join-Path $RecoveryFolder $name)
  $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $index -cnotcontains "$hash  $name") { throw 'Local file mismatch.' }
  if ($name -ceq 'Khoi-phuc-SGII.mjs') { $digest = $hash }
}
if ((Test-Path -LiteralPath $App) -or (Test-Path -LiteralPath $Scheme) -or
    (Test-Path -LiteralPath 'Registry::HKEY_CLASSES_ROOT\sgii-recovery')) { throw 'Existing installation or protocol. Refusing to overwrite.' }
if ([version](& $Node -p 'process.versions.node') -lt [version]'24.14.0') { throw 'Use Node.js 24.14+.' }
& $Node --check $Source
if ($LASTEXITCODE) { throw 'Invalid handler.' }
if ($CheckOnly) { Write-Output 'SGII launcher preflight passed. No changes made.'; return }

$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true,$false)
foreach ($sid in @($UserSid,$SystemSid)) {
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
}
[void][IO.Directory]::CreateDirectory($App,$acl)
Assert-PrivateRecoveryDirectory $App
if (@(Get-ChildItem -LiteralPath $App -Force).Count -ne 0) { throw 'Expected an empty installation directory.' }
[void](New-Item -ItemType Directory -Path (Join-Path $App 'opened'))
[IO.File]::Copy($Source,$Target,$false)
if ((Get-FileHash -LiteralPath $Source).Hash -cne (Get-FileHash -LiteralPath $Target).Hash) { throw 'Installed handler mismatch.' }
@{folder=$RecoveryFolder;digest=$digest} | ConvertTo-Json |
  Set-Content -LiteralPath (Join-Path $App 'installation.json') -Encoding UTF8

# Send URI directly to a fixed executable after the end-of-options marker.
# No cmd.exe / PowerShell interpolation, no network service, no new task.
$Command = '"'+$Node+'" -- "'+$Target+'" "%1"'
[void](New-Item -Path $Scheme -Value 'URL:SGII Local Recovery')
[void](New-ItemProperty -LiteralPath $Scheme -Name 'URL Protocol' -Value '' -PropertyType String)
$path = $Scheme
foreach ($part in @('shell','open','command')) {
  $path = Join-Path $path $part
  [void](New-Item -Path $path)
}
Set-Item -LiteralPath $path -Value $Command
if ((Get-Item -LiteralPath $path).GetValue('') -cne $Command) { throw 'Registration failed.' }
Write-Output 'Registered sgii-recovery for the current Windows user.'
