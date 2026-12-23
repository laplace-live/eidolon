// Copyright (c) 2025 Mario Zechner
// SPDX-License-Identifier: MIT
//
// Ported from pi-mono packages/coding-agent/src/core/compaction/compaction.ts@ac78a60 and packages/coding-agent/src/core/compaction/utils.ts@ac78a60
//
// What a task's compaction asks its mind for: pi's structured summary, whose one set of
// instructions also folds an earlier summary in. The engine adds the file lists.

export const COMPACTION_SYSTEM = `You are a context summarization assistant. Read the conversation between a user and an AI assistant, then write a structured summary of it in the format specified.

Output only that summary: don't continue the conversation or answer questions in it.`;

export const COMPACTION_INSTRUCTIONS = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work.

If an existing summary is provided in <previous-summary> tags, the messages above came after it. Update it with them:
- Keep what the previous summary says, unless it is no longer relevant
- Add progress, decisions, and context from the messages
- Move items from "In Progress" to "Done" as they are completed
- Update "Next Steps" to match what was accomplished
- Keep exact file paths, function names, and error messages

Use this format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;
