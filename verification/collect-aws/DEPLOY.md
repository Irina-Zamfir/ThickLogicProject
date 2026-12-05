# Memory Pairs on AWS (free plan)

People open a link, type their name, pick a PIN, type the **ID of the person vouching for them** (e.g. `raisa`)
and the relationship. Both get the same 5 questions. Answers go to DynamoDB; only the admin key can read them.

```
browser (Amplify page)  --POST JSON-->  Lambda Function URL  -->  DynamoDB table "memory-pairs"
```

## Quick way (one command)
1. Do step 0 below (account + budget alert).
2. `winget install Amazon.AWSCLI`, open a new terminal, then `aws login` (sign in in the browser, pick region `eu-central-1`).
3. From `/verification`: `bash collect-aws/deploy.sh`. It prints the link for people and your `#admin` link,
   and saves the admin key to `collect-aws/.admin-key` (gitignored). Run it again after any code change.

The page updates live: it checks for changes every 5 seconds (one tiny read), so a new vouch request
or a new person on the network map shows up without reloading.

## Manual way
All steps are in the AWS console. Use **one region** for everything (e.g. Europe (Frankfurt) eu-central-1).

## 0. Account safety (do this first)
1. Sign up at aws.amazon.com and choose the **Free plan**. A card is required.
2. Billing and Cost Management → **Budgets** → Create budget → "Zero spend budget" (or a $1 monthly budget) → your email.
3. Never put AWS access keys or the admin key in the repo.

## 1. Database: DynamoDB
1. DynamoDB → **Create table**.
2. Table name `memory-pairs`, partition key `pk`, type **String**. No sort key.
3. Table settings: **Customize** → capacity mode **Provisioned**, auto scaling off, **20 read / 5 write** units (inside the always-free 25/25).
4. Create table.

## 2. Server: Lambda
1. Build the zip locally: `python collect-aws/build.py` (from `/verification`). It writes `collect-aws/dist/lambda.zip`.
2. Lambda → **Create function** → Author from scratch. Name `memory-pairs`, runtime **Node.js 22.x**, architecture arm64. Create.
3. Code tab → **Upload from** → .zip file → `dist/lambda.zip`. Check that the handler is `index.handler` (Runtime settings).
4. Configuration → **General configuration** → Edit: timeout **60 s** (the AI check takes ~15 s), memory **512 MB**.
5. Configuration → **Environment variables** → Edit:
   - `TABLE` = `memory-pairs`
   - `ANTHROPIC_API_KEY` = your Claude key (for the AI check once both have answered)
   - `ADMIN_KEY` = a long random secret. Make one with
     `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`
     and keep it in your password manager. It only lives in Lambda, never in the code.
6. Configuration → **Permissions** → click the role name → Add permissions → **Create inline policy** → JSON:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Scan"],
       "Resource": "arn:aws:dynamodb:<region>:<account-id>:table/memory-pairs"
     }]
   }
   ```
   (Copy the exact table ARN from DynamoDB → the table → General information.) Name it `memory-pairs-table`.
7. Configuration → **Function URL** → Create:
   - Auth type **NONE** (the page is public; the code checks PINs and the admin key).
   - **Configure CORS** on: Allow origin `*` for now, Allow headers `content-type`, Allow methods `POST`.
   - Save, and copy the URL (`https://....lambda-url.<region>.on.aws/`).

## 3. Page: Amplify Hosting
1. `python collect-aws/build.py https://....lambda-url.<region>.on.aws/` — this bakes the URL into the page and writes `dist/site.zip`.
2. AWS Amplify → **Create new app** → **Deploy without Git** → name `memory-pairs` → drag `dist/site.zip` → Save and deploy.
3. You get `https://<branch>.<id>.amplifyapp.com`.
4. Back in Lambda → Function URL → CORS: change Allow origin from `*` to that Amplify address.

## 4. Become the root
1. Open `https://<your amplify address>/#admin`.
2. Enter the admin key, your name and a PIN → **Become the root**. Your ID is `raisa`.
3. Send people the address **without** `#admin`, and tell them your ID.
4. Later, `#admin` + the admin key shows progress and the **export** for batch scoring.

## Updating
- Page changed: run `build.py <url>` again, then Amplify → the app → **Deploy updates** → drag the new `site.zip`.
- Server changed: run `build.py` again, then Lambda → Upload from .zip → `lambda.zip`.
- Data survives both.

## Test before deploying
`node --test collect-aws/test/flow.test.mjs` runs the whole flow against an in-memory database (no AWS needed).

## Deleting the data
DynamoDB → the table → Explore items: delete a person's `person#<id>`, their `answer#...#<id>` items and their `pair#...` items.
Deleting the table removes everything.
