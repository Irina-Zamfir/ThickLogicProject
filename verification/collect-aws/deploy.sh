#!/usr/bin/env bash
# One-command deploy of Memory Pairs to AWS (free plan): DynamoDB + Lambda (Function URL) + Amplify page.
# Safe to run again: it updates what exists and creates what's missing. Your data is never deleted.
#
#   1. Install the AWS CLI:   winget install Amazon.AWSCLI      (then open a new terminal)
#   2. Log in once:           aws login                         (browser sign-in; pick your region, e.g. eu-central-1)
#   3. From /verification:    bash collect-aws/deploy.sh
set -euo pipefail
cd "$(dirname "$0")"
export MSYS_NO_PATHCONV=1   # Git Bash: don't mangle ARNs and paths
NAME=memory-pairs
ROLE=memory-pairs-lambda
export AWS_DEFAULT_REGION="${AWS_REGION:-$(aws configure get region || true)}"
AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-eu-central-1}"
PY=$(command -v python || command -v python3)
json() { "$PY" -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

ACCOUNT=$(aws sts get-caller-identity --query Account --output text) || { echo "Not logged in. Run: aws login"; exit 1; }
echo "Account $ACCOUNT, region $AWS_DEFAULT_REGION"

echo "1/5 Database"
if ! aws dynamodb describe-table --table-name $NAME >/dev/null 2>&1; then
  # 20 read / 5 write units: inside the always-free 25/25.
  aws dynamodb create-table --table-name $NAME \
    --attribute-definitions AttributeName=pk,AttributeType=S --key-schema AttributeName=pk,KeyType=HASH \
    --provisioned-throughput ReadCapacityUnits=20,WriteCapacityUnits=5 >/dev/null
  aws dynamodb wait table-exists --table-name $NAME
fi
TABLE_ARN=$(aws dynamodb describe-table --table-name $NAME --query Table.TableArn --output text)

echo "2/5 Permissions"
if ! aws iam get-role --role-name $ROLE >/dev/null 2>&1; then
  aws iam create-role --role-name $ROLE --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name $ROLE --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
  NEW_ROLE=1
fi
aws iam put-role-policy --role-name $ROLE --policy-name memory-pairs-table --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"dynamodb:GetItem\",\"dynamodb:PutItem\",\"dynamodb:UpdateItem\",\"dynamodb:Scan\"],\"Resource\":\"$TABLE_ARN\"}]}"
ROLE_ARN=$(aws iam get-role --role-name $ROLE --query Role.Arn --output text)
[ "${NEW_ROLE:-}" = 1 ] && { echo "   waiting for the new role to be ready..."; sleep 12; }

echo "3/5 Server"
"$PY" build.py >/dev/null
# The Claude key for the AI check: from the shell, else from the project .env (ANTHROPIC_API_KEY or api_key).
# Read here on your machine and sent only to your Lambda's settings; never printed.
CLAUDE_KEY="${ANTHROPIC_API_KEY:-$("$PY" -c '
import pathlib
env = pathlib.Path("../../.env"); vals = {}
if env.exists():
    for line in env.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1); vals[k.strip()] = v.strip().strip(chr(34)).strip(chr(39))
print(vals.get("ANTHROPIC_API_KEY") or vals.get("api_key") or "")
')}"
[ -z "$CLAUDE_KEY" ] && echo "   no Claude key found: pairs will wait as 'not checked' until you add ANTHROPIC_API_KEY to the Lambda"
if aws lambda get-function --function-name $NAME >/dev/null 2>&1; then
  aws lambda update-function-code --function-name $NAME --zip-file fileb://dist/lambda.zip >/dev/null
  aws lambda wait function-updated-v2 --function-name $NAME
  ADMIN_KEY=$(aws lambda get-function-configuration --function-name $NAME --query Environment.Variables.ADMIN_KEY --output text)
  aws lambda update-function-configuration --function-name $NAME --timeout 60 --memory-size 512     --environment "Variables={TABLE=$NAME,ADMIN_KEY=$ADMIN_KEY,ANTHROPIC_API_KEY=$CLAUDE_KEY}" >/dev/null
  aws lambda wait function-updated-v2 --function-name $NAME
else
  ADMIN_KEY=$(node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))")
  aws lambda create-function --function-name $NAME --runtime nodejs22.x --architectures arm64 \
    --role "$ROLE_ARN" --handler index.handler --zip-file fileb://dist/lambda.zip --timeout 60 --memory-size 512 \
    --environment "Variables={TABLE=$NAME,ADMIN_KEY=$ADMIN_KEY,ANTHROPIC_API_KEY=$CLAUDE_KEY}" >/dev/null
  aws lambda wait function-active-v2 --function-name $NAME
  umask 077; echo "$ADMIN_KEY" > .admin-key   # gitignored; keep a copy in your password manager
  NEW_KEY=1
fi

URL=$(aws lambda get-function-url-config --function-name $NAME --query FunctionUrl --output text 2>/dev/null || true)
if [ -z "$URL" ] || [ "$URL" = "None" ]; then
  URL=$(aws lambda create-function-url-config --function-name $NAME --auth-type NONE \
    --cors 'AllowOrigins=*,AllowMethods=POST,AllowHeaders=content-type' --query FunctionUrl --output text)
  aws lambda add-permission --function-name $NAME --statement-id public-url \
    --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE >/dev/null
  # Newer accounts also need InvokeFunction, limited to calls through the URL.
  aws lambda add-permission --function-name $NAME --statement-id public-url-invoke \
    --action lambda:InvokeFunction --principal '*' --invoked-via-function-url >/dev/null 2>&1 \
    || echo "   (note: couldn't add the second URL permission; if the page says it can't reach the server, update the AWS CLI and run again)"
fi

echo "4/5 Page"
"$PY" build.py "$URL" >/dev/null
APP_ID=$(aws amplify list-apps --query "apps[?name=='$NAME'].appId | [0]" --output text)
if [ -z "$APP_ID" ] || [ "$APP_ID" = "None" ]; then
  APP_ID=$(aws amplify create-app --name $NAME --query app.appId --output text)
  aws amplify create-branch --app-id "$APP_ID" --branch-name main >/dev/null
fi
DEP=$(aws amplify create-deployment --app-id "$APP_ID" --branch-name main --output json)
JOB=$(echo "$DEP" | json 'd["jobId"]')
UPLOAD=$(echo "$DEP" | json 'd["zipUploadUrl"]')
curl -sf -X PUT -H "Content-Type: application/zip" --upload-file dist/site.zip "$UPLOAD"
aws amplify start-deployment --app-id "$APP_ID" --branch-name main --job-id "$JOB" >/dev/null
SITE="https://main.$APP_ID.amplifyapp.com"

echo "5/5 Locking the server to the page's address"
aws lambda update-function-url-config --function-name $NAME \
  --cors "AllowOrigins=$SITE,AllowMethods=POST,AllowHeaders=content-type" >/dev/null

echo
echo "Done. The page goes live in about a minute:"
echo "  people:  $SITE"
echo "  you:     $SITE/#admin"
if [ "${NEW_KEY:-}" = 1 ]; then
  echo "  admin key saved to collect-aws/.admin-key (never commit it; copy it to your password manager)"
fi
