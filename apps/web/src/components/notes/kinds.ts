import { BookOpen, Briefcase, FileText, FolderKanban, GraduationCap, LayoutTemplate, Lightbulb, type LucideIcon, Users, Wrench } from "lucide-react";
import type { NoteKind } from "../../lib/types";

export const KIND_META: Record<NoteKind, { label: string; icon: LucideIcon }> = {
  general: { label: "Note", icon: FileText },
  journal: { label: "Journal", icon: BookOpen },
  meeting: { label: "Meeting", icon: Users },
  technical: { label: "Technical", icon: Wrench },
  project: { label: "Project", icon: FolderKanban },
  idea: { label: "Idea", icon: Lightbulb },
  learning: { label: "Learning", icon: GraduationCap },
  career_evidence: { label: "Career evidence", icon: Briefcase },
  template: { label: "Template", icon: LayoutTemplate },
};
