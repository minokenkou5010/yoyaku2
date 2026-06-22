$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$root = Split-Path -Parent $PSScriptRoot
$optDir = Join-Path $root 'images\optimized'
$imageDataPath = Join-Path $root 'ImageData.gs'
$labelsPath = Join-Path $PSScriptRoot 'image-labels.json'

$content = [System.IO.File]::ReadAllText($imageDataPath, $utf8NoBom)
$json = [System.IO.File]::ReadAllText($labelsPath, $utf8NoBom) | ConvertFrom-Json

# BOM check
$bytes = [System.IO.File]::ReadAllBytes($imageDataPath)
$bom = ($bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
Write-Output ("BOM present: {0}" -f $bom)
Write-Output ("File size: {0} bytes ({1} KB)" -f $bytes.Length, [Math]::Round($bytes.Length/1KB,0))

$allOk = $true
foreach ($it in $json.items) {
  $const = $it.const
  $jpgPath = Join-Path $optDir "$($it.name).jpg"
  # extract base64 between the const line and the closing ';
  $pattern = "var $const = 'data:image/jpeg;base64,' \+\s*\r?\n\s*'([A-Za-z0-9+/=]+)';"
  $m = [regex]::Match($content, $pattern)
  if (-not $m.Success) {
    Write-Output ("[FAIL] {0}: constant/pattern not found" -f $const)
    $allOk = $false
    continue
  }
  $b64 = $m.Groups[1].Value
  $decoded = [System.Convert]::FromBase64String($b64)
  $orig = [System.IO.File]::ReadAllBytes($jpgPath)
  $match = ($decoded.Length -eq $orig.Length)
  if ($match) {
    for ($i = 0; $i -lt $decoded.Length; $i++) {
      if ($decoded[$i] -ne $orig[$i]) { $match = $false; break }
    }
  }
  if ($match) {
    Write-Output ("[OK]   {0}: byte-identical ({1} bytes)" -f $const, $decoded.Length)
  } else {
    Write-Output ("[FAIL] {0}: byte mismatch (decoded {1} vs file {2})" -f $const, $decoded.Length, $orig.Length)
    $allOk = $false
  }
}
Write-Output ("RESULT: {0}" -f $(if ($allOk) { 'ALL MATCH' } else { 'MISMATCH FOUND' }))
