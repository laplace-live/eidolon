import { useLingui } from "@lingui/react/macro";
import { useStore } from "~/lib/store";
import { linkStore } from "~/lib/subspace/hosts";

/** How the computer in use is reached, as Settings says it. */
export function useLinkText(): string {
  const { t } = useLingui();
  const revoked = useStore(linkStore, (link) => link.revoked);
  const status = useStore(linkStore, (link) => link.status);
  const transport = useStore(linkStore, (link) => link.transport);
  if (revoked) return t`Access revoked`;
  if (status === "connected") {
    return transport === "relay" ? t`Connected through the Relay` : t`Connected directly`;
  }
  return status === "connecting" ? t`Connecting…` : t`Not reachable`;
}
