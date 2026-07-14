# Redeploys the ShiftAssist demo to a serverless host behind a CDN. PS 5.1 compatible.
#
# Infrastructure values are read from environment variables so no account-specific
# identifiers live in the repo. Copy scripts/deploy.env.example.ps1 to
# scripts/deploy.env.ps1, fill it in, source it, then run this script.
#
# Expects (one-time setup, not created here): a Node.js 22.x function, an S3 bucket
# served by CloudFront via OAC (/ and /assets/* -> S3, /api/* -> the function
# through an HTTP API), and optionally a WebSocket API for event-by-event streaming.

$Root = Split-Path -Parent $PSScriptRoot
$FnName = if ($env:SHIFTASSIST_FN) { $env:SHIFTASSIST_FN } else { 'shiftassist-demo' }
$Bucket = $env:SHIFTASSIST_BUCKET
$DistId = $env:SHIFTASSIST_DIST
$Url    = if ($env:SHIFTASSIST_URL) { $env:SHIFTASSIST_URL } else { 'https://demo.deeprails.ai' }
$WsUrl  = $env:SHIFTASSIST_WSURL
$Profile = if ($env:AWS_PROFILE) { $env:AWS_PROFILE } else { 'default' }
$Region  = if ($env:AWS_REGION) { $env:AWS_REGION } else { 'us-east-1' }
$AwsArgs = @('--profile', $Profile, '--region', $Region, '--no-cli-pager')

function Fail($msg) { Write-Host "ERROR: $msg" -ForegroundColor Red; exit 1 }
if (-not $Bucket) { Fail 'Set SHIFTASSIST_BUCKET (see scripts/deploy.env.example.ps1).' }
if (-not $DistId) { Fail 'Set SHIFTASSIST_DIST (see scripts/deploy.env.example.ps1).' }

# --- 1. Build the function bundle --------------------------------------------
Write-Host '==> Installing production dependencies (npm ci --omit=dev)'
Push-Location $Root
npm ci --omit=dev
$npmOk = ($LASTEXITCODE -eq 0)
Pop-Location
if (-not $npmOk) { Fail 'npm ci failed.' }

Write-Host '==> Building dist/lambda.zip'
$Dist = Join-Path $Root 'dist'
$Stage = Join-Path $Dist 'stage'
if (Test-Path $Dist) { Remove-Item -Recurse -Force $Dist }
New-Item -ItemType Directory -Force $Stage | Out-Null
Copy-Item (Join-Path $Root 'src') $Stage -Recurse
Copy-Item (Join-Path $Root 'web') $Stage -Recurse
Copy-Item (Join-Path $Root 'node_modules') $Stage -Recurse
Copy-Item (Join-Path $Root 'package.json') $Stage
$Zip = Join-Path $Dist 'lambda.zip'
# bsdtar (ships with Windows 10+) instead of Compress-Archive: PS 5.1 writes
# backslash entry paths into zips, which a Linux runtime rejects.
Push-Location $Stage
& "$env:SystemRoot\System32\tar.exe" -a -c -f $Zip src web node_modules package.json
$tarOk = ($LASTEXITCODE -eq 0)
Pop-Location
if (-not $tarOk) { Fail 'zip build failed (tar.exe).' }

# --- 2. Update function code (env vars only when provided) ---------------------
Write-Host "==> Updating function $FnName"
aws lambda update-function-code --function-name $FnName --zip-file ("fileb://" + $Zip) @AwsArgs | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'update-function-code failed.' }
aws lambda wait function-updated --function-name $FnName @AwsArgs

$EnvVars = @{}
foreach ($name in 'OPENAI_API_KEY', 'DEEPRAILS_API_KEY', 'DEEPRAILS_MODE', 'DEEPRAILS_WORKFLOW_ID', 'DEEPRAILS_MONITOR_ID', 'OPENAI_MODEL') {
    $val = [Environment]::GetEnvironmentVariable($name)
    if ($val) { $EnvVars[$name] = $val }
}
if ($EnvVars.Count -gt 0) {
    Write-Host '==> Updating function environment variables:' ($EnvVars.Keys -join ', ')
    $Pairs = @()
    foreach ($k in $EnvVars.Keys) { $Pairs += "$k=$($EnvVars[$k])" }
    $EnvString = 'Variables={' + ($Pairs -join ',') + '}'
    aws lambda update-function-configuration --function-name $FnName --environment $EnvString @AwsArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail 'update-function-configuration failed.' }
    aws lambda wait function-updated --function-name $FnName @AwsArgs
} else {
    Write-Host '==> No env vars set locally; leaving function environment unchanged.'
}

# --- 3. Upload the frontend to S3 ---------------------------------------------
Write-Host "==> Uploading frontend to s3://$Bucket"
aws s3 cp (Join-Path $Root 'web\index.html') "s3://$Bucket/index.html" --content-type 'text/html; charset=utf-8' --cache-control 'no-cache' @AwsArgs | Out-Null
aws s3 cp (Join-Path $Root 'web\assets\styles.css') "s3://$Bucket/assets/styles.css" --content-type 'text/css; charset=utf-8' --cache-control 'no-cache' @AwsArgs | Out-Null
aws s3 cp (Join-Path $Root 'web\assets\app.js') "s3://$Bucket/assets/app.js" --content-type 'text/javascript; charset=utf-8' --cache-control 'no-cache' @AwsArgs | Out-Null
aws s3 cp (Join-Path $Root 'web\assets\OverusedGrotesk-VF.woff2') "s3://$Bucket/assets/OverusedGrotesk-VF.woff2" --content-type 'font/woff2' --cache-control 'public, max-age=31536000, immutable' @AwsArgs | Out-Null
aws s3 cp (Join-Path $Root 'web\assets\deeprails-icon.png') "s3://$Bucket/assets/deeprails-icon.png" --content-type 'image/png' --cache-control 'public, max-age=31536000, immutable' @AwsArgs | Out-Null

# config.js tells the deployed frontend which mode to advertise (and, when set,
# carries wsUrl for the WebSocket streaming path). Regenerated on every deploy.
$Mode = 'mock'
if ($env:DEEPRAILS_API_KEY) { $Mode = 'live' }
if ($env:DEEPRAILS_MODE) { $Mode = $env:DEEPRAILS_MODE }
if ($WsUrl) {
    $ConfigJs = 'window.SHIFTASSIST_CONFIG = { mode: "' + $Mode + '", wsUrl: "' + $WsUrl + '" };'
} else {
    $ConfigJs = 'window.SHIFTASSIST_CONFIG = { mode: "' + $Mode + '" };'
}
$ConfigPath = Join-Path $Dist 'config.js'
$ConfigJs | Out-File -Encoding ascii $ConfigPath
aws s3 cp $ConfigPath "s3://$Bucket/assets/config.js" --content-type 'text/javascript; charset=utf-8' --cache-control 'no-cache' @AwsArgs | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'S3 upload failed.' }

# --- 4. Invalidate CloudFront + health check ------------------------------------
Write-Host '==> Invalidating CloudFront'
aws cloudfront create-invalidation --distribution-id $DistId --paths '/*' @AwsArgs | Out-Null

Write-Host ''
Write-Host '=================================================' -ForegroundColor Yellow
Write-Host "  Demo URL: $Url" -ForegroundColor Yellow
Write-Host '=================================================' -ForegroundColor Yellow
Write-Host ''
Write-Host '==> Health check'
try {
    $Health = Invoke-WebRequest -UseBasicParsing -Uri ($Url + '/api/health') -TimeoutSec 30
    Write-Host "    $($Health.StatusCode) $($Health.Content)"
} catch {
    Write-Host "    Health check failed: $($_.Exception.Message)" -ForegroundColor Red
}
