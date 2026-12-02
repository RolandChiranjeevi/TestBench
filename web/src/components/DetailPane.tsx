import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./Button";

/**
 * The side panel every detail view uses (test cases, bug reports, observations): the list stays on the left, a click opens the panel, Esc or the cross closes it.
 * It sits in a `.split` next to a `.pane`; on narrow screens the styles turn it into a sheet over the page with a backdrop.
 */
export function DetailPane({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".overlay")) return; // a dialog on top has its own Esc
      const t = e.target as HTMLElement | null;
      if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return; // Esc inside a field is not "close the panel"
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <>
      <div className="detail-backdrop" onClick={onClose} />
      <aside className="detail-pane" aria-label={label}>{children}</aside>
    </>
  );
}

/** The top row of the panel: what it is (a key, an origin), a status, then the actions as icons, then close. */
export function DetailHeader({ id, status, actions, onClose }: { id: ReactNode; status?: ReactNode; actions?: ReactNode; onClose: () => void }) {
  return (
    <div className="topbar" style={{ position: "sticky", top: 0, background: "var(--bg)", zIndex: 2 }}>
      {id}
      {status}
      <span className="spacer" />
      {actions}
      <Button variant="ghost" size="sm" icon onClick={onClose} title="Close (Esc)" aria-label="Close"><X size={14} /></Button>
    </div>
  );
}

/** The content under the header: the same padding and gap in every panel. */
export function DetailBody({ children }: { children: ReactNode }) {
  return <div className="detail-body">{children}</div>;
}
