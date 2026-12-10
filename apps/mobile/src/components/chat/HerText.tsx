import type { ReactNode } from "react";
import { Text } from "react-native";
import type { BotRun } from "@/features/call/transcript";

const STRONG = new Set(["emphasis", "stress", "forceful"]);
const QUIET = new Set(["whisper", "soft"]);

/** Her words as they show: a cue as its emoji, emphasis heavier, a whisper slanted. */
export function herText(runs: readonly BotRun[]): ReactNode {
  return runs.map((run) => {
    if (run.kind === "cue") return <Text key={run.start}>{run.emoji}</Text>;
    if (run.kind === "direction") {
      return (
        <Text key={run.start} className="text-on-surface-variant italic">
          {`[${run.text}]`}
        </Text>
      );
    }
    const strong = run.tags.some((tag) => STRONG.has(tag));
    const quiet = run.tags.some((tag) => QUIET.has(tag));
    if (!strong && !quiet) return run.text;
    return (
      <Text key={run.start} className={`${strong ? "font-semibold" : ""} ${quiet ? "italic" : ""}`}>
        {run.text}
      </Text>
    );
  });
}
