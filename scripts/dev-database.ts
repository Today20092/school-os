// What a worktree calls its own: the databases `pnpm dev` and the browser checks seed and `pnpm worktrees prune`
// drops, and the browser checks' port. All come from its folder, so worktrees never share them.
import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";

const folderHash = (worktree: string) =>
  createHash("sha256")
    .update(`${resolve(worktree)}${sep}`)
    .digest("hex")
    .slice(0, 8);

export const devDatabase = (worktree: string) => `school_os_dev_${folderHash(worktree)}`;
export const e2eDatabase = (worktree: string) => `school_os_e2e_${folderHash(worktree)}`;

/** Every database a worktree may have. */
export const worktreeDatabases = (worktree: string) => {
  const dev = devDatabase(worktree);
  const e2e = e2eDatabase(worktree);
  return [`${dev}_control`, dev, `${e2e}_control`, `${e2e}_new`, e2e];
};

/**
 * The browser checks' port, 20000 to 31999: below the ports systems hand out as free ones (32768 and up).
 * Always the same, so a run stops at the busy port instead of reseeding a school that is being tested in
 * the same worktree. Two folders can share a port; then only one of them can run at a time.
 */
export const e2ePort = (worktree: string) =>
  20_000 + (Number.parseInt(folderHash(worktree), 16) % 12_000);
