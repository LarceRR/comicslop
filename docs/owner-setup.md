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

Use an Instagram professional account (Business or Creator) and Meta's Instagram Login product. Set META_APP_ID, META_APP_SECRET, INSTAGRAM_REDIRECT_URI and META_GRAPH_API_VERSION. Register the exact redirect URI in the Meta app.

The implemented Instagram Login scope set is instagram_business_basic and instagram_business_content_publish. Connect via POST /api/v1/connections/instagram/oauth/start while logged in as owner. The flow exchanges the short-lived token for a long-lived token and stores the token encrypted. The refresh path updates expiry from the provider response and moves the connection to needs_reauth if refresh is rejected.

Instagram image publishing requires public HTTPS media URLs and JPEG image assets. Ensure MEDIA_PUBLIC_BASE_URL resolves publicly and that the configured object store/CDN returns each object without requiring owner cookies. The adapter creates child containers, waits for processing, creates the carousel container and publishes it. The adapter currently validates a maximum of 10 images and the documented 4:5–1.91:1 aspect ratio range; re-check current Meta documentation and app permissions before live rollout.

Meta app mode, app roles, account eligibility and permission review requirements depend on the app's use case and account. This is a private owner integration, not third-party creator onboarding. Confirm the current dashboard requirements before assuming the app is eligible to publish. Automated CI uses deterministic test-only generation fixtures and social-adapter doubles; it does not prove the configured Replicate or social accounts can complete live requests.

## 5. Media storage

Local storage is suitable only for development or a single persistent host. For production set MEDIA_DRIVER=r2, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Use a least-privilege bucket credential limited to the required object operations. Set MEDIA_PUBLIC_BASE_URL to an HTTPS public delivery origin if using a custom public origin; otherwise R2 presigned GET URLs are generated.

Do not make the bucket writable/listable to the public. Public read access is limited to object URLs used by Instagram to fetch media. The current storage layer does not implement image transcoding; choose an image provider/output that produces supported JPEGs for Instagram.

Before the first social-media test, run `npm run storage:check`. It uploads a temporary text object to R2, reads it back through the S3 API and through the generated presigned HTTPS URL, verifies its bytes, then deletes it. The command prints no credentials. Keep `MEDIA_PUBLIC_BASE_URL` empty when using the built-in R2 presigned URLs; no public bucket or `r2.dev` endpoint is required.\n\n## 6. Scheduling and quota

GET /api/v1/production/schedule returns the current timezone, active days, time window, daily quota, pause state and local usage. PATCH the same resource to update settings. Default quota is four logical comics per owner-local day. Each comic is one generation unit even when delivered to two platforms. Pausing prevents new scheduled generation; already accepted runs and publication deliveries remain durable.

## 7. First safe test

1. Keep SOCIAL_PROVIDER_MODE=mock. Generation uses the real Replicate models and consumes Replicate credits.
2. Confirm REPLICATE_API_TOKEN is set, then log in and create one generation with a unique Idempotency-Key.
3. Inspect the run until it is ready; verify ordered slides and QA diagnostics.
4. Inspect the distribution and both mock deliveries.
5. Only after owner OAuth and media URL checks, switch SOCIAL_PROVIDER_MODE=live and publish to dedicated test destinations.

Never use a production destination for initial testing. Verify the external post manually before treating the integration as live-ready.
## 8. Encryption-key rotation

Rotate only during a maintenance window with the API and workers stopped. Take a verified PostgreSQL backup first. Set DATABASE_URL, TOKEN_ENCRYPTION_KEY_OLD (the currently active key) and TOKEN_ENCRYPTION_KEY_NEW (a newly generated base64 32-byte key) in the process environment, then run:

```bash
npm run security:rotate-token-key
```

The command locks the social connection rows, decrypts each credential with the old key, re-encrypts it with the new key and writes an audit event in one transaction. It never prints token material. Any decryption failure rolls back the entire operation. After success, set TOKEN_ENCRYPTION_KEY to the new key, remove the temporary OLD/NEW variables, restart the API/workers and verify both connections. The same key signs local public-media URLs, so the script refuses to run while a delivery is in publishing; queued work will receive fresh URLs after restart. Keep the old key in an offline protected backup until the restore window expires; never use the old key to run the application after rotation.
## 9. Generation quota reservation rule

A newly accepted logical generation reserves one daily unit. Cancelling while the run is still queued and before any worker has ever claimed it releases that reservation. Once a worker has started the run, the unit remains consumed even if the run later fails terminally or is manually retried; retries/resume of that same run never reserve another unit. A delivery retry never touches generation quota. This keeps the quota tied to accepted production work rather than the number of social posts.