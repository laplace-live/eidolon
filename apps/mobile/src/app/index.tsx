import { Redirect } from "expo-router";
import { useStore } from "~/lib/store";
import { hostsStore } from "~/lib/subspace/hosts";

/** A phone with no computer paired starts at pairing. */
export default function Gate() {
  const paired = useStore(hostsStore, (state) => state.hosts.length > 0);
  return <Redirect href={paired ? "/chats" : "/welcome"} />;
}
