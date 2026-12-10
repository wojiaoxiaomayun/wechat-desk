import { useState, type FormEvent } from "react";
import { LoaderCircleIcon, MonitorIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Auth, type AuthResult } from "@/lib/auth";

export function LoginPage() {
  const [submitting, set_submitting] = useState(false);
  const [error, set_error] = useState<AuthResult | null>(null);
  const invalid_credentials = error?.code === 401;

  /**
   * Submit the deployment credentials and open the desktop after authentication.
   * @param event The login form's submit event.
   */
  async function handle_submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    const form = new FormData(event.currentTarget);
    set_submitting(true);
    set_error(null);
    const result = await Auth.post("/auth/login", {
      username: String(form.get("username")),
      password: String(form.get("password")),
    });
    if (result.code === 0) {
      window.location.replace("/");
      return;
    }
    set_error(result);
    set_submitting(false);
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-background px-4 py-10 font-sans text-foreground">
      <Card className="w-full max-w-sm shadow-2xl" aria-labelledby="login-title">
        <CardHeader>
          <span className="mb-3 grid size-10 place-items-center rounded-lg border border-border bg-secondary">
            <MonitorIcon className="size-5" aria-hidden="true" />
          </span>
          <CardTitle id="login-title">WeChatDesk</CardTitle>
          <CardDescription>使用部署时配置的账号和密码登录。</CardDescription>
        </CardHeader>
        <form
          method="post"
          action="/auth/login"
          onSubmit={handle_submit}
          onChange={() => set_error(null)}
          aria-busy={submitting}
          className="flex flex-col gap-6"
        >
          <CardContent>
            <FieldGroup>
              <Field data-invalid={invalid_credentials || undefined}>
                <FieldLabel htmlFor="username">账号</FieldLabel>
                <Input
                  id="username"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  readOnly={submitting}
                  aria-invalid={invalid_credentials || undefined}
                  aria-describedby={invalid_credentials ? "login-error" : undefined}
                />
              </Field>
              <Field data-invalid={invalid_credentials || undefined}>
                <FieldLabel htmlFor="password">密码</FieldLabel>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  readOnly={submitting}
                  aria-invalid={invalid_credentials || undefined}
                  aria-describedby={invalid_credentials ? "login-error" : undefined}
                />
              </Field>
              {error && <FieldError id="login-error">{error.msg}</FieldError>}
            </FieldGroup>
          </CardContent>
          <CardFooter>
            <Button type="submit" size="lg" className="w-full" disabled={submitting}>
              {submitting && <LoaderCircleIcon data-icon="inline-start" className="animate-spin" aria-hidden="true" />}
              {submitting ? "登录中…" : "登录"}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </main>
  );
}
