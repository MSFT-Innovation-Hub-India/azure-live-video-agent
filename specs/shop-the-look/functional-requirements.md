# Shop the Look: functional requirements

**Status:** The scenario is implemented locally with scenario-owned pages,
recipient-aware catalog constraints, and staged result presentation. Earlier
bounded synthetic and live Azure checks exercised the previous implementation;
representative shopping acceptance for this revision remains open. The
[shared requirements](../requirements.md) and their linked specifications
continue to apply.

## 1. Purpose and outcomes

Add a Shop the Look scenario to Live Studio. A user can speak naturally, show
apparel or accessories on the live camera, ask questions about what is visible,
and discover similar products in an existing retail catalog. The assistant
responds with speech and captions; matching catalog products appear visually,
grouped where appropriate.

The experience is exploratory and read-only. Product matches are suggestions.
The indexed demo prices may be used for browsing and budgets but do not
establish a current retail price, inventory or purchasing availability.
Checkout, ordering, account management and changes to the catalog are outside
this scope.

## 2. Actors, entry and boundaries

- **User:** starts a conversation, optionally shares the camera, asks about
  visible items or requests catalog searches, and reviews matches.
- **Scenario author/operator:** supplies the reviewed scenario instructions,
  catalog and embedding configuration, access permissions and test fixtures.
- **Shared application:** owns the scenario landing page, reusable media,
  captions, session lifecycle and backend authority.
- **Shop the Look:** owns its prompts, policies, search integration, product
  result contract and scenario-specific page and presentation.

The experience starts on a generic landing page and opens a scenario-owned
page before starting a session. Navigating away from an active session requires
confirmation and closes it; another scenario starts a fresh isolated session.

Keep the primary live audio/video path on WebRTC, allow listening while speaking
and accepting video, and treat video as input only. Azure credentials and
search authority remain on the trusted backend with Entra authentication.
Camera starts off and the application does not record media or persist captions
by default.

## 3. User journeys

1. **Visual question without shopping:** share the camera and ask what the
   assistant sees or ask about an item. The assistant responds conversationally,
   with appropriate uncertainty; a catalog search is not implied by every
   visual question.
2. **Text-led catalog search:** speak a request such as “find a blue jacket.”
   The backend translates the request into appropriate catalog search terms and
   vector search, then returns suggestions without requiring the camera.
3. **Image-led similarity search:** share an item and request similar products.
   The system uses an image-based catalog search when an authorized image input
   and compatible embeddings are available.
4. **Specific item in a scene:** show several items and ask for one, for example
   “find sunglasses like those.” The system identifies the intended item from
   the request and scene, asks for clarification or a closer view if necessary,
   and searches for that item rather than assuming the entire scene is the
   desired product.
5. **A complete look:** request suggestions for multiple visible or described
   item types, including in separate searches. Completed results remain
   together under useful category headings so the user can consider items from
   multiple categories.
6. **Refine and continue:** ask a follow-up such as “show these in black.”
   New results are added without removing earlier categories. A newer
   in-flight request must not be overwritten by an older delayed result.
7. **Recipient change:** choose a catalog shopping preference for oneself,
   then request items for another person. Confirm an unknown preference rather
   than assuming it; keep each recipient's preference and prior results
   distinct within the current session.
8. **Occasion and climate:** explain an event, location and approximate date, or
   say it will be hot. Apply supported catalog season/usage signals carefully;
   clarify uncertainty and do not claim a live weather forecast.
9. **Price range:** request an item below, above, at, or between stated prices.
   Apply each applicable per-item limit to catalog prices in the specified
   currency, show those prices on product cards, and support later budget
   refinements or removal without silently broadening the constraint.
10. **Shortlist products:** toggle products from their cards into a shortlist,
    review their validated catalog details, and remove individual selections
    or clear the shortlist. Selections are distinct from search history and
    remain available through later searches and **Clear results**.
11. **Explore the catalog:** optionally open a compact searchable product-type
    menu before or during a conversation to understand what the demo can find.
    Counts describe indexed records, not stock or purchase availability.

The user explicitly shares the camera after a disclosure that visual searches
automatically send a current frame to the app backend and Azure Vision. No
separate snapshot approval, manual capture or crop is required. A live video
frame being available to GPT-Live does not itself give the backend search tool
access to that frame; the browser provides one when the tool requests it.

## 4. Functional requirements and acceptance criteria

These are acceptance requirements; synthetic tests alone do not establish
real-service or relevance acceptance.

| ID | Requirement | Acceptance criterion |
|---|---|---|
| STL-FR-01 | Register Shop the Look as a separate trusted scenario with its own instructions, tools and domain configuration. | The selector shows it alongside Live questions. A Shop the Look session cannot invoke the exchange-rate tool, and a Live questions session cannot invoke catalog tools. Unknown scenarios and tools are rejected. |
| STL-FR-02 | Retain shared live controls, preview, audio and captions while allowing scenario-specific content. | In Shop the Look, product results are visible alongside the conversation without disabling microphone input, playback, captions or video. The existing scenario retains its current experience. |
| STL-FR-03 | Answer general visual questions conversationally and avoid claiming a current view when the camera is off. | A visual-only question receives a cautious spoken/captioned response; no catalog result is fabricated. With camera off, the assistant does not present prior observations as current. |
| STL-FR-04 | Support speech-led catalog search using meaningful text and an appropriate combination of keyword and compatible vector retrieval. | With the camera off, a spoken apparel request produces catalog-backed results. Inputs are validated and invalid or unsupported searches return an actionable error, not invented products. |
| STL-FR-05 | Support searching by a current shared camera frame using an embedding compatible with the index. | After camera sharing and disclosure, a visual search automatically submits a current frame without a capture, consent or crop prompt and produces catalog-backed suggestions. Missing, stale, unavailable, invalid or unauthorized image input is reported rather than silently substituted. |
| STL-FR-06 | Support combining scene context and user instructions to search for a particular item or characteristic. | When shown multiple items and asked for one, the result reflects that target. Ambiguity or insufficient detail produces a clarifying question instead of an unqualified assertion. Test both a correctly identified item and an ambiguous scene. |
| STL-FR-07 | Restrict explicitly multi-category requests to the requested categories. | A request for T-shirts and matching trousers produces those two primary groups only; unrelated categories are absent from this request's results. Prior groups may remain as clearly labeled history. |
| STL-FR-08 | For one requested category, show it as primary and eligible complements as secondary. | A sunglasses request adds or updates the sunglasses primary group; any separately labeled secondary suggestions come only from an approved compatibility policy. Explicit requests for only the named category suppress companions. No valid complement means no secondary group. Prior results remain clearly distinguished. |
| STL-FR-09 | Show useful product cards in an accessible carousel or equivalent browsable layout. | Each available product displays its catalog description and image when safely available, with text alternatives, keyboard-accessible navigation, responsive layout and a visible fallback for unavailable images. Product rails stay within their frame and scroll horizontally without overflowing the page. No unverified price, category, availability or purchase link is invented. |
| STL-FR-10 | Acknowledge the user's request naturally while work is pending and indicate search activity visually. | In a delayed-search test, the UI shows progress while audio input remains active. A spoken acknowledgement is evaluated with the target GPT-Live deployment and must not be represented as guaranteed by an undocumented provider feature. The assistant must not claim results before the tool returns. |
| STL-FR-11 | Return grounded spoken/captioned summaries consistent with the displayed tool results. | After a search, summarize returned categories and invite browsing without narrating individual products by default. Report empty, partial and failed searches honestly. Describe a particular item only when explicitly requested and identifiable from the conversation and returned results; otherwise ask for clarification. Do not claim knowledge of a card's visibility, scroll position or shortlist selection. No unreturned details or fabricated products are asserted. |
| STL-FR-12 | Keep completed results from successive searches and prevent stale or unrelated in-flight results from replacing newer results. | Sequential sunglasses and tops searches display both groups and their images together as separately labeled request history; repeated products within a request/category are deduplicated. Delay search A, start a newer search B, and complete A last: A cannot replace B or appear in another session. |
| STL-FR-13 | Process catalog output as untrusted data and enforce tool authorization and input/output limits server-side. | Reject malformed/oversized requests and responses, unapproved destinations and cross-session tool calls. Catalog text cannot grant tool authority or alter the scenario's policy. |
| STL-FR-14 | Minimize and disclose image handling. | Camera sharing remains opt-in; before sharing, disclose that visual searches send individual frames to the backend and Azure Vision. Stopping the camera prevents new captures, though an already submitted frame cannot be recalled. End and scenario changes clear transient frames and results; no application-side recording or persistent image storage is enabled by default. |
| STL-FR-15 | Make result and error states accessible and understandable. | Keyboard and screen-reader users can reach results and controls; loading, no matches, partial data and failure are distinguishable without color alone. Captions remain labeled approximate. |
| STL-FR-16 | Keep operational configuration private and fail explicitly when dependencies are unavailable or incompatible. | Required endpoints, index selection and identity settings come from environment configuration, not checked-in real values or browser credentials. Missing settings, denied access and incompatible vector configurations do not produce a false success. |
| STL-FR-17 | Preserve a verifiable relationship between a request, its matches and the active session. | The same validated catalog result drives the visual cards and any agent summary. Concurrent or interrupted searches cannot publish results into another browser owner's session. |
| STL-FR-18 | Let users clear accumulated results without ending the conversation. | Clear removes all currently displayed groups and announces the action. An already-running search can still complete; ending or changing sessions also clears results. Clearing results does not clear the separate product shortlist. Neither list is a cart or an order. |
| STL-FR-19 | Provide scenario-owned interfaces using shared conversation components. | A generic landing page opens distinct registered scenario pages; Shop the Look and Live questions compose shared media/session controls without importing each other's UI or tools. No untrusted server-provided script or page is loaded. |
| STL-FR-20 | Briefly describe the relevant current visual subject when requested or supplied as context. | For “look at my T-shirt/logo,” describe only visible features relevant to that request and qualify unclear details. For an unspecified image, describe an outfit only when the user requests visual input; ask for clarification when intent is uncertain. Do not infer identity or initiate an unsolicited search. |
| STL-FR-21 | Keep the intended recipient and their product-style preference correct across turns. | Ask for or confirm men's, women's, unisex or all styles before the first search for an unidentified preference. Reuse an explicit choice for that recipient within the session; a new recipient requires their own choice. Product categories such as Footwear and Accessories are not recipient preferences. The conversation does not call this choice a department. |
| STL-FR-22 | Use catalog gender labels as product classifications, not visual identity inference. | Apply only a user's explicit or confirmed men's/women's/unisex preference to eligible catalog metadata. A tentative suggestion may refer to a garment's styling, but must be confirmed before use; never infer or assert a person's gender, identity or preference from appearance, voice or relationship. Support unisex/all and correction; no sensitive profile is persisted or logged. |
| STL-FR-23 | Constrain retrieval by validated requested categories and recipient preference. | Mixed-catalog fixtures for T-shirts and trousers return only those primary categories and the requested department/unisex policy. A wrong-category, wrong-recipient, missing-metadata, empty or unknown mapping is not silently relabeled or treated as a match. |
| STL-FR-24 | Present useful complementary products as explicitly secondary. | For a single-category request, the optional secondary section contains only approved plausible companion categories and is visually and textually distinct from primary matches. Multiple explicitly requested categories do not trigger unrelated additional categories. Do not claim a verified outfit match without supporting evidence. |
| STL-FR-25 | Support progressive results without misrepresenting progress. | Delaying complements does not delay the first valid primary group; later secondary results appear under the same request and cannot overwrite a newer request. Failure or absence of complements leaves primary results visible and is reported honestly. A spoken follow-up is contingent on a verified provider continuation, not a guarantee. |
| STL-FR-26 | Use stated or carefully inferred occasion, climate and timing. | An explicit hot-weather request can prioritize suitable catalog season/usage labels when supported. An event and location alone do not prove actual weather; uncertain timing is clarified or treated as a soft preference, not asserted as fact or a hard filter. |
| STL-FR-27 | Offer a more immersive shopping layout without obscuring conversation or media. | On desktop, live preview/conversation and a bounded product workspace coexist; accessible category navigation and rails allow discovery without expanding the whole page for each category. Previous searches remain available in labeled, expandable history. On small screens the layout adapts without hiding controls, captions or results. Keyboard, screen-reader and reduced-motion behavior are verified. |
| STL-FR-28 | Separate current and previous shopping context. | Existing completed results remain available, but a new recipient, request or corrected preference cannot cause old results to be presented as current matches. Show clear request/recipient context without requiring personal names; clear session state and images on close or scenario switch. |
| STL-FR-29 | Measure relevance, category correctness and progressive latency separately. | Synthetic evaluations include single/multiple categories, recipient switches, contradictory preferences, ambiguous season, irrelevant catalog records and delayed phases. Report primary and secondary precision, wrong-category/recipient leakage and first-primary/complete timings, including failures; agree thresholds before acceptance. |
| STL-FR-30 | Support catalog prices and stated per-item budgets in INR. | For “under 4,000 rupees,” only matching INR prices strictly below 4,000 are returned. “Up to,” “over,” “at least,” exact amounts and ranges retain their inclusive or exclusive boundaries. Invalid, contradictory or unsupported currency constraints are not silently ignored; budgeted results without valid matching price metadata are excluded. Follow-up refinement and removal preserve recipient/session isolation. |
| STL-FR-31 | Display grounded catalog prices without claiming real-world availability. | Product cards and model tool results include the same validated indexed price and currency when available; missing prices are not represented as free. Indexed demo prices do not establish current retailer prices, inventory or a purchase offer. |
| STL-FR-32 | Resolve requested product types using the current catalog taxonomy. | Retrieve master categories, their subcategories and article types from the configured index, not a hard-coded product list. A request for shoes and socks produces separate primary groups, with the selected catalog fields and values enforced and revalidated for both along with recipient style and budget. Ambiguous or unknown categories require clarification; taxonomy failure does not silently broaden results. |
| STL-FR-33 | Provide optional, privacy-minimized latency diagnostics without interrupting the conversation. | With shopping diagnostics explicitly enabled, report bounded numeric browser milestones without transcript text, product data, image URLs or request IDs. Distinguish caption-event timing from end of speech or audible playback, and DOM/image-load milestones from actual painted pixels. Diagnostics are off in the browser by default and do not change search or audio behavior. |
| STL-FR-34 | Let users select products into a Shop the Look session-only shortlist, not a cart. | Each product card has a keyboard- and screen-reader-operable toggle with announced selected state. The shortlist shows only validated catalog details; it supports individual removal and clear, and deduplicates by catalog product ID across categories, duplicate cards and later searches. Selections survive later searches and **Clear results**, but are cleared on session end/reset or scenario change; a fresh session cannot inherit or be repopulated by stale events. Shortlist state stays in browser memory and is not explicitly sent to the backend, tools or model or persisted; displayed images still use the existing backend image proxy. Selection never implies an order, checkout, stock, availability or purchase promise. |
| STL-FR-35 | Offer optional discovery of catalog product types without occupying persistent results space. | A keyboard-accessible control opens a bounded searchable menu in Shop the Look before or during a conversation. Article-type names and record counts come from current validated catalog facets rather than a hard-coded list. Loading, no matches and failure are distinct, failures can be retried, and closing or changing sessions suppresses stale responses. Counts are labeled indexed records, not verified stock or availability. |
| STL-FR-36 | Show an accessible, scenario-specific search activity indicator suitable for demonstrating text and image retrieval. | Actual backend image, visual-text and text embedding work and catalog searches produce correlated progress and terminal states. Concurrent operations, failures, reused embeddings and cancelled or superseded requests must not be presented as different successful work. An image indicator appears only if image embedding was actually invoked; the current full-frame limitation remains clear. Completed activity remains visible until another search or session reset. No transcript, image, embedding or catalog query content is included in activity events. |

## 5. Catalog and integration evidence

The prior demo demonstrates text embeddings, image embeddings, and an
image-plus-instruction flow using Azure AI Vision multimodal embeddings and a
vision model. It is a reference, not a compatible schema contract:
[service implementation](https://github.com/MSFT-Innovation-Hub-India/ShopTheLook-MultiModal-Search/blob/main/app/services.py)
and [configuration](https://github.com/MSFT-Innovation-Hub-India/ShopTheLook-MultiModal-Search/blob/main/app/config.py).
Its field names and UI data shape must not be assumed for this index.

The user subsequently supplied a different catalog index and its indexing
pipeline. On 2026-12-26, a read-only schema and count check found 42,531
documents, searchable product descriptions, an `imageUrl`, categorical
fields including `articleType`, `subCategory` and `masterCategory`, and
non-retrievable `imageVector` and `textVector` fields. The pipeline uses
Azure Vision multimodal embeddings model `2023-04-15` with 1,024 dimensions
for images, and `text-embedding-3-small` with 1,536 dimensions for metadata.
Its recorded verification reports 42,531 eligible items and five missing
image URLs. This is pipeline evidence, not a fresh end-to-end search test.
The selected index was subsequently checked read-only with a developer
identity. Its `gender`, `season`, `usage`, category and colour fields are
retrievable, filterable and facetable. Department values are Men, Women,
Unisex, Boys and Girls; season values include Summer, Fall, Winter, Spring and
21 blank entries. These aggregate results do not verify that individual
products are correctly classified or relevant.

The selected index has filterable, retrievable integer `price` and string
`currency` fields. A read-only check found INR prices on all indexed records;
the supplied indexing pipeline generates demo prices, not authoritative retail
prices. The pipeline keeps images at an external retailer CDN and excludes
intimate apparel by policy. It does not provide authoritative inventory, brand
or product purchase links. Its image query takes an image URL; this app
separately implements direct processing of a shared camera frame.
The deployed application identity's direct access to Search and Vision was
not found in the inspected role assignments; effective access still needs
verification.

A subsequent read-only facet check confirmed that `Shoes` is a subcategory
under Footwear and `Socks` is an article type under Accessories. Catalog
metadata is imperfect: the Shoes subcategory also contains two `Sandals`
records, and the Socks subcategory contains `Booties` records. A subcategory
search reflects catalog classifications, not a guarantee of item relevance.

Azure documents that image and text embeddings must use the same compatible
model and that the embedding represents the **entire input image**, rather than
automatically isolating one item. See
[Azure multimodal embeddings](https://learn.microsoft.com/en-us/azure/ai-services/computer-vision/concept-image-retrieval).
Any object selection/cropping or semantic interpretation is a separate
capability to be designed and validated.

GPT-Live can continue the live interaction during delegated work, but
documentation does not guarantee a particular spoken filler or its timing.
See [Azure delegation](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-live-delegation).

## 6. Success and verification

Use synthetic media and catalog fixtures for automated tests. Cover text,
image and targeted-item journeys, category grouping, unavailable images,
empty results, ambiguous requests, invalid tool inputs, identity/access
failures, timeouts, overlapping searches, session isolation and stopping
capture. Confirm that existing Live questions behavior remains unchanged.

Separately, subject to permission, configuration, quota and cost approval,
exercise actual Azure services and compatible embeddings against the selected
index. Record what was actually checked, including product-image access and
spoken acknowledgement behavior. Automated mocks or peer connectivity alone
do not establish real search relevance, visual targeting or audible output.
Manual accessibility and real-device checks remain separate acceptance gates.

## 7. Decisions and outstanding verification

1. **Image consent and capture:** disclose automatic frame transfer before
   explicit camera sharing; per-search approval and manual cropping are removed
   at the user's request.
2. **Single-item targeting:** combine the whole-frame visual vector with a
   model-described target and category. This is not object localization or a
   guaranteed isolated match; evaluate representative multi-item scenes.
3. **Catalog imagery and product metadata:** verify safe application access to
   the indexed external image URLs and whether any separate source supplies
   verified retailer offers, inventory, brands or purchase links. The index
   supplies demo price and currency values.
4. **Grouping:** use catalog categories where available; define a clearly
   labeled fallback for missing or ambiguous categories.
5. **Live testing:** whether billable Azure model, embedding and search checks
   are authorized for development. No deployment is implied.
6. **Complement policy:** the initial bounded mapping suggests trousers for
   T-shirts and T-shirts for sunglasses. These are exploratory companion
   categories, not verified outfit matches; further policy approval and
   relevance evaluation are needed. Explicit multi-category requests are not
   broadened.
7. **Product departments:** observed catalog labels are Men, Women, Unisex,
   Boys and Girls. The proposed default includes unisex for a stated men's or
   women's preference and offers correction; unknown labels are not silently
   classified. The meaning and correctness of individual catalog labels
   remain unverified.
8. **Occasion and climate:** confirm catalog season/usage semantics and whether
   a separate weather integration is desired. None is assumed here.

The [technical design](technical-design.md) records the current automatic
frame flow and its limitations. The pipeline identifies the intended embedding
models and image source. A bounded synthetic live-camera test verified an
automatic frame transfer, catalog results and an image using a developer
identity; it does not establish relevance. Hosted application identity access
and representative relevance remain unverified.
Do not modify the existing index, grant roles, deploy resources or fabricate
missing catalog attributes as a workaround.

## 8. Scenario-specific engineering loop

Maintain a small, privacy-reviewed evaluation set using synthetic or explicitly
authorized product imagery and representative requests. Include text-only,
whole-image similarity, one item in a multi-item scene, multi-category looks,
follow-up corrections, indistinct items, camera-off and empty-catalog cases.
For each change, compare expected intent, target, category and displayed
products with actual results; include incorrect results and errors in the
assessment rather than reporting only successful examples.

Separate deterministic contract and isolation tests from probabilistic model
and relevance evaluations. Record the input modality, environment, embedding
model/version when verified, test count, outcome, limitations and a sanitized
next action in the engineering log. Do not record user images, private
transcripts, credentials, vector values or environment-specific identifiers.
Agree quantitative relevance and latency acceptance thresholds before
production rather than presenting arbitrary targets as established facts.

### Engineering steps and remaining acceptance

1. Verify actual catalog fields, filterability, value distributions, nulls and
   current relevance baseline with authorized, bounded, privacy-safe checks.
   Approve department mappings and a small companion-category policy.
2. Introduce the trusted landing/page registry and shared runtime composition;
   verify start, back, close, direct-link and scenario-isolation behavior.
3. Add structured session-only recipient, category and context state with
   validation and correction. Enforce typed department/category constraints in
   the trusted search backend and reject unknown or cross-recipient inputs.
4. Add request-correlated primary and optional secondary phases and update the
   scenario page to surface first results promptly; verify late, duplicate,
   cancelled, interrupted, empty and failed phases. Validate provider
   continuation before promising separate spoken primary and secondary stages.
5. Test explicit single- and multi-category requests; self-to-other recipient
   changes and corrections; unisex and missing catalog metadata; visual
   descriptions; climate ambiguity; and unsuitable candidates. Include
   keyboard/screen-reader and narrow-screen scenarios.
6. With separate authorization for any needed billable tests, evaluate
   representative synthetic or explicitly authorized scenes and record
   primary/secondary relevance and latency, including misses and failures.
   Keep raw media, private transcripts, personal data and identifiers out of
   logs and fixtures. Update design and the sanitized engineering log with
   evidence, unresolved assumptions and next checks.
