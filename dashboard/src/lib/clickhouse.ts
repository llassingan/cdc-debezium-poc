interface ClickHouseConfig {
  host: string;
  user: string;
  password: string;
  db: string;
}

interface QueryOptions {
  params?: Record<string, string | number | boolean>;
}

class ClickHouseClient {
  private readonly baseUrl: string;
  private readonly user: string;
  private readonly password: string;
  private readonly db: string;

  constructor(config: ClickHouseConfig) {
    this.baseUrl = `https://${config.host}:8443`;
    this.user = config.user;
    this.password = config.password;
    this.db = config.db;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    options?: QueryOptions,
  ): Promise<T[]> {
    let query = sql.trim();
    if (options?.params) {
      for (const [key, value] of Object.entries(options.params)) {
        const placeholder = `{${key}}`;
        query = query.replaceAll(
          placeholder,
          typeof value === 'string' ? `'${value}'` : String(value),
        );
      }
    }

    const url = `${this.baseUrl}/?database=${encodeURIComponent(this.db)}&query=${encodeURIComponent(query)}`;
    const auth = Buffer.from(`${this.user}:${this.password}`).toString('base64');

    const response = await fetch(url, {
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `ClickHouse query failed (${response.status}): ${errorText}`,
      );
    }

    const data: { data?: T[]; rows?: number } = await response.json();

    if (!data.data) {
      return [];
    }

    return data.data;
  }
}

function createClickHouseClient(): ClickHouseClient {
  const host = process.env['CLICKHOUSE_HOST'] ?? 'localhost';
  const user = process.env['CLICKHOUSE_USER'] ?? 'default';
  const password = process.env['CLICKHOUSE_PASSWORD'] ?? '';
  const db = process.env['CLICKHOUSE_DB'] ?? 'default';

  return new ClickHouseClient({ host, user, password, db });
}

export const clickhouse = createClickHouseClient();
export { ClickHouseClient };
export type { ClickHouseConfig, QueryOptions };
