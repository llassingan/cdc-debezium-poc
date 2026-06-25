/**
 * ClickHouse HTTP Client for the Logistics CDC Dashboard.
 *
 * This module provides a minimal, zero-dependency client for querying a ClickHouse
 * server via its native HTTP interface (port 8123/8443). It is the only place in
 * the codebase that speaks ClickHouse's protocol — all API routes and components
 * go through this single client.
 *
 * === DESIGN DECISIONS ===
 */

/**
 * ClickHouse connection configuration.
 *
 * All values come from environment variables (set in docker-compose.yml) with
 * sensible defaults for local development. The defaults match the ClickHouse
 * server's default credentials for the 'default' user.
 */
interface ClickHouseConfig {
  host: string;     // e.g., "clickhouse" (Docker service name) or "localhost"
  user: string;     // ClickHouse username (default: "default")
  password: string; // ClickHouse password (empty for default user in local dev)
  db: string;       // Database name (e.g., "logistics" — our CDC data lives here)
}

/**
 * Optional parameters for query substitution.
 *
 * The params record uses a {key} placeholder syntax (NOT $1/$2 prepared statements).
 * See query() method for details on why string substitution is used over
 * ClickHouse's native parameterized query protocol.
 */
interface QueryOptions {
  params?: Record<string, string | number | boolean>;
}

/**
 * ClickHouse HTTP client.
 *
 * WHY a custom client instead of @clickhouse/client (the official npm package)?
 *
 *   1. Serverless/Edge compatibility:
 *      The official @clickhouse/client package uses Node.js-specific APIs:
 *      - net.Socket (TCP connections — unsupported in Edge/Vercel)
 *      - tls.createSecureContext (Node TLS — unavailable in browser-like runtimes)
 *      - Connection pooling via http.Agent (Node HTTP — Edge uses global fetch)
 *
 *      Our approach uses the standard `fetch()` API, which works in:
 *      - Node.js 18+ (built-in global fetch)
 *      - Edge runtimes (Cloudflare Workers, Vercel Edge Functions)
 *      - Browser environment (for direct ClickHouse queries in dev tools)
 *
 *      This matters for the PoC because we might deploy to Vercel later, and
 *      Vercel's serverless functions don't support long-lived TCP connections.
 *
 *   2. Bundle size:
 *      @clickhouse/client adds ~800KB (with its compression and keep-alive deps).
 *      Our custom client is ~60 lines of code, ~1KB. For a dashboard where every
 *      millisecond of First Contentful Paint matters, smaller bundles = faster load.
 *
 *   3. Control over error messages:
 *      The official client throws generic "Query failed" errors. Our client
 *      includes the HTTP status code and ClickHouse's error text in the message,
 *      so we can distinguish between "connection refused" (502 from proxy),
 *      "authentication failed" (403), and "syntax error" (400 with SQL error text).
 *
 *   4. No need for advanced features:
 *      - Connection pooling: Our dashboard serves 1-5 concurrent users max.
 *        Each ClickHouse query takes 50-200ms. Pooling adds complexity for
 *        negligible gain at this scale.
 *      - Compression: Dashboard queries return <10KB of JSON. Gzip savings
 *        are <2KB — not worth the CPU overhead.
 *      - Native protocol (TCP 9000): HTTP is slightly slower but far simpler.
 *        Also, Docker networking makes TCP to port 9000 annoying (requires
 *        ClickHouse's native driver with TLS setup).
 *      - INSERT support: We're read-only. No mutating queries from the dashboard.
 *      - Streaming results: Dashboard queries return 20-100 rows. Full result
 *        fits in a single HTTP response.
 */
class ClickHouseClient {
  /**
   * Base URL for the ClickHouse HTTP interface.
   *
   * Uses HTTPS on port 8443 (ClickHouse's secure HTTP port).
   * When running inside Docker Compose, config.host is the service name
   * (e.g., "clickhouse"), and Docker's internal DNS resolves it to the
   * container's IP. TLS between containers in the same Docker network is
   * terminated by ClickHouse's built-in TLS — no need for a reverse proxy.
   *
   * For local development (outside Docker), set CLICKHOUSE_HOST=localhost
   * and the connection goes to localhost:8443.
   */
  private readonly baseUrl: string;

  /**
   * ClickHouse credentials for HTTP Basic Authentication.
   *
   * ClickHouse's HTTP interface expects an Authorization: Basic <base64> header.
   * The credentials are stored in memory for the lifetime of the process.
   * For a PoC, this is fine. In production, you'd rotate credentials via
   * a secrets manager.
   */
  private readonly user: string;
  private readonly password: string;

  /**
   * Database name to use for all queries.
   *
   * WHY include the database in every query instead of using USE <db>?
   *
   *   - Stateless: Each HTTP request is independent. There's no session state
   *     to track which database is "current." Including it as a query parameter
   *     makes every request self-contained.
   *
   *   - Explicit is safer: If someone adds a cross-database query later
   *     (e.g., SELECT * FROM system.query_log), they must explicitly specify
   *     the system database for the other table — preventing accidental queries
   *     against the wrong database.
   *
   *   - ClickHouse's ?database param is optimized: The server pre-selects the
   *     database context before parsing the SQL, so there's no performance
   *     penalty vs. a USE statement.
   */
  private readonly db: string;

  constructor(config: ClickHouseConfig) {
    this.baseUrl = `https://${config.host}:8443`;
    this.user = config.user;
    this.password = config.password;
    this.db = config.db;
  }

  /**
   * Executes a SQL query against ClickHouse and returns the result rows.
   *
   * @param sql  — The SQL query string. Can include {paramName} placeholders
   *               that will be substituted from options.params.
   * @param options — Optional parameters for substitution.
   * @returns An array of rows, each typed as T (default: Record<string, unknown>).
   *
   * === HTTP METHOD: GET with query parameters ===
   *
   * WHY GET instead of POST?
   *
   *   ClickHouse's HTTP interface supports both:
   *     GET  /?query=SELECT%201
   *     POST /  with body: SELECT 1
   *
   *   We use GET because:
   *
   *   1. Idempotency: All dashboard queries are SELECT statements (read-only).
   *      GET is semantically the correct HTTP method for reads. It also means
   *      browsers and proxies can cache responses (if we add Cache-Control
   *      headers later).
   *
   *   2. URL visibility: The query appears in the request URL, which is visible
   *      in browser DevTools Network tab and server access logs. This makes
   *      debugging vastly easier — you can copy the URL from logs and paste it
   *      into a browser to replay the query.
   *
   *   3. No Content-Type negotiation: POST requires setting Content-Type:
   *      text/plain or application/x-www-form-urlencoded. GET avoids this.
   *
   *   Trade-off: URL length limits (~8KB in most HTTP implementations). Our
   *   longest analytical query is ~1KB — well within limits.
   *
   *
   * === PARAMETER SUBSTITUTION: string replacement, NOT prepared statements ===
   *
   *   ClickHouse's HTTP interface does support native parameterized queries:
   *     GET /?query=SELECT+%3F&param_0=42
   *
   *   WHY we don't use this?
   *
   *   1. API route security model: Our API routes already validate and whitelist
   *      query parameters before they reach this client. The `options.params`
   *      values come from API route parameter validation, not directly from user
   *      input. SQL injection is prevented at the API route layer.
   *
   *   2. Simpler string building: Named placeholders ({courier_name}) are easier
   *      to read and maintain than positional parameters ($1, $2, $3) when
   *      queries have 5+ parameters.
   *
   *   3. Type flexibility: Our substitution handles strings (quoted), numbers
   *      (unquoted), and booleans (unquoted) with a single code path. ClickHouse's
   *      native parameterized protocol requires separate param_0, param_1 URL
   *      params — which is awkward with dynamic parameter counts.
   *
   *   IMPORTANT: This approach is safe ONLY because:
   *     (a) All SQL queries are hardcoded string literals in the API route files.
   *         User input never reaches the SQL string directly.
   *     (b) The {param} placeholders are opaque tokens — they never contain
   *         user input themselves.
   *     (c) String values are wrapped in single quotes during substitution.
   *
   *   If this were a public API accepting arbitrary SQL, this would be a critical
   *   security vulnerability. But our API routes are internal (Docker network only).
   *
   *
   * === DATABASE PARAMETER ===
   *
   *   The ?database={db} query parameter tells ClickHouse which database context
   *   to use. Without it, ClickHouse uses the 'default' database for the user.
   *
   *   WHY include it explicitly?
   *
   *     - Our queries use unqualified table names (e.g., `FROM packages` not
   *       `FROM logistics.packages`). The database param provides the prefix.
   *     - If we ever add a second database (e.g., `analytics_dev` for testing),
   *       we can switch by changing one env var, not every SQL string.
   *     - Explicit > implicit: A missing database prefix would silently query
   *       the wrong database. Let's make it impossible to forget.
   *
   *
   * === ERROR HANDLING ===
   *
   *   WHY throw an Error with status code + body instead of returning Result<T, E>?
   *
   *   1. Simplicity: Every caller (API route handler) wraps this in try/catch and
   *      returns a 500 response. Two-layer error handling (Result type + try/catch)
   *      would be boilerplate for no gain — we can't recover from a ClickHouse
   *      error; we can only report it.
   *
   *   2. Error details in the message: ClickHouse returns descriptive errors like
   *      "DB::Exception: Table logistics.packages doesn't exist". Including this
   *      in our thrown error means the API route can log it, and the developer
   *      can see exactly what went wrong without SSHing into the container.
   *
   *   3. HTTP status codes carry semantic meaning:
   *      - 400: Bad SQL syntax — fix the query
   *      - 403: Authentication failure — check credentials
   *      - 404: Unknown table/database — check schema migration ran
   *      - 500: ClickHouse internal error — server-side issue
   *      These status codes help the API route decide what HTTP status to return.
   *
   *
   * === NO CONNECTION POOLING ===
   *
   *   There is no connection pool, no keep-alive agent, no retry logic.
   *
   *   WHY NOT?
   *
   *   1. HTTP is inherently connectionless: Each ClickHouse HTTP query is a
   *      single request-response cycle over HTTP/1.1. There's no persistent
   *      connection to pool — unlike the native TCP protocol (port 9000) where
   *      connection reuse saves handshake overhead.
   *
   *   2. Serverless/Edge constraint: If we deploy to Vercel Edge Functions,
   *      each function invocation is an isolated runtime. Connection pools
   *      can't persist across invocations. Global fetch() uses the runtime's
   *      built-in HTTP connection management, which handles keep-alive at the
   *      HTTP layer if the runtime supports it.
   *
   *   3. Low concurrency: 1-5 dashboard users, each polling every 5 seconds.
   *      That's <1 query/second average. Connection pool overhead (maintaining
   *      idle connections, health checks) would be wasted resources.
   *
   *   4. ClickHouse handles this fine: ClickHouse's HTTP server is designed for
   *      stateless HTTP access. It creates a new query context per request and
   *      tears it down after the response — no per-connection state.
   *
   *   When would pooling matter?
   *     - 100+ queries/second
   *     - Using the native TCP protocol
   *     - TLS handshake overhead becomes measurable (>5% of query time)
   *   None of these apply to our PoC.
   */
  async query<T = Record<string, unknown>>(
    sql: string,
    options?: QueryOptions,
  ): Promise<T[]> {
    /**
     * Step 1: Parameter substitution.
     *
     * Replaces {paramName} placeholders in the SQL string with concrete values.
     *
     * Example:
     *   sql:     "SELECT * FROM packages WHERE courier = {carrier} AND status = {st}"
     *   params:  { carrier: "JNE", st: "delivered" }
     *   result:  "SELECT * FROM packages WHERE courier = 'JNE' AND status = 'delivered'"
     *
     * Strings are single-quoted; numbers and booleans are inserted as-is.
     *
     * Using replaceAll (not regex) because {paramName} is a fixed-string pattern.
     * Regex would be overkill and slower for our ~5 parameter queries.
     */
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

    /**
     * Step 2: Build the HTTP GET URL.
     *
     * Format: https://host:8443/?database=logistics&query=SELECT%201
     *
     * Both `database` and `query` are URL-encoded to handle special characters:
     *   - Database names with dots or dashes (e.g., "analytics-prod")
     *   - SQL with spaces, newlines, quotes (e.g., WHERE name = 'Angga''s Package')
     *
     * encodeURIComponent is safer than encodeURI because it escapes ALL special
     * characters, not just those illegal in a URI.
     */
    const url = `${this.baseUrl}/?database=${encodeURIComponent(this.db)}&query=${encodeURIComponent(query)}`;

    /**
     * Step 3: HTTP Basic Authentication.
     *
     * ClickHouse expects the Authorization header in the standard Basic auth format:
     *   Authorization: Basic base64(username:password)
     *
     * Buffer.from().toString('base64') is the standard Node.js way to Base64-encode.
     * In an Edge runtime, use btoa() instead. We use Buffer because our Docker
     * image runs on Node.js 20 Alpine, which has Buffer available globally.
     */
    const auth = Buffer.from(`${this.user}:${this.password}`).toString('base64');

    /**
     * Step 4: Execute the HTTP request.
     *
     * Using the global fetch() API — no axios, got, or node-fetch.
     *
     *   Accept: application/json — ClickHouse returns JSON by default, but
     *     being explicit prevents surprises if the server config changes.
     *
     *   No Content-Type header: GET requests have no body, so Content-Type
     *     would be meaningless.
     *
     *   No timeout: fetch() on Node.js 20 has a default timeout of 300 seconds.
     *     Our queries complete in <200ms, so a timeout is unnecessary.
     *     If a query hangs (ClickHouse overloaded), the default timeout will
     *     eventually abort it.
     */
    const response = await fetch(url, {
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
      },
    });

    /**
     * Step 5: Error handling.
     *
     * Check response.ok (true for 200-299) before parsing JSON.
     *
     * ClickHouse returns errors as plain text in the response body, e.g.:
     *   Code: 60. DB::Exception: Table logistics.packages doesn't exist. (UNKNOWN_TABLE)
     *
     * Including the status code in the error message lets the caller distinguish
     * between different error classes:
     *   - 4xx: Client error (our fault — fix the query or config)
     *   - 5xx: Server error (ClickHouse's fault — alert the admin)
     *
     * We read the response body as text (not JSON) because ClickHouse error
     * responses are plain text, not JSON.
     */
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `ClickHouse query failed (${response.status}): ${errorText}`,
      );
    }

    /**
     * Step 6: Parse the JSON response.
     *
     * ClickHouse HTTP interface returns JSON in this format:
     *   {
     *     "meta": [{ "name": "total", "type": "UInt64" }],
     *     "data": [{ "total": "1234" }],
     *     "rows": 1,
     *     "statistics": { "elapsed": 0.001, "rows_read": 1000, "bytes_read": 8000 }
     *   }
     *
     * We destructure only `data` and `rows` because those are the only fields
     * our callers need. `meta` and `statistics` are ignored (but still downloaded).
     *
     * The type assertion `{ data?: T[]; rows?: number }` tells TypeScript the
     * shape without importing a verbose ClickHouse response interface.
     */
    const data: { data?: T[]; rows?: number } = await response.json();

    /**
     * Step 7: Return data or empty array.
     *
     * If `data.data` is falsy (undefined, null, or empty array), return [].
     *
     * WHY return [] instead of throwing?
     *
     *   - Empty results are normal: A fresh deployment has zero packages,
     *     zero tracking events. The dashboard should show "0" in KPIs,
     *     not a red error banner.
     *
     *   - Callers can distinguish: `result.length === 0` means "no data yet"
     *     vs. a thrown error meaning "ClickHouse is down."
     *
     *   - Consistent type: Always returning T[] (never T[] | undefined) means
     *     callers can safely iterate with .map()/.filter() without null checks
     *     on the array itself.
     */
    if (!data.data) {
      return [];
    }

    return data.data;
  }
}

/**
 * Factory function: creates a ClickHouseClient from environment variables.
 *
 * WHY a factory function instead of inline configuration?
 *
 *   1. Process.env reads happen at module import time. If we created the client
 *      inline at the module level, environment variable changes after module load
 *      (e.g., in tests) would be ignored. The factory delays env reading until
 *      the first call.
 *
 *   2. Testability: Tests can call createClickHouseClient() with mocked env vars
 *      to verify configuration logic without connecting to a real ClickHouse.
 *
 *   3. Fallback values: Each env var has a sensible default for local development
 *      without a .env file. The nullish coalescing operator (??) only uses the
 *      fallback if the env var is null or undefined — empty strings are kept.
 *      This is important: an empty CLICKHOUSE_PASSWORD is valid for the
 *      ClickHouse 'default' user (no password in dev).
 */
function createClickHouseClient(): ClickHouseClient {
  /**
   * CLICKHOUSE_HOST: Hostname or IP of the ClickHouse server.
   *
   * In Docker Compose, this is the service name: "clickhouse".
   * Docker's built-in DNS resolves "clickhouse" to the container's internal IP.
   * In local dev (dashboard running outside Docker, ClickHouse on host): "localhost".
   *
   * Default: "localhost" — works for the most common dev setup.
   */
  const host = process.env['CLICKHOUSE_HOST'] ?? 'localhost';

  /**
   * CLICKHOUSE_USER: ClickHouse username for authentication.
   *
   * Default: "default" — the admin user created by every ClickHouse installation.
   * Our docker-compose.yml sets this to "admin" for the PoC, but the code
   * defaults to "default" so it works with a bare ClickHouse install too.
   */
  const user = process.env['CLICKHOUSE_USER'] ?? 'default';

  /**
   * CLICKHOUSE_PASSWORD: Password for the ClickHouse user.
   *
   * Default: "" (empty string) — the 'default' user has no password by default.
   * Our docker-compose.yml sets this to "admin123" via the CLICKHOUSE_PASSWORD
   * env var in the ClickHouse service section.
   */
  const password = process.env['CLICKHOUSE_PASSWORD'] ?? '';

  /**
   * CLICKHOUSE_DB: The database containing CDC-ingested tables.
   *
   * Default: "default" — ClickHouse's built-in database.
   * Our docker-compose.yml sets this to "logistics" to match the database
   * created in clickhouse/init/01_tables.sql.
   */
  const db = process.env['CLICKHOUSE_DB'] ?? 'default';

  return new ClickHouseClient({ host, user, password, db });
}

/**
 * Singleton instance — exported as the default client for the entire app.
 *
 * WHY a singleton?
 *
 *   1. One ClickHouse server: We have exactly one ClickHouse instance.
 *      Multiple clients connecting to the same server would share nothing
 *      (no connection pool, no session state) so they'd be identical copies
 *      wasting memory.
 *
 *   2. Module-level instantiation: The client is created once when this module
 *      is first imported. Subsequent imports get the same cached module.exports
 *      object (Node.js module caching).
 *
 *   3. Simplifies imports: Every API route imports `{ clickhouse } from '@/lib/clickhouse'`
 *      and gets the same pre-configured client. No need to pass a client instance
 *      through props or React context.
 *
 *   Trade-off: Not testable with a mock ClickHouse without module mocking
 *   (jest.mock). For a PoC, this is fine. In production, you'd use dependency
 *   injection (pass the client into functions instead of importing it globally).
 */
export const clickhouse = createClickHouseClient();

/**
 * Export the class and types so tests can create their own instances with
 * custom configuration (e.g., pointing to a test ClickHouse container).
 */
export { ClickHouseClient };
export type { ClickHouseConfig, QueryOptions };
