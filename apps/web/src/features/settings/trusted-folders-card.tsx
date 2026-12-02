// Settings' Folder Trust: the owner's answers to tasks' trust questions, each folder with Trust or
// Don't Trust, and Forget, after which the next task there follows the closest answer saved above
// it, or asks when there's none.

import { useLingui } from "@lingui/react/macro";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ErrorAlert } from "@/components/error-alert";
import { QuietBadge } from "@/components/quiet-badge";
import { FieldSkeletons, SectionCard } from "@/components/section-card";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { call } from "@/lib/api";
import { toastError } from "@/lib/feedback";

const trustedFoldersQuery = queryOptions({
  queryKey: ["assistant", "trusted-folders"],
  queryFn: ({ signal }) => call("GET /api/local/assistant/trusted-folders", { signal }),
  // A task's card saves one from a chat, often in another tab.
  refetchOnWindowFocus: true,
});

export function TrustedFoldersCard() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const folders = useQuery(trustedFoldersQuery);
  const forget = useMutation({
    mutationFn: (id: string) =>
      call("DELETE /api/local/assistant/trusted-folders/:id", { params: { id } }),
    // Read again rather than installed: two Forgets' answers can arrive out of order.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trustedFoldersQuery.queryKey }),
    onError: (error) => {
      toastError(error);
      void queryClient.invalidateQueries({ queryKey: trustedFoldersQuery.queryKey });
    },
  });
  const list = folders.data?.folders ?? [];
  return (
    <SectionCard
      title={t`Folder Trust`}
      description={t`Your answers when a task's folder came with skills of its own, in its .agents/skills. A task in a folder you trust, or in a folder inside it, loads that folder's skills; one in a folder you don't trust leaves them out without asking. Forget an answer, and the next task there follows the closest answer saved above it, or asks when there's none.`}
    >
      {folders.isPending ? (
        <FieldSkeletons rows={2} />
      ) : folders.isError ? (
        <ErrorAlert error={folders.error} />
      ) : list.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t`None yet.`}</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {list.map((entry) => {
            const forgetting = forget.isPending && forget.variables === entry.id;
            return (
              <li
                key={entry.id}
                data-trusted-folder={entry.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
              >
                <p className="wrap-anywhere min-w-0 flex-1 basis-64 font-mono text-sm">
                  {entry.folder}
                </p>
                <QuietBadge dot={entry.trusted ? "bg-success" : "bg-muted-foreground/40"}>
                  {entry.trusted ? t`Trusted` : t`Not Trusted`}
                </QuietBadge>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={forgetting}
                  onClick={() => forget.mutate(entry.id)}
                >
                  {forgetting && <Spinner />}
                  {t`Forget`}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}
