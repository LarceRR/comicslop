export class ConfigService {
  constructor(private readonly values: Record<string, unknown> = {}) {}

  get<T = unknown>(key: string, defaultValue?: T): T | undefined {
    return (this.values[key] as T | undefined) ?? defaultValue;
  }

  getOrThrow<T = unknown>(key: string): T {
    void key;
    throw new Error('ConfigService is a test stub');
  }
}
