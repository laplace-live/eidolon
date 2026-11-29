// Settings' Developer Mode: this browser's choice, never the server's, applied at once.

import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { SectionCard } from "@/components/section-card";
import { Switch } from "@/components/ui/switch";
import { setDeveloperMode, useDeveloperMode } from "@/lib/developer-mode";

export function DeveloperCard() {
  const { t } = useLingui();
  const descriptionId = useId();
  const on = useDeveloperMode();
  return (
    <SectionCard
      title={t`Developer Mode`}
      description={
        <span id={descriptionId}>
          {t`Show her stage directions, such as [sleepy, teasing], in chats and call transcripts. They tell her voice how to say a line and are never said aloud.`}
        </span>
      }
      action={
        <Switch
          aria-label={t`Developer Mode`}
          aria-describedby={descriptionId}
          checked={on}
          onCheckedChange={setDeveloperMode}
          // Centred on the title's first line.
          className="mt-1"
        />
      }
    />
  );
}
