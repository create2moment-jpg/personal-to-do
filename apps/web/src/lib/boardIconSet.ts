/** The whole installed icon set (lucide). Only ever imported when it is needed (lib/boardIcons), so that it is a file of
 *  its own that the app does not load otherwise. */
import { icons } from "lucide-react";
import type { ForwardRefExoticComponent, ReactElement } from "react";

export type IconNode = [string, Record<string, string>][];
type Drawn = ForwardRefExoticComponent<object> & { render: (props: object, ref: null) => ReactElement<{ iconNode: IconNode }> };

/** Every icon by its name, as the shapes it is drawn from. */
export const ICON_NODES: ReadonlyMap<string, IconNode> = new Map(Object.entries(icons).map(([name, c]) => [name, (c as unknown as Drawn).render({}, null).props.iconNode]));
