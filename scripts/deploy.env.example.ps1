# Copy to deploy.env.ps1 (git-ignored) and fill in your own infrastructure.
# Source it before running deploy.ps1:  . .\scripts\deploy.env.ps1 ; .\scripts\deploy.ps1
$env:SHIFTASSIST_FN     = 'shiftassist-demo'                        # Lambda / function name
$env:SHIFTASSIST_BUCKET = 'your-web-bucket'                          # S3 bucket for web/
$env:SHIFTASSIST_DIST   = 'YOUR_CLOUDFRONT_DIST_ID'                  # CloudFront distribution id
$env:SHIFTASSIST_URL    = 'https://demo.deeprails.ai'               # public URL (health check)
$env:SHIFTASSIST_WSURL  = ''                                         # optional wss:// endpoint
$env:AWS_PROFILE        = 'default'                                  # aws CLI profile
$env:AWS_REGION         = 'us-east-1'
