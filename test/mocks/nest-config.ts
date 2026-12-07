export class ConfigService {
  get<T = unknown>(key: string, defaultValue?: T): T | undefined {
    void key;
    return defaultValue;
  }

  getOrThrow<T = unknown>(key: string): T {
    void key;
    throw new Error('ConfigService is a test stub');
  }
}
