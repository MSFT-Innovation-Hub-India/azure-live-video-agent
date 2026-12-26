import type { Express } from "express";
import { AppError } from "../../server/errors.ts";
import { getCatalogArticles } from "./taxonomy.ts";

export function registerCatalogApi(app: Express): void {
  app.get("/api/shop/catalog-articles", async (req, res, next) => {
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin")
      throw new AppError(
        403,
        "origin_denied",
        "Catalog browsing requires a same-origin request.",
      );
    if (Object.keys(req.query).length)
      throw new AppError(
        400,
        "shop_catalog_request",
        "Catalog browsing does not accept query parameters.",
      );
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", abort);
    try {
      const articles = await getCatalogArticles(controller.signal);
      if (!controller.signal.aborted) res.json(articles);
    } catch (error) {
      // Only fixed public errors cross this optional browsing boundary.
      const timeout =
        error instanceof AppError && error.code === "shop_timeout";
      const busy = error instanceof AppError && error.code === "shop_busy";
      const cancelled =
        controller.signal.aborted ||
        (error instanceof AppError && error.code === "shop_cancelled");
      next(
        new AppError(
          cancelled ? 499 : timeout ? 504 : busy ? 429 : 503,
          cancelled
            ? "shop_cancelled"
            : timeout
              ? "shop_timeout"
              : busy
                ? "shop_busy"
                : "shop_catalog_unavailable",
          cancelled
            ? "Catalog browsing was cancelled."
            : timeout
              ? "Catalog browsing timed out. Please retry."
              : busy
                ? "Catalog browsing is busy. Please retry."
                : "Catalog browsing is unavailable. Please retry.",
        ),
      );
    } finally {
      res.removeListener("close", abort);
    }
  });
}
