/**
 * Next.js configuration for the Logistics CDC Dashboard.
 *
 * This config is intentionally minimal — Next.js 14 App Router's defaults are
 * already well-suited for a data dashboard. Only one non-default option is set.
 *
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  /**
   * output: 'standalone'
   *
   * Generates a self-contained build in .next/standalone/ that bundles its own
   * minimal Node.js HTTP server. This is THE critical option for Docker deployment.
   *
   * WHY standalone (not a custom server, not Nginx reverse proxy)?
   *
   *   1. Docker-first: The standalone output includes everything needed to run —
   *      no need to install node_modules into the runtime image. The Dockerfile
   *      simply COPYs the standalone directory and runs `node server.js`.
   *
   *   2. No Nginx needed: For a PoC dashboard serving internal analytics, we don't
   *      need Nginx for SSL termination, gzip, or static asset caching. The Next.js
   *      production server handles compression and caching headers internally.
   *
   *   3. Simpler monitorability: Docker Compose health checks, `docker logs`, and
   *      container orchestration all expect a single process. A standalone Node
   *      process is easier to monitor than a Node + Nginx duo.
   *
   *   4. Port consistency: The server binds to 3000 (Next.js default), and
   *      Docker Compose remaps to host:9000. No port configuration needed.
   *
   * Alternative: output: 'export' — would produce static HTML files, but our
   * dashboard has API routes (server-side ClickHouse query proxies) that require
   * a running Node.js server. Static export is incompatible with API routes.
   *
   * Alternative: output: undefined (default) — works but requires copying the full
   * .next/ directory AND node_modules into the runtime image, bloating the image.
   * The standalone output extracts only the production dependencies needed at runtime.
   */
  output: 'standalone',
};

module.exports = nextConfig;
