// A quiet clock in the chat's header while its personas have follow-ups planned: when each is due,
// what it's about and which mod planned it, if one did, with a Cancel for each.
import type { ParticipantId } from "@eidolon/chat";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClockIcon, XIcon } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cancelFollowUp } from "@/lib/chats";
import { toastError } from "@/lib/feedback";
import { useNow } from "@/lib/use-now";
import { useLang } from "@/locales/i18n";
import { followUpsQuery, followUpTime } from "./follow-ups";
import { type ChatPersona, shortNameOf } from "./persona";

export function FollowUpsMenu({
  chatId,
  group,
  personaOf,
}: {
  readonly chatId: string;
  /** More than one persona is in the chat: each row names whose it is. */
  readonly group: boolean;
  readonly personaOf: (id: ParticipantId) => ChatPersona;
}) {
  const { t } = useLingui();
  const lang = useLang();
  const queryClient = useQueryClient();
  const { queryKey } = followUpsQuery(chatId);
  const { data } = useQuery(followUpsQuery(chatId));
  const cancel = useMutation({
    mutationFn: (followUp: string) => cancelFollowUp(chatId, followUp),
    onSuccess: (rest) => queryClient.setQueryData(queryKey, rest),
    onError: (error) => {
      toastError(error);
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  const followUps = data?.followUps ?? [];
  const now = useNow(followUps.length > 0, 60_000);
  if (data === undefined || followUps.length === 0) return null;
  const label = t`Follow-ups`;
  const fromMod = (name: string) => t`From the ${name} mod`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground" aria-label={label}>
          <AlarmClockIcon />
          <span aria-hidden className="tabular-nums">
            {followUps.length}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-3">
        <PopoverHeader>
          <PopoverTitle>{label}</PopoverTitle>
          <PopoverDescription>
            {!data.enabled ? (
              <Trans>
                Follow-ups are off, so none of these will be sent. Turn them on in{" "}
                <Link to="/settings?tab=general">Settings</Link>.
              </Trans>
            ) : group ? (
              t`Whoever planned each will message you first when it's due.`
            ) : (
              t`She'll message you first when each is due.`
            )}
          </PopoverDescription>
        </PopoverHeader>
        <ul className="flex flex-col gap-2.5">
          {followUps.map((followUp) => (
            <li key={followUp.id} className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-muted-foreground text-xs tabular-nums">
                  {followUpTime(followUp.at, now, lang)}
                  {group && ` · ${shortNameOf(personaOf(followUp.persona))}`}
                  {followUp.source !== undefined && ` · ${fromMod(followUp.source.name)}`}
                </span>
                <span className="wrap-anywhere">{followUp.note}</span>
              </div>
              <Button
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground"
                aria-label={t`Cancel Follow-up`}
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(followUp.id)}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
