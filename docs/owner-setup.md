# Owner setup guide

This is a single-owner installation. Connect only accounts and destinations controlled by the owner. Never send secrets to chat or commit them.

## 1. Owner access

Generate a password hash:

```bash
node -e "const c=require('node:crypto');const s=c.randomBytes(16);console.log('scrypt$'+s.toString('base64url')+'$'+c.scryptSync(process.argv[1],s,64).toString('base64url'))" "choose-a-long-password"
```

Generate the token encryption key:

```bash
openssl rand -base64 32
```

Set the outputs as OWNER_PASSWORD_HASH and TOKEN_ENCRYPTION_KEY in the deployment secret store. The encryption key must decode to exactly 32 bytes. Keep a protected backup of it: without it existing social credentials cannot be decrypted. Key rotation is supported through the offline CLI described below.

Login with POST /api/v1/owner/session. The response sets an HttpOnly, SameSite=Lax cookie. Do not expose the API without TLS and owner authentication.

## 2. Replicate generation

Comic generation uses Replicate exclusively; there is no mock or Qwen runtime fallback. Set REPLICATE_API_TOKEN from your Replicate account. The default text model is ibm-granite/granite-3.1-8b-instruct and the image model is kwaivgi/kling-v4-image. Kling is pinned to resolution=2k and num_images=1 to limit image-generation costs. The default aspect ratio is auto. You can override the model identifiers with REPLICATE_TEXT_MODEL and REPLICATE_IMAGE_MODEL, but the schema only accepts 2k resolution, preventing an accidental higher-resolution run through .env. If the Replicate token is missing, the generation stage fails with an actionable error; the application can still start.

The 70% Kling Image 4.0 promotion runs through December 31, 2026. At the promoted 2K rate, a single output image is listed at $0.0189; the standard listed rate is $0.063. Text generation is billed separately by tokens. Check the current Replicate model page before estimating future costs.

## 3. VK destination

Create/configure a VK application that can obtain a user access token with the permissions needed for photo upload and wall publishing. Set VK_APP_ID, VK_APP_SECRET, VK_REDIRECT_URI, VK_GROUP_ID and optionally VK_API_VERSION.

The configured VK_GROUP_ID is the community destination, not a second owner or author. The owner authorizes with a user token that has the required photos/wall/groups access and is an administrator of the community. The adapter uses photos.getWallUploadServer, uploads each image, saves it with photos.saveWallPhoto, then calls wall.post with owner_id=-GROUP_ID and from_group=1. The VK method schema identifies wall.post and wall-photo upload methods as user-token operations; do not assume a community token can upload wall photos. API access, app type and permission availability can vary by VK application/account policy. If VK refuses the required scopes, live photo publishing is blocked; mock-mode tests remain available.

OAuth callback must use the exact VK_REDIRECT_URI registered in the app. Start the flow from an authenticated owner session at POST /api/v1/connections/vk/oauth/start. The callback is bound to the same owner session and is single-use.

## 4. Instagram destination

Use a professional Instagram Business or Creator account and Meta's **Instagram API with Unified Login** scenario. Add the professional Instagram account to the Business Portfolio used by the Meta app. Set the following values in the local environment:

- `META_APP_ID`: Meta app ID.
- `META_APP_SECRET`: Meta app secret. Keep it server-side only.
- `META_LOGIN_CONFIG_ID`: numeric Configuration ID created by the Instagram API with Unified Login setup.
- `INSTAGRAM_REDIRECT_URI`: exact HTTPS callback registered in Meta. The local callback route is `/api/v1/connections/instagram/oauth/callback`.

The OAuth URL uses Facebook Login for Business at `https://www.facebook.com/dialog/oauth`, with `client_id`, `config_id`, `redirect_uri`, `response_type=code` and a server-generated single-use `state`. The app exchanges the returned code server-side through `https://graph.facebook.com/{version}/oauth/access_token`. The resulting Business Integration System User token is encrypted before it is stored.

With Unified Login, `/me` identifies the Business Integration System User, not the Instagram account. The connection flow therefore reads `/me?fields=id,client_business_id`, then `/{system-user-id}/assigned_instagram_accounts` and stores the assigned Instagram account ID and username. The current Comicslop installation is single-owner and expects exactly one Instagram account in this configuration.

The configuration shown in Meta is set to a non-expiring System User Access Token. When Meta returns an expiry, Comicslop records it and requires reconnection when it expires; it does not try the old Instagram Login refresh endpoint. Keep the system-user token and Meta app secret private. Never paste either into chat or commit them.

Instagram publishing uses the same Business Integration System User token against `graph.facebook.com`. It creates child media containers, waits for processing, creates the carousel container and publishes it. The adapter validates JPEG assets, public HTTPS media URLs, a maximum of 10 images and the documented 4:5–1.91:1 aspect ratio range. R2 presigned GET URLs may be used, provided Meta can fetch each URL without authentication.

The current Meta app may still be in Development Mode. Complete live publishing tests using an account assigned to the app and the appropriate business asset. Additional app review and Advanced Access requirements may apply before using the integration outside app roles or test assets. Automated CI uses deterministic adapter doubles; it does not prove that the configured Meta business assets can complete a live publication.

## 5. Media storage

Local storage is suitable only for development or a single persistent host. For production set MEDIA_DRIVER=r2, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Use a least-privilege bucket credential limited to the required object operations. Set MEDIA_PUBLIC_BASE_URL to an HTTPS public delivery origin if using a custom public origin; otherwise R2 presigned GET URLs are generated.

Do not make the bucket writable/listable to the public. Public read access is limited to object URLs used by Instagram to fetch media. The current storage layer does not implement image transcoding; choose an image provider/output that produces supported JPEGs for Instagram.

Before the first social-media test, run `npm run storage:check`. It uploads a temporary text object to R2, reads it back through the S3 API and through the generated presigned HTTPS URL, verifies its bytes, then deletes it. The command prints no credentials. Keep `MEDIA_PUBLIC_BASE_URL` empty when using the built-in R2 presigned URLs; no public bucket or `r2.dev` endpoint is required.\n\n## 6. Scheduling and quota

GET /api/v1/production/schedule returns the current timezone, active days, time window, daily quota, pause state and local usage. PATCH the same resource to update settings. Default quota is four logical comics per owner-local day. Each comic is one generation unit even when delivered to two platforms. Pausing prevents new scheduled generation; already accepted runs and publication deliveries remain durable.

## 7. First safe test

The Instagram smoke test does not call Replicate and does not create a generation run.

1. In .env set SOCIAL_PROVIDER_MODE=live, MEDIA_DRIVER=r2 and GENERATION_SCHEDULER_ENABLED=false. Restart the API so its publication worker uses live mode and the scheduler cannot spend Replicate credits.
2. Run `npm run instagram:smoke`. This validates the stored token against the connected @comicslop account and updates last_validated_at. It does not upload media or publish a post.
3. To explicitly publish the test carousel, run `npm run instagram:smoke -- --confirm-publish`. The script creates five static 1080x1350 JPEGs, uploads them to R2, verifies all five public HTTPS URLs, then publishes one five-image carousel to the expected @comicslop account. The CLI shows a live stage-based progress bar for R2 upload/URL verification, each Meta media container, carousel processing and final publish. Meta reports container states rather than a precise percentage, so the bar represents completed pipeline stages, not Meta's internal progress.
4. The script refuses to publish if another social destination is connected. Replicate is not called. The resulting technical post is public and must be deleted manually from Instagram when finished.
5. Inspect the distribution and delivery status in GET /api/v1/publications/distributions after restarting the API if needed.

Only after the live smoke test succeeds should you spend Replicate credits on a real comic generation. Verify the external post manually before treating the integration as live-ready.

## 8. Encryption-key rotation

Rotate only during a maintenance window with the API and workers stopped. Take a verified PostgreSQL backup first. Set DATABASE_URL, TOKEN_ENCRYPTION_KEY_OLD (the currently active key) and TOKEN_ENCRYPTION_KEY_NEW (a newly generated base64 32-byte key) in the process environment, then run:

```bash
npm run security:rotate-token-key
```

The command locks the social connection rows, decrypts each credential with the old key, re-encrypts it with the new key and writes an audit event in one transaction. It never prints token material. Any decryption failure rolls back the entire operation. After success, set TOKEN_ENCRYPTION_KEY to the new key, remove the temporary OLD/NEW variables, restart the API/workers and verify both connections. The same key signs local public-media URLs, so the script refuses to run while a delivery is in publishing; queued work will receive fresh URLs after restart. Keep the old key in an offline protected backup until the restore window expires; never use the old key to run the application after rotation.

## 9. Generation quota reservation rule

A newly accepted logical generation reserves one daily unit. Cancelling while the run is still queued and before any worker has ever claimed it releases that reservation. Once a worker has started the run, the unit remains consumed even if the run later fails terminally or is manually retried; retries/resume of that same run never reserve another unit. A delivery retry never touches generation quota. This keeps the quota tied to accepted production work rather than the number of social posts.
