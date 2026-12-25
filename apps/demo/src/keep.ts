type Cookies = [string, string][];

/**
 * Saves the school and who is signed in to it, whenever either changed. The cookies are read before
 * the school is copied: read after it, they could name a sign-in the copy doesn't have, and the tab
 * that opens the copy would show the sign-in page (issue 998).
 */
export function keeper<Copy>({
  cookies,
  copy,
  save,
}: {
  cookies: () => Cookies;
  /** The school as one file, or undefined when nothing changed since `position`. */
  copy: (position: string | undefined) => Promise<{ file: Copy; position: string } | undefined>;
  save: (school: Copy, cookies: Cookies) => Promise<void>;
}) {
  let position: string | undefined;
  let signedIn = "";
  const keep = async () => {
    const jar = cookies();
    const now = JSON.stringify(jar);
    const taken = await copy(now === signedIn ? position : undefined);
    if (!taken) return;
    ({ position } = taken);
    signedIn = now;
    await save(taken.file, jar);
  };
  let saving = Promise.resolve();
  let next: Promise<void> | undefined;
  /** Saves what has changed. Calls that end during one save share the next. */
  return () => {
    next ??= saving.then(() => {
      next = undefined;
      // A save that fails must not stop the next one; the demo goes on.
      return (saving = keep().catch(() => {}));
    });
    return next;
  };
}
