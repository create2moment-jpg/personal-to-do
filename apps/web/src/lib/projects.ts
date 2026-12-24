/** Shared by the Projects list and a project's page (B-179). */
export const PROJECT_COLORS = ["#5b5ee6", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#d946ef", "#64748b"];
export const projectHref = (id: string) => `#/project/${encodeURIComponent(id)}`;
export const openProject = (id: string) => void (window.location.hash = projectHref(id));
