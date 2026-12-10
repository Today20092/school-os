// Sign-in requests to the server's Better Auth endpoints (apps/server/src/auth.ts). These are not
// contract procedures: sign-in happens before there is anyone to call the contract as.

/** Better Auth's error text for a failed request, or a fallback. */
async function failure(res: Response): Promise<Error> {
  const body: unknown = await res.json().catch(() => undefined);
  const message = body && typeof body === "object" ? Reflect.get(body, "message") : undefined;
  return new Error(typeof message === "string" ? message : `Sign-in failed (${res.status}).`);
}

const post = (path: string, body: object) =>
  fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Whether the server offers Google sign-in. If the question fails, offer only the email link. */
export async function googleSignInOffered(): Promise<boolean> {
  const res = await fetch("/sign-in-methods").catch(() => undefined);
  const body: unknown = res?.ok ? await res.json().catch(() => undefined) : undefined;
  return !!body && typeof body === "object" && Reflect.get(body, "google") === true;
}

/** Sends the browser to Google; it comes back to `callbackURL` signed in. */
export async function signInWithGoogle(callbackURL: string) {
  const res = await post("/auth/sign-in/social", {
    provider: "google",
    callbackURL,
    errorCallbackURL: "/?sign-in-error=1",
  });
  if (!res.ok) throw await failure(res);
  const body: unknown = await res.json();
  const url = body && typeof body === "object" ? Reflect.get(body, "url") : undefined;
  if (typeof url !== "string") throw new Error("Google sign-in is not set up.");
  location.assign(url);
}

/** Emails a one-time sign-in link to a person of this school. */
export async function sendSignInLink(email: string, callbackURL: string) {
  const res = await post("/auth/sign-in/magic-link", {
    email,
    callbackURL,
    errorCallbackURL: "/?sign-in-error=1",
  });
  if (!res.ok) throw await failure(res);
}
