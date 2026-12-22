import { useSignedUrl } from "../../lib/bind";

/** A picture on a board: behind the API, so its address is signed (see lib/bind.ts). */
export function BoardImage({ name }: { name: string }) {
  const src = useSignedUrl(`/api/boards/files/${name}`);
  return <img className="b-img" src={src} alt="" draggable={false} />;
}
