# Shop the Look: technical design

**Status:** The landing page, scenario-owned layouts, shopping context,
retrieval constraints and staged card events are implemented locally. Earlier
synthetic tests and bounded live checks covered the previous implementation.
Hosted identity access, provider behavior under interruptions and representative
relevance for this revision remain unverified.
**Requirements:** [Shop the Look functional requirements](functional-requirements.md)
and the [shared design](../solution-design.md).

## 1. Decisions and scope

The generic landing page opens distinct scenario-owned page layouts,
registered at build time. Pages reuse shared media/session/caption components
and server infrastructure rather than duplicating the live runtime. Keep
retail policy, presentation, tools and schemas inside the shopping scenario.
Selection occurs before starting a session; navigation away from an active
session must confirm and perform bounded cleanup.

The user requested automatic use of the shared video, without snapshot or crop
prompts. Disclose the frame transfer before the user chooses to share the
camera. For an ambiguous target ask which item or for a closer view. Prefer
the catalog's category fields; label inferred categories and place uncertain
products in Other.

No separate image stream replaces WebRTC: a search frame is a distinct,
bounded transfer to the backend for a specific search. Spoken
acknowledgement is prompted and evaluated, not promised as a provider feature.

## 2. Architecture and trust boundaries

The following depicts the media and tool trust boundaries; the landing and
staged shopping architecture follows in section 5.1.

```mermaid
flowchart LR
    U[User] --> B
    subgraph Browser["Browser"]
        B["Shared live shell<br/>controls and captions"]
        P["Shop the Look view<br/>frame, results and catalog menu"]
        B --- P
    end
    subgraph Backend["Trusted Node.js backend"]
        S["Session ownership<br/>and event routing"]
        T["Shop the Look<br/>validated search tools"]
        M["Bounded catalog taxonomy<br/>facet discovery and cache"]
        R["Catalog result mapping<br/>and image access policy"]
        S --> T --> R
        T --> M
    end
    L["Azure GPT-Live<br/>and Responses deployment"]
    V["Compatible multimodal<br/>embedding service"]
    A["Foundry IQ<br/>existing search index"]
    I["Approved product<br/>image source"]
    B <-->|"WebRTC: audio, video input and events"| L
    S -->|"SSE: capture request and session notices"| B
    B -->|"HTTPS POST: single JPEG frame"| S
    B <-->|"HTTPS: session setup"| S
    S <-->|"Authenticated sideband: control and tool events"| L
    T -->|"Entra: text or current frame"| V
    T -->|"Entra: keyword and vector query"| A
    M -->|"Entra: category facets"| A
    R -->|"Approved, bounded image access only"| I
    P <-->|"Catalog facets and presentation events"| S
```

The browser is not authoritative for tools, product records, image URLs,
consent on another user's session, or scenario selection. The sideband carries
control/events only. The server-sent events (SSE) connection carries the
capture request, not the image. The browser uploads an optional frame in a
separate same-origin HTTPS request, never as the primary live media transport.
An image service must not be added until its source and authentication are
verified; the diagram is a target, not evidence that it already exists.

## 3. Interaction and search lifecycle

```mermaid
sequenceDiagram
    actor User
    participant UI as Shared shell and shopping view
    participant Live as GPT-Live and Responses
    participant Server as Trusted session and shop tools
    participant Embed as Compatible embedding service
    participant Search as Foundry IQ search index
    UI-->>User: Disclose automatic frame transfer for visual search
    User->>UI: Start Shop the Look and optionally share camera
    UI->>Server: Open HTTPS event stream for the owned session
    UI->>Live: WebRTC audio and video input
    Live-->>UI: WebRTC audio and events
    User->>UI: Ask to find an item
    UI->>Live: Speech over WebRTC
    Live-->>UI: Natural acknowledgement when generated
    Live->>Server: Delegated search tool call over control sideband
    Server-->>UI: SSE searching notice
    Server->>Server: Validate request and resolve categories
    Server-->>UI: SSE context notice
    opt Search requires a camera still
        Server->>Server: Create pending capture with unique request ID
        Server-->>UI: SSE capture event with request ID
        Note over Server: Wait for frame or cancellation
        UI->>UI: Capture current preview frame and encode JPEG
        UI->>Server: HTTPS POST JPEG with session and request IDs
        Server->>Server: Check session ownership and validate JPEG
    end
    Server-->>UI: Actual embedding and catalog-search activity events
    Server->>Embed: Generate compatible query vectors
    Embed-->>Server: Query vectors
    Server->>Search: Run bounded keyword and vector retrieval
    Search-->>Server: Candidate records
    Server->>Server: Validate, group and map permitted fields
    Server-->>UI: Correlated validated product groups
    Server->>Live: Function result and Responses continuation
    Live-->>UI: Spoken answer and native captions
    UI-->>User: Product cards and conversation
```

1. A speech-only request carries a bounded, normalized query and optional
   explicit category to the catalog tool. Combine searchable product metadata
   with Vision text-to-image vectors against `imageVector` and metadata text
   vectors against `textVector` using their matching embedding models.
2. An image-similarity request must not assume the backend sees WebRTC frames.
   After validating the tool arguments and resolving categories, the backend
   creates a session-owned pending capture and emits a `capture` event with a
   unique capture request ID over the existing
   `GET /api/sessions/:id/events` SSE stream. The search awaits the response.
   On receiving that event, the browser draws the **current local camera
   preview** to a canvas and encodes a JPEG. This is the capture moment, not
   the time the user started speaking or the time embedding begins. It is not
   a screenshot of the whole screen.
3. The browser sends the JPEG as the body of
   `POST /api/sessions/:id/captures/:requestId`, with the content type
   `image/jpeg`. The backend checks the session owner and active pending request,
   validates the JPEG, and resolves the waiting capture. It sends the frame to
   Azure Vision for a whole-frame embedding, then uses the resulting vector in
   the catalog search. One captured frame is reused across categories in that
   search. Camera-off, an unready preview, the 60-second capture timeout,
   session close or cancellation prevents a pending capture from completing.
   The backend rejects duplicate or no-longer-pending submissions. A frame
   already submitted cannot be recalled by stopping the camera.
4. If one item is requested from a complex scene, the live model supplies a
   target description and category; the adapter combines a whole-frame vector
   with a compatible target-text vector and keyword query. Image embeddings
   describe the full submitted frame; this is not object localization or an
   isolated crop. If ambiguous, ask which item or for a closer view. Relevance
   for multi-item scenes requires representative evaluation.
5. Search adapter output is validated, deduplicated and bounded. Emit a typed
   product-results event to the owned session and return an appropriately
   bounded, grounded summary to the model. The same validated result is the
   source for both. UI events are not evidence that speech was heard.
6. Bind in-flight searches to a session-owned latest-search controller and
   call ID. A newer request can supersede an unfinished older request; late
   results from superseded work, a closed session or another scenario are
   discarded. Completed results already displayed remain across later searches.

The server dispatches bounded tool work asynchronously so it can accept
automatic frames and newer calls while a search is pending. A session-owned
abort controller suppresses stale publication and stale continuations; each
function call still receives its own output. Tests cover synthetic overlapping
calls. The Responses configuration disables parallel tool calls, so whether
the target deployment issues a later call during an outstanding delegation,
and how it handles superseded outputs, still requires live verification.

## 4. Search, grouping and product cards

| Query intent | Proposed retrieval | Important limitation |
|---|---|---|
| Spoken text | Searchable metadata plus Vision text vectors against `imageVector` and text-embedding vectors against `textVector`. | Do not mix the two embedding spaces. |
| Visual similarity | Embed an automatically selected current frame and search `imageVector`. | A whole-frame vector does not isolate one item. |
| Image plus instruction | Combine the frame vector with a target-description vector in the same Vision space and a keyword query. | Targeting and relevance remain probabilistic and require evaluation. |

Foundry IQ [hybrid queries](https://learn.microsoft.com/en-us/azure/search/hybrid-search-overview)
combine a full-text query and vector query in one request and merge their
rankings; the merged score must not be presented as a probability.
The implemented text request sends the user's search terms with both a
Vision text-derived vector against `imageVector` and a text-model vector
against `textVector`. An image request sends the target description and
category as keyword text, plus the whole-frame and target-text Vision vectors
against `imageVector`. Filters also constrain category, recipient preference
and any applicable budget. Hybrid retrieval does not guarantee relevance.

Use the existing index as read-only; do not rebuild or overwrite it. Select
only required fields and never return embeddings to the browser or model.
Catalog descriptions, paths and model-generated classifications are untrusted.
Bound query length, result count, request duration and payload sizes.

The supplied indexing pipeline defines `articleType`, `subCategory`,
`masterCategory`, `gender`, `season`, `usage`, `baseColour` and `imageUrl`,
as well as integer `price` and string `currency` fields. The selected index
stores demo prices rather than verified current retail prices; inventory,
outfit-compatibility and product purchase information are not established.
A read-only check of the selected index with a developer identity
confirmed these category and metadata fields are retrievable, filterable and
facetable; `price` and `currency` are also retrievable and filterable. Observed
currency is INR. Observed department values are Men, Women, Unisex, Boys and Girls;
season has four named values and 21 blank entries. This does not validate the
meaning or correctness of individual labels, nor hosted-identity access.
The shopping policy resolves requests against bounded, recently fetched index
category facets, prefilters by the selected category field and value and
validates returned metadata again.
Unknown or ambiguous categories require clarification; they do not become an
unconstrained search. The bounded companion policy below addresses the
previously observed unrelated-category gap without asserting outfit accuracy.
Completed groups from other searches remain available as clearly labeled history.
Do not equate vector relevance with a calibrated
probability, accuracy or identity match.

The shopping scenario starts a nonblocking taxonomy warmup when its session
starts; the generic landing page and unrelated scenarios do not contact
Search. A failed warmup is logged without preventing the session from starting.
Concurrent callers share a refresh while retaining independent cancellation.
The adapter retrieves global facets and master-filtered subcategory facets,
caches a validated snapshot for 60 seconds per process, and fails explicitly if
the snapshot is incomplete or cannot be refreshed. The model may request the
taxonomy again; the server independently resolves every requested category
against the current snapshot before searching. Category labels are untrusted
catalog data, not instructions. The two reviewed companion relationships are
separate curated policy and are used only when their labels exist in the
current taxonomy.

Within one shopping tool request, the adapter acquires cognitive and Search
tokens concurrently and reuses still-valid, separately scoped tokens. It also
parallelizes compatible vectorization requests and reuses identical vectors
only within that request. Image target-text vectors remain category-specific.
Shared work stops when its last consumer cancels or fails, and failures are
not retained as successful cache entries. No credentials or vectors are
persisted or shared across shopping requests by the application.

Cards show validated description, catalog price and currency when available,
accessible image alt text, and image only when a safe image source can be
verified. Price is not proof of a real offer. Do not invent prices, stock, purchase
links or categories. The pipeline records product URLs at an external retailer
CDN, not Blob Storage. A backend image adapter must use a configured, approved
host allowlist, validate paths and redirects, and enforce content-type, size and
timeout limits. Never fetch arbitrary catalog-supplied URLs, local filesystem
paths, redirect targets or user/model-supplied URLs. The CDN's availability
and usage terms, and the privacy implications of external image requests,
remain to be checked.

## 5. Presentation and contracts

The shared runtime owns start/stop, media and captions; a trusted static
registry routes from the landing page to a scenario-owned layout that composes the
same shared controls. A running session is closed rather than carried across a
scenario change; no arbitrary server-provided code is loaded.
Show a keyboard-accessible horizontal product list or carousel per group,
alongside the transcript, with empty/loading/error states and safe image
fallbacks. A visible search-in-progress state does not imply the assistant
has spoken an acknowledgement.

The shopping view also displays actual search activity for the current
request. The catalog adapter emits start and completion or failure for each
real image embedding, Vision text embedding, text embedding and hybrid Search
operation through the existing session-owned scenario-event path. Shared
request-scoped embeddings emit activity only when work is performed, not for
cache reuse. A per-operation ID distinguishes parallel or repeated work; the
browser validates the event, associates it with the active request and ignores
late or stale events. The labels identify whole-frame image work rather than
claiming a cropped item was isolated. No query, transcript, image, vector or
provider data is included in these notices. Activity remains visible after
completion until the next search or session reset, including failures.

On desktop the shopping page gives the product workspace more width than the
live controls and bounds its height to the viewport with keyboard-accessible
scrolling. The current request retains all requested primary groups together,
with category buttons that move focus to each group. Previous searches remain
available in labeled expandable history rather than being discarded. At narrow
widths the columns stack and the page scrolls normally; shared controls and
captions remain available.

The shopping page also offers a collapsed **Browse catalog** control, usable
before a conversation starts. Opening it retrieves validated global
`articleType` facet names and record counts from the backend and displays them
in a searchable, keyboard-accessible overlay. Filtering is local; closing the
overlay or resetting the scenario cancels the request and ignores late
responses. Failures are shown with a retry instead of a static fallback. Catalog
counts are not stock or purchase availability and can change. The backend
uses the unfiltered catalog facet snapshot shared with taxonomy discovery; it
expires after 60 seconds and rejects incomplete or excessive facet lists.
This is read-only discovery, not a product search, reservation or order. See
[Foundry IQ search facets](https://learn.microsoft.com/azure/search/search-faceted-navigation).
The scenario registers the endpoint through the trusted server registry. It
requires the existing host, origin and browser-ownership checks and returns
`no-store`; the ownership cookie is not user authentication. Refresh work is
shared with shopping tools, bounded to 30 seconds and independently
cancellable. At most eight catalog-browser requests may wait concurrently,
leaving capacity for shopping tools. Responses exceeding 1,000 article types
fail rather than displaying a partial list.

For optional browser-only latency diagnostics, add `?shopDiagnostics=1`
to the application URL before the scenario fragment and open the browser
console. The scenario emits `shop_latency` measurements with a session-local
numeric request sequence, a fixed milestone name and a duration. These contain
no captions, user or product content, image URL or underlying request ID, and
are off by default. They measure last received input-caption delta to search
notice (when recent), search notice to first primary cards in the DOM, first
primary image load and search completion, and completion to the next output
caption delta. Those caption deltas are not authoritative speech endpoints or
proof that the user heard the answer; DOM insertion and image load do not prove
pixels were painted. The next output caption might belong to different speech.
Browser and server clocks are independent; do not subtract their timestamps.
An image milestone appears only if a primary image actually loads; deferred,
missing or failed images do not become zero-duration successes. For a live
synthetic shopping test, set `LIVE_SHOP_DIAGNOSTICS=1` along with the relevant
`LIVE_SHOP_TEST` or `LIVE_SHOP_IMAGE_TEST` and `LIVE_AUDIO_FILE` settings;
the test prints only the selected browser milestone records. Such tests call
Azure and incur usage charges. In diagnostic mode the live tests also wait
boundedly for a post-completion output-caption delta; a timeout reports that
the measurement was unavailable, not necessarily that audio playback failed.
Compare repeated cold and warm runs by modality, include errors and
cancellations, and do not infer an improvement without a comparable pre-change
baseline.

On the server, `shop.catalog.stage` records a monotonic duration, fixed stage,
outcome and random operation ID. It covers taxonomy cache lookup/refresh,
token acquisition, embedding calls and Search execution; the ID joins stages within the same
backend tool request, not across browser and server clocks. A shared taxonomy
refresh is logged under its initiating operation, which may be the warmup
rather than a waiting tool call. The fields exclude
queries, category labels, recipient data, embeddings, image URLs and provider
identifiers. The separate taxonomy-discovery tool has its own operation ID.
Configure platform log access and retention appropriately.

The shopping view keeps completed request groups in session memory, merges
labels case-insensitively and deduplicates product IDs within each request and
group. New searches, empty results and failures leave earlier groups visible
as request-labeled history; a clear control removes
the current list without cancelling an in-flight search. The view bounds
accumulated results to 1,000 products and groups and reports the limit.
Closing or changing sessions clears the view. Image tokens are deduplicated and
remain valid for the owning session across searches, with a matching 1,000-image
bound; they are cleared on session close. Clearing the view does not revoke
server-side image references before session close.

### Session-only product shortlist

The Shop the Look presentation provides a per-product selection toggle and a
separate shortlist view. It displays only validated catalog details already
presented for selected products. Key the selection set by catalog product ID,
so a product appearing in another category, search or duplicate card remains a
single selection and all visible toggles reflect the same state. Support
removing an individual product and clearing the shortlist independently of the
search-result history. Bound the shortlist to 1,000 products and report the
limit when another selection cannot be added.

Keep shortlist state in browser memory, scoped to the active Shop the Look
session generation. It survives later searches and **Clear results**, even
when the source cards are no longer in the visible result list. Do not send
selection events or the shortlist as backend requests, tool arguments or
results, model context, logs or browser persistence storage. Shortlisted images
use the existing backend image proxy and can generate image requests. Clear it on
session end/reset and before changing scenarios; stale events from an ended
session must not restore it. A new session starts with an empty shortlist.

The card toggle and shortlist controls must be keyboard operable, have
descriptive accessible names and announce selection/removal and clear-state
changes to assistive technology. The shortlist is a browsing aid only: it
does not reserve stock, verify availability, initiate checkout, place an order
or promise that a product can be purchased. It is not a cart.

### 5.1 Landing and shopping experience

```mermaid
flowchart LR
    U[User] --> L[Generic scenario landing page]
    L -->|trusted registry| Q[Live questions page]
    L -->|trusted registry| P[Shop the Look page]
    Q --> C[Reusable media, captions and session client]
    P --> C
    P --> V[Primary and secondary result rails]
    C <-->|WebRTC audio and video| A[Azure GPT-Live]
    C <-->|HTTPS control and disclosed search frame| S[Trusted session backend]
    A <-->|delegation control sideband| S
    S --> O[Scenario search orchestration and policy]
    O --> I[Existing catalog and embedding services]
    O -->|validated staged events| P
```

Desktop recommendation: keep the live preview, transcript and media controls
visible beside a shopping canvas with requested-category tabs and horizontally
browsable product rails. Show primary results first, with optional clearly
separated “Goes well with” rails below or in a collapsible region. A compact
sticky status communicates the active request and recipient. On narrow screens
use a compact preview and accessible expandable conversation, retaining a
visible camera-sharing indicator and stop controls. Do not steal focus or
auto-scroll when results arrive. Use keyboard-operable rails, labeled controls,
announced loading/error changes, text alternatives and reduced motion.
The responsive layout and keyboard-operable rails are implemented; manual
screen-reader, reduced-motion and real-device acceptance remain open.
Each product group can shrink within its grid column so its rail, rather than
the page or result frame, owns horizontal overflow.

### 5.2 Shopping context and retrieval rules

Maintain a bounded session-only context with opaque recipient keys (self or a
user-designated recipient), the active recipient, explicitly stated or
confirmed catalog style preference, requested categories, visible item
description, occasion and climate cues, and request revision. Do not infer
gender, identity or preference from a person's appearance, voice, pronouns or
relationship. A suggestion based on garment styling is tentative and must be
confirmed. Ask for men's, women's, unisex or all styles when the choice is
unknown; do not call this choice a department. Explicit choices override prior context.
Changing recipient or correcting a preference starts a new revision; preserve
older results only as labeled history, not as matches for the new recipient.
No context, images, personal names or private transcripts are logged or
persisted. Provider-side retention is governed separately.

The model may propose an intent, but a trusted server validates it and applies
the following policy:

1. Discover master categories, subcategories and article types from bounded
   catalog facets, including parent/subcategory relationships. Match requested
   products against those values, treating facet strings as untrusted data.
   Unknown or ambiguous category mapping requires clarification, not an
   unconstrained “all” query.
2. With two or more explicitly requested categories, all are primary and the
   request returns only those categories. Do not add unsolicited categories,
   even when one is requested to “go with” another.
3. With one requested category, fetch that primary category first. A bounded
   optional secondary phase may use a reviewed compatibility mapping for
   suitable companion categories. An explicit request for only that category
   suppresses companions. If mapping or relevant evidence is missing, omit
   secondary results; do not describe arbitrary products as matching.
4. Apply the explicit department via validated catalog values before ranking:
   the default for men's or women's includes matching catalog unisex
   items unless the user excludes them; unisex-only excludes other labels;
   all includes the known Men, Women, Unisex, Boys and Girls labels, subject
   to any unisex exclusion. Unknown or absent metadata must not be
   silently marked as matching a constrained preference. Make the choices
   visible and correctable. Confirm actual label semantics before implementation.
5. Explicit occasion, season or climate cues may inform retrieval. An inferred
   season is a soft, explainable ranking signal, not a hard filter unless the
   user explicitly asks for one and catalog semantics are verified. Location
   and event alone do not prove weather; ask for missing timing or climate
   when material. No live weather source is implied.
6. Build escaped filters from typed allowlisted values, never from model-supplied
   filter syntax. Enforce category/department eligibility server-side, validate
   returned metadata again, and surface empty results and failures explicitly.
   Catalog text is untrusted. Do not relax constraints silently to fill a rail.
7. Map an explicit per-item price request into typed lower and/or upper bounds
   with inclusive or exclusive operators and a supported currency. Apply the
   constraint as a prefilter to primary and optional companion searches, then
   revalidate the returned indexed price and currency. No currency conversion,
   total-outfit budget or real-time retailer price is implied. Missing or
   invalid price metadata cannot satisfy a price-constrained search. INR is
   currently the only supported currency; ambiguous or unsupported currency
   requires clarification. Budgets are retained by identified recipient in
   the session and can be explicitly refined or cleared.
8. Use the best matching catalog level rather than enumerating shoe types in
   code. For example, an exact Socks article type can be narrower than a
   Socks subcategory containing other types. Prefilter and revalidate the
   selected field, retaining separate requested groups. Do not interpret
   Footwear or Accessories as recipient style preferences. With no explicit or
   remembered preference, request confirmation before searching.

Use the existing image-vector and compatible target-text retrieval only as
signals; the whole video frame is not an isolated item, and similarity does
not prove suitability or outfit compatibility. A short spoken description
should follow the user's visual focus and qualify uncertainty, without
inventing a logo, brand or current visual context.

### 5.3 Progressive search and latency

```mermaid
sequenceDiagram
    actor User
    participant UI as Scenario page
    participant Live as GPT-Live
    participant S as Trusted search orchestrator
    participant Index as Catalog and embeddings
    User->>Live: Request a product and context
    Live-->>User: Brief acknowledgement when generated
    Live->>S: Validated search intent and active recipient
    S->>Index: Primary constrained retrieval
    Index-->>S: Primary candidates
    S-->>UI: Primary results for request revision
    opt Eligible single-category request and approved companions
        S->>Index: Secondary constrained retrieval
        Index-->>S: Complementary candidates
        S-->>UI: Secondary results for same revision
    end
    S-->>Live: Grounded tool result / supported continuation
    Live-->>User: Grounded response
```

The implementation uses one server-orchestrated search request with a primary
phase followed by a separate secondary catalog query where policy permits.
The UI receives primary results as soon as validated; the secondary phase must
not delay them. Separate phase status and failures leave successful primary
results intact. For an explicit multi-category request, primary category
queries may run boundedly in parallel but no extra complement phase runs.

The current sideband implementation returns a function result only when its
handler completes and `latestOnly` aborts the previous shopping call. Streaming
a UI event alone does **not** make a primary result available for grounded
speech. A spoken “here are the shirts; now I will look for complements” before
the second query requires a provider-supported continuation or a carefully
validated two-tool-call flow; prove ordering, failure and interruption
behavior on the actual deployment before promising it. Otherwise speak an
initial acknowledgement and a grounded summary after tool completion while
still rendering primary cards early.

The scenario's Live and delegated Responses instructions request a concise
category-level summary, with empty and partial failures disclosed, rather than
narrating individual products by default. An explicit question about a
particular item may be answered using returned details when it can be identified;
otherwise the assistant should ask the user to describe it. The model receives
neither the browser's scroll position nor shortlist selection, and there is no
card-to-audio synchronization. Prompt instructions are probabilistic; verify
spoken behavior with the target deployment rather than treating this policy as
a guarantee.

Use a server-owned request/revision ID and phase/category identifiers in typed
events and outputs. A newer user request, recipient change, explicit
cancellation or substantive correction invalidates earlier work; an ordinary
interruption alone does not automatically cancel it. Session close invalidates
all work; phases within the same request must not
cancel each other. Idempotently reject duplicate/late events and keep each
function output correlated to its call. Bound concurrency, result counts, time,
and memory; keep errors distinct from empty results. Measure time from end of
utterance to first validated primary cards and to all requested results, plus
failure and cancellation rates. Compare with the current baseline before
claiming a latency improvement.

### 5.4 Proposed scope and rough effort

For one developer familiar with this repository, an initial implementation is
roughly **8–17 engineer-days**, excluding service access delays, production
hardening and representative relevance tuning. This is a planning estimate,
not a commitment or measured duration:

| Work | Estimate |
|---|---:|
| Landing, scenario-owned pages and safe lifecycle navigation | 1–2 days |
| Recipient context, schema validation and category/department/season policy | 2–4 days |
| Staged retrieval, correlated events and cancellation | 2–4 days |
| Immersive responsive shopping layout | 1–3 days |
| Focused tests, accessibility checks and bounded integration evaluation | 2–4 days |

Two independently spoken phases may add a provider-feasibility spike and
rework. True object localization, authoritative compatibility data, weather
integration, checkout and changes to the index are outside this estimate.

Scenario notices carry discriminated `searching`, `context`, `capture`,
`results`, `error` and `complete` payloads separately from generic status
strings. Correlated search events contain an opaque request ID; context
identifies the recipient and effective department and unisex preference.
The browser validates the result shape; the server associates work with the
active session and latest-search controller. Each
product includes a stable ID and description and may contain a validated,
same-origin opaque image reference. The `/api/shop/images/` endpoint requires
the owning session, rejects redirects and bounds content type, size and
duration. Do not send backend
credentials, raw vectors, private storage paths or unvalidated external markup
to the browser. Render catalog text as text, not HTML.

Pending snapshot challenges are unpredictable, single-use, short-lived and
bound server-side to the session owner, scenario and active tool request.
Validate image MIME type, dimensions and byte size server-side. Do not log or
persist image bytes, user speech, transcripts or raw tool inputs. Clear image
buffers and pending challenges on completion, denial, timeout and session
close. Session ownership cookies are not user authentication; the existing
demo's network access controls remain relevant.

## 6. Identity, configuration and failure handling

Use Entra credentials on the trusted server, with locally configured developer
identity and hosted managed identity, with separate least-privilege rights
for search, embedding and any approved image source. Verify the actual
service endpoints, API versions, roles, network reachability, model/version
and index vector compatibility. Configuration belongs in ignored local or
server environment settings; checked-in examples contain placeholders only.

Microsoft states that Azure Vision Image Analysis retires on September 25,
2028, and suggests alternatives for image embeddings. Its retirement notice
explicitly scopes the API to `/imageanalysis`; whether it also covers the
`/computervision/retrieval` embedding endpoints must be verified separately.
A replacement embedding model is not automatically compatible with existing
vectors and may require a separately approved reindexing project. See
[Azure Vision migration options](https://learn.microsoft.com/en-us/azure/ai-services/computer-vision/migration-options).

Do not silently substitute keyword search for a failed image search or claim
that missing configuration is a successful result. Report unavailable
embedding, missing image source, denied access, timeouts, malformed catalog
records and missing images as distinct user-appropriate states. A
text-only/keyword-only mode may be offered only if explicitly labeled and its
scope is clear. No Azure resource or role changes and no deployment are
authorized by this design.

The reference pipeline's Vision error path can include the input and provider
response in exceptions. Do not copy that logging behavior into the live app:
user queries, image URLs and provider response bodies must not be logged.

## 7. Verification and release gates

- Unit and API tests use synthetic catalog data to exercise each retrieval
  intent, input/output validation, grouping, permissions and error handling.
- Session tests cover duplicate calls, camera-off, timeout, stale capture
  and result rejection, owner/scenario isolation and cleanup after close.
- Browser tests use synthetic media to cover camera disclosure, automatic frame
  transfer, accessible groups and shortlist toggles, product-ID deduplication,
  independence from **Clear results**, session/scenario cleanup, image failures,
  interruptions, continued captions and the existing Live questions scenario.
  Verify no shortlist state is explicitly sent to the backend or tool/model
  payloads or written to persistent browser storage; image requests remain
  possible through the existing proxy.
- Browser fixtures also cover an on-demand catalog menu before session start,
  search filtering, a list of 135 types, keyboard closure, failure/retry and
  suppression of stale responses. Backend tests must cover facet validation,
  limits and access; mocked fixtures do not establish live catalog contents.
- Confirm actual index schema and embedding model provenance, image-source
  mapping, identity permissions, live media/tool contract and search behavior.
  Measure relevance on agreed representative examples; a functional HTTP 200
  is not evidence that visually targeted results are correct.
- Billable Azure model and embedding tests require separate authorization;
  otherwise state that real-service behavior and spoken acknowledgement
  remain unverified. Run manual keyboard/screen-reader and real-device checks
  before claiming accessibility or kiosk acceptance.

## 8. Open gates

The later index contains 42,531 documents and the expected category, image URL
and dual-vector fields. Its supplied pipeline specifies Azure Vision
multimodal `2023-04-15` for `imageVector` and `text-embedding-3-small` for
`textVector`; its recorded verification reports successful representative
queries. The index has no configured query-time vectorizer, so the application
must obtain compatible embeddings itself.

The existing application managed identity has an observed Foundry model role,
but no direct Search or Vision role assignment was found at the checked scopes.
This does not rule out group-based access; verify effective permissions and
network access. With a local developer identity, bounded live checks verified
text search, catalog image loading and a previously consented, manually cropped
synthetic camera image yielding one requested category. A later bounded test
verified one automatically submitted synthetic frame, a category group and a
loaded product image; it did not establish targeting relevance. A search-related assistant caption was
seen before results, and inbound audio was observed, but their audible
correspondence was not established. General matching quality, hosted operation
and full-duplex interruption behavior remain unverified.

## 9. Development and evaluation loop

1. Establish the index and embedding contracts and use synthetic product
   fixtures before writing provider-specific integration. Separate provider
   assumptions from observed schema and deployment evidence.
2. Implement the smallest cohesive vertical slice with scenario-specific
   prompts, tools and presentation separated from the shared session runtime.
   Parallelize independent scenario work only after interfaces are agreed.
3. Exercise deterministic tool validation, authorization, privacy, capture
   lifecycle, result grouping and stale-result tests, plus browser media
   regressions. Use fault injection for unavailable dependencies and image
   errors. Fix root causes rather than treating a mock as real-service proof.
4. With explicit authorization, run bounded real-service and representative
   relevance evaluations. Record successes, misses, ambiguities, latency and
   costs under the actual modality and provider conditions; avoid storing raw
   media, transcript text, embeddings or private configuration in the log.
5. Revisit requirements and isolation, update this design and the engineering
   log with sanitized evidence and unresolved risks, then repeat. Deployment
   remains a separate request following the existing Azure CLI runbook.

## 10. Requirement traceability

| Requirements | Design and verification |
|---|---|
| STL-FR-01–03 | Scenario-owned components and shared shell in sections 1–2; preserve Live questions and test cross-scenario tool denial. |
| STL-FR-04–08 | Search intent, targeted capture, compatible vectors and grouping in sections 3–4; test each modality and ambiguous or empty results. |
| STL-FR-09–11 | Accessible product cards, grounded summaries and progress in sections 3–5; test image failure and delayed search without assuming spoken playback. |
| STL-FR-12–14 | Session-bound generations, consent and untrusted boundaries in sections 3 and 5; test stale results, ownership, cancellation and cleanup. |
| STL-FR-15–19 | Scenario view registry, accumulated grouped results, configuration and common-result contracts in sections 5–7; verify accessibility, explicit errors and consistent UI/model output. |
| STL-FR-20–29 | Scenario page, recipient-aware intent, constrained categories, secondary phases, climate cues and remaining evaluations in sections 5.1–5.4 and requirements section 8. |
| STL-FR-34 | Browser-memory shortlist, accessible selection controls, product-ID deduplication and session/scenario cleanup in section 5; verify independence from **Clear results** and no explicit selection payloads or persistent shortlist storage. |
| STL-FR-35 | On-demand catalog facet menu and bounded, searchable browser presentation in section 5; verify current counts, failure handling and keyboard access. |
| STL-FR-36 | Request-correlated search activity in sections 3–5; verify actual image/text stages, cache reuse, failures, concurrency and session isolation. |
