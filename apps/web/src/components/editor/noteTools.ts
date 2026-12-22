import type { Extensions } from "@tiptap/core";
import { BlockKeys } from "./blockKeys";
import { Highlights } from "./highlight";

/** What the live editor has on top of `noteExtensions()` (which decides how a note is read and written): tools only, none of them changes the Markdown rules. */
export const noteTools = (): Extensions => [BlockKeys, Highlights];
