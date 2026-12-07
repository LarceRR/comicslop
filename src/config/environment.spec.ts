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
});
