import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { MailCheckIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@school-os/ui/components/alert";
import { Button } from "@school-os/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@school-os/ui/components/card";
import { Field, FieldGroup, FieldLabel, FieldSeparator } from "@school-os/ui/components/field";
import { Input } from "@school-os/ui/components/input";
import { googleSignInOffered, sendSignInLink, signInWithGoogle } from "../lib/auth.ts";

/** Shown instead of the app when nobody is signed in (production server only). */
export function SignIn() {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string>();
  const [busy, setBusy] = useState(false);
  // Hidden until the server says Google is set up, so nobody presses a button that can't work.
  const [google, setGoogle] = useState(false);
  useEffect(() => {
    let current = true;
    void googleSignInOffered().then((offered) => current && setGoogle(offered));
    return () => {
      current = false;
    };
  }, []);
  const [error, setError] = useState<string | undefined>(() =>
    new URLSearchParams(location.search).has("sign-in-error") ? t("signIn.notLinked") : undefined,
  );
  // Back to the page they opened, without the error flag.
  const callbackURL = location.pathname;

  // The server's own error text is English-only and technical, so each action has its own message.
  const run = async (action: () => Promise<void>, failed: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch {
      setError(failed);
    } finally {
      setBusy(false);
    }
  };

  const onEmail = (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!address) return;
    void run(async () => {
      await sendSignInLink(address, callbackURL);
      setSentTo(address);
    }, t("signIn.emailFailed"));
  };

  return (
    <main dir={i18n.dir()} className="flex min-h-svh items-center justify-center bg-muted p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>
            <h1>{t("signIn.title")}</h1>
          </CardTitle>
          <CardDescription>
            {t(google ? "signIn.description" : "signIn.descriptionEmail")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertTitle>{t("signIn.failed")}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {sentTo ? (
            <Alert aria-live="polite">
              <MailCheckIcon aria-hidden />
              <AlertTitle>{t("signIn.checkEmail")}</AlertTitle>
              <AlertDescription>{t("signIn.linkSent", { email: sentTo })}</AlertDescription>
            </Alert>
          ) : (
            <FieldGroup>
              {google && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(() => signInWithGoogle(callbackURL), t("signIn.googleFailed"))
                    }
                  >
                    {t("signIn.google")}
                  </Button>
                  <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">
                    {t("signIn.or")}
                  </FieldSeparator>
                </>
              )}
              <form onSubmit={onEmail} className="flex flex-col gap-4">
                <Field>
                  <FieldLabel htmlFor="sign-in-email">{t("signIn.email")}</FieldLabel>
                  <Input
                    id="sign-in-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </Field>
                <Button type="submit" disabled={busy}>
                  {t("signIn.sendLink")}
                </Button>
              </form>
            </FieldGroup>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
