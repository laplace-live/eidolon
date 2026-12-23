// A call's transcript, and the RTVI events it is made of.
import type { BotOutputData } from "@laplace.live/eidolon-sdk";
import {
  EMPTY_TRANSCRIPT,
  reduceTranscript,
  type Transcript,
  type TranscriptEvent,
} from "@/features/call/transcript";

export function transcriptOf(...events: TranscriptEvent[]): Transcript {
  return events.reduce(reduceTranscript, EMPTY_TRANSCRIPT);
}

/** The viewer's words as they are heard, or once they are final. */
export const said = (text: string, final = true): TranscriptEvent => ({
  type: "user-input",
  data: { text, input_type: "transcription", final },
});

export const output = (data: BotOutputData): TranscriptEvent => ({ type: "bot-output", data });

/** A sentence's first message, as the bot sends it once it starts speaking. */
export const announce = (segment_id: number, text: string, will_be_spoken = true) =>
  output({
    text,
    segment_id,
    output_type: "sentence",
    spoken: false,
    will_be_spoken,
    spoken_status: "new",
    spoken_progress: { accumulated_text: "", remaining_text: text },
  });

/** The message that the sentence has been said, which a TTS without word timings sends whole. */
export const spoke = (segment_id: number, text: string) =>
  output({
    text,
    segment_id,
    output_type: "sentence",
    spoken: true,
    will_be_spoken: true,
    spoken_status: "completed",
    spoken_progress: { accumulated_text: text, remaining_text: "" },
  });

/** How much of the sentence has been said, from a TTS with word timings. */
export const progress = (segment_id: number, text: string, accumulated: string) =>
  output({
    text,
    segment_id,
    output_type: "sentence",
    will_be_spoken: true,
    spoken_status: "in-progress",
    spoken_progress: {
      accumulated_text: accumulated,
      remaining_text: text.slice(accumulated.length),
    },
  });

/** A group call's label, as the persona's first sample plays. */
export const speaking = (persona: string, name: string): TranscriptEvent => ({
  type: "speaker",
  speaker: { persona, name },
});
