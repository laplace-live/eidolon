# Natural chat — 2026-11-29

How her text replies read, measured with real calls: their length, her verbal tics, prompt examples
she copies, and whether she notices time passing ([chat.md](../../chat.md#her-view-viewof)'s time
notes). A second experiment asks whether a profile of the viewer, beside Mem0's recall, helps her
use what she knows of him.

**The scenarios are synthetic.** Every line here was written for this benchmark; none comes from
a viewer.

## Her real speech, for reference

- **明前奶绿 herself:** in her 1,697 transcribed streams (2.5M sentences), 嗯 ends about 4% of
  sentences, 嘿嘿 is in 0.1% and 哈哈 in 8.3%, and 哎 or 不是 opens about 5%. The 66,359 Super
  Chat answers in their refinements have a median of 24 characters.
- **Her chat replies before this,** 141 in the local app: 54% ended with 嗯, 46% held 嘿嘿, 23%
  opened with 哎呀, 哎 or 不是, 13 opened with one of prompt.md's own example directions, and the
  median was 45 characters, still 45 when the viewer wrote six or fewer.

## The scenarios

`scenarios.json` holds 37 chats, each ending on the viewer's line she answers:

| Kind | Chats | What they hold |
| --- | ---: | --- |
| `short` | 10 | a reaction of six characters or fewer: 哈哈哈哈, 嗯嗯, 晚安, ？ |
| `chat` | 10 | an everyday line: overtime, the rain, a broken cup |
| `about` | 3 | a question about her, which her recall answers |
| `long` | 2 | a request for more than a line |
| `gap` | 8 | the viewer comes back 5 hours to 14 days after the line before |
| `history` | 4 | four earlier replies of hers already full of the tics, to see whether she keeps them up |

## Running it

```sh
EIDOLON_HOME=<scratch home> MEM0_ENABLED=0 PERSONA_FILE=<prompt.md> \
  node run.ts --label <name> [--samples 3] [--only <kind>,…] [--flat]
node score.ts [--only <kind>,… | --except <kind>,…] results/<name>.json …
```

- **`run.ts` is billed:** every reply is a real turn (`runTurn`, her parts and recall, her mind)
  for the local viewer. A scratch home holds `settings.yaml` (`persona: milky-green`),
  `personas/milky-green/persona.yaml` (her mind model) and a link to her `index/`; with Mem0 off,
  nothing is stored. `--flat` stamps every line at one moment, which is her view without time
  notes.
- **`score.ts` is free:** it reads her words with the delivery markup taken out. "Gap" counts
  replies that call hours-old lines a moment ago (刚说了, 这么快) and replies that notice the time
  gone by (三天, 迟了几天).

## Results: prompt.md

Three replies a chat on DeepSeek and two on Gemini after the change, the history chats left out.
`ds` is her local mind, `~deepseek/deepseek-flash-latest`; `gem` is production's,
`~google/gemini-flash-latest`.

| Run | Median length | Length, viewer ≤ 6 | Ends 嗯 | 嘿嘿 | Opens 哎/不是 | Example direction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| ds, before | 36 | 24 | 31% | 6% | 26% | 25% |
| ds, after | 27 | 19 | 27% | 0% | 17% | 8% |
| gem, before | 42 | 29 | 47% | 39% | 63% | 39% |
| gem, after | 25 | 15 | 29% | 0% | 20% | 0% |

- **What changed** (`prompts/v7.md`, now prompt.md; `prompts/baseline.md` was the one before):
  the length follows the viewer's; the example directions are marked as examples; her laugh is
  哈哈, and only when something is funny; the other verbal habits are seasoning that most replies
  leave out, the 「，嗯」 ending rule excepted and kept as written; 哎, 哎呀 and 不是 stay her way
  in, about one reply in six or seven.
- **嗯 stays where the rule puts it,** on longer statements: of replies of 30 characters or more,
  ds ended 34% before and 36% after, gem 61% and 66%. Gemini's overall rate falls because its
  replies got shorter.
- **The openers follow the count the prompt names:** keeping 哎, 哎呀 and 不是 for real surprise,
  sympathy or pushback alone (`v4`) took them to 9% on DeepSeek and 2% on Gemini, nearly gone;
  "not every line" (`v5`) and "one in three or four" (`v6`) gave 21–26%; "one in six or seven"
  (`v7`) gives 17–20%, with 哎, 哎呀 and 不是 all still in use.
- **What didn't work:** naming the 嗯 rule in the new line (`v1`, `v2`) pushed 嗯 endings to
  44–59%; leaving it unexcepted (`v3`) cut them to 25–27% and to 8% in the history chats.
- **History:** where her own earlier replies are full of 嘿嘿 and 嗯, DeepSeek keeps ending on 嗯
  (92–100%) whatever the prompt says; Gemini doesn't. Prompt text can't break that loop; a line
  that names what she just repeated could.
- **Markup:** of the 1,976 replies in `results/`, none had an unknown or unclosed tag or Chinese
  brackets. Three had a second direction (one each in `ds-baseline`, `ds-v4` and `gem-v2`), and
  one, in `ds-baseline`, before the change, carried DeepSeek's drafting notes to itself ("Let's
  write: …").

## Results: time notes

The eight `gap` chats, three replies each, with and without the notes (`--flat`):

| Run | Calls it a moment ago | Notices the time gone by |
| --- | ---: | ---: |
| ds, no notes | 38% | 8% |
| ds, notes | 0% | 29% |
| gem, no notes | 21% | 0% |
| gem, notes | 8% | 25% |

Asked her favourite game again after 20 hours, she answered 我刚说了呀 three times out of three
without the notes, and 又问一遍呀，我可是记得的 with them; back after three days of "我去洗澡了",
she said 洗得还挺快 without them and 这澡洗了三天啊 with them.

## The viewer profile

`profile.ts seed` stores `profile-seed.json` (13 facts the viewer tells her in one chat) the way
her turn's Mem0 stores a chat; `seed --more` adds `profile-seed-more.json`, 220 lines of small
talk in chats of 20, so his facts end up old and outnumbered (128 memories). `profile.ts build`
writes his profile from every memory with `PROFILE_SYSTEM`, on her chat model: `profiles/small.txt`
from the 13, `profiles/large.txt` from the 128. `run.ts
--scenarios profile-probes.json` then asks 12 lines where one of his facts matters but the line
doesn't resemble it (推荐个夜宵吧 for 不吃辣, 你随便给我起个外号吧 for 别叫他小明明), with
`--memory` (Mem0's search for him each turn, storing nothing) and `--profile <file>` (the
profile at the start of her view). `judge.ts` asks a judge model each probe's question and
whether she dragged in a fact that had nothing to do with the line.

| Store | Run | Probe right | Unrelated fact | Median turn |
| --- | --- | ---: | ---: | ---: |
| — | ds, neither | 14% | 0–3% | 2.6 s |
| 13 memories | ds, Mem0 | 89% | 17% | 3.9 s |
| 13 memories | ds, Mem0 + profile | 92% | 19% | 4.5 s |
| 13 memories | ds, profile alone | 81% | 11% | 3.1 s |
| 128 memories | ds, Mem0 | 67% | 17% | 3.8 s |
| 128 memories | ds, Mem0 + profile | 86% | 17% | 4.1 s |
| 128 memories | ds, profile alone | 72% | 42% | 2.9 s |
| 128 memories | gem, Mem0 | 67% | 17% | 12.9 s |
| 128 memories | gem, Mem0 + profile | 81% | 17% | 14.6 s |

- **With few memories, Mem0's search finds them all,** so a profile adds nothing.
- **With a store of a real size, it misses,** and the profile beside it gets back 14 to 19 points
  without more stray facts. The local viewer's own store holds about 490. The 128-memory rows were
  judged with `--more`, so a stray fact from the small talk counts too.
- **A profile alone isn't enough:** it drops facts and keeps recent trivia she then brings up.

## Cost

About $19.60 in all: $15.01 in the runs' results, $4.03 judging the probes, $0.47 in four probe
runs discarded for a bad flag, and a few cents seeding and building profiles. A DeepSeek turn cost
about $0.0013 and a Gemini turn about $0.016.
