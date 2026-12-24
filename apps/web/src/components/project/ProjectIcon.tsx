import { readableOn } from "../../lib/contrast";
import type { Project } from "../../lib/types";

export function ProjectIcon({ project, className = "" }: { project: Project; className?: string }) {
  const color = project.color ?? "#64748b";
  return (
    <div className={`project-icon${project.emoji ? " emoji" : ""} ${className}`} style={project.emoji ? undefined : { background: color, color: readableOn(color) }} aria-hidden>
      {project.emoji ?? project.name[0]}
    </div>
  );
}
