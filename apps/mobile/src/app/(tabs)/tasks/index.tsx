import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { FlatList } from "react-native";
import { tasksQuery } from "@/features/tasks/queries";
import { listOrder, tasksPoll } from "@/features/tasks/state";
import { Card } from "~/components/chat/TaskCard";
import { LinkBanner } from "~/components/LinkBanner";
import { Screen } from "~/components/ui/Screen";
import { EmptyState, LoadingState } from "~/components/ui/States";
import { useStore } from "~/lib/store";
import { linkStore } from "~/lib/subspace/hosts";

/** While none is live, the list is asked for again this often. */
const IDLE_POLL_MS = 30_000;

/** Every task she started on this computer: the live ones first, each with its question. */
export default function Tasks() {
  const { t } = useLingui();
  const router = useRouter();
  const connected = useStore(linkStore, (link) => link.status === "connected");
  const tasks = useQuery({
    ...tasksQuery,
    refetchInterval: (query) => tasksPoll(query.state.data?.tasks, IDLE_POLL_MS),
  });
  const list = tasks.data ? listOrder(tasks.data.tasks) : [];
  return (
    <Screen title={t`Tasks`} large back={false}>
      <FlatList
        testID="task-list"
        data={list}
        keyExtractor={(task) => task.id}
        renderItem={({ item: task }) => {
          const chat = task.chat?.id;
          return (
            <Card
              task={task}
              onOpenChat={
                chat
                  ? () => router.push({ pathname: "/chat/[id]", params: { id: chat } })
                  : undefined
              }
            />
          );
        }}
        contentInsetAdjustmentBehavior="automatic"
        ListHeaderComponent={<LinkBanner />}
        ListEmptyComponent={
          tasks.data === undefined ? (
            connected ? (
              <LoadingState />
            ) : undefined
          ) : (
            <EmptyState
              icon="tasks"
              title={t`No Tasks Yet`}
              body={t`Ask her in a chat to do something on your computer, and it shows here.`}
            />
          )
        }
        contentContainerClassName="pb-8"
      />
    </Screen>
  );
}
