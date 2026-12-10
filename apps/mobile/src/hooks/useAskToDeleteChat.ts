import { useLingui } from "@lingui/react/macro";
import { useDeleteChat } from "@/features/chats/queries";
import { confirm } from "~/lib/confirm";

/** Deletes a chat once the owner says yes to a question that names it. */
export function useAskToDeleteChat(onDeleted: (id: string) => void) {
  const { t } = useLingui();
  const { mutate } = useDeleteChat(onDeleted);
  return (id: string, title: string) =>
    void confirm({
      title: t`Delete Chat`,
      message: title,
      confirmLabel: t`Delete`,
      destructive: true,
    }).then((yes) => {
      if (yes) mutate(id);
    });
}
