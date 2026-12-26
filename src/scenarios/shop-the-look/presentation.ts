export interface ShopProduct {
  id: string;
  description: string;
  imageUrl?: string;
  price?: { amount: number; currency: "INR" };
}

export interface ShopGroup {
  label: string;
  inferred: boolean;
  products: ShopProduct[];
}

export interface ShopPresentation {
  cameraDisclosure: string;
  reset: () => void;
  handleEvent: (event: unknown) => void;
  cameraChanged: () => void;
}

type Phase = "primary" | "secondary";

const activityLabels = {
  image_embedding: "Image embedding (whole frame)",
  visual_text_embedding: "Visual-text embedding",
  text_embedding: "Text embedding",
  catalog_search: "Hybrid catalog search",
} as const;
type ActivityStage = keyof typeof activityLabels;
type ActivityState = "started" | "completed" | "failed" | "unreported";

interface SearchView {
  id: string;
  recipient: string;
  number: number;
  element: HTMLElement;
  context: HTMLElement;
  preference: HTMLElement;
  error: HTMLElement;
  primary: HTMLElement;
  secondary: HTMLElement;
  navigation: HTMLElement;
  groups: Record<Phase, Map<string, ShopGroup>>;
  received: Set<Phase>;
  completed: boolean;
  hasError: boolean;
}

interface ProductSelection {
  selected: (id: string) => boolean;
  toggle: (product: ShopProduct) => void;
}

function validContext(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= 200
  );
}

function validPrice(
  value: unknown,
): value is NonNullable<ShopProduct["price"]> {
  return (
    typeof value === "object" &&
    value !== null &&
    "amount" in value &&
    typeof value.amount === "number" &&
    Number.isInteger(value.amount) &&
    value.amount >= 0 &&
    value.amount <= 2_147_483_647 &&
    "currency" in value &&
    value.currency === "INR"
  );
}

const inrPrice = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const inrAmount = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 0,
});

function validGroups(value: unknown): value is ShopGroup[] {
  return (
    Array.isArray(value) &&
    value.length <= 20 &&
    value.every(
      (group: unknown) =>
        typeof group === "object" &&
        group !== null &&
        "label" in group &&
        typeof group.label === "string" &&
        group.label.trim().length > 0 &&
        group.label.length <= 200 &&
        "inferred" in group &&
        typeof group.inferred === "boolean" &&
        "products" in group &&
        Array.isArray(group.products) &&
        group.products.length <= 24 &&
        group.products.every(
          (product: unknown) =>
            typeof product === "object" &&
            product !== null &&
            "id" in product &&
            typeof product.id === "string" &&
            product.id.trim().length > 0 &&
            product.id.length <= 200 &&
            "description" in product &&
            typeof product.description === "string" &&
            product.description.trim().length > 0 &&
            product.description.length <= 4000 &&
            (!("imageUrl" in product) ||
              (typeof product.imageUrl === "string" &&
                product.imageUrl.length <= 200)),
        ),
    )
  );
}

export function createShopPresentation(
  container: HTMLElement,
  video: HTMLVideoElement,
  provideCapture: (requestId: string, image: Blob | null) => Promise<void>,
): ShopPresentation {
  const document = container.ownerDocument;
  const heading = document.createElement("h2");
  heading.id = "shop-heading";
  heading.textContent = "Shop the Look";
  heading.tabIndex = -1;
  container.setAttribute("aria-labelledby", heading.id);
  container.tabIndex = 0;
  const status = document.createElement("p");
  status.className = "shop-status";
  status.setAttribute("role", "status");
  const activity = document.createElement("div");
  activity.className = "shop-activity";
  activity.setAttribute("role", "status");
  activity.setAttribute("aria-atomic", "true");
  const context = document.createElement("p");
  context.className = "shop-context";
  context.textContent = "No current request";
  const clearResults = document.createElement("button");
  clearResults.type = "button";
  clearResults.className = "secondary shop-clear";
  clearResults.textContent = "Clear results";
  clearResults.disabled = true;
  const results = document.createElement("div");
  results.className = "shop-history";
  const shortlist = document.createElement("details");
  shortlist.className = "shop-shortlist";
  const shortlistSummary = document.createElement("summary");
  const shortlistDescription = document.createElement("p");
  shortlistDescription.textContent =
    "Selections are kept only during this conversation. This is not a cart or order.";
  const shortlistStatus = document.createElement("p");
  shortlistStatus.className = "shop-shortlist__status";
  shortlistStatus.setAttribute("role", "status");
  const clearShortlist = document.createElement("button");
  clearShortlist.type = "button";
  clearShortlist.className = "secondary shop-shortlist__clear";
  clearShortlist.textContent = "Clear shortlist";
  const shortlistItems = document.createElement("div");
  shortlistItems.className = "shop-shortlist__items";
  shortlist.append(
    shortlistSummary,
    shortlistDescription,
    shortlistStatus,
    clearShortlist,
    shortlistItems,
  );
  const archive = document.createElement("details");
  archive.className = "shop-history__archive";
  const archiveSummary = document.createElement("summary");
  archive.append(archiveSummary);
  container.replaceChildren(
    heading,
    context,
    status,
    activity,
    shortlist,
    clearResults,
    results,
  );

  let pending: string | undefined;
  let generation = 0;
  const handledCaptures = new Set<string>();
  const requests: SearchView[] = [];
  const seenRequests = new Set<string>();
  let active: SearchView | undefined;
  const maxResults = 1000;
  const operations = new Map<
    string,
    { stage: ActivityStage; state: ActivityState }
  >();
  let activityLimited = false;
  const selected = new Map<string, ShopProduct>();
  let productCount = 0;
  let groupCount = 0;

  function renderActivity(): void {
    if (operations.size === 0) {
      activity.replaceChildren();
      return;
    }
    const title = document.createElement("strong");
    title.textContent = "Search activity";
    const list = document.createElement("ul");
    for (const [stage, label] of Object.entries(activityLabels)) {
      const counts: Record<ActivityState, number> = {
        started: 0,
        completed: 0,
        failed: 0,
        unreported: 0,
      };
      for (const operation of operations.values()) {
        if (operation.stage === stage) counts[operation.state]++;
      }
      const states = [
        counts.started && `${counts.started} in progress`,
        counts.completed && `${counts.completed} completed`,
        counts.failed && `${counts.failed} failed`,
        counts.unreported && `${counts.unreported} outcome not reported`,
      ].filter(Boolean);
      if (states.length) {
        const item = document.createElement("li");
        item.textContent = `${label}: ${states.join(", ")}.`;
        list.append(item);
      }
    }
    if (activityLimited) {
      const item = document.createElement("li");
      item.textContent = "Additional activity could not be displayed.";
      list.append(item);
    }
    activity.replaceChildren(title, list);
  }

  function updateSelectionButtons(): void {
    for (const button of results.querySelectorAll<HTMLButtonElement>(
      ".shop-results__select",
    )) {
      const isSelected = selected.has(button.dataset.productId ?? "");
      button.setAttribute("aria-pressed", String(isSelected));
      button.textContent = isSelected ? "Selected" : "Select";
    }
  }

  function renderShortlist(): void {
    const count = selected.size;
    shortlistSummary.textContent = `Shortlist (${count})`;
    clearShortlist.disabled = count === 0;
    if (count === 0) {
      const empty = document.createElement("p");
      empty.textContent = "No products selected.";
      shortlistItems.replaceChildren(empty);
      return;
    }
    const row = document.createElement("div");
    row.className = "shop-results__row";
    row.setAttribute("role", "region");
    row.setAttribute("aria-label", "Shortlisted products");
    row.tabIndex = 0;
    const list = document.createElement("ul");
    list.className = "shop-results__list";
    for (const product of selected.values()) {
      const card = productCard(document, product);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "shop-shortlist__remove";
      remove.textContent = "Remove";
      remove.setAttribute(
        "aria-label",
        `Remove ${product.description} from shortlist`,
      );
      remove.onclick = () => {
        selected.delete(product.id);
        renderShortlist();
        updateSelectionButtons();
        shortlistSummary.focus({ preventScroll: true });
        shortlistStatus.textContent = `Removed from shortlist. ${selected.size} selected.`;
      };
      card.append(remove);
      list.append(card);
    }
    row.append(list);
    shortlistItems.replaceChildren(row);
  }

  const selection: ProductSelection = {
    selected: (id) => selected.has(id),
    toggle: (product) => {
      if (selected.has(product.id)) {
        selected.delete(product.id);
        shortlistStatus.textContent = `Removed from shortlist. ${selected.size} selected.`;
      } else {
        if (selected.size >= maxResults) {
          shortlist.open = true;
          shortlistStatus.textContent =
            "Shortlist limit reached. Remove an item before selecting another.";
          return;
        }
        selected.set(product.id, {
          id: product.id,
          description: product.description,
          ...(product.imageUrl ? { imageUrl: product.imageUrl } : {}),
          ...(validPrice(product.price) ? { price: { ...product.price } } : {}),
        });
        shortlist.open = true;
        shortlistStatus.textContent = `Added to shortlist. ${selected.size} selected.`;
      }
      renderShortlist();
      updateSelectionButtons();
    },
  };

  clearShortlist.onclick = () => {
    selected.clear();
    renderShortlist();
    updateSelectionButtons();
    shortlistSummary.focus({ preventScroll: true });
    shortlistStatus.textContent = "Shortlist cleared.";
  };

  function setStatus(message: string, searching = false): void {
    status.textContent = message;
    results.setAttribute("aria-busy", String(searching));
  }

  function showGroups(
    target: HTMLElement,
    groups: Map<string, ShopGroup>,
  ): void {
    const previousRows = [
      ...target.querySelectorAll<HTMLElement>(".shop-results__row"),
    ];
    const positions = new Map(
      previousRows.map((row) => [
        row.getAttribute("aria-label"),
        row.scrollLeft,
      ]),
    );
    const active = document.activeElement;
    const focusedLabel =
      active instanceof HTMLElement && previousRows.includes(active)
        ? active.getAttribute("aria-label")
        : undefined;
    const focusedHeading =
      active instanceof HTMLElement &&
      active.classList.contains("shop-results__heading") &&
      target.contains(active)
        ? active.textContent
        : undefined;
    const focusedProduct =
      active instanceof HTMLButtonElement &&
      active.classList.contains("shop-results__select") &&
      target.contains(active)
        ? {
            id: active.dataset.productId,
            group: active
              .closest(".shop-results__group")
              ?.getAttribute("aria-label"),
          }
        : undefined;
    renderShopResults(target, [...groups.values()], selection);
    for (const row of target.querySelectorAll<HTMLElement>(
      ".shop-results__row",
    )) {
      const label = row.getAttribute("aria-label");
      row.scrollLeft = positions.get(label) ?? 0;
      if (focusedLabel && label === focusedLabel)
        row.focus({ preventScroll: true });
    }
    if (focusedHeading) {
      const heading = [
        ...target.querySelectorAll<HTMLElement>(".shop-results__heading"),
      ].find((candidate) => candidate.textContent === focusedHeading);
      heading?.focus({ preventScroll: true });
    }
    if (focusedProduct) {
      const button = [
        ...target.querySelectorAll<HTMLButtonElement>(".shop-results__select"),
      ].find(
        (candidate) =>
          candidate.dataset.productId === focusedProduct.id &&
          candidate
            .closest(".shop-results__group")
            ?.getAttribute("aria-label") === focusedProduct.group,
      );
      button?.focus({ preventScroll: true });
    }
    clearResults.disabled = productCount === 0 && groupCount === 0;
  }

  function mergeGroups(
    groups: Map<string, ShopGroup>,
    incoming: ShopGroup[],
  ): boolean {
    let limited = false;
    for (const next of incoming) {
      const key = next.label.trim().replace(/\s+/g, " ").toLowerCase();
      let group = groups.get(key);
      if (!group) {
        if (groupCount >= maxResults) {
          limited = true;
          continue;
        }
        group = {
          label: next.label.trim(),
          inferred: next.inferred,
          products: [],
        };
        groups.set(key, group);
        groupCount++;
      } else {
        group.inferred ||= next.inferred;
      }
      for (const product of next.products) {
        const index = group.products.findIndex(
          (entry) => entry.id === product.id,
        );
        if (index >= 0) {
          group.products[index] = {
            ...group.products[index]!,
            ...product,
            price: validPrice(product.price) ? product.price : undefined,
          };
        } else if (productCount < maxResults) {
          group.products.push({ ...product });
          productCount++;
        } else {
          limited = true;
        }
      }
    }
    return limited;
  }

  function createRequest(
    id: string,
    recipient: string,
  ): SearchView | undefined {
    if (requests.length >= maxResults || seenRequests.size >= maxResults) {
      setStatus(
        "Results limit reached. End the conversation to start a new list.",
      );
      return undefined;
    }
    if (active) {
      active.context.textContent = `Previous request ${active.number} · Recipient: ${active.recipient}`;
      active.element.classList.add("shop-request--previous");
      if (active.element.isConnected) {
        const focused = document.activeElement;
        const preserveFocus =
          focused instanceof HTMLElement && active.element.contains(focused);
        const item = document.createElement("details");
        item.className = "shop-history__item";
        const summary = document.createElement("summary");
        summary.textContent = active.context.textContent;
        item.append(summary);
        if (preserveFocus) {
          archive.open = true;
          item.open = true;
        }
        item.append(active.element);
        archiveSummary.after(item);
        const count = archive.querySelectorAll(".shop-history__item").length;
        archiveSummary.textContent = `Previous searches (${count})`;
        results.append(archive);
        if (preserveFocus) focused.focus({ preventScroll: true });
      }
    }
    const section = document.createElement("section");
    section.className = "shop-request";
    const requestContext = document.createElement("h3");
    requestContext.className = "shop-request__context";
    const number = requests.length + 1;
    requestContext.textContent = `Current request ${number} · Recipient: ${recipient}`;
    const primary = document.createElement("div");
    primary.className = "shop-request__primary";
    const navigation = document.createElement("nav");
    navigation.className = "shop-request__navigation";
    navigation.setAttribute("aria-label", "Requested categories");
    navigation.hidden = true;
    primary.append(navigation);
    const secondary = document.createElement("div");
    secondary.className = "shop-request__secondary";
    const requestError = document.createElement("p");
    requestError.className = "shop-request__error";
    const preference = document.createElement("p");
    preference.className = "shop-request__preference";
    section.append(
      requestContext,
      preference,
      requestError,
      primary,
      secondary,
    );
    const request: SearchView = {
      id,
      recipient,
      number,
      element: section,
      context: requestContext,
      preference,
      error: requestError,
      primary,
      secondary,
      navigation,
      groups: { primary: new Map(), secondary: new Map() },
      received: new Set(),
      completed: false,
      hasError: false,
    };
    requests.push(request);
    seenRequests.add(id);
    active = request;
    operations.clear();
    activityLimited = false;
    renderActivity();
    context.textContent = `Current request ${number} · Recipient: ${recipient}`;
    results.prepend(section);
    return request;
  }

  function ensureVisible(request: SearchView): void {
    if (!request.element.isConnected) results.prepend(request.element);
  }

  function requestPending(): boolean {
    return !!active && active.id !== "legacy" && !active.completed;
  }

  function recordError(request: SearchView, message: string): void {
    request.hasError = true;
    const prior = request.error.textContent ?? "";
    if (!prior.includes(message)) {
      request.error.textContent = [prior, message]
        .filter(Boolean)
        .join(" ")
        .slice(0, 1000);
    }
    ensureVisible(request);
  }

  clearResults.onclick = () => {
    const searching = results.getAttribute("aria-busy") === "true";
    for (const request of requests) {
      request.groups.primary.clear();
      request.groups.secondary.clear();
      request.primary.replaceChildren();
      request.navigation.replaceChildren();
      request.navigation.hidden = true;
      request.primary.append(request.navigation);
      request.secondary.replaceChildren();
      if (request !== active) request.error.textContent = "";
      request.secondary.classList.remove("shop-request__secondary--visible");
    }
    productCount = 0;
    groupCount = 0;
    results.replaceChildren();
    archive.replaceChildren(archiveSummary);
    archive.open = false;
    if (active?.error.textContent) ensureVisible(active);
    clearResults.disabled = true;
    setStatus(
      searching
        ? "Results cleared. The current search is still running."
        : "Results cleared.",
      searching,
    );
  };

  function cameraActive(): boolean {
    const stream = video.srcObject;
    return (
      !video.hidden &&
      stream instanceof MediaStream &&
      stream
        .getVideoTracks()
        .some((track) => track.readyState === "live" && track.enabled)
    );
  }

  function clearCapture(): void {
    generation++;
    pending = undefined;
  }

  async function failCapture(
    requestId: string,
    message: string,
  ): Promise<void> {
    if (pending !== requestId) return;
    clearCapture();
    const current = generation;
    if (requestPending() && active) recordError(active, message);
    setStatus(message, requestPending());
    try {
      await provideCapture(requestId, null);
    } catch {
      if (current === generation)
        setStatus(
          `${message} Could not confirm cancellation.`,
          requestPending(),
        );
    }
  }

  async function captureFrame(requestId: string): Promise<void> {
    const current = generation;
    const output = document.createElement("canvas");
    try {
      if (!cameraActive())
        throw new Error("Share your camera and try the image search again.");
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight)
        throw new Error("Camera preview is not ready. Try the search again.");
      const scale = Math.min(
        1,
        1280 / Math.max(video.videoWidth, video.videoHeight),
      );
      output.width = Math.max(1, Math.round(video.videoWidth * scale));
      output.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = output.getContext("2d");
      if (!context) throw new Error("Camera image capture is unavailable.");
      context.drawImage(video, 0, 0, output.width, output.height);
      let image: Blob | null = null;
      for (const quality of [0.85, 0.65, 0.45]) {
        image = await new Promise<Blob | null>((resolve) =>
          output.toBlob(resolve, "image/jpeg", quality),
        );
        if (image && image.size <= 1024 * 1024) break;
      }
      if (current !== generation || pending !== requestId) return;
      if (!cameraActive())
        throw new Error("Camera stopped. Share it and try the search again.");
      if (
        !image ||
        image.type !== "image/jpeg" ||
        image.size === 0 ||
        image.size > 1024 * 1024
      )
        throw new Error(
          "The camera frame could not be encoded within the size limit.",
        );
      setStatus("Searching the catalog using your shared camera…", true);
      await provideCapture(requestId, image);
      if (current === generation && pending === requestId) pending = undefined;
    } catch (reason) {
      if (current !== generation) return;
      await failCapture(
        requestId,
        reason instanceof Error ? reason.message : "Image search failed.",
      );
    } finally {
      output.width = output.height = 0;
    }
  }

  const reset = () => {
    clearCapture();
    handledCaptures.clear();
    requests.length = 0;
    seenRequests.clear();
    active = undefined;
    operations.clear();
    activityLimited = false;
    renderActivity();
    productCount = 0;
    groupCount = 0;
    selected.clear();
    results.replaceChildren();
    archive.replaceChildren(archiveSummary);
    archive.open = false;
    context.textContent = "No current request";
    clearResults.disabled = true;
    shortlist.open = false;
    shortlistStatus.textContent = "";
    renderShortlist();
    setStatus("Ask for catalog suggestions. Results will appear here.");
  };
  reset();
  return {
    cameraDisclosure:
      "In Shop the Look, sharing your camera allows visual product searches to send a current frame to the app backend and Azure Vision automatically. Stop the camera to prevent new captures. The app does not save these frames.",
    reset,
    cameraChanged: () => {
      if (pending && !cameraActive()) {
        void failCapture(
          pending,
          "Camera is off. Share your camera and try the image search again.",
        );
      }
    },
    handleEvent: (event) => {
      if (typeof event !== "object" || event === null || !("kind" in event))
        return;
      switch (event.kind) {
        case "capture":
          if (active && active.id !== "legacy" && active.completed) return;
          if (
            !("requestId" in event) ||
            typeof event.requestId !== "string" ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(event.requestId)
          )
            return;
          if (handledCaptures.has(event.requestId)) return;
          clearCapture();
          pending = event.requestId;
          handledCaptures.add(event.requestId);
          void captureFrame(event.requestId);
          break;
        case "searching":
          if ("requestId" in event || "recipient" in event) {
            if (
              !("requestId" in event) ||
              !validContext(event.requestId) ||
              !("recipient" in event) ||
              !validContext(event.recipient) ||
              seenRequests.has(event.requestId)
            )
              return;
            if (!createRequest(event.requestId, event.recipient.trim())) return;
          } else if (active && active.id !== "legacy") {
            return;
          } else if (!active) {
            if (!createRequest("legacy", "Unspecified")) return;
          }
          clearCapture();
          setStatus("Searching the catalog…", true);
          break;
        case "activity": {
          if (
            !active ||
            active.id === "legacy" ||
            active.completed ||
            !("requestId" in event) ||
            event.requestId !== active.id ||
            !("operationId" in event) ||
            !validContext(event.operationId) ||
            !("stage" in event) ||
            typeof event.stage !== "string" ||
            !Object.hasOwn(activityLabels, event.stage) ||
            !("status" in event) ||
            (event.status !== "started" &&
              event.status !== "completed" &&
              event.status !== "failed")
          )
            return;
          const stage = event.stage as ActivityStage;
          const operation = operations.get(event.operationId);
          if (event.status === "started") {
            if (operation) return;
            if (operations.size >= 64) {
              activityLimited = true;
              renderActivity();
              return;
            }
            operations.set(event.operationId, { stage, state: "started" });
          } else {
            if (
              !operation ||
              operation.stage !== stage ||
              operation.state !== "started"
            )
              return;
            operation.state = event.status;
          }
          renderActivity();
          break;
        }
        case "context": {
          if (
            !active ||
            active.id === "legacy" ||
            active.completed ||
            !("requestId" in event) ||
            event.requestId !== active.id ||
            !("recipient" in event) ||
            !validContext(event.recipient) ||
            event.recipient.trim() !== active.recipient ||
            !("department" in event) ||
            typeof event.department !== "string" ||
            !["men", "women", "unisex", "all"].includes(event.department) ||
            ("includeUnisex" in event &&
              typeof event.includeUnisex !== "boolean")
          )
            return;
          const label =
            event.department === "men"
              ? "Men's"
              : event.department === "women"
                ? "Women's"
                : event.department === "unisex"
                  ? "Unisex"
                  : "All styles";
          const unisex =
            event.department === "men" || event.department === "women"
              ? "includeUnisex" in event
                ? event.includeUnisex
                  ? " + unisex"
                  : " (unisex excluded)"
                : " (unisex inclusion unspecified)"
              : event.department === "all" &&
                  "includeUnisex" in event &&
                  !event.includeUnisex
                ? " except unisex"
                : event.department === "all" && !("includeUnisex" in event)
                  ? " (unisex inclusion unspecified)"
                  : "";
          const children =
            event.department === "all" ? " (including children's)" : "";
          const text = `Styles: ${label}${unisex}${children}. You can change this preference in conversation.`;
          active.preference.textContent = text;
          context.textContent = `Current request ${active.number} · Recipient: ${active.recipient} · ${text}`;
          break;
        }
        case "complete": {
          if (
            !active ||
            active.id === "legacy" ||
            active.completed ||
            !("requestId" in event) ||
            event.requestId !== active.id ||
            !("recipient" in event) ||
            !validContext(event.recipient) ||
            event.recipient.trim() !== active.recipient
          )
            return;
          active.completed = true;
          for (const operation of operations.values()) {
            if (operation.state === "started") operation.state = "unreported";
          }
          renderActivity();
          clearCapture();
          const hasProducts = [
            ...active.groups.primary.values(),
            ...active.groups.secondary.values(),
          ].some((group) => group.products.length > 0);
          setStatus(
            active.hasError
              ? `Search completed with errors: ${active.error.textContent || "Some results could not be displayed."}${hasProducts ? " Available results remain visible." : ""}`
              : hasProducts
                ? "Catalog suggestions ready."
                : "No products found.",
          );
          break;
        }
        case "results": {
          const legacy =
            !("requestId" in event) &&
            !("phase" in event) &&
            !("recipient" in event);
          if (legacy && !active) createRequest("legacy", "Unspecified");
          const request = active;
          if (
            !request ||
            request.completed ||
            (legacy
              ? request.id !== "legacy"
              : !("requestId" in event) ||
                event.requestId !== request.id ||
                !("recipient" in event) ||
                !validContext(event.recipient) ||
                event.recipient.trim() !== request.recipient ||
                !("phase" in event) ||
                (event.phase !== "primary" && event.phase !== "secondary"))
          )
            return;
          const phase: Phase =
            "phase" in event && event.phase === "secondary"
              ? "secondary"
              : "primary";
          if (!legacy && request.received.has("secondary")) return;
          if (phase === "secondary" && !request.received.has("primary")) return;
          clearCapture();
          if (!("groups" in event) || !validGroups(event.groups)) {
            if (!legacy)
              recordError(request, "Catalog results could not be displayed.");
            setStatus(
              groupCount
                ? "Catalog results could not be displayed. Earlier results remain visible."
                : "Catalog results could not be displayed.",
              !legacy,
            );
            break;
          }
          if (!legacy) request.received.add(phase);
          const limited = mergeGroups(request.groups[phase], event.groups);
          if (limited && !legacy)
            recordError(
              request,
              "Results limit reached. Clear results to see more.",
            );
          ensureVisible(request);
          const target = request[phase];
          if (phase === "secondary") {
            target.classList.add("shop-request__secondary--visible");
            const title = document.createElement("h4");
            title.textContent = "Goes well with · Secondary suggestions";
            target.replaceChildren(title);
            const rails = document.createElement("div");
            target.append(rails);
            showGroups(rails, request.groups[phase]);
          } else {
            let rails = target.querySelector<HTMLElement>(
              ".shop-request__rails",
            );
            if (!rails) {
              const title = document.createElement("h4");
              title.textContent = "Requested matches · Primary results";
              rails = document.createElement("div");
              rails.className = "shop-request__rails";
              target.prepend(title);
              target.append(rails);
            }
            showGroups(rails, request.groups[phase]);
            for (const [index, group] of [
              ...request.groups.primary.values(),
            ].entries()) {
              const label = group.inferred
                ? `${group.label} (inferred)`
                : group.label;
              const existing = request.navigation.children[index];
              if (existing) {
                existing.textContent = label;
                continue;
              }
              const button = document.createElement("button");
              button.type = "button";
              button.textContent = label;
              button.onclick = () => {
                const heading = rails.querySelectorAll<HTMLElement>(
                  ".shop-results__heading",
                )[index];
                heading?.scrollIntoView({ block: "nearest" });
                heading?.focus({ preventScroll: true });
              };
              request.navigation.append(button);
            }
            request.navigation.hidden = request.groups.primary.size < 2;
          }
          setStatus(
            limited
              ? "Results limit reached. Clear results to see more."
              : event.groups.some((group) => group.products.length > 0)
                ? legacy
                  ? "Catalog suggestions ready."
                  : phase === "secondary"
                    ? "Secondary products found. Search is still running."
                    : "Primary matches found. Search is still running."
                : phase === "secondary"
                  ? request.groups.primary.size
                    ? "No secondary suggestions found. Primary results remain visible."
                    : "No secondary suggestions found."
                  : groupCount
                    ? "No products found. Earlier results remain visible."
                    : legacy
                      ? "No products found."
                      : "No products found in this category. Search is still running.",
            !legacy,
          );
          break;
        }
        case "error": {
          if ("requestId" in event) {
            if (
              !active ||
              active.completed ||
              event.requestId !== active.id ||
              ("phase" in event &&
                event.phase !== undefined &&
                event.phase !== "primary" &&
                event.phase !== "secondary")
            )
              return;
            if (
              "phase" in event &&
              (event.phase === "primary" || event.phase === "secondary")
            ) {
              if (active.received.has("secondary")) return;
              active.received.add(event.phase);
            }
          } else if (active && active.id !== "legacy") return;
          clearCapture();
          const message =
            "message" in event && typeof event.message === "string"
              ? event.message.slice(0, 500)
              : "Catalog search failed. Try again.";
          if (active && active.id !== "legacy") {
            recordError(active, message);
          }
          setStatus(
            groupCount
              ? `${message} ${"phase" in event && event.phase === "secondary" && active?.groups.primary.size ? "Primary results remain visible." : "Earlier results remain visible."}`
              : message,
            requestPending(),
          );
          break;
        }
      }
    },
  };
}

function safeImageUrl(
  document: Document,
  value: string | undefined,
): string | undefined {
  const origin = document.defaultView?.location.origin;
  if (
    !value ||
    !origin ||
    !/^\/api\/shop\/images\/[A-Za-z0-9_-]{1,128}$/.test(value)
  ) {
    return undefined;
  }

  try {
    const url = new URL(value, origin);
    if (
      url.origin === origin &&
      (url.protocol === "https:" || url.protocol === "http:")
    ) {
      return url.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function imageFallback(document: Document): HTMLElement {
  const fallback = document.createElement("div");
  fallback.className = "shop-results__image-fallback";
  fallback.textContent = "Image unavailable";
  return fallback;
}

function productCard(
  document: Document,
  product: ShopProduct,
  selection?: ProductSelection,
): HTMLLIElement {
  const card = document.createElement("li");
  card.className = "shop-results__card";

  const url = safeImageUrl(document, product.imageUrl);
  if (url) {
    const image = document.createElement("img");
    image.className = "shop-results__image";
    image.alt = product.description;
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.addEventListener(
      "error",
      () => image.replaceWith(imageFallback(document)),
      { once: true },
    );
    image.src = url;
    card.append(image);
  } else {
    card.append(imageFallback(document));
  }

  const description = document.createElement("p");
  description.className = "shop-results__description";
  description.textContent = product.description;
  card.append(description);
  if (validPrice(product.price)) {
    const price = document.createElement("p");
    price.className = "shop-results__price";
    const visible = document.createElement("span");
    visible.className = "shop-results__price-visible";
    visible.setAttribute("aria-hidden", "true");
    visible.textContent = `Catalog price: ${inrPrice.format(product.price.amount)}`;
    const accessible = document.createElement("span");
    accessible.className = "shop-results__price-accessible";
    accessible.textContent = `Catalog price: ${inrAmount.format(product.price.amount)} Indian rupees`;
    price.append(visible, accessible);
    card.append(price);
  }
  if (selection) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "shop-results__select";
    button.dataset.productId = product.id;
    button.setAttribute("aria-label", `Select ${product.description}`);
    const isSelected = selection.selected(product.id);
    button.setAttribute("aria-pressed", String(isSelected));
    button.textContent = isSelected ? "Selected" : "Select";
    button.onclick = () => selection.toggle(product);
    card.append(button);
  }
  return card;
}

export function renderShopResults(
  container: HTMLElement,
  groups: readonly ShopGroup[],
  selection?: ProductSelection,
): void {
  const document = container.ownerDocument;
  const results = document.createElement("div");
  results.className = "shop-results";

  if (groups.length === 0) {
    const empty = document.createElement("p");
    empty.className = "shop-results__empty";
    empty.textContent = "No products found.";
    results.append(empty);
  }

  for (const group of groups) {
    const section = document.createElement("section");
    section.className = "shop-results__group";
    const label = group.inferred ? `${group.label} (inferred)` : group.label;
    section.setAttribute("aria-label", label);

    const heading = document.createElement("h3");
    heading.className = "shop-results__heading";
    heading.tabIndex = -1;
    heading.textContent = label;
    section.append(heading);

    if (group.products.length === 0) {
      const empty = document.createElement("p");
      empty.className = "shop-results__empty";
      empty.textContent = "No products found in this category.";
      section.append(empty);
    } else {
      const row = document.createElement("div");
      row.className = "shop-results__row";
      row.setAttribute("role", "region");
      row.setAttribute("aria-label", `${label} products`);
      row.tabIndex = 0;
      const list = document.createElement("ul");
      list.className = "shop-results__list";
      for (const product of group.products) {
        list.append(productCard(document, product, selection));
      }
      row.append(list);
      section.append(row);
    }
    results.append(section);
  }

  container.replaceChildren(results);
}
