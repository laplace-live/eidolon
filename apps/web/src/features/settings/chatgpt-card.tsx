// Settings → Providers: the owner's ChatGPT sign-in, which the desktop app's Skydive uses (OpenAI's
// Skydive models, on the owner's ChatGPT plan). No token ever reaches this page.

import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { ErrorAlert } from "@/components/error-alert";
import { FieldSkeletons, SectionCard } from "@/components/section-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { type ChatGptSignInFailure, type ChatGptStatus, call } from "@/lib/api";
import { desktop } from "@/lib/desktop";
import { toastError } from "@/lib/feedback";

const chatGptQuery = queryOptions({
  queryKey: ["chatgpt"],
  queryFn: () => call("GET /api/local/chatgpt"),
  // While the browser is out signing in, its return shows here without a reload.
  refetchInterval: (query) => (query.state.data?.signIn.state === "waiting" ? 1500 : false),
});

const FAILURES: Record<ChatGptSignInFailure, MessageDescriptor> = {
  denied: msg`The sign-in was cancelled in the browser.`,
  mismatch: msg`The browser came back from a different sign-in. Start again.`,
  exchange: msg`ChatGPT didn't take the sign-in. Start again.`,
  "no-account": msg`That sign-in has no ChatGPT account.`,
  timeout: msg`The sign-in took longer than ten minutes. Start again.`,
};

/** ChatGPT's plan names as its own pages write them; another shows as it comes. */
const PLANS: Readonly<Record<string, string>> = {
  free: "Free",
  plus: "Plus",
  pro: "Pro",
  promax: "Pro Max",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu",
};

export function ChatGptCard() {
  // Skydive, all the sign-in is for, runs on a Mac; a browser can't tell where it is.
  if ((desktop()?.platform ?? "darwin") !== "darwin") return null;
  return <SignInCard />;
}

function SignInCard() {
  const { t } = useLingui();
  const client = useQueryClient();
  const status = useQuery(chatGptQuery);
  const show = (next: ChatGptStatus) => client.setQueryData(chatGptQuery.queryKey, next);
  const start = useMutation({
    mutationFn: () => call("POST /api/local/chatgpt/sign-in"),
    onSuccess: (next) => {
      show(next);
      // Still within the click's user activation; the link below covers a blocked window.
      if (next.signIn.state === "waiting") window.open(next.signIn.url, "_blank", "noopener");
    },
    onError: toastError,
  });
  const cancel = useMutation({
    mutationFn: () => call("DELETE /api/local/chatgpt/sign-in"),
    onSuccess: show,
    onError: toastError,
  });
  const signOut = useMutation({
    mutationFn: () => call("DELETE /api/local/chatgpt"),
    onSuccess: show,
    onError: toastError,
  });

  const data = status.data;
  const account = data?.account ?? null;
  const signIn = data?.signIn ?? null;
  const busy = start.isPending || cancel.isPending || signOut.isPending;
  let note: string | undefined;
  if (account !== null) {
    const who = account.email ?? t`your ChatGPT account`;
    const plan = account.plan === null ? null : (PLANS[account.plan] ?? account.plan);
    note = plan === null ? t`Signed in as ${who}` : t`Signed in as ${who} · ${plan}`;
  }

  return (
    <SectionCard
      title={t`ChatGPT`}
      description={t`Sign in with your ChatGPT plan to use OpenAI's Skydive from the desktop app: Window → Skydive, and it clicks and types on your screen as you ask. Eidolon signs in the way the Codex CLI does, and the sign-in stays on this computer.`}
      note={note}
      actions={
        signIn?.state === "waiting" ? (
          <Button variant="outline" onClick={() => cancel.mutate()} disabled={busy}>
            {t`Cancel`}
          </Button>
        ) : account !== null ? (
          <Button variant="outline" onClick={() => signOut.mutate()} disabled={busy}>
            {signOut.isPending && <Spinner />}
            {t`Sign Out`}
          </Button>
        ) : (
          <Button onClick={() => start.mutate()} disabled={busy}>
            {start.isPending && <Spinner />}
            {t`Sign In with ChatGPT`}
          </Button>
        )
      }
    >
      {status.isPending ? (
        <FieldSkeletons rows={1} />
      ) : status.isError ? (
        <ErrorAlert error={status.error} />
      ) : signIn?.state === "waiting" ? (
        <Waiting url={signIn.url} callback={signIn.callback} onFinished={show} />
      ) : signIn?.state === "failed" ? (
        <Alert variant="destructive">
          <AlertDescription>{t(FAILURES[signIn.reason])}</AlertDescription>
        </Alert>
      ) : undefined}
    </SectionCard>
  );
}

/** The sign-in out in the browser: its page again, and the paste for an address that didn't load. */
function Waiting({
  url,
  callback,
  onFinished,
}: {
  readonly url: string;
  readonly callback: boolean;
  readonly onFinished: (next: ChatGptStatus) => void;
}) {
  const { t } = useLingui();
  const inputId = useId();
  const [pasted, setPasted] = useState("");
  const finish = useMutation({
    mutationFn: (address: string) =>
      call("POST /api/local/chatgpt/sign-in/finish", { body: { url: address } }),
    onSuccess: onFinished,
    onError: toastError,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (pasted.trim() !== "") finish.mutate(pasted.trim());
  };
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Spinner />
        <span>{t`Finish signing in to ChatGPT in your browser.`}</span>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium underline underline-offset-4"
        >
          {t`Open the Sign-In Page`}
          <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
        </a>
      </p>
      <form onSubmit={submit} className="flex flex-col gap-2">
        <label htmlFor={inputId} className="text-muted-foreground">
          {callback
            ? t`If the browser ends on a page that won't load, paste its address here.`
            : t`The Codex CLI's sign-in holds the port the browser comes back to, so the last page won't load: paste its address here.`}
        </label>
        <div className="flex gap-2">
          <Input
            id={inputId}
            value={pasted}
            onChange={(event) => setPasted(event.target.value)}
            placeholder="http://localhost:1455/auth/callback?code=…"
            autoComplete="off"
            spellCheck={false}
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={finish.isPending || pasted.trim() === ""}
          >
            {finish.isPending && <Spinner />}
            {t`Finish`}
          </Button>
        </div>
      </form>
    </div>
  );
}
