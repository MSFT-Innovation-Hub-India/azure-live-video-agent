interface ArticleType {
  name: string;
  count: number;
}

function readArticleTypes(value: unknown): ArticleType[] {
  if (
    typeof value !== "object" ||
    value === null ||
    !("articleTypes" in value) ||
    !Array.isArray(value.articleTypes) ||
    value.articleTypes.length === 0 ||
    value.articleTypes.length > 1000
  )
    throw new Error("Invalid catalog response.");

  const names = new Set<string>();
  const articles: ArticleType[] = [];
  const entries: unknown[] = value.articleTypes;
  for (const article of entries) {
    if (
      typeof article !== "object" ||
      article === null ||
      !("name" in article) ||
      typeof article.name !== "string" ||
      !article.name.trim() ||
      article.name.length > 100 ||
      /[\p{C}]/u.test(article.name) ||
      !("count" in article) ||
      typeof article.count !== "number" ||
      !Number.isSafeInteger(article.count) ||
      article.count <= 0 ||
      names.has(article.name)
    )
      throw new Error("Invalid catalog response.");
    names.add(article.name);
    articles.push({ name: article.name, count: article.count });
  }
  return articles.sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
}

export function createCatalogBrowser(document: Document) {
  const root = document.createElement("div");
  root.className = "shop-catalog";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "secondary shop-catalog__trigger";
  trigger.textContent = "Browse catalog";
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "shop-catalog-panel");

  const panel = document.createElement("section");
  panel.id = "shop-catalog-panel";
  panel.className = "shop-catalog__panel";
  panel.setAttribute("aria-label", "Browse catalog product types");
  panel.hidden = true;
  const header = document.createElement("div");
  header.className = "shop-catalog__header";
  const title = document.createElement("h3");
  title.textContent = "What can I shop for?";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "secondary";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close catalog browser");
  header.append(title, closeButton);
  const description = document.createElement("p");
  description.textContent =
    "Counts cover the whole catalog, not live stock or availability. Your search filters may show fewer items.";
  const label = document.createElement("label");
  label.htmlFor = "shop-catalog-filter";
  label.textContent = "Find a product type";
  const filter = document.createElement("input");
  filter.id = label.htmlFor;
  filter.type = "search";
  filter.maxLength = 100;
  filter.autocomplete = "off";
  filter.placeholder = "For example, shoes";
  const status = document.createElement("p");
  status.className = "shop-catalog__status";
  status.setAttribute("role", "status");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "secondary";
  retry.textContent = "Retry";
  retry.hidden = true;
  const table = document.createElement("table");
  table.className = "shop-catalog__table";
  const head = document.createElement("thead");
  const headerRow = document.createElement("tr");
  for (const text of ["Product type", "Catalog records"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = text;
    headerRow.append(cell);
  }
  head.append(headerRow);
  const body = document.createElement("tbody");
  table.append(head, body);
  panel.append(header, description, label, filter, status, retry, table);
  root.append(trigger, panel);

  let version = 0;
  let pending: AbortController | undefined;
  let articles: ArticleType[] = [];
  const countFormat = new Intl.NumberFormat();

  function showMatches(): void {
    const query = filter.value.trim().toLocaleLowerCase();
    const matches = articles.filter((article) =>
      article.name.toLocaleLowerCase().includes(query),
    );
    const rows = document.createDocumentFragment();
    for (const article of matches) {
      const row = document.createElement("tr");
      const name = document.createElement("td");
      name.textContent = article.name;
      const count = document.createElement("td");
      count.textContent = countFormat.format(article.count);
      row.append(name, count);
      rows.append(row);
    }
    body.replaceChildren(rows);
    status.textContent = matches.length
      ? `Showing ${matches.length} of ${articles.length} product types.`
      : "No matching product types.";
  }

  function close(focusTrigger = false): void {
    version++;
    pending?.abort();
    pending = undefined;
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (focusTrigger) trigger.focus({ preventScroll: true });
  }

  async function load(): Promise<void> {
    const current = ++version;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    articles = [];
    body.replaceChildren();
    retry.hidden = true;
    status.textContent = "Loading catalog product types…";
    try {
      const response = await fetch("/api/shop/catalog-articles", {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(35_000),
        ]),
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error("Catalog request failed.");
      const next = readArticleTypes(await response.json());
      if (current !== version) return;
      articles = next;
      showMatches();
    } catch {
      if (current !== version || controller.signal.aborted) return;
      status.textContent = "Catalog product types are unavailable. Try again.";
      retry.hidden = false;
    } finally {
      if (current === version) pending = undefined;
    }
  }

  trigger.onclick = () => {
    if (!panel.hidden) {
      close();
      return;
    }
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    filter.value = "";
    filter.focus();
    void load();
  };
  closeButton.onclick = () => close(true);
  retry.onclick = () => {
    filter.focus();
    void load();
  };
  filter.oninput = () => {
    if (articles.length) showMatches();
  };
  panel.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  };

  return { element: root, reset: () => close() };
}
