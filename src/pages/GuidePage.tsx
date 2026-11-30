import React from 'react';
import { renderMarkdown } from '../lib/markdown';
// Vite `?raw` import: the page always reflects the top-level USER_GUIDE.md
// verbatim, so there is one source of truth for the guide's content. It is
// bundled at build time; `@root` is an absolute alias (vite.config.extensions).
import guideSource from '@root/USER_GUIDE.md?raw';

/**
 * Screenshots live in public/images/, and the guide links them as
 * `public/images/<file>`: that path is right relative to the top-level
 * USER_GUIDE.md, so the images show on GitHub and in any Markdown viewer.
 * The app serves public/ at its root, so in-app the `public/` prefix is
 * dropped. The result is a relative path (no leading slash). The app is
 * hash-routed, so the document URL never changes between routes and the path
 * resolves even when the app is installed under a DHIS2 instance subpath.
 */
const resolvedSource = guideSource.replace(/\]\((?:\.\/)?public\//g, '](');

/**
 * In-app rendering of the top-level USER_GUIDE.md, reachable from the nav bar.
 * Kept in-app (rather than linking out to GitHub) so it's available to field
 * users without external connectivity, consistent with the app's
 * offline-first posture elsewhere (search index, dataStore caching).
 */
export const GuidePage: React.FC = () => (
  <div className="page page--guide">
    <div className="guide">{renderMarkdown(resolvedSource)}</div>
  </div>
);
