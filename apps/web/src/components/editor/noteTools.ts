import type { Extensions } from "@tiptap/core";
import { BlockKeys } from "./blockKeys";
import { Folding } from "./folding";
import { Highlights } from "./highlight";

/** What the live editor has on top of `noteExtensions()` (which decides how a note is read and written): tools only, none of them changes the Markdown rules. */
export const noteTools = (note?: { id: string; locked?: boolean } | null): Extensions => [Folding.configure({ noteId: note?.id ?? null, locked: !!note?.locked }), BlockKeys, Highlights];
