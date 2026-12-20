import { randomBytes } from 'node:crypto';
import { validateEnvironment } from './environment';

describe('validateEnvironment', () => {
  it('applies safe local defaults when required configuration is present', () => {
    const result = validateEnvironment({
      DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
    });

    expect(result.NODE_ENV).toBe('development');
    expect(result.HOST).toBe('127.0.0.1');
    expect(result.PORT).toBe(3000);
    expect(result.REDIS_URL).toBe('redis://localhost:6379');
    expect(result.REPLICATE_TEXT_MODEL).toBe('ibm-granite/granite-3.1-8b-instruct');
    expect(result.OPENROUTER_TEXT_MODEL).toBe('meta-llama/llama-3.3-70b-instruct:free');
    expect(result.REPLICATE_IMAGE_MODEL).toBe('kwaivgi/kling-v4-image');
    expect(result.REPLICATE_IMAGE_RESOLUTION).toBe('2k');
    expect(result.FICBOOK_ENABLED).toBe(true);
    expect(result.FICBOOK_CONFIRM_AGE_18_PLUS).toBe(false);
    expect(result.FICBOOK_HEADLESS).toBe(true);
    expect(result.FICBOOK_PROFILE_DIR).toBe('./var/ficbook-profile');
    expect(result.FICBOOK_MIN_REQUEST_INTERVAL_MS).toBe(3_000);
    expect(result.FICBOOK_MAX_SEARCH_PAGES).toBe(10);
    expect(result.FICBOOK_MAX_CHAPTERS).toBe(40);
    expect(result.FICBOOK_MAX_STORY_CHARS).toBe(120_000);
  });


  it('applies Ficbook source defaults and validates its browser limits', () => {
    const result = validateEnvironment({
      DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
    });
    expect(result.FICBOOK_ENABLED).toBe(true);
    expect(result.FICBOOK_HEADLESS).toBe(true);
    expect(result.FICBOOK_MAX_SEARCH_PAGES).toBe(10);
    expect(result.FICBOOK_MAX_CHAPTERS).toBe(40);
    const disabled = validateEnvironment({
      DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
      FICBOOK_ENABLED: 'false',
      FICBOOK_HEADLESS: 'false',
      FICBOOK_CONFIRM_AGE_18_PLUS: 'true',
    });
    expect(disabled.FICBOOK_ENABLED).toBe(false);
    expect(disabled.FICBOOK_HEADLESS).toBe(false);
    expect(disabled.FICBOOK_CONFIRM_AGE_18_PLUS).toBe(true);
    expect(() => validateEnvironment({
      DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
      FICBOOK_MAX_CHAPTERS: '0',
    })).toThrow('FICBOOK_MAX_CHAPTERS');
    expect(() => validateEnvironment({
      DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
      FICBOOK_MAX_STORY_CHARS: '79',
    })).toThrow('FICBOOK_MAX_STORY_CHARS');
    expect(() => validateEnvironment({
      DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
      FICBOOK_MAX_SEARCH_PAGES: '0',
    })).toThrow('FICBOOK_MAX_SEARCH_PAGES');
  });

  it('rejects a missing database URL with an actionable error', () => {
    expect(() => validateEnvironment({})).toThrow('DATABASE_URL');
  });

  it('rejects unsupported Redis URL schemes', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
        REDIS_URL: 'https://localhost:6379',
      }),
    ).toThrow('REDIS_URL');
  });
  it('rejects malformed optional owner security secrets when they are supplied', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
        TOKEN_ENCRYPTION_KEY: 'not-a-32-byte-key',
      }),
    ).toThrow('TOKEN_ENCRYPTION_KEY');
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
        OWNER_PASSWORD_HASH: 'plaintext-password',
      }),
    ).toThrow('OWNER_PASSWORD_HASH');
  });

  it('accepts a numeric Meta Unified Login configuration ID and rejects malformed values', () => {
    const base = {
      DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
      META_LOGIN_CONFIG_ID: '1161482583177982',
    };
    expect(() => validateEnvironment(base)).not.toThrow();
    expect(() => validateEnvironment({ ...base, META_LOGIN_CONFIG_ID: 'not-numeric' })).toThrow(
      'META_LOGIN_CONFIG_ID',
    );
  });

  it('requires complete R2 configuration only when the R2 driver is selected', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
        MEDIA_DRIVER: 'r2',
      }),
    ).toThrow('R2_ENDPOINT');
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
        TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      }),
    ).not.toThrow();
  });
  it('accepts the checked-in env example with optional URL and secret fields left blank', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://comicslop:comicslop@localhost:5432/comicslop',
        VK_REDIRECT_URI: '',
        INSTAGRAM_REDIRECT_URI: '',
        META_LOGIN_CONFIG_ID: '',
        MEDIA_PUBLIC_BASE_URL: '',
        R2_ENDPOINT: '',
        OWNER_PASSWORD_HASH: '',
        TOKEN_ENCRYPTION_KEY: '',
        METRICS_BEARER_TOKEN: '',
        OPENROUTER_API_KEY: '',
        REPLICATE_API_TOKEN: '',
      }),
    ).not.toThrow();
  });
});
