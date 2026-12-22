# Providers

Every outside service a persona talks to is a provider in one catalog,
`packages/providers/src/catalog.ts`, reached through an account: a key, an API base and the
provider's own settings. Every part of her work is a role that names an account and a model.
Persona A can hear with Soniox, think with Claude on Anthropic's API and speak with Fish Audio,
while persona B hears with Deepgram, thinks with DeepSeek through OpenRouter and speaks with
ElevenLabs, and two personas can think with OpenAI on two keys. The TypeScript bot, the offline
chain, the MCP server and the local web app all resolve roles the same way, through `select()` in
`packages/providers/src/resolve.ts`.

Nothing calls a vendor SDK. `packages/providers/src/http/` holds fetch clients for the two wire
formats there are (OpenAI-compatible chat and Anthropic's Messages API), which the turn engine's
minds call, and a call's recognizers, voices and realtime sessions are fetch and WebSocket clients
of their own (`stt/`, `speech/stream/`, `realtime/`).

## Implementations

The package is laid out as the Vercel AI SDK lays out its providers, on fetch clients of its own:
each kind of model has one interface, which everything that uses it calls, and a table of its
implementations keyed by provider id. Nothing that uses a kind names a provider, and
`packages/providers/test/registry.test.ts` holds every table to the catalog: a provider whose
entry offers a kind implements it there, and no other does.

| Kind | Interface | Table |
| --- | --- | --- |
| Chat | `Mind` (`createMind`, in `@eidolon/engine`), `chatPoster` | `CHAT_DIALECTS` (`chat/index.ts`) |
| Live speech recognition | `SttStream` | `STT_STREAMS` (`stt/index.ts`) |
| Batch speech recognition | `transcribe` | `TRANSCRIBERS` (`speech/batch/transcribe.ts`) |
| Streaming speech | `SpeechStream` | `SPEECH_STREAMS` (`speech/stream/index.ts`) |
| Batch speech | `synthesize` | `SYNTHESIZERS` (`speech/batch/synthesize.ts`) |
| Realtime voice | `RealtimeSession` | `REALTIME_DIALECTS` (`realtime/session.ts`) |
| Embedding models | `EmbeddingModel` | `EMBEDDING_MODELS` (`embedding/index.ts`) |
| Decision models | `DecisionModel` | `DECISION_MODELS` (`decision/index.ts`) |
| Reranking | `RerankModel` | `RERANK_MODELS` (`rerank/index.ts`) |
| Image generation | `ImageModel` | `IMAGE_MODELS` (`image/index.ts`) |
| Web search | `Searcher` | `SEARCHERS` (`search.ts`) |
| Model lists | `listModels` | `LISTINGS` (`models.ts`) |

A new provider is its catalog entry (its offers, prices and free key check), a file for each kind
it offers, beside that kind's others, and a line in each kind's table; chat needs only its line
([Requests](#requests)). The local app checks a key with the catalog's `check` unless `KEY_CHECKS`
(`apps/bot/src/local/checks.ts`) needs more.

## Roles

| Role | Settings | Variables | Default | Spends |
| --- | --- | --- | --- | --- |
| hearing | `hearing.provider`, `hearing.model`, `hearing.language` | `STT_PROVIDER`, `STT_MODEL`, `STT_LANGUAGE` | Soniox `stt-rt-v6` (`none` for off) | in a call, a chat's voice message |
| mind | `mind.provider`, `mind.model` | `LLM_PROVIDER`, `LLM_MODEL` | OpenRouter `~google/gemini-flash-latest` | in a call |
| voice | `voice.provider`, `voice.model`, `voice.voiceId` | `TTS_PROVIDER`, `TTS_MODEL`, `TTS_VOICE_ID` | Fish Audio `drama-3` (`none` for off) | in a call, a chat's voice reply |
| realtime | `realtime.provider`, `realtime.model`, `realtime.voice` | `REALTIME_PROVIDER`, `REALTIME_MODEL`, `REALTIME_VOICE` | off | in a call |
| gate | `knowledge.gate.provider`, `.model` | `RETRIEVAL_GATE_PROVIDER`, `RETRIEVAL_GATE_MODEL` | OpenRouter `~typesafe/jev-latest` | in a call, a chat's director |
| rerank | `knowledge.rerank.provider`, `.model` | `RERANK_PROVIDER`, `RERANK_MODEL` | OpenRouter `cohere/rerank-4-fast` | in a call, MCP |
| memory | `memory.provider`, `memory.model` | `MEM0_LLM_PROVIDER`, `MEM0_LLM_MODEL` | her chat provider and model | after a turn |
| selfie | `selfie.provider`, `selfie.model` | `SELFIE_PROVIDER`, `SELFIE_MODEL` | OpenRouter `openai/gpt-image-2.5-flare` | in a call |
| transcription | `transcription.provider`, `.model` | `TRANSCRIBE_PROVIDER`, `TRANSCRIBE_MODEL` | Soniox `stt-async-v6` | jobs |
| refine | `refine.provider`, `.model` | `REFINE_PROVIDER`, `REFINE_MODEL` | OpenRouter `~google/gemini-pro-latest` | jobs |
| embeddings | `embeddings.provider`, `.model` (app-wide) | `EMBED_PROVIDER`, `EMBED_MODEL` | OpenRouter `google/gemini-embedding-2-preview` | jobs, calls, MCP |
| assistant | `assistant.provider`, `.model` (app-wide) | `ASSISTANT_PROVIDER`, `ASSISTANT_MODEL` | OpenRouter `~google/gemini-flash-latest` | tasks |
| assistant-quick, -coding, -research | `assistant.quick.provider`, `.model`, and `.coding`'s and `.research`'s (app-wide) | `ASSISTANT_QUICK_PROVIDER`, `ASSISTANT_QUICK_MODEL`, and `_CODING_`'s and `_RESEARCH_`'s | the assistant's | tasks of that kind |
| search | `assistant.search.provider`, `.model` (app-wide) | `ASSISTANT_SEARCH_PROVIDER`, `ASSISTANT_SEARCH_MODEL` | OpenRouter `exa` | a task's `web_search` |

The local app's setup wizard requires the mind, which every chat needs, recommends hearing and
voice, which calls need, and offers the optional embeddings and gate; for a persona on a realtime
model, it requires that model's key in place of the three. For each role it lists every provider
that offers it, the default marked Recommended ([web-app.md](web-app.md#the-setup-wizard)).

The decision models the retrieval gate asks are a category of their own, `decision`: OpenRouter
lists them under `output_modalities=decisions` (Jev, Reflex, d1 and others), and the catalog
carries their prices. The gate's threshold was set on Jev; run the gate benchmark before trusting
another one.

Memory follows the mind: unset, it uses her chat account, and her chat model while the two
accounts' providers match, as `modelFor` resolves it. Embeddings are app-wide, because every
persona's index and the memory collection share one vector space.

The assistant runs the tasks of Assistant Mode, app-wide. It defaults to OpenRouter and each
provider's default model (`~google/gemini-flash-latest` on OpenRouter; providers without one need
`ASSISTANT_MODEL`), and her chat model is never the fallback.

The task kinds follow the assistant as memory follows the mind (`follows: "assistant"`): a kind
with nothing set runs on the assistant's account and model, a model alone on the assistant's
account, another account of the assistant's provider its model too, and an account of another
provider takes its own model or, unset, that provider's default model. `selectTask(kind)`
(`resolve.ts`) picks a task's model at each run, and when a kind's own can't run (a modelless
provider's account without a model, an account with no key, one Eidolon doesn't know), it returns
the assistant's with the reason as `fallback`; `other`, and no kind, are the assistant's own. It
throws as `select` does when the assistant can't run either. Each kind's usage is recorded as role
`assistant` ([assistant.md](assistant.md#kinds)).

Search is a category of its own, `search`, with one role: tasks' `web_search`. Its only offer is
OpenRouter's `openrouter:web_search` server tool, closed to the engine `exa` at $7 per 1,000
searches: `auto` and `native` would search at the carrier model's own provider's price.
OpenRouter searches only inside a model's request, so `openRouterSearcher` (`search.ts`) sends
one small carrier request a search, `openai/gpt-6-luna` with reasoning off, the tool forced once
(`max_uses: 1`, `max_total_results`, `max_tool_calls: 1`), and reads the results from the
reply's `url_citation` annotations, each page's title, URL and Exa's excerpt, so the query
reaches OpenRouter, the carrier model's provider (OpenAI) and Exa. It goes through
`OpenAIChatClient`, with OpenRouter's attribution headers and the client's retries, and reports
one record: role `search`, model `exa`, the carrier's tokens, the searches billed and
OpenRouter's `usage.cost`, about $0.007. A reply that counts several searches is recorded as one,
as billed, and one in which none ran is reported, then fails.

## Accounts

A role's `provider` setting names an account. Every provider has a default account under its own
id, so `LLM_PROVIDER=openai` and `mind.provider: openai` mean OpenAI's, and Settings → Providers
in the local app adds more, as many of one provider as there are keys: the second OpenAI account
is `openai-2`, and `mind.provider: openai-2` picks it. A persona picks an account per role in her
studio. The ChatGPT card on that page is no account: it signs in with the owner's ChatGPT
plan for the desktop app's Skydive, and no role names it
([skydive.md](skydive.md#the-chatgpt-sign-in)).

A default account is the one the environment configures, so a server needs no file:

| | Key | API base |
| --- | --- | --- |
| Default account | its variable (`OPENAI_API_KEY`), then its entry's `apiKey`, then the same variable in `credentials.json` | its variable (`OPENAI_BASE_URL`), then its entry's `baseUrl`, then `settings.yaml` where a row holds it (OpenRouter's and OpenAI's), then the provider's own |
| Added account | its entry's `apiKey` | its entry's `baseUrl`, then the provider's own |

Only a provider with a base variable takes an API base. Soniox, Fish Audio, ElevenLabs, Deepgram
and Cartesia stream from hosts of their own, which a base wouldn't move, and Cohere has no
variable, so the app refuses a base for their accounts. OpenAI's and xAI's realtime connections
follow the base: `https://proxy.example.com/v1` streams from `wss://proxy.example.com/v1/realtime`.

A provider's own settings work the same way: MiniMax's group id is `MINIMAX_GROUP_ID` for the
default account and `options.groupId` in an entry. The entries live in `credentials.json`, under
`accounts` ([personas.md](personas.md#layers) has the file):

```json
{
  "accounts": {
    "openai": { "provider": "openai", "apiKey": "sk-…" },
    "openai-2": {
      "provider": "openai",
      "name": "OpenAI (work)",
      "apiKey": "sk-…",
      "baseUrl": "https://proxy.example.com/v1"
    },
    "minimax": { "provider": "minimax", "apiKey": "…", "options": { "groupId": "…" } }
  }
}
```

An id is lowercase letters, digits and dashes, and an entry under a provider's id must be that
provider's. Saving a default account's key in the app moves it out of the variable it was saved
under into the entry. `EMBED_API_KEY` with `EMBED_BASE_URL`, and rerank's and refine's, still move
one role alone, but only on the route they moved before accounts: OpenRouter's own account, the
role's default. A role on any other account uses that account's key and base, so a hidden override
can't outlive picking one. Removing an account a settings file names is refused (`account-in-use`)
until no role names it.

Ollama takes no key and costs nothing; `openai-compatible` is any other server that speaks
OpenAI's chat, embeddings, transcription (`/audio/transcriptions` or realtime `/realtime` when
`OPENAI_COMPATIBLE_STT_PROTOCOL=realtime`), or speech (`/audio/speech`) API, which needs an API
base (`OPENAI_COMPATIBLE_BASE_URL`) and has no default chat/embedding model. `fish-speech` talks to
a self-hosted open-source Fish Speech server (`FISH_SPEECH_BASE_URL`, default
`http://127.0.0.1:8080`), checks `GET /v1/health`, synthesizes via `POST /v1/tts` with an optional
`reference_id`, and sends `FISH_SPEECH_API_KEY` as Bearer auth only when set.

## Model lists

The local app's model fields list what the account's provider offers now, from its API:
OpenRouter's public lists (chat, embeddings, rerankers, decision models and image models), the
`/models` of every OpenAI-compatible API (OpenAI's and Gemini's split by kind from the ids),
Anthropic's, Soniox's, ElevenLabs', Deepgram's and Cohere's. Cartesia and MiniMax have no
listing, and an account without a key, a refused key or a failed request leaves a plain field
with the reason under it. Any id typed is used as typed.

Fish Audio has no listing either, but its models are a closed set: its API reference names them
as the values of the `model` header, and a request naming any other runs on `s2.1-pro` without a
word. Its offer is `openModels: false`, so its field is a choice among the catalog's models,
which mirror that list; the key check in the app warns about an unknown one saved by hand.
MOSS's API lists every model it serves, but Eidolon doesn't read that list: its offer is closed to
the three whose speech streams (`moss-tts-2.0-flash-preview`, `moss-tts-2.0-pro-preview` and
`moss-tts-1.5-flash`), since `moss-tts-1.0-pro` answers a streamed request 400 and MOSS-TTSD speaks
dialogue on an endpoint of its own. OpenRouter's web search is closed too, for another reason: it refuses an engine it doesn't know
with a 400, but its `auto` and `native` engines search at the carrier model's own provider's
price, so the search role offers `exa` alone. PUT settings doesn't check a closed offer's model,
so one set by hand in `settings.yaml` or the environment runs as set, and is billed as reported.
`GET /api/local/accounts/:id/models`
keeps a list for ten minutes, a failure for thirty seconds, and forgets an account's when the
account changes.

The catalog's models are not a picker's list. They carry prices (the providers' published
pay-as-you-go rates as of 2026-11-08; MOSS's, which it bills in yuan, at CNY 6.7 to the dollar on
2026-12-18), an embedding model's largest dimension, a model's call-time
fields and default models; a model the catalog doesn't know runs all the same, priced from the
response where the provider reports a cost, and unpriced elsewhere.

## Where a role's settings come from

The layers are the ones [personas.md](personas.md#layers) describes, with one rule
added: **a model or voice belongs to its provider.** An environment variable such as `LLM_MODEL`
belongs to the environment's `LLM_PROVIDER`; a persona whose `persona.yaml` picks an account of
another provider doesn't inherit it, and the local app shows the row as hers alone. Saving an
account of another provider in the app clears the model and voice that belonged to the old one;
two accounts of one provider share their models.

The variables that named a provider before roles had providers still work, but only while that
provider fills the role: `SONIOX_MODEL` (hearing), `OPENROUTER_MODEL` (mind), `FISH_MODEL` and
`FISH_VOICE_ID` (voice), `FISH_VOICE_ID_<STYLE>` (voice styles) and `SONIOX_ASYNC_MODEL`
(transcription). The neutral name wins where both are set.

One model can be reached two ways. Claude runs on an OpenRouter account as
`anthropic/claude-sonnet-5.5`, or on an Anthropic account as `claude-sonnet-5-5`. On OpenRouter
the response carries what the request cost; on a maker's API the catalog's price estimates it.

## Requests

A chat provider's line in `CHAT_DIALECTS` names the wire it speaks, Anthropic's Messages API or
OpenAI-compatible chat, and where its API parts from OpenAI's own: whether it takes `developer`
messages, `stop` or a second system message, the fields a mind sends over every other (DeepSeek's
thinking off, Anthropic's fallbacks), OpenRouter's attribution, cost and own fields, and what a
JSON caller's body becomes there. The minds and the JSON posters read it and name no provider.

- **Anthropic** goes through `AnthropicClient`: `x-api-key`, `anthropic-version`, prompt caching,
  and the server-side fallback beta with `fallbacks: "default"` on the models that offer one. It
  sends no `temperature`, `top_p` or `top_k`, which the current models refuse.
- **Every OpenAI-compatible chat API** goes through `OpenAIChatClient`, a fetch-based stand-in
  for the slice of the OpenAI SDK a mind needs. A model's `live` fields in the catalog
  (`reasoning_effort`, `enable_thinking`) keep thinking low in a call, where the first word's
  latency is what the viewer hears. Gemini's API takes one system message, so later ones are sent
  as user messages, and recalled memories go as a `developer` message only to OpenAI's own API,
  as a user message everywhere else.
- **Images the viewer sent in a chat** go to every OpenAI-compatible API as `image_url` parts with
  base64 data URLs, and to Anthropic's as base64 `image` blocks. Which models see images isn't
  in the catalog: an OpenAI-compatible model that refuses them is asked again at once with a note
  in place of each, and so is every later request to it on that server while the process runs
  ([chat.md](chat.md#the-viewers-files)). Anthropic's models all see images.
- **Both chat clients retry as the SDKs they replace did:** twice, on a dropped connection or a
  408, 409, 429 or 5xx, after the server's `retry-after` or a short backoff, and never once a
  reply has started streaming.
- **OpenAI's own API** gets `max_completion_tokens` for `max_tokens`, and no `temperature` or
  `top_p` for its reasoning models, which refuse them; OpenRouter makes that translation itself.
- **Embeddings**, retrieval's and Mem0's alike, are one `EmbeddingModel` request: on OpenRouter it
  asks for its cost (`usage.include`) and carries the attribution headers. Retrieval's retries a
  failed request five times, and a 200 without vectors, OpenRouter's way of passing an upstream
  error on, five times more, a quota error's ten times a minute apart; Mem0's, made during a
  turn, retries twice, as the OpenAI SDK did, and fails on such a 200 at once.
- **The rest** (reranking, the decision API, image generation, memory extraction and refinement)
  post plain JSON with `fetch` and report what they used the same way.

## Speech without a WebSocket

Fish Audio, ElevenLabs, Cartesia and Soniox stream speech over a WebSocket that stays open for the
call; Fish Speech (self-hosted), MiniMax, MOSS, OpenAI and `openai-compatible` answer one HTTP
request per sentence (`transport` in the catalog). Both
kinds are supported, and both are interruptible: when the viewer talks over her, the call
cancels the reply, which aborts a request in flight and drops the audio queued behind it, whatever
the transport. What an HTTP voice costs instead:

- a request's round trip before each sentence starts, rather than one connection's setup per call;
- no prosody carried across sentences, since each is synthesized alone;
- no word timestamps, which nothing in a call relies on today.

A provider whose API can neither stream nor be cancelled (one that returns a whole reply's audio
in one response) would hold an interrupted reply's audio until it arrived, and is better left out
of the catalog than added.

MOSS streams raw PCM in a format a request can't choose, which each answer's `x-sample-rate`,
`x-channels` and `x-bit-depth` headers name: 48 kHz 16-bit, in two channels from the 2.0 models,
which are mixed into one, and one from 1.5. Any other format fails the sentence. On 2026-12-20 its
first audio came about 1 s after the request on the Flash models, and about 3 s on 2.0 Pro.

Delivery cues are the other difference between voices. Her prompt may teach Fish Drama 3's
`[…]` directions and paired tags; `stripMarkup` takes out what a model can't perform before it is
spoken (`markup` in the catalog says which a model reads), and the studio says so beside the
voice model.

## Voice messages: batch speech

A chat's voice messages ([chat.md](chat.md#voice-messages)) are made and heard whole, one request
each, by `@eidolon/providers/speech-batch` (`packages/providers/src/speech/batch/`). A role's
account, model and voice are the ones a call uses, and `speechSupport` says whether its provider
offers each. Every voice provider in the catalog synthesizes and every
hearing provider transcribes; a provider added later without a client falls back to text, and to
`409 missing-key` for the viewer's voice messages.

**Synthesis,** `synthesize`, on the voice role, always asks for MP3, which every one of them offers
and every browser plays. The voice is `voiceOf`, as a call picks it, unless her voice-style tool
switched it for that reply.

| Provider | Request | Voice | Notes |
| --- | --- | --- | --- |
| Fish Audio | `POST {base}/v1/tts`, the model in the `model` header | `reference_id` | 128 kbps, `latency: "normal"` and no `normalize`, as a call asks; `drama-3` gets her cues as written |
| Fish Speech (self-hosted) | `POST {root}/v1/tts` | `reference_id` when set | `format: "mp3"`, 128 kbps, no `normalize` or `model` header; optional bearer key |
| OpenAI | `POST {base}/audio/speech` | `voice`, else `marin` | `response_format: "mp3"` |
| OpenAI-compatible endpoint | `POST {base}/audio/speech` | `voice` when set | `response_format: "mp3"`, optional bearer key |
| ElevenLabs | `POST {base}/v1/text-to-speech/{voice}?output_format=mp3_44100_128` | in the path | `model_id` |
| Cartesia | `POST {base}/tts/bytes` | `{ mode: "id", id }` | `Cartesia-Version: 2026-03-01`, as pipedog's service spoke; the spoken language |
| MiniMax | `POST {base}/t2a_v2?GroupId=…` with `stream: false` | `voice_setting.voice_id`, else `Calm_Woman` | The account needs a group id. The audio comes back as hex, its length in `extra_info`; a `200` whose `base_resp.status_code` isn't 0 is a refusal |
| MOSS | `POST {base}/audio/speech` | `voice_id`, else 暖暖 (Nuannuan) | `response_format: "mp3"` |
| Soniox | `POST https://tts-rt.soniox.com/tts`, its own host | `voice`, else `Bryce` | The spoken language |

ElevenLabs and Cartesia have no default voice, so a role with none set fails there, and her reply
goes as text, as it does when a provider answers with no audio. Her text goes through
`stripMarkup` with the model's `markup` from the catalog, as a call's does: `drama-3` keeps all her
cues, a model that reads `[…]` (Fish's `s2` models, ElevenLabs' `eleven_v3`) keeps those and loses
the paired tags, and any other loses both. Each request reports the characters and UTF-8 bytes it
spoke, under the voice role, priced by the catalog: Fish by the byte, ElevenLabs and MOSS by the
character.
Its length is the provider's figure (MiniMax's) or counted from the MP3's frame headers.

**Transcription,** `transcribe`, on the hearing role, takes the clip as the browser recorded it
(WebM with Opus, MP4 on Safari, Ogg or MP3). The language hint is a call's: `STT_LANGUAGE`, else
`TRANSCRIBE_LANGUAGE`, else `zh`, and `none` lets the provider detect it.

| Provider | Request | Model | Notes |
| --- | --- | --- | --- |
| OpenAI | `POST {base}/audio/transcriptions`, multipart, the file named `voice.<ext>` | `gpt-realtime-whisper`, which serves Realtime sessions alone, becomes `gpt-4o-transcribe` | Its length when `usage` is in seconds; token usage is reported as tokens |
| OpenAI-compatible endpoint | `POST {base}/audio/transcriptions`, multipart, the file named `voice.<ext>` | as set | Optional bearer key; live calls also use HTTP `/audio/transcriptions` segmented by local VAD (500 ms pre-roll) unless `sttProtocol` is `realtime` |
| Deepgram | `POST {base}/v1/listen?model=…&punctuate=true`, the raw clip | as set | `detect_language` without a hint; the length from `metadata.duration` |
| ElevenLabs | `POST {base}/v1/speech-to-text`, multipart | `_realtime` dropped | `tag_audio_events: false`, so the transcript holds only words, as a call's does |
| Soniox | Its async files API: upload, create a transcription, poll every 500 ms, fetch the transcript, then delete both | `stt-rt-*` becomes `stt-async-*` | Only `STT_LANGUAGE` becomes a hint, as in a call. The deletes run after the transcript is returned, without holding it up, and even when the request fails or is abandoned, each with 10 s of its own; a 404 is quiet. It shares only the endpoints with `laplace-transcribe`'s client, whose retries, uploads streamed from disk, reference ids and error texts a voice message doesn't want |

Each request reports the clip's seconds, the provider's figure else the recorder's, under the
hearing role, priced as the transcription role prices that model: Soniox's async models by the
hour. A failed request is a `ProviderHttpError` (`httpError`), and a missing key or group id a
`ProviderConfigError`. A request that outlasts its time limit
([chat.md](chat.md#the-clients)) fails with `<provider> didn't answer within <n> s`. For a viewer's
voice message, `POST voice` answers them `502 upstream-failed` and `409 missing-key`; her
voice reply goes as text after either.

## Realtime models

A realtime model hears, thinks and speaks in one session: OpenAI's `gpt-realtime` models and
xAI's Grok voice agent. `realtime.provider` turns one on for a persona, in place of the hearing,
mind and voice roles, which stop applying until it is turned off. It is experimental: the session
is `@eidolon/providers/realtime`, a call on it `runRealtimeCall`
([voice-engine.md](voice-engine.md#realtime)), but no call has been made through it with a live
key.

In the local app, the studio's Mind section opens with **How she talks**, a choice between three
models and a realtime provider. Choosing one swaps the three-model card for the realtime model and
voice, and lists what changes:

- she speaks in one of the realtime model's own voices, not the voice picked for her, and the
  Voice section says so;
- the delivery cues in her prompt aren't performed: `REALTIME_DELIVERY_LINE` tells her to put
  them in her voice instead;
- she can't switch voice styles, so the `change_voice_style` tool isn't offered;
- her facts, archive and memories reach the model from the transcript of what the viewer said,
  so they can trail a quick reply.

The model detects turns itself, so no local VAD runs beside it. Its key replaces the three call
keys in Settings and the wizard, and home's readiness drops the voice item.

## Usage and cost

Every request that spends money reports what it used (tokens in, cached and out, characters,
bytes, seconds of audio, images, searches) through `reportUsage`. A call, a chat turn, a job, a
task and an MCP request each run inside `withUsageScope`, so the code that spends needn't know
who asked.
A record's cost is, in order: what the provider's response says it billed (OpenRouter's
`usage.cost`, the decisions API's), else the catalog's list price for that model on that day,
promotions included, else the caller's own estimate, else none, and it is kept as `unpriced` with
its usage. A record names the provider whose API the request reached, so a role's own base at
another provider's API (`RERANK_BASE_URL` at Cohere's) is that provider's spend, priced from its
models. A task's requests, searches and reviews also hand each of their records, cost and all, to
the task's own meter (`tap`), which its card and its spend question go by. The offline chain's own
reports, `laplace-transcribe`'s, `laplace-refine`'s and the pipeline's plan, price from the catalog
the same way ([typescript.md](typescript.md#refine)).

`@eidolon/usage` keeps the records in SQLite, at `EIDOLON_USAGE_DB` or `<data home>/usage.db`, in
WAL mode with a busy timeout, because the bot, the local app and every job's CLI write to one file.
Each record carries the persona active in the process that spent it. A ledger that can't be opened
logs one warning and records nothing; a request never fails for it.

The local app's **Usage** page reads it through `GET /api/local/usage?from=&to=&persona=`: spend
per day or month stacked by provider, then tables by provider, by model and task, and by persona.
A provider's or a model's line says what it used in its own units, searches included; a persona's
gives her requests and spend. Estimated spend is marked `≈`, and the totals say how much of it is
estimated and how many records had no price. A provider keeps its color whatever the filter, from
its place in the catalog among every provider the ledger knows.

## Production

Nothing has to change. Every default reproduces the old behavior, and the provider-named
variables in production's `.env` keep working: they configure each provider's default account,
and a role that names a provider names that account. A second account of one provider is an entry
in the mounted data home's `credentials.json`, which the environment can't express. Two things are
worth doing:

- **Keep the provider-named variables while production keeps `eidolon-python` as its rollback
  image.** That image reads only those, so a role moved to another provider with the neutral
  names would roll back to the old defaults.
- **Give the ledger a writable path** if production's spend should be recorded. The mounted data
  home is read-only, so the default path logs a warning and records nothing. Point
  `EIDOLON_USAGE_DB` at a writable volume, such as the one holding `MEM0_HISTORY_DB_PATH`, and read
  it with `sqlite3`. For the Usage page, snapshot it with `sqlite3 <path> ".backup usage.db"` (a
  copy of the file alone can miss what its WAL holds), and put the snapshot in place of the local
  data home's `usage.db` while nothing that records to it runs: the local app, a bot or an offline
  command.
