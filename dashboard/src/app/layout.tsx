/**
 * Root Layout — the outermost React Server Component rendered for every route.
 *
 * In Next.js App Router, the root layout is the shell that wraps all pages.
 * It sets up:
 *   1. HTML document structure (<html>, <body>)
 *   2. Font loading (via next/font — no FOUT, no layout shift)
 *   3. Global CSS imports (Tailwind preflight is NOT used — we use custom CSS)
 *   4. Metadata for SEO and browser tab display
 *
 * This component runs ONCE at request time on the server (Server Component).
 * It does NOT re-render on the client — only the `{children}` slot (the page
 * content) is client-hydrated.
 */

import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';

/**
 * Inter font — loaded via next/font/google.
 *
 * WHY next/font instead of a <link> in the HTML <head> or @font-face in CSS?
 *
 *   1. Zero layout shift (CLS = 0):
 *      next/font self-hosts the font files at build time. The browser doesn't
 *      need to make a separate request to Google Fonts servers, eliminating the
 *      flash of unstyled text (FOUT) or flash of invisible text (FOIT) that
 *      occurs when fonts load from an external CDN.
 *
 *      This is critical for a monitoring dashboard: KPIs, chart labels, and
 *      timestamps use Inter. If the font shifts, the entire dashboard layout
 *      jiggles on first load — making it look unpolished and unprofessional.
 *
 *   2. Automatic subsetting:
 *      `subsets: ['latin']` tells next/font to download ONLY the Latin glyphs.
 *      The full Inter font is ~300KB. The Latin subset is ~40KB — a 7.5x reduction.
 *      For a dashboard that only displays Latin characters (English, numbers,
 *      symbols), this saves 260KB of wasted download.
 *
 *      Additional subsets (cyrillic, greek, vietnamese) are NOT included because
 *      our logistics PoC uses Indonesian city names and English labels — both
 *      covered by the Latin subset.
 *
 *   3. Font-display: swap (automatic):
 *      next/font sets `font-display: swap` automatically. This means:
 *        - The browser renders text immediately using the fallback system font
 *          (Specified in globals.css: -apple-system, BlinkMacSystemFont, etc.)
 *        - Once Inter finishes loading, the browser swaps the font in-place
 *        - No invisible text period — users see content immediately
 *
 *      For a dashboard, this matters because users often reload during incidents.
 *      If the font blocks rendering for 3 seconds, the user can't see KPIs.
 *
 *   4. Build-time optimization:
 *      The font is downloaded at `next build` time and bundled into the .next
 *      output. At runtime, it's served as a static file from the same origin —
 *      no CORS issues, no third-party dependency on Google's CDN uptime.
 *
 * WHY Inter specifically?
 *
 *   - Designed for screens (not print): Inter's x-height and letter spacing are
 *     optimized for reading on digital displays — ideal for a dashboard.
 *   - Tabular figures: Inter's numbers are monospaced by default (`tnum` feature).
 *     This means "1,234" and "9,999" take the same horizontal space, so KPI
 *     cards don't shift when values change during auto-refresh.
 *   - Variable font: Inter is a variable font (weight axis from 100 to 900).
 *     One font file covers all weights — no need for separate Light (300),
 *     Regular (400), Medium (500), Bold (700) files.
 *   - Default Next.js font: Inter has been Next.js's default recommendation
 *     since v13. It's well-tested with the framework.
 */
const inter = Inter({ subsets: ['latin'] });

/**
 * Page metadata — rendered into the HTML <head> as <meta> and <title> tags.
 *
 * WHY export metadata instead of using <Head> or <title> JSX elements?
 *
 *   1. Automatic merging:
 *      Child pages can export their own `metadata` objects, and Next.js merges
 *      them with the root metadata. If a child page sets `title: 'KPI Dashboard'`,
 *      the final title becomes "KPI Dashboard" — not "Logistics CDC Dashboard".
 *      This enables per-page SEO without prop-drilling titles.
 *
 *   2. Server-only:
 *      Metadata is resolved on the server at request time. It doesn't add any
 *      JavaScript to the client bundle. The `Metadata` type from 'next' is a
 *      compile-time-only import — it's stripped from the output.
 *
 *   3. Static at build time:
 *      Because `metadata` is a top-level exported const (not a function), Next.js
 *      can evaluate it at build time and inline the values into the static HTML.
 *      No runtime computation needed.
 *
 * We only set `title` because this is a PoC dashboard. Other metadata fields
 * (description, openGraph, twitter) would be added for a production deployment.
 */
export const metadata: Metadata = {
  title: 'Logistics CDC Dashboard',
};

/**
 * RootLayout — the top-level React component.
 *
 * Renders the HTML shell: <html lang="en"> with the Inter font applied to <body>.
 *
 * WHY lang="en"?
 *
 *   - Accessibility: Screen readers use the `lang` attribute to select the
 *     correct pronunciation engine. English labels ("Packages Delivered",
 *     "Average Delivery Time") would be mispronounced if the lang were
 *     incorrectly set to another language.
 *   - Automatic translation: Browsers offer "Translate this page" based on
 *     the `lang` attribute. Setting it correctly means users who don't read
 *     English see the option to translate.
 *   - Hyphenation: CSS `hyphens: auto` uses the `lang` attribute to determine
 *     hyphenation rules. English hyphenation rules differ from, e.g., German.
 *
 * WHY `className={inter.className}` on <body> instead of a CSS class?
 *
 *   next/font's `.className` is a generated CSS class name that applies the
 *   font-family to this element and all descendants. It also includes a CSS
 *   variable for the font that can be referenced in child components (though
 *   we don't need that for a single-font dashboard).
 *
 *   Using `.className` is preferred over `.style.fontFamily` because:
 *     - It includes the fallback font stacks automatically
 *     - It enables the `font-display: swap` optimization
 *     - It's tree-shakeable — unused font weights are stripped
 *
 * WHY a Server Component (no 'use client' directive)?
 *
 *   The layout is a React Server Component (RSC) by default. It renders on the
 *   server and sends static HTML to the browser. The `{children}` slot receives
 *   client components (like the dashboard page with interactive charts) that are
 *   hydrated separately. This pattern — static shell + interactive islands — is
 *   the core architecture of Next.js App Router.
 *
 *   Benefits for a dashboard:
 *     - The HTML shell (DOCTYPE, head, body tag) is zero JavaScript
 *     - First paint is pure HTML — no JS blocking
 *     - The browser can start loading fonts/CSS while React hydrates the children
 */
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className={inter.className}>{children}</body>
    </html>
  );
}
