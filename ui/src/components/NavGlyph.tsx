import type { PageKey } from '../types';

const glyphs = {
  overview: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="2" />
      <rect x="14" y="12" width="7" height="9" rx="2" />
      <path d="M3 16h7v3q0 2-2 2H5q-2 0-2-2z" />
      <path className="detail" d="m17.5 2 1.4 3.1L22 6.5l-3.1 1.4-1.4 3.1-1.4-3.1L13 6.5l3.1-1.4z" />
    </>
  ),
  accounts: (
    <>
      <circle cx="9" cy="8" r="4" />
      <path d="M2 20a7 6 0 0 1 14 0Z" />
      <path className="detail" fill="none" d="M16 5a3.5 3.5 0 0 1 0 7m2 3q4 1 4 5" />
    </>
  ),
  fusion: (
    <>
      <path d="M13 2.5a9.5 9.5 0 1 0 8.5 10.6H13Z" />
      <path className="detail" d="M16 3a8 8 0 0 1 5.5 7H16Z" />
    </>
  ),
  codex: (
    <>
      <path d="M9 3 3 6.5v11L9 21m6 0 6-3.5v-11L15 3" />
      <path className="detail" fill="none" d="m7.5 9 3 3-3 3m5 0h4" />
    </>
  ),
  network: (
    <>
      <path fill="none" d="M5 5a10 10 0 0 0 0 14m14 0a10 10 0 0 0 0-14M8 8a6 6 0 0 0 0 8m8 0a6 6 0 0 0 0-8" />
      <circle className="detail" cx="12" cy="12" r="1.8" />
    </>
  ),
  diagnostics: (
    <>
      <rect x="2.5" y="3.5" width="19" height="17" rx="5" />
      <path className="detail" fill="none" d="M5.5 12H8l2-4 3.3 8 2-4h3.2" />
    </>
  ),
  settings: (
    <>
      <path d="M3 7h18M3 17h18" />
      <circle className="detail" cx="8" cy="7" r="3.1" />
      <circle className="detail" cx="16" cy="17" r="3.1" />
    </>
  ),
};

export function NavGlyph({ name }: { name: PageKey }) {
  return (
    <svg
      className="nav-glyph"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      aria-hidden
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="color-mix(in srgb, currentColor 9%, transparent)"
    >
      {glyphs[name]}
    </svg>
  );
}
