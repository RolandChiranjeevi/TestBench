import { Link, useParams } from "react-router-dom";

// Every import is made in Settings, Import (UI round 2026-12-01). A page that shows what an import brings links there, to the section that imports it.
export type ImportSection = "results" | "audit" | "requirements";
export const importPath = (pid: string | number, section: ImportSection) => `/p/${pid}/settings/import#${section}`;

/** The line an empty page shows in place of an import button. */
export function ImportHint({ section }: { section: ImportSection }) {
  const { pid } = useParams();
  return (
    <span className="muted" data-import-hint={section}>
      Import in <Link to={importPath(pid!, section)} style={{ color: "var(--accent-text)" }}>Settings → Import</Link>
    </span>
  );
}
