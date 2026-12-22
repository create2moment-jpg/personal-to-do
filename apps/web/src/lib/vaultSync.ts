// Words for the vault's copy in a private Git repository: what to do about a login that does not work, and the warnings.

export interface HelpStep {
  text: string;
  /** To copy into a terminal. Shown only, the app never runs it. */
  command?: string;
}

/** The same sentences as `WARNINGS` in domain/vault_sync.py (a test compares them): a computer without a vault cannot ask for them. */
export const SYNC_WARNINGS = [
  "The other place keeps every version for ever, also what you delete later. Treat the encrypted file as if strangers could read it: only its passphrase protects it.",
  "Changing the passphrase later does not protect what is already there: old versions still open with the old passphrase. If a passphrase was exposed, change the passwords inside the vault.",
  "The times of the commits show when each save was made.",
  "The private repository must be used for nothing else.",
];

export interface Place {
  kind: "ssh" | "https" | "folder" | null;
  /** The command that tries the ssh login; empty when the address is not plain enough to put into a command. */
  ssh: string;
  host: string;
}

/** What the typed address points to. Only letters that are safe in a command are repeated in one. */
export function placeOf(address: string): Place {
  const a = address.trim();
  const url = /^(ssh|https):\/\/(?:([\w.+-]+)@)?([A-Za-z0-9][\w.-]*)(?::(\d+))?\//i.exec(a);
  if (url && url[1]!.toLowerCase() === "https") return { kind: "https", ssh: "", host: url[3]! };
  if (url) return { kind: "ssh", ssh: `ssh -T ${url[4] ? `-p ${url[4]} ` : ""}${url[2] ? `${url[2]}@` : ""}${url[3]}`, host: url[3]! };
  if (/^(\/|~\/|file:)/.test(a)) return { kind: "folder", ssh: "", host: "" };
  const scp = /^(?:([\w.+-]+)@)?([A-Za-z0-9][\w.-]*):(?!\/\/)./.exec(a);
  if (scp) return { kind: "ssh", ssh: `ssh -T ${scp[1] ? `${scp[1]}@` : ""}${scp[2]}`, host: scp[2]! };
  return { kind: null, ssh: "", host: "" };
}

/** What to do now, step by step, after the server said why it did not work (`reason`). Empty: its sentence is enough. */
export function loginHelp(reason: string, place: Place): HelpStep[] {
  const host = place.host || "the other server";
  const tryIt = place.ssh ? [{ text: "Try the login in a terminal. When it greets you by name, or only says that it offers no shell, it works:", command: place.ssh }] : [];
  if (reason === "no_access" && place.kind === "https") {
    return [
      { text: `${host} takes no account password here. It needs an access token with the right to write, saved by Git on this computer.` },
      { text: "See whether Git saves logins on this computer. If this prints nothing, it does not:", command: "git config --global credential.helper" },
      { text: "Often easier: use the SSH address of the repository (it starts with git@) and an SSH key." },
    ];
  }
  if (reason === "no_access") {
    return [
      { text: "If you have no SSH key yet, make one in a terminal:", command: "ssh-keygen -t ed25519" },
      { text: `Copy its public part and add it to your account on ${host}, under “SSH keys”:`, command: "cat ~/.ssh/id_ed25519.pub" },
      { text: "If the key has a passphrase of its own, unlock it once after each start of the computer:", command: "ssh-add" },
      ...tryIt,
      { text: "If the login works, your account may read the repository but not write to it. Allow that on the other side." },
    ];
  }
  if (reason === "host_key") {
    return [
      { text: "Connect once in a terminal:", command: place.ssh || undefined },
      { text: `It shows a fingerprint. Compare it with the one ${host} publishes on its website, and type yes only if they are the same.` },
      { text: "If it says that the identification has changed, stop: the server may have a new key, or somebody is in between. Ask its owner first." },
    ];
  }
  if (reason === "not_found" && place.kind === "folder") return [{ text: "A folder has to be made into an empty repository first, in a terminal:", command: "git init --bare /full/path/vault.git" }];
  if (reason === "not_found") {
    return [
      { text: "Compare the address with the one on the page of the repository, letter by letter." },
      { text: "A private repository also looks like “not there” when this computer logs in as somebody else." },
      ...tryIt,
    ];
  }
  if (reason === "offline" || reason === "timeout") return [{ text: `Is this computer online, and is ${host} spelled right? A company network or VPN can block it.` }];
  return [];
}
