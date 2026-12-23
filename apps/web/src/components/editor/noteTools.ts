import type { Extensions } from "@tiptap/core";
import { BlockKeys } from "./blockKeys";
import { NoteFindMarks } from "./find";
import { Folding } from "./folding";
import { Highlights } from "./highlight";
import { LineMarks } from "./lineMarks";
import { PictureUploads } from "./pictureUploads";
import { TableKeys } from "./tableKeys";
import { TaskTie } from "./taskTie";
import { TextFormatKeys } from "./textFormats";

// `configure({})` makes an own copy: a shared one also shares its storage, and with two notes side by side the keys then act on the other note.
/** What the live editor has on top of `noteExtensions()` (which decides how a note is read and written): tools only, none of them changes the Markdown rules. */
export const noteTools = (note?: { id: string; locked?: boolean } | null): Extensions => [Folding.configure({ noteId: note?.id ?? null, locked: !!note?.locked }), BlockKeys.configure({}), TextFormatKeys.configure({}), Highlights, TaskTie.configure({}), PictureUploads.configure({ noteId: note?.id ?? "" }), TableKeys.configure({}), NoteFindMarks.configure({}), LineMarks.configure({})];
