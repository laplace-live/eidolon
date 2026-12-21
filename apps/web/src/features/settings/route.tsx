// Settings for this install: keys, and what every persona shares. A persona's own settings are in
// her studio.

import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  BriefcaseIcon,
  DatabaseIcon,
  DownloadIcon,
  MonitorIcon,
  OrbitIcon,
  PlugIcon,
  PuzzleIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  WandSparklesIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link, Redirect, useSearchParams } from "wouter";
import { PersonaAvatar } from "@/components/avatar";
import { PageHeader } from "@/components/page-header";
import { SectionLayout } from "@/components/section-layout";
import { SettingsCard } from "@/components/settings-form/settings-card";
import { SubspaceSection } from "@/features/subspace/subspace-section";
import { desktop } from "@/lib/desktop";
import { studioPath } from "@/lib/paths";
import { statusQuery } from "@/lib/query";
import { AccountsCard } from "./accounts-card";
import { AssistantCard, KindsCard } from "./assistant";
import { ChatGptCard } from "./chatgpt-card";
import { AllowedCommandsCard } from "./commands-card";
import { DesktopCard } from "./desktop-card";
import { DeveloperCard } from "./developer-card";
import { McpServersCard } from "./mcp-card";
import { ModsCard } from "./mods-card";
import { Notices } from "./notices";
import { PermissionsSection } from "./permissions-card";
import {
  CARDS,
  type CardId,
  NAMED,
  resolveSection,
  type SectionId,
  shownSections,
} from "./sections";
import { SkillsCard } from "./skills-card";
import { TrustedFoldersCard } from "./trusted-folders-card";
import { YtDlpBadge, YtDlpProblem } from "./yt-dlp-state";

const ICONS: Readonly<Record<SectionId, ReactNode>> = {
  providers: <PlugIcon />,
  general: <SettingsIcon />,
  memory: <DatabaseIcon />,
  downloads: <DownloadIcon />,
  assistant: <BriefcaseIcon />,
  skills: <WandSparklesIcon />,
  mods: <PuzzleIcon />,
  subspace: <OrbitIcon />,
  desktop: <MonitorIcon />,
  permissions: <ShieldCheckIcon />,
  advanced: <SlidersHorizontalIcon />,
};

const SECTION_LABELS: Readonly<Record<SectionId, MessageDescriptor>> = {
  providers: msg`Providers`,
  general: msg`General`,
  memory: msg`Memory`,
  downloads: msg`Downloads`,
  assistant: msg`Assistant Mode`,
  skills: msg`Skills`,
  mods: msg`Mods`,
  subspace: msg`Subspace`,
  desktop: msg`Desktop`,
  permissions: msg`Permissions`,
  advanced: msg`Advanced`,
};

/** Each card's title and description, by its id in CARDS. */
const CARD_LABELS: Readonly<
  Record<CardId, { readonly title: MessageDescriptor; readonly body: MessageDescriptor }>
> = {
  you: {
    title: msg`You`,
    body: msg`What every persona knows about you.`,
  },
  chats: {
    title: msg`Chats`,
    body: msg`How the personas keep up with you in your chats here.`,
  },
  storage: {
    title: msg`Storage`,
    body: msg`Every persona's memories of you live in a local Zvec index in your data home, and each change to them is logged to a SQLite file.`,
  },
  embeddings: {
    title: msg`Embeddings`,
    body: msg`The provider and model that turn facts, transcripts and memories into vectors for search. Every persona's index is built with them.`,
  },
  ytDlp: {
    title: msg`yt-dlp`,
    body: msg`Downloads her videos. A video behind a login needs your cookies, read from a browser or a cookies.txt.`,
  },
  assistant: {
    title: msg`Assistant Mode`,
    body: msg`Ask her in a chat to do real work on this computer, such as writing and editing files or looking things up, and she starts a task for it. Tasks run on the account and model chosen here, or a kind's below, never on her chat model, and one that needs a folder outside the folders below asks you in the chat first.`,
  },
  kinds: {
    title: msg`Models by Kind`,
    body: msg`She marks each task she starts as quick, coding or research. A kind runs on the account and model chosen for it here, and on Assistant Mode's own while none is chosen; anything else runs on Assistant Mode's own.`,
  },
  subspaceRelay: {
    title: msg`Subspace Relay`,
    body: msg`The relay server used for account-based Subspace pairing and connections.`,
  },
};

function Section({ section }: { readonly section: SectionId }) {
  const { t } = useLingui();
  switch (section) {
    case "advanced":
      return (
        <>
          <DeveloperCard />
          <SettingsCard
            scope="app"
            exclude={NAMED}
            title={t`Advanced`}
            description={t`Everything the other sections don't show. Most installs never change these.`}
          />
        </>
      );
    default:
      return (
        <>
          {section === "providers" && (
            <>
              <AccountsCard />
              <ChatGptCard />
            </>
          )}
          {section === "subspace" && <SubspaceSection />}
          {CARDS[section].map((card) => {
            const labels = {
              paths: card.paths,
              title: t(CARD_LABELS[card.id].title),
              description: t(CARD_LABELS[card.id].body),
            };
            switch (card.id) {
              case "assistant":
                return <AssistantCard key={card.id} {...labels} />;
              case "kinds":
                return <KindsCard key={card.id} {...labels} />;
              default:
                return (
                  <SettingsCard
                    key={card.id}
                    scope="app"
                    {...labels}
                    action={card.id === "ytDlp" ? <YtDlpBadge /> : undefined}
                  >
                    {card.id === "ytDlp" && <YtDlpProblem />}
                  </SettingsCard>
                );
            }
          })}
          {section === "assistant" && (
            <>
              <AllowedCommandsCard />
              <McpServersCard />
            </>
          )}
          {section === "skills" && (
            <>
              <SkillsCard />
              <TrustedFoldersCard />
            </>
          )}
          {section === "mods" && <ModsCard />}
          {section === "desktop" && <DesktopCard />}
          {section === "permissions" && <PermissionsSection />}
        </>
      );
  }
}

export function Component() {
  const { t } = useLingui();
  const [params] = useSearchParams();
  // The session gate primes it, so the active persona is known from the first render.
  const persona = useQuery(statusQuery).data?.persona;
  if (!persona) return null;

  const sections = shownSections(desktop());
  const resolved = resolveSection(params, persona.id, sections);
  if ("redirect" in resolved)
    return <Redirect key={resolved.redirect} to={resolved.redirect} replace />;
  const { section } = resolved;
  const name = persona.name;

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={t`Settings`}
        description={t`Your keys and the settings every persona shares.`}
      >
        <p className="flex items-center gap-2.5">
          <PersonaAvatar persona={persona} size="xs" />
          <span>
            <Trans>
              Settings for {name} alone, such as her voice and chat model, are in{" "}
              <Link to={studioPath(persona.id)}>her studio</Link>.
            </Trans>
          </span>
        </p>
      </PageHeader>
      <SectionLayout
        label={t`Settings Sections`}
        active={section}
        nav={sections.map((id) => ({
          id,
          label: t(SECTION_LABELS[id]),
          href: `?tab=${id}`,
          icon: ICONS[id],
        }))}
      >
        <Notices />
        <Section key={section} section={section} />
      </SectionLayout>
    </div>
  );
}
