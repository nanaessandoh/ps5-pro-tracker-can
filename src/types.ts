export interface StockResult {
  retailer: string;
  inStock: boolean;
  price: number | null;
  url: string;
}

export interface RetailerChecker {
  readonly name: string;
  readonly url: string;
  check(): Promise<StockResult>;
}
