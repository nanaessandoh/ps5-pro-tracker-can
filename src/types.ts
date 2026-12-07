export interface StockResult {
  retailer: string;
  inStock: boolean;
  price: number | null;
  url: string;
  /** true when the page looked like a bot challenge (no product data). */
  blocked?: boolean;
  /** Extra alert line, e.g. which stores have pickup stock. */
  detail?: string;
}

export interface RetailerChecker {
  readonly name: string;
  readonly url: string;
  check(): Promise<StockResult>;
}
