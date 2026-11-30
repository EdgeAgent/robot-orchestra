// Types for companion-helpers.mjs (plain-JS module).
export declare function truncateModelId(id: string, maxLength?: number): string;
export declare function isZeroPriceModel(entry: unknown): boolean;
export declare function filterFreeModels<T>(entries: T[]): T[];
export declare function ollamaEmptyHint(): string;
export declare function isAdapterConnectMessage(text: string): boolean;
export declare function modelSource(model: string): string;
