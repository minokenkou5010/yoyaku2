$ErrorActionPreference = 'Stop'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$root = Split-Path -Parent $PSScriptRoot
$optDir = Join-Path $root 'images\optimized'
$imageDataPath = Join-Path $root 'ImageData.gs'
$labelsPath = Join-Path $PSScriptRoot 'image-labels.json'

$json = [System.IO.File]::ReadAllText($labelsPath, $utf8NoBom) | ConvertFrom-Json
$template = $json.template
$items = $json.items

$nl = "`n"
$sb = New-Object System.Text.StringBuilder

foreach ($it in $items) {
  $name = $it.name
  $const = $it.const
  $label = $it.label
  $jpgPath = Join-Path $optDir "$name.jpg"
  $srcPath = Join-Path $root "images\$name.png"
  $bytes = [System.IO.File]::ReadAllBytes($jpgPath)
  $b64 = [System.Convert]::ToBase64String($bytes)
  $srcKB = [Math]::Round((Get-Item $srcPath).Length / 1KB, 0)
  $outKB = [Math]::Round($bytes.Length / 1KB, 0)
  $b64KB = [Math]::Round($b64.Length / 1KB, 0)

  [void]$sb.Append($nl)
  foreach ($line in $template) {
    $out = $line.Replace('{LABEL}', $label).Replace('{NAME}', $name).Replace('{SRC}', "$srcKB").Replace('{OUT}', "$outKB").Replace('{B64}', "$b64KB")
    [void]$sb.Append($out)
    [void]$sb.Append($nl)
  }
  [void]$sb.Append("var $const = 'data:image/jpeg;base64,' + ")
  [void]$sb.Append($nl)
  [void]$sb.Append("  '$b64';")
  [void]$sb.Append($nl)
}

[System.IO.File]::AppendAllText($imageDataPath, $sb.ToString(), $utf8NoBom)
Write-Output ("Appended {0} constants to ImageData.gs" -f $items.Count)
