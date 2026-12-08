import { z } from 'zod';

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  API_PREFIX: z.string().regex(/^[a-zA-Z0-9/_-]+$/).default('api/v1'),
  DATABASE_URL: z.string().url(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  REDIS_URL: z.string().url().refine((value) => {
    try {
      return ['redis:', 'rediss:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, { message: 'must use redis:// or rediss://' }).default('redis://localhost:6379'),
  CORS_ORIGINS: z.string().default('http://localhost:3001'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  METRICS_BEARER_TOKEN: z.string().min(32).optional(),
  OWNER_PASSWORD_HASH: z.string().optional(),
  OWNER_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  OWNER_TIMEZONE: z.string().default('Europe/Amsterdam'),
  DAILY_GENERATION_QUOTA: z.coerce.number().int().min(1).max(24).default(4),
  TEXT_PROVIDER: z.enum(['mock', 'qwen']).default('mock'),
  IMAGE_PROVIDER: z.enum(['mock', 'qwen']).default('mock'),
  QWEN_API_KEY: z.string().optional(),
  QWEN_TEXT_BASE_URL: z.string().url().optional(),
  QWEN_TEXT_MODEL: z.string().default('qwen-plus'),
  QWEN_IMAGE_ENDPOINT: z.string().url().optional(),
  QWEN_IMAGE_TASKS_ENDPOINT: z.string().url().optional(),
  COMIC_DEFAULT_BRIEF: z.string().min(10).max(5000).default('Create a short original comic with a clear emotional arc and a coherent visual style.'),
  GENERATION_SCHEDULER_ENABLED: z.preprocess(
    (value) => typeof value === 'string' ? value.toLowerCase() === 'true' : value,
    z.boolean().default(true),
  ),
  QWEN_IMAGE_MODEL: z.string().default('qwen-image-3.0'),
  VK_APP_ID: z.string().optional(),
  VK_APP_SECRET: z.string().optional(),
  VK_REDIRECT_URI: z.string().url().optional(),
  VK_GROUP_ID: z.string().optional(),
  VK_API_VERSION: z.string().default('5.199'),
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  INSTAGRAM_REDIRECT_URI: z.string().url().optional(),
  META_GRAPH_API_VERSION: z.string().default('v27.0'),
  SOCIAL_PROVIDER_MODE: z.enum(['mock', 'live']).default('mock'),
  MEDIA_DRIVER: z.enum(['local', 'r2']).default('local'),
  MEDIA_LOCAL_DIR: z.string().default('./var/media'),
  MEDIA_PUBLIC_BASE_URL: z.string().url().optional(),
  R2_ENDPOINT: z.string().url().optional(),
  R2_BUCKET: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_REGION: z.string().default('auto'),
});

export type Environment = z.infer<typeof environmentSchema>;

export function validateEnvironment(config: Record<string, unknown>): Environment {
  const result = environmentSchema.safeParse(config);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => issue.path.join('.') + ': ' + issue.message)
      .join('; ');
    throw new Error('Invalid environment configuration: ' + details);
  }
  return result.data;
}
