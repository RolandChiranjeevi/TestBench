import { Navigate, useParams, useSearchParams } from "react-router-dom";

/** The old Automated tests page is gone: its tests are on their cases, the ones without a case are a view of Test cases. The old addresses still work. */
export function AutomatedPage() {
  const { pid } = useParams();
  const [params] = useSearchParams();
  if (params.get("view") === "requests") return <Navigate to={`/p/${pid}/requests`} replace />; // the old address of the Requests page
  const next = new URLSearchParams({ view: "tests" });
  for (const k of ["filter", "q"]) { const v = params.get(k); if (v) next.set(k, v); }
  if (params.get("filter") === "unlinked") next.delete("filter");
  else if (!params.get("filter")) next.set("filter", "all"); // the old page listed every test
  return <Navigate to={`/p/${pid}/cases?${next}`} replace />;
}
