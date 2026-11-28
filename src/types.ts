export interface StockResult {
  retailer: string;
  inStock: boolean;
  price: number | null;
  url: string;
  /** true when the page looked like a bot challenge (no product data). */
  blocked?: boolean;
}

export interface RetailerChecker {
  readonly name: string;
  readonly url: string;
  check(): Promise<StockResult>;
}
