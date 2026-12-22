/** URL helpers shared by site configuration and adapters. */
export declare function normalizeBaseUrl(baseUrl: string): string;
export declare function assertHttpBaseUrl(baseUrl: string, context: string): string;
export declare function joinSiteUrl(baseUrl: string, path: string): string;
export declare function appendPathId(template: string, id: string | number): string;
