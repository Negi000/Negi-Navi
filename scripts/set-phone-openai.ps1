# Run locally under the Windows account that runs Navi. No API requests.
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'Negi-Navi'
$file = Join-Path $folder 'phone-openai.dpapi'
if ($Remove) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    Write-Host 'Navi phone key removed. Refresh the phone page.'
    exit
}
$secret = Read-Host 'OpenAI API key (hidden)' -AsSecureString
try {
    if ($secret.Length -lt 20 -or $secret.Length -gt 1024) { throw 'Check key length.' }
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        if ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) -cnotmatch '^sk-[A-Za-z0-9_-]+$') {
            throw 'Check key format.'
        }
    } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    $encrypted = ConvertFrom-SecureString -SecureString $secret
    [void][IO.Directory]::CreateDirectory($folder)
    $tmp = Join-Path $folder ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($tmp, $encrypted, [Text.Encoding]::ASCII)
        if ([IO.File]::Exists($file)) { [IO.File]::Replace($tmp, $file, [NullString]::Value) }
        else { [IO.File]::Move($tmp, $file) }
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
    Write-Host 'Saved for this Windows account. Refresh Navi on your phone.'
} finally { $secret.Dispose() }
